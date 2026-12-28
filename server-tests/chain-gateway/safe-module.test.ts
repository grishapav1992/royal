import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { APPLY, CANCEL, LOCAL_CHAIN, PAUSE, pad, scheduleCall as schedule, selector, setPayerCall, type Limits } from '../../scripts/crypto-gateway/safe-abi';
import { delegationTarget, MODULE_SELECTORS, moduleMatches, readSafeLimits, readSafeOwners, readSafeQuote, safePayCall, safePayoutKey, safePlayerKey,
  safeQuoteCall, SAFE_PROBE_CALL, SAFE_SELECTORS } from '../../server/chain-gateway/safe';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { safeFixture, send, order, TEST_LIMITS, TWO_PAYOUT_LIMITS, TEST_GUARDS, START, DELAY, DESTINATION, USD, USDT_STATE, type UsdtNetwork } from './safe-fixture';
import { EvmNode, COMPILED } from './evm-node';
import { depositAddressForAccount, depositSalt } from '../../server/chain-gateway/address';
import { sweepCalldata } from '../../server/chain-gateway/transaction';

const topic = (signature: string) => '0x' + Buffer.from(keccak256(new TextEncoder().encode(signature))).toString('hex');
type Log = { address: string; topics: string[]; data: string };
const lastLogs = (node: EvmNode) => [...node.receipts.values()].at(-1)!.logs as Log[];
const NEXT: Limits = [USD, 2n * USD, 3n * USD, 4n * USD, ...TEST_GUARDS];

test('only the payer pays, exact orders within the checks, once, and the Safe pays nobody else', async () => {
  const f = await safeFixture(), w = order();
  await f.mint(2000n * USD);
  const data = f.payData(w);
  // Nobody but the payer: not a stranger, not the Safe owner's key, not the Safe itself through a Safe transaction.
  assert.equal(await f.call(f.stranger, data), false);
  assert.equal(await f.call(f.device, data), false);
  assert.equal(await f.exec(f.module, data), false);
  for (const recipient of ['0x' + '0'.repeat(40), f.node.usdc, f.safe, f.module, f.payer]) {
    assert.equal(await f.pay({ ...w, recipient }), false, 'recipient ' + recipient);
  }
  const words = (id: string, player: string) => MODULE_SELECTORS.pay + id + player + pad(DESTINATION) + pad(10n * USD) + pad(BigInt(f.time() + 900));
  assert.equal(await f.call(f.payerKey, words(pad(0n), safePlayerKey('a').slice(2))), false, 'zero id');
  assert.equal(await f.call(f.payerKey, words(safePayoutKey('1').slice(2), pad(0n))), false, 'zero player');
  assert.equal(await f.call(f.payerKey, SAFE_PROBE_CALL), false, 'the probe call of Turnkey is refused');
  assert.equal(await f.pay(w, BigInt(START - 1)), false, 'expired');
  assert.equal(await f.spent(), 0n);
  assert.equal(await f.view(selector('used(bytes32)') + safePayoutKey('1').slice(2)), 0n, 'refused calls leave no used mark');
  assert.ok(await f.call(f.payerKey, data));
  const paid = lastLogs(f.node).find(l => l.address === f.module)!;
  assert.deepEqual(paid.topics, [topic('Paid(bytes32,bytes32,address,uint128)'), safePayoutKey('1'), safePlayerKey('a')]);
  assert.equal(paid.data, '0x' + pad(DESTINATION) + pad(10n * USD));
  // Replays: the same call, the same id with another amount, another deadline or another player.
  assert.equal(await f.call(f.payerKey, data), false);
  assert.equal(await f.pay({ ...w, amount: USD }), false);
  assert.equal(await f.pay(w, BigInt(f.time() + 100)), false);
  assert.equal(await f.pay({ ...w, player: 'b' }), false);
  assert.equal(await f.view(selector('used(bytes32)') + safePayoutKey('1').slice(2)), 1n);
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.safe), 1990n * USD);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 10n * USD);
  assert.equal(await f.spent(safePlayerKey('a')), 10n * USD);
  assert.equal(await f.spent(), 10n * USD);
  // The payer cannot bypass the module through the Safe's module manager.
  const call = selector('execTransactionFromModule(address,uint256,bytes,uint8)') + pad(f.node.usdc) + pad(0n) + pad(128n) + pad(0n) + pad(0n);
  assert.equal(await send(f.node, f.payerKey, f.safe, call), false);
});

