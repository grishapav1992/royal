import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { BASE_USDC, payoutsOpen } from '../../server/chain-gateway/config';
import { RECHECK_MS, SAFE_RECHECK_MS } from '../../server/chain-gateway/payouts';
import { TRON_VAULT_V1, tronVaultMatches } from '../../server/chain-gateway/tron-code';
import { moduleMatches, MODULE_V2, MODULE_V3 } from '../../server/chain-gateway/safe';
import type { OfficialSanctions } from '../../server/chain-gateway/sanctions';
import { createTreasurySigner, SignerFault } from '../../server/chain-gateway/signer';
import { chainAttention } from '../../src/shared/chainGatewayAdmin';
import { APPLY, pad, scheduleCall, selector, setPayerCall } from '../../scripts/crypto-gateway/safe-abi';
import { onBase, safeGatewayConfig, safePayments, safeSettingsFile, signingService, turnkeyOf } from './safe-payments';
import { DELAY, DESTINATION, LEGACY_MODULE, LEGACY_V3, order, safeFixture, send, TEST_LIMITS, TWO_PAYOUT_LIMITS, USD } from './safe-fixture';
import { depositAddressForAccount, depositSalt } from '../../server/chain-gateway/address';
import { payoutGasCap, sweepCalldata } from '../../server/chain-gateway/transaction';
import { ARTIFACTS } from './evm-node';

// Payouts on Base itself (chain id 8453). The chain, the money and every key are local: nothing here reaches a real network.

const A = { chainId: 8453, factory: '0x' + 'f'.repeat(40), usdc: BASE_USDC, safe: '0x' + '5'.repeat(40), module: '0x' + 'a'.repeat(40) };
/** The metadata of the build deployed on Base Sepolia. */
const TEST_BUILD_METADATA = 'a26469706673582212202eed70aaa41230256d3723486ca72fdffe2cfbbc4b092d05025f6c79ee0025e564736f6c63430008270033';
const EMPTY_STATUS = { enabled: true, generatedAt: 0, day: '', resetAt: 0, networks: [], reviews: [], reviewTotal: 0, alerts: [], unsavedAlerts: 0 };
type Edit = (network: Record<string, unknown>) => void;
const settings = (edit?: Edit, env: NodeJS.ProcessEnv = {}, chainId = 8453) =>
  safeGatewayConfig({ ...safeSettingsFile({ ...A, chainId }, TEST_LIMITS, n => { onBase(n); edit?.(n); }), mistTrackDailyRequests: 100 }, env);
const payout = (change: Record<string, unknown>): Edit => n => { n.payout = { ...n.payout as object, ...change }; };

/** The official lists as payouts see them (sanctions.test.ts covers the lists themselves). */
function officialLists() {
  const lists = { usable: true, listed: [] as string[] };
  return { lists, official: { check: (address: string) => lists.listed.includes(address) ? true : lists.usable ? false : 'failed',
    usable: () => lists.usable, status: () => [] } as unknown as OfficialSanctions };
}

test('the settings of Base: a payout block only with the Safe, MistTrack and the issuer blacklist; a name with another chain id is refused', () => {
  const [accepted] = settings().networks;
  assert.deepEqual([accepted.payoutError, accepted.payout?.safe, accepted.payout?.risk], [undefined, { module: A.module, delay: Number(DELAY) }, 'misttrack']);
  for (const [edit, error] of [
    [payout({ safe: undefined }), 'Invalid payout.safe for base: players are paid only from a Safe with the payout module here'],
    [payout({ risk: 'testnet-skip' }), 'Invalid payout.risk for base'],
    [payout({ autoApproveUnits: '1000000' }), 'Invalid payout.safe for base: autoApproveUnits must be "0": the owner approves every payout'],
    [payout({ txType: 'legacy' }), 'Invalid payout.safe for base: txType must be eip1559'],
    [(n: Record<string, unknown>) => { n.tokens = [{ symbol: 'USDC', contract: A.usdc, decimals: 6 }]; }, 'No token of base has a blacklist check for payouts'],
  ] as const) {
    const [network] = settings(edit).networks;
    assert.deepEqual([network.payout, network.payoutError], [undefined, error]);
  }
  assert.throws(() => settings(n => { n.tokens = [{ symbol: 'USDC', contract: A.usdc, decimals: 6, blacklist: 'none' }]; }), /blacklist none for USDC on base/);
  for (const [id, chainId] of [['base', 1], ['base', 84531], ['ethereum', 8453], ['arbitrum', 1], ['polygon', 1]] as const) {
    const urls = { [`CHAIN_GATEWAY_RPC_${id.toUpperCase()}_PRIMARY`]: 'https://one.invalid', [`CHAIN_GATEWAY_RPC_${id.toUpperCase()}_SECONDARY`]: 'https://two.invalid' };
    assert.throws(() => settings(n => { n.id = id; }, { ...urls, CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: 'true' }, chainId),
      new RegExp(`Payouts on ${id} \\(chain id ${chainId}\\) are not approved`), id + chainId);
  }
  // A production network of the table with another coin than its own: the block is off, nobody is paid.
  const other = settings(n => { n.id = 'ethereum'; }, { CHAIN_GATEWAY_RPC_ETHEREUM_PRIMARY: 'https://one.invalid', CHAIN_GATEWAY_RPC_ETHEREUM_SECONDARY: 'https://two.invalid' }, 1).networks[0];
  assert.equal(other.payout, undefined);
  assert.match(other.payoutError!, /^Invalid payout\.safe for ethereum: the coin must be the USDT 0xdac17f958d2ee523a2206206994597c13d831ec7 with 6 decimals and blacklist usdt$/);
});

