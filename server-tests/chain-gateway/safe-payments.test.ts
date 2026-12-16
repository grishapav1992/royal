import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { safePayments } from './safe-payments';
import { DELAY, DESTINATION, fieldsFor, TWO_PAYOUT_LIMITS, USD } from './safe-fixture';
import { pad, payCall, selector, SCHEDULE } from '../../scripts/crypto-gateway/safe-abi';

test('Safe payout through PostgreSQL and the signing process needs both approvals, survives lost replies and pays once', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, order, command } = await f.request();
  assert.equal((await f.row(id)).state, 'approval');
  await f.approve(command);
  await f.drive(2);
  assert.equal((await f.row(id)).state, 'queued');
  assert.equal((await f.txs(id)).length, 0);
  assert.deepEqual(await f.balance(), { available: 90n * USD, reserved: 10n * USD });
  await f.signOrder(order);
  f.lose.replies = 2;
  await f.payouts.step();
  assert.equal((await f.row(id)).state, 'sending', f.logs.join('\n'));
  assert.equal((await f.txs(id))[0].sender, f.relay);
  assert.equal((await f.row(id)).treasury, f.safe);
  assert.equal(f.lose.replies, 0);
  f.payouts = f.make();
  assert.equal((await f.approve(command)).replayed, true);
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid', f.logs.join('\n'));
  assert.equal((await f.txs(id)).length, 1);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 10n * USD);
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.safe), 1990n * USD);
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.relay), 0n);
  assert.deepEqual(await f.balance(), { available: 90n * USD, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('the isolated signer refuses a different network, arbitrary calls, substitutions, fee inflation and rebinding', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { order } = await f.request();
  const proof = await f.permission(order);
  const data = payCall(order, proof);
  const valid = { ...fieldsFor(f.relay, f.node, f.module, data), gasLimit: 290_000n };
  for (const change of [{ chainId: 8453n }, { to: DESTINATION }, { to: f.safe }, { data: selector('pause()') },
    { data: payCall({ ...order, amount: 9n * USD }, proof) }, { data: data + pad(0n) }, { maxFee: 10n ** 12n }]) {
    await assert.rejects(f.signer.signTransaction({ ...valid, ...change }), /refused/);
  }
  await assert.rejects(f.worker.attach(f.safe, DESTINATION, f.node.usdc, f.owner), /refused/);
  assert.ok(await f.signer.signTransaction(valid));
  // Even an owner signature cannot send the payout without a decision in the ledger.
  await f.signOrder(order);
  await f.drive();
  assert.equal(await f.spent(), 0n);
  f.config.autoApproveEnabled = true;
  assert.throws(f.make, /Invalid local Safe/);
  f.config.autoApproveEnabled = false;
  f.network.chainId = 8453;
  assert.throws(f.make, /Invalid local Safe/);
});

test('a pause before signing preserves the reserve, and the player can still cancel', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, order, command } = await f.request();
  await f.approve(command);
  await f.signOrder(order);
  assert.ok(await f.control(selector('pause()')));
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
  const { id, order, command } = await f.request();
  await f.approve(command);
  await f.signOrder(order);
  await f.payouts.step();
  assert.equal((await f.row(id)).state, 'sending');
  f.node.baseFee = 40_000_000n;
  assert.ok(await f.control(selector('pause()')));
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

test('a stuck Safe payment is replaced by a zero-value self-transfer of the relay, preserving Safe USDC', async t => {
  const f = await safePayments();
  t.after(f.close);
  const { id, order, command } = await f.request();
  await f.approve(command);
  await f.signOrder(order);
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
  assert.equal(f.node.receipts.get(txs[1].hash)?.to, f.relay);
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.safe), 2000n * USD);
  assert.equal(await f.spent(), 0n);
  assert.deepEqual(await f.balance(), { available: 100n * USD, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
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
    await f.signOrder(request.order);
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
  const { order, command, id } = await f.request();
  await f.approve(command);
  await f.signOrder(order);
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
  const limits = [...TWO_PAYOUT_LIMITS];
  limits[4] = 1985n * USD;
  assert.ok(await f.control(SCHEDULE + limits.map(pad).join('') + pad(0n)));
  await f.advance(Number(DELAY));
  assert.ok(await f.control(selector('applyPending()')));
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
  await f.signOrder(first.order);
  await f.drive();
  assert.equal((await f.row(first.id)).state, 'paid');
  await f.approve(second.command);
  await f.signOrder(second.order);
  await f.drive();
  assert.equal((await f.row(second.id)).state, 'queued');
  assert.equal((await f.txs(second.id)).length, 0);
  assert.deepEqual(await f.balance(), { available: 0n, reserved: 100n * USD });
  await f.payouts.cancel(f.player, second.id);
  const room = (await f.payouts.player(f.player)).networks[0];
  assert.equal(room.maxUnits, String(95n * USD));
  assert.equal(room.leftUnits, String(90n * USD));
  assert.equal(room.withdrawalsLeft, 1);
  await assert.rejects(f.request(90n * USD + 1n), /лимит/i);
  const smaller = await f.request(90n * USD);
  await f.approve(smaller.command);
  await f.signOrder(smaller.order);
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
  await f.signOrder(paid.order);
  await f.drive();
  assert.equal((await f.row(paid.id)).state, 'paid');
  f.payouts = f.make();
  const receipt = f.node.receipts.get((await f.txs(paid.id))[0].hash)!;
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

test('a Safe payout without a device signature or a Safe wallet waits on its own: the next approved payout goes, nothing stands in', async t => {
  const f = await safePayments(undefined, TWO_PAYOUT_LIMITS);
  t.after(f.close);
  const unsigned = await f.request();
  f.advanceClock(1000);
  const signed = await f.request();
  await f.approve(unsigned.command);
  await f.approve(signed.command);
  await f.signOrder(signed.order);
  await f.drive();
  assert.equal((await f.row(signed.id)).state, 'paid', f.logs.join('\n'));
  assert.equal((await f.row(unsigned.id)).state, 'queued');
  assert.equal((await f.txs(unsigned.id)).length, 0);
  const calls = f.alerts.filter(a => a.code === 'payout-call');
  assert.ok(calls.length >= 1 && calls.every(a => a.subject === unsigned.id && a.params?.payout === unsigned.id && a.params?.cause === 'device'));
  assert.deepEqual(await f.balance(), { available: 80n * USD, reserved: 10n * USD });
  // A payout whose Safe wallet is gone from its row (as after a transaction of the casino wallet that was not ours) never takes another wallet.
  await f.wallet.db.prepare('UPDATE chain_payouts SET treasury=NULL WHERE id=?').run(unsigned.id);
  await f.signOrder(unsigned.order);
  f.advanceClock(10 * 60_000);
  await f.drive();
  assert.equal((await f.row(unsigned.id)).state, 'queued');
  assert.equal((await f.txs(unsigned.id)).length, 0);
  assert.equal(f.alerts.filter(a => a.code === 'payout-call').at(-1)?.params?.cause, 'wallet');
  const status = await f.payouts.decorate({ enabled: true, generatedAt: 0, day: '', resetAt: 0, networks: [], reviews: [], reviewTotal: 0, alerts: [], unsavedAlerts: 0 });
  assert.equal(status.payouts!.networks[0].wait?.reason, 'payment');
  // The owner can still reject it: the chain shows no transfer, the money returns.
  await f.payouts.decide(randomUUID(), 'reject', { ...unsigned.command, commandId: randomUUID() });
  assert.deepEqual(await f.balance(), { available: 90n * USD, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});
