import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAccount, createAddressFromString, privateToAddress } from '@ethereumjs/util';
import { EvmNode, hex } from '../../scripts/crypto-gateway/evm-node';
import { prepareTestnet } from '../../scripts/crypto-gateway/testnet-setup';
import { formatEth, networksFile, readDeployment, Rpc, RpcError, sendAndWait } from '../../scripts/crypto-gateway/testnet';
import { SetupJournal } from '../../scripts/crypto-gateway/testnet-journal';
import { createGasSigner, randomGasKey } from '../../server/chain-gateway/signer';
import { paymentGatewayConfig } from '../../server/chain-gateway/config';
import { SWEEPER_SELECTOR, setSweeperCall, sweeperAnswer, word } from '../../server/chain-gateway/transaction';
import { COMPILED } from './evm-node';
import { deploySafe } from './safe-fixture';

/** The factory of the build before 17.12.2026 (sweep open to anyone), as deployed on Base Sepolia until the owner replaces it. */
const LEGACY = JSON.parse(readFileSync('server-tests/chain-gateway/legacy-factory.json', 'utf8')) as { RoyalDepositFactory: { bytecode: string } };

const chain = 'base-sepolia', reserve = 10n ** 15n, funding = 7n * reserve;
/** `treasury` puts the casino wallet on the node (a contract); by default it is an address without code. */
async function fixture(t: TestContext, wei = 10n * reserve, treasury?: (node: EvmNode) => Promise<string>) {
  const directory = mkdtempSync(join(tmpdir(), 'royal-setup-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const key = randomGasKey(), operator = '0x' + hex(privateToAddress(key)), signer = createGasSigner(key, operator);
  key.fill(0);
  const node = await EvmNode.blank(84532, { funded: [[operator, wei]], l1Fee: 20_000_000n });
  const wallets = { operator, treasury: treasury ? await treasury(node) : '0x' + '2'.repeat(40), gasPayer: '0x' + '3'.repeat(40) };
  const fault = { fundedDuringSetup: false, hideNewFactory: false, dropRequest: false, differentBlock: false, wrongBalance: false, dropAnswer: 0, missingCode: '', pending: false, hideReceipt: false };
  // There is no HTTP transport in these tests. Both views query the same in-memory EVM.
  class Provider extends Rpc {
    override async call<T>(method: string, params: unknown[] = []): Promise<T> {
      if (method === 'eth_sendRawTransaction' && fault.dropRequest) throw new RpcError('connection lost');
      if (this.role === 'secondary') {
        if (method === 'eth_getBalance' && fault.wrongBalance && params[0] === wallets.treasury) return '0x1' as T;
        if (method === 'eth_getTransactionReceipt' && fault.differentBlock) {
          const receipt = await node.rpc(method, params) as Record<string, unknown>;
          return { ...receipt, blockHash: '0x' + 'a'.repeat(64) } as T;
        }
        if (method === 'eth_getCode' && (params[0] === fault.missingCode || fault.hideNewFactory && params[0] === node.receipts.get(node.sent[0])?.contractAddress)) return '0x' as T;
        if (method === 'eth_getTransactionReceipt' && fault.hideReceipt) return null as T;
      }
      const result = await node.rpc(method, params);
      if (method === 'eth_sendRawTransaction') {
        if (!fault.pending) { await node.mine(); node.finalize(); }
        if (fault.fundedDuringSetup && node.sent.length === 2) {
          await node.evm.stateManager.putAccount(createAddressFromString(wallets.gasPayer), createAccount({ balance: 3n * reserve }));
        }
        if (node.sent.length === fault.dropAnswer) throw new RpcError('answer lost');
      }
      return result as T;
    }
  }
  const rpc = { primary: new Provider('', 'primary'), secondary: new Provider('', 'secondary') };
  const run = (options: { newFactory?: boolean } = {}) => prepareTestnet(chain, rpc, wallets, () => signer, directory, options);
  return { directory, wallets, node, fault, run, rpc, signer, deployment: () => readDeployment(chain, directory)! };
}

test('ETH display preserves small gas top-ups and the full funding requirement in wei', () => {
  assert.equal(formatEth(550_520_036_068n), '0,000000550520036068');
  assert.equal(formatEth(1n), '0,000000000000000001');
  assert.equal(formatEth(funding + 1n), '0,007000000000000001');
  assert.equal(formatEth(funding), '0,007');
  assert.equal(formatEth(0n), '0');
});

test('Base Sepolia settings cover a full hour at 200 ms per block and respect the public log range', async t => {
  const f = await fixture(t);
  await f.run();
  const config = JSON.parse(readFileSync(networksFile(chain, f.directory), 'utf8'));
  const [network] = config.networks;
  assert.equal(network.chainId, 84532);
  assert.equal(network.lookbackSeconds, 3600);
  assert.equal(Math.ceil(network.lookbackSeconds / network.blockSeconds), 18_000);
  assert.equal(network.maxBlockRange, 200);
  assert.equal(network.payout.autoApproveUnits, '0', 'every demo payout requires the owner');
  assert.equal(config.playerDailyWithdrawals, 1, 'the payout count is a test value of the file, not built into the service');
  assert.equal(config.mistTrackDailyRequests, 100, 'the daily MistTrack requests are a test value of the file as well');
  assert.deepEqual(network.depositRisk, { mode: 'testnet-skip', holdScore: 71 }, 'the test chain skips the deposit risk check at the owner\'s threshold');
  assert.equal(network.creditAt, 'safe', 'deposits are credited at the safe block, as the owner decided for Base on 17.12.2026');
  // The written file starts the payment service as it is.
  const parsed = paymentGatewayConfig({ NODE_ENV: 'test', CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: networksFile(chain, f.directory),
    CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY: 'https://a.example', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY: 'https://b.example' });
  assert.deepEqual(parsed.networks[0].depositRisk, { mode: 'testnet-skip', holdScore: 71 });
  assert.equal(parsed.networks[0].creditAt, 'safe');
});

test('a lost deployment answer cannot change the factory or charge for another deployment on restart', async t => {
  const f = await fixture(t);
  f.fault.dropAnswer = 2;
  await assert.rejects(f.run());
  assert.equal(f.node.mined.length, 2);
  assert.equal(existsSync(networksFile(chain, f.directory)), false);
  await f.run();
  assert.equal(f.node.mined.length, 9);
  assert.equal(f.deployment().factory, f.node.receipts.get(f.node.mined[0].hash)!.contractAddress);
  assert.equal(f.deployment().tokens.USDC.contract, f.node.receipts.get(f.node.mined[1].hash)!.contractAddress);
});

test('one lagging provider cannot turn a verified deployment into a second deployment', async t => {
  const f = await fixture(t);
  await f.run();
  const prior = f.deployment();
  for (const address of [prior.factory, prior.tokens.USDC.contract, prior.tokens.USDT.contract]) {
    f.fault.missingCode = address;
    await assert.rejects(f.run());
    assert.equal(f.node.sent.length, 9);
    assert.deepEqual(f.deployment(), prior);
  }
});

test('the documented funding supports a second setup without spending or demanding fresh gas', async t => {
  const f = await fixture(t, funding);
  await f.run();
  const left = await f.node.balance(f.wallets.operator);
  assert.ok(left < reserve);
  await f.run();
  assert.equal(await f.node.balance(f.wallets.operator), left);
  assert.equal(f.node.sent.length, 9);
});

test('an accepted transaction with a missing receipt at either provider keeps the same hash across a restart', async t => {
  const f = await fixture(t);
  f.fault.dropAnswer = 1;
  await assert.rejects(f.run());
  f.fault.hideReceipt = true;
  await assert.rejects(f.run());
  assert.equal(f.node.sent.length, 1);
  f.fault.hideReceipt = false;
  await f.run();
  assert.equal(f.node.sent.length, 9);
});

test('a disconnect before broadcast can only replay the identical transaction, even if gas quotes change', async t => {
  const f = await fixture(t, funding);
  f.fault.dropRequest = true;
  await assert.rejects(f.run());
  const file = join(f.directory, 'base-sepolia-setup.json');
  const first = JSON.parse(readFileSync(file, 'utf8')).pending;
  assert.equal(f.node.sent.length, 0);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  f.fault.dropRequest = false;
  f.node.baseFee /= 2n;
  await f.run();
  assert.equal(f.node.sent[0], first.hash);
  assert.equal(f.node.sent.length, 9);
  const contents = readFileSync(file, 'utf8');
  assert.doesNotMatch(contents, /0x[a-f0-9]{65,}|https?:|signature|secret|private|raw/i);
  assert.deepEqual(JSON.parse(contents).confirmed.map((entry: { hash: string }) => entry.hash), f.node.sent);
});

test('a provider still holding the deployment, conflicting receipts and balances all block a new send', async t => {
  const f = await fixture(t);
  f.fault.pending = true; f.fault.dropAnswer = 1;
  await assert.rejects(f.run());
  await assert.rejects(f.run());
  assert.equal(f.node.sent.length, 1);
  f.fault.pending = false;
  await f.node.mine(); f.node.finalize();
  f.fault.differentBlock = true;
  await assert.rejects(f.run());
  assert.equal(f.node.sent.length, 1);
  f.fault.differentBlock = false; f.fault.wrongBalance = true;
  await assert.rejects(f.run());
  assert.equal(f.node.sent.length, 1);
  f.fault.wrongBalance = false;
  await f.run();
  assert.equal(f.node.sent.length, 9);
});

test('a restart after funding the first gas wallet sends only what is still missing', async t => {
  const f = await fixture(t, funding);
  f.fault.dropAnswer = 8;
  await assert.rejects(f.run());
  assert.equal(f.node.sent.length, 8);
  await f.run();
  assert.equal(f.node.sent.length, 9);
  assert.equal(await f.node.balance(f.wallets.treasury), 3n * reserve);
  assert.equal(await f.node.balance(f.wallets.gasPayer), 3n * reserve);
});

test('two simultaneous launchers cannot sign their way past a stale record', async t => {
  const f = await fixture(t);
  const results = await Promise.allSettled([f.run(), f.run()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(f.node.sent.length, 9);
});

test('test ETH received during setup is not sent again by the operator', async t => {
  const f = await fixture(t);
  f.fault.fundedDuringSetup = true;
  await f.run();
  assert.equal(await f.node.balance(f.wallets.gasPayer), 3n * reserve);
  assert.equal(f.node.sent.length, 8);
});

test('a new factory without verified runtime code cannot start minting or funding', async t => {
  const f = await fixture(t);
  f.fault.hideNewFactory = true;
  await assert.rejects(f.run());
  assert.equal(f.node.sent.length, 1);
  assert.equal(existsSync(networksFile(chain, f.directory)), false);
  f.fault.hideNewFactory = false;
  await f.run();
  assert.equal(f.node.sent.length, 9);
});

test('the new factory names the gas payer as its sweeper; a sweeper changed later stops the setup before any send', async t => {
  const f = await fixture(t);
  await f.run();
  const { factory } = f.deployment();
  assert.equal(sweeperAnswer(await f.node.rpc('eth_call', [{ to: factory, data: SWEEPER_SELECTOR }, 'latest']) as string), f.wallets.gasPayer);
  await f.node.mine([{ from: f.wallets.treasury, to: factory, data: setSweeperCall('0x' + '4'.repeat(40)) }]);
  f.node.finalize();
  await assert.rejects(f.run(), /setSweeper/);
  assert.equal(f.node.sent.length, 9);
});

test('a casino wallet that cannot send calls to the factory is refused at both providers before any send', async t => {
  const nothing = (f: Awaited<ReturnType<typeof fixture>>) => {
    assert.equal(f.node.sent.length, 0);
    assert.equal(existsSync(networksFile(chain, f.directory)), false);
    assert.equal(existsSync(join(f.directory, 'base-sepolia-setup.json')), false);
  };
  // A contract that only receives could never send setSweeper or a sweep: with the gas key lost the money would stay on the deposit addresses.
  const mute = await fixture(t, 10n * reserve, node => node.deploy(COMPILED.TestReceiveOnlyTreasury.bytecode));
  await assert.rejects(mute.run(), /По адресу кошелька казино 0x[0-9a-fA-F]{40} в сети Base Sepolia \(тест\) контракт, но не Safe\..+Укажи кошелёк казино с ключом \(адрес без кода\) или Safe\. Ничего не сделано\.$/);
  nothing(mute);
  // A Safe proxy nobody has set up (no owners) is refused too: anyone could still set it up and take the wallet.
  const bare = await fixture(t, 10n * reserve, node => deploySafe(node, null));
  await assert.rejects(bare.run(), /не настроен: у него нет владельцев.+Ничего не сделано\.$/);
  nothing(bare);
  // The providers must agree on the code of the casino wallet.
  const split = await fixture(t, 10n * reserve, node => deploySafe(node, '0x' + '5'.repeat(40)));
  split.fault.missingCode = split.wallets.treasury;
  await assert.rejects(split.run(), /Провайдеры по-разному описывают кошелёк казино.+Ничего не сделано\.$/);
  nothing(split);
});

test('a set-up Safe as the casino wallet gets its factory, test coins and test ETH like a key address', async t => {
  const f = await fixture(t, 10n * reserve, node => deploySafe(node, '0x' + '5'.repeat(40)));
  await f.run();
  assert.equal(f.node.sent.length, 9);
  assert.equal(f.deployment().treasury, f.wallets.treasury);
  // A Safe runs code on receiving the coin: its transfer is estimated, not sent with 21 000 gas.
  assert.equal(await f.node.balance(f.wallets.treasury), 3n * reserve);
  assert.ok(f.node.mined.every(m => f.node.receipts.get(m.hash)!.status === '0x1'));
  await f.run();
  assert.equal(f.node.sent.length, 9, 'a second run sends nothing');
});

test('a saved factory of the old build is replaced only with --new-factory, and the journal then follows the new one', async t => {
  const f = await fixture(t);
  // The journal of Base Sepolia as it was before 17.12.2026: its confirmed factory is the old build.
  const journal = new SetupJournal(f.directory, f.wallets);
  const old = await sendAndWait(f.rpc.primary, 84532, f.signer, { to: null, data: LEGACY.RoyalDepositFactory.bytecode + word(f.wallets.treasury) }, 'factory', {
    beforeSign: async () => {}, beforeSend: (hash, created, terms) => journal.begin('factory', null, hash, created, terms) });
  await journal.confirm(f.rpc);
  const legacy = old.contractAddress!;
  assert.equal(new SetupJournal(f.directory, f.wallets).contract('factory'), legacy);
  await assert.rejects(f.run(), /старой сборки.+--new-factory.+Ничего не сделано/);
  assert.equal(f.node.sent.length, 1, 'nothing is sent without the owner');
  assert.equal(existsSync(networksFile(chain, f.directory)), false);
  await f.run({ newFactory: true });
  assert.equal(f.node.sent.length, 10, 'a new factory, then the tokens, mints and funding');
  const replaced = f.deployment().factory;
  assert.notEqual(replaced, legacy);
  assert.equal(f.node.receipts.get(f.node.sent[1])!.contractAddress, replaced);
  assert.equal(new SetupJournal(f.directory, f.wallets).contract('factory'), replaced, 'the newest confirmed factory');
  assert.equal(JSON.parse(readFileSync(networksFile(chain, f.directory), 'utf8')).networks[0].factory, replaced);
  // The new factory is kept by later runs, with or without the flag.
  await f.run();
  await f.run({ newFactory: true });
  assert.equal(f.node.sent.length, 10);
  assert.equal(f.deployment().factory, replaced);
});

test('a changed pending hash cannot authorize even the first send', async t => {
  const f = await fixture(t);
  f.fault.dropRequest = true;
  await assert.rejects(f.run());
  const file = join(f.directory, 'base-sepolia-setup.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.pending.hash = '0x' + '1'.repeat(64);
  writeFileSync(file, JSON.stringify(saved));
  f.fault.dropRequest = false;
  await assert.rejects(f.run(), /отличается/);
  assert.equal(f.node.sent.length, 0);
});

test('insufficient initial ETH stops before the first transaction or settings file', async t => {
  const f = await fixture(t, funding - 1n);
  await assert.rejects(f.run(), /0,007 ETH/);
  assert.equal(f.node.sent.length, 0);
  assert.equal(existsSync(networksFile(chain, f.directory)), false);
  assert.equal(existsSync(join(f.directory, 'base-sepolia-setup.json')), false);
});

test('resuming with just enough for the native transfers cannot consume money needed for gas', async t => {
  const f = await fixture(t);
  f.fault.dropAnswer = 7;
  await assert.rejects(f.run());
  await f.node.evm.stateManager.putAccount(createAddressFromString(f.wallets.operator), createAccount({ balance: 6n * reserve, nonce: 7n }));
  await assert.rejects(f.run(), /комисси/);
  assert.equal(f.node.sent.length, 7);
  const state = JSON.parse(readFileSync(join(f.directory, 'base-sepolia-setup.json'), 'utf8'));
  assert.equal(state.pending, null);
});

test('a reverted deployment is reported as go-ethereum does and the journal releases it once final on both providers', async t => {
  const f = await fixture(t);
  const journal = new SetupJournal(f.directory, f.wallets);
  // Init code that reverts at once (PUSH1 0, PUSH1 0, REVERT): the creation fails and no contract exists.
  await assert.rejects(sendAndWait(f.rpc.primary, 84532, f.signer, { to: null, data: '0x60006000fd', gas: 100_000n }, 'factory', {
    beforeSign: async () => {}, beforeSend: (hash, created, terms) => journal.begin('factory', null, hash, created, terms) }), /reverted/);
  const pending = journal.retry!;
  const receipt = f.node.receipts.get(pending.hash) as { status: string; contractAddress: string | null };
  assert.equal(receipt.status, '0x0');
  assert.equal(receipt.contractAddress, pending.created, 'the address the contract would have had, not null');
  assert.equal(await f.node.rpc('eth_getCode', [pending.created, 'latest']), '0x', 'no contract there');
  await assert.rejects(journal.confirm(f.rpc), /Тестовая транзакция не прошла/);
  assert.equal(journal.retry, undefined, 'the failed attempt no longer blocks the next run');
});

test('the journal releases a failed creation only when both providers report its address, or both none', async t => {
  const wallets = { operator: '0x' + '1'.repeat(40), treasury: '0x' + '2'.repeat(40), gasPayer: '0x' + '3'.repeat(40) };
  const HASH = '0x' + 'a'.repeat(64), CREATED = '0x' + 'c'.repeat(40), OTHER = '0x' + 'd'.repeat(40);
  const provider = (contractAddress: string | null) => ({ call: async (method: string) => method === 'eth_getTransactionReceipt'
    ? { transactionHash: HASH, from: wallets.operator, to: null, contractAddress, blockNumber: '0x10', blockHash: '0x' + 'b'.repeat(64), status: '0x0' }
    : { number: '0x100' } });
  for (const [a, b, released] of [[CREATED, CREATED, true], [null, null, true], [CREATED.toUpperCase().replace('0X', '0x'), CREATED, true],
    [CREATED, null, false], [OTHER, OTHER, false]] as const) {
    const directory = mkdtempSync(join(tmpdir(), 'royal-journal-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const journal = new SetupJournal(directory, wallets as never);
    journal.begin('factory', null, HASH, CREATED, { nonce: '7', tip: '1', maxFee: '2', gasLimit: '100000' });
    await assert.rejects(journal.confirm({ primary: provider(a), secondary: provider(b) } as never), released ? /не прошла/ : /Нет двух совпадающих квитанций/);
    assert.equal(journal.retry === undefined, released, `${a} / ${b}`);
  }
});

test('the test tokens compile to exactly the code deployed on Base Sepolia, so the saved tokens are recognised there', async () => {
  // Hashes of the runtime code at 0xaFCe…f90B (USDC) and 0x8cEB…51eA (USDT) on Base Sepolia. Any edit to TestTokens.sol, even a new contract
  // next to them, changes the metadata hash in the bytecode and the setup no longer recognises the saved tokens: put new test contracts
  // in another file.
  const { compileGatewayContracts } = await import('../../scripts/crypto-gateway/compile-contracts.mjs');
  const { keccak256 } = await import('../../server/chain-gateway/keccak');
  const compiled = compileGatewayContracts({ includeTests: true }).contracts as Record<string, { deployedBytecode: string }>;
  const hash = (name: string) => '0x' + Buffer.from(keccak256(Buffer.from(compiled[name].deployedBytecode.slice(2), 'hex'))).toString('hex');
  assert.equal(hash('TestStableToken'), '0x3cd0cd604f5d53dbe49985b434796779e4c392072778725fdbe60d65ff40bad2');
  assert.equal(hash('TestNoReturnToken'), '0x645d9864fac8ca482b7104b40823e2527bb2df9fbb07ec027447e54ef087e013');
});

test('the command of a script runs after every constant of its file is defined', async () => {
  // Tests import these files, so the block that runs only as a command never runs here: on 18.12.2026 it stood above the constants and the
  // setup stopped on Base Sepolia with "Cannot access before initialization".
  const { default: ts } = await import('typescript');
  const directory = new URL('../../scripts/crypto-gateway/', import.meta.url), commands: string[] = [];
  for (const name of readdirSync(directory).filter(file => file.endsWith('.ts'))) {
    const source = ts.createSourceFile(name, readFileSync(new URL(name, directory), 'utf8'), ts.ScriptTarget.Latest, true);
    const block = source.statements.findIndex(s => ts.isIfStatement(s) && s.expression.getText().includes('process.argv[1]'));
    if (block < 0) continue;
    commands.push(name);
    const late = source.statements.slice(block + 1).filter(s => ts.isVariableStatement(s) || ts.isClassDeclaration(s) || ts.isEnumDeclaration(s));
    assert.deepEqual(late.map(s => s.getText().split('\n')[0]), [], `${name}: move the command block to the end of the file`);
  }
  assert.ok(commands.includes('safe-setup.ts') && commands.includes('testnet-setup.ts'), 'the command blocks are recognised');
});
