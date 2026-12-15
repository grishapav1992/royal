import test from 'node:test';
import assert from 'node:assert/strict';
import { runtimeRound } from '../stake-runtime.mjs';
import { cascadeRandom } from '../rtp-temple-cascade-model.mjs';
import { fullCost, options, roulette, flags, plinko } from './catalogue.mjs';
import { entropy, exitMultiplier, settle } from './settle.mjs';
import { createCohort } from './players.mjs';
import { simulatePlayer } from './simulate.mjs';
import { CRASH_TICKETS } from '../../../server/games/rush/crash.ts';

function plan(game, choice, stakeCents = 13) {
  return { game, choice, stakeCents, costCents: fullCost(game, choice, stakeCents) };
}

test('each configured slot choice reproduces the qualification engine on identical draws', () => {
  let n = 0;
  for (const [game, choices] of Object.entries(options)) for (const choice of choices) {
    const seed = 8913456 + n++;
    const reference = runtimeRound(game, choice, '13', seed);
    const coin = cascadeRandom(seed + 710107);
    const payout = settle(plan(game, choice), {}, cascadeRandom(seed),
      max => Math.floor(coin(4294967296) / 4294967296 * max));
    assert.equal(payout, Number(reference.precision.creditedUnits), game + ' ' + choice);
  }
  assert.equal(n, 105);
});

test('cashout is timed against the actual crash, including the instant crash and cap', () => {
  assert.equal(exitMultiplier(110, 0), 0);
  assert.equal(exitMultiplier(110, CRASH_TICKETS - 1), 0);
  assert.equal(exitMultiplier(200, CRASH_TICKETS / 2), 0);
  assert.equal(exitMultiplier(190, CRASH_TICKETS / 2), 1.9);
  assert.equal(exitMultiplier(10000, 1), 100);
  assert.equal(exitMultiplier(123, 1), 1.23);
});

test('roulette, flags and Plinko resolve the actual player selection', () => {
  const zero = () => 0;
  const number = n => ({ ...plan(roulette, 'number'), input: { bet: 'number', number: n } });
  assert.equal(settle(number(0), {}, zero, zero), 13 * 36);
  assert.equal(settle(number(7), {}, zero, zero), 0);
  for (const bet of ['red', 'black', 'even', 'odd']) {
    assert.equal(settle({ ...plan(roulette, bet), input: { bet } }, {}, zero, zero), 0);
  }
  for (const [mode, count] of [['classic', 12], ['expanded', 24], ['world', 48]]) {
    const flag = country => ({ ...plan(flags, mode, 100), settings: { flags: { mode, country } } });
    assert.equal(settle(flag('RU'), {}, zero, zero), count * 96);
    assert.equal(settle(flag('BR'), {}, zero, zero), 0);
  }
  const drop = risk => settle({ ...plan(plinko, '12:' + risk, 100), rows: 12, risk }, {}, zero, zero);
  assert.deepEqual(['easy', 'medium', 'hard'].map(drop), [1000, 3300, 17000]);
});

test('team, album and balances stay local to the individual and persist across game switches', () => {
  const progress = {};
  const play = (game, choice, i) => settle(plan(game, choice), progress,
    entropy('test', 'actor', i, 'outcome'), entropy('test', 'actor', i, 'cent'));
  play('studio-neopolis', 'granite', 1);
  play('studio-afterglow', 'normal', 2);
  const album = progress.album;
  assert(album > 0);
  play('studio-neopolis', 'prism', 3);
  assert.equal(progress.team.view.team.starter, 'granite');
  play('studio-afterglow', 'normal', 4);
  assert(progress.album > album);
  const player = createCohort().players[0];
  const before = structuredClone(player);
  let balance = player.depositCents, rounds = 0;
  const result = simulatePlayer(player, 'test', (d, payout, end) => {
    assert(d.costCents <= balance);
    balance += payout - d.costCents;
    assert.equal(balance, end);
    rounds++;
  });
  assert.equal(result.rounds, rounds);
  assert.equal(result.end, balance);
  assert.deepEqual(player, before);
  assert.deepEqual(simulatePlayer(player, 'test'), result);
});
