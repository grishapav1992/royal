import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { safePayments } from './safe-payments';
import { DESTINATION, fieldsFor, USD } from './safe-fixture';
import { pad, payCall, selector } from '../../scripts/crypto-gateway/safe-abi';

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
