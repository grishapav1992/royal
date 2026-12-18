import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { startThunder } from '../src/shared/thunderHallRound.ts';
import { TH_CAP_MILLI } from '../src/shared/thunderHallMath.ts';
import { cascadeRandom } from '../scripts/game-math/rtp-temple-cascade-model.mjs';
import { THUNDER_EN } from '../games/thunder-hall/en.ts';
import { thunderStory } from '../games/thunder-hall/story.ts';

const cyrillic = /[А-Яа-яЁё]/;
const placeholders = text => [...text.matchAll(/\{(\d+)\}/g)].map(m => m[1]).sort().join(',');
const FILES = ['games/thunder-hall/ThunderHallGame.tsx', 'games/thunder-hall/stage.ts', 'games/thunder-hall/story.ts', 'games/thunder-hall/entry.ts'];

test('«Чертог грома»: every Russian string of the module has an English translation', async () => {
  const missing = [];
  for (const file of FILES) {
    const source = (await readFile(file, 'utf8')).split('\n').filter(line => !line.trim().startsWith('//') && !line.trim().startsWith('*') && !line.trim().startsWith('/**')).join('\n');
    for (const [, literal] of source.matchAll(/'([^'\n]*)'/g)) if (cyrillic.test(literal) && !Object.hasOwn(THUNDER_EN, literal)) missing.push(literal);
    for (const [, template] of source.matchAll(/tr`([^`]*)`/g)) {
      let index = 0;
      const key = template.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, () => `{${index++}}`);
      if (!Object.hasOwn(THUNDER_EN, key)) missing.push(key);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

test('«Чертог грома»: translations keep their placeholders and contain no Russian text or em dash', async () => {
  for (const [key, value] of Object.entries(THUNDER_EN)) {
    assert.equal(placeholders(value), placeholders(key), key);
    assert.equal(cyrillic.test(value), false, key);
    assert.equal(value.includes('\u2014'), false, key);
  }
  for (const file of [...FILES, 'games/thunder-hall/en.ts', 'games/thunder-hall/thunder-hall.css', 'games/thunder-hall/README.md', 'games/thunder-hall/thor.ts', 'games/thunder-hall/sound.ts'])
    assert.equal((await readFile(file, 'utf8')).includes('\u2014'), false, file);
});

test('story: the spin-by-spin replay reproduces the server round, its bonus and its credit', () => {
  const random = cascadeRandom(20261209);
  let bonuses = 0, retriggers = 0, capped = 0;
  for (let i = 0; i < 1500; i++) {
    const mode = ['normal', 'double', 'buy'][i % 3], stakeUnits = String([10, 13, 37, 100, 5000][i % 5]);
    const result = startThunder({ thunderHall: { mode } }, stakeUnits, random), story = thunderStory(result.round);
    assert.equal(story.totalMilli, result.play.totalMilli);
    assert.equal(story.baseCreditUnits, result.baseCreditUnits);
    assert.equal(story.priceUnits, result.round.priceUnits);
    assert.equal(story.spins.length, result.play.spins.length);
    let total = 0;
    for (const [index, s] of story.spins.entries()) {
      assert.deepEqual(s.spin, result.play.spins[index]);
      assert.equal(s.free, mode === 'buy' || index > 0);
      total = Math.min(TH_CAP_MILLI, total + s.milli);
      assert.equal(s.totalAfter, total);
      if (s.free) {
        assert(s.multiplierAfter >= s.multiplierBefore);
        assert.equal(s.multiplierAfter - s.multiplierBefore, s.spin.tumbleMilli ? s.spin.orbSum : 0);
        if (s.extraSpins) retriggers++;
      }
    }
    if (story.spins.some(s => s.free)) {
      bonuses++;
      const last = story.spins.at(-1);
      assert(story.capped || last.playedAfter === last.awardedAfter, 'A bonus ends only when its spins are used or the cap is reached');
    }
    if (story.capped) capped++;
  }
  assert(bonuses > 500 && retriggers > 0, `bonuses ${bonuses}, retriggers ${retriggers}, capped ${capped}`);
});

test('story: a changed draw is refused instead of being shown', () => {
  const result = startThunder({ thunderHall: { mode: 'normal' } }, '10', cascadeRandom(77));
  const draws = [...result.round.draws];
  draws.push(0);
  assert.throws(() => thunderStory({ ...result.round, draws }));
});
