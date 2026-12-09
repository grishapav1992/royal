import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TH_WEIGHTS, TH_ORB_WEIGHTS, TH_ORB_VALUES, TH_PAYTABLE, TH_SCATTER, TH_ORB_CELL, TH_MODES, TH_CAP_MILLI, TH_MAX_WIN,
  TH_FREE_AWARD, TH_MAX_FREE_SPINS, TH_CELLS, TH_PAYING,
  thDraw, thWins, thTumble, thSpin, thBaseSpinMilli, thFreeSpinMilli, thPlayRound, thScatterPay, thOrbValue,
} from '../src/shared/thunderHallMath.ts';
import {cascadeRandom} from '../scripts/game-math/rtp-temple-cascade-model.mjs';
import {exactFirstFieldNoWin, exactFirstFieldScatters, ratio} from '../scripts/game-math/thunder-hall-model.mjs';

const ORB = TH_PAYING + 1;
const before = (weights, index) => weights.slice(0, index).reduce((a, b) => a + b, 0);
// Draw tickets that produce one cell: a symbol, a scatter, or an orb of a given value.
const tickets = (set, cell) => cell > TH_ORB_CELL
  ? [before(TH_WEIGHTS[set], ORB), before(TH_ORB_WEIGHTS[set], TH_ORB_VALUES.indexOf(cell - TH_ORB_CELL))]
  : [before(TH_WEIGHTS[set], cell)];
const scripted = (set, cells) => { const queue = cells.flatMap(c => tickets(set, c)); let i = 0; return max => { const v = queue[i++]; assert.ok(v !== undefined && v < max, 'script ran out'); return v; }; };
const orb = v => TH_ORB_CELL + v;
// Field of 30 cells that never wins: symbols 0..9 three times each.
const quiet = () => Array.from({length: TH_CELLS}, (_, i) => i % TH_PAYING);

test('draw tickets map to symbols, the scatter and orb values', () => {
  for (const set of ['base', 'double', 'free']) {
    for (let s = 0; s <= TH_SCATTER; s++) assert.equal(thDraw(set, scripted(set, [s])), s);
    for (const v of TH_ORB_VALUES) assert.equal(thOrbValue(thDraw(set, scripted(set, [orb(v)]))), v);
  }
});

test('eight or more anywhere pay by band; scatters and orbs never pay', () => {
  const grid = quiet();
  for (const p of [0, 10, 20, 1, 11, 21]) grid[p] = 9; // nine helms with the three already there
  const wins = thWins(grid);
  assert.equal(wins.length, 1);
  assert.equal(wins[0].symbol, 9);
  assert.equal(wins[0].positions.length, 9);
  assert.equal(wins[0].payMilli, TH_PAYTABLE[9][0]);
  const twelve = Array(TH_CELLS).fill(TH_SCATTER); for (let i = 0; i < 12; i++) twelve[i] = 0; for (let i = 12; i < 20; i++) twelve[i] = orb(500);
  assert.deepEqual(thWins(twelve).map(w => [w.symbol, w.payMilli]), [[0, TH_PAYTABLE[0][2]]]);
  assert.deepEqual(thWins(Array(TH_CELLS).fill(orb(2))), []);
});

test('tumble: survivors fall, scatters and orbs stay, new cells fill from the top column by column', () => {
  const grid = quiet();
  grid[24] = orb(5); grid[18] = TH_SCATTER; // column 0, rows 4 and 3
  const removed = [0, 6, 12]; // column 0, rows 0..2
  const {after, drops, refills} = thTumble(grid, removed, 'base', scripted('base', [7, 8, 9]));
  assert.deepEqual(refills, [{position: 0, cell: 7}, {position: 6, cell: 8}, {position: 12, cell: 9}]);
  assert.equal(after[24], orb(5));
  assert.equal(after[18], TH_SCATTER);
  assert.deepEqual(drops, []);
  const g2 = quiet(); g2[0] = TH_SCATTER;
  const t2 = thTumble(g2, [24], 'base', scripted('base', [3]));
  assert.equal(t2.after[6], TH_SCATTER); // fell one row
  assert.equal(t2.after[0], 3);
  assert.deepEqual(t2.drops.find(d => d.from === 0), {from: 0, to: 6});
});

test('orbs multiply the base spin only when the tumble chain won; scatter pay is not multiplied', () => {
  const s = (tumbleMilli, orbSum, scatters) => ({tumbleMilli, orbSum, scatters});
  assert.equal(thBaseSpinMilli(s(1500, 0, 0)), 1500);
  assert.equal(thBaseSpinMilli(s(1500, 12, 0)), 18000);
  assert.equal(thBaseSpinMilli(s(0, 500, 4)), thScatterPay(4));
  assert.equal(thBaseSpinMilli(s(1000, 5, 5)), 5000 + thScatterPay(5));
  assert.equal(thScatterPay(9), thScatterPay(6));
});

