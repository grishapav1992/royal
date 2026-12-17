import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createTreasurySigner, SignerFault, type PayoutSigner, type TransactionPayoutSigner } from '../../server/chain-gateway/signer';
import { signedRaw, signingDigest, type SweepTxFields } from '../../server/chain-gateway/transaction';
import { MODULE_SELECTORS, SAFE_PROBE_CALL } from '../../server/chain-gateway/safe';
import { ChainDepositStore } from '../../server/chain-gateway/deposits';
import { depositAddressForAccount } from '../../server/chain-gateway/address';
import { CHAIN_ALERT_LEVEL, CHAIN_PAYOUT_SAFE_TEXT, chainAlertText, chainAttention, chainPayoutStopText, chainSafeLines,
  SAFE_OLD_KEY_TEXT } from '../../src/shared/chainGatewayAdmin';
import { CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT } from '../../src/shared/chainPayouts';
import { safeGatewayConfig, safePayments, safeSettingsFile } from './safe-payments';
import { DELAY, DESTINATION, deploySafe, fieldsFor, order, TEST_LIMITS, TWO_PAYOUT_LIMITS, USD } from './safe-fixture';
import { COMPILED } from './evm-node';
import { APPLY, PAUSE, pad, scheduleCall, selector, setPayerCall } from '../../scripts/crypto-gateway/safe-abi';

const SENTINEL = '0x0000000000000000000000000000000000000001';
const EMPTY_STATUS = { enabled: true, generatedAt: 0, day: '', resetAt: 0, networks: [], reviews: [], reviewTotal: 0, alerts: [], unsavedAlerts: 0 };
type Harness = Awaited<ReturnType<typeof safePayments>>;
/** The Safe lifts the pause: new limits with resume, then applyPending after the module's delay. */
async function resume(f: Harness, limits = TEST_LIMITS) {
  assert.ok(await f.exec(f.module, scheduleCall(limits, true)));
  await f.advance(Number(DELAY));
  return f.exec(f.module, APPLY);
}
const stop = async (f: Harness) => (await f.db.prepare('SELECT stopped_reason FROM chain_payout_networks WHERE network=?').get('local'))?.stopped_reason ?? null;
const pooled = (f: Harness, hash: string) => {
  const tx = [...f.node.pool.values()].find(t => t.hash === hash)!;
  return { to: tx.to, value: tx.value, data: '0x' + Buffer.from(tx.data).toString('hex') };
};

test('a Safe payout needs only the owner approval: the payout key calls the module, survives lost replies and pays once', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, command } = await f.request();
  assert.equal((await f.row(id)).state, 'approval');
  assert.equal((await f.card()).safe?.check.status, 'ok');
  await f.approve(command);
  f.lose.replies = 2;
  await f.payouts.step();
  assert.equal((await f.row(id)).state, 'sending', f.logs.join('\n'));
  const [sent] = await f.txs(id);
  assert.equal(sent.sender, f.payer);
  assert.equal(Number(sent.nonce), 0);
  const call = pooled(f, String(sent.hash));
  assert.deepEqual([call.to, call.value], [f.module, 0n]);
  assert.ok(call.data.startsWith(MODULE_SELECTORS.pay));
  assert.equal((await f.row(id)).treasury, f.safe);
  assert.equal((await f.row(id)).sender, f.payer);
  assert.equal(f.lose.replies, 0);
  f.payouts = f.make();
  assert.equal((await f.approve(command)).replayed, true);
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
  assert.equal((await f.txs(id)).length, 1);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 10n * USD);
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.safe), 1990n * USD);
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.payer), 0n);
  assert.equal(await f.spent(), 10n * USD);
  assert.deepEqual(await f.balance(), { available: 90n * USD, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
  const saved = await f.db.prepare('SELECT treasury,sender,next_nonce FROM chain_payout_networks WHERE network=?').get('local');
  assert.deepEqual([saved?.treasury, saved?.sender, Number(saved?.next_nonce)], [f.safe, f.payer, 1]);
  // The owner's card: the Safe, the module, the payout key, the module's state and limits, what is left today and the last check.
  const card = await f.card();
  assert.equal(card.block, null);
  assert.deepEqual([card.safe?.safe, card.safe?.module, card.safe?.sender, card.safe?.check.status], [f.safe, f.module, f.payer, 'ok']);
  assert.deepEqual([card.safe?.view?.payer, card.safe?.view?.paused, card.safe?.view?.limits?.maximum, card.safe?.view?.limits?.withdrawals],
    [f.payer, false, String(500n * USD), 1]);
  const lines = chainSafeLines(card.safe!, units => String(Number(BigInt(units)) / Number(USD)), () => 'сейчас');
  assert.deepEqual(lines.map(l => l.title), ['Safe с деньгами игроков', 'Модуль вывода', 'Ключ выводов (плательщик модуля)', 'Состояние модуля',
    'Лимиты модуля', 'Осталось сейчас', 'Если ключ выводов украдут', 'Модуль прочитан', 'Проверка в сети']);
  assert.equal(lines[3].value, 'работает');
  assert.match(lines[4].value, /^одна выплата от 1 до 500 USDC и не больше 5% баланса Safe; игрок за 24 часа до 1000 USDC \(10%\) и не больше 1 вывода/);
  assert.match(lines[5].value, /^казино за 24 часа [0-9.]+ из [0-9.]+ USDC, сверх остатка [0-9.]+ USDC, одна выплата до [0-9.]+ USDC$/);
  // The worst case if the payout key is stolen: the casino's day at the balance the module was read with (20% of 2000 USDC), below the
  // 1000 USDC above the reserve.
  assert.match(lines[6].value, /^за 24 часа можно потерять не больше 400 USDC: так устроены лимиты модуля\./);
  assert.equal(lines.at(-1)!.value, 'пройдена сейчас');
});

