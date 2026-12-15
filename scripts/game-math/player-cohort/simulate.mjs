import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { games, genre } from './catalogue.mjs';
import { decide, initialState, nextStreak, nextVisit } from './decide.mjs';
import { entropy, settle } from './settle.mjs';

export const runSeed = '24047b21cfd37aea3190d1d87a4ca231';
const rosterSha256 = '561b43838271f07052f95e96549c0ec0151861eba5ceab7908ce764cc4c3adcc';

function totals() {
  return { rounds: 0, cost: 0, payout: 0, house: 0, buys: 0, boosts: 0 };
}
function add(sum, part) {
  for (const k of Object.keys(totals())) sum[k] += part[k];
}
function outcomes() {
  return { ...totals(), participants: 0, positive: 0, negative: 0, even: 0 };
}
function record(group, part) {
  add(group, part);
  group.participants++;
  group[part.house < 0 ? 'positive' : part.house > 0 ? 'negative' : 'even']++;
}

export function simulatePlayer(player, seed, onRound) {
  const progress = {}, byGame = {};
  const start = player.depositCents;
  let state = initialState(player), switches = 0;
  for (;;) {
    const plan = decide(player, state);
    if (plan.action === 'stop') {
      const session = totals();
      for (const part of Object.values(byGame)) add(session, part);
      assert.equal(session.rounds, state.paidRounds);
      assert.equal(session.house, start - state.balanceCents);
      assert.equal(session.house, session.cost - session.payout);
      return { id: player.id, style: player.style, start, end: state.balanceCents,
        profit: state.balanceCents - start, ...session, switches, stop: plan.reason, byGame };
    }
    assert.equal(plan.action, 'plan');
    const { game, costCents: cost } = plan;
    const i = state.paidRounds;
    assert(i < player.roundLimit && player.rotation.pool.includes(game));
    assert(cost <= state.balanceCents && state.balanceCents - cost >= start - player.maxLossCents);
    const payout = settle(plan, progress, entropy(seed, player.id, i, 'outcome'), entropy(seed, player.id, i, 'cent'));
    const balanceCents = state.balanceCents - cost + payout;
    assert(Number.isSafeInteger(balanceCents) && balanceCents >= 0);
    if (state.lastGame && state.lastGame !== game) switches++;
    const row = byGame[game] ??= totals();
    row.rounds++;
    row.cost += cost;
    row.payout += payout;
    row.house += cost - payout;
    if (plan.kind === 'buy') row.buys++;
    if (plan.kind === 'boost') row.boosts++;
    state.streaks[game] = nextStreak(state.streaks[game] ?? 0, cost, payout);
    state = { ...state, ...nextVisit(state, game), balanceCents };
    onRound?.(plan, payout, balanceCents);
  }
}

export function simulate(roster, seed = runSeed) {
  const raw = readFileSync(roster);
  assert.equal(createHash('sha256').update(raw).digest('hex'), rosterSha256, 'Expected the original v2 cohort');
  const cohort = JSON.parse(raw);
  assert.deepEqual(cohort.games, games);
  assert.equal(new Set(cohort.players.map(p => p.id)).size, 1000);
  const overall = outcomes(), byGame = {}, byStyle = {}, byGenre = {}, stops = {};
  const path = createHash('sha256');
  let start = 0, end = 0, playerGains = 0, playerLosses = 0, switches = 0;
  const players = cohort.players.map(p => {
    path.update(p.id);
    const result = simulatePlayer(p, seed, (plan, payout, balance) =>
      path.update(JSON.stringify([plan, payout, balance]) + '\n'));
    start += result.start;
    end += result.end;
    switches += result.switches;
    playerGains += Math.max(0, result.profit);
    playerLosses += Math.max(0, -result.profit);
    record(overall, result);
    record(byStyle[p.style] ??= outcomes(), result);
    stops[result.stop] = (stops[result.stop] ?? 0) + 1;
    const categories = {};
    for (const [id, part] of Object.entries(result.byGame)) {
      record(byGame[id] ??= outcomes(), part);
      add(categories[genre(id)] ??= totals(), part);
    }
    for (const [name, part] of Object.entries(categories)) record(byGenre[name] ??= outcomes(), part);
    return result;
  });
  assert.equal(overall.participants, 1000);
  assert.equal(overall.house, start - end);
  assert.equal(overall.house, playerLosses - playerGains);
  for (const groups of [byGame, byGenre, byStyle]) {
    const sum = totals();
    for (const row of Object.values(groups)) {
      assert.equal(row.house, row.cost - row.payout);
      assert.equal(row.participants, row.positive + row.negative + row.even);
      add(sum, row);
    }
    for (const key of Object.keys(sum)) assert.equal(sum[key], overall[key]);
  }
  return {
    version: 1, unit: 'simulated USD cents', seed, rosterSha256, pathSha256: path.digest('hex'),
    release: cohort.release, games, styles: cohort.styles,
    overall: { ...overall, start, end, playerGains, playerLosses, switches }, stops,
    byGame, byGenre, byStyle, players,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = resolve(process.argv[2] ?? 'artifacts/royal-players-v2.json');
  const result = simulate(input);
  writeFileSync(resolve(dirname(input), 'royal-session-v2.json'), JSON.stringify(result) + '\n');
  console.log(result.overall, result.stops, result.pathSha256);
  console.table(result.byGame);
}
