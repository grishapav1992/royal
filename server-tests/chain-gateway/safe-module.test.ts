import test from 'node:test';
import assert from 'node:assert/strict';
import { LOCAL_CHAIN, SCHEDULE, ownerDigest, pad, payCall, paymentWords, selector, withdrawal, type Limits } from '../../scripts/crypto-gateway/safe-abi';
import { safeFixture, send, TEST_LIMITS, TWO_PAYOUT_LIMITS, TEST_GUARDS, START, DELAY, DESTINATION, USD } from './safe-fixture';
import { hex, EvmNode, COMPILED } from './evm-node';

const schedule = (limits: Limits, resume = false) => SCHEDULE + limits.map(pad).join('') + pad(resume ? 1n : 0n);
const pause = selector('pause()'), cancel = selector('cancel()'), apply = selector('applyPending()');
const order = (id = '1', amount = 10n, player = 'a') => withdrawal(id, player, DESTINATION, amount * USD);

test('the official Safe proxy only pays the relay exact owner-approved USDC orders, once', async () => {
  const f = await safeFixture(), w = order();
  await f.mint(2000n * USD);
  const proof = await f.permission(w), data = payCall(w, proof);
  const expected = await f.view(selector('digest(bytes32,bytes32,address,uint128,uint64)') + paymentWords(w) + pad(proof.deadline));
  assert.equal(hex(ownerDigest(f.module, w, proof.deadline, 0n)), pad(expected));
  assert.equal(await f.control(data), false);
  for (const change of [{ recipient: f.owner }, { amount: USD }, { id: order('2').id }, { player: order('1', 10n, 'b').player }]) {
    assert.equal(await f.pay(payCall({ ...w, ...change }, proof)), false);
  }
  assert.equal(await f.pay(payCall(w, { ...proof, deadline: proof.deadline + 1n })), false);
  const expires = order('expired');
  assert.equal(await f.pay(payCall(expires, await f.permission(expires, BigInt(START - 1)))), false);
  assert.equal(await f.spent(), 0n);
  assert.equal(await f.pay(data), true);
  assert.equal(await f.pay(data), false);
  assert.equal(await f.pay(payCall(w, await f.permission(w, proof.deadline + 100n))), false);
  assert.equal(await f.node.tokenBalance(f.node.usdc, f.safe), 1990n * USD);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 10n * USD);
  assert.equal(await f.spent(w.player), 10n * USD);
  assert.equal(await f.spent(), 10n * USD);
  // A relay cannot bypass the module via Safe's module manager.
  const call = selector('execTransactionFromModule(address,uint256,bytes,uint8)') + pad(f.node.usdc) + pad(0n) + pad(128n) + pad(0n) + pad(0n);
  assert.equal(await send(f.node, f.relayKey, f.safe, call), false);
});

test('both rolling windows expire exactly by payment time even across midnight and policy changes', async () => {
  const limits: Limits = [USD, 5n * USD, 7n * USD, 10n * USD, ...TEST_GUARDS];
  limits[5] = 2n; // Exercise the rolling amount caps with multiple payments.
  const f = await safeFixture({ limits });
  await f.mint(2000n * USD);
  const pay = async (id: string, amount: bigint, player = 'a') => {
    const w = order(id, amount, player);
    return f.pay(payCall(w, await f.permission(w)));
  };
  await f.advance(86_400 - START % 86_400 - 10);
  assert.equal(await pay('zero', 0n), false);
  assert.equal(await pay('large', 6n), false);
  assert.equal(await pay('1', 5n), true);
  await f.advance(20);
  assert.equal(await pay('2', 2n), true);
  assert.equal(await pay('player cap', 1n), false);
  assert.equal(await pay('3', 3n, 'b'), true);
  assert.equal(await pay('casino cap', 1n, 'c'), false);
  assert.ok(await f.control(schedule(limits)));
  await f.advance(86_400 - 21);
  assert.ok(await f.control(apply));
  assert.equal(await f.spent(), 10n * USD);
  await f.advance(1);
  assert.equal(await f.spent(), 5n * USD);
  assert.equal(await f.spent(order().player), 2n * USD);
  assert.equal(await pay('4', 5n), true);
  await f.advance(20);
  assert.equal(await f.spent(), 5n * USD);
  assert.equal(await f.spent(order().player), 5n * USD);
});