test('the views the gateway checks answer as the gateway reads them, and the deployed code matches the artifact', async () => {
  const f = await safeFixture();
  await f.mint(2000n * USD);
  const address = async (name: keyof typeof MODULE_SELECTORS) => '0x' + (await f.raw(MODULE_SELECTORS[name])).slice(-40);
  assert.equal(await address('safe'), f.safe);
  assert.equal(await address('token'), f.node.usdc);
  assert.equal(await address('payer'), f.payer);
  assert.equal(await f.view(MODULE_SELECTORS.delay), DELAY);
  assert.equal(await f.view(MODULE_SELECTORS.paused), 0n);
  const limits = readSafeLimits(await f.raw(MODULE_SELECTORS.limits), 6);
  assert.deepEqual([limits.minimum, limits.maximum, limits.playerDay, limits.casinoDay, limits.reserve, BigInt(limits.withdrawals), BigInt(limits.singleBps),
    BigInt(limits.playerBps), BigInt(limits.casinoBps)], TEST_LIMITS);
  const code = await f.node.code(f.module);
  assert.ok(moduleMatches(code, f.safe, f.node.usdc, DELAY, false));
  assert.equal(moduleMatches(code, f.payer, f.node.usdc, DELAY, false), false);
  assert.equal(moduleMatches(code, f.safe, f.safe, DELAY, false), false);
  assert.equal(moduleMatches(code, f.safe, f.node.usdc, DELAY + 1n, false), false);
  assert.equal(moduleMatches(await f.node.code(f.node.factory), f.safe, f.node.usdc, DELAY, false), false);
  // quote(): the payout in flight is reported as included once it is used; a pause leaves no surplus.
  const before = readSafeQuote(await f.raw(safeQuoteCall('a', '1')), 6);
  assert.equal(before.included, false);
  assert.equal(before.surplus, 1000n * USD);
  assert.equal(before.maximum, 100n * USD);
  assert.ok(await f.pay(order('1')));
  const after = readSafeQuote(await f.raw(safeQuoteCall('a', '1')), 6);
  assert.equal(after.included, true);
  // The player's day is a share of the money of the day: 10% of the 1990 USDC left and the 10 USDC just paid, less those 10.
  assert.equal(after.playerLeft, 190n * USD);
  assert.equal(after.slots, 0n);
  assert.ok(await f.exec(f.module, PAUSE));
  assert.equal(readSafeQuote(await f.raw(safeQuoteCall('b')), 6).surplus, 0n);
  assert.equal((await f.node.simulate(f.payer, f.module, MODULE_SELECTORS.quote + pad(0n) + pad(0n))).ok, false, 'player zero');
});

test('the owners of a real Safe as the daily check reads them; anything but a list of addresses is no answer', async () => {
  const f = await safeFixture({ owners: 2, threshold: 2 });
  const answer = String(await f.node.rpc('eth_call', [{ to: f.safe, data: SAFE_SELECTORS.getOwners }, 'latest']));
  assert.deepEqual(readSafeOwners(answer)?.sort(), [...f.owners].map(o => o.toLowerCase()).sort());
  assert.deepEqual(readSafeOwners(answer.toUpperCase().replace('0X', '0x')), readSafeOwners(answer));
  const words = (...list: bigint[]) => '0x' + list.map(w => w.toString(16).padStart(64, '0')).join('');
  const owner = BigInt(f.owners[0]);
  for (const odd of ['0x', '0x1234', words(64n, 1n, owner), words(32n, 2n, owner), words(32n, 1n, owner | (1n << 200n)), words(32n, 0n), answer + '00'])
    assert.equal(readSafeOwners(odd), null, odd);
  // EIP-7702: 0xef0100 and the address the account is delegated to; any other code is a contract.
  assert.equal(delegationTarget('0xEF0100' + '63C0'.repeat(10)), '0x' + '63c0'.repeat(10));
  for (const code of ['0x', '0x6001', '0xef0100' + '1'.repeat(38), '0xef0100' + '1'.repeat(42), '0xef0101' + '1'.repeat(40)]) assert.equal(delegationTarget(code), null, code);
});