test('the switch of Base is closed unless it says true, and the games need it open; a test network never asks for it', () => {
  const open = (env: NodeJS.ProcessEnv, edit?: Edit) => { const c = settings(edit, env); return payoutsOpen(c, c.networks[0]); };
  assert.equal(open({}), false);
  assert.equal(open({ CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: 'false' }), false);
  assert.equal(open({ CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: 'true' }), true);
  assert.equal(open({ CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: 'true' }, payout({ enabled: false })), false, 'the switch opens nothing the file keeps off');
  for (const value of ['1', 'TRUE', 'yes', '']) assert.throws(() => settings(undefined, { CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: value }), /Invalid CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED/);
  // Money that went into the games must have a way out: while payouts are closed, by the switch, in the file or by a refused block, deposits
  // stay in the cashier. The service starts all the same, or closing payouts would also stop what was sent and what arrives.
  const games = (extra: NodeJS.ProcessEnv = {}, edit?: Edit) => settings(edit, { CHAIN_GATEWAY_GAMES_ENABLED: 'true', ...extra }).games;
  const opened = { CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: 'true' };
  assert.deepEqual([games(), games(opened), games(opened, payout({ enabled: false })), games(opened, payout({ safe: undefined }))], [false, true, false, false]);
  assert.throws(() => games(opened, n => { delete n.payout; }), /CHAIN_GATEWAY_GAMES_ENABLED needs a network with payouts/);
  const sepolia = safeGatewayConfig(safeSettingsFile({ ...A, chainId: 84532 }), { CHAIN_GATEWAY_GAMES_ENABLED: 'true' });
  assert.equal(payoutsOpen(sepolia, sepolia.networks[0]), true);
});

