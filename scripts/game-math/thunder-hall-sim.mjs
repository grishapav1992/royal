// «Чертог грома» full-round simulation through the real rules (thPlayRound).
//   node scripts/game-math/thunder-hall-sim.mjs [--rounds 20000000] [--buys 1000000] [--fields 2000000] [--workers 8] [--seed 61208]
// Unlike the calibration in thunder-hall-model.mjs, every sample here is one whole
// paid round with its tumble chains, free spins, retriggers and the 5000× cap, so
// the interplay of a base win with the bonus under the cap is measured directly.
// Reports the RTP of every mode with a normal 95% interval and checks it against
// the qualification limits (96% ± 1 point, half-width ≤ 1 point, upper ≤ 98%).
// Also samples first fields and compares them with the exact rational values.
// Statistical estimates, not exact values.
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {availableParallelism} from 'node:os';
import {fileURLToPath} from 'node:url';
import {cascadeRandom} from './rtp-temple-cascade-model.mjs';
import {TH_MODES, TH_MILLI, TH_MAX_WIN, TH_SCATTER, thPlayRound, thFill, thWins} from '../../src/shared/thunderHallMath.ts';
import {exactFirstFieldNoWin, exactFirstFieldScatters, ratio} from './thunder-hall-model.mjs';

const BANDS = [0, 1, 5, 20, 100, 1000, TH_MAX_WIN];
function sampleRounds(mode, n, seed) {
  const random = cascadeRandom(seed), cost = TH_MODES[mode].costMilli;
  let sum = 0, sq = 0, wins = 0, triggers = 0, capped = 0, max = 0, spins = 0, retriggered = 0;
  const bands = new Array(BANDS.length).fill(0);
  for (let i = 0; i < n; i++) {
    const r = thPlayRound(mode, random);
    const x = r.totalMilli / cost, stakes = r.totalMilli / TH_MILLI;
    sum += x; sq += x * x; spins += r.spins.length;
    if (r.totalMilli) wins++;
    if (r.triggered) triggers++;
    if (r.bonus && r.bonus.awarded > 15) retriggered++;
    if (r.capped) capped++;
    if (stakes > max) max = stakes;
    let k = 0; while (k + 1 < BANDS.length && stakes >= BANDS[k + 1]) k++;
    if (stakes > 0) bands[k]++;
  }
  return {n, sum, sq, wins, triggers, capped, max, spins, retriggered, bands};
}
function sampleFields(set, n, seed) {
  const random = cascadeRandom(seed);
  let wins = 0; const scat = new Array(31).fill(0);
  for (let i = 0; i < n; i++) {
    const g = thFill(set, random);
    if (thWins(g).length) wins++;
    scat[g.filter(c => c === TH_SCATTER).length]++;
  }
  return {n, wins, scat};
}
// Workers carry the script name: the simulation imports the model, and only the
// script that started a worker may answer it.
if (!isMainThread && workerData?.script === 'thunder-hall-sim') {
  const {kind, mode, set, n, seed} = workerData;
  parentPort.postMessage(kind === 'rounds' ? sampleRounds(mode, n, seed) : sampleFields(set, n, seed));
}

const merge = parts => parts.reduce((a, b) => Object.fromEntries(Object.keys(b).map(k => [k,
  Array.isArray(b[k]) ? b[k].map((v, i) => v + (a[k]?.[i] ?? 0)) : k === 'max' ? Math.max(a[k] ?? 0, b[k]) : (a[k] ?? 0) + b[k]])), {});
function run(jobs, workers) {
  const file = fileURLToPath(import.meta.url), results = [], queue = jobs.map((job, i) => ({job, i}));
  return new Promise((resolve, reject) => {
    let active = 0;
    const next = () => {
      if (!queue.length) { if (!active) resolve(results); return; }
      const {job, i} = queue.shift(); active++;
      const w = new Worker(file, {workerData: {...job, script: 'thunder-hall-sim'}});
      w.once('message', r => { results[i] = r; active--; next(); });
      w.once('error', reject);
    };
    for (let k = 0; k < workers; k++) next();
  });
}

