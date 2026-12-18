import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MB_STRIPS, MB_STRIPS_BY_RULES, MB_REEL_COUNTS_BY_RULES, MB_SHAKER, MB_BELL, MB_COCKTAIL, MB_LEMON, MB_MINT, MB_CHERRY, MB_ICE, MB_PAYTABLE,
  MB_MAX_WIN, MB_MAX_BONUS_SPINS, MB_ORDER_PRIZE, MB_ORDER_PRIZE_BY_RULES, MB_SHIFT_STEPS, MB_FREE_SPINS, MB_RULES_VERSION, MB_RULES_VERSIONS,
  mbWindow, mbWays, mbWaysTotal, mbSpin, mbStartBonus, mbBonusSpin, mbBonusOver, mbNewOrder, mbPlayRound,
  mbMaxRoundHundredths, mbMultiplier,
} from '../src/shared/miraBarMath.ts';
import {waysPerSpin, bellDistribution} from '../scripts/game-math/mira-bar-model.mjs';
const R = MB_RULES_VERSION;

const scripted = values => { let i = 0; return max => { const v = values[i++]; if (v === undefined) throw Error('script exhausted'); assert.ok(v < max, `draw ${v} >= ${max}`); return v; }; };
const counting = random => { const f = max => { f.calls.push(max); return random(max); }; f.calls = []; return f; };
const col = (a, b, c) => [a, b, c];
// The same generator as the model (mulberry32). A plain 31-bit LCG is too correlated
// between consecutive draws for the five-stop spin and biases the sampled means.
const generator = seed => { let a = seed >>> 0; return max => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max); }; };
const IDENTITY = [3, 2, 1]; // Fisher-Yates draws that keep lemon, mint, cherry, ice in order

test('rules: new rounds use version 2; version 2 changes only the base bells and the order prizes', () => {
  assert.equal(MB_RULES_VERSION, 2);
  assert.deepEqual(MB_RULES_VERSIONS, [1, 2]);
  assert.deepEqual(MB_REEL_COUNTS_BY_RULES[2].base, [
    [11, 10, 10, 9, 9, 8, 6, 4, 1, 3], [9, 11, 10, 10, 9, 8, 6, 4, 1, 2], [10, 9, 11, 10, 9, 8, 6, 4, 1, 3],
    [10, 10, 9, 11, 9, 8, 6, 4, 1, 2], [11, 10, 10, 9, 9, 8, 6, 4, 1, 3]]);
  // Version 1 is frozen: accepted rounds keep exactly these reels and prizes.
  assert.deepEqual(MB_REEL_COUNTS_BY_RULES[1].base, [
    [11, 10, 10, 9, 9, 8, 6, 4, 1, 2], [9, 11, 10, 10, 9, 8, 6, 4, 1, 2], [10, 9, 11, 10, 9, 8, 6, 4, 1, 2],
    [10, 10, 9, 11, 9, 8, 6, 4, 1, 2], [11, 10, 10, 9, 9, 8, 6, 4, 1, 2]]);
  assert.deepEqual(MB_ORDER_PRIZE_BY_RULES[1], {simple: 200, medium: 500, signature: 2000});
  assert.deepEqual(MB_ORDER_PRIZE_BY_RULES[2], {simple: 90, medium: 220, signature: 880});
  assert.deepEqual(MB_ORDER_PRIZE, MB_ORDER_PRIZE_BY_RULES[2]);
  assert.deepEqual(MB_REEL_COUNTS_BY_RULES[1].bonus, MB_REEL_COUNTS_BY_RULES[2].bonus);
  assert.deepEqual(MB_STRIPS_BY_RULES[1].bonus, MB_STRIPS_BY_RULES[2].bonus);
  // Reels 2 and 4 are the same strips in both versions; reels 1, 3 and 5 gain one bell.
  for (const i of [1, 3]) assert.deepEqual(MB_STRIPS_BY_RULES[1].base[i], MB_STRIPS_BY_RULES[2].base[i]);
  for (const i of [0, 2, 4]) {
    assert.equal(MB_STRIPS_BY_RULES[2].base[i].length, 71);
    assert.equal(MB_STRIPS_BY_RULES[2].base[i].filter(s => s === MB_BELL).length, 3);
  }
});

