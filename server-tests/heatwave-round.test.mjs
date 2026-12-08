import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HW_MAX_REVISION, HW_MOVE_CONTINUE, HW_MOVE_CREW, HW_MOVE_LEAVE, HeatwaveMoveError,
  heatwaveAwardParts, heatwavePrice, moveHeatwave, readHeatwave, startHeatwave, validHeatwaveRound,
} from '../src/shared/heatwaveRound.ts';
import { HW_CREWS, HW_MAX_WIN, HW_MODES, hwLootUnits } from '../src/shared/heatwaveMath.ts';
import { HW_UNIT_NANO, HW_UNIT_SCALE } from '../src/shared/heatwaveCalibration.ts';
import { cascadeRandom } from '../scripts/game-math/rtp-temple-cascade-model.mjs';

const settings = mode => ({ heatwave: { mode } });

// Plays one full round with a fixed crew and decision policy.
function play(mode, stake, random, crew = 0, decide = () => 'leave') {
  let r = startHeatwave(settings(mode), stake, random);
  if (r.phase === 'crew') r = moveHeatwave(r.round, r.revision, HW_MOVE_CREW, [crew], random);
  while (r.phase === 'decision') r = moveHeatwave(r.round, r.revision, decide(r) === 'leave' ? HW_MOVE_LEAVE : HW_MOVE_CONTINUE, undefined, random);
  return r;
}

test('prices: the complete round price in whole cents, hot spins round up', () => {
  assert.equal(heatwavePrice('normal', '10'), '10');
  assert.equal(heatwavePrice('hot', '10'), '15');
  assert.equal(heatwavePrice('hot', '11'), '17');
  assert.equal(heatwavePrice('heist', '10'), '700');
  assert.equal(heatwavePrice('bank', '10000'), '400000');
  assert.throws(() => heatwavePrice('normal', '9'), HeatwaveMoveError);
  assert.throws(() => heatwavePrice('normal', '10001'), HeatwaveMoveError);
  assert.throws(() => heatwavePrice('turbo', '10'), HeatwaveMoveError);
});

test('a bought heist waits for the crew, then for the decision, then settles once', () => {
  const random = cascadeRandom(11);
  const start = startHeatwave(settings('heist'), '10', random);
  assert.equal(start.phase, 'crew'); assert.equal(start.revision, 1); assert.equal(start.round.draws.length, 0);
  assert.deepEqual(start.actions.map(a => a.move), [HW_MOVE_CREW]);
  assert.equal(start.baseCreditUnits, '0');
  assert.throws(() => moveHeatwave(start.round, 2, HW_MOVE_CREW, [0], random), /изменился/);
  assert.throws(() => moveHeatwave(start.round, 1, HW_MOVE_CREW, [HW_CREWS.length], random), HeatwaveMoveError);
  assert.throws(() => moveHeatwave(start.round, 1, HW_MOVE_LEAVE, undefined, random), HeatwaveMoveError);
  let r = moveHeatwave(start.round, 1, HW_MOVE_CREW, [3], random);
  assert.equal(r.revision, 2); assert.ok(r.respins.length > 0);
  assert.ok(r.phase === 'decision' || r.heist.outcome === 'raid');
  while (r.phase === 'decision') r = moveHeatwave(r.round, r.revision, HW_MOVE_CONTINUE, undefined, random);
  assert.equal(r.phase, 'complete'); assert.ok(r.revision <= HW_MAX_REVISION);
  assert.throws(() => moveHeatwave(r.round, r.revision, HW_MOVE_LEAVE, undefined, random), HeatwaveMoveError);
  assert.deepEqual(readHeatwave(r.round).baseCreditUnits, r.baseCreditUnits);
});

test('the saved record is the whole truth: tampering, extra or missing draws are rejected', () => {
  const random = cascadeRandom(5);
  let r; do r = play('heist', '10', random, 1); while (r.round.draws.length < 20);
  assert.ok(validHeatwaveRound(r.round));
  const bad = [
    { ...r.round, draws: [...r.round.draws, 0] },
    { ...r.round, draws: r.round.draws.slice(0, -1) },
    { ...r.round, draws: r.round.draws.map((d, i) => (i === 3 ? 1000 : d)) },
    { ...r.round, priceUnits: '699' },
    { ...r.round, stakeUnits: '20' },
    { ...r.round, crew: 6 },
    { ...r.round, decisions: [...r.round.decisions, 'leave'] },
    { ...r.round, version: 2 },
    { ...r.round, extra: true },
  ];
  for (const round of bad) assert.equal(validHeatwaveRound(round), false);
  const unstarted = startHeatwave(settings('bank'), '10', random).round;
  assert.equal(validHeatwaveRound({ ...unstarted, decisions: ['leave'] }), false);
});

test('a base spin without three phones settles at once with line wins only', () => {
  const random = cascadeRandom(3);
  let r; do r = startHeatwave(settings('normal'), '37', random); while (r.phase !== 'complete' || !r.base.lineHundredths);
  const { numerator, denominator } = heatwaveAwardParts(r);
  assert.equal(numerator * 100n, 37n * BigInt(r.base.lineHundredths) * denominator);
  assert.equal(r.baseCreditUnits, String(numerator / denominator));
});

test('award: price × value / cost with the crew calibration, hot priced on the rounded price', () => {
  const random = cascadeRandom(17);
  for (const mode of ['hot', 'heist', 'bank']) {
    let r; do r = play(mode, '11', random, 4); while (!r.heist);
    const { numerator, denominator } = heatwaveAwardParts(r);
    const unit = HW_UNIT_NANO[HW_MODES[mode].group][r.entry][4] / HW_UNIT_SCALE;
    const value = (r.base?.lineHundredths ?? 0) / 100 + hwLootUnits(r.heist) * unit * r.heist.factorNumerator / r.heist.factorDenominator;
    const expected = Number(r.round.priceUnits) * 100 / HW_MODES[mode].costHundredths * value;
    assert.ok(Math.abs(Number(numerator) / Number(denominator) - expected) < 1e-6 * Math.max(1, expected), mode);
    assert.ok(numerator <= 11n * BigInt(HW_MAX_WIN) * denominator);
  }
});

test('mean bought-heist return stays at 96% through the server transitions (statistical)', () => {
  // 20 000 rounds per mode across all crews; a coarse guard, the exact proof is the model.
  for (const mode of ['heist', 'bank']) {
    const random = cascadeRandom(mode === 'heist' ? 101 : 202);
    let sum = 0, sq = 0; const n = 20000;
    for (let i = 0; i < n; i++) {
      const r = play(mode, '10', random, i % HW_CREWS.length, () => (random(2) ? 'leave' : 'continue'));
      const { numerator, denominator } = heatwaveAwardParts(r);
      const x = Number(numerator) / Number(denominator) / Number(r.round.priceUnits);
      sum += x; sq += x * x;
    }
    const mean = sum / n, half = 1.96 * Math.sqrt((sq / n - mean * mean) / n);
    assert.ok(Math.abs(mean - 0.96) < 2 * half, `${mode} ${mean} ± ${half}`);
  }
});
