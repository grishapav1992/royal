import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readMiraBar, startMiraBar } from '../src/shared/miraBarRound.ts';
import { MB_COLS } from '../src/shared/miraBarMath.ts';
import { cascadeRandom } from '../scripts/game-math/rtp-temple-cascade-model.mjs';
import { MIRA_BAR_EN } from '../games/mira-bar/en.ts';
import { hundredthsCents, miraBarStory, miraBarTimeline, tierOf } from '../games/mira-bar/story.ts';
import { EVENT_MOVES, FAREWELL_MOVE, SHOTS_OF, STAGE_MOVES, idleMove, nextLine } from '../games/mira-bar/mira.ts';
import { MIRA_BAR_LINES } from '../src/shared/miraBarLines.ts';
import { access } from 'node:fs/promises';

const cyrillic = /[А-Яа-яЁё]/;
const placeholders = text => [...text.matchAll(/\{(\d+)\}/g)].map(m => m[1]).sort().join(',');
const FILES = ['games/mira-bar/MiraBarGame.tsx', 'games/mira-bar/story.ts', 'games/mira-bar/mira.ts'];

test('«Бар Миры»: every Russian string of the module has an English translation', async () => {
  const missing = [];
  for (const file of FILES) {
    const source = (await readFile(file, 'utf8')).split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
    for (const [, literal] of source.matchAll(/'([^'\n]*)'/g)) if (cyrillic.test(literal) && !Object.hasOwn(MIRA_BAR_EN, literal)) missing.push(literal);
    for (const [, template] of source.matchAll(/tr`([^`]*)`/g)) {
      let index = 0;
      const key = template.replace(/\$\{[^}]*\}/g, () => `{${index++}}`);
      if (!Object.hasOwn(MIRA_BAR_EN, key)) missing.push(key);
    }
  }
  assert.deepEqual(missing, []);
});

test('«Бар Миры»: translations keep their placeholders and contain no Russian text or em dash', async () => {
  for (const [key, value] of Object.entries(MIRA_BAR_EN)) {
    assert.equal(placeholders(value), placeholders(key), key);
    assert.equal(cyrillic.test(value), false, key);
    assert.equal(value.includes('—'), false, key);
  }
  for (const file of [...FILES, 'games/mira-bar/en.ts', 'games/mira-bar/mira-bar.css', 'games/mira-bar/README.md'])
    assert.equal((await readFile(file, 'utf8')).includes('—'), false, file);
});

// Rounds from independent seeds, with enough bonuses to cover the shift.
function rounds(count, seed, bonuses = 0) {
  const random = cascadeRandom(seed), out = [];
  let found = 0;
  for (let i = 0; out.length < count || found < bonuses; i++) {
    const stakeUnits = String([10, 20, 50, 100, 137, 5000][i % 6]);
    const result = startMiraBar({}, stakeUnits, random);
    const isBonus = result.play.bonus !== null;
    if (out.length < count || (isBonus && found < bonuses)) { out.push(result); if (isBonus) found++; }
  }
  return out;
}

test('story: the step replay reproduces the server round and its credit exactly', () => {
  for (const result of rounds(600, 8121, 25)) {
    const story = miraBarStory(result.round);
    assert.equal(story.totalHundredths, result.play.totalHundredths);
    assert.equal(story.creditUnits, result.baseCreditUnits);
    assert.deepEqual(story.base.grid, result.play.base.grid);
    if (result.play.bonus) {
      assert.equal(story.steps.length, result.play.bonus.spinsPlayed);
      assert.deepEqual(story.steps.at(-1).after, result.play.bonus);
      for (const step of story.steps) for (const [i, order] of step.poured.entries()) {
        assert.deepEqual(order.symbols, step.before.orders[i].symbols);
        assert.ok(order.have.every((h, k) => h >= step.before.orders[i].have[k] && h <= order.need[k]));
      }
    } else assert.equal(story.steps.length, 0);
  }
});

test('story: a stored version 1 round still replays for display with version 1 reels and prizes', () => {
  const random = cascadeRandom(3131), prize = { simple: 200, medium: 500, signature: 2000 };
  let shown = 0, orders = 0;
  for (let i = 0; shown < 400 || orders < 3; i++) {
    assert.ok(i < 20000, 'the sample must include version 1 orders');
    const result = readMiraBar({ version: 1, stakeUnits: String([10, 37, 100][i % 3]), draws: [] }, random);
    const story = miraBarStory(result.round), frames = miraBarTimeline(story);
    assert.equal(story.rules, 1);
    assert.equal(story.totalHundredths, result.play.totalHundredths);
    assert.equal(story.creditUnits, result.baseCreditUnits);
    assert.equal(frames.at(-1).hundredths, story.totalHundredths);
    for (const frame of frames) if (frame.banner?.kind === 'orders') for (const done of frame.banner.done) {
      assert.ok([1, 2, 3, 5].some(mult => done.hundredths === prize[done.tier] * mult), 'version 1 order prize');
      orders++;
    }
    shown++;
  }
  // The same draws are never shown under the other rules: the record keeps its version.
  const [v2] = rounds(1, 77);
  assert.equal(miraBarStory(v2.round).rules, 2);
});

test('story: a changed or shortened record is refused', () => {
  const [result] = rounds(1, 515, 1).filter(r => r.play.bonus);
  const draws = [...result.round.draws];
  assert.throws(() => miraBarStory({ ...result.round, draws: draws.slice(0, -1) }));
  assert.throws(() => miraBarStory({ ...result.round, draws: [...draws, 0] }));
  assert.throws(() => miraBarStory({ ...result.round, stakeUnits: '7' }));
});

test('timeline: frames end on the settled picture and the running amount never passes the credit', () => {
  for (const result of rounds(300, 4242, 20)) {
    const story = miraBarStory(result.round), frames = miraBarTimeline(story);
    const last = frames.at(-1);
    assert.equal(last.hundredths, story.totalHundredths);
    assert.equal(last.landed, MB_COLS);
    assert.equal(hundredthsCents(story.stakeUnits, last.hundredths), result.baseCreditUnits);
    let previous = 0;
    for (const frame of frames) {
      assert.ok(frame.ms >= 0 && frame.landed >= 0 && frame.landed <= MB_COLS);
      assert.ok(frame.hundredths >= previous, 'running amount only grows');
      previous = frame.hundredths;
      assert.ok(BigInt(hundredthsCents(story.stakeUnits, frame.hundredths)) <= BigInt(result.baseCreditUnits));
      // A rolling reel never shows highlights; stopped reels show only confirmed symbols.
      if (frame.landed < MB_COLS) assert.equal(frame.wins.length, 0);
    }
    const stages = frames.filter(f => f.event === 'stage').map(f => f.meter.stage);
    assert.deepEqual(stages, [...stages].sort((a, b) => a - b));
    if (story.bonusStart) {
      assert.equal(frames.filter(f => f.event === 'bonus').length, 1);
      assert.equal(last.event, 'end');
      assert.equal(stages.length, story.steps.at(-1).after.stage);
    } else assert.ok(frames.every(f => f.mode === 'base' && !f.meter));
  }
});

test('tiers compare the credit with the price of the round', () => {
  assert.equal(tierOf('10', '0'), 'none');
  assert.equal(tierOf('10', '9'), 'partial');
  assert.equal(tierOf('10', '10'), 'win');
  assert.equal(tierOf('10', '100'), 'big');
  assert.equal(tierOf('10', '500'), 'huge');
});

test('Mira: every frame of every outfit has its picture and every action uses frames of its outfit', async () => {
  for (const [outfit, shots] of Object.entries(SHOTS_OF)) for (const shot of shots) await access(`public/assets/mira-bar/frames/${outfit}-${shot}.webp`);
  const everywhere = Object.values(EVENT_MOVES);
  for (const outfit of Object.keys(SHOTS_OF)) {
    // idleMove picks at random: draw enough times to meet every idle action of the outfit.
    const idle = Array.from({ length: 400 }, () => idleMove(outfit));
    for (const move of [...everywhere, ...idle]) for (const beat of move) assert.ok(SHOTS_OF[beat.outfit ?? outfit].includes(beat.shot), `${outfit}: ${beat.shot}`);
  }
  for (const beat of FAREWELL_MOVE) assert.ok(beat.outfit === 'lingerie' && SHOTS_OF.lingerie.includes(beat.shot), `farewell: ${beat.shot}`);
  STAGE_MOVES.forEach((move, stage) => {
    for (const beat of move) assert.ok(beat.outfit && SHOTS_OF[beat.outfit].includes(beat.shot), `stage ${stage}: ${beat.shot}`);
    if (move.length) assert.equal(move.at(-1).outfit, ['dress', 'noapron', 'lowered', 'lingerie'][stage], `stage ${stage} ends in its outfit`);
  });
});

test('binding: a round whose last fractional cent was credited by the precision receipt stays playable', async () => {
  const { createMiraBarServices } = await import('../games/mira-bar/wallet-binding.ts');
  const { miraBarExpansionView } = await import('../src/shared/miraBarTransport.ts');
  const { expansionExactAward, makeRoundPrecision } = await import('../src/shared/roundPrecision.ts');
  const random = cascadeRandom(4417);
  const services = session => {
    const client = { accountId: 'a', sessions: [session], wallet: { balance: 10 }, busy: false, loading: false, pending: null, error: '', addEventListener() {}, removeEventListener() {} };
    const wallet = { accountId: 'a', busy: false, pending: null, wallet: { balance: 10 }, hasExternalBusy: () => false };
    return createMiraBarServices({ manualStakes: 1, expansionClient: client, demoWallet: wallet, walletCoins: value => String(value) });
  };
  let checked = 0;
  // Version 2 rounds and accepted version 1 rounds alike.
  for (let i = 0; checked < 6 && i < 5000; i++) {
    const rules = checked < 3 ? 2 : 1;
    const result = rules === 2 ? startMiraBar({}, '10', random) : readMiraBar({ version: 1, stakeUnits: '10', draws: [] }, random);
    const base = { gameId: 'studio-mira-bar', id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, rulesVersion: rules, spentUnits: '10', stakeUnits: '10', state: 'settled', returnedUnits: result.baseCreditUnits, view: miraBarExpansionView(result) };
    const award = expansionExactAward(base);
    if (award.numerator % award.denominator === 0n) continue;
    // Ticket 0 is below the remainder, so the receipt credits one cent more than the base credit.
    const precision = makeRoundPrecision(award, base.returnedUnits, () => 0);
    assert.equal(BigInt(precision.creditedUnits), BigInt(base.returnedUnits) + 1n);
    const read = services({ ...base, returnedUnits: precision.creditedUnits, precision }).read();
    assert.equal(read.status, 'ready');
    assert.equal(read.round.returnedUnits, precision.creditedUnits);
    assert.equal(read.round.story.rules, rules);
    // A session whose version does not match its record is refused.
    assert.equal(services({ ...base, rulesVersion: 3 - rules, returnedUnits: precision.creditedUnits, precision }).read().status, 'unsupported');
    // A receipt that does not match its award is still refused.
    const forged = services({ ...base, returnedUnits: String(BigInt(precision.creditedUnits) + 1n), precision: { ...precision, creditedUnits: String(BigInt(precision.creditedUnits) + 1n) } }).read();
    assert.equal(forged.status, 'unsupported');
    checked++;
  }
  assert.equal(checked, 6);
});

test('prepared lines come as a deck: all of a kind before any repeats, never the same line twice in a row', () => {
  const kinds = Object.keys(MIRA_BAR_LINES);
  for (const kind of kinds) {
    const size = MIRA_BAR_LINES[kind].length;
    const said = Array.from({ length: size * 5 }, () => nextLine(kind));
    for (let deck = 0; deck < 5; deck++) assert.equal(new Set(said.slice(deck * size, deck * size + size)).size, size, kind);
    if (size > 1) for (let i = 1; i < said.length; i++) assert.notEqual(said[i], said[i - 1], kind);
    for (const text of said) assert.ok(MIRA_BAR_EN[text], `English for ${text}`);
  }
  for (const kind of ['dry', 'win', 'order', 'greeting', 'bonus', 'end', 'big']) assert.ok(MIRA_BAR_LINES[kind].length >= 4, kind);
});
