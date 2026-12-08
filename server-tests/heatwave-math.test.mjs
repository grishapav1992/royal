import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HW_STRIPS, HW_PHONE, HW_SIREN, HW_WILD, HW_CREWS, HW_STAR_MULT, HW_CLEAN_MULT, HW_MAX_WIN, HW_MODES,
  hwLinePay, hwGambleOdds, hwStartHeist, hwRespin, hwDecide, hwLootUnits, hwEntryStart, hwTriggerEntry, hwRaidShare,
} from '../src/shared/heatwaveMath.ts';
import {HW_UNIT_NANO} from '../src/shared/heatwaveCalibration.ts';
import {model} from '../scripts/game-math/heatwave-model.mjs';

const scripted = values => { let i = 0; return max => { const v = values[i++ % values.length]; return v % max; }; };

test('line pays: leftmost run with WILD substitution and the better WILD-only run', () => {
  assert.deepEqual(hwLinePay([4, 4, 4, 0, 1]), {symbol: 4, count: 3, payHundredths: 75});
  assert.deepEqual(hwLinePay([HW_WILD, 3, 3, 3, 3]), {symbol: 3, count: 5, payHundredths: 450});
  assert.deepEqual(hwLinePay([HW_WILD, HW_WILD, HW_WILD, HW_WILD, HW_WILD]), {symbol: HW_WILD, count: 5, payHundredths: 3000});
  assert.equal(hwLinePay([0, 0, HW_PHONE, 0, 0]), null);
  assert.equal(hwLinePay([HW_SIREN, 0, 0, 0, 0]), null);
});

test('strips never show two phones or two sirens in one window', () => {
  for (const strips of Object.values(HW_STRIPS)) for (const strip of strips) for (let stop = 0; stop < strip.length; stop++) {
    const w = [0, 1, 2].map(r => strip[(stop + r) % strip.length]);
    assert.ok(w.filter(s => s === HW_PHONE).length <= 1 && w.filter(s => s === HW_SIREN).length <= 1);
  }
});

test('"Ещё заход" is exactly fair for every crew and star level', () => {
  HW_CREWS.forEach((_, crew) => {
    for (let stars = 0; stars <= 4; stars++) {
      const h = {...hwStartHeist('heist', 'heist', crew, 0, 3, 0, scripted([0])), stars};
      const {numerator: pn, denominator: pd} = hwGambleOdds(h);
      const [fa, fb] = hwRaidShare(h);
      const m0 = HW_STAR_MULT[stars], m1 = stars < 4 ? HW_STAR_MULT[stars + 1] : HW_CLEAN_MULT;
      assert.ok(pn > 0 && pn < pd);
      // p·m1/m0 + (1−p)·fa/fb = 1, compared in integers
      assert.equal(pn * m1 * fb + (pd - pn) * fa * m0, pd * m0 * fb);
    }
  });
});

test('decisions follow the drawn ticket and keep the crew share in a raid', () => {
  const crew = HW_CREWS.findIndex(c => c.includes('driver'));
  const base = {...hwStartHeist('heist', 'heist', crew, 0, 3, 0, scripted([0])), phase: 'decision', stars: 2, factorNumerator: 3, factorDenominator: 1};
  const odds = hwGambleOdds(base);
  const won = hwDecide(base, 'continue', () => odds.numerator - 1);
  assert.equal(won.stars, 3); assert.equal(won.factorNumerator, 5); assert.equal(won.phase, 'decision');
  const lost = hwDecide(base, 'continue', () => odds.numerator);
  assert.equal(lost.outcome, 'raid'); assert.equal(lost.factorNumerator / lost.factorDenominator, 3 * 3 / 4);
  assert.equal(hwDecide(base, 'leave', scripted([0])).phase, 'complete');
});

test('muscle blocks the first raid, hacker gets one spare respin per object', () => {
  const muscle = HW_CREWS.findIndex(c => c.includes('muscle') && !c.includes('hacker'));
  let h = {...hwStartHeist('heist', 'heist', muscle, 0, 3, 0, scripted([0])), stars: 4};
  // no bags (999 ≥ per-mille), siren (0 < per-mille)
  const noBagsSiren = state => { let i = 0; const empty = state.grid.filter(v => !v).length; return () => (i++ < empty ? 999 : 0); };
  h = hwRespin(h, noBagsSiren(h));
  assert.equal(h.phase, 'running'); assert.equal(h.tankUsed, true); assert.equal(h.stars, 4);
  h = hwRespin(h, noBagsSiren(h));
  assert.equal(h.outcome, 'raid');
  const hacker = HW_CREWS.findIndex(c => c.includes('hacker') && c.includes('driver'));
  let g = hwStartHeist('heist', 'heist', hacker, 0, 3, 0, scripted([0]));
  const quiet = () => 999;
  for (let i = 0; i < 3; i++) g = hwRespin(g, quiet);
  assert.equal(g.phase, 'running'); assert.equal(g.spareUsed, true); assert.equal(g.respins, 1);
  g = hwRespin(g, quiet);
  assert.equal(g.phase, 'decision'); assert.equal(hwLootUnits(g), g.grid.reduce((a, b) => a + b, 0));
});

test('entries map phones and sirens to the starting state', () => {
  assert.equal(hwTriggerEntry(3, 0), 'b3s0');
  assert.equal(hwTriggerEntry(5, 4), 'b5s2');
  assert.deepEqual(hwEntryStart('bank'), {object: 2, bags: 6, stars: 3});
  assert.throws(() => hwEntryStart('b6s0'));
});

test('calibration file matches the exact model and every crew returns 96% in every mode', () => {
  const m = model();
  assert.deepEqual(m.units, HW_UNIT_NANO);
  for (const mode of Object.keys(HW_MODES)) for (const rtp of m.rtp[mode]) assert.ok(Math.abs(rtp - 0.96) < 1e-7, `${mode} ${rtp}`);
  assert.ok(m.maxWin < HW_MAX_WIN, `largest possible round ${m.maxWin}`);
});
