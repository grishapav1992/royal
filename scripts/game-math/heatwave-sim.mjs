// HEATWAVE simulation through the real rule transitions, compared with the exact model.
//   node scripts/game-math/heatwave-sim.mjs [--heists 100000] [--spins 2000000] [--rounds 100000] [--seed 20261206]
// Checks: (1) base spin line return, trigger rate and entry mix; (2) E[bags × factor]
// per crew and entry; (3) full bought rounds at real money values for every crew
// and three continuation strategies. Statistical estimates, reported with 95% intervals.
import {cascadeRandom} from './rtp-temple-cascade-model.mjs';
import {
  HW_CREWS, HW_MODES, hwBaseSpin, hwStartHeist, hwRespin, hwDecide, hwEntryStart, hwTriggerEntry, hwLootUnits,
} from '../../src/shared/heatwaveMath.ts';
import {HW_UNIT_NANO, HW_UNIT_SCALE} from '../../src/shared/heatwaveCalibration.ts';
import {model} from './heatwave-model.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i < 0 ? fallback : Number(process.argv[i + 1]); };
const HEISTS = arg('--heists', 100000), SPINS = arg('--spins', 2000000), ROUNDS = arg('--rounds', 100000), SEED = arg('--seed', 20261206);
const exact = model();
const ci = (sum, sq, n) => { const m = sum / n, v = Math.max(0, sq / n - m * m); return [m, 1.96 * Math.sqrt(v / n)]; };
const fmt = ([m, h], k = 1) => `${(m * k).toFixed(4)} ± ${(h * k).toFixed(4)}`;
let failures = 0;
const check = (label, est, half, expected) => {
  const ok = Math.abs(est - expected) <= Math.max(half * 1.5, 1e-12);
  if (!ok) failures++;
  console.log(`${ok ? 'ok ' : 'BAD'} ${label}: estimate ${est.toFixed(5)} ± ${half.toFixed(5)}, exact ${expected.toFixed(5)}`);
};

// Plays the heist to the end. strategy: 'leave' | 'continue' | 'random'.
function playHeist(group, entry, crew, random, strategy = 'leave') {
  const start = hwEntryStart(entry);
  let h = hwStartHeist(group, entry, crew, start.object, start.bags, start.stars, random);
  let respins = 0;
  while (h.phase === 'running') { h = hwRespin(h, random); respins++; }
  while (h.phase === 'decision') {
    const choice = strategy === 'leave' ? 'leave' : strategy === 'continue' ? 'continue' : (random(2) ? 'continue' : 'leave');
    h = hwDecide(h, choice, random);
  }
  return {h, respins};
}

// (1) base spins
for (const mode of ['normal', 'hot']) {
  const random = cascadeRandom(SEED + (mode === 'hot' ? 1 : 0));
  let line = 0, lineSq = 0, triggers = 0;
  for (let i = 0; i < SPINS; i++) {
    const s = hwBaseSpin(mode, random);
    const pay = s.lineHundredths / 100;
    line += pay; lineSq += pay * pay;
    if (s.phones >= 3) triggers++;
  }
  const [m, h] = ci(line, lineSq, SPINS);
  check(`${mode} line return per spin`, m, h, exact.lines[mode].rtp);
  const p = triggers / SPINS;
  check(`${mode} trigger probability`, p, 1.96 * Math.sqrt(p * (1 - p) / SPINS), exact.scat[mode].trigger);
}

// (2) heist expectation per crew for a few entries
for (const entry of ['b3s0', 'b4s2', 'bank']) {
  HW_CREWS.forEach((crewPair, crew) => {
    const random = cascadeRandom(SEED * 31 + crew * 1009 + entry.length * 7 + entry.charCodeAt(1));
    let sum = 0, sq = 0;
    // Bag values are iid with mean mu, so E[loot units × factor] = mu × G.
    for (let i = 0; i < HEISTS; i++) {
      const {h} = playHeist('normal', entry, crew, random);
      const x = hwLootUnits(h) * h.factorNumerator / h.factorDenominator / exact.mu;
      sum += x; sq += x * x;
    }
    const [m, half] = ci(sum, sq, HEISTS);
    check(`G ${entry} ${crewPair.join('+')}`, m, half, exact.g[entry][crew]);
  });
}

// (3) full bought rounds at real money value, every crew and strategy
for (const mode of ['heist', 'bank']) {
  const cost = HW_MODES[mode].costHundredths / 100;
  for (const strategy of ['leave', 'continue', 'random']) {
    HW_CREWS.forEach((crewPair, crew) => {
      const random = cascadeRandom(SEED * 7 + crew * 97 + strategy.length * 13 + cost);
      const unit = HW_UNIT_NANO[mode][mode][crew] / HW_UNIT_SCALE;
      let sum = 0, sq = 0, raids = 0, max = 0;
      for (let i = 0; i < ROUNDS; i++) {
        const {h} = playHeist(mode, mode, crew, random, strategy);
        const r = hwLootUnits(h) * unit * h.factorNumerator / h.factorDenominator / cost;
        sum += r; sq += r * r; if (h.outcome === 'raid') raids++; if (r * cost > max) max = r * cost;
      }
      const [m, half] = ci(sum, sq, ROUNDS);
      check(`RTP ${mode} ${crewPair.join('+')} ${strategy} (raids ${(100 * raids / ROUNDS).toFixed(1)}%, max ${max.toFixed(0)}×)`, m, half, exact.rtp[mode][crew]);
    });
  }
}

// (4) triggered entries keep the right crew-independent value: entry mix from real spins
{
  const random = cascadeRandom(SEED + 99);
  const counts = {};
  let n = 0;
  for (let i = 0; i < SPINS; i++) { const s = hwBaseSpin('normal', random); if (s.phones >= 3) { const e = hwTriggerEntry(s.phones, s.sirens); counts[e] = (counts[e] ?? 0) + 1; n++; } }
  for (const [e, c] of Object.entries(counts).sort()) {
    const p = c / SPINS, exp = exact.scat.normal.entries[e];
    check(`entry ${e} probability`, p, 1.96 * Math.sqrt(p * (1 - p) / SPINS), exp);
  }
}

console.log(failures ? `\n${failures} checks outside 1.5 × the 95% half-width` : '\nall checks agree with the exact model');
process.exitCode = failures ? 1 : 0;