test('the settings accept Safe mode only on a test chain id, with EIP-1559, one USDC, no automatic approval and a module of its own', () => {
  const a = { chainId: 84532, factory: '0x' + 'f'.repeat(40), usdc: '0x' + 'c'.repeat(40), safe: '0x' + '5'.repeat(40), module: '0x' + 'a'.repeat(40) };
  const parse = (edit?: (n: Record<string, unknown>) => void) => safeGatewayConfig(safeSettingsFile(a, TEST_LIMITS, edit)).networks[0];
  const accepted = parse();
  assert.deepEqual(accepted.payout?.safe, { module: a.module, delay: Number(DELAY) });
  assert.equal(accepted.payout?.treasury, a.safe);
  assert.equal(accepted.payout?.autoApproveUnits, 0n);
  const payout = (change: Record<string, unknown>) => (n: Record<string, unknown>) => { n.payout = { ...n.payout as object, ...change }; };
  for (const [edit, error] of [
    [payout({ autoApproveUnits: '1000000' }), 'Invalid payout.safe for local: autoApproveUnits must be "0": the owner approves every payout'],
    [payout({ txType: 'legacy' }), 'Invalid payout.safe for local: txType must be eip1559'],
    [payout({ safe: { module: a.safe, delay: 60 } }), 'Invalid payout.safe for local: module is another address of the network'],
    [payout({ safe: { module: a.usdc, delay: 60 } }), 'Invalid payout.safe for local: module is another address of the network'],
    [payout({ safe: { module: a.factory, delay: 60 } }), 'Invalid payout.safe for local: module is another address of the network'],
    [payout({ safe: { module: '0x' + '0'.repeat(40), delay: 60 } }), 'Invalid payout.safe for local: module is another address of the network'],
    [payout({ safe: { module: 'a', delay: 60 } }), 'Invalid payout.safe for local: module is not an address'],
    [payout({ safe: { module: '0x' + 'aB'.repeat(20), delay: 60 } }), 'Invalid payout.safe for local: module is not an address'],
    [payout({ safe: { module: a.module, delay: 60, payer: a.module } }), 'Invalid payout.safe for local: give { "module": "0x...", "delay": <seconds> }'],
    [payout({ safe: { module: a.module } }), 'Invalid payout.safe for local: give { "module": "0x...", "delay": <seconds> }'],
    [payout({ safe: a.module }), 'Invalid payout.safe for local: give { "module": "0x...", "delay": <seconds> }'],
    ...['60', 0, -1, 1.5, 2_592_001, null, 1e21, true].map(delay => [payout({ safe: { module: a.module, delay } }),
      'Invalid payout.safe for local: delay must be whole seconds from 1 to 2592000'] as const),
    [(n: Record<string, unknown>) => { n.tokens = [...n.tokens as object[], { symbol: 'USDT', contract: '0x' + 'd'.repeat(40), decimals: 6, blacklist: 'usdt' }]; },
      'Invalid payout.safe for local: the payout tokens must be exactly one USDC with 6 decimals'],
    [(n: Record<string, unknown>) => { n.tokens = [{ symbol: 'USDC', contract: a.usdc, decimals: 18, blacklist: 'circle' }]; },
      'Invalid payout.safe for local: the payout tokens must be exactly one USDC with 6 decimals'],
  ] as const) {
    const parsed = parse(edit);
    assert.deepEqual([parsed.payout, parsed.payoutError], [undefined, error]);
  }
  assert.deepEqual(parse(payout({ safe: { module: a.module, delay: 2_592_000 } })).payout?.safe, { module: a.module, delay: 2_592_000 });
  // The module is never the gas payer of sweeps either (it would share that account's nonces).
  const gasPaid = safeGatewayConfig({ ...safeSettingsFile(a), gasPayer: a.module }).networks[0];
  assert.deepEqual([gasPaid.payout, gasPaid.payoutError], [undefined, 'Invalid payout.safe for local: module is another address of the network']);
  // A local network on a production chain id refuses the payout block whole, Safe mode included.
  assert.throws(() => parse(n => { n.chainId = 8453; }), /Payouts on local \(chain id 8453\) need the Safe payout module/);
});

test('the on-chain check holds new signatures while the Safe, the module or the payout key do not fit, and lifts by itself once fixed', async t => {
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS);
  t.after(f.close);
  const cases: [cause: string, breakIt: () => Promise<boolean>, fix: () => Promise<boolean>][] = [
    ['paused', () => f.exec(f.module, PAUSE), () => resume(f, TWO_PAYOUT_LIMITS)],
    ['module', () => f.exec(f.safe, selector('disableModule(address,address)') + pad(SENTINEL) + pad(f.module)),
      () => f.exec(f.safe, selector('enableModule(address)') + pad(f.module))],
    ['payer', () => f.exec(f.module, setPayerCall(f.spare.address)), () => f.exec(f.module, setPayerCall(f.payer))],
    ['owner', () => f.exec(f.safe, selector('addOwnerWithThreshold(address,uint256)') + pad(f.payer) + pad(1n)),
      () => f.exec(f.safe, selector('removeOwner(address,address,uint256)') + pad(SENTINEL) + pad(f.payer) + pad(1n))],
  ];
  for (const [cause, breakIt, fix] of cases) {
    const { id, command } = await f.request();
    await f.approve(command);
    assert.ok(await breakIt(), cause);
    const alerts = f.alerts.length;
    await f.drive(2);
    const card = await f.card();
    assert.deepEqual([card.block, card.blockDetail, card.safe?.check.status, card.safe?.check.cause], ['safe', cause, 'mismatch', cause], cause);
    assert.equal((await f.row(id)).state, 'queued', cause);
    assert.equal((await f.txs(id)).length, 0, cause);
    assert.equal((await f.balance()).reserved, 10n * USD, cause);
    // One alert of the owner with what to fix; no stop is written and Turnkey is not involved.
    const raised = f.alerts.slice(alerts).filter(a => a.code === 'payout-safe');
    assert.equal(raised.length, 1, cause);
    assert.deepEqual(raised[0].params, { cause, module: f.module, safe: f.safe, payer: f.payer }, cause);
    assert.equal(await stop(f), null, cause);
    const text = chainAlertText({ id: 1, day: '', network: 'local', key: cause, code: 'payout-safe', params: raised[0].params, firstAt: 0, lastAt: 0,
      repeats: 1 }, 'Local Safe', units => units);
    assert.match(text!.title, /^Сеть Local Safe: вывод остановлен, /, cause);
    assert.match(text!.advice, /Проверка повторяется раз в 10 минут, после исправления вывод продолжится сам\.$/, cause);
    const status = await f.payouts.decorate(EMPTY_STATUS);
    assert.ok(chainAttention(status, 0).some(a => a.level === 'critical' && a.text.startsWith('Сеть Local Safe: вывод остановлен, ')), cause);
    // A new request is refused while the network is blocked.
    await assert.rejects(f.payouts.create(f.player, { id: randomUUID(), network: 'local', token: 'USDC', address: DESTINATION, amountUnits: String(USD) }));
    assert.ok(await fix(), cause);
    await f.drive(10);
    assert.equal((await f.row(id)).state, 'paid', cause + '\n' + f.logs.join('\n'));
    assert.equal((await f.card()).block, null, cause);
    assert.equal((await f.card()).safe?.check.status, 'ok', cause);
    await f.advance(86_400);
    f.advanceClock(86_400_000);
  }
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 40n * USD);
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('the full check refuses a module of another Safe, another token or another build, and an address without the module', async t => {
  const f = await safePayments();
  t.after(f.close);
  const configured = f.network.payout!.safe!.module;
  const otherSafe = await deploySafe(f.node, [f.stranger.address]);
  const otherToken = await f.node.deploy(COMPILED.TestStableToken.bytecode);
  const deploy = (safe: string, token: string) => f.node.deploy(COMPILED.RoyalSafePayoutModule.bytecode
    + [safe, token, f.payer, DELAY, ...TEST_LIMITS].map(pad).join(''));
  for (const [cause, module] of [['safe', await deploy(otherSafe, f.node.usdc)], ['token', await deploy(f.safe, otherToken)],
    ['code', otherToken], ['code', '0x' + '7'.repeat(40)]] as const) {
    f.network.payout!.safe!.module = module;
    f.payouts = f.make();
    await f.payouts.step();
    const card = await f.card();
    assert.deepEqual([card.block, card.blockDetail, card.safe?.module], ['safe', cause, module], cause + ' ' + module);
    assert.equal(f.alerts.at(-1)?.code, 'payout-safe');
    assert.equal(f.alerts.at(-1)?.params?.cause, cause);
    await assert.rejects(f.request(), /недоступен/);
  }
  f.network.payout!.safe!.module = configured;
  f.payouts = f.make();
  const { id, command } = await f.request();
  await f.approve(command);
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
});