test('strips: declared composition; a window has at most one bell, one shaker, two of a symbol with shakers (both versions)', () => {
  for (const rules of MB_RULES_VERSIONS) for (const kind of ['base', 'bonus']) MB_STRIPS_BY_RULES[rules][kind].forEach((strip, i) => {
    const counts = new Array(10).fill(0); strip.forEach(s => counts[s]++);
    assert.deepEqual(counts, [...MB_REEL_COUNTS_BY_RULES[rules][kind][i]]);
    for (let stop = 0; stop < strip.length; stop++) {
      const w = mbWindow(strip, stop);
      assert.ok(w.filter(x => x === MB_BELL).length <= 1 && w.filter(x => x === MB_SHAKER).length <= 1, `v${rules} ${kind} ${i} ${stop}`);
      for (let sym = 0; sym < 8; sym++) assert.ok(w.filter(x => x === sym || x === MB_SHAKER).length <= 2, `v${rules} ${kind} reel ${i} stop ${stop}: ${w}`);
    }
  });
  for (const rules of MB_RULES_VERSIONS) assert.ok(MB_STRIPS_BY_RULES[rules].bonus.flat().every(s => s !== MB_BELL));
});

test('243 ways: adjacent reels from the left, ways multiply, pays per way', () => {
  const L = MB_LEMON, W = 6, B = 4;
  // lemon on reels 1-3 (2 x 1 x 1 ways), whisky on reels 1-4 (1 x 1 x 2 x 1 ways)
  const grid = [col(L, L, W), col(L, W, B), col(B, L, W), col(W, W, B), col(B, B, B)];
  const wins = mbWays(grid);
  assert.deepEqual(wins.find(w => w.symbol === L), {symbol: L, reels: 3, ways: 2, payHundredths: MB_PAYTABLE[L][0] * 2});
  assert.deepEqual(wins.find(w => w.symbol === W), {symbol: W, reels: 4, ways: 2, payHundredths: MB_PAYTABLE[W][1] * 2});
  assert.equal(wins.find(w => w.symbol === B), undefined); // beer missing on reel 1
  assert.equal(mbWaysTotal([col(L, 1, 2), col(3, 4, 5), col(L, 6, 7), col(L, 1, 2), col(L, 1, 2)]), 0); // gap on reel 2
});

test('all shakers open as one symbol, drawn only when a shaker is visible', () => {
  const strips = MB_STRIPS.base;
  const stopWith = (strip, symbol) => strip.findIndex((_, s) => mbWindow(strip, s).includes(symbol));
  const stopWithout = (strip, symbol) => strip.findIndex((_, s) => !mbWindow(strip, s).includes(symbol));
  const withShaker = strips.map((s, i) => (i < 2 ? stopWith(s, MB_SHAKER) : stopWithout(s, MB_SHAKER)));
  const r = counting(scripted([...withShaker, 26])); // weights total 29; 26 falls on whisky (26-27)
  const spin = mbSpin('base', r, R);
  assert.equal(spin.shakers, 2);
  assert.equal(spin.reveal, 6);
  assert.deepEqual(r.calls, [...strips.map(s => s.length), 29]);
  assert.ok(spin.grid.flat().every(s => s !== MB_SHAKER));
  const none = counting(scripted(strips.map(s => stopWithout(s, MB_SHAKER))));
  assert.equal(mbSpin('base', none, R).reveal, null);
  assert.equal(none.calls.length, 5);
});

test('orders: pour, settle in tier order at the multiplier before the step, replace and add spins', () => {
  let b = mbStartBonus(3, scripted([...IDENTITY, ...IDENTITY, ...IDENTITY]), R);
  assert.equal(b.spinsLeft, MB_FREE_SPINS[3]);
  assert.deepEqual(b.orders.map(o => o.symbols), [[MB_LEMON, MB_MINT], [MB_LEMON, MB_MINT, MB_CHERRY], [MB_COCKTAIL, MB_LEMON, MB_MINT]]);
  // Pretend two orders are one symbol short and the stage is just below a threshold.
  b = {...b, completed: MB_SHIFT_STEPS[0] - 1, orders: b.orders.map(o => ({...o, have: o.need.map(n => n - (o.tier === 'signature' ? 3 : 1))}))};
  // A bonus window with lemon, mint and cherry on every reel completes simple and medium.
  const strips = MB_STRIPS.bonus;
  const stops = strips.map(strip => strip.findIndex((_, s) => { const w = mbWindow(strip, s); return w.includes(MB_LEMON) && w.includes(MB_MINT) && !w.includes(MB_SHAKER); }));
  assert.ok(stops.every(x => x >= 0), 'every bonus reel has a window with lemon and mint and no shaker');
  const res = mbBonusSpin(b, scripted([...stops, ...IDENTITY, ...IDENTITY, ...IDENTITY]));
  assert.deepEqual(res.done.slice(0, 1), ['simple']);
  const first = res.bonus.completions[0];
  assert.equal(first.mult, mbMultiplier(0)); // paid before its own step raised the stage
  assert.equal(res.bonus.stage >= 1, true);
  if (res.done.includes('medium')) assert.equal(res.bonus.completions[1].mult, mbMultiplier(1));
  assert.equal(res.bonus.orders.find(o => o.tier === 'simple').have.every(h => h === 0), true);
});