test('free spins: the multiplier grows only on winning spins and then applies to the whole spin', () => {
  let bonus = {awarded: TH_FREE_AWARD, played: 0, multiplier: 0};
  let step = thFreeSpinMilli({tumbleMilli: 0, orbSum: 50, scatters: 0}, bonus);
  assert.deepEqual(step, {milli: 0, bonus: {awarded: 15, played: 1, multiplier: 0}});
  step = thFreeSpinMilli({tumbleMilli: 1000, orbSum: 0, scatters: 0}, step.bonus);
  assert.equal(step.milli, 1000);
  step = thFreeSpinMilli({tumbleMilli: 1000, orbSum: 7, scatters: 0}, step.bonus);
  assert.equal(step.milli, 7000); assert.equal(step.bonus.multiplier, 7);
  step = thFreeSpinMilli({tumbleMilli: 2000, orbSum: 3, scatters: 3}, step.bonus);
  assert.equal(step.milli, 20000); assert.equal(step.bonus.multiplier, 10); assert.equal(step.bonus.awarded, 20);
  bonus = {awarded: TH_MAX_FREE_SPINS - 2, played: 40, multiplier: 4};
  assert.equal(thFreeSpinMilli({tumbleMilli: 0, orbSum: 0, scatters: 6}, bonus).bonus.awarded, TH_MAX_FREE_SPINS);
});

test('a scripted spin with a win, an orb and four scatters triggers the bonus', () => {
  const field = quiet();
  for (const p of [0, 1, 2, 3, 4, 5]) field[p] = 9; // nine helms (three already in the quiet field)
  field[24] = TH_SCATTER; field[25] = TH_SCATTER; field[26] = TH_SCATTER; field[27] = TH_SCATTER; field[28] = orb(3);
  // After removing the nine helms: the refill must not win again. Refills by column, top first.
  const helms = field.flatMap((c, i) => c === 9 ? [i] : []);
  const cols = [0, 1, 2, 3, 4, 5].map(c => helms.filter(p => p % 6 === c).length);
  const refill = Array.from({length: cols.reduce((a, b) => a + b, 0)}, (_, k) => 1 + (k % 3)); // three runes, five of each at most
  const spin = thSpin('base', scripted('base', [...field, ...refill]));
  assert.equal(spin.frames.length, 1);
  assert.equal(spin.tumbleMilli, TH_PAYTABLE[9][0]);
  assert.equal(spin.orbSum, 3);
  assert.equal(spin.scatters, 4);
  assert.equal(thBaseSpinMilli(spin), TH_PAYTABLE[9][0] * 3 + thScatterPay(4));
});

test('the round never pays more than 5000 stakes and stops the bonus at the cap', () => {
  const random = cascadeRandom(5);
  let capped = 0;
  for (let i = 0; i < 4000; i++) {
    const r = thPlayRound('buy', random);
    assert.ok(r.totalMilli <= TH_CAP_MILLI);
    assert.ok(r.bonus.played <= r.bonus.awarded && r.bonus.awarded <= TH_MAX_FREE_SPINS);
    if (r.capped) { capped++; assert.equal(r.totalMilli, TH_MAX_WIN * 1000); assert.ok(r.rawMilli >= r.totalMilli); }
    else assert.equal(r.bonus.played, r.bonus.awarded);
  }
  assert.ok(capped <= 4);
});

test('modes: prices and the only difference of «Двойной шанс» is the scatter weight', () => {
  assert.equal(TH_MODES.normal.costMilli, 1000);
  assert.equal(TH_MODES.double.costMilli, 1250);
  assert.equal(TH_MODES.buy.costMilli, 100000);
  const b = TH_WEIGHTS.base, d = TH_WEIGHTS.double, f = TH_WEIGHTS.free;
  b.forEach((w, i) => { if (i !== TH_SCATTER) assert.equal(d[i], w); });
  assert.ok(d[TH_SCATTER] > b[TH_SCATTER]);
  for (let i = 0; i < TH_PAYING; i++) assert.equal(f[i], b[i]);
  for (const row of TH_PAYTABLE) assert.ok(row[0] < row[1] && row[1] < row[2]);
});

test('exact first-field probabilities agree with sampled fields', () => {
  for (const set of ['base', 'double', 'free']) {
    let sum = 0n; const {denominator} = exactFirstFieldScatters(set, 0);
    for (let k = 0; k <= TH_CELLS; k++) sum += exactFirstFieldScatters(set, k).numerator;
    assert.equal(sum, denominator);
    const exact = 1 - ratio(exactFirstFieldNoWin(set));
    const random = cascadeRandom(77 + set.length);
    let wins = 0; const n = 60000;
    for (let i = 0; i < n; i++) if (thWins(Array.from({length: TH_CELLS}, () => thDraw(set, random))).length) wins++;
    const p = wins / n, half = 1.96 * Math.sqrt(exact * (1 - exact) / n);
    assert.ok(Math.abs(p - exact) <= 1.5 * half, `${set} ${p} vs ${exact}`);
  }
});