test('device-only emergency stop invalidates approvals, delays resume and changes, permits cancellation', async () => {
  const f = await safeFixture(), w = order();
  await f.mint(2000n * USD);
  const old = payCall(w, await f.permission(w));
  const next: Limits = [USD, 2n * USD, 3n * USD, 4n * USD, ...TEST_GUARDS];
  for (const command of [pause, schedule(next), apply, cancel]) assert.equal(await f.pay(command), false);
  assert.equal(await f.control(schedule([USD, 0n, USD, USD, ...TEST_GUARDS])), false);
  assert.ok(await f.control(schedule(next)));
  assert.ok(await f.control(pause));
  assert.equal(await f.view(selector('applyAfter()')), 0n);
  assert.equal(await f.pay(old), false);
  assert.equal(await f.pay(payCall(w, await f.permission(w))), false);
  assert.ok(await f.control(schedule(next, true)));
  assert.ok(await f.control(cancel));
  await f.advance(Number(DELAY));
  assert.equal(await f.control(apply), false);
  assert.ok(await f.control(schedule(TEST_LIMITS, true)));
  await f.advance(40);
  assert.ok(await f.control(schedule(next, true)));
  await f.advance(Number(DELAY) - 1);
  assert.equal(await f.control(apply), false);
  await f.advance(1);
  assert.equal(await f.pay(apply), false);
  assert.ok(await f.control(apply));
  assert.equal(await f.view(selector('paused()')), 0n);
  assert.equal(await f.pay(payCall(w, await f.permission(w))), false);
  const small = order('2', 1n), before = payCall(small, await f.permission(small));
  assert.ok(await f.control(schedule(TEST_LIMITS)));
  await f.advance(Number(DELAY));
  assert.ok(await f.control(apply));
  assert.equal(await f.pay(old), false);
  assert.equal(await f.pay(before), false);
  assert.ok(await f.pay(payCall(small, await f.permission(small))));
});

test('a failed USDC call rolls back the id and all limit counters, including false returns', async () => {
  for (const falseToken of [false, true]) {
    const f = await safeFixture({ falseToken }), w = order(), data = payCall(w, await f.permission(w));
    if (falseToken) await f.mint(2000n * USD);
    assert.equal(await f.pay(data), false);
    assert.equal(await f.view(selector('used(bytes32)') + w.id), 0n);
    assert.equal(await f.spent(), 0n);
    assert.equal(await f.spent(w.player), 0n);
    if (!falseToken) { await f.mint(2000n * USD); assert.ok(await f.pay(data)); }
  }
});

test('the test module cannot be deployed on the main Base chain id', async () => {
  const f = await safeFixture();
  const args = [f.safe, f.node.usdc, f.owner, f.relay, DELAY, ...TEST_LIMITS].map(pad).join('');
  const code = COMPILED.RoyalSafePayoutModule.bytecode + args;
  const { createCustomCommon, Mainnet } = await import('@ethereumjs/common');
  const { createEVM } = await import('@ethereumjs/evm');
  const stateManager = f.node.evm.stateManager;
  for (const chainId of [8453, Number(LOCAL_CHAIN)]) {
    const node = new EvmNode(chainId, null);
    node.evm = await createEVM({ common: createCustomCommon({ chainId }, Mainnet), stateManager });
    if (chainId === 8453) await assert.rejects(node.deploy(code));
    else assert.ok(await node.deploy(code));
  }
});