test('bonus length: extra spins on medium and signature, never more than the maximum; prizes follow the bonus rules', () => {
  const random = generator(7);
  for (let k = 0; k < 400; k++) {
    const rules = MB_RULES_VERSIONS[k % 2];
    let b = mbStartBonus(5, random, rules);
    while (!mbBonusOver(b)) b = mbBonusSpin(b, random).bonus;
    assert.ok(b.spinsPlayed <= MB_MAX_BONUS_SPINS);
    const extra = b.completions.filter(c => c.tier !== 'simple').length;
    assert.equal(b.spinsPlayed, Math.min(MB_MAX_BONUS_SPINS, MB_FREE_SPINS[5] + extra));
    const expected = b.completions.reduce((a, c) => a + MB_ORDER_PRIZE_BY_RULES[rules][c.tier] * c.mult, 0);
    assert.equal(b.ordersHundredths, expected);
  }
});

test('the win cap never binds', () => {
  for (const rules of MB_RULES_VERSIONS) assert.ok(mbMaxRoundHundredths(rules) < MB_MAX_WIN * 100, `v${rules} ${mbMaxRoundHundredths(rules)}`);
  // Version 1 keeps its documented bound of 8 958 stakes; version 2 pays smaller orders.
  assert.equal(mbMaxRoundHundredths(1), 895800);
  assert.ok(mbMaxRoundHundredths(2) < mbMaxRoundHundredths(1));
});

test('exact base ways and bell distribution agree with sampled spins (both versions)', () => {
  for (const rules of MB_RULES_VERSIONS) {
  const exact = waysPerSpin('base', rules).hundredths;
  const bells = bellDistribution(rules);
  assert.ok(Math.abs(bells.reduce((a, b) => a + b, 0) - 1) < 1e-12);
  let sum = 0, sum2 = 0, trig = 0; const N = 300000;
  const random = generator(20261207);
  for (let i = 0; i < N; i++) {
    const spin = mbSpin('base', random, rules); const v = mbWaysTotal(spin.grid);
    sum += v; sum2 += v * v; if (spin.grid.flat().filter(s => s === MB_BELL).length >= 3) trig++;
  }
  const mean = sum / N, se = Math.sqrt((sum2 / N - mean * mean) / N);
  assert.ok(Math.abs(mean - exact) < 4 * se, `sampled ${mean} exact ${exact} se ${se}`);
  const p = bells[3] + bells[4] + bells[5], seT = Math.sqrt(p * (1 - p) / N);
  assert.ok(Math.abs(trig / N - p) < 4 * seT, `trigger ${trig / N} exact ${p}`);
  }
  // Version 2 roughly doubles the chance of the bonus: about once in 90 spins instead of 181.
  const every = rules => 1 / bellDistribution(rules).slice(3).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(every(1) - 181.3) < 0.1, String(every(1)));
  assert.ok(Math.abs(every(2) - 90.3) < 0.1, String(every(2)));
});

test('a whole round never exceeds the cap and pays base plus bonus', () => {
  const random = generator(99);
  for (let i = 0; i < 3000; i++) {
    const r = mbPlayRound(random, MB_RULES_VERSIONS[i % 2]);
    assert.equal(r.rules, MB_RULES_VERSIONS[i % 2]);
    if (r.bonus) assert.equal(r.bonus.rules, r.rules);
    assert.ok(r.totalHundredths <= MB_MAX_WIN * 100);
    assert.equal(r.totalHundredths, r.baseHundredths + (r.bonus ? r.bonus.ordersHundredths + r.bonus.waysHundredths : 0));
  }
});
