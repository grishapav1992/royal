import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME_STAKE_CENTS, validGameStake } from '../../../src/shared/gameStakes.ts';
import { createHash } from 'node:crypto';
import { rouletteEngine } from '../../../server/games/roulette.ts';
import { validFlagSettings, flagCountries } from '../../../src/shared/flagBattle.ts';
import { flagModes, flags, roulette, rouletteBets, boosts, crash, fullCost, games, genre, minimum, modeOf, options, plinko, purchases, risks, rows, slots } from './catalogue.mjs';
import { createCohort, bands, starts, styles } from './players.mjs';
import { decide, desiredStake, initialState, nextStreak, nextVisit, preview, previewSteps } from './decide.mjs';

const cohort = createCohort();
const { players } = cohort;
const allGames = new Set(Object.keys(games));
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
    assert(p.roundLimit >= previewSteps && p.maxLossCents <= p.depositCents);
    assert(p.maxLossCents >= minimum);
    assert(p.slots.buyPct + p.slots.boostPct <= 100);
  }
});

test('v1 players retain their budgets, limits and risk settings', () => {
  const identity = players.map(p => [p.id, p.style, p.depositCents, p.maxLossCents, p.targetProfitCents,
    p.roundLimit, p.stakes.slots, p.stakes.crash, p.stakes.plinko, p.crash, p.plinko]);
  assert.equal(createHash('sha256').update(JSON.stringify(identity)).digest('hex'),
    'c8e6c52c2bd002c049d3a4040fd7a43a93cb9c4be47fbd5dcb21a5e728bfd393');
});

test('unequal popularity, personal pools and limited Plinko reach for any seed', () => {
  for (const list of [players, createCohort('alternate').players]) {
    const counts = {}, groups = {};
    for (const p of list) {
      const { favorite, pool } = p.rotation;
      assert.equal(decide(p).game, favorite);
      assert.equal(pool[0], favorite);
      assert(pool.length >= 2 && pool.length <= 9 && pool.every(game => allGames.has(game)));
      assert.equal(pool.length, new Set(pool).size);
      counts[favorite] = (counts[favorite] ?? 0) + 1;
      groups[genre(favorite)] = (groups[genre(favorite)] ?? 0) + 1;
    }
    assert.deepEqual(counts, starts);
    assert.deepEqual(groups, { slots: 650, crash: 180, roulette: 100, flags: 60, plinko: 10 });
    assert.equal(list.filter(p => p.rotation.pool.includes(plinko)).length, 40);
  }
});

test('60,000 neutral decisions cover all slot choices and valid table settings without drawing outcomes', () => {
  const planned = Object.fromEntries([...allGames].map(id => [id, new Set()]));
  const paidModes = new Set(), exits = new Set();
  const numbers = new Set(), countries = new Set();
  let plinkoCount = 0;
  for (const p of players) {
    const decisions = preview(p);
    assert.equal(decisions.length, previewSteps);
    const visited = new Set(decisions.map(d => d.game));
    assert(visited.size >= 2 && visited.size <= p.rotation.pool.length);
    let state = initialState(p);
    for (const d of decisions) {
      const { game } = d;
      assert.equal(d.action, 'plan');
      assert(p.rotation.pool.includes(game));
      if (state.lastGame && state.lastGame !== game) assert(state.visitLength >= p.rotation.minStay);
      state = { ...state, ...nextVisit(state, game) };
      assert(state.visitLength <= p.rotation.maxStay);
      assert(validGameStake(String(d.stakeCents)));
      if (p.stakes[genre(game)].input === 'presets') assert(GAME_STAKE_CENTS.includes(d.stakeCents));
      assert.equal(d.costCents, fullCost(game, d.choice, d.stakeCents));
      assert(d.costCents <= p.maxLossCents);
      if (d.kind === 'buy' || d.kind === 'boost') {
        paidModes.add(modeOf(game, d.choice));
        assert(d.costCents > d.stakeCents);
        assert(d.costCents * 100 <= p.slots.maxExtraCostPct * p.depositCents);
      } else assert.equal(d.costCents, d.stakeCents);
      if (game === crash) {
        assert(Number.isInteger(d.exitX100) && d.exitX100 > 100 && d.exitX100 <= 10000);
        exits.add(d.exitX100);
      }
      if (game === plinko) {
        plinkoCount++;
        assert.equal(d.rows, 12);
      }
      if (game === roulette) {
        assert.deepEqual(rouletteEngine.prepare(d.input).input, d.input);
        assert.equal(d.input.bet, d.choice);
        if (d.choice === 'number') numbers.add(d.input.number);
      }
      if (game === flags) {
        assert(validFlagSettings(d.settings));
        assert.equal(d.settings.flags.mode, d.choice);
        countries.add(d.choice + ':' + d.settings.flags.country);
      }
      planned[game].add(d.choice);
    }
  }
  assert(plinkoCount > 0 && plinkoCount / (players.length * previewSteps) < 0.02);
  assert.deepEqual(planned[roulette], new Set(rouletteBets));
  assert.equal(numbers.size, 37);
  assert.deepEqual(planned[flags], new Set(flagModes));
  assert.deepEqual(countries, new Set(flagModes.flatMap(mode => flagCountries(mode).map(c => mode + ':' + c.id))));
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
    const end = { ...initialState(p), balanceCents: floor + minimum - 1 };
    const plan = decide(p, { ...end, balanceCents: floor + minimum });
    assert.equal(plan.costCents, minimum);
    assert.equal(plan.game, p.rotation.favorite);
    assert.equal(decide(p, end).action, 'stop');
    assert.equal(decide(p, { ...end, balanceCents: 0 }).reason, 'balance');
    assert.equal(decide(p, { ...end, balanceCents: p.depositCents + p.targetProfitCents }).reason, 'profit-target');
    const limit = { ...end, lastGame: plan.game, visitLength: 1, paidRounds: p.roundLimit };
    assert.equal(decide(p, limit).reason, 'round-limit');
    assert.deepEqual(decide(p, { ...limit, balanceCents: 0, pendingRound: true }),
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
  for (const game of [crash, plinko, flags, roulette, 'studio-mira-bar']) {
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

test('switches depend on the session and streak, with no mid-bonus changes', () => {
  const changes = { recovery: 0, other: 0 };
  for (const p of players) {
    const { favorite, minStay, maxStay } = p.rotation;
    const start = initialState(p);
    const at = n => ({ ...start, paidRounds: n, lastGame: favorite, visitLength: n });
    const withStreak = n => decide(p, { ...at(minStay), streaks: { [favorite]: n } });
    const lose = withStreak(-2), neutral = withStreak(0);
    if (p.style === 'recovery') {
      if (lose.game === favorite && neutral.game !== favorite) changes.recovery++;
    } else if (lose.game !== favorite && neutral.game === favorite) changes.other++;
    assert.deepEqual(lose, withStreak(-2));
    assert.notEqual(decide(p, at(maxStay)).game, favorite);
    assert.equal(decide(p, { ...at(maxStay), pendingRound: true }).action, 'finish-round');
    if (minStay > 1) assert.equal(decide(p, at(minStay - 1)).game, favorite);
  }
  assert(changes.other > 0 && changes.recovery > 0);
});
