import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateToAddress } from '@ethereumjs/util';
import { EvmNode, hex, NodeError } from '../../scripts/crypto-gateway/evm-node';
import { NATIVE_TARGET, prepareTestnet } from '../../scripts/crypto-gateway/testnet-setup';
import { PAYER_TARGET, prepareSafe, readSafeDeployment, readTurnkeyTestSettings, SAFE_DELAY, SAFE_TEST_LIMITS, setUpSafeMode } from '../../scripts/crypto-gateway/safe-setup';
import { create2Address, safeRelease, SINGLETON_FACTORY, SINGLETON_FACTORY_CODE } from '../../scripts/crypto-gateway/safe-contracts';
import {
  CHAINS, createKeyFile, demoPlan, keyAddress, MAX_FEE_PER_GAS, MAX_TX_GAS_COST, mintCall, networksFile, READ_RETRY, readDeployment, Rpc, RpcError, safeDeploymentFile,
  safeNetworksFile, safeOwnerKeyFile, sendAndWait,
  turnkeySettingsFile, UsageError, type ChainName,
} from '../../scripts/crypto-gateway/testnet';
import { SAFE_JOURNAL, SetupJournal, type SafeSetupAction } from '../../scripts/crypto-gateway/testnet-journal';
import { createGasSigner, createTreasurySigner, randomGasKey, type PayoutSigner } from '../../server/chain-gateway/signer';
import { chainGatewayConfig, type ChainTurnkeySettings } from '../../server/chain-gateway/config';
import { MODULE_SELECTORS, readSafeLimits } from '../../server/chain-gateway/safe';
import { word } from '../../server/chain-gateway/transaction';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import { ChainDepositStore } from '../../server/chain-gateway/deposits';
import { JsonRpcSweepClient } from '../../server/chain-gateway/sweep-rpc';
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';

// The Safe mode setup of the test networks (scripts/crypto-gateway/safe-setup.ts) on a fresh local EVM with the real Safe 1.5.0 of the
// pinned package, deployed through the Safe singleton factory as on Base. Nothing here reaches a network. The pause between repeated reads
// of the providers is shortened: the number of reads stays as in the tools.
READ_RETRY.waitMs = 5;

const ETH = 10n ** 18n, USD = 1_000_000n;
const key = () => { const secret = randomGasKey(); return { secret, address: '0x' + hex(privateToAddress(secret)) }; };

