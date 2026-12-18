import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TH_MAX_DRAWS, TH_RESERVE_FACTOR, ThunderMoveError, thunderMaxAwardUnits, readThunder, startThunder, thunderAwardParts, thunderPrice, validThunderRound,
} from '../src/shared/thunderHallRound.ts';
import { TH_MAX_WIN, TH_MODES, thPlayRound } from '../src/shared/thunderHallMath.ts';
import { expansionExactAward } from '../src/shared/roundPrecision.ts';
import { validExpansionAction } from '../src/shared/casinoExpansion.ts';
import { cascadeRandom } from '../scripts/game-math/rtp-temple-cascade-model.mjs';

const settings = mode => ({ thunderHall: { mode } });

test('prices: the complete round price in whole cents, «Двойной шанс» rounds up', () => {
  assert.equal(thunderPrice('normal', '10'), '10');
  assert.equal(thunderPrice('double', '10'), '13');
  assert.equal(thunderPrice('double', '12'), '15');
  assert.equal(thunderPrice('double', '11'), '14');
  assert.equal(thunderPrice('buy', '10'), '1000');
  assert.equal(thunderPrice('buy', '10000'), '1000000');
  assert.throws(() => thunderPrice('normal', '9'), ThunderMoveError);
  assert.throws(() => thunderPrice('normal', '10001'), ThunderMoveError);
  assert.throws(() => thunderPrice('turbo', '10'), ThunderMoveError);
});

test('a start resolves and settles the whole round; the record replays to the same result', () => {
  for (const mode of ['normal', 'double', 'buy']) {
    const random = cascadeRandom(mode.length * 31);
    for (let i = 0; i < 40; i++) {
      const r = startThunder(settings(mode), '10', random);
      assert.equal(r.ended, true); assert.equal(r.revision, 1); assert.deepEqual(r.actions, []);
      assert.ok(r.round.draws.length > 0 && r.round.draws.length <= TH_MAX_DRAWS);
      const again = readThunder(r.round);
      assert.deepEqual(again.play, r.play);
      assert.equal(again.baseCreditUnits, r.baseCreditUnits);
      if (mode === 'buy') assert.ok(r.play.bonus && r.play.bonus.played >= 15);
    }
  }
});

test('the record replays the same rules as the direct round with the same draws', () => {
  const random = cascadeRandom(9);
  const r = startThunder(settings('buy'), '50', random);
  let i = 0; const draws = r.round.draws;
  const direct = thPlayRound('buy', max => { const v = draws[i++]; assert.ok(v < max); return v; });
  assert.equal(i, draws.length);
  assert.equal(direct.totalMilli, r.play.totalMilli);
});

test('tampered records are rejected: extra, missing, out of range draws, wrong price or mode', () => {
  const r = startThunder(settings('normal'), '20', cascadeRandom(3));
  assert.ok(validThunderRound(r.round));
  assert.equal(validThunderRound({ ...r.round, draws: [...r.round.draws, 0] }), false);
  assert.equal(validThunderRound({ ...r.round, draws: r.round.draws.slice(0, -1) }), false);
  assert.equal(validThunderRound({ ...r.round, draws: [999999, ...r.round.draws.slice(1)] }), false);
  assert.equal(validThunderRound({ ...r.round, draws: [1.5, ...r.round.draws.slice(1)] }), false);
  assert.equal(validThunderRound({ ...r.round, priceUnits: '19' }), false);
  assert.equal(validThunderRound({ ...r.round, mode: 'buy' }), false);
  assert.equal(validThunderRound({ ...r.round, version: 2 }), false);
  assert.equal(validThunderRound({ ...r.round, extra: 1 }), false);
  assert.throws(() => startThunder({ thunderHall: { mode: 'normal', lines: 20 } }, '10', cascadeRandom(1)), ThunderMoveError);
  assert.throws(() => startThunder(settings('normal'), '10.5', cascadeRandom(1)), ThunderMoveError);
});

test('exact award: price × round value / price in thousandths, proportional to the charged price', () => {
  const random = cascadeRandom(21);
  for (const [mode, stake] of [['normal', '10'], ['double', '11'], ['double', '10000'], ['buy', '37']]) {
    for (let i = 0; i < 30; i++) {
      const r = startThunder(settings(mode), stake, random);
      const { numerator, denominator } = thunderAwardParts(r);
      const price = BigInt(thunderPrice(mode, stake));
      assert.equal(numerator, price * BigInt(r.play.totalMilli));
      assert.equal(denominator, BigInt(TH_MODES[mode].costMilli));
      assert.equal(r.baseCreditUnits, String(numerator / denominator));
      const exact = expansionExactAward({ gameId: 'studio-thunder-hall', stakeUnits: stake, returnedUnits: r.baseCreditUnits, view: { thunderHall: { round: r.round } } });
      assert.equal(exact.numerator * denominator, numerator * exact.denominator);
      assert.throws(() => expansionExactAward({ gameId: 'studio-thunder-hall', stakeUnits: String(Number(stake) + 1), returnedUnits: '0', view: { thunderHall: { round: r.round } } }));
    }
  }
  // At the round cap the award is 5000 nominal stakes of the price: 4000 prices in «Двойной шанс».
  const capped = { round: { stakeUnits: '10', priceUnits: '13', mode: 'double' }, play: { totalMilli: TH_MAX_WIN * 1000 } };
  const top = thunderAwardParts(capped);
  assert.equal(top.numerator / top.denominator, 52000n);
});

test('the reserve factor covers the largest award at every cent from $0.10 to $100', () => {
  let largest = 0;
  for (let stake = 10; stake <= 10000; stake++) for (const mode of ['normal', 'double', 'buy']) {
    const max = thunderMaxAwardUnits(mode, String(stake));
    assert.ok(max >= BigInt(stake) * BigInt(TH_MAX_WIN));
    largest = Math.max(largest, Number(max) / stake);
  }
  assert.ok(largest <= TH_RESERVE_FACTOR && TH_RESERVE_FACTOR - largest < 1, String(largest));
});

test('transport: a start is a valid action, any move is refused', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  assert.ok(validExpansionAction({ id, gameId: 'studio-thunder-hall', action: 'start', stakeUnits: '10', stakePolicyVersion: 1, settings: settings('double') }));
  assert.equal(validExpansionAction({ id, gameId: 'studio-thunder-hall', action: 'start', stakeUnits: '10', settings: settings('free') }), false);
  assert.equal(validExpansionAction({ id, gameId: 'studio-thunder-hall', action: 'start', stakeUnits: '5', settings: settings('normal') }), false);
  assert.equal(validExpansionAction({ id, gameId: 'studio-thunder-hall', action: 'move', sessionId: id, move: 'thunder-spin', revision: 1 }), false);
});
