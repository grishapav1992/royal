import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {GAME_MODULES, gameModuleContract} from '../src/modules/GameModuleCatalog';
import {ROYAL_PLATFORM_GAMES} from '../src/shared/arcadeCatalog';
import {ACTIVE_CARD_GAME_IDS} from '../src/shared/cardTables';
import {ACTIVITIES} from '../src/shared/activities';
import {activityHall} from '../src/shared/world';
import {closedStart} from '../server/catalogAccess';

// Owner-approved IDs. Removing any one requires explicit approval.
const casino = [
  'studio-thunder-hall',
  'studio-mira-bar',
  'panda-dragon-preview',
  'studio-heatwave',
  'studio-cosmic-escape',
  'studio-caramel-carnival',
  'studio-velvet-reign',
  'studio-last-convoy',
  'studio-nitro-run',
  'studio-afterglow',
  'studio-meme-overload',
  'studio-dracona',
  'studio-neopolis',
  'studio-forest-heart',
  'github-crash',
  'royal-plinko',
  'original-cr-vs-leo',
  'original-jackie-chan',
  'studio-caribbean-treasures',
  'studio-flooded-temple',
  'royal-roulette',
  'flag-battle',
  'studio-wild-nudge',
];
const cards = [
  'durak',
  'transfer-durak',
  'crazy-eights',
  'variant-blackjack-target',
  'variant-triple-poker',
  'variant-duel',
  'variant-war',
];
const versus = [
  'tsu-e-fa',
  'mortal-kombat',
  'hockey',
  'chess',
  'pool',
];

test('all 35 approved games have unique packages and their own floor', async () => {
  const ids = [...casino, ...cards, ...versus];
  assert.equal(new Set(ids).size, 35);
  assert.deepEqual(GAME_MODULES.map(game => game.gameId).sort(), ids.sort());
  const packages = (await readdir('games', {withFileTypes: true})).filter(d => d.isDirectory()).map(d => d.name);
  assert.deepEqual(packages.sort(), GAME_MODULES.map(game => game.slug).sort());
  assert.deepEqual([...ROYAL_PLATFORM_GAMES].sort(), [...casino].sort());
  assert.deepEqual([...ACTIVE_CARD_GAME_IDS].sort(), cards.slice(3).sort());
  assert.deepEqual(Object.keys(ACTIVITIES).filter(id=>id!=='piano').sort(), [...cards.slice(0,3),...versus].sort());
  for (const id of cards.slice(0,3)) assert.equal(activityHall(id), 'github');
  for (const id of versus) assert.equal(activityHall(id), 'tables');
  for (const gameId of [...casino,...ACTIVE_CARD_GAME_IDS]) {
    const instant = ['royal-roulette','royal-plinko'].includes(gameId);
    assert.equal(closedStart(instant ? '/operations' : '/expansion',
      instant ? {kind:'play',gameId} : {action:'start',gameId}), false, gameId);
  }
});

test('removed packages have no launch or stake path, saved continuations are separate', () => {
  for (const gameId of ['royal-coins','royal-fruits','royal-wheel','royal-flight','flag-tote','studio-orbit','github-hilo','unknown']) {
    assert.equal(gameModuleContract(gameId), undefined);
    assert.equal(closedStart('/operations',{kind:'play',gameId}), true);
    assert.equal(closedStart('/expansion',{action:'start',gameId}), true);
  }
  assert.equal(closedStart('/operations',{kind:'spin'}), true);
  assert.equal(closedStart('/operations',{kind:'deposit'}), false);
  for(const path of ['/flight','/mines','/casino-sessions']) {
    assert.equal(closedStart(path,{action:'start'}), true);
    assert.equal(closedStart(path,{action:'move'}), false);
  }
});