test('both rolling windows expire exactly by payment time even across midnight and policy changes', async () => {
  const limits: Limits = [USD, 5n * USD, 7n * USD, 10n * USD, ...TEST_GUARDS];
  limits[5] = 2n; // Exercise the rolling amount caps with multiple payments.
  const f = await safeFixture({ limits });
  await f.mint(2000n * USD);
  const pay = (id: string, amount: bigint, player = 'a') => f.pay({ ...order(id, 1n, player), amount: amount * USD });
  await f.advance(86_400 - START % 86_400 - 10);
  assert.equal(await f.call(f.payerKey, MODULE_SELECTORS.pay + safePayoutKey('zero').slice(2) + safePlayerKey('a').slice(2) + pad(DESTINATION) + pad(0n)
    + pad(BigInt(f.time() + 900))), false);
  assert.equal(await pay('large', 6n), false);
  assert.equal(await pay('1', 5n), true);
  await f.advance(20);
  assert.equal(await pay('2', 2n), true);
  assert.equal(await pay('player cap', 1n), false);
  assert.equal(await pay('3', 3n, 'b'), true);
  assert.equal(await pay('casino cap', 1n, 'c'), false);
  assert.ok(await f.exec(f.module, schedule(limits)));
  await f.advance(86_400 - 21);
  assert.ok(await f.exec(f.module, APPLY));
  assert.equal(await f.spent(), 10n * USD);
  await f.advance(1);
  assert.equal(await f.spent(), 5n * USD);
  assert.equal(await f.spent(safePlayerKey('a')), 2n * USD);
  assert.equal(await pay('4', 5n), true);
  await f.advance(20);
  assert.equal(await f.spent(), 5n * USD);
  assert.equal(await f.spent(safePlayerKey('a')), 5n * USD);
});

test('limits, cancellation and a new payer are the Safe\'s alone: the owner key itself, the payer and strangers are refused', async () => {
  const f = await safeFixture(), next = f.spare;
  for (const command of [schedule(NEXT), CANCEL, APPLY, setPayerCall(next.address)]) {
    for (const key of [f.device, f.payerKey, f.stranger]) assert.equal(await f.call(key, command), false, command.slice(0, 10));
  }
  assert.equal(await f.exec(f.module, CANCEL), false, 'nothing to cancel');
  assert.equal(await f.exec(f.module, APPLY), false, 'nothing to apply');
  assert.equal(await f.exec(f.module, schedule(NEXT, true)), false, 'resume needs a pause');
  assert.ok(await f.exec(f.module, schedule(NEXT)));
  const scheduled = lastLogs(f.node).find(l => l.address === f.module)!;
  assert.equal(scheduled.topics[0], topic('Scheduled(uint64,bool,(uint128,uint128,uint128,uint128,uint128,uint16,uint16,uint16,uint16))'));
  assert.equal(await f.view(selector('applyAfter()')), BigInt(f.time()) + DELAY);
  assert.ok(await f.exec(f.module, CANCEL));
  assert.equal(await f.view(selector('applyAfter()')), 0n);
  assert.ok(await f.exec(f.module, schedule(NEXT)));
  await f.advance(Number(DELAY) - 1);
  assert.equal(await f.exec(f.module, APPLY), false, 'before the delay');
  await f.advance(1);
  assert.equal(await f.call(f.payerKey, APPLY), false);
  assert.ok(await f.exec(f.module, APPLY));
  assert.equal(readSafeLimits(await f.raw(MODULE_SELECTORS.limits), 6).maximum, 2n * USD);
  assert.equal(await f.view(selector('epoch()')), 1n);
});