test('Base closed by the switch: the Safe and the signer are checked and shown, nobody is paid and no alarm is raised; opened, a payout is paid once', async t => {
  const { official } = officialLists();
  const f = await safePayments(undefined, TEST_LIMITS, { base: { open: false, official } });
  t.after(f.close);
  await f.payouts.step();
  await f.payouts.step();
  let card = await f.card();
  assert.deepEqual([card.block, card.safe?.check.status, card.safe?.sender], ['mainnet', 'ok', f.payer]);
  assert.deepEqual(f.turnkey.s.probes, [8453], 'the signer is proven before anything is opened');
  assert.deepEqual(f.alerts, []);
  assert.deepEqual(chainAttention(await f.payouts.decorate(EMPTY_STATUS), 0), [], 'closed by choice is not a fault in the cabinet');
  const shown = (await f.payouts.player(f.player)).networks;
  assert.deepEqual(shown, [], 'the player is offered no payout there');
  await assert.rejects(f.request(), /Вывод в этой сети сейчас недоступен/);
  assert.deepEqual([f.turnkey.s.signed, await f.balance()], [0, { available: 100n * USD, reserved: 0n }]);

  // The owner opens the network and restarts the service.
  f.config.mainnetPayouts = true;
  f.payouts = f.make();
  await f.payouts.step();
  card = await f.card();
  assert.equal(card.block, null);
  const { id, command } = await f.request();
  assert.equal((await f.row(id)).state, 'approval');
  assert.equal(JSON.parse((await f.row(id)).checks).sanctions, 'clean');
  await f.payouts.step();
  assert.equal(f.turnkey.s.signed, 0, 'nothing is signed before the owner approves');
  await f.approve(command);
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
  assert.equal((await f.txs(id)).length, 1);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 10n * USD);
  assert.deepEqual(await f.balance(), { available: 90n * USD, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('the switch closed again: what waits for a signature stays with the money reserved, a transfer already sent is followed to its end', async t => {
  const { official } = officialLists();
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS, { base: { open: true, official } });
  t.after(f.close);
  const first = await f.request();
  await f.approve(first.command);
  await f.payouts.step();
  assert.equal((await f.row(first.id)).state, 'sending');
  const second = await f.request();
  await f.approve(second.command);
  f.config.mainnetPayouts = false;
  f.payouts = f.make();
  await f.drive();
  assert.equal((await f.row(first.id)).state, 'paid', f.logs.join('\n'));
  assert.deepEqual([(await f.row(second.id)).state, (await f.txs(second.id)).length], ['queued', 0]);
  assert.deepEqual(await f.balance(), { available: 80n * USD, reserved: 10n * USD });
  // Opened again, the same steps are enough: it was the switch that held the payout.
  f.config.mainnetPayouts = true;
  f.payouts = f.make();
  await f.drive();
  assert.equal((await f.row(second.id)).state, 'paid', f.logs.join('\n'));
  assert.deepEqual([(await f.txs(first.id)).length, (await f.txs(second.id)).length], [1, 1]);
});

test('a payout left behind by the market: with the switch closed the remote signer raises its price, a key file with the very same key signs nothing', async t => {
  const { official } = officialLists();
  const f = await safePayments(undefined, TEST_LIMITS, { base: { open: true, official } });
  t.after(f.close);
  // The payer is a key this test has in both forms: behind Turnkey, and in a file.
  const file = () => createTreasurySigner(Uint8Array.from(f.spareSecret), f.spare.address);
  assert.ok(await f.exec(f.module, setPayerCall(f.spare.address)));
  const remote = turnkeyOf({ payer: f.spare.address, worker: { signer: file() } });
  f.payouts = f.make(remote.signer);
  const { id, command } = await f.request();
  await f.approve(command);
  await f.payouts.step();
  assert.equal((await f.txs(id)).length, 1, f.logs.join('\n'));
  const call = () => { const tx = [...f.node.pool.values()].at(-1)!; return [tx.to, tx.value, Buffer.from(tx.data).toString('hex')]; }, sent = call();
  f.node.baseFee = 30_000_000n;
  const wait = async () => { for (let i = 0; i < 20 && (await f.txs(id)).length < 2; i++) { f.advanceClock(60_000); await f.payouts.step(); } };

  f.payouts = f.make(file());
  await wait();
  assert.deepEqual([(await f.card()).block, (await f.row(id)).state, (await f.txs(id)).length], ['kms', 'sending', 1]);

  f.config.mainnetPayouts = false;
  f.payouts = f.make(remote.signer);
  await wait();
  assert.equal((await f.txs(id)).length, 2, f.logs.join('\n'));
  assert.deepEqual(call(), sent, 'the same call of the module, at a higher price');
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 10n * USD);
});

test('Base pays only from the Safe with a remote signer: a key file, a digest signer and a direct payout are refused by the payouts too', async t => {
  const { official } = officialLists();
  const f = await safePayments(undefined, TEST_LIMITS, { base: { open: true, official } });
  t.after(f.close);
  const block = async () => (await f.card()).block;
  f.payouts = f.make(createTreasurySigner(f.spareSecret, f.spare.address));
  assert.equal(await block(), 'kms');
  f.payouts = f.make({ address: f.payer, kind: 'kms', sign: () => Promise.reject(Error('never signs')) });
  assert.equal(await block(), 'kms');
  f.payouts = f.make(f.turnkey.signer);
  assert.equal(await block(), null);
  const settings = f.network.payout as { safe?: unknown }, safe = settings.safe;
  delete settings.safe;
  assert.equal(await block(), 'kms');
  settings.safe = safe;
  const network = f.network as { id: string; chainId: number };
  network.chainId = 1;
  assert.equal(await block(), 'kms');
});

test('Base pays only against official lists that are up to date; a list that goes stale holds what is queued', async t => {
  const alone = await safePayments(undefined, TEST_LIMITS, { base: { open: true } });
  t.after(alone.close);
  await alone.payouts.step();
  assert.deepEqual([(await alone.card()).block, (await alone.card()).blockDetail], ['sanctions', 'lists']);
  assert.deepEqual(alone.alerts.filter(a => a.code === 'payout-settings').map(a => [a.params!.cause, a.params!.detail]), [['sanctions', 'lists']]);
  await assert.rejects(alone.request());

  const { lists, official } = officialLists();
  lists.usable = false;
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS, { base: { open: true, official } });
  t.after(f.close);
  await assert.rejects(f.request());
  await f.payouts.step();
  assert.deepEqual([f.alerts.filter(a => a.code === 'payout-settings').length, (await f.card()).block, (await f.card()).blockDetail], [0, 'sanctions', 'stale'],
    'lists being read have alerts of their own');
  lists.usable = true;
  const { id, command } = await f.request();
  await f.approve(command);
  lists.usable = false;
  await f.drive(2);
  assert.deepEqual([(await f.row(id)).state, (await f.txs(id)).length], ['queued', 0]);
  lists.listed = [DESTINATION]; lists.usable = true;
  // The lists are read again before a signature once the checks are ten minutes old.
  f.advanceClock(RECHECK_MS);
  await f.drive(3);
  assert.deepEqual([(await f.row(id)).state, (await f.txs(id)).length], ['rejected', 0], 'the address was listed meanwhile');
  lists.listed = [];
  const clean = await f.request();
  await f.approve(clean.command);
  await f.drive();
  assert.equal((await f.row(clean.id)).state, 'paid', f.logs.join('\n'));
});