/** A local chain modelled on Base Sepolia: the Safe singleton factory preinstalled (unless `factory` is false), the operator and the casino wallet funded. */
async function fixture(t: TestContext, o: { chain?: ChainName; factory?: boolean; treasuryEth?: bigint } = {}) {
  const chain = o.chain ?? 'local';
  const directory = mkdtempSync(join(tmpdir(), 'royal-safe-setup-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const operator = key(), treasury = key(), owner = key(), gasPayer = '0x' + '3'.repeat(40);
  const node = await EvmNode.blank(84532, { funded: [[operator.address, ETH], [treasury.address, o.treasuryEth ?? ETH / 10n]], l1Fee: 20_000_000n });
  if (o.factory !== false) await node.preinstall(SINGLETON_FACTORY, SINGLETON_FACTORY_CODE);
  const signers = { operator: createGasSigner(operator.secret, operator.address), treasury: createGasSigner(treasury.secret, treasury.address),
    owner: createGasSigner(owner.secret, owner.address) };
  const payout: PayoutSigner = createTreasurySigner(treasury.secret, treasury.address);
  for (const k of [operator, treasury, owner]) k.secret.fill(0);
  const wallets = { operator: operator.address, treasury: treasury.address, gasPayer, owner: owner.address };
  // limits: what limits() of `module` answers instead of the module itself (set by a test). staleRoles: after every send, the next
  // staleReads nonce counts of these providers are one behind, as a provider that has not seen the last block yet.
  // lagRoles: after every send, the next lagReads eth_getCode of these providers answer '0x', as a provider behind the block of the
  // receipt. throttleRoles: after every send, the next throttleReads eth_call of these providers fail as HTTP 429 does.
  const fault = { dropAnswer: 0, limits: null as null | { module: string; answer: string }, staleRoles: [] as string[], staleReads: 2,
    lagRoles: [] as string[], lagReads: 2, throttleRoles: [] as string[], throttleReads: 1 };
  const stale: Record<string, number> = {}, lag: Record<string, number> = {}, throttle: Record<string, number> = {};
  // Both providers read the same in-memory EVM; a refusal of the node comes back as the HTTP client reports it.
  class Provider extends Rpc {
    override async call<T>(method: string, params: unknown[] = []): Promise<T> {
      const request = params[0] as { to?: string; data?: string } | undefined;
      if (method === 'eth_call' && fault.limits && request?.to === fault.limits.module && request.data === MODULE_SELECTORS.limits) {
        return fault.limits.answer as T;
      }
      if (method === 'eth_getCode' && lag[this.role] > 0) {
        lag[this.role]--;
        return '0x' as T;
      }
      if (method === 'eth_call' && throttle[this.role] > 0) {
        throttle[this.role]--;
        throw new RpcError(`${method}: ${this.role} provider answered HTTP 429`);
      }
      let result: unknown;
      try { result = await node.rpc(method, params); } catch (error) {
        if (error instanceof NodeError) throw new RpcError(`${method}: ${this.role} provider refused the request`, error.code, error.code === 3);
        throw error;
      }
      if (method === 'eth_getTransactionCount' && stale[this.role] > 0 && BigInt(result as string) > 0n) {
        stale[this.role]--;
        return ('0x' + (BigInt(result as string) - 1n).toString(16)) as T;
      }
      if (method === 'eth_sendRawTransaction') {
        await node.mine();
        node.finalize();
        for (const role of fault.staleRoles) stale[role] = fault.staleReads;
        for (const role of fault.lagRoles) lag[role] = fault.lagReads;
        for (const role of fault.throttleRoles) throttle[role] = fault.throttleReads;
        if (node.sent.length === fault.dropAnswer) throw new RpcError('answer lost');
      }
      return result as T;
    }
  }
  const rpc = { primary: new Provider('', 'primary'), secondary: new Provider('', 'secondary') };
  const keys = { operator: () => signers.operator, treasury: () => signers.treasury, owner: () => signers.owner };
  /** The network setup in Safe mode, then the Safe; `payer` other than the casino wallet stands for Turnkey's signWith. */
  const run = (turnkey: ChainTurnkeySettings | null = null) => setUpSafeMode(chain, rpc, wallets, keys, directory, turnkey);
  return { chain, directory, node, rpc, wallets, signers, payout, fault, run, keys };
}

/** The Safe part of the network card after one step of the real payment service with the written settings and `signer` as the payout key. */
async function gatewayCheck(node: EvmNode, chain: ChainName, file: string, signer: PayoutSigner) {
  const settings = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  delete settings.turnkey; // the signer of this check is a key: the settings of Turnkey belong to the service's own Turnkey signer
  const env = 'CHAIN_GATEWAY_RPC_' + CHAINS[chain].network.toUpperCase().replace(/-/g, '_');
  const config = chainGatewayConfig({ CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'safe-networks.json',
    [env + '_PRIMARY']: 'https://primary.invalid', [env + '_SECONDARY']: 'https://secondary.invalid' }, () => JSON.stringify(settings));
  const [network] = config.networks;
  assert.ok(network.payout?.safe, 'the written settings start the payment service in Safe mode: ' + network.payoutError);
  const db = new PostgresDatabase(':memory:');
  try {
    await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
    const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
    const clock = () => Date.now();
    const unused = new Proxy({}, { get() { throw Error('External provider disabled'); } }) as CryptoProvider;
    const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, unused, outbox.ready, clock,
      undefined, change => outbox.record(change), true);
    const store = new ChainDepositStore(wallet, config, () => { throw Error('No external scanner'); }, clock, () => {});
    await store.ready;
    const client = (url: string) => new JsonRpcSweepClient(url, node.fetcher());
    const payouts = new ChainPayouts(store, wallet, config, () => ({ primary: client(network.primaryRpc), secondary: client(network.secondaryRpc) }),
      signer, { sanctions: new SanctionsList(undefined, clock), risk: null }, clock, () => {});
    await payouts.step();
    const status = await payouts.decorate({ enabled: true, generatedAt: 0, day: '', resetAt: 0, networks: [], reviews: [], reviewTotal: 0,
      alerts: [], unsavedAlerts: 0 });
    return status.payouts!.networks[0].safe!;
  } finally {
    try { await db.dropSchema(); } finally { await db.close(); }
  }
}

const turnkeyOf = (signWith: string): ChainTurnkeySettings => ({ organizationId: '11111111-2222-4333-8444-555555555555',
  userId: '66666666-7777-4888-9999-aaaaaaaaaaaa', apiPublicKey: '02' + 'ab'.repeat(32), signWith });

test('the canonical Safe 1.5.0 addresses come from the package build and the singleton factory', () => {
  const release = safeRelease();
  assert.equal(release.singleton.address, '0xedd160febbd92e350d4d398fb636302fccd67c7e', 'SafeL2 1.5.0');
  assert.equal(release.proxyFactory.address, '0x14f2982d601c9458f93bd70b218933a6f8165e7b', 'SafeProxyFactory 1.5.0');
  assert.equal(release.fallbackHandler.address, '0x3efcbb83a4a7afcb4f68d501e2c2203a38be77f4', 'CompatibilityFallbackHandler 1.5.0');
  assert.equal(release.l1Singleton.address, '0xff51a5898e281db6dfc7855790607438df2ca44b', 'Safe 1.5.0');
  // The deterministic deployment proxy: the same init code always gives the same address.
  assert.equal(create2Address(SINGLETON_FACTORY, '0'.repeat(64), release.singleton.bytecode), release.singleton.address);
  assert.equal(SINGLETON_FACTORY_CODE.length, 2 + 69 * 2);
});

test('a fresh local chain gets a Safe the gateway accepts, and a second run sends nothing', async t => {
  const f = await fixture(t);
  const before = Date.now();
  const d = await f.run();
  const release = safeRelease();
  for (const contract of [release.singleton, release.proxyFactory, release.fallbackHandler]) {
    assert.equal(await f.node.code(contract.address), contract.code, contract.name + ' at its canonical address');
  }
  assert.equal(await f.node.code(d.safe), release.proxy.code);
  assert.equal(d.owner, f.wallets.owner);
  assert.equal(d.payer, f.wallets.treasury, 'without Turnkey the casino wallet key is the payout key');
  assert.equal(d.payerKey, 'casino-wallet-key');
  assert.equal(d.delay, SAFE_DELAY);
  assert.notEqual(d.factory, readDeployment('local', f.directory)!.factory, 'the Safe has a deposit factory of its own');
  assert.equal(await f.node.tokenBalance(d.usdc, d.safe), 2000n * USD);
  assert.equal(await f.node.tokenBalance(d.usdc, f.wallets.treasury), 0n, 'no test coin is minted to the casino wallet in Safe mode');
  const limits = readSafeLimits((await f.rpc.primary.call<string>('eth_call', [{ to: d.module, data: MODULE_SELECTORS.limits }, 'latest'])).toLowerCase());
  assert.deepEqual(limits, SAFE_TEST_LIMITS);

  // The written settings: Safe mode with the test values, owner-only files, the ordinary settings untouched.
  const file = safeNetworksFile('local', f.directory);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(safeDeploymentFile('local', f.directory)).mode & 0o777, 0o600);
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  const [network] = settings.networks;
  assert.equal(network.payout.treasury, d.safe);
  assert.equal(network.sweep.treasury, d.safe);
  assert.deepEqual(network.payout.safe, { module: d.module, delay: 300 });
  assert.equal(network.factory, d.factory);
  assert.equal(settings.playerDailyWithdrawals, 1);
  assert.equal(network.payout.autoApproveUnits, '0');
  assert.deepEqual([network.payout.minUnits, network.payout.maxUnits, network.payout.playerDailyUnits, network.payout.casinoDailyUnits],
    ['1000000', '500000000', '1000000000', '5000000000']);
  assert.deepEqual(network.depositRisk, { mode: 'testnet-skip', holdScore: 71 });
  assert.equal(network.payout.risk, 'testnet-skip');
  assert.equal(settings.turnkey, undefined);
  assert.equal(JSON.parse(readFileSync(networksFile('local', f.directory), 'utf8')).networks[0].payout.safe, undefined);

  // The payment service itself, with these settings and the casino wallet key: its full Safe check passes.
  const safe = await gatewayCheck(f.node, 'local', file, f.payout);
  assert.equal(safe.check.status, 'ok');
  assert.equal(safe.check.cause, null);
  assert.equal(safe.sender, f.wallets.treasury);
  assert.ok(safe.check.at! >= before);

  const sent = f.node.sent.length, saved = readFileSync(file, 'utf8');
  const again = await f.run();
  assert.equal(f.node.sent.length, sent, 'a second run sends no transaction');
  assert.equal(again.safe, d.safe);
  assert.equal(again.module, d.module);
  assert.equal(again.factory, d.factory);
  assert.deepEqual({ ...JSON.parse(readFileSync(file, 'utf8')) }, JSON.parse(saved));
});

