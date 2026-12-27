import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DEAD_OR_GOLD_GAME as gameId, DG_SHOOT, readDeadOrGold, deadOrGoldAwardParts } from '../src/shared/deadOrGoldRound.ts';
import { deadOrGoldExpansionView, validDeadOrGoldBaseSession, validDeadOrGoldReply, validDeadOrGoldProgress } from '../src/shared/deadOrGoldTransport.ts';
import { startDeadOrGold, moveDeadOrGold, verifyDeadOrGoldEngine } from '../server/games/deadOrGold.ts';
import { validExpansionAction } from '../src/shared/casinoExpansion.ts';
import { expansionExactAward } from '../src/shared/roundPrecision.ts';
import { sampler } from '../scripts/game-math/dead-or-gold-sim.mjs';

const settings = mode => ({ deadOrGold: { mode } });
const high = maximum => maximum - 1;
const shoot = (r, engine, index) => moveDeadOrGold(r.round, engine, r.revision, DG_SHOOT, [index]);
const session = (r, id = randomUUID()) => ({
  gameId, id, rulesVersion: 1, stakeUnits: r.round.stakeUnits, spentUnits: r.round.priceUnits,
  returnedUnits: r.baseCreditUnits, state: r.ended ? 'settled' : 'active', view: deadOrGoldExpansionView(r),
});

test('both entries keep the vault private and reproduce their public record without new draws', () => {
  const draw = sampler(0x921cb61a);
  let bonuses = 0;
  for (let i = 0; i < 2500; i++) {
    const buy = i % 4 === 0;
    const start = startDeadOrGold(settings(buy ? 'buy' : 'normal'), '13', draw);
    let r = start.result;
    if (buy) assert.deepEqual(r.round.draws, []);
    if (!buy && r.bonus) bonuses++;
    assert.equal(r.round.priceUnits, buy ? '1300' : '13');
    const order = Array.from({ length: 12 }, (_, i) => i);
    for (;;) {
      assert.deepEqual(readDeadOrGold(JSON.parse(JSON.stringify(r.round))), r);
      assert.ok(validDeadOrGoldBaseSession(session(r)));
      if (r.ended) break;
      assert.equal(r.baseCreditUnits, '0');
      assert.throws(() => deadOrGoldAwardParts(r));
      r = shoot(r, start.engine, order.splice(draw(order.length), 1)[0]);
    }
    const a = expansionExactAward(session(r));
    assert.equal(10n * a.numerator, 13n * BigInt(r.totalTenths) * a.denominator);
    assert.ok(r.totalTenths <= 100000);
  }
  assert.ok(bonuses > 0);
});

test('server uses the chosen position, not the order of reveals, and rejects forged history', () => {
  const { result, engine } = startDeadOrGold(settings('buy'), '10', high);
  for (let i = 0; i < 12; i++) {
    const r = shoot(result, engine, i);
    assert.equal(r.round.shots[0].prize, [1,2,3,5,10,15,1250,'double','double','double','cartridge','cartridge'][i]);
    assert.throws(() => shoot(r, engine, i));
    assert.throws(() => moveDeadOrGold(r.round, engine, 1, DG_SHOOT, [(i + 1) % 12]));
  }
  const first = shoot(result, engine, 6);
  assert.throws(() => verifyDeadOrGoldEngine(first, engine.slice(1)));
  assert.throws(() => verifyDeadOrGoldEngine(first, [...engine, 0]));
  assert.throws(() => verifyDeadOrGoldEngine(first, engine.map(() => 0)));
  let r = first;
  for (const i of [0, 1, 7, 8, 9]) r = shoot(r, engine, i);
  assert.equal(r.baseCreditUnits, '100000');
  assert.throws(() => shoot(r, engine, 2));
});

test('reject altered records, unavailable prizes, excess and missing randomness', () => {
  for (const stake of [10, '09', '9', '10001', '11.0']) assert.throws(() => startDeadOrGold(settings('buy'), stake, high));
  const { round } = startDeadOrGold(settings('buy'), '10', high).result;
  for (const patch of [
    { mode: 'turbo' }, { priceUnits: '10' }, { version: 2 }, { engine: [] }, { draws: [0] },
    { shots: [{ index: 0, prize: 10000 }] }, { shots: [{ index: 0, prize: 20 }, { index: 3, prize: 50 }] },
    { shots: [{ index: 1, prize: 5 }, { index: 1, prize: 5 }] },
    { shots: [0,1,2].map(index => ({ index, prize: 'cartridge' })) },
    { shots: [0,1,2,3].map(index => ({ index, prize: 'double' })) },
  ]) assert.throws(() => readDeadOrGold({ ...round, ...patch }));
  const normal = startDeadOrGold(settings('normal'), '10', () => 0).result.round;
  for (const draws of [normal.draws.slice(1), [...normal.draws, 0], [24, ...normal.draws.slice(1)]]) {
    assert.throws(() => readDeadOrGold({ ...normal, draws }));
  }
  assert.throws(() => readDeadOrGold({ ...normal, shots: [{ index: 0, prize: 1 }] }));
});

test('public client binds UUID, revision, exact cost, visible state and chosen safe', () => {
  const { result, engine } = startDeadOrGold(settings('buy'), '11', high);
  const a = shoot(result, engine, 10), b = shoot(a, engine, 4);
  const s = session(a), later = session(b, s.id);
  const op = { id: randomUUID(), gameId, action: 'move', move: DG_SHOOT, revision: 1, sessionId: s.id, picks: [10] };
  assert.ok(validExpansionAction(op));
  assert.ok(validDeadOrGoldProgress(later, [s]));
  assert.ok(!validDeadOrGoldProgress(s, [later]));
  const switched = session(shoot(shoot(result, engine, 1), engine, 4), s.id);
  assert.ok(validDeadOrGoldBaseSession(switched));
  assert.ok(!validDeadOrGoldProgress(switched, [s]));
  assert.ok(validDeadOrGoldReply(s, op, false, [s]));
  assert.ok(validDeadOrGoldReply(later, op, true, [later]));
  assert.ok(!validDeadOrGoldReply(later, op, false, [later]));
  assert.ok(!validDeadOrGoldReply(s, { ...op, picks: [11] }, false, [s]));
  assert.ok(!validDeadOrGoldReply(s, { ...op, sessionId: randomUUID() }, true, [s]));
  for (const patch of [{ picks: [12] }, { picks: [] }, { picks: [1, 2] }, { revision: 9 }, { prize: 5 }, { move: 'stop' }]) {
    assert.ok(!validExpansionAction({ ...op, ...patch }));
  }
  for (const patch of [{ spentUnits: '11' }, { returnedUnits: '1' }, { engine }, { state: 'settled' },
    { view: { ...s.view, deadOrGold: { ...s.view.deadOrGold, bank: 123 } } }]) {
    assert.ok(!validDeadOrGoldBaseSession({ ...s, ...patch }));
  }
});
