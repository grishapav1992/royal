import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MB_MAX_DRAWS, MiraBarMoveError, miraBarAwardParts, readMiraBar, startMiraBar, validMiraBarRound,
} from '../src/shared/miraBarRound.ts';
import { MB_MAX_WIN, MB_RULES_VERSION, mbPlayRound } from '../src/shared/miraBarMath.ts';
import { cascadeRandom } from '../scripts/game-math/rtp-temple-cascade-model.mjs';

// Records the draws a random source produced, to replay the same round with the pure rules.
const taped = random => { const tape = []; const f = max => { const v = random(max); tape.push(v); return v; }; f.tape = tape; return f; };

test('start: one paid start plays the whole round and settles at once', () => {
  const random = cascadeRandom(11);
  const r = startMiraBar({}, '10', random);
  assert.equal(r.ended, true); assert.deepEqual(r.actions, []);
  assert.equal(r.round.version, 2); assert.equal(r.round.version, MB_RULES_VERSION); assert.equal(r.round.stakeUnits, '10');
  assert.ok(r.round.draws.length >= 5 && r.round.draws.length <= MB_MAX_DRAWS);
  assert.deepEqual(readMiraBar(r.round).baseCreditUnits, r.baseCreditUnits);
  for (const [settings, stake] of [[{ mode: 'buy' }, '10'], [[], '10'], [{}, '9'], [{}, '10001'], [{}, 10], [{}, '0.5']])
    assert.throws(() => startMiraBar(settings, stake, random), MiraBarMoveError);
});

test('replay: the server record is exactly the sequence of draws the rules consume', () => {
  for (let seed = 1; seed <= 400; seed++) {
    const live = taped(cascadeRandom(seed));
    const expected = mbPlayRound(live, MB_RULES_VERSION);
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
    { ...r.round, draws: r.round.draws.map((d, i) => (i === 0 ? 71 : d)) }, // reel 1 has 71 positions in version 2
    { ...r.round, draws: r.round.draws.map((d, i) => (i === 2 ? -1 : d)) },
    { ...r.round, draws: r.round.draws.map((d, i) => (i === 1 ? 1.5 : d)) },
    { ...r.round, stakeUnits: '9' },
    { ...r.round, stakeUnits: 10 },
    { ...r.round, version: 3 },
    { ...r.round, version: 0 },
    { ...r.round, version: '2' },
    { ...r.round, extra: true },
    { stakeUnits: '10', draws: r.round.draws },
    null, [], 'round',
  ];
  for (const round of bad) assert.equal(validMiraBarRound(round), false, JSON.stringify(round)?.slice(0, 80));
});

test('version 1: an accepted record replays and settles under version 1 rules forever', () => {
  // A version 1 record is the version 1 draw tape: the same draws read as version 2 give another round or are refused.
  let compared = 0, differs = 0, bonuses = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const live = taped(cascadeRandom(seed));
    const expected = mbPlayRound(live, 1);
    const v1 = readMiraBar({ version: 1, stakeUnits: '100', draws: [] }, cascadeRandom(seed));
    assert.equal(v1.round.version, 1);
    assert.deepEqual(v1.round.draws, live.tape);
    assert.equal(v1.play.totalHundredths, expected.totalHundredths);
    assert.equal(v1.play.rules, 1);
    // Reading the saved record again gives the same version 1 result and credit.
    const again = readMiraBar(v1.round);
    assert.equal(again.play.totalHundredths, v1.play.totalHundredths); assert.equal(again.baseCreditUnits, v1.baseCreditUnits);
    assert.ok(validMiraBarRound(v1.round));
    if (v1.play.bonus) bonuses++;
    let other; try { other = readMiraBar({ ...v1.round, version: 2 }); } catch { other = null; }
    if (!other || other.play.totalHundredths !== v1.play.totalHundredths || other.round.draws.length !== v1.round.draws.length) differs++;
    compared++;
  }
  assert.equal(compared, 400); assert.ok(bonuses > 0, 'the sample must include version 1 bonuses');
  assert.ok(differs > 0, 'version 1 and version 2 must not be interchangeable');
  // A version 1 bonus pays the version 1 prizes: 2, 5 and 20 stakes before the shift multiplier.
  const random = cascadeRandom(91);
  let r; do r = readMiraBar({ version: 1, stakeUnits: '10', draws: [] }, random); while (!r.play.bonus?.completions.length);
  const prize = { simple: 200, medium: 500, signature: 2000 };
  assert.equal(r.play.bonus.ordersHundredths, r.play.bonus.completions.reduce((a, c) => a + prize[c.tier] * c.mult, 0));
});

test('version 2: the start record validates, and its bonus pays the version 2 prizes', () => {
  const random = cascadeRandom(92);
  let r; do r = startMiraBar({}, '10', random); while (!r.play.bonus?.completions.length);
  assert.equal(r.round.version, 2); assert.ok(validMiraBarRound(r.round));
  const prize = { simple: 90, medium: 220, signature: 880 };
  assert.equal(r.play.bonus.ordersHundredths, r.play.bonus.completions.reduce((a, c) => a + prize[c.tier] * c.mult, 0));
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

test('mean return of the version 2 server start stays at 96% (statistical)', () => {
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
  // Model of version 2: 96.085% ± 0.065%.
  assert.ok(Math.abs(mean - 0.96085) < 2 * half, `${mean} ± ${half}`);
});
