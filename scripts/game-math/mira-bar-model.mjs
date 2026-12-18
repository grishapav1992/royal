// Бар Миры (studio-mira-bar) model, rules versions 1 and 2 (current: 2).
//   node scripts/game-math/mira-bar-model.mjs [--rules 1|2] [--bonuses N] [--seed S] [--calibrate] [--json]
// Base game: exact. Given the symbol the shakers open as, the five reels are
// independent, so the 243-ways expectation factorises into per-reel means and
// zero probabilities, and the bell count is a convolution over reels.
// Bonus: the ways pay of one free spin is exact (it does not depend on orders);
// the number of free spins and the multiplier-weighted order completions come
// from simulating whole bonuses with the real rule functions.
import {
  MB_STRIPS_BY_RULES, MB_PAYTABLE, MB_PAYING, MB_SHAKER, MB_BELL, MB_REVEAL_WEIGHTS, MB_FREE_SPINS, MB_TIERS,
  MB_ORDER_PRIZE_BY_RULES, MB_RULES_VERSION, MB_SHIFT_STEPS, MB_MAX_WIN, mbWindow, mbStartBonus, mbBonusSpin, mbBonusOver,
  mbMaxRoundHundredths, validMbRulesVersion,
} from '../../src/shared/miraBarMath.ts';

export const TARGET = 0.96;

// ---- exact base ----
function windows(strip) { return strip.map((_, stop) => mbWindow(strip, stop)); }
const rulesOf = rules => { if (!validMbRulesVersion(rules)) throw Error('unknown Mira Bar rules version ' + rules); return rules; };
export function waysPerSpin(kind, rules = MB_RULES_VERSION) {
  const reels = MB_STRIPS_BY_RULES[rulesOf(rules)][kind].map(windows);
  const wTotal = MB_REVEAL_WEIGHTS.reduce((a, b) => a + b, 0);
  let ev = 0; // hundredths of stake
  const bySymbol = new Array(8).fill(0);
  MB_PAYING.forEach((r, ri) => {
    const pr = MB_REVEAL_WEIGHTS[ri] / wTotal;
    for (const s of MB_PAYING) {
      const E = [], Z = [];
      for (const ws of reels) {
        let sum = 0, zero = 0;
        for (const w of ws) {
          const c = w.filter(x => x === s || (x === MB_SHAKER && r === s)).length;
          sum += c; if (c === 0) zero++;
        }
        E.push(sum / ws.length); Z.push(zero / ws.length);
      }
      for (let n = 3; n <= 5; n++) {
        let p = 1; for (let i = 0; i < n; i++) p *= E[i];
        if (n < 5) p *= Z[n];
        const v = pr * MB_PAYTABLE[s][n - 3] * p;
        ev += v; bySymbol[s] += v;
      }
    }
  });
  return {hundredths: ev, bySymbol};
}
export function bellDistribution(rules = MB_RULES_VERSION) {
  let dist = [1];
  for (const strip of MB_STRIPS_BY_RULES[rulesOf(rules)].base) {
    const ws = windows(strip);
    const p = ws.filter(w => w.includes(MB_BELL)).length / ws.length;
    if (ws.some(w => w.filter(x => x === MB_BELL).length > 1)) throw Error('two bells in one window');
    const next = new Array(dist.length + 1).fill(0);
    dist.forEach((q, k) => { next[k] += q * (1 - p); next[k + 1] += q * p; });
    dist = next;
  }
  return dist; // P(exactly k bells), k = 0..5
}

// ---- bonus simulation ----
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function simulateBonuses(bells, n, seed, rules = MB_RULES_VERSION) {
  const u = mulberry32(seed);
  const random = max => Math.floor(u() * max);
  const acc = {n, spins: 0, mult: {simple: 0, medium: 0, signature: 0}, count: {simple: 0, medium: 0, signature: 0},
    orders: 0, orders2: 0, total2: 0, ways: 0, stage: [0, 0, 0, 0], completed: 0, maxSpins: 0};
  for (let k = 0; k < n; k++) {
    let b = mbStartBonus(bells, random, rulesOf(rules));
    while (!mbBonusOver(b)) b = mbBonusSpin(b, random).bonus;
    acc.spins += b.spinsPlayed; acc.maxSpins = Math.max(acc.maxSpins, b.spinsPlayed);
    for (const c of b.completions) { acc.mult[c.tier] += c.mult; acc.count[c.tier]++; }
    acc.orders += b.ordersHundredths; acc.orders2 += b.ordersHundredths ** 2; acc.total2 += (b.ordersHundredths + b.waysHundredths) ** 2;
    acc.ways += b.waysHundredths; acc.stage[b.stage]++; acc.completed += b.completed;
  }
  return acc;
}