test('the payer or the Safe pauses at once; only the Safe resumes, through a schedule and the delay', async () => {
  const f = await safeFixture();
  await f.mint(2000n * USD);
  for (const key of [f.device, f.stranger]) assert.equal(await f.call(key, PAUSE), false);
  assert.ok(await f.exec(f.module, schedule(NEXT)));
  assert.ok(await f.call(f.payerKey, PAUSE));
  const paused = lastLogs(f.node).find(l => l.address === f.module)!;
  assert.deepEqual([paused.topics[0], paused.data], [topic('Paused(uint64,address)'), '0x' + pad(1n) + pad(f.payer)]);
  assert.equal(await f.view(MODULE_SELECTORS.paused), 1n);
  assert.notEqual(await f.view(selector('applyAfter()')), 0n, 'a pause by the payer keeps what the Safe scheduled');
  assert.equal(await f.call(f.payerKey, PAUSE), false, 'already paused');
  assert.equal(await f.exec(f.module, PAUSE), false, 'already paused');
  assert.equal(await f.pay(order()), false);
  // The payer cannot resume: neither schedule nor apply.
  assert.equal(await f.call(f.payerKey, schedule(TEST_LIMITS, true)), false);
  assert.ok(await f.exec(f.module, schedule(TEST_LIMITS, true)));
  assert.ok(await f.exec(f.module, CANCEL));
  await f.advance(Number(DELAY));
  assert.equal(await f.exec(f.module, APPLY), false);
  assert.ok(await f.exec(f.module, schedule(TEST_LIMITS, true)));
  await f.advance(Number(DELAY) - 1);
  assert.equal(await f.exec(f.module, APPLY), false);
  assert.equal(await f.pay(order()), false, 'still paused during the delay');
  await f.advance(1);
  assert.equal(await f.call(f.payerKey, APPLY), false);
  assert.ok(await f.exec(f.module, APPLY));
  assert.equal(await f.view(MODULE_SELECTORS.paused), 0n);
  assert.ok(await f.pay(order()));
  // The Safe pauses too, and a pause by the Safe needs the same scheduled resume; it drops what the Safe had scheduled.
  assert.ok(await f.exec(f.module, schedule(NEXT)));
  assert.ok(await f.exec(f.module, PAUSE));
  assert.equal(lastLogs(f.node).find(l => l.address === f.module)!.data, '0x' + pad(3n) + pad(f.safe));
  assert.equal(await f.view(selector('applyAfter()')), 0n, 'a pause by the Safe drops a scheduled change');
  assert.equal(await f.pay(order('2', 1n, 'b')), false);
  assert.ok(await f.exec(f.module, schedule(TEST_LIMITS, true)));
  await f.advance(Number(DELAY));
  assert.ok(await f.exec(f.module, APPLY));
  assert.ok(await f.pay(order('2', 1n, 'b')));
});

test('a pause by the payer (or by whoever holds its key) never erases the change the Safe scheduled: it still applies after the delay', async () => {
  const f = await safeFixture();
  await f.mint(2000n * USD);
  // The owner lowers the limits through the Safe; the change waits for the delay.
  assert.ok(await f.exec(f.module, schedule(NEXT)));
  const applyAfter = await f.view(selector('applyAfter()'));
  assert.notEqual(applyAfter, 0n);
  // The payout key pauses (the payment service after a foreign nonce, or a thief): the scheduled change stays as it was.
  assert.ok(await f.call(f.payerKey, PAUSE));
  assert.equal(await f.view(MODULE_SELECTORS.paused), 1n);
  assert.equal(await f.view(selector('applyAfter()')), applyAfter);
  assert.equal(await f.view(selector('resumePending()')), 0n);
  // After the delay the Safe applies it: the lower limits hold and the module stays paused, as the Safe scheduled no resume.
  await f.advance(Number(DELAY));
  assert.ok(await f.exec(f.module, APPLY), 'the scheduled change survived the pause of the payer');
  assert.equal(readSafeLimits(await f.raw(MODULE_SELECTORS.limits), 6).maximum, NEXT[1]);
  assert.equal(await f.view(MODULE_SELECTORS.paused), 1n);
  assert.equal(await f.pay(order()), false);
});

test('setPayer replaces the payer at once: the old one can neither pay nor pause, and the new one must hold no Safe rights', async () => {
  const f = await safeFixture(), next = f.spare;
  await f.mint(2000n * USD);
  for (const bad of ['0x' + '0'.repeat(40), f.safe, f.module, f.node.usdc, f.owner]) {
    assert.equal(await f.exec(f.module, setPayerCall(bad)), false, 'payer ' + bad);
  }
  assert.ok(await f.exec(f.module, setPayerCall(next.address)));
  const changed = lastLogs(f.node).find(l => l.address === f.module)!;
  assert.deepEqual([changed.topics[0], changed.data], [topic('PayerChanged(address,address)'), '0x' + pad(f.payer) + pad(next.address)]);
  assert.equal('0x' + (await f.raw(MODULE_SELECTORS.payer)).slice(-40), next.address);
  assert.equal(await f.pay(order()), false, 'the old payer cannot pay');
  assert.equal(await f.call(f.payerKey, PAUSE), false, 'the old payer cannot pause');
  assert.ok(await f.call(next, f.payData(order())));
  // A payer that later becomes an owner of the Safe pays nothing more until it is replaced.
  assert.ok(await f.exec(f.safe, selector('addOwnerWithThreshold(address,uint256)') + pad(next.address) + pad(1n)));
  assert.equal(await f.call(next, f.payData(order('2', 1n, 'b'))), false);
  assert.ok(await f.exec(f.module, setPayerCall(f.payer)));
  assert.ok(await f.pay(order('2', 1n, 'b')));
});