test('providers that disagree on the module are an outage that retries: no mismatch, no alert of the owner, no stop', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, command } = await f.request();
  await f.approve(command);
  const rpc = f.node.rpc.bind(f.node);
  let calls = 0;
  f.node.rpc = async (method, params, lag) => {
    const call = params[0] as { to?: string; data?: string } | undefined;
    // Every second answer of payer() names another account: the two providers never agree.
    if (method === 'eth_call' && call?.data === MODULE_SELECTORS.payer && ++calls % 2 === 0) return '0x' + pad(f.spare.address);
    return rpc(method, params, lag);
  };
  const alerts = f.alerts.length;
  await f.drive(3);
  const card = await f.card();
  assert.equal(card.block, null);
  assert.equal(card.wait?.reason, 'safe');
  assert.equal(card.safe?.check.status, 'outage');
  assert.equal((await f.txs(id)).length, 0);
  assert.equal(f.alerts.slice(alerts).some(a => a.code === 'payout-safe'), false);
  assert.equal(await stop(f), null);
  f.node.rpc = rpc;
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
  assert.equal((await f.card()).wait, null);
});

test('replacing the payout key: pause, setPayer and resume through the Safe; the new key signs from its own nonce', async t => {
  const f = await safePayments();
  t.after(f.close);
  const first = await f.request();
  await f.approve(first.command);
  await f.drive();
  assert.equal((await f.row(first.id)).state, 'paid');
  // The owner pauses, names the new key, and restarts the payment service with it (here a key file of a test network).
  assert.ok(await f.exec(f.module, PAUSE));
  assert.ok(await f.exec(f.module, setPayerCall(f.spare.address)));
  f.payouts = f.make(createTreasurySigner(f.spareSecret, f.spare.address));
  await f.payouts.step();
  const paused = await f.card();
  assert.deepEqual([paused.block, paused.blockDetail, paused.safe?.sender], ['safe', 'paused', f.spare.address]);
  assert.ok(await resume(f));
  // Until the next check (every 10 minutes while it fails) the network takes no request; then it opens by itself.
  await assert.rejects(f.request(), /недоступен/);
  await f.advance(86_400);
  f.advanceClock(86_400_000);
  await f.payouts.step();
  assert.equal((await f.card()).block, null);
  const second = await f.request();
  await f.approve(second.command);
  await f.drive();
  assert.equal((await f.row(second.id)).state, 'paid', f.logs.join('\n'));
  const [tx] = await f.txs(second.id);
  assert.deepEqual([tx.sender, Number(tx.nonce)], [f.spare.address, 0]);
  assert.equal((await f.row(second.id)).sender, f.spare.address);
  const saved = await f.db.prepare('SELECT sender,next_nonce FROM chain_payout_networks WHERE network=?').get('local');
  assert.deepEqual([saved?.sender, Number(saved?.next_nonce)], [f.spare.address, 1]);
  // The first payout keeps its own sender and nonce.
  assert.deepEqual([(await f.row(first.id)).sender, Number((await f.row(first.id)).nonce)], [f.payer, 0]);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 20n * USD);
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('Turnkey in Safe mode: its signing address must be the module payer, and its daily check names the module', async t => {
  const f = await safePayments();
  t.after(f.close);
  const key = createTreasurySigner(f.spareSecret, f.spare.address);
  const probes: [number, readonly string[] | undefined][] = [], signed: SweepTxFields[] = [];
  const turnkey: TransactionPayoutSigner = { address: f.spare.address, kind: 'turnkey', organizationId: randomUUID(),
    async signTransaction(fields) { signed.push(fields); return key.sign(signingDigest(fields)); },
    async probe(chainId, modules) { probes.push([chainId, modules]); return { organizationName: 'Royal test', userName: 'payouts' }; } };
  f.payouts = f.make(turnkey);
  const { id, command } = await f.request();
  assert.deepEqual(probes, [[84532, [f.module]]]);
  await f.approve(command);
  await f.drive(2);
  // signWith is not the module's payer: nothing is signed and the owner hears what to fix; this is no refusal of Turnkey.
  const card = await f.card();
  assert.deepEqual([card.block, card.blockDetail], ['safe', 'payer']);
  assert.equal(signed.length, 0);
  assert.equal(await stop(f), null);
  assert.ok(await f.exec(f.module, setPayerCall(f.spare.address)));
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
  assert.equal(signed.length, 1);
  assert.deepEqual([signed[0].to, signed[0].type, signed[0].chainId], [f.module, 2, 84532n]);
  assert.ok(signed[0].data.startsWith(MODULE_SELECTORS.pay));
  assert.equal(SAFE_PROBE_CALL, MODULE_SELECTORS.pay + '0'.repeat(320));
});

test('the payout key is never the Safe, the module, the factory or the gas payer of sweeps: the network is off with cause treasury', async t => {
  const f = await safePayments();
  t.after(f.close);
  const config = f.config as { gasPayer?: string };
  for (const [address, gasPayer] of [[f.safe], [f.module], [f.node.factory], [f.spare.address, f.spare.address]] as [string, string?][]) {
    if (gasPayer) config.gasPayer = gasPayer;
    f.payouts = f.make({ address, kind: 'kms', sign: () => Promise.reject(Error('never signs')) });
    const card = await f.card();
    assert.equal(card.block, 'treasury', address);
    await assert.rejects(f.request(), /недоступен/);
  }
  // The same key while it is not the gas payer of sweeps is a payout key like any other.
  delete config.gasPayer;
  f.payouts = f.make({ address: f.spare.address, kind: 'kms', sign: () => Promise.reject(Error('never signs')) });
  assert.notEqual((await f.card()).block, 'treasury');
  f.payouts = f.make(f.worker.signer);
  const { id, command } = await f.request();
  await f.approve(command);
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
});

test('a pause before signing preserves the reserve, and the player can still cancel', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, command } = await f.request();
  await f.approve(command);
  assert.ok(await f.exec(f.module, PAUSE));
  await f.drive();
  assert.equal((await f.row(id)).state, 'queued');
  assert.equal((await f.txs(id)).length, 0);
  assert.equal((await f.balance()).reserved, 10n * USD);
  await f.payouts.cancel(f.player, id);
  assert.deepEqual(await f.balance(), { available: 100n * USD, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('a pause mined ahead of an already signed payout reverts it and refunds the reserve once', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, command } = await f.request();
  await f.approve(command);
  await f.payouts.step();
  assert.equal((await f.row(id)).state, 'sending');
  f.node.baseFee = 40_000_000n;
  assert.ok(await f.exec(f.module, PAUSE));
  assert.equal(f.node.pool.size, 1);
  f.node.baseFee = 10_000_000n;
  await f.drive();
  assert.equal((await f.row(id)).state, 'failed');
  assert.equal((await f.row(id)).end_reason, 'reverted');
  assert.equal(await f.spent(), 0n);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 0n);
  assert.deepEqual(await f.balance(), { available: 100n * USD, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('a stuck Safe payment is replaced by a zero-value self-transfer of the payout key, preserving Safe USDC', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, command } = await f.request();
  await f.approve(command);
  await f.payouts.step();
  f.node.baseFee = 30_000_000n;
  await f.node.mine();
  f.advanceClock(3_600_000);
  await f.payouts.cancelStuck(randomUUID(), { ...command, commandId: randomUUID(), reason: 'Локальная отмена зависшего вывода' });
  await f.drive();
  assert.equal((await f.row(id)).state, 'cancelled', f.logs.join('\n'));
  const txs = await f.txs(id);
  assert.equal(txs.length, 2);
  assert.equal(txs[1].kind, 'cancel');
  assert.equal(txs[1].sender, f.payer);
  assert.equal(f.node.receipts.get(String(txs[1].hash))?.to, f.payer);
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.safe), 2000n * USD);
  assert.equal(await f.spent(), 0n);
  assert.deepEqual(await f.balance(), { available: 100n * USD, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('a replaced Safe payment keeps the same module call at a higher price', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, command } = await f.request();
  await f.approve(command);
  await f.payouts.step();
  const [first] = await f.txs(id);
  const call = pooled(f, String(first.hash)), price = f.node.pool.get(f.payer + '|0')!.maxFee;
  // The market rises above the signed price; no block is made until the replacement is sent.
  f.node.baseFee = 30_000_000n;
  for (let i = 0; i < 20 && (await f.txs(id)).length < 2; i++) {
    f.advanceClock(60_000);
    await f.payouts.step();
  }
  const txs = await f.txs(id);
  assert.ok(txs.length >= 2, f.logs.join('\n'));
  const replaced = f.node.pool.get(f.payer + '|0')!;
  assert.equal(replaced.hash, txs.at(-1)!.hash);
  assert.deepEqual(pooled(f, replaced.hash), call);
  assert.ok(replaced.maxFee > price);
  assert.ok(txs.every(tx => tx.sender === f.payer && Number(tx.nonce) === 0 && tx.kind === 'transfer'));
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 10n * USD);
});

test('an automatic approval left from before Safe mode is never signed: the payout goes back to the owner and the next one goes', async t => {
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS);
  t.after(f.close);
  const automatic = await f.request();
  f.advanceClock(1000);
  const approved = await f.request();
  await f.approve(automatic.command);
  await f.approve(approved.command);
  // As if approved automatically before Safe mode: in Safe mode only the owner's approval counts.
  await f.db.prepare("UPDATE chain_payouts SET approval='auto' WHERE id=?").run(automatic.id);
  await f.drive();
  assert.equal((await f.row(approved.id)).state, 'paid', f.logs.join('\n'));
  assert.equal((await f.row(automatic.id)).state, 'approval');
  assert.equal((await f.row(automatic.id)).approval, null);
  assert.equal((await f.txs(automatic.id)).length, 0);
  assert.equal(f.alerts.some(a => a.code === 'payout-call'), false);
  assert.deepEqual(await f.balance(), { available: 80n * USD, reserved: 10n * USD });
  // The owner approves it in the cabinet and it leaves.
  await f.approve({ ...automatic.command, commandId: randomUUID() });
  await f.drive();
  assert.equal((await f.row(automatic.id)).state, 'paid', f.logs.join('\n'));
  assert.deepEqual(await f.balance(), { available: 80n * USD, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('migration v13 applies on a database of the previous release, keeps its payouts and applies once', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, command } = await f.request();
  await f.approve(command);
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid');
  // The schema of the previous release: migrations v1 to v12, no sender columns, the nonce index of the treasury.
  await f.db.exec(`DROP INDEX chain_payouts_sender_nonce; ALTER TABLE chain_payouts DROP COLUMN sender; ALTER TABLE chain_payout_networks DROP COLUMN sender,
    DROP COLUMN pause_seq, DROP COLUMN pause_state, DROP COLUMN pause_cause, DROP COLUMN pause_hash, DROP COLUMN pause_nonce, DROP COLUMN pause_at;
    CREATE UNIQUE INDEX chain_payouts_nonce ON chain_payouts(network,treasury,nonce) WHERE nonce IS NOT NULL`);
  await f.db.prepare("DELETE FROM _royal_migrations WHERE id='chain-gateway-payout-sender-v13'").run();
  for (let i = 0; i < 2; i++) {
    const store = new ChainDepositStore(f.wallet, f.config, () => { throw Error('No external scanner'); }, () => 0, () => {});
    await store.ready;
  }
  assert.equal(Number((await f.db.prepare("SELECT count(*) AS n FROM _royal_migrations WHERE id='chain-gateway-payout-sender-v13'").get())!.n), 1);
  const row = await f.row(id);
  assert.deepEqual([row.state, row.treasury, row.sender], ['paid', f.safe, null]);
  assert.equal(await f.db.prepare("SELECT 1 FROM pg_indexes WHERE indexname='chain_payouts_nonce' AND schemaname=current_schema()").get(), undefined);
  const network = await f.db.prepare('SELECT pause_seq,pause_state,pause_cause,pause_hash,pause_nonce,pause_at FROM chain_payout_networks WHERE network=?').get('local');
  assert.deepEqual(network, { pause_seq: null, pause_state: null, pause_cause: null, pause_hash: null, pause_nonce: null, pause_at: null });
  // A row of the previous release counts as a payout of the treasury: a second row with its nonce from the treasury is refused, one from
  // another sending account is not.
  const copy = `INSERT INTO chain_payouts SELECT (jsonb_populate_record(NULL::chain_payouts, to_jsonb(p) || jsonb_build_object('id', ?::text,
    'state', 'cancelled', 'sender', ?::text, 'decision_id', NULL, 'final_hash', NULL))).* FROM chain_payouts p WHERE id=?`;
  await assert.rejects(f.db.prepare(copy).run(randomUUID(), null, id), /chain_payouts_sender_nonce/);
  await assert.rejects(f.db.prepare(copy).run(randomUUID(), f.safe, id), /chain_payouts_sender_nonce/);
  await f.db.prepare(copy).run(randomUUID(), f.payer, id);
});

test('custom two-payment policy: cashier holds slots once, releases cancelled requests and stops a third paid withdrawal before reservation', async t => {
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS);
  t.after(f.close);
  const limits = async () => (await f.payouts.player(f.player)).networks[0];
  const initial = await limits();
  assert.equal(initial.maxUnits, String(100n * USD));
  assert.equal(initial.dailyUnits, String(200n * USD));
  assert.equal(initial.withdrawalsLeft, 2);
  const first = await f.request();
  const replay = await f.payouts.create(f.player, { id: first.id, network: 'local', token: 'USDC', address: DESTINATION, amountUnits: String(10n * USD) });
  assert.equal(replay.id, first.id);
  assert.equal((await limits()).withdrawalsLeft, 1);
  assert.equal((await limits()).leftUnits, String(190n * USD));
  const pending = await f.request();
  await assert.rejects(f.request(), /количество выводов/i);
  await f.payouts.cancel(f.player, pending.id);
  assert.equal((await limits()).withdrawalsLeft, 1);
  for (const request of [first, await f.request()]) {
    await f.approve(request.command);
    await f.drive();
    assert.equal((await f.row(request.id)).state, 'paid', f.logs.join('\n'));
  }
  f.payouts = f.make();
  assert.equal((await limits()).withdrawalsLeft, 0);
  assert.equal((await limits()).leftUnits, '0');
  await assert.rejects(f.request(), /количество выводов/i);
  assert.deepEqual(await f.balance(), { available: 80n * USD, reserved: 0n });
  await f.advance(86_400);
  f.advanceClock(86_400_000);
  assert.equal((await limits()).withdrawalsLeft, 2);
  assert.equal((await limits()).maxUnits, String(99n * USD));
  assert.equal((await limits()).leftUnits, String(198n * USD));
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('custom two-payment policy: concurrent requests cannot book the same slot and rejection frees it even after a day in review', async t => {
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS);
  t.after(f.close);
  const first = await f.request();
  f.advanceClock(86_400_000);
  await f.advance(86_400);
  const create = () => f.payouts.create(f.player, { id: randomUUID(), network: 'local', token: 'USDC',
    address: DESTINATION, amountUnits: String(USD) });
  const result = await Promise.allSettled([create(), create(), create()]);
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1);
  for (const r of result) if (r.status === 'rejected') assert.match(r.reason.message, /количество выводов/i);
  assert.equal((await f.balance()).reserved, 11n * USD);
  await f.payouts.decide(randomUUID(), 'reject', first.command);
  assert.equal((await f.balance()).reserved, USD);
  assert.equal((await f.payouts.player(f.player)).networks[0].withdrawalsLeft, 1);
  await create();
  assert.equal((await f.balance()).reserved, 2n * USD);
});

test('custom two-payment policy: until finality a mined payment takes exactly one slot and its amount only once', async t => {
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS);
  t.after(f.close);
  const { command, id } = await f.request();
  await f.approve(command);
  await f.payouts.step();
  const remaining = async () => (await f.payouts.player(f.player)).networks[0];
  assert.equal((await remaining()).leftUnits, String(190n * USD));
  assert.equal((await remaining()).withdrawalsLeft, 1);
  await f.node.mine();
  assert.equal((await f.row(id)).state, 'sending');
  assert.equal((await remaining()).leftUnits, String(189n * USD));
  assert.equal((await remaining()).withdrawalsLeft, 1);
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid');
  assert.equal((await remaining()).withdrawalsLeft, 1);
  assert.equal((await remaining()).leftUnits, String(189n * USD));
});