/** The limits with another total of all players in 24 hours, scheduled and applied by the Safe. */
async function setCasinoDay(f: Awaited<ReturnType<typeof safePayments>>, limits: typeof TEST_LIMITS, casinoDay: bigint) {
  assert.ok(await f.exec(f.module, scheduleCall(limits.map((value, i) => i === 3 ? casinoDay : value) as typeof TEST_LIMITS, false)));
  await f.advance(Number(DELAY));
  assert.ok(await f.exec(f.module, APPLY));
}

test('a module on Base that lets out more a day than the settings pays nobody, from the start on; lowered in the Safe, payouts go on', async t => {
  const { official } = officialLists();
  // The owner's mistake: the settings say 1000 a day for all players, the module on chain 5000.
  const f = await safePayments(undefined, TEST_LIMITS, { base: { open: true, official }, settings: payout({ casinoDailyUnits: String(1000n * USD) }) });
  t.after(f.close);
  await f.payouts.step();
  assert.deepEqual([(await f.card()).block, (await f.card()).blockDetail], ['safe', 'limits']);
  await assert.rejects(f.request());
  await setCasinoDay(f, TEST_LIMITS, 1000n * USD);
  await f.drive(6);
  assert.equal((await f.card()).block, null);
  const { id, command } = await f.request();
  await f.approve(command);
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
});

test('limits raised in the Safe after the approval hold the signature; lowered again, the payout goes out after the next full check', async t => {
  const { official } = officialLists();
  const f = await safePayments(undefined, TEST_LIMITS, { base: { open: true, official } });
  t.after(f.close);
  const { id, command } = await f.request();
  await f.approve(command);
  await setCasinoDay(f, TEST_LIMITS, TEST_LIMITS[3] + 1n);
  await f.payouts.step();
  assert.deepEqual([(await f.card()).block, (await f.card()).blockDetail, (await f.txs(id)).length], ['safe', 'limits', 0]);
  await setCasinoDay(f, TEST_LIMITS, TEST_LIMITS[3]);
  await f.payouts.step();
  assert.equal((await f.txs(id)).length, 0, 'the network opens only after everything is read again');
  f.advanceClock(SAFE_RECHECK_MS);
  await f.payouts.step();
  assert.deepEqual([(await f.row(id)).state, (await f.txs(id)).length, (await f.card()).block], ['sending', 1, null], f.logs.join('\n'));
});

