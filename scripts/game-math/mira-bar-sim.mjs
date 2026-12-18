// Бар Миры: whole-round simulation with the real rule functions (mbPlayRound),
// a code check against the model, not a replacement for it.
//   node scripts/game-math/mira-bar-sim.mjs [--rules 1|2] [--rounds N] [--seed S]
import {mbPlayRound, MB_MAX_WIN, MB_RULES_VERSION} from '../../src/shared/miraBarMath.ts';

const arg = (name, d) => { const i = process.argv.indexOf(name); return i > 0 ? Number(process.argv[i + 1]) : d; };
const N = arg('--rounds', 1000000), seed0 = arg('--seed', 70707), rules = arg('--rules', MB_RULES_VERSION);
let a = seed0 >>> 0;
const u = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const random = max => Math.floor(u() * max);

let sum = 0, sum2 = 0, hits = 0, bonuses = 0, max = 0, over10 = 0, over100 = 0, baseOnly = 0;
const stage = [0, 0, 0, 0];
for (let i = 0; i < N; i++) {
  const r = mbPlayRound(random, rules);
  const x = r.totalHundredths / 100;
  sum += x; sum2 += x * x; baseOnly += r.baseHundredths / 100;
  if (x > 0) hits++;
  if (x >= 10) over10++;
  if (x >= 100) over100++;
  if (x > max) max = x;
  if (r.bonus) { bonuses++; stage[r.bonus.stage]++; }
}
const mean = sum / N, sd = Math.sqrt(sum2 / N - mean * mean), half = 1.96 * sd / Math.sqrt(N);
const pct = v => (v * 100).toFixed(3) + '%';
console.log(JSON.stringify({
  rules, rounds: N, seed: seed0, rtp: mean, half, rtpText: `${pct(mean)} ± ${pct(half)}`, baseWays: baseOnly / N,
  hitFrequency: hits / N, bonusEvery: N / bonuses, sdStakes: sd, maxWinStakes: max, cap: MB_MAX_WIN,
  winsAtLeast10x: over10 / N, winsAtLeast100x: over100 / N,
  bonusStageShare: stage.map(s => s / Math.max(1, bonuses)),
}, null, 2));
