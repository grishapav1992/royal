import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DG_MATCH_TICKETS, DG_MATCH_RADICES, DG_RARE, DG_BUY_COST, DG_MAX_WIN,
  dgSpin, dgScore, dgVault, dgShoot, dgStart, dgCost, dgReturnTenths, dgAwardParts,
} from '../src/shared/deadOrGoldMath.ts';
import { exactAward, precisionCredit } from '../src/shared/roundPrecision.ts';
import { MIN_GAME_STAKE_CENTS, MAX_GAME_STAKE_CENTS } from '../src/shared/gameStakes.ts';
import { exactModel } from '../scripts/game-math/dead-or-gold-model.mjs';
import { simulate, sampler } from '../scripts/game-math/dead-or-gold-sim.mjs';

const zeros = () => 0;
const prefix = values => () => values.shift() ?? 0;
function digits(n, radices) {
  return radices.map((_, i) => {
    const place = radices.slice(i + 1).reduce((a, b) => a * b, 1);
    return Math.floor(n / place) % radices[i];
  });
}
const matches = grid => grid.filter(r => r[0] === r[5]).length;

test('exact RTP includes overlap with the cap, and vault choices have the same expectation', () => {
  const { normal, buyRtp, bonus } = exactModel();
  assert.equal(normal.rtp.exact, '24/25');
  assert.equal(normal.gallery.exact, '72/125');
  assert.equal(normal.bonus.exact, '48/125');
  assert.equal(normal.trigger.exact, '1/250');
  assert.equal(normal.cap.exact, '1/14000000');
  assert.ok(normal.overlap.value > 0);
  assert.equal(buyRtp.exact, '24/25');
  assert.equal(bonus.mean.exact, '96/1');
  assert.equal(bonus.cap.exact, '1/56000');
  assert.equal(bonus.median, 69);
  assert.equal(bonus.maxBelow, 5240);
  assert.equal(normal.maxGallery, 48);
});

test('each edge is a permutation, all 24 relative layouts occur in the right group', () => {
  const hit = digits(DG_MATCH_TICKETS - 1, DG_MATCH_RADICES);
  const miss = digits(DG_MATCH_TICKETS, DG_MATCH_RADICES);
  const seen = new Set();
  for (const [k, selections, start] of [[0, 9, miss], [1, 8, [...hit, 83]], [2, 6, [...hit, 84]], [4, 1, [...hit, 99]]]) {
    for (let i = 0; i < selections; i++) {
      const grid = dgSpin(prefix([0, ...start, i]));
      assert.equal(matches(grid), k);
      const right = grid.map(r => r[5]);
      seen.add(right.join(''));
      assert.deepEqual(right.sort(), [0, 1, 2, 3]);
    }
  }
  assert.equal(seen.size, 24);
  assert.equal(matches(dgSpin(prefix([0, ...hit, 98]))), 2);
  for (const [mark, count] of [[699, 0], [700, 1], [949, 1], [950, 2], [995, 2], [996, 3], [999, 3]]) {
    const grid = dgSpin(prefix([0, ...miss, 0, mark]));
    assert.equal(grid.filter(r => r.includes(11)).length, count);
    assert.equal(dgScore(grid).bonus, count === 3);
  }
});

test('only direct matches ignite, adjacent hits do not stack and a captured bullet pays locally', () => {
  const rows = [
    [0, 9, 4, 4, 4, 0],
    [1, 9, 10, 4, 5, 3],
    [2, 4, 4, 4, 4, 1],
    [3, 4, 4, 4, 4, 2],
  ];
  assert.deepEqual(dgScore(rows), {
    matches: 1, collected: 3, rowTenths: [3, 8, 4, 4], baseTenths: 11, bonus: false,
  });
  const overlap = [rows[0], rows[1], [2, 9, 4, 4, 4, 2], [3, 10, 7, 7, 7, 1]];
  assert.deepEqual(dgScore(overlap), {
    matches: 5, collected: 15, rowTenths: [3, 8, 3, 120], baseTenths: 134, bonus: false,
  });
  assert.equal(dgScore([0, 1, 2, 3].map(i => [i, 7, 10, 7, 7, i])).baseTenths, 480);
});

test('every special prize interval includes both of its boundary tickets', () => {
  let start = 0;
  for (const [value, weight] of DG_RARE) {
    for (const t of [start, start + weight - 1]) {
      const draws = digits(t, [1000, 106821]);
      const { deck } = dgVault(max => draws.shift() ?? max - 1);
      assert.equal(deck[6], value);
    }
    start += weight;
  }
  assert.equal(start, 106821000);
});