test('Turnkey settings added later make the Turnkey key the payer by a Safe transaction, with test ETH for its gas', async t => {
  const f = await fixture(t);
  const first = await f.run();
  const payer = key(), turnkey = turnkeyOf(payer.address);
  const signer = createTreasurySigner(payer.secret, payer.address);
  payer.secret.fill(0);
  const d = await f.run(turnkey);
  assert.equal(d.module, first.module, 'the module stays; only its payer changes');
  assert.equal(d.payer, payer.address);
  assert.equal(d.payerKey, 'turnkey');
  const answer = await f.rpc.primary.call<string>('eth_call', [{ to: d.module, data: MODULE_SELECTORS.payer }, 'latest']);
  assert.equal(answer.toLowerCase(), '0x' + word(payer.address));
  assert.equal(await f.node.balance(payer.address), PAYER_TARGET);
  const file = safeNetworksFile('local', f.directory), settings = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(settings.turnkey, turnkey, 'the four values of the gateway turnkey block, copied as they are');
  assert.equal((await gatewayCheck(f.node, 'local', file, signer)).check.status, 'ok');
  const sent = f.node.sent.length;
  await f.run(turnkey);
  assert.equal(f.node.sent.length, sent);
});

test('wrong code at the canonical Safe singleton address is refused before any Safe transaction', async t => {
  const f = await fixture(t);
  const release = safeRelease();
  // The L1 Safe's code where SafeL2 1.5.0 belongs: a contract, but not the package build of that address.
  await f.node.preinstall(release.singleton.address, release.l1Singleton.code);
  await prepareTestnet('local', f.rpc, f.wallets, () => f.signers.operator, f.directory, { safe: true });
  const sent = f.node.sent.length;
  await assert.rejects(prepareSafe('local', f.rpc, { ...f.wallets, payer: f.wallets.treasury }, f.keys, f.directory, null),
    /SafeL2 Safe 1\.5\.0 .*другой код/);
  assert.equal(f.node.sent.length, sent);
  assert.equal(existsSync(safeNetworksFile('local', f.directory)), false);
  assert.equal(readSafeDeployment('local', f.directory), null);
});