test('version 2 of the module, both its builds on Base Sepolia, is accepted on test networks only', () => {
  const v2 = LEGACY_MODULE.deployedBytecode;
  const fill = (code: string) => {
    for (const [name, offsets] of Object.entries(MODULE_V2.immutables)) {
      const word = pad(name === 'safe' ? A.safe : name === 'token' ? A.usdc : DELAY);
      for (const at of offsets) code = code.slice(0, 2 + at * 2) + word + code.slice(2 + at * 2 + 64);
    }
    return code;
  };
  // The build of 17.12 differs only in the compiler's metadata, which ends the code.
  for (const code of [fill(v2), fill(v2.slice(0, -TEST_BUILD_METADATA.length) + TEST_BUILD_METADATA)]) {
    assert.deepEqual([moduleMatches(code, A.safe, A.usdc, DELAY, true), moduleMatches(code, A.safe, A.usdc, DELAY, false)], [true, false]);
    for (const [safe, token, delay] of [[A.usdc, A.usdc, DELAY], [A.safe, A.safe, DELAY], [A.safe, A.usdc, DELAY + 1n]] as const) {
      assert.equal(moduleMatches(code, safe, token, delay, true), false);
    }
  }
  const current = (ARTIFACTS.contracts.RoyalSafePayoutModule as { deployedBytecode: string }).deployedBytecode;
  assert.equal(moduleMatches(fill(current), A.safe, A.usdc, DELAY, true), false, 'the offsets of version 2 fit no other code');
});

test('version 3 of the module and the first TRON vault are accepted on test networks only', () => {
  const fill = (code: string, places: Record<string, readonly number[]>, words: Record<string, string>) => {
    for (const [name, offsets] of Object.entries(places)) for (const at of offsets) code = code.slice(0, 2 + at * 2) + words[name] + code.slice(2 + at * 2 + 64);
    return code;
  };
  const words = { safe: pad(A.safe), token: pad(A.usdc), delay: pad(DELAY) };
  const v3 = fill(LEGACY_V3.RoyalSafePayoutModuleV3.deployedBytecode, MODULE_V3.immutables, words);
  assert.deepEqual([true, false].map(test => moduleMatches(v3, A.safe, A.usdc, DELAY, test)), [true, false]);
  assert.equal(moduleMatches(v3, A.safe, A.usdc, DELAY + 1n, true), false);
  const vault = fill(LEGACY_V3.RoyalTronVaultV1.deployedBytecode, TRON_VAULT_V1.immutables, words);
  assert.deepEqual([true, false].map(test => tronVaultMatches(vault, A.usdc, Number(DELAY), test)), [true, false]);
  assert.equal(tronVaultMatches(vault, A.safe, Number(DELAY), true), false);
});

test('the payouts refuse the build of Base Sepolia on Base, and go on with it on a test network', async t => {
  const { official } = officialLists();
  for (const [base, expected] of [[{ open: true, official }, ['safe', 'code']], [undefined, [null, null]]] as const) {
    const f = await safePayments(undefined, TEST_LIMITS, { ...(base ? { base } : {}), legacy: true });
    t.after(f.close);
    await f.payouts.step();
    const card = await f.card();
    assert.deepEqual([card.block, card.blockDetail], expected);
    if (base) continue;
    const { id, command } = await f.request();
    await f.approve(command);
    await f.drive();
    assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
  }
});