test('a Safe with two owners and threshold two still administers the module, and one owner alone cannot', async () => {
  const f = await safeFixture({ owners: 2, threshold: 2 }), [first, second] = f.keys, next = f.spare;
  await f.mint(2000n * USD);
  assert.equal(await f.view(selector('getThreshold()'), f.safe), 2n);
  assert.equal(await f.enabled(), 1n);
  for (const alone of [[first], [second]]) {
    assert.equal(await f.execBy(alone, f.module, schedule(NEXT)), false);
    assert.equal(await f.execBy(alone, f.module, PAUSE), false);
    assert.equal(await f.execBy(alone, f.module, setPayerCall(next.address)), false);
  }
  assert.ok(await f.execBy([second, first], f.module, schedule(NEXT)));
  assert.ok(await f.execBy([first, second], f.module, PAUSE));
  assert.ok(await f.exec(f.module, schedule(TEST_LIMITS, true)));
  await f.advance(Number(DELAY));
  assert.ok(await f.exec(f.module, APPLY));
  assert.ok(await f.pay(order()));
  assert.equal(await f.exec(f.module, setPayerCall(second.address)), false, 'an owner is never the payer');
  assert.ok(await f.exec(f.module, setPayerCall(next.address)));
  assert.equal(await f.pay(order('2', 1n, 'b')), false);
});

test('a second payment from inside the Safe\'s USDC transfer is refused by the reentrancy guard', async () => {
  const f = await safeFixture({ token: 'reentrant' });
  const relay = await f.node.deploy(COMPILED.TestReentrantPayer.bytecode);
  await f.mint(2000n * USD);
  assert.ok(await f.exec(f.module, setPayerCall(relay)));
  const inner = f.payData(order('inner', 5n, 'b')), outer = f.payData(order('outer', 5n, 'a'));
  await f.node.mine([{ to: relay, data: selector('setModule(address)') + pad(f.module) },
    { to: relay, data: selector('setAgain(bytes)') + pad(32n) + pad(BigInt((inner.length - 2) / 2)) + inner.slice(2).padEnd(Math.ceil((inner.length - 2) / 64) * 64, '0') },
    { to: f.node.usdc, data: selector('setHook(address)') + pad(relay) }]);
  const forward = selector('forward(bytes)') + pad(32n) + pad(BigInt((outer.length - 2) / 2)) + outer.slice(2).padEnd(Math.ceil((outer.length - 2) / 64) * 64, '0');
  assert.ok(await send(f.node, f.stranger, relay, forward));
  assert.equal(await f.view(selector('tried()'), relay), 1n);
  assert.equal(await f.view(selector('reentered()'), relay), 0n);
  assert.equal(await f.view(selector('used(bytes32)') + safePayoutKey('outer').slice(2)), 1n);
  assert.equal(await f.view(selector('used(bytes32)') + safePayoutKey('inner').slice(2)), 0n);
  assert.equal(await f.spent(), 5n * USD);
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.safe), 1995n * USD);
});

test('a failed token call rolls back the id and all limit counters, including false returns', async () => {
  for (const token of ['stable', 'false'] as const) {
    const f = await safeFixture({ token }), w = order(), data = f.payData(w);
    if (token === 'false') await f.mint(2000n * USD);
    assert.equal(await f.call(f.payerKey, data), false);
    assert.equal(await f.view(selector('used(bytes32)') + safePayoutKey(w.id).slice(2)), 0n);
    assert.equal(await f.spent(), 0n);
    assert.equal(await f.spent(safePlayerKey(w.player)), 0n);
    if (token === 'stable') { await f.mint(2000n * USD); assert.ok(await f.call(f.payerKey, data)); }
  }
});

test('classic USDT answers a transfer with nothing: the payout goes out, and one it refuses leaves no trace', async () => {
  const f = await safeFixture({ token: 'silent' });
  assert.equal(await f.pay(order('1')), false, 'an empty Safe');
  assert.equal(await f.spent(), 0n);
  await f.mint(2000n * USD);
  assert.ok(await f.pay(order('1')));
  assert.deepEqual([await f.node.tokenBalance(f.node.usdc, f.safe), await f.node.tokenBalance(f.node.usdc, DESTINATION), await f.spent()],
    [1990n * USD, 10n * USD, 10n * USD]);
  assert.equal(await f.pay(order('1')), false, 'once');
  // Tether's list stops the sender in the token itself.
  await f.node.mine([{ to: f.node.usdc, data: selector('addBlackList(address)') + pad(f.safe) }]);
  assert.equal(await f.pay(order('2', 1n, 'b')), false);
  assert.equal(await f.view(selector('used(bytes32)') + safePayoutKey('2').slice(2)), 0n);
});

