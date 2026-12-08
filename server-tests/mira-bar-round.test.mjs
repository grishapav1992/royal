import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MB_MAX_DRAWS, MiraBarMoveError, miraBarAwardParts, readMiraBar, startMiraBar, validMiraBarRound,
} from '../src/shared/miraBarRound.ts';
import { MB_MAX_WIN, mbPlayRound } from '../src/shared/miraBarMath.ts';
import { cascadeRandom } from '../scripts/game-math/rtp-temple-cascade-model.mjs';

// Records the draws a random source produced, to replay the same round with the pure rules.
const taped = random => { const tape = []; const f = max => { const v = random(max); tape.push(v); return v; }; f.tape = tape; return f; };

test('start: one paid start plays the whole round and settles at once', () => {
  const random = cascadeRandom(11);
  const r = startMiraBar({}, '10', random);
  assert.equal(r.ended, true); assert.deepEqual(r.actions, []);
  assert.equal(r.round.version, 1); assert.equal(r.round.stakeUnits, '10');
  assert.ok(r.round.draws.length >= 5 && r.round.draws.length <= MB_MAX_DRAWS);
  assert.deepEqual(readMiraBar(r.round).baseCreditUnits, r.baseCreditUnits);
  for (const [settings, stake] of [[{ mode: 'buy' }, '10'], [[], '10'], [{}, '9'], [{}, '10001'], [{}, 10], [{}, '0.5']])
    assert.throws(() => startMiraBar(settings, stake, random), MiraBarMoveError);
});

test('replay: the server record is exactly the sequence of draws the rules consume', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const live = taped(cascadeRandom(seed));
    const expected = mbPlayRound(live);
    const r = startMiraBar({}, '100', cascadeRandom(seed));
    assert.deepEqual(r.round.draws, live.tape);
    assert.equal(r.play.totalHundredths, expected.totalHundredths);
  }
});

test('the saved record is the whole truth: tampering, extra or missing draws are rejected', () => {
  const random = cascadeRandom(5);
  let r; do r = startMiraBar({}, '10', random); while (!r.play.bonus);
  assert.ok(validMiraBarRound(r.round));
  const bad = [
    { ...r.round, draws: [...r.round.draws, 0] },
    { ...r.round, draws: r.round.draws.slice(0, -1) },
    { ...r.round, draws: r.round.draws.map((d, i) => (i === 0 ? 70 : d)) },
    { ...r.round, draws: r.round.draws.map((d, i) => (i === 2 ? -1 : d)) },
    { ...r.round, draws: r.round.draws.map((d, i) => (i === 1 ? 1.5 : d)) },
    { ...r.round, stakeUnits: '9' },
    { ...r.round, stakeUnits: 10 },
    { ...r.round, version: 2 },
    { ...r.round, extra: true },
    { stakeUnits: '10', draws: r.round.draws },
    null, [], 'round',
  ];
  for (const round of bad) assert.equal(validMiraBarRound(round), false, JSON.stringify(round)?.slice(0, 80));
});

test('award: stake × round hundredths / 100, exact, never capped by a real round', () => {
  const random = cascadeRandom(17);
  let bonuses = 0;
  for (let i = 0; i < 3000; i++) {
    const stake = String(10 + (i * 37) % 9991);
    const r = startMiraBar({}, stake, random);
    const { numerator, denominator } = miraBarAwardParts(r);
    assert.equal(numerator * 100n, BigInt(stake) * BigInt(r.play.totalHundredths) * denominator);
    assert.ok(numerator <= BigInt(stake) * BigInt(MB_MAX_WIN) * denominator);
    assert.equal(r.baseCreditUnits, String(numerator / denominator));
    if (r.play.bonus) bonuses++;
  }
  assert.ok(bonuses > 0, 'the sample must include bonus rounds');
});

test('mean return stays at 96% through the server start (statistical)', () => {
  // 400 000 rounds: a coarse guard, the qualification is the model and the proof.
  const random = cascadeRandom(20261208);
  let sum = 0, sq = 0; const n = 400000;
  for (let i = 0; i < n; i++) {
    const r = startMiraBar({}, '100', random);
    const { numerator, denominator } = miraBarAwardParts(r);
    const x = Number(numerator) / Number(denominator) / 100;
    sum += x; sq += x * x;
  }
  const mean = sum / n, half = 1.96 * Math.sqrt((sq / n - mean * mean) / n);
  assert.ok(Math.abs(mean - 0.9606) < 2 * half, `${mean} ± ${half}`);
});