test('custom two-payment policy: open holds from all players reduce the surplus and a lower amount can still go through', async t => {
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS);
  t.after(f.close);
  const other = randomUUID();
  await f.wallet.db.prepare('INSERT INTO accounts VALUES (?)').run(other);
  await f.wallet.creditChainDeposit(other, randomUUID(), 'local:0x' + '2'.repeat(64) + ':0', String(100n * USD), { currency: 'usdc' }, async () => {});
  const limits = [...TWO_PAYOUT_LIMITS] as typeof TWO_PAYOUT_LIMITS;
  limits[4] = 1985n * USD;
  assert.ok(await f.exec(f.module, scheduleCall(limits)));
  await f.advance(Number(DELAY));
  assert.ok(await f.exec(f.module, APPLY));
  await f.request();
  const left = (await f.payouts.player(other)).networks[0];
  assert.equal(left.leftUnits, String(5n * USD));
  assert.equal(left.withdrawalsLeft, 2);
  const request = (amount: bigint) => f.payouts.create(other, { id: randomUUID(), network: 'local', token: 'USDC',
    address: DESTINATION, amountUnits: String(amount) });
  await assert.rejects(request(5n * USD + 1n), /лимит/i);
  await request(5n * USD);
  assert.equal((await f.payouts.player(f.player)).networks[0].leftUnits, '0');
  await assert.rejects(f.request(USD), /недоступен/);
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('an inconsistent provider quote or invalid return cannot reserve player funds', async t => {
  const f = await safePayments();
  t.after(f.close);
  const rpc = f.node.rpc.bind(f.node);
  let queries = 0;
  f.node.rpc = async (method, params, lag) => {
    const data = (params[0] as { data?: string })?.data;
    if (method === 'eth_call' && data?.startsWith(selector('quote(bytes32,bytes32)')) && ++queries > 1) return '0x00';
    return rpc(method, params, lag);
  };
  await assert.rejects(f.request(), /проверить лимиты/);
  await assert.rejects(f.request(), /проверить лимиты/);
  assert.equal(queries, 4);
  assert.deepEqual(await f.balance(), { available: 100n * USD, reserved: 0n });
});

test('custom two-payment policy: two 100 USDC requests fit initially but only 90 remains after the first payment, without a partial debit', async t => {
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS);
  t.after(f.close);
  await f.wallet.creditChainDeposit(f.player, randomUUID(), 'local:0x' + '3'.repeat(64) + ':0', String(100n * USD), { currency: 'usdc' }, async () => {});
  const first = await f.request(100n * USD);
  const second = await f.request(100n * USD);
  await f.approve(first.command);
  await f.drive();
  assert.equal((await f.row(first.id)).state, 'paid');
  await f.approve(second.command);
  await f.drive();
  assert.equal((await f.row(second.id)).state, 'queued');
  assert.equal((await f.txs(second.id)).length, 0);
  assert.equal((await f.card()).wait?.reason, 'limit');
  assert.deepEqual(await f.balance(), { available: 0n, reserved: 100n * USD });
  await f.payouts.cancel(f.player, second.id);
  const room = (await f.payouts.player(f.player)).networks[0];
  assert.equal(room.maxUnits, String(95n * USD));
  assert.equal(room.leftUnits, String(90n * USD));
  assert.equal(room.withdrawalsLeft, 1);
  await assert.rejects(f.request(90n * USD + 1n), /лимит/i);
  const smaller = await f.request(90n * USD);
  await f.approve(smaller.command);
  await f.drive();
  assert.equal((await f.row(smaller.id)).state, 'paid', f.logs.join('\n'));
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.safe), 1810n * USD);
  assert.deepEqual(await f.balance(), { available: 10n * USD, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('the default dollar payout takes the only slot until 24 hours after execution, not after request', async t => {
  const f = await safePayments();
  t.after(f.close);
  const limits = async () => (await f.payouts.player(f.player)).networks[0];
  assert.equal((await limits()).minUnits, String(USD));
  await assert.rejects(f.request(USD - 1n), /Минимальная/);
  const first = await f.request(USD);
  assert.equal((await limits()).withdrawalsLeft, 0);
  assert.equal((await limits()).leftUnits, '0');
  await f.advance(86_400);
  f.advanceClock(86_400_000);
  await assert.rejects(f.request(USD), /количество выводов/i);
  await f.payouts.cancel(f.player, first.id);
  const rejected = await f.request(USD);
  await f.payouts.decide(randomUUID(), 'reject', rejected.command);
  assert.equal((await limits()).withdrawalsLeft, 1);
  const paid = await f.request(USD);
  await f.approve(paid.command);
  await f.drive();
  assert.equal((await f.row(paid.id)).state, 'paid');
  f.payouts = f.make();
  const receipt = f.node.receipts.get(String((await f.txs(paid.id))[0].hash))!;
  const paidAt = f.node.times.get(BigInt(String(receipt.blockNumber)))!;
  await f.advance(paidAt + 86_399 - f.time());
  f.advanceClock(86_400_000);
  assert.equal((await limits()).withdrawalsLeft, 0);
  await assert.rejects(f.request(USD), /количество выводов/i);
  assert.deepEqual(await f.balance(), { available: 99n * USD, reserved: 0n });
  await f.advance(1);
  assert.equal((await limits()).withdrawalsLeft, 1);
  await f.request(USD);
  assert.deepEqual(await f.balance(), { available: 98n * USD, reserved: USD });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

/** Gives the payout key to the spare key of the fixture (setPayer through the Safe) and restarts the payment service with `signer`. */
async function sparePayer(f: Harness, signer: PayoutSigner = createTreasurySigner(f.spareSecret, f.spare.address)) {
  assert.ok(await f.exec(f.module, setPayerCall(f.spare.address)));
  f.payouts = f.make(signer);
}
/** One payout of the player from request to paid, then a day later on the service's clock and on the chain. */
async function paidThenNextDay(f: Harness) {
  const first = await f.request();
  await f.approve(first.command);
  await f.drive();
  assert.equal((await f.row(first.id)).state, 'paid', f.logs.join('\n'));
  await f.advance(86_400);
  f.advanceClock(86_400_000);
}
/** The address a thief with the payout key pays to. */
const THIEF = '0x' + '9'.repeat(40);
const pendingNonce = async (f: Harness, address: string) => BigInt(String(await f.node.rpc('eth_getTransactionCount', [address, 'pending'])));
const pauseRow = (f: Harness) => f.db.prepare('SELECT stop_seq,pause_seq,pause_state,pause_cause,pause_hash,pause_nonce FROM chain_payout_networks WHERE network=?')
  .get('local');

test('the service count of payouts per player holds in Safe mode too: the smaller of it and the module count applies at request and at signing', async t => {
  // The module allows two payouts of a player in 24 hours, the settings one.
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS, { withdrawals: 1 });
  t.after(f.close);
  const config = f.config as { playerDailyWithdrawals?: number };
  assert.equal((await f.payouts.player(f.player)).networks[0].withdrawalsLeft, 1);
  const first = await f.request();
  f.advanceClock(1000);
  assert.equal((await f.payouts.player(f.player)).networks[0].withdrawalsLeft, 0);
  await assert.rejects(f.request(), (error: Error & { status?: number }) => error.status === 409
    && error.message === 'Достигнуто максимальное количество выводов за 24 часа.');
  // A second request accepted while the setting was 2 (lowered since, the service restarted with 1) is never signed within the 24 hours.
  config.playerDailyWithdrawals = 2;
  const second = await f.request();
  config.playerDailyWithdrawals = 1;
  f.payouts = f.make();
  await f.approve(first.command);
  await f.approve(second.command);
  await f.drive();
  assert.equal((await f.row(first.id)).state, 'paid', f.logs.join('\n'));
  await f.drive(3);
  assert.equal((await f.row(second.id)).state, 'queued');
  assert.equal((await f.txs(second.id)).length, 0);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 10n * USD);
  assert.deepEqual(await f.balance(), { available: 80n * USD, reserved: 10n * USD });
  // A day after the first one was paid, the second goes.
  await f.advance(86_400);
  f.advanceClock(86_400_000);
  await f.drive();
  assert.equal((await f.row(second.id)).state, 'paid', f.logs.join('\n'));
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('a module deployed with another delay than payout.safe.delay fails the full check with cause delay; the right delay opens the network', async t => {
  const f = await safePayments(undefined, TEST_LIMITS, { settings: n => { ((n.payout as Record<string, unknown>).safe as Record<string, unknown>).delay = 61; } });
  t.after(f.close);
  assert.equal(f.network.payout!.safe!.delay, 61);
  await f.payouts.step();
  const card = await f.card();
  assert.deepEqual([card.block, card.blockDetail, card.safe?.check.status, card.safe?.check.cause], ['safe', 'delay', 'mismatch', 'delay']);
  const raised = f.alerts.filter(a => a.code === 'payout-safe');
  assert.deepEqual(raised.map(a => a.params?.cause), ['delay']);
  const text = chainAlertText({ id: 1, day: '', network: 'local', key: 'delay', code: 'payout-safe', params: raised[0].params!, firstAt: 0, lastAt: 0,
    repeats: 1 }, 'Local Safe', units => units);
  assert.equal(text!.title, 'Сеть Local Safe: вывод остановлен, задержка модуля не совпадает с payout.safe.delay.');
  assert.match(text!.advice, /^Модуль развёрнут с другой задержкой изменений, чем записано в настройках\./);
  await assert.rejects(f.request(), /недоступен/);
  // The owner writes the delay the module was deployed with.
  f.network.payout!.safe!.delay = Number(DELAY);
  f.payouts = f.make();
  const { id, command } = await f.request();
  await f.approve(command);
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
});

test('the short check before signing never lifts a cause only the full check sees: a payout already on its way to signing waits', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, command } = await f.request();
  await f.approve(command);
  // The full check runs again (its daily turn) and finds a delay that differs from the settings.
  f.network.payout!.safe!.delay = Number(DELAY) + 1;
  const internal = f.payouts as unknown as { state(n: unknown): { safe: { nextAt: number; status: string; cause: string | null } };
    checkSafe(n: unknown): Promise<void>; sendNext(n: unknown): Promise<void> };
  internal.state(f.network).safe.nextAt = 0;
  await internal.checkSafe(f.network);
  assert.deepEqual([internal.state(f.network).safe.status, internal.state(f.network).safe.cause], ['mismatch', 'delay']);
  // A signing that passed its guard before the full check ended reaches the short check now: it signs nothing.
  await internal.sendNext(f.network);
  assert.equal((await f.txs(id)).length, 0);
  assert.equal((await f.row(id)).state, 'queued');
  assert.deepEqual([internal.state(f.network).safe.status, internal.state(f.network).safe.cause], ['mismatch', 'delay']);
  const card = await f.card();
  assert.deepEqual([card.block, card.blockDetail], ['safe', 'delay']);
  // Once the settings carry the module's delay, the next full check passes and the payout goes.
  f.network.payout!.safe!.delay = Number(DELAY);
  internal.state(f.network).safe.nextAt = 0;
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
});

test('a foreign nonce of the payout key in Safe mode: the network stops and the key pauses the module once; only the Safe resumes it', async t => {
  const f = await safePayments();
  t.after(f.close);
  await sparePayer(f);
  await paidThenNextDay(f);
  // A thief with the payout key pays an invented player within the module limits: nonce 1 of the key, not through the service.
  assert.ok(await f.call(f.spare, f.payData(order('stolen', 7n, 'invented', THIEF))));
  const second = await f.request();
  await f.approve(second.command);
  const before = f.alerts.length;
  await f.payouts.step();
  assert.equal(await stop(f), 'foreign transaction at nonce 1');
  const raised = f.alerts.slice(before);
  assert.deepEqual(raised.map(a => a.code), ['payout-key', 'payout-safe-pause']);
  assert.deepEqual(raised[1].params, { nonce: '1', module: f.module, payer: f.spare.address, state: 'sent' });
  assert.equal(CHAIN_ALERT_LEVEL['payout-safe-pause'], 'critical');
  const text = chainAlertText({ id: 1, day: '', network: 'local', key: 'x', code: 'payout-safe-pause', params: raised[1].params!, firstAt: 0, lastAt: 0,
    repeats: 1 }, 'Local Safe', units => units)!;
  assert.equal(text.title, 'Сеть Local Safe: ключ выводов использован не через платёжный сервис, номер 1. Ключ выводов поставил модуль вывода на паузу.');
  assert.match(text.advice, /Снять паузу может только Safe\./);
  // Exactly one transaction of the key: pause() of the module at the next nonce, value 0, the four bytes of the selector only.
  const pause = f.node.pool.get(f.spare.address + '|2')!;
  assert.deepEqual(pooled(f, pause.hash), { to: f.module, value: 0n, data: MODULE_SELECTORS.pause });
  assert.equal(MODULE_SELECTORS.pause, '0x8456cb59');
  assert.ok(pause.maxFee <= f.network.payout!.maxFeeWei);
  assert.equal(f.node.pool.size, 1);
  const saved = await pauseRow(f);
  assert.deepEqual([saved?.pause_seq, saved?.pause_state, saved?.pause_hash, Number(saved?.pause_nonce)], [saved?.stop_seq, 'sent', pause.hash, 2]);
  await f.drive(3);
  assert.equal(await f.view(MODULE_SELECTORS.paused), 1n);
  assert.equal((await pauseRow(f))?.pause_state, 'paused');
  const card = await f.card();
  assert.equal(card.stop?.pause?.state, 'paused');
  assert.match(chainPayoutStopText(card.stop), /Модуль на паузе: его поставил ключ выводов\. Снять паузу может только Safe\./);
  // Never again, whatever the time: nothing else is signed for the network while it stays stopped.
  for (let i = 0; i < 3; i++) { f.advanceClock(3_600_000); await f.drive(2); }
  assert.equal(await pendingNonce(f, f.spare.address), 3n);
  assert.equal(f.alerts.filter(a => a.code === 'payout-safe-pause').length, 1);
  assert.equal((await f.txs(second.id)).length, 0);
  assert.equal((await f.row(second.id)).state, 'queued');
  // The owner: a new payout key (setPayer), a resume through the delay, then the stop lifted in the cabinet; the payout goes.
  assert.ok(await f.exec(f.module, setPayerCall(f.payer)));
  assert.ok(await resume(f));
  f.payouts = f.make(f.worker.signer);
  await f.payouts.resume(randomUUID(), { commandId: randomUUID(), network: 'local', stopSeq: Number(card.stop!.seq), reason: 'Ключ выводов заменён' });
  await f.advance(86_400);
  f.advanceClock(86_400_000);
  await f.drive();
  assert.equal((await f.row(second.id)).state, 'paid', f.logs.join('\n'));
  assert.equal((await f.txs(second.id))[0].sender, f.payer);
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('a foreign transaction that took the nonce of a payout in flight: the payout goes to the owner, the network stops and the key pauses the module', async t => {
  const f = await safePayments();
  t.after(f.close);
  await sparePayer(f);
  const { id, command } = await f.request();
  await f.approve(command);
  await f.payouts.step();
  assert.equal((await f.row(id)).state, 'sending');
  // A thief with the payout key takes the payout's nonce 0 at a higher price before it is mined.
  const held = f.node.pool.get(f.spare.address + '|0')!;
  const fields: SweepTxFields = { ...fieldsFor(f.spare.address, f.node, f.module, f.payData(order('stolen', 7n, 'invented', THIEF))), nonce: 0n,
    tip: held.tip * 2n + 1n, maxFee: held.maxFee * 2n + 1n };
  await f.node.accept(signedRaw(fields, f.spare.sign(signingDigest(fields))));
  await f.node.mine();
  f.node.finalize();
  assert.equal(await f.node.tokenBalance(f.node.usdc, THIEF), 7n * USD);
  for (let i = 0; i < 20 && await stop(f) === null; i++) await f.drive(1);
  assert.equal(await stop(f), 'foreign transaction at nonce 0', f.logs.join('\n'));
  assert.equal((await f.row(id)).state, 'approval');
  const pauses = f.alerts.filter(a => a.code === 'payout-safe-pause');
  assert.deepEqual(pauses.map(a => a.params), [{ nonce: '0', module: f.module, payer: f.spare.address, state: 'sent' }]);
  await f.drive(3);
  assert.equal(await f.view(MODULE_SELECTORS.paused), 1n);
  assert.equal((await f.card()).stop?.pause?.state, 'paused');
  // The pause took nonce 1 of the key, and nothing else was signed.
  assert.equal(await pendingNonce(f, f.spare.address), 2n);
  assert.equal((await f.txs(id)).length, 1);
  assert.equal(f.alerts.filter(a => a.code === 'payout-safe-pause').length, 1);
});

test('a refusal of Turnkey to sign the emergency pause tells the owner to pause from the Safe at once, and the pause is never asked again', async t => {
  const f = await safePayments();
  t.after(f.close);
  const key = createTreasurySigner(f.spareSecret, f.spare.address), pauses: SweepTxFields[] = [];
  const turnkey: TransactionPayoutSigner = { address: f.spare.address, kind: 'turnkey', organizationId: randomUUID(),
    async signTransaction(fields) {
      if (fields.data === MODULE_SELECTORS.pause) { pauses.push(fields); throw new SignerFault('Turnkey refused the pause', 'permission'); }
      return key.sign(signingDigest(fields));
    },
    async probe() { return { organizationName: 'Royal test', userName: 'payouts' }; } };
  await sparePayer(f, turnkey);
  await paidThenNextDay(f);
  assert.ok(await f.call(f.spare, f.payData(order('stolen', 7n, 'invented', THIEF))));
  const second = await f.request();
  await f.approve(second.command);
  const before = f.alerts.length;
  await f.payouts.step();
  assert.equal(pauses.length, 1);
  assert.deepEqual([pauses[0].to, pauses[0].data, pauses[0].nonce, pauses[0].type], [f.module, MODULE_SELECTORS.pause, 2n, 2]);
  const raised = f.alerts.slice(before).filter(a => a.code === 'payout-safe-pause');
  assert.deepEqual(raised.map(a => a.params), [{ nonce: '1', module: f.module, payer: f.spare.address, state: 'failed', cause: 'signer' }]);
  const text = chainAlertText({ id: 1, day: '', network: 'local', key: 'x', code: 'payout-safe-pause', params: raised[0].params!, firstAt: 0, lastAt: 0,
    repeats: 1 }, 'Local Safe', units => units)!;
  assert.match(text.title, /Модуль вывода не на паузе: поставить модуль на паузу ключом выводов не вышло: Turnkey не подписал паузу/);
  assert.match(text.advice, /^Немедленно поставь модуль на паузу в Safe: транзакция Safe pause с телефона владельца\./);
  const status = await f.payouts.decorate(EMPTY_STATUS);
  assert.ok(chainAttention(status, 0).some(a => a.level === 'critical' && /Поставь модуль на паузу из Safe немедленно/.test(a.text)));
  assert.match(chainPayoutStopText((await f.card()).stop), /Причина: Turnkey не подписал паузу: отказал или не ответил\. Немедленно поставь модуль/);
  assert.equal(f.node.pool.size, 0);
  assert.equal(await f.view(MODULE_SELECTORS.paused), 0n);
  for (let i = 0; i < 3; i++) { f.advanceClock(3_600_000); await f.drive(2); }
  assert.equal(pauses.length, 1, 'never asked again');
  assert.equal(f.alerts.filter(a => a.code === 'payout-safe-pause').length, 1);
  assert.equal((await f.txs(second.id)).length, 0);
});

test('a pause sent by the payout key that is not on chain after 10 minutes tells the owner to pause from the Safe; it is not sent again', async t => {
  const f = await safePayments();
  t.after(f.close);
  await sparePayer(f);
  await paidThenNextDay(f);
  assert.ok(await f.call(f.spare, f.payData(order('stolen', 7n, 'invented', THIEF))));
  const second = await f.request();
  await f.approve(second.command);
  // The market rises above payout.maxFeeGwei: the pause stays in the pool.
  f.node.baseFee = 2_000_000_000n;
  await f.payouts.step();
  assert.equal((await pauseRow(f))?.pause_state, 'sent');
  f.advanceClock(9 * 60_000);
  await f.payouts.step();
  assert.equal((await pauseRow(f))?.pause_state, 'sent');
  f.advanceClock(60_000);
  await f.payouts.step();
  assert.equal((await pauseRow(f))?.pause_state, 'late');
  const late = f.alerts.filter(a => a.code === 'payout-safe-pause').map(a => a.params?.state);
  assert.deepEqual(late, ['sent', 'late']);
  const text = chainAlertText({ id: 1, day: '', network: 'local', key: 'x', code: 'payout-safe-pause', params: f.alerts.at(-1)!.params!, firstAt: 0, lastAt: 0,
    repeats: 1 }, 'Local Safe', units => units)!;
  assert.match(text.title, /пауза, отправленная ключом выводов, не появилась в сети за 10 минут/);
  assert.match(text.advice, /^Немедленно поставь модуль на паузу в Safe/);
  for (let i = 0; i < 3; i++) { f.advanceClock(3_600_000); await f.payouts.step(); }
  assert.equal(await pendingNonce(f, f.spare.address), 3n, 'one pause only');
  assert.equal(f.alerts.filter(a => a.code === 'payout-safe-pause').length, 2);
});

test('after setPayer a payout still in flight from the previous key cannot be cancelled: the owner hears to return that key or wait', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, command } = await f.request();
  await f.approve(command);
  await f.payouts.step();
  assert.equal((await f.row(id)).sender, f.payer);
  // The payout is stuck below the market; the owner replaces the payout key meanwhile.
  f.node.baseFee = 30_000_000n;
  await f.node.mine();
  await sparePayer(f);
  f.advanceClock(3_600_000);
  await assert.rejects(f.payouts.cancelStuck(randomUUID(), { ...command, commandId: randomUUID(), reason: 'Локальная отмена зависшего вывода' }),
    (error: Error & { status?: number }) => error.status === 409 && error.message === 'Подписать отмену сейчас нельзя: ' + SAFE_OLD_KEY_TEXT);
  assert.equal(SAFE_OLD_KEY_TEXT, 'вывод, отправленный прежним ключом, ещё идёт: верни прежний ключ выводов в модуле (setPayer), пока он не завершится, '
    + 'или дождись его.');
  assert.ok(CHAIN_PAYOUT_SAFE_TEXT.payer.fix.endsWith('Если ' + SAFE_OLD_KEY_TEXT));
  assert.equal((await f.row(id)).cancel_requested_at, null);
  // The previous key back as the payer: the cancel is signed by it at the payout's nonce.
  assert.ok(await f.exec(f.module, setPayerCall(f.payer)));
  f.payouts = f.make(f.worker.signer);
  await f.payouts.cancelStuck(randomUUID(), { ...command, commandId: randomUUID(), reason: 'Локальная отмена зависшего вывода' });
  await f.drive();
  assert.equal((await f.row(id)).state, 'cancelled', f.logs.join('\n'));
  assert.deepEqual(await f.balance(), { available: 100n * USD, reserved: 0n });
});

test('a Safe payout that needs money of a deposit not final yet waits with wait deposit and is signed by itself once the deposit is final', async t => {
  const f = await safePayments();
  t.after(f.close);
  // A larger Safe so one payout may reach 150 USDC (5% of 4000).
  await f.mint(2000n * USD);
  // 100 final and 100 credited at the safe block: a payout of 150 would leave 50, less than the 100 not final yet.
  const tx = '0x' + randomUUID().replaceAll('-', '').padEnd(64, '7'), key = `local:${tx}:0`, units = 100n * USD;
  const address = depositAddressForAccount(f.node.factory, f.player);
  await f.wallet.creditChainDeposit(f.player, randomUUID(), key, String(units), { currency: 'usdc' }, async () => {});
  const now = Date.now();
  await f.db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,created_at)
    VALUES (?,'local',?,?,'USDC',?,?,0,1000,?,?,?,'credited',?)`).run(key, f.player, address, f.node.usdc, tx, '0x' + 'b1'.repeat(32), String(units), units, now);
  await f.db.prepare(`INSERT INTO chain_deposit_finality(id,network,account_id,token,contract,address,tx_hash,raw_amount,units,block_number,block_hash,log_index,state,
    next_try_at,created_at,updated_at,rolled_back_at) VALUES (?,'local',?,'USDC',?,?,?,?,?,1000,?,0,'provisional',?,?,?,NULL)`).run(key, f.player, f.node.usdc,
    address, tx, String(units), units, '0x' + 'b1'.repeat(32), now, now, now);
  const { id, command } = await f.request(150n * USD);
  await f.approve(command);
  await f.drive(3);
  assert.equal((await f.row(id)).state, 'queued');
  assert.equal((await f.txs(id)).length, 0);
  const card = await f.card();
  assert.equal(card.wait?.reason, 'deposit');
  assert.equal(card.queue.depositWait, 1);
  assert.equal((await f.payouts.player(f.player)).payouts[0].text, CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT);
  assert.deepEqual(await f.balance(), { available: 50n * USD, reserved: 150n * USD });
  // The deposit becomes final: the payout is signed and paid by itself.
  await f.db.prepare("UPDATE chain_deposit_finality SET state='final',final_at=? WHERE id=?").run(now, key);
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 150n * USD);
  assert.deepEqual(await f.balance(), { available: 50n * USD, reserved: 0n });
});