test('silence is no proof of a payment: a fee kept by the token, or an odd answer, refuses the payout', async () => {
  const f = await safeFixture({ token: 'fee' });
  await f.mint(2000n * USD);
  assert.ok(await f.pay(order('1')), 'no fee, as USDT is now');
  await f.node.mine([{ to: f.node.usdc, data: selector('setFee(uint256)') + pad(1n) }]);
  assert.equal(await f.pay(order('2', 10n, 'b')), false, 'the player would get less');
  assert.deepEqual([await f.node.tokenBalance(f.node.usdc, f.safe), await f.spent()], [1990n * USD, 10n * USD]);
  const g = await safeFixture({ token: 'odd', limits: [...TEST_LIMITS.slice(0, 5), 9n, ...TEST_LIMITS.slice(6)] as Limits });
  await g.mint(2000n * USD);
  const answer = (hex: string) => g.node.mine([{ to: g.node.usdc, data: selector('setAnswer(bytes)') + pad(32n) + pad(BigInt(hex.length / 2)) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0') }]);
  for (const [i, hex, ok] of [['1', '', true], ['2', pad(1n), true], ['3', pad(0n), false], ['4', pad(2n), false], ['5', '01', false], ['6', pad(1n) + pad(1n), false]] as const) {
    await answer(hex);
    assert.equal(await g.pay(order(i, 1n)), ok, 'answer ' + (hex || 'nothing'));
  }
  assert.equal(await g.spent(), 2n * USD);
});

test('a coin of 18 decimals (USDT on BNB Chain): the same limits in its own units, to the last unit', async () => {
  const wide = 10n ** 18n, scale = (limits: Limits) => limits.map((v, i) => i < 5 ? v * 10n ** 12n : v) as Limits;
  const f = await safeFixture({ limits: scale(TWO_PAYOUT_LIMITS) });
  const pay = (id: string, amount: bigint, player = 'a') => f.pay({ ...order(id, 1n, player), amount });
  await f.mint(2000n * wide);
  assert.deepEqual([await pay('low', wide - 1n), await pay('high', 100n * wide + 1n)], [false, false]);
  assert.ok(await pay('1', 100n * wide));
  assert.deepEqual([await f.spent(), await f.node.tokenBalance(f.node.usdc, f.safe)], [100n * wide, 1900n * wide]);
  assert.equal(await pay('2', 100n * wide + 1n), false, 'the same share of the day for the second one');
  assert.ok(await pay('2', 100n * wide));
  const q = readSafeQuote(await f.raw(safeQuoteCall('a')), 6);
  assert.deepEqual([q.minimum, q.surplus, q.slots], [wide, 800n * wide, 0n]);
  // The largest ceilings a policy can name still add up in the history.
  const most = (1n << 128n) - 1n, big = await safeFixture({ limits: [1n, most, most, most, 1n, 3n, 10_000n, 10_000n, 10_000n] });
  await big.mint(1n << 130n);
  assert.ok(await big.pay({ ...order('1'), amount: most }));
  assert.equal(await big.spent(), most);
  assert.equal(await big.pay({ ...order('2', 1n, 'b'), amount: 1n }), false);
});

for (const id of Object.keys(USDT_STATE) as UsdtNetwork[]) test(`the real USDT of ${id}: the module pays it out, keeps to its limits, and a deposit address sends it to the Safe`, async () => {
  const real = USDT_STATE[id], unit = 10n ** BigInt(real.decimals);
  const f = await safeFixture({ usdt: id, limits: TEST_LIMITS.map((v, i) => i < 5 ? v / USD * unit : v) as Limits });
  assert.equal(await f.view(selector('decimals()'), real.usdt), BigInt(real.decimals));
  await f.mint(2000n * unit);
  assert.equal(await f.pay({ ...order('over'), amount: 100n * unit + 1n }), false, 'more than a share of the Safe');
  assert.ok(await f.pay({ ...order('1'), amount: 10n * unit }));
  assert.deepEqual([await f.node.tokenBalance(real.usdt, DESTINATION), await f.node.tokenBalance(real.usdt, f.safe)], [10n * unit, 1990n * unit]);
  assert.equal(await f.pay({ ...order('2'), amount: unit }), false, 'one payout a day');
  assert.ok(moduleMatches(await f.node.code(f.module), f.safe, real.usdt, DELAY, false));
  const account = randomUUID(), salt = depositSalt(account), deposit = depositAddressForAccount(f.node.factory, account);
  await f.mint(25n * unit, deposit);
  assert.ok(await send(f.node, f.gas, f.node.factory, sweepCalldata([salt], real.usdt)));
  assert.deepEqual([await f.node.tokenBalance(real.usdt, deposit), await f.node.tokenBalance(real.usdt, f.safe)], [0n, 2015n * unit]);
});

test('the module deploys only on the seven chains and their test networks, at a Safe and a token with code, with a valid payer, delay and limits', async () => {
  const f = await safeFixture();
  const code = (args: (string | bigint)[]) => COMPILED.RoyalSafePayoutModule.bytecode + args.map(pad).join('');
  const valid = [f.safe, f.node.usdc, f.payer, DELAY, ...TEST_LIMITS];
  const { createCustomCommon, Mainnet } = await import('@ethereumjs/common');
  const { createEVM } = await import('@ethereumjs/evm');
  const stateManager = f.node.evm.stateManager;
  const chains = [1, 10, 56, 137, 8453, 42161, 43114, 11155111, 11155420, 97, 80002, Number(LOCAL_CHAIN), 421614, 43113];
  for (const chainId of [...chains, 5, 100, 130, 250, 324, 8454, 31337, 42220, 59144, 84531]) {
    const node = new EvmNode(chainId, null);
    node.evm = await createEVM({ common: createCustomCommon({ chainId }, Mainnet), stateManager });
    if (!chains.includes(chainId)) await assert.rejects(node.deploy(code(valid)), String(chainId));
    else assert.ok(await node.deploy(code(valid)));
  }
  const empty = '0x' + '7'.repeat(40);
  for (const [index, value] of [[0, empty], [1, empty], [1, f.safe], [2, '0x' + '0'.repeat(40)], [2, f.safe], [2, f.node.usdc], [2, f.owner], [3, 0n],
    [4, 0n], [5, 0n], [8, 0n], [9, 0n], [10, 0n], [10, 1001n], [11, 2001n], [12, 10001n]] as const) {
    const args: (string | bigint)[] = [...valid];
    args[index] = value;
    await assert.rejects(f.node.deploy(code(args)), 'argument ' + index);
  }
});

test('a custom two-payment policy reopens only one slot exactly 24h later', async () => {
  const f = await safeFixture({ limits: TWO_PAYOUT_LIMITS });
  await f.mint(2000n * USD);
  await f.advance(86_400 - START % 86_400 - 10);
  const pay = (id: string, player = 'a', recipient = DESTINATION) => f.pay(order(id, 1n, player, recipient));
  const other = '0x' + '6'.repeat(40);
  assert.ok(await pay('one'));
  await f.advance(20);
  assert.ok(await pay('two', 'a', other));
  assert.equal(await pay('three'), false);
  assert.ok(await pay('other', 'b'));
  assert.ok(await f.exec(f.module, schedule(TWO_PAYOUT_LIMITS)));
  await f.advance(86_400 - 21);
  assert.ok(await f.exec(f.module, APPLY));
  assert.equal(await pay('three'), false);
  await f.advance(1);
  assert.ok(await pay('three'));
  assert.equal(await pay('four'), false);
  await f.advance(20);
  assert.ok(await pay('four'));
});

test('the three percentages are of the money of the day, the balance and what was paid, and round down', async () => {
  const limits: Limits = [...TWO_PAYOUT_LIMITS];
  limits[7] = 800n;
  const f = await safeFixture({ limits });
  await f.mint(2000n * USD + 19n);
  const pay = (id: string, amount: bigint, player: string) => f.pay({ ...order(id, 1n, player), amount });
  assert.equal(await pay('over', 100n * USD + 1n, 'a'), false);
  assert.ok(await pay('first', 100n * USD, 'a'));
  assert.equal(await pay('single', 100n * USD + 1n, 'b'), false);
  assert.equal(await pay('player', 60n * USD + 2n, 'a'), false);
  assert.ok(await pay('second', 60n * USD + 1n, 'a'));
  assert.ok(await pay('third', 100n * USD, 'b'));
  assert.ok(await pay('fourth', 100n * USD, 'c'));
  // 400.000003 a day for everyone, 360.000001 already sent.
  assert.equal(await pay('global', 40n * USD + 3n, 'd'), false);
  // A deposit raises the day at once: a fifth of the 50 more.
  await f.mint(50n * USD);
  assert.equal(await pay('global', 50n * USD + 3n, 'd'), false);
  assert.ok(await pay('global', 50n * USD + 2n, 'd'));
});

test('a share of half pays exactly half in 24 hours, in one payout or in many, and starts anew the next day', async () => {
  const limits: Limits = [USD, 2000n * USD, 2000n * USD, 2000n * USD, 100n * USD, 100n, 5000n, 5000n, 5000n];
  for (const parts of [[500n], [333n, 167n], [1n, 250n, 249n], Array<bigint>(10).fill(50n)]) {
    const f = await safeFixture({ limits });
    await f.mint(1000n * USD);
    for (const [i, part] of parts.entries()) assert.ok(await f.pay({ ...order('p' + i, 1n, 'player ' + i), amount: part * USD }), `${parts}: ${i}`);
    assert.equal(await f.pay(order('more', 1n, 'thief')), false, String(parts));
    assert.equal(await f.spent(), 500n * USD);
    await f.advance(86_400);
    assert.equal(readSafeQuote(await f.raw(safeQuoteCall('a')), 6).casinoLeft, 250n * USD);
  }
});

test('payouts cannot empty the reserve even after 24 hours, replenishment restores capacity', async () => {
  const f = await safeFixture();
  const pay = (id: string) => f.pay(order(id, 1n));
  await f.mint(1001n * USD - 1n);
  assert.equal(await pay('floor'), false);
  await f.mint(1n);
  assert.ok(await pay('floor'));
  await f.advance(86_400);
  assert.equal(await pay('next'), false);
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.safe), 1000n * USD);
  await f.mint(USD);
  assert.ok(await pay('next'));
});

test('invalid count, floor, and percentage policies are refused even from the Safe', async () => {
  const f = await safeFixture();
  for (const [index, value] of [[4, 0n], [5, 0n], [6, 0n], [6, 1001n], [7, 2001n], [8, 10001n]] as const) {
    const bad: Limits = [...TEST_LIMITS];
    bad[index] = value;
    assert.equal(await f.exec(f.module, schedule(bad)), false);
  }
  assert.equal(await f.exec(f.module, schedule([USD, 0n, USD, USD, ...TEST_GUARDS])), false);
  assert.equal(await f.view(selector('applyAfter()')), 0n);
  await f.mint(100_000n * USD);
  assert.equal(await f.pay(order('still capped', 501n)), false);
});

test('default Safe pays one dollar once per rolling day, even across addresses, midnight and a policy refresh', async () => {
  const f = await safeFixture();
  await f.mint(2000n * USD);
  await f.advance(86_400 - START % 86_400 - 10);
  const other = '0x' + '6'.repeat(40);
  const pay = (id: string, player = 'a', recipient = DESTINATION, amount = USD) => f.pay({ ...order(id, 1n, player, recipient), amount });
  assert.equal(await pay('too small', 'a', DESTINATION, USD - 1n), false);
  assert.ok(await pay('one'));
  await f.advance(20);
  assert.equal(await pay('two', 'a', other), false);
  assert.ok(await pay('other', 'b'));
  assert.ok(await f.exec(f.module, schedule(TEST_LIMITS)));
  await f.advance(86_400 - 21);
  assert.ok(await f.exec(f.module, APPLY));
  assert.equal(await pay('two'), false);
  await f.advance(1);
  assert.ok(await pay('two'));
  assert.equal(await pay('three'), false);
  assert.equal(await f.spent(safePlayerKey('a')), USD);
});

test('the pay call of the gateway encodes hashes of the ids and the exact fields', () => {
  const data = safePayCall('payout-1', 'player-1', DESTINATION, 5n * USD, 1_800_086_400n);
  assert.equal(data, MODULE_SELECTORS.pay + safePayoutKey('payout-1').slice(2) + safePlayerKey('player-1').slice(2) + pad(DESTINATION) + pad(5n * USD)
    + pad(1_800_086_400n));
  assert.ok(!data.includes(Buffer.from('payout-1').toString('hex')) && !data.includes(Buffer.from('player-1').toString('hex')));
  assert.throws(() => safePayCall('1', 'a', DESTINATION, 0n, 1n));
  assert.throws(() => safePayCall('1', 'a', DESTINATION, 1n << 128n, 1n));
  assert.throws(() => safePayCall('1', 'a', DESTINATION, 1n, 0n));
  assert.equal(SAFE_PROBE_CALL, MODULE_SELECTORS.pay + '0'.repeat(320));
});
