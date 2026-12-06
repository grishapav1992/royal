// HEATWAVE exact model and calibration (rules version 1).
//   node scripts/game-math/heatwave-model.mjs            report only
//   node scripts/game-math/heatwave-model.mjs --write    also regenerate src/shared/heatwaveCalibration.ts
// Every quantity here is an exact expectation computed in double precision from
// the rule constants (no sampling). Simulation lives in heatwave-sim.mjs.
import {writeFileSync} from 'node:fs';
import {
  HW_STRIPS, HW_PAYTABLE, HW_LINES, HW_WILD, HW_PHONE, HW_SIREN, HW_MODES, HW_CREWS, HW_OBJECTS,
  HW_RESPINS, HW_STAR_MULT, HW_CLEAN_MULT, HW_RAID_SHARE, HW_BAG_UNITS, HW_BAG_WEIGHTS, HW_CELLS, HW_MAX_WIN, hwLinePay,
  hwGambleOdds, hwRaidShare,
} from '../../src/shared/heatwaveMath.ts';
import {HW_UNIT_NANO} from '../../src/shared/heatwaveCalibration.ts';

const TARGET = 0.96, NANO = 1_000_000_000;
const ENTRIES = ['b3s0', 'b3s1', 'b3s2', 'b4s0', 'b4s1', 'b4s2', 'b5s0', 'b5s1', 'b5s2'];

// ---- strips ----
function checkStrips(mode) {
  for (const strip of HW_STRIPS[mode]) {
    for (const symbol of [HW_PHONE, HW_SIREN]) {
      for (let stop = 0; stop < strip.length; stop++) {
        const window = [0, 1, 2].map(r => strip[(stop + r) % strip.length]);
        if (window.filter(s => s === symbol).length > 1) throw Error(`${mode}: two ${symbol} in one window`);
      }
    }
  }
}

// ---- lines: all lines share the same per-reel marginal, so L = 20 * E[one line] ----
function lineReturn(mode) {
  const marg = HW_STRIPS[mode].map(strip => {
    const p = Array(8).fill(0);
    for (const s of strip) p[s] += 1 / strip.length;
    return p;
  });
  let expected = 0, hit = 0;
  const symbols = [0, 0, 0, 0, 0];
  const walk = (col, prob) => {
    if (col === 5) {
      const pay = hwLinePay(symbols);
      if (pay) { expected += prob * pay.payHundredths; hit += prob; }
      return;
    }
    for (let s = 0; s < 8; s++) if (marg[col][s]) { symbols[col] = s; walk(col + 1, prob * marg[col][s]); }
  };
  walk(0, 1);
  return {rtp: HW_LINES.length * expected / 100, lineHit: hit};
}

// ---- scatter: joint distribution of phones and sirens on the 15 cells ----
function scatter(mode) {
  let dist = new Map([['0,0', 1]]);
  for (const strip of HW_STRIPS[mode]) {
    const reel = new Map();
    for (let stop = 0; stop < strip.length; stop++) {
      const w = [0, 1, 2].map(r => strip[(stop + r) % strip.length]);
      const key = `${w.filter(s => s === HW_PHONE).length},${w.filter(s => s === HW_SIREN).length}`;
      reel.set(key, (reel.get(key) ?? 0) + 1 / strip.length);
    }
    const next = new Map();
    for (const [a, pa] of dist) for (const [b, pb] of reel) {
      const [p1, s1] = a.split(',').map(Number), [p2, s2] = b.split(',').map(Number);
      const key = `${p1 + p2},${s1 + s2}`;
      next.set(key, (next.get(key) ?? 0) + pa * pb);
    }
    dist = next;
  }
  const entries = Object.fromEntries(ENTRIES.map(e => [e, 0]));
  let trigger = 0;
  for (const [key, p] of dist) {
    const [phones, sirens] = key.split(',').map(Number);
    if (phones >= 3) { entries[`b${Math.min(phones, 5)}s${Math.min(sirens, 2)}`] += p; trigger += p; }
  }
  return {entries, trigger};
}

// ---- heist: G = E[bags collected × final factor] for one crew and start ----
const binom = (() => {
  const cache = new Map();
  return (n, q) => {
    const key = `${n},${q}`;
    if (cache.has(key)) return cache.get(key);
    const out = [];
    let c = 1;
    for (let k = 0; k <= n; k++) { out.push(c * q ** k * (1 - q) ** (n - k)); c = c * (n - k) / (k + 1); }
    cache.set(key, out);
    return out;
  };
})();

