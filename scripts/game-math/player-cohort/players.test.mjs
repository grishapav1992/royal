import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME_STAKE_CENTS, validGameStake } from '../../../src/shared/gameStakes.ts';
import { boosts, crash, fullCost, games, genre, minimum, modeOf, options, plinko, purchases, risks, rows, slots } from './catalogue.mjs';
import { createCohort, bands, styles } from './players.mjs';
import { decide, desiredStake, initialState, nextStreak } from './decide.mjs';

const cohort = createCohort();
const { players } = cohort;
const allGames = new Set(Object.keys(games));
const sample = (p, i, balanceCents = p.depositCents) => ({
  ...initialState(p), paidRounds: i, lastGame: p.route[i - 1] ?? null, balanceCents,
});

test('one reproducible cohort, unique deposits, equal budget mix within every style', () => {
  assert.deepEqual(cohort, createCohort());
  assert.notDeepEqual(players[0], createCohort('alternate').players[0]);
  assert.equal(players.length, 1000);
  for (const field of ['id', 'key', 'depositCents']) assert.equal(new Set(players.map(p => p[field])).size, 1000);
  assert.equal(Object.keys(styles).length, 10);
  for (const style of Object.keys(styles)) {
    const group = players.filter(p => p.style === style);
    assert.equal(group.length, 100);
    for (const [lo, hi, count] of bands)
      assert.equal(group.filter(p => p.depositCents >= lo && p.depositCents < hi).length, count);
  }
  for (const p of players) {
    assert(Number.isSafeInteger(p.depositCents));
    assert.deepEqual(new Set(p.route), allGames);
    assert.equal(p.route.length, 19);
    assert.equal(new Set(p.route.slice(0, 3).map(genre)).size, 3);
    assert(p.roundLimit >= p.route.length && p.maxLossCents <= p.depositCents);
    assert(p.maxLossCents >= p.route.length * minimum);
    assert(p.slots.buyPct + p.slots.boostPct <= 100);
  }
});

test('19,000 isolated plans at unchanged balances cover every slot choice, exit styles and visible Plinko risks', () => {
  const planned = Object.fromEntries([...allGames].map(id => [id, new Set()]));
  const paidModes = new Set(), exits = new Set();
  for (const p of players) {
    for (const [i, game] of p.route.entries()) {
      const d = decide(p, sample(p, i));
      assert.equal(d.action, 'plan');
      assert.equal(d.game, game);
      assert(validGameStake(String(d.stakeCents)));
      if (p.stakes[genre(game)].input === 'presets') assert(GAME_STAKE_CENTS.includes(d.stakeCents));
      assert.equal(d.costCents, fullCost(game, d.choice, d.stakeCents));
      assert(d.costCents <= p.maxLossCents - minimum * (p.route.length - i - 1));
      if (d.kind === 'buy' || d.kind === 'boost') {
        paidModes.add(modeOf(game, d.choice));
        assert(d.costCents > d.stakeCents);
        assert(d.costCents * 100 <= p.slots.maxExtraCostPct * p.depositCents);
      } else assert.equal(d.costCents, d.stakeCents);
      if (game === crash) {
        assert(Number.isInteger(d.exitX100) && d.exitX100 > 100 && d.exitX100 <= 10000);
        exits.add(d.exitX100);
      }
      if (game === plinko) assert.equal(d.rows, 12);
      if (game === p.slots.testVisit?.game) assert.equal(d.choice, p.slots.testVisit.choice);
      planned[game].add(d.choice);
    }
  }
  assert.equal(Object.keys(slots).length, 17);
  for (const [game, choices] of Object.entries(options)) assert.deepEqual(planned[game], new Set(choices));
  assert.deepEqual(planned[plinko], new Set(risks.map(r => rows + ':' + r)));
  assert.deepEqual(paidModes, new Set([...boosts, ...purchases]));
  assert(exits.size > 100);
});

