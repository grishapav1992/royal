// «Чертог грома» model (rules version 1): exact pieces and the calibration estimate.
//   node scripts/game-math/thunder-hall-model.mjs [--spins 20000000] [--bonuses 2000000] [--workers 8] [--seed 20261208]
//   add --json for machine-readable output.
//
// Exact (rational, no sampling): the first field of a spin is 30 independent cells,
// so the chance that it already wins and the distribution of its scatters follow
// from the weight tables alone. These anchor the sampler in the tests.
//
// Estimated (Monte Carlo through the real rules): a tumble chain refills the field
// with new draws and orbs/scatters stay, so the full chain has no closed form. The
// estimate splits every mode into two independent parts:
//   RTP = (E[base spin] + P(trigger) × E[free spins bonus]) / price
// The base part is low-variance; the bonus is sampled on its own. This uses far
// fewer draws than playing whole rounds. The split ignores that a base win already
// uses part of the 5000× cap before the bonus; the full-round check in
// thunder-hall-sim.mjs measures that directly. Seeds here are calibration seeds,
// never the qualification seeds.
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {availableParallelism} from 'node:os';
import {fileURLToPath} from 'node:url';
import {cascadeRandom} from './rtp-temple-cascade-model.mjs';
import {
  TH_WEIGHTS, TH_PAYING, TH_SCATTER, TH_CELLS, TH_MIN_CLUSTER, TH_MODES, TH_MILLI, TH_CAP_MILLI, TH_TRIGGER_SCATTERS,
  thSpin, thBaseSpinMilli, thPlayRound,
} from '../../src/shared/thunderHallMath.ts';

export const TARGET = 0.96;

// ---- exact first field ----
const binom = (n, k) => { let r = 1n; for (let i = 0; i < k; i++) r = r * BigInt(n - i) / BigInt(i + 1); return r; };
// Number of weighted sequences of 30 cells in which every paying symbol appears at most 7 times.
export function exactFirstFieldNoWin(set) {
  const w = TH_WEIGHTS[set].map(BigInt), all = w.reduce((a, b) => a + b, 0n);
  let f = [1n, ...Array(TH_CELLS).fill(0n)];
  const rest = w.slice(TH_PAYING).reduce((a, b) => a + b, 0n); // scatter + orb, unrestricted
  const groups = [...w.slice(0, TH_PAYING).map(x => [x, TH_MIN_CLUSTER - 1]), [rest, TH_CELLS]];
  for (const [weight, limit] of groups) {
    const g = Array(TH_CELLS + 1).fill(0n);
    for (let n = 0; n <= TH_CELLS; n++) {
      if (!f[n]) continue;
      let pw = 1n;
      for (let j = 0; j <= limit && n + j <= TH_CELLS; j++) { g[n + j] += f[n] * binom(n + j, j) * pw; pw *= weight; }
    }
    f = g;
  }
  return {numerator: f[TH_CELLS], denominator: all ** BigInt(TH_CELLS)};
}
// Probability that the first field shows exactly k scatters (binomial).
export function exactFirstFieldScatters(set, k) {
  const w = TH_WEIGHTS[set].map(BigInt), all = w.reduce((a, b) => a + b, 0n), s = w[TH_SCATTER];
  return {numerator: binom(TH_CELLS, k) * s ** BigInt(k) * (all - s) ** BigInt(TH_CELLS - k), denominator: all ** BigInt(TH_CELLS)};
}
export const ratio = ({numerator, denominator}) => {
  const scale = 10n ** 18n;
  return Number(numerator * scale / denominator) / 1e18;
};

// ---- sampling (worker body) ----
function sampleBase(set, n, seed) {
  const random = cascadeRandom(seed);
  let sum = 0, sq = 0, triggers = 0, trigBase = 0, firstWins = 0, limited = 0;
  for (let i = 0; i < n; i++) {
    const spin = thSpin(set, random);
    const b = thBaseSpinMilli(spin) / TH_MILLI;
    sum += b; sq += b * b;
    if (spin.frames.length) firstWins++;
    if (spin.limited) limited++;
    if (spin.scatters >= TH_TRIGGER_SCATTERS) { triggers++; trigBase += b; }
  }
  return {n, sum, sq, triggers, trigBase, firstWins, limited};
}
function sampleBonus(n, seed) {
  const random = cascadeRandom(seed);
  let sum = 0, sq = 0, capped = 0, spins = 0, max = 0;
  for (let i = 0; i < n; i++) {
    const round = thPlayRound('buy', random);
    const x = round.totalMilli / TH_MILLI;
    sum += x; sq += x * x; spins += round.bonus.played;
    if (round.capped) capped++;
    if (x > max) max = x;
  }
  return {n, sum, sq, capped, spins, max};
}
// Workers carry the script name: the simulation imports the model, and only the
// script that started a worker may answer it.
if (!isMainThread && workerData?.script === 'thunder-hall-model') {
  const {kind, set, n, seed} = workerData;
  parentPort.postMessage(kind === 'base' ? sampleBase(set, n, seed) : sampleBonus(n, seed));
}