test('a custom two-payment policy reopens only one slot exactly 24h later', async () => {
  const f = await safeFixture({ limits: TWO_PAYOUT_LIMITS });
  await f.mint(2000n * USD);
  await f.advance(86_400 - START % 86_400 - 10);
  const pay = async (id: string, player = 'a', recipient = DESTINATION) => {
    const w = { ...order(id, 1n, player), recipient };
    return f.pay(payCall(w, await f.permission(w)));
  };
  assert.ok(await pay('one'));
  await f.advance(20);
  assert.ok(await pay('two', 'a', f.owner));
  assert.equal(await pay('three'), false);
  assert.ok(await pay('other', 'b'));
  assert.ok(await f.control(schedule(TWO_PAYOUT_LIMITS)));
  await f.advance(86_400 - 21);
  assert.ok(await f.control(apply));
  assert.equal(await pay('three'), false);
  await f.advance(1);
  assert.ok(await pay('three'));
  assert.equal(await pay('four'), false);
  await f.advance(20);
  assert.ok(await pay('four'));
});

test('each payment recalculates the three percentages from live Safe USDC and rounds down', async () => {
  const f = await safeFixture({ limits: TWO_PAYOUT_LIMITS });
  await f.mint(2000n * USD + 19n);
  const pay = async (id: string, amount: bigint, player: string) => {
    const w = { ...order(id, 1n, player), amount };
    return f.pay(payCall(w, await f.permission(w)));
  };
  assert.equal(await pay('over', 100n * USD + 1n, 'a'), false);
  assert.ok(await pay('first', 100n * USD, 'a'));
  assert.equal(await pay('single', 95n * USD + 1n, 'b'), false);
  assert.equal(await pay('player', 90n * USD + 2n, 'a'), false);
  assert.ok(await pay('second', 90n * USD + 1n, 'a'));
  assert.ok(await pay('third', 90n * USD, 'b'));
  assert.ok(await pay('fourth', 60n * USD, 'c'));
  // 1660.000018 in Safe, 332.000003 for everyone, 340.000001 already sent.
  assert.equal(await pay('global', USD, 'd'), false);
  await f.mint(50n * USD);
  assert.equal(await pay('global', 2n * USD + 3n, 'd'), false);
  assert.ok(await pay('global', 2n * USD + 2n, 'd'));
});

test('owner approvals cannot empty the reserve even after 24 hours, replenishment restores capacity', async () => {
  const f = await safeFixture();
  const pay = async (id: string) => {
    const w = order(id, 1n);
    return f.pay(payCall(w, await f.permission(w)));
  };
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

test('invalid count, floor, and percentage policies are refused even with a device signature', async () => {
  const f = await safeFixture();
  for (const [index, value] of [[4, 0n], [5, 0n], [6, 0n], [6, 1001n], [7, 2001n], [8, 10001n]] as const) {
    const bad: Limits = [...TEST_LIMITS];
    bad[index] = value;
    assert.equal(await f.control(schedule(bad)), false);
  }
  assert.equal(await f.view(selector('applyAfter()')), 0n);
  await f.mint(100_000n * USD);
  const large = order('still capped', 501n);
  assert.equal(await f.pay(payCall(large, await f.permission(large))), false);
});

test('default Safe pays one dollar once per rolling day, even across addresses, midnight and a policy refresh', async () => {
  const f = await safeFixture();
  await f.mint(2000n * USD);
  await f.advance(86_400 - START % 86_400 - 10);
  const pay = async (id: string, player = 'a', recipient = DESTINATION, amount = USD) => {
    const w = { ...order(id, 1n, player), recipient, amount };
    return f.pay(payCall(w, await f.permission(w)));
  };
  assert.equal(await pay('too small', 'a', DESTINATION, USD - 1n), false);
  assert.ok(await pay('one'));
  await f.advance(20);
  assert.equal(await pay('two', 'a', f.owner), false);
  assert.ok(await pay('other', 'b'));
  assert.ok(await f.control(schedule(TEST_LIMITS)));
  await f.advance(86_400 - 21);
  assert.ok(await f.control(apply));
  assert.equal(await pay('two'), false);
  await f.advance(1);
  assert.ok(await pay('two'));
  assert.equal(await pay('three'), false);
  assert.equal(await f.spent(order().player), USD);
});
