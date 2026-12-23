import assert from 'node:assert/strict';
import test from 'node:test';
import { writeOffCalculation, writeOffPayouts, writeOffPlan, type WriteOffView } from '../../src/shared/chainWriteOff';

// The calculation of a write-off alone (docs/crypto-gateway.md, «Списание пропавшего пополнения»); who carries it out: cash-games.test.ts.

const USD = 1_000_000n;
const view = (value: Partial<WriteOffView> = {}): WriteOffView => ({ depositId: 'base-sepolia:0x00:0', playerId: 'p', network: 'base-sepolia', token: 'USDC', units: String(25n * USD), open: true,
  resolveId: null, takenUnits: null, gamesEvent: null, availableUnits: '0', payouts: [], signedUnits: '0', otherUnits: '0', moving: false, ...value });
const payout = (id: string, usd: bigint, createdAt: number) => ({ id, units: String(usd * USD), createdAt });

test('withdrawals are cancelled from the newest one, and only as many as the missing money needs', () => {
  const payouts = [payout('a', 10n, 1), payout('b', 20n, 3), payout('c', 30n, 2)], ids = (missing: bigint) => writeOffPayouts(payouts, missing * USD).map(p => p.id);
  assert.deepEqual([ids(0n), ids(-5n), ids(20n), ids(21n), ids(51n), ids(900n)], [[], [], ['b'], ['b', 'c'], ['b', 'c', 'a'], ['b', 'c', 'a']]);
  // Asked in the same moment: the order is still the same every time.
  assert.deepEqual(writeOffPayouts([payout('a', 1n, 1), payout('b', 1n, 1)], USD).map(p => p.id), ['b']);
  assert.deepEqual(writeOffPayouts([payout('b', 1n, 1), payout('a', 1n, 1)], USD).map(p => p.id), ['b']);
  assert.deepEqual(payouts.map(p => p.id), ['a', 'b', 'c'], 'the list itself stays');
});

test('the deposit and what was won on it go, losses are not a debt, and the owner chooses only when own money is mixed in', () => {
  const sums = (v: Partial<WriteOffView>, games: bigint, result: bigint) => {
    const p = writeOffPlan(view(v), { units: games * USD, result: result * USD });
    return [p.all.take, p.all.left, p.deposit.take, p.own].map(n => Number(n / USD)).concat(p.choice ? 1 : 0);
  };
  assert.deepEqual(sums({ payouts: [payout('a', 100n, 1)] }, 0n, 75n), [100, 0, 25, 0, 0], 'won 75, all of it in a withdrawal');
  assert.deepEqual(sums({}, 10n, -15n), [10, 0, 10, 0, 0], 'lost 15 of it');
  assert.deepEqual(sums({}, 0n, -25n), [0, 0, 0, 0, 0], 'lost all of it');
  assert.deepEqual(sums({}, 175n, 50n), [75, 100, 25, 100, 1], 'own hundred and 50 won');
  assert.deepEqual(sums({}, 95n, -30n), [25, 70, 25, 100, 0], 'own hundred and a loss: no choice');
  assert.deepEqual(sums({ otherUnits: String(20n * USD) }, 95n, 50n), [75, 20, 25, 0, 0], 'what is left is another deposit nobody confirmed: not own money');
  assert.deepEqual(sums({ signedUnits: String(90n * USD) }, 10n, 75n), [10, 0, 10, 0, 0], 'the rest is paid already');
  const shown = writeOffCalculation(view({ availableUnits: '3456', payouts: [payout('a', 100n, 1)] }), { units: 20_000n, result: 75n * USD });
  assert.deepEqual([shown.totalUnits, shown.gamesUnits, shown.inPayoutsUnits, shown.all.takeUnits, shown.all.leftUnits, shown.all.cancel.length], ['100023456', '20000', '100000000', '100000000', '23456', 1]);
});