test('a chain without the Safe contracts and without the singleton factory stops with a clear message', async t => {
  const f = await fixture(t, { factory: false });
  await prepareTestnet('local', f.rpc, f.wallets, () => f.signers.operator, f.directory, { safe: true });
  const sent = f.node.sent.length;
  await assert.rejects(prepareSafe('local', f.rpc, { ...f.wallets, payer: f.wallets.treasury }, f.keys, f.directory, null),
    /нет фабрики Safe singleton factory/);
  assert.equal(f.node.sent.length, sent);
  assert.equal(existsSync(safeNetworksFile('local', f.directory)), false);
});

test('the payout key may hold no other role', async t => {
  const f = await fixture(t);
  await prepareTestnet('local', f.rpc, f.wallets, () => f.signers.operator, f.directory, { safe: true });
  const sent = f.node.sent.length;
  for (const payer of [f.wallets.owner, f.wallets.gasPayer, f.wallets.operator]) {
    await assert.rejects(prepareSafe('local', f.rpc, { ...f.wallets, payer }, f.keys, f.directory, null), /Ключ выводов не может быть/);
  }
  await assert.rejects(prepareSafe('local', f.rpc, { ...f.wallets, payer: f.wallets.treasury }, f.keys, f.directory, turnkeyOf('0x' + '4'.repeat(40))),
    /turnkey\.signWith/);
  assert.equal(f.node.sent.length, sent);
});

test('on Base Sepolia the casino wallet test USDC moves to the Safe and a lost answer resumes without a second deployment', async t => {
  const f = await fixture(t, { chain: 'base-sepolia', treasuryEth: 0n });
  // The ordinary setup first, as the network already has it: the casino wallet holds 2 000 test USDC and its gas.
  await prepareTestnet('base-sepolia', f.rpc, f.wallets, () => f.signers.operator, f.directory);
  const usdc = readDeployment('base-sepolia', f.directory)!.tokens.USDC.contract, ordinary = readFileSync(networksFile('base-sepolia', f.directory), 'utf8');
  assert.equal(await f.node.tokenBalance(usdc, f.wallets.treasury), 2000n * USD);
  const start = f.node.sent.length;
  // SafeL2, SafeProxyFactory, CompatibilityFallbackHandler, the Safe, then the module: its answer is lost after it was mined.
  f.fault.dropAnswer = start + 5;
  await assert.rejects(f.run(), /answer lost/);
  assert.equal(f.node.sent.length, start + 5);
  const journal = JSON.parse(readFileSync(join(f.directory, SAFE_JOURNAL.file), 'utf8'));
  assert.equal(journal.pending.action, 'module');
  assert.equal(journal.owner, f.wallets.owner);
  const module = f.node.receipts.get(f.node.sent[start + 4])!.contractAddress;
  f.fault.dropAnswer = 0;
  const d = await f.run();
  assert.equal(d.module, module, 'the module of the lost answer is the one kept');
  // enableModule, the Safe factory, the casino wallet's USDC to the Safe and the gas of that transfer back to the casino wallet; nothing
  // minted, the payout key is the casino wallet.
  assert.equal(f.node.sent.length, start + 9);
  assert.equal(await f.node.tokenBalance(usdc, d.safe), 2000n * USD);
  assert.equal(await f.node.tokenBalance(usdc, f.wallets.treasury), 0n);
  const saved = JSON.parse(readFileSync(join(f.directory, SAFE_JOURNAL.file), 'utf8'));
  assert.equal(saved.pending, null);
  assert.deepEqual(saved.confirmed.map((tx: { action: string }) => tx.action),
    ['safe-contract', 'safe-contract', 'safe-contract', 'safe', 'module', 'enable', 'safe-factory', 'usdc', 'treasury-fund']);
  assert.equal(saved.confirmed.at(-2).from, f.wallets.treasury, 'the casino wallet sent its own USDC');
  assert.equal(saved.confirmed.at(-1).from, f.wallets.operator);
  assert.equal(await f.node.balance(f.wallets.treasury), NATIVE_TARGET);
  assert.equal(readFileSync(networksFile('base-sepolia', f.directory), 'utf8'), ordinary, 'the ordinary settings and factory stay');
  assert.equal((await gatewayCheck(f.node, 'base-sepolia', safeNetworksFile('base-sepolia', f.directory), f.payout)).check.status, 'ok');
  const sent = f.node.sent.length;
  await f.run();
  assert.equal(f.node.sent.length, sent);
});