// The simulated completions do not depend on the prizes, so `prizes` only rescales the order value.
export function model({bonuses = 200000, seed = 20261207, rules = MB_RULES_VERSION, prizes = MB_ORDER_PRIZE_BY_RULES[rulesOf(rules)]} = {}) {
  const base = waysPerSpin('base', rules), bonusWays = waysPerSpin('bonus', rules);
  const bells = bellDistribution(rules);
  const starts = [3, 4, 5].map((k, i) => {
    const sim = simulateBonuses(k, bonuses, seed + 101 * i, rules);
    const spins = sim.spins / sim.n;
    const ordersMean = MB_TIERS.reduce((a, t) => a + prizes[t] * sim.mult[t] / sim.n, 0);
    // Sample variance of the whole bonus value (orders plus ways), used for the interval.
    const tMean = (sim.orders + sim.ways) / sim.n, tVar = sim.total2 / sim.n - tMean ** 2;
    return {
      bells: k, freeSpins: MB_FREE_SPINS[k], p: bells[k], spins, maxSpins: sim.maxSpins,
      multPer: Object.fromEntries(MB_TIERS.map(t => [t, sim.mult[t] / sim.n])),
      countPer: Object.fromEntries(MB_TIERS.map(t => [t, sim.count[t] / sim.n])),
      completed: sim.completed / sim.n,
      stageShare: sim.stage.map(x => x / sim.n),
      value: spins * bonusWays.hundredths + ordersMean,
      waysSimulated: sim.ways / sim.n, waysExact: spins * bonusWays.hundredths,
      valueVar: tVar, n: sim.n,
    };
  });
  const pTrigger = starts.reduce((a, s) => a + s.p, 0);
  const bonusRtp = starts.reduce((a, s) => a + s.p * s.value, 0) / 100;
  const rtp = base.hundredths / 100 + bonusRtp;
  // 95% half-width of the sampled bonus part: the base game is exact, and each start
  // is simulated independently, so the variances of the three bonus means add up.
  const half = 1.96 * Math.sqrt(starts.reduce((a, s) => a + (s.p ** 2) * s.valueVar / s.n, 0)) / 100;
  return {
    rules, rtp, half, baseWays: base.hundredths / 100, baseBySymbol: base.bySymbol.map(x => x / 100),
    bonusWaysPerSpin: bonusWays.hundredths / 100, pTrigger, triggerEvery: 1 / pTrigger, bonusRtp, starts,
    maxRoundStakes: mbMaxRoundHundredths(rules) / 100, cap: MB_MAX_WIN,
  };
}

// Prize scale that hits the target with the prize ratios kept.
export function calibrate(m) {
  const prizes = MB_ORDER_PRIZE_BY_RULES[m.rules];
  const fixed = m.baseWays + m.starts.reduce((a, s) => a + s.p * s.spins * m.bonusWaysPerSpin, 0);
  const ordersUnit = m.starts.reduce((a, s) => a + s.p * MB_TIERS.reduce((x, t) => x + prizes[t] * s.multPer[t], 0), 0) / 100;
  const lambda = (TARGET - fixed) / ordersUnit;
  return {lambda, prizes: Object.fromEntries(MB_TIERS.map(t => [t, prizes[t] * lambda]))};
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (name, d) => { const i = process.argv.indexOf(name); return i > 0 ? Number(process.argv[i + 1]) : d; };
  const m = model({bonuses: arg('--bonuses', 200000), seed: arg('--seed', 20261207), rules: arg('--rules', MB_RULES_VERSION)});
  if (process.argv.includes('--json')) { console.log(JSON.stringify(m, null, 2)); process.exit(0); }
  const pct = x => (x * 100).toFixed(3) + '%';
  console.log(`rules ${m.rules}: RTP ${pct(m.rtp)} ± ${pct(m.half)} (95%)  base ways ${pct(m.baseWays)}  bonus ${pct(m.bonusRtp)}`);
  console.log(`bonus every ${m.triggerEvery.toFixed(1)} spins; bonus ways per free spin ${m.bonusWaysPerSpin.toFixed(4)} stakes`);
  for (const s of m.starts) {
    console.log(`  ${s.bells} bells p=${s.p.toExponential(3)} spins ${s.spins.toFixed(2)} (max ${s.maxSpins}) orders ${s.completed.toFixed(2)} value ${(s.value / 100).toFixed(2)} stakes`);
    console.log(`    counts ${MB_TIERS.map(t => t + ' ' + s.countPer[t].toFixed(2)).join(', ')}; stage>=1 ${pct(1 - s.stageShare[0])} >=2 ${pct(s.stageShare[2] + s.stageShare[3])} >=3 ${pct(s.stageShare[3])}`);
    console.log(`    ways sim ${(s.waysSimulated / 100).toFixed(3)} vs exact ${(s.waysExact / 100).toFixed(3)}`);
  }
  console.log(`largest possible round ${m.maxRoundStakes} stakes, cap ${m.cap}; shift steps ${MB_SHIFT_STEPS.join('/')}`);
  if (process.argv.includes('--calibrate')) console.log('calibration', JSON.stringify(calibrate(m)));
}