const merge = parts => parts.reduce((a, b) => Object.fromEntries(Object.keys(b).map(k => [k, k === 'max' ? Math.max(a[k] ?? 0, b[k]) : (a[k] ?? 0) + b[k]])), {});
function run(jobs, workers) {
  const file = fileURLToPath(import.meta.url), results = [], queue = jobs.map((job, i) => ({job, i}));
  return new Promise((resolve, reject) => {
    let active = 0;
    const next = () => {
      if (!queue.length) { if (!active) resolve(results); return; }
      const {job, i} = queue.shift(); active++;
      const w = new Worker(file, {workerData: {...job, script: 'thunder-hall-model'}});
      w.once('message', r => { results[i] = r; active--; next(); });
      w.once('error', reject);
    };
    for (let k = 0; k < workers; k++) next();
  });
}

export async function estimate({spins = 20_000_000, bonuses = 2_000_000, workers = Math.min(8, availableParallelism()), seed = 20261208} = {}) {
  const chunks = workers * 4, jobs = [];
  for (const set of ['base', 'double']) for (let c = 0; c < chunks; c++) jobs.push({kind: 'base', set, n: Math.ceil(spins / chunks), seed: seed * 101 + (set === 'base' ? 0 : 50_000) + c});
  for (let c = 0; c < chunks; c++) jobs.push({kind: 'bonus', n: Math.ceil(bonuses / chunks), seed: seed * 103 + 90_000 + c});
  const res = await run(jobs, workers);
  const base = {base: merge(res.slice(0, chunks)), double: merge(res.slice(chunks, 2 * chunks))}, bonus = merge(res.slice(2 * chunks));
  const F = bonus.sum / bonus.n, F2 = bonus.sq / bonus.n, varF = F2 - F * F;
  const out = {bonus: {n: bonus.n, mean: F, sd: Math.sqrt(varF), half: 1.96 * Math.sqrt(varF / bonus.n), capped: bonus.capped / bonus.n, avgSpins: bonus.spins / bonus.n, max: bonus.max}, modes: {}};
  for (const mode of ['normal', 'double']) {
    const b = base[TH_MODES[mode].set], cost = TH_MODES[mode].costMilli / TH_MILLI;
    const B = b.sum / b.n, varB = b.sq / b.n - B * B, q = b.triggers / b.n;
    const rtp = (B + q * F) / cost;
    // delta method: Var(B̂ + q̂F̂) ≈ Var(B+q·F part of base sampler)/n_base + q²·Var(F)/n_bonus
    const varBaseTerm = (b.sq / b.n + 2 * F * b.trigBase / b.n + F * F * q) - (B + q * F) ** 2;
    const half = 1.96 * Math.sqrt(varBaseTerm / b.n + q * q * varF / bonus.n) / cost;
    // full-round standard deviation per paid round (independent bonus): Var(B) + q·E[F²] + 2E[B·T]F − q²F²
    const sdRound = Math.sqrt(varB + q * F2 + 2 * F * b.trigBase / b.n - 2 * B * q * F - q * q * F * F) / cost;
    out.modes[mode] = {price: cost, baseSpin: B, trigger: q, triggerOneIn: 1 / q, firstFieldWin: b.firstWins / b.n, limited: b.limited, rtp, half, sdRound};
  }
  out.modes.buy = {price: TH_MODES.buy.costMilli / TH_MILLI, rtp: F / (TH_MODES.buy.costMilli / TH_MILLI), half: out.bonus.half / (TH_MODES.buy.costMilli / TH_MILLI), sdRound: out.bonus.sd / (TH_MODES.buy.costMilli / TH_MILLI)};
  out.exact = Object.fromEntries(['base', 'double', 'free'].map(set => [set, {
    firstFieldWin: 1 - ratio(exactFirstFieldNoWin(set)),
    firstFieldScatters: [0, 1, 2, 3, 4, 5, 6].map(k => ratio(exactFirstFieldScatters(set, k))),
  }]));
  return out;
}

if (isMainThread && process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : Number(process.argv[i + 1]); };
  const t = Date.now();
  const r = await estimate({spins: arg('--spins', 20_000_000), bonuses: arg('--bonuses', 2_000_000), workers: arg('--workers', Math.min(8, availableParallelism())), seed: arg('--seed', 20261208)});
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 1));
  else {
    const pct = x => (100 * x).toFixed(3) + '%';
    console.log(`bonus (15 free spins): mean ${r.bonus.mean.toFixed(3)} ± ${r.bonus.half.toFixed(3)} stakes, sd ${r.bonus.sd.toFixed(1)}, average ${r.bonus.avgSpins.toFixed(2)} spins, capped ${pct(r.bonus.capped)}, max ${r.bonus.max.toFixed(1)}`);
    for (const [mode, m] of Object.entries(r.modes)) console.log(`${mode}: price ${m.price}, RTP ${pct(m.rtp)} ± ${pct(m.half)}, sd per round ${m.sdRound.toFixed(2)}` + (m.trigger ? `, base spin ${m.baseSpin.toFixed(4)}, trigger 1 in ${m.triggerOneIn.toFixed(1)}, first field wins ${pct(m.firstFieldWin)} (exact ${pct(r.exact[TH_MODES[mode].set].firstFieldWin)})` : ''));
    console.log(`${((Date.now() - t) / 1000).toFixed(0)} s`);
  }
}