export async function simulate({rounds = 20_000_000, buys = 1_000_000, fields = 2_000_000, workers = Math.min(8, availableParallelism()), seed = 61208} = {}) {
  const chunks = workers * 4, jobs = [], plan = [['normal', rounds], ['double', rounds], ['buy', buys]];
  plan.forEach(([mode, n], m) => { for (let c = 0; c < chunks; c++) jobs.push({kind: 'rounds', mode, n: Math.ceil(n / chunks), seed: seed * 7919 + m * 100_003 + c}); });
  const sets = ['base', 'double', 'free'];
  sets.forEach((set, s) => jobs.push({kind: 'fields', set, n: fields, seed: seed * 104_729 + s}));
  const res = await run(jobs, workers);
  const out = {modes: {}, fields: {}, checks: []};
  plan.forEach(([mode], m) => {
    const r = merge(res.slice(m * chunks, (m + 1) * chunks)), mean = r.sum / r.n, sd = Math.sqrt(r.sq / r.n - mean * mean), half = 1.96 * sd / Math.sqrt(r.n);
    out.modes[mode] = {rounds: r.n, rtp: mean, half, sd, hit: r.wins / r.n, triggerOneIn: r.triggers ? r.n / r.triggers : null, capped: r.capped, maxStakes: r.max, spinsPerRound: r.spins / r.n, retriggerShare: r.triggers || mode === 'buy' ? r.retriggered / (mode === 'buy' ? r.n : r.triggers) : 0, bands: Object.fromEntries(BANDS.slice(0, -1).map((b, k) => [`${b}–${BANDS[k + 1]}`, r.bands[k] / r.n]))};
    const ok = Math.abs(mean - 0.96) <= 0.01 && half <= 0.01 && mean + half <= 0.98;
    out.checks.push({label: `${mode} RTP ${(100 * mean).toFixed(3)}% ± ${(100 * half).toFixed(3)}% within 96% ± 1, half-width ≤ 1, upper ≤ 98%`, ok});
  });
  sets.forEach((set, s) => {
    const f = res[plan.length * chunks + s], p = f.wins / f.n, exact = 1 - ratio(exactFirstFieldNoWin(set)), h = 1.96 * Math.sqrt(p * (1 - p) / f.n);
    out.fields[set] = {firstFieldWin: p, exact};
    out.checks.push({label: `${set} first field wins ${(100 * p).toFixed(3)}% ± ${(100 * h).toFixed(3)}%, exact ${(100 * exact).toFixed(3)}%`, ok: Math.abs(p - exact) <= 1.5 * h});
    for (let k = 0; k <= 4; k++) {
      const pk = f.scat[k] / f.n, ek = ratio(exactFirstFieldScatters(set, k)), hk = 1.96 * Math.sqrt(ek * (1 - ek) / f.n);
      out.checks.push({label: `${set} first field with ${k} scatters ${(100 * pk).toFixed(4)}%, exact ${(100 * ek).toFixed(4)}%`, ok: Math.abs(pk - ek) <= Math.max(1.5 * hk, 1e-12)});
    }
  });
  return out;
}

if (isMainThread && process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : Number(process.argv[i + 1]); };
  const t = Date.now();
  const r = await simulate({rounds: arg('--rounds', 20_000_000), buys: arg('--buys', 1_000_000), fields: arg('--fields', 2_000_000), workers: arg('--workers', Math.min(8, availableParallelism())), seed: arg('--seed', 61208)});
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 1));
  else {
    for (const [mode, m] of Object.entries(r.modes)) console.log(`${mode}: ${m.rounds} rounds, RTP ${(100 * m.rtp).toFixed(3)}% ± ${(100 * m.half).toFixed(3)}%, sd ${m.sd.toFixed(2)}, hit ${(100 * m.hit).toFixed(2)}%, bonus 1 in ${m.triggerOneIn?.toFixed(1) ?? '-'}, retrigger ${(100 * m.retriggerShare).toFixed(1)}%, capped ${m.capped}, max ${m.maxStakes.toFixed(1)}×, spins/round ${m.spinsPerRound.toFixed(3)}\n  win bands (stakes): ${Object.entries(m.bands).map(([k, v]) => `${k}: ${(100 * v).toFixed(4)}%`).join(', ')}`);
    for (const c of r.checks) console.log(`${c.ok ? 'ok ' : 'BAD'} ${c.label}`);
    console.log(`${((Date.now() - t) / 1000).toFixed(0)} s`);
  }
  process.exitCode = r.checks.every(c => c.ok) ? 0 : 1;
}