test('the Turnkey settings file is read with the gateway rules and the owner key file has the gateway key format', t => {
  const directory = mkdtempSync(join(tmpdir(), 'royal-safe-files-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  assert.equal(readTurnkeyTestSettings(directory), null);
  const turnkey = turnkeyOf('0x' + 'ab'.repeat(20));
  writeFileSync(turnkeySettingsFile(directory), JSON.stringify(turnkey));
  assert.deepEqual(readTurnkeyTestSettings(directory), turnkey);
  writeFileSync(turnkeySettingsFile(directory), JSON.stringify({ ...turnkey, extra: 1 }));
  assert.throws(() => readTurnkeyTestSettings(directory), /turnkey-settings\.json/);
  const owner = safeOwnerKeyFile(directory);
  createKeyFile(owner);
  assert.equal(statSync(owner).mode & 0o777, 0o400);
  assert.match(readFileSync(owner, 'utf8'), /^[0-9a-f]{64}\n$/);
  assert.match(keyAddress(owner), /^0x[0-9a-f]{40}$/);
  assert.throws(() => createKeyFile(owner), 'an existing key is never overwritten');
});

test('the demo with --safe runs the Safe setup and starts the payment service with the Safe settings and the right payout key', t => {
  const directory = mkdtempSync(join(tmpdir(), 'royal-safe-demo-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const plain = demoPlan(['--chain', 'base-sepolia'], directory);
  assert.equal(plain.safe, false);
  assert.equal(plain.script, 'scripts/crypto-gateway/testnet-setup.ts');
  assert.equal(plain.configFile, networksFile('base-sepolia', directory));
  assert.deepEqual(plain.signer, { CHAIN_GATEWAY_TREASURY_KEY_FILE: join(directory, 'treasury.key') });

  const safe = demoPlan(['--chain', 'base-sepolia', '--safe'], directory);
  assert.equal(safe.script, 'scripts/crypto-gateway/safe-setup.ts');
  assert.deepEqual(safe.setup, ['--chain', 'base-sepolia']);
  assert.equal(safe.configFile, safeNetworksFile('base-sepolia', directory));
  assert.equal(safe.turnkey, false);
  assert.deepEqual(safe.signer, { CHAIN_GATEWAY_TREASURY_KEY_FILE: join(directory, 'treasury.key') }, 'without Turnkey the casino wallet key pays out');
  assert.equal(demoPlan(['--safe'], directory).chain, 'local');
  assert.deepEqual(demoPlan(['--safe', '--new-factory', '--chain', 'base-sepolia'], directory).setup, ['--chain', 'base-sepolia', '--new-factory']);

  writeFileSync(turnkeySettingsFile(directory), JSON.stringify(turnkeyOf('0x' + 'ab'.repeat(20))));
  writeFileSync(join(directory, 'turnkey-api-key.json'), '{}', { mode: 0o600 });
  const turnkey = demoPlan(['--chain', 'base-sepolia', '--safe'], directory);
  assert.equal(turnkey.turnkey, true);
  assert.deepEqual(turnkey.signer, { TURNKEY_API_KEY_FILE: join(directory, 'turnkey-api-key.json') }, 'Turnkey, never the casino wallet key file as well');
  assert.equal(demoPlan(['--chain', 'base-sepolia'], directory).turnkey, false, 'the ordinary demo never uses Turnkey');
  assert.throws(() => demoPlan(['--chain', 'mainnet', '--safe'], directory));
});

test('the Safe setup refuses production and other chains before reading any file, and testnet-setup points to it', () => {
  const run = (script: string, args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath,
    ['--import', 'tsx', 'scripts/crypto-gateway/' + script + '.ts', ...args], {
      encoding: 'utf8', env: { PATH: process.env.PATH, HOME: '/nonexistent/royal-safe-setup', ...env }, timeout: 30_000,
    });
  const production = run('safe-setup', ['--chain', 'local'], { NODE_ENV: 'production' });
  assert.equal(production.status, 2);
  assert.match(production.stderr, /NODE_ENV=production/);
  const mainnet = run('safe-setup', ['--chain', 'mainnet']);
  assert.equal(mainnet.status, 2);
  const direct = run('testnet-setup', ['--chain', 'local', '--safe']);
  assert.equal(direct.status, 2);
  assert.match(direct.stderr, /safe-setup\.ts/);
});

test('a busy Safe setup journal names its own file and the lock to remove after a killed run', t => {
  const directory = mkdtempSync(join(tmpdir(), 'royal-safe-lock-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const wallets = { operator: '0x' + '1'.repeat(40), treasury: '0x' + '2'.repeat(40), gasPayer: '0x' + '3'.repeat(40), owner: '0x' + '4'.repeat(40) };
  const journal = new SetupJournal<SafeSetupAction>(directory, wallets, SAFE_JOURNAL);
  mkdirSync(join(directory, SAFE_JOURNAL.file + '.lock'));
  assert.throws(() => journal.begin('safe', '0x' + '5'.repeat(40), '0x' + 'a'.repeat(64), null, { nonce: '0', tip: '1', maxFee: '2', gasLimit: '21000' },
    wallets.operator), (error: Error) => error.message.includes('base-sepolia-safe-setup.json занят')
      && error.message.includes(join(directory, 'base-sepolia-safe-setup.json.lock')));
});

test('the demo with --safe and Turnkey settings stops before anything starts when the Turnkey API key file is missing or open to others', t => {
  const directory = mkdtempSync(join(tmpdir(), 'royal-safe-demo-key-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(turnkeySettingsFile(directory), JSON.stringify(turnkeyOf('0x' + 'ab'.repeat(20))));
  const plan = () => demoPlan(['--chain', 'base-sepolia', '--safe'], directory);
  const refused = (error: Error) => error instanceof UsageError && error.message.includes('turnkey-api-key.json') && /Ничего не запущено/.test(error.message);
  assert.throws(plan, refused, 'missing');
  const key = join(directory, 'turnkey-api-key.json');
  mkdirSync(key);
  assert.throws(plan, refused, 'a directory');
  rmSync(key, { recursive: true });
  symlinkSync(turnkeySettingsFile(directory), key);
  assert.throws(plan, refused, 'a symbolic link');
  rmSync(key);
  writeFileSync(key, '{}', { mode: 0o644 });
  assert.throws(plan, refused, 'readable by others');
  chmodSync(key, 0o600);
  writeFileSync(key, '');
  assert.throws(plan, refused, 'empty');
  writeFileSync(key, '{}');
  assert.deepEqual(plan().signer, { TURNKEY_API_KEY_FILE: key });
  // Without --safe the Turnkey files play no part.
  rmSync(key);
  assert.equal(demoPlan(['--chain', 'base-sepolia'], directory).turnkey, false);
});

test('Turnkey signWith equal to the casino wallet, the operator, the gas payer or the owner is refused before any Safe transaction', async t => {
  const f = await fixture(t);
  await prepareTestnet('local', f.rpc, f.wallets, () => f.signers.operator, f.directory, { safe: true });
  const sent = f.node.sent.length;
  for (const signWith of [f.wallets.treasury, f.wallets.operator, f.wallets.gasPayer, f.wallets.owner]) {
    await assert.rejects(prepareSafe('local', f.rpc, { ...f.wallets, payer: signWith }, f.keys, f.directory, turnkeyOf(signWith)),
      /Ключ выводов не может быть|turnkey\.signWith совпадает с кошельком казино/, signWith);
  }
  assert.equal(f.node.sent.length, sent);
  assert.equal(existsSync(safeNetworksFile('local', f.directory)), false);
});

test('a reused module whose limits are not the test limits is refused before the settings are written', async t => {
  const f = await fixture(t);
  const d = await f.run();
  const file = safeNetworksFile('local', f.directory), saved = readFileSync(file, 'utf8');
  rmSync(file);
  // The Safe changed the module's limits (schedule and applyPending): a payout maximum of 600 USDC instead of 500.
  const other = { ...SAFE_TEST_LIMITS, maximum: 600n * USD };
  f.fault.limits = { module: d.module, answer: '0x' + [other.minimum, other.maximum, other.playerDay, other.casinoDay, other.reserve,
    BigInt(other.withdrawals), BigInt(other.singleBps), BigInt(other.playerBps), BigInt(other.casinoBps)].map(v => word(v)).join('') };
  const sent = f.node.sent.length;
  await assert.rejects(f.run(), /Лимиты модуля вывода .* не совпадают с тестовыми лимитами.*Настройки Safe не записаны/);
  assert.equal(f.node.sent.length, sent, 'the module stays; nothing is deployed instead of it');
  assert.equal(existsSync(file), false, 'no settings with limits the module does not have');
  // Garbage in place of the limits is no fit either.
  f.fault.limits = { module: d.module, answer: '0x' };
  await assert.rejects(f.run(), /не совпадают с тестовыми лимитами/);
  f.fault.limits = null;
  await f.run();
  assert.equal(readFileSync(file, 'utf8').replace(/"updatedAt": "[^"]*"/, ''), saved.replace(/"updatedAt": "[^"]*"/, ''));
});

test('a key file whose writing fails leaves no key file and no temporary file, and an empty key file says to remove it', t => {
  const directory = mkdtempSync(join(tmpdir(), 'royal-safe-owner-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const owner = safeOwnerKeyFile(directory);
  assert.throws(() => createKeyFile(owner, () => { throw new Error('disk full'); }), /disk full/);
  assert.equal(existsSync(owner), false, 'no empty key file is left behind');
  assert.deepEqual(readdirSync(directory), [], 'no temporary file is left either');
  assert.throws(() => createKeyFile(owner, () => 10), /not written whole/);
  assert.deepEqual(readdirSync(directory), []);
  createKeyFile(owner);
  assert.deepEqual(readdirSync(directory), ['safe-owner.key']);
  const address = keyAddress(owner), bytes = readFileSync(owner);
  assert.throws(() => createKeyFile(owner), /EEXIST/);
  assert.deepEqual(readFileSync(owner), bytes, 'an existing key is never replaced');
  assert.equal(keyAddress(owner), address);
  assert.deepEqual(readdirSync(directory), ['safe-owner.key']);
  // An empty key file left by an older cut-off creation: the error says what to do.
  const empty = join(directory, 'empty.key');
  writeFileSync(empty, '', { mode: 0o400 });
  assert.throws(() => keyAddress(empty), /is empty: its creation was cut off\. Remove it by hand/);
});

test('a base fee spike stops a test transaction before it is signed', async t => {
  /** A provider with this base fee and gas estimate; it records every method it is asked. */
  const stub = (baseFee: bigint, gas: bigint) => {
    const rpc = new Rpc('http://127.0.0.1', 'primary'), asked: string[] = [];
    t.mock.method(rpc, 'call', async (method: string) => {
      asked.push(method);
      switch (method) {
        case 'eth_chainId': return '0x14a34';
        case 'eth_getTransactionCount': return '0x0';
        case 'eth_getBlockByNumber': return { baseFeePerGas: '0x' + baseFee.toString(16) };
        case 'eth_maxPriorityFeePerGas': return '0xf4240';
        case 'eth_estimateGas': return '0x' + gas.toString(16);
        default: throw new Error('unexpected ' + method);
      }
    });
    return { rpc, asked };
  };
  let signed = 0, checked = 0;
  const signer = { address: '0x' + '1'.repeat(40), sign: () => { signed++; return { yParity: 0 as const, r: 1n, s: 2n }; } };
  const guard = { beforeSign: async () => { checked++; }, beforeSend: () => { throw new Error('journaled'); } };
  // 1 000 gwei: far above 5 gwei per gas.
  const spike = stub(1000n * 10n ** 9n, 21_000n);
  await assert.rejects(sendAndWait(spike.rpc, 84532, signer, { to: '0x' + '2'.repeat(40), value: 1n }, 'перевод', guard),
    /слишком дорогой газ.*Ничего не подписано/);
  // 0.5 gwei is under 5 gwei, but a SafeL2 deployment of about 5.9 million gas would reserve about 0.006 ETH, above 0.002 ETH.
  const large = stub(250_000_000n, 4_900_000n);
  await assert.rejects(sendAndWait(large.rpc, 84532, signer, { to: null, data: '0x00' }, 'SafeL2', guard), /слишком дорогой газ/);
  assert.equal(signed, 0, 'nothing signed');
  assert.equal(checked, 0, 'not even the balance check before signing');
  assert.ok(![...spike.asked, ...large.asked].includes('eth_sendRawTransaction'));
  assert.ok(MAX_FEE_PER_GAS === 5n * 10n ** 9n && MAX_TX_GAS_COST === 2n * 10n ** 15n);
});

/** The Safe part on Base Sepolia after the ordinary setup; the journal of the Safe setup as saved. */
async function baseSepolia(t: TestContext) {
  const f = await fixture(t, { chain: 'base-sepolia', treasuryEth: 0n });
  await prepareTestnet('base-sepolia', f.rpc, f.wallets, () => f.signers.operator, f.directory);
  const journal = () => JSON.parse(readFileSync(join(f.directory, SAFE_JOURNAL.file), 'utf8')) as {
    pending: { hash: string; nonce: string } | null; confirmed: { action: string }[]; dropped?: { reason: string; hash: string }[] };
  return { ...f, journal, start: f.node.sent.length };
}

test('a provider one transaction behind right after a send cannot leave the Safe setup stuck: the nonce both agree on is used', async t => {
  const f = await baseSepolia(t);
  f.fault.staleRoles = ['primary'];
  await f.run().catch(() => {});
  const d = await f.run();
  assert.equal(f.journal().pending, null);
  assert.equal(f.journal().dropped, undefined, 'no transaction was refused');
  assert.equal(f.node.sent.length, f.start + 9);
  assert.equal(f.journal().confirmed.filter(tx => tx.action === 'module').length, 1);
  assert.equal(await f.node.code(d.module) !== '0x', true);
  const sent = f.node.sent.length;
  await f.run();
  assert.equal(f.node.sent.length, sent);
});

test('a send both providers refuse with a nonce they both had behind is dropped from the journal and the next run continues', async t => {
  const f = await baseSepolia(t);
  f.fault.staleRoles = ['primary', 'secondary'];
  f.fault.staleReads = 2;
  // The first Safe transaction goes; the second is signed with the nonce both providers still show one behind and is refused.
  await assert.rejects(f.run(), /провайдер отказал в транзакции 0x[0-9a-f]{64}\. Её нет ни у одного провайдера/);
  const dropped = f.journal().dropped!;
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].reason, 'refused');
  assert.equal(f.journal().pending, null);
  assert.equal(f.node.sent.length, f.start + 1, 'the refused bytes are never sent again');
  f.fault.staleRoles = [];
  await f.run();
  assert.equal(f.journal().pending, null);
  assert.equal(f.node.sent.length, f.start + 9);
  assert.ok(!f.node.sent.includes(dropped[0].hash));
});

test('a journaled attempt whose nonce another transaction took is dropped on the next run instead of blocking it', async t => {
  const f = await baseSepolia(t);
  // A run cut off right after a refusal: its attempt is pending with a nonce the operator has already used, and no provider knows it.
  const used = Number(BigInt(await f.rpc.primary.call<string>('eth_getTransactionCount', [f.wallets.operator, 'latest']))) - 1;
  const lost = '0x' + 'e'.repeat(64);
  new SetupJournal<SafeSetupAction>(f.directory, f.wallets, SAFE_JOURNAL).begin('safe-contract', SINGLETON_FACTORY, lost, null,
    { nonce: String(used), tip: '1000000', maxFee: '21000000', gasLimit: '6000000' }, f.wallets.operator);
  await f.run();
  assert.deepEqual(f.journal().dropped!.map(tx => [tx.hash, tx.reason]), [[lost, 'superseded']]);
  assert.equal(f.journal().pending, null);
  assert.equal(f.node.sent.length, f.start + 9);
});

test('providers behind the block of a receipt, or answering HTTP 429, are read again instead of stopping the Safe setup', async t => {
  /** The Safe part on a fresh chain with these faults set after the ordinary setup; the number of transactions it sent. */
  const safePart = async (lagging: string[], throttled: string[]) => {
    const f = await fixture(t);
    await prepareTestnet('local', f.rpc, f.wallets, () => f.signers.operator, f.directory, { safe: true });
    const start = f.node.sent.length;
    f.fault.lagRoles = lagging;
    f.fault.throttleRoles = throttled;
    const d = await prepareSafe('local', f.rpc, { ...f.wallets, payer: f.wallets.treasury }, f.keys, f.directory, null);
    assert.equal(await f.node.code(d.safe), safeRelease().proxy.code, lagging.join(' and '));
    assert.equal(JSON.parse(readFileSync(safeNetworksFile('local', f.directory), 'utf8')).networks[0].payout.safe.module, d.module);
    return f.node.sent.length - start;
  };
  const plain = await safePart([], []);
  // After every Safe transaction the first two eth_getCode answer '0x': of one provider (they disagree), or of both (they agree on
  // the old state); and the next eth_call of the secondary fails once, as HTTP 429.
  assert.equal(await safePart(['secondary'], ['secondary']), plain, 'nothing is deployed twice');
  assert.equal(await safePart(['primary', 'secondary'], ['secondary']), plain, 'nothing is deployed twice');
});

test('a provider that stays behind gets a message saying so, not a verdict about the contract', async t => {
  for (const [lagging, message] of [
    [['primary', 'secondary'], /Провайдеры ещё не показывают код SafeL2 .*хотя транзакция уже в блоке/],
    [['secondary'], /Провайдеры по-разному отвечают: код по адресу SafeL2|Провайдеры по-разному отвечают: код по адресу 0x/],
  ] as const) {
    const f = await fixture(t);
    await prepareTestnet('local', f.rpc, f.wallets, () => f.signers.operator, f.directory, { safe: true });
    f.fault.lagRoles = [...lagging];
    f.fault.lagReads = 100;
    const error = await prepareSafe('local', f.rpc, { ...f.wallets, payer: f.wallets.treasury }, f.keys, f.directory, null).then(() => null, e => e as Error);
    assert.match(String(error?.message), message);
    assert.doesNotMatch(String(error?.message), /другой код|не прокси Safe|не код пакета/);
  }
});

test('on Base Sepolia with Turnkey the casino wallet, idle in Safe mode, pays the payout key\'s test ETH and is not topped up again', async t => {
  // As on 18.12.2026: the three test wallets hold about 0.007 ETH, too little for 0.003 each for the casino wallet and the gas payer next
  // to 0.001 for the payout key. With Turnkey the casino wallet sends nothing after its USDC moved, so its ETH funds the payout key.
  const f = await fixture(t, { chain: 'base-sepolia', treasuryEth: 0n });
  await prepareTestnet('base-sepolia', f.rpc, f.wallets, () => f.signers.operator, f.directory);
  assert.equal(await f.node.balance(f.wallets.treasury), NATIVE_TARGET);
  const payer = '0x' + '5'.repeat(40);
  await f.run(turnkeyOf(payer));
  const saved = JSON.parse(readFileSync(join(f.directory, SAFE_JOURNAL.file), 'utf8'));
  const actions = saved.confirmed.map((tx: { action: string; from: string }) => [tx.action, tx.from]);
  assert.deepEqual(actions.find(([action]: string[]) => action === 'payer-fund'), ['payer-fund', f.wallets.treasury],
    'the payout key\'s ETH comes from the idle casino wallet');
  assert.ok(!actions.some(([action]: string[]) => action === 'treasury-fund'), 'the casino wallet gets no test ETH back');
  assert.equal(await f.node.balance(payer), PAYER_TARGET);
  const sent = f.node.sent.length;
  await f.run(turnkeyOf(payer));
  assert.equal(f.node.sent.length, sent, 'a second run, the network setup included, sends nothing');
});

test('on Base Sepolia with Turnkey a casino wallet with test USDC and no ETH gets the gas of its transfer from the operator', async t => {
  // A setup cut off between the mint to the casino wallet and its ETH leaves it like this; only the owner can use the faucet.
  const f = await fixture(t, { chain: 'base-sepolia', treasuryEth: 0n });
  const payer = '0x' + '5'.repeat(40);
  await prepareTestnet('base-sepolia', f.rpc, f.wallets, () => f.signers.operator, f.directory, { safe: true, casinoIdle: true });
  const usdc = readDeployment('base-sepolia', f.directory)!.tokens.USDC.contract;
  await sendAndWait(f.rpc, 84532, f.signers.operator, { to: usdc, data: mintCall(f.wallets.treasury, 5n * USD) }, 'mint');
  assert.equal(await f.node.balance(f.wallets.treasury), 0n);
  const confirmed = () => JSON.parse(readFileSync(join(f.directory, SAFE_JOURNAL.file), 'utf8')).confirmed as { action: string; from: string }[];
  const d = await f.run(turnkeyOf(payer));
  const actions = confirmed().map(tx => tx.action);
  assert.deepEqual(actions.slice(actions.indexOf('safe-factory')), ['safe-factory', 'treasury-fund', 'usdc', 'safe-mint', 'payer-fund']);
  assert.equal(confirmed().find(tx => tx.action === 'treasury-fund')!.from, f.wallets.operator);
  assert.equal(confirmed().find(tx => tx.action === 'payer-fund')!.from, f.wallets.operator, 'the casino wallet has only the gas of its own transfer');
  assert.equal(await f.node.tokenBalance(usdc, f.wallets.treasury), 0n);
  assert.equal(await f.node.tokenBalance(usdc, d.safe), 2000n * USD);
  assert.equal(await f.node.balance(payer), PAYER_TARGET);
  const sent = f.node.sent.length;
  await f.run(turnkeyOf(payer));
  assert.equal(f.node.sent.length, sent, 'the casino wallet, empty of coins, is not topped up again');
});