test('on the real USDC of Base: a deposit is swept into the Safe, the module pays from the Safe, the issuer blacklist refuses a player, a pause of the token holds the money', async t => {
  const { official } = officialLists();
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS, { base: { open: true, official, usdc: true } });
  t.after(f.close);
  assert.equal(f.node.usdc, BASE_USDC);
  const token = (text: string, args = '') => f.node.simulate(f.stranger.address, BASE_USDC, selector(text) + args);
  const role = async (text: string) => '0x' + (await token(text)).value.slice(-40);
  assert.equal(await f.node.tokenBalance(BASE_USDC, f.safe), 2000n * USD);

  // 0. A deposit: the player pays to the address of the cashier, the gas payer sweeps it into the Safe.
  const account = randomUUID(), address = depositAddressForAccount(f.node.factory, account);
  await f.mint(25n * USD, address);
  assert.ok(await send(f.node, f.gas, f.node.factory, sweepCalldata([depositSalt(account)], BASE_USDC)));
  assert.deepEqual([await f.node.tokenBalance(BASE_USDC, address), await f.node.tokenBalance(BASE_USDC, f.safe)], [0n, 2025n * USD]);

  // 1. An ordinary payout, within the gas one payout may use.
  const first = await f.request();
  await f.approve(first.command);
  await f.drive();
  assert.equal((await f.row(first.id)).state, 'paid', f.logs.join('\n'));
  const [sent] = await f.txs(first.id), receipt = f.node.receipts.get(String(sent.hash))!;
  const gas = BigInt(receipt.gasUsed as string);
  assert.ok(gas > 100_000n && gas < payoutGasCap(f.network), String(gas));
  assert.deepEqual([await f.node.tokenBalance(BASE_USDC, DESTINATION), await f.node.tokenBalance(BASE_USDC, f.safe)], [10n * USD, 2015n * USD]);
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });

  // 2. Circle blocks the player's address: the request ends with the money back.
  const blacklister = await role('blacklister()');
  await f.node.mine([{ to: BASE_USDC, from: blacklister, data: selector('blacklist(address)') + pad(DESTINATION) }]);
  f.node.finalize();
  const listed = await f.request();
  assert.deepEqual([(await f.row(listed.id)).state, (await f.row(listed.id)).end_reason], ['rejected', 'check-blacklist']);
  await f.node.mine([{ to: BASE_USDC, from: blacklister, data: selector('unBlacklist(address)') + pad(DESTINATION) }]);
  f.node.finalize();

  // 3. Circle pauses the token after the approval: nothing is signed, and the payout goes out once it works again.
  const held = await f.request();
  await f.approve(held.command);
  const pauser = await role('pauser()');
  await f.node.mine([{ to: BASE_USDC, from: pauser, data: selector('pause()') }]);
  f.node.finalize();
  await f.drive(3);
  assert.deepEqual([(await f.row(held.id)).state, (await f.txs(held.id)).length], ['queued', 0]);
  await f.node.mine([{ to: BASE_USDC, from: pauser, data: selector('unpause()') }]);
  f.node.finalize();
  f.advanceClock(15 * 60_000);
  await f.drive();
  assert.equal((await f.row(held.id)).state, 'paid', f.logs.join('\n'));
  assert.deepEqual(await f.balance(), { available: 80n * USD, reserved: 0n });
});

test('Turnkey refuses on Base: the reserve server, made the payer by the Safe, signs there and the waiting payout is paid once', async t => {
  const { official } = officialLists();
  const f = await safePayments(undefined, TEST_LIMITS, { base: { open: true, official } });
  t.after(f.close);
  const own = await signingService(t, f);
  f.payouts = f.make(f.turnkey.signer, own.signer);
  const { id, command } = await f.request();
  await f.approve(command);
  f.turnkey.s.fail = new SignerFault('Turnkey refused: credentials', 'credentials');
  await f.drive(2);
  assert.deepEqual([(await f.card()).block, (await f.row(id)).state], ['stopped', 'queued']);
  assert.ok(await f.exec(f.module, setPayerCall(f.spare.address)));
  f.payouts = f.make(own.signer);
  await f.payouts.step();
  const card = await f.card();
  assert.deepEqual([card.signer, card.block], ['server', 'stopped']);
  await f.payouts.resume(randomUUID(), { network: 'base', stopSeq: card.stop!.seq, commandId: randomUUID(), reason: 'Перешёл на запасной сервер' });
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
  assert.equal(own.lines.filter(line => line.includes('signed pay,')).length, 1);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 10n * USD);
});

test('the first stage of docs/crypto-gateway-mainnet-limits.md on Base: the settings take it, and the real USDC leaves the Safe up to 2 000 a day', async () => {
  const limits: typeof TEST_LIMITS = [USD, 2000n * USD, 2000n * USD, 2000n * USD, 2000n * USD, 1n, 2000n, 2000n, 2500n], delay = 86_400n;
  const f = await safeFixture({ chainId: 8453, token: 'base', limits, delay });
  await f.mint(10_000n * USD);
  assert.equal(settings(payout({ minUnits: String(50n * USD), maxUnits: String(500n * USD), playerDailyUnits: String(500n * USD),
    casinoDailyUnits: String(limits[3]), riskReviewScore: 71, minTipGwei: '0.002', lowGasBalance: '0.002', safe: { module: A.module, delay: Number(delay) } })).networks[0].payoutError, undefined);
  for (const [id, player] of [['1', 'a'], ['2', 'b'], ['3', 'c'], ['4', 'd']]) assert.ok(await f.pay(order(id, 500n, player)), player);
  assert.equal(await f.pay(order('5', 1n, 'e')), false, 'the day of the casino is used up');
  assert.equal(await f.node.tokenBalance(BASE_USDC, f.safe), 8_000n * USD);
  await f.advance(86_401);
  assert.ok(await f.pay(order('6', 500n, 'a')), 'the same player the next day');
});