function heistSolver(crewIndex) {
  const crew = HW_CREWS[crewIndex], has = m => crew.includes(m);
  const [fa, fb] = has('driver') ? HW_RAID_SHARE.driver : HW_RAID_SHARE.normal;
  const raidFactor = HW_STAR_MULT[4] * fa / fb;
  const target = o => HW_OBJECTS[o].target - (has('safecracker') ? 1 : 0);
  const memo = new Map();
  // Returns [X, Y]: X = E[final factor], Y = E[(bags now on grid + bags still to come) × factor].
  const f = (o, b, r, s, t, h) => {
    const key = `${o},${b},${r},${s},${t},${h}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const obj = HW_OBJECTS[o], pS = obj.sirenPerMille / 1000;
    const bins = binom(HW_CELLS - b, obj.bagPerMille / 1000);
    let X = 0, Y = 0;
    for (let k = 0; k < bins.length; k++) for (const siren of [0, 1]) {
      const p = bins[k] * (siren ? pS : 1 - pS);
      if (!p) continue;
      const b2 = b + k;
      let s2 = s, t2 = t;
      if (siren) {
        if (s === 4) {
          if (has('muscle') && !t) t2 = 1;
          else { X += p * raidFactor; Y += p * b2 * raidFactor; continue; }
        } else s2 = s + 1;
      }
      let r2 = k ? HW_RESPINS : r - 1, h2 = h;
      if (!r2 && has('hacker') && !h) { r2 = 1; h2 = 1; }
      if (r2 && b2 < HW_CELLS) { const [x, y] = f(o, b2, r2, s2, t2, h2); X += p * x; Y += p * y; continue; }
      if (b2 >= target(o) && o < 2) {
        const [x, y] = f(o + 1, HW_OBJECTS[o + 1].startBags, HW_RESPINS, s2, t2, 0);
        X += p * x; Y += p * (b2 * x + y);
      } else { X += p * HW_STAR_MULT[s2]; Y += p * b2 * HW_STAR_MULT[s2]; }
    }
    const out = [X, Y];
    memo.set(key, out);
    return out;
  };
  return (object, bags, stars) => f(object, bags, HW_RESPINS, stars, 0, 0)[1];
}

const mu = HW_BAG_UNITS.reduce((a, u, i) => a + u * HW_BAG_WEIGHTS[i] / 1000, 0);
const startOf = e => e === 'heist' ? [0, 3, 0] : e === 'bank' ? [2, 6, 3] : [0, Number(e[1]), Number(e[3])];

export function model() {
  const solvers = HW_CREWS.map((_, c) => heistSolver(c));
  const G = e => solvers.map(solve => solve(...startOf(e)));
  const allEntries = [...ENTRIES, 'heist', 'bank'];
  const g = Object.fromEntries(allEntries.map(e => [e, G(e)]));
  const R = Object.fromEntries(allEntries.map(e => [e, g[e].reduce((a, b) => a + b, 0) / g[e].length]));
  const groups = {};
  const lines = {}, scat = {};
  for (const mode of ['normal', 'hot']) {
    checkStrips(mode);
    lines[mode] = lineReturn(mode);
    scat[mode] = scatter(mode);
    const cost = HW_MODES[mode].costHundredths / 100;
    const weight = ENTRIES.reduce((a, e) => a + scat[mode].entries[e] * R[e], 0);
    groups[mode] = {cost, U: (TARGET * cost - lines[mode].rtp) / (mu * weight), entries: ENTRIES};
  }
  for (const mode of ['heist', 'bank']) {
    const cost = HW_MODES[mode].costHundredths / 100;
    groups[mode] = {cost, U: TARGET * cost / (mu * R[mode]), entries: [mode]};
  }
  // Money value of one loot unit, in total-stake units, as an integer over 1e9.
  const units = {};
  for (const [group, info] of Object.entries(groups)) {
    units[group] = {};
    for (const e of info.entries) units[group][e] = g[e].map(x => Math.round(NANO * info.U * R[e] / x));
  }
  // Exact RTP per (mode, crew) with the rounded unit values.
  const rtp = {};
  for (const [group, info] of Object.entries(groups)) {
    rtp[group] = HW_CREWS.map((_, c) => {
      let ev = group === 'normal' || group === 'hot' ? lines[group].rtp : 0;
      for (const e of info.entries) {
        const p = group === 'normal' || group === 'hot' ? scat[group].entries[e] : 1;
        ev += p * mu * (units[group][e][c] / NANO) * g[e][c];
      }
      return ev / info.cost;
    });
  }
  const maxUnit = Math.max(...Object.values(units).flatMap(o => Object.values(o).flat())) / NANO;
  const maxWin = (HW_OBJECTS.length * HW_CELLS) * Math.max(...HW_BAG_UNITS) * HW_CLEAN_MULT * maxUnit + 20 * HW_PAYTABLE[HW_WILD][2] / 100;
  return {mu, lines, scat, g, R, groups, units, rtp, maxWin};
}

// Qualification entry: exact RTP per mode and crew from the rule constants, with the
// generated calibration file and the integer fairness of "Ещё заход" verified.
export function analyzeHeatwave() {
  const m = model();
  if (JSON.stringify(m.units) !== JSON.stringify(HW_UNIT_NANO)) throw Error('heatwaveCalibration.ts differs from the exact model: regenerate with --write');
  HW_CREWS.forEach((_, crew) => { for (let stars = 0; stars <= 4; stars++) {
    const h = {crew, stars}, {numerator: pn, denominator: pd} = hwGambleOdds(h), [fa, fb] = hwRaidShare(h);
    const m0 = HW_STAR_MULT[stars], m1 = stars < 4 ? HW_STAR_MULT[stars + 1] : HW_CLEAN_MULT;
    if (!(pn > 0 && pn < pd) || pn * m1 * fb + (pd - pn) * fa * m0 !== pd * m0 * fb) throw Error('Unfair continuation step');
  } });
  if (!(m.maxWin < HW_MAX_WIN)) throw Error('The largest possible round reaches the win cap');
  return {rtp: m.rtp, maxWin: m.maxWin, trigger: {normal: m.scat.normal.trigger, hot: m.scat.hot.trigger}, lines: {normal: m.lines.normal.rtp, hot: m.lines.hot.rtp}};
}

function emit(m) {
  const body = JSON.stringify(m.units, null, 1).replace(/\n\s*/g, ' ');
  return `// Generated by scripts/game-math/heatwave-model.mjs --write. Do not edit by hand.
// Money value of one loot unit as an integer over 1e9 of the total stake,
// per mode group, heist entry and crew (order of HW_CREWS). Each crew gets its own
// value so that every crew has the same expected return for the same entry.
export const HW_UNIT_SCALE = 1_000_000_000;
export const HW_UNIT_NANO: Record<string, Record<string, number[]>> = ${body};
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const m = model();
  const pct = x => (100 * x).toFixed(4) + '%';
  console.log('mean bag units', m.mu);
  for (const mode of ['normal', 'hot']) {
    console.log(`\n[${mode}] lines ${pct(m.lines[mode].rtp / (HW_MODES[mode].costHundredths / 100))} of cost, line hit ${pct(m.lines[mode].lineHit)}, trigger 1 in ${(1 / m.scat[mode].trigger).toFixed(1)}`);
    console.log('  entries', Object.fromEntries(Object.entries(m.scat[mode].entries).map(([k, v]) => [k, v.toExponential(3)])));
  }
  console.log('\nG = E[bags × factor] per crew', Object.fromEntries(Object.entries(m.g).map(([k, v]) => [k, v.map(x => x.toFixed(3)).join(' ')])));
  for (const [group, info] of Object.entries(m.groups)) {
    const ev = ENTRIES.includes(info.entries[0]) ? null : m.mu * info.U * m.R[info.entries[0]];
    console.log(`\n[${group}] cost ${info.cost}, unit value ${(info.U).toFixed(5)} × R/G` + (ev ? `, heist EV ${ev.toFixed(2)} stakes` : ''));
    console.log('  RTP by crew', m.rtp[group].map(pct).join('  '));
  }
  for (const mode of ['normal', 'hot']) {
    const heistShare = (TARGET * m.groups[mode].cost - m.lines[mode].rtp);
    console.log(`[${mode}] average heist value ${(heistShare / m.scat[mode].trigger).toFixed(2)} stakes, heist share of RTP ${pct(heistShare / m.groups[mode].cost)}`);
  }
  for (const e of ['heist', 'bank']) console.log(`natural price of ${e} at normal bag value: ${(m.mu * m.groups.normal.U * m.R[e] / TARGET).toFixed(1)} stakes`);
  console.log('\ntheoretical maximum win', m.maxWin.toFixed(1), 'stakes');
  if (process.argv.includes('--write')) {
    writeFileSync(new URL('../../src/shared/heatwaveCalibration.ts', import.meta.url), emit(m));
    console.log('written src/shared/heatwaveCalibration.ts');
  }
}
