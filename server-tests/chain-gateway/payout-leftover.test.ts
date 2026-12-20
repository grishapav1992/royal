import assert from 'node:assert/strict';
import test from 'node:test';
import { payoutLeftover, type ChainPayoutNetworkView } from '../../src/shared/chainPayouts';

// The cashier's advice when a withdrawal would leave less than the smallest one (src/ui/CryptoWalletUI.ts shows it).

const usd = (value: number) => BigInt(Math.round(value * 1_000_000));
const network = (value: Partial<Record<'minUnits' | 'maxUnits' | 'leftUnits', number>> = {}): ChainPayoutNetworkView => ({ id: 'base', name: 'Base', tokens: ['USDC'], dailyUnits: String(usd(500)),
  minUnits: String(usd(value.minUnits ?? 50)), maxUnits: String(usd(value.maxUnits ?? 500)), leftUnits: String(usd(value.leftUnits ?? 500)) });
const advice = (balance: number, amount: number, limits = {}) => {
  const answer = payoutLeftover(network(limits), usd(balance), usd(amount));
  return answer && [Number(answer.restUnits) / 1e6, answer.advise, answer.advise === 'wait' ? null : Number(answer.units) / 1e6];
};

test('a rest below the smallest withdrawal is named with the way to get everything', () => {
  assert.deepEqual(advice(520, 500), [20, 'split', 470]);
  assert.deepEqual(advice(120, 100), [20, 'all', 120], 'one withdrawal takes it all');
  assert.deepEqual(advice(500, 480), [20, 'all', 500], 'up to the largest one');
  assert.deepEqual(advice(520.376543, 500), [20.376543, 'split', 470.37], 'whole cents, and the rest is never below the smallest');
  assert.deepEqual(advice(550, 500.01, { maxUnits: 510, leftUnits: 510 }), [49.99, 'split', 500]);
  assert.deepEqual(advice(80, 70, { leftUnits: 70 }), [10, 'wait', null], 'today takes 70 and 30 is too little');
  assert.deepEqual(advice(100, 70, { leftUnits: 70 }), [30, 'split', 50], 'exactly two smallest ones');
  assert.deepEqual(advice(99.99, 70, { leftUnits: 70 }), [29.99, 'wait', null]);
});

test('nothing is said when nothing is locked or the amount is refused anyway', () => {
  assert.equal(advice(550, 500), null, 'exactly the smallest stays');
  assert.equal(advice(500, 500), null, 'nothing stays');
  assert.equal(advice(500.009999, 500), null, 'less than a cent stays');
  assert.deepEqual(advice(500.01, 500), [0.01, 'split', 450.01]);
  assert.equal(advice(60, 49.99), null, 'below the smallest');
  assert.equal(advice(520, 500.01), null, 'above the largest');
  assert.equal(advice(120, 100, { leftUnits: 90 }), null, 'above what is left of the 24 hours');
  assert.equal(advice(90, 100), null, 'more than the balance');
});

test('the advised amount never leads to another advice', () => {
  for (let cents = 5000; cents <= 120_000; cents += 137) for (const left of [500, 260, 70]) {
    const balance = cents / 100, largest = Math.min(balance, left), answer = advice(balance, largest, { leftUnits: left });
    if (answer && answer[1] !== 'wait') assert.equal(advice(balance, answer[2] as number, { leftUnits: left }), null, `${balance} with ${left} left`);
  }
});