test('exact starting prices, lines and fractional-cent rounding', () => {
  assert.equal(fullCost('studio-thunder-hall', 'double', 10), 13);
  assert.equal(fullCost('studio-thunder-hall', 'buy', 10), 1000);
  assert.equal(fullCost('studio-heatwave', 'hot:2:leave', 11), 17);
  assert.equal(fullCost('studio-caribbean-treasures', 'lines-20-normal-raid', 30), 30);
  assert.equal(fullCost('studio-caribbean-treasures', 'lines-20-buy-raid', 10), 179);
  assert.equal(fullCost('studio-velvet-reign', 'super-encore', 10), 3000);
  assert.throws(() => fullCost('studio-mira-bar', 'buy', 10));
  assert.throws(() => fullCost('royal-fruits', 'normal', 10));
  assert.throws(() => fullCost(plinko, '12:expert', 10));
  assert.throws(() => fullCost(crash, 'easy', 10));
});

test('the last affordable cent stays within budget, pending bonuses override every stop', () => {
  for (const p of players) {
    const floor = p.depositCents - p.maxLossCents;
    for (const [i, game] of p.route.entries()) {
      const budget = floor + (p.route.length - i) * minimum;
      const d = decide(p, sample(p, i, budget));
      assert.equal(d.costCents, minimum);
      assert.equal(d.game, game);
    }
    const end = sample(p, p.route.length, floor + minimum - 1);
    assert.equal(decide(p, end).action, 'stop');
    assert.equal(decide(p, { ...end, balanceCents: 0 }).reason, 'balance');
    assert.equal(decide(p, { ...end, balanceCents: p.depositCents + p.targetProfitCents }).reason, 'profit-target');
    assert.equal(decide(p, { ...end, paidRounds: p.roundLimit }).reason, 'round-limit');
    assert.deepEqual(decide(p, { ...end, balanceCents: 0, pendingRound: true, paidRounds: p.roundLimit }),
      { action: 'finish-round', additionalCostCents: 0 });
  }
});

test('the complete net result drives bounded per-game reactions, including partial returns', () => {
  assert.equal(nextStreak(3, 100, 25), -1);
  assert.equal(nextStreak(-2, 100, 75), -3);
  assert.equal(nextStreak(-1, 100, 100), 0);
  assert.equal(nextStreak(0, 100, 125), 1);
  assert.throws(() => nextStreak(0, 10, 0.1));
  assert.throws(() => decide(players[0], { ...initialState(players[0]), balanceCents: NaN }));
  for (const game of [crash, plinko, 'studio-mira-bar']) {
    const delta = (p, k) => desiredStake(p, game, k) - desiredStake(p, game, 0);
    for (const p of players.filter(p => p.style === 'fixed')) {
      assert.equal(delta(p, -3), 0);
      assert.equal(delta(p, 3), 0);
    }
    assert(players.some(p => p.style === 'careful' && delta(p, -3) < 0));
    assert(players.some(p => p.style === 'recovery' && delta(p, -3) > 0));
    assert(players.some(p => p.style === 'streak' && delta(p, 3) > 0));
    assert(players.some(p => p.style === 'lockProfit' && delta(p, 3) < 0));
  }
});

test('normal play after the introduction is reproducible and uses only the chosen game history', () => {
  const seen = new Set();
  for (const p of players) {
    const state = sample(p, p.route.length);
    const d = decide(p, state);
    assert.equal(d.action, 'plan');
    assert(allGames.has(d.game));
    seen.add(d.game);
    const other = d.game === crash ? plinko : crash;
    assert.deepEqual(d, decide(p, { ...state, streaks: { [other]: -4 } }));
    const win = decide(p, { ...state, streaks: { [d.game]: 3 } });
    assert.deepEqual(win, decide(p, { ...state, streaks: { [d.game]: 15 } }));
  }
  assert.deepEqual(seen, allGames);
});
