import test from 'node:test';
import assert from 'node:assert/strict';
import { APPLY, CANCEL, LOCAL_CHAIN, PAUSE, pad, scheduleCall as schedule, selector, setPayerCall, type Limits } from '../../scripts/crypto-gateway/safe-abi';
import { delegationTarget, MODULE_SELECTORS, moduleMatches, readSafeLimits, readSafeOwners, readSafeQuote, safePayCall, safePayoutKey, safePlayerKey,
  safeQuoteCall, SAFE_PROBE_CALL, SAFE_SELECTORS } from '../../server/chain-gateway/safe';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { safeFixture, send, order, TEST_LIMITS, TWO_PAYOUT_LIMITS, TEST_GUARDS, START, DELAY, DESTINATION, USD } from './safe-fixture';
import { EvmNode, COMPILED } from './evm-node';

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
  assert.equal(await address('usdc'), f.node.usdc);
  assert.equal(await address('payer'), f.payer);
  assert.equal(await f.view(MODULE_SELECTORS.delay), DELAY);
  assert.equal(await f.view(MODULE_SELECTORS.paused), 0n);
  const limits = readSafeLimits(await f.raw(MODULE_SELECTORS.limits));
  assert.deepEqual([limits.minimum, limits.maximum, limits.playerDay, limits.casinoDay, limits.reserve, BigInt(limits.withdrawals), BigInt(limits.singleBps),
    BigInt(limits.playerBps), BigInt(limits.casinoBps)], TEST_LIMITS);
  const code = await f.node.code(f.module);
  assert.ok(moduleMatches(code, f.safe, f.node.usdc, DELAY, false));
  assert.equal(moduleMatches(code, f.payer, f.node.usdc, DELAY, false), false);
  assert.equal(moduleMatches(code, f.safe, f.safe, DELAY, false), false);
  assert.equal(moduleMatches(code, f.safe, f.node.usdc, DELAY + 1n, false), false);
  assert.equal(moduleMatches(await f.node.code(f.node.factory), f.safe, f.node.usdc, DELAY, false), false);
  // quote(): the payout in flight is reported as included once it is used; a pause leaves no surplus.
  const before = readSafeQuote(await f.raw(safeQuoteCall('a', '1')));
  assert.equal(before.included, false);
  assert.equal(before.surplus, 1000n * USD);
  assert.equal(before.maximum, 100n * USD);
  assert.ok(await f.pay(order('1')));
  const after = readSafeQuote(await f.raw(safeQuoteCall('a', '1')));
  assert.equal(after.included, true);
  // The player's day is a share of the live balance: 10% of 1990 USDC, less the 10 USDC just paid.
  assert.equal(after.playerLeft, 189n * USD);
  assert.equal(after.slots, 0n);
  assert.ok(await f.exec(f.module, PAUSE));
  assert.equal(readSafeQuote(await f.raw(safeQuoteCall('b'))).surplus, 0n);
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
  assert.equal(readSafeLimits(await f.raw(MODULE_SELECTORS.limits)).maximum, 2n * USD);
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
  assert.equal(readSafeLimits(await f.raw(MODULE_SELECTORS.limits)).maximum, NEXT[1]);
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

test('a failed USDC call rolls back the id and all limit counters, including false returns', async () => {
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

test('the module deploys only on Base and Base Sepolia, at a Safe and a token with code, with a valid payer, delay and limits', async () => {
  const f = await safeFixture();
  const code = (args: (string | bigint)[]) => COMPILED.RoyalSafePayoutModule.bytecode + args.map(pad).join('');
  const valid = [f.safe, f.node.usdc, f.payer, DELAY, ...TEST_LIMITS];
  const { createCustomCommon, Mainnet } = await import('@ethereumjs/common');
  const { createEVM } = await import('@ethereumjs/evm');
  const stateManager = f.node.evm.stateManager;
  for (const chainId of [1, 84531, 11155111, 8453, Number(LOCAL_CHAIN)]) {
    const node = new EvmNode(chainId, null);
    node.evm = await createEVM({ common: createCustomCommon({ chainId }, Mainnet), stateManager });
    if (chainId !== 8453 && chainId !== Number(LOCAL_CHAIN)) await assert.rejects(node.deploy(code(valid)));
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

test('each payment recalculates the three percentages from live Safe USDC and rounds down', async () => {
  const f = await safeFixture({ limits: TWO_PAYOUT_LIMITS });
  await f.mint(2000n * USD + 19n);
  const pay = (id: string, amount: bigint, player: string) => f.pay({ ...order(id, 1n, player), amount });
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