test('the deck stays fixed, a cartridge restores the shot and the gallery never gets doubled', () => {
  const original = dgVault(max => max - 1);
  const before = structuredClone(original);
  let state = original;
  for (const index of [10, 11, 0, 1, 2, 7, 8, 9]) state = dgShoot(state, index);
  assert.deepEqual(original, before);
  assert.equal(state.remaining, 0);
  assert.equal(state.bank, (1 + 4 + 1 + 2 + 3) * 8);
  assert.throws(() => dgShoot(state, 3));
  assert.throws(() => dgShoot(dgShoot(original, 1), 1));
  for (const pos of [-1, 12, 0.1, NaN, '0']) assert.throws(() => dgShoot(original, pos));
  const score = dgScore([0, 1, 2, 3].map(i => [i, i === 3 ? 4 : 11, 4, 4, 4, i]));
  assert.equal(dgReturnTenths(score, state), 893);
  assert.throws(() => dgReturnTenths(score, null));
  assert.throws(() => dgReturnTenths(score, original));
  assert.throws(() => dgReturnTenths(null, null));
  assert.throws(() => dgReturnTenths(dgStart('normal', zeros).score, state));
});
test('both entries can reach the same whole-round cap, even with paying shelves', () => {
  const max = bound => bound - 1;
  const { grid, score, vault } = dgStart('buy', max);
  assert.equal(grid, null);
  assert.equal(score, null);
  let state = vault;
  for (const i of [6, 0, 1, 7, 8, 9]) state = dgShoot(state, i);
  assert.equal(state.bank, 10032);
  assert.equal(dgReturnTenths(null, state), 100000);
  const tape = [0, ...digits(0, DG_MATCH_RADICES), 99, 0, 999];
  const normal = dgStart('normal', bound => tape.shift() ?? max(bound));
  assert.ok(normal.score.baseTenths > 0);
  assert.deepEqual(normal.vault, vault);
  assert.equal(dgReturnTenths(normal.score, state), 100000);
  assert.equal(DG_MAX_WIN / DG_BUY_COST, 100);
});

test('reject invalid entropy and modes, reproduce each generated board exactly', () => {
  for (const bad of [() => -1, () => NaN, () => 1.5, max => max]) {
    assert.throws(() => dgSpin(bad));
    assert.throws(() => dgVault(bad));
  }
  assert.throws(() => dgStart('invalid', zeros));
  const random = sampler(0x37188c42);
  for (let i = 0; i < 1000; i++) {
    const tape = [];
    const play = dgStart('normal', max => {
      const value = random(max);
      tape.push([max, value]);
      return value;
    });
    const copy = dgStart('normal', max => {
      const [limit, value] = tape.shift();
      assert.equal(limit, max);
      return value;
    });
    assert.equal(tape.length, 0);
    assert.deepEqual(play, copy);
    for (const edge of [0, 5]) assert.deepEqual(play.grid.map(row => row[edge]).sort(), [0, 1, 2, 3]);
    for (const row of play.grid) {
      assert.equal(row.length, 6);
      for (const id of [9, 10, 11]) assert.ok(row.filter(x => x === id).length <= 1);
    }
  }
});

test('all cents and fractional residue classes preserve expectation with one final settlement', () => {
  assert.equal(dgCost('normal'), 1);
  assert.equal(dgCost('buy'), 100);
  assert.equal(MIN_GAME_STAKE_CENTS, 10);
  assert.equal(MAX_GAME_STAKE_CENTS, 10_000);
  for (let cents = MIN_GAME_STAKE_CENTS; cents <= MAX_GAME_STAKE_CENTS; cents++) {
    const stake = BigInt(cents);
    for (const value of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 893, 100000]) {
      const { numerator, denominator } = dgAwardParts(stake, value);
      const award = exactAward(numerator, denominator);
      let total = 0n;
      for (let t = 0n; t < award.denominator; t++) total += precisionCredit(award, t);
      assert.equal(10n * total, award.denominator * stake * BigInt(value));
    }
  }
  assert.throws(() => dgAwardParts(0n, 5));
  for (const bad of [-1, 1.2, 100001, NaN]) assert.throws(() => dgAwardParts(10n, bad));
});

test('cross-check two full streams including adaptive vault choices', () => {
  for (const mode of ['normal', 'buy']) {
    const result = simulate(mode, 10000, 0x7d27b156);
    assert.ok(result.triggers > 0);
    assert.ok(result.profit > 0 && result.profit < result.hits);
  }
});
test('all bullet and dynamite tickets and every loot interval agree with the analytical model', () => {
  // Left layout, four match digits, group, right layout, zero safes, safe layout.
  const before = [0, 0, 0, 0, 0, 99, 0, 0, 0];
  const types = [0, 0, 0, 0];
  for (let d = 0; d < 10; d++) for (let b = 0; b < 8; b++) {
    const row = dgSpin(prefix([...before, d, b]))[0];
    types[2 * Number(row.includes(9)) + Number(row.includes(10))]++;
  }
  assert.deepEqual(types, [63, 9, 7, 1]);
  const counts = {};
  for (let i = 0; i < 100; i++) {
    const [row] = dgSpin(prefix([...before, 1, 1, i, i, i, i]));
    const id = row[1];
    assert.deepEqual(row.slice(1, 5), Array(4).fill(id));
    counts[id] = (counts[id] ?? 0) + 1;
  }
  assert.deepEqual(counts, { 4: 40, 14: 10, 12: 15, 5: 10, 6: 10, 8: 8, 13: 5, 7: 2 });
});
