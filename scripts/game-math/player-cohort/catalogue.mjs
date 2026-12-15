// This module quotes choices only. It never imports wallet services or draws results.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROYAL_COLLECTION_GAMES } from '../../../src/shared/arcadeCatalog.ts';
import { MIN_GAME_STAKE_CENTS, gameStakeMaximum, validGameStake } from '../../../src/shared/gameStakes.ts';
import { VOLCANIC_RISKS, VOLCANIC_ROWS } from '../../../src/ui/volcanicPlinkoModel.ts';
import { FLAG_GAME, FLAG_MODES } from '../../../src/shared/flagBattle.ts';
import { caribbeanInitialCost } from '../../../src/shared/caribbeanTreasures.ts';
import { caramelCost } from '../../../src/shared/caramelCarnival.ts';
import { luelonSlotInitialCost } from '../../../src/shared/luelonSlots.ts';
import { thunderPrice } from '../../../src/shared/thunderHallRound.ts';
import { heatwavePrice } from '../../../src/shared/heatwaveRound.ts';

export const release = 'promo-codes-20261214-v1';
export const crash = 'github-crash';
export const plinko = 'royal-plinko';
export const roulette = 'royal-roulette';
export const flags = FLAG_GAME;
export const flagModes = FLAG_MODES.map(m => m.id);
export const rouletteBets = ['red', 'black', 'even', 'odd', 'number'];
export const risks = VOLCANIC_RISKS;
export const rows = VOLCANIC_ROWS;
export const slots = {
  'studio-thunder-hall': 'Чертог грома',
  'studio-mira-bar': 'Бар Миры',
  'studio-heatwave': 'HEATWAVE',
  'panda-dragon-preview': 'Путь дракона',
  'studio-cosmic-escape': 'Cosmic Escape',
  'studio-caramel-carnival': 'Caramel Carnival',
  'studio-velvet-reign': 'Velvet Reign',
  'studio-last-convoy': 'Последний конвой',
  'studio-nitro-run': 'Nitro Run',
  'studio-afterglow': 'GIRLHUB',
  'studio-meme-overload': 'MEME OVERLOAD',
  'studio-dracona': 'Дракона',
  'studio-neopolis': 'Стражи Неополиса',
  'studio-forest-heart': 'Сердце леса',
  'studio-caribbean-treasures': 'Карибские сокровища',
  'studio-flooded-temple': 'Затопленный храм',
  'studio-wild-nudge': 'Star Spin',
};
export const games = { ...slots, [crash]: 'LAST EXIT', [roulette]: 'Рулетка', [flags]: 'Флажочки', [plinko]: 'Plinko' };
const otherGenres = { [crash]: 'crash', [roulette]: 'roulette', [flags]: 'flags', [plinko]: 'plinko' };
export const genre = id => otherGenres[id] ?? 'slots';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const record = '../../../deployment/releases/' + release + '/';
const { activeBefore } = read(record + 'scope.json');
const { catalogue } = read(record + 'verification.json');
const { stakePolicies } = read('../rtp-policy.json');
assert.deepEqual(catalogue, { activeGamesBefore: activeBefore.length, activeGamesAfter: activeBefore.length,
  addedGames: [], restoredGames: [] });
assert.deepEqual([...ROYAL_COLLECTION_GAMES].sort(), [...activeBefore].sort(), 'Review the active catalogue');
assert.deepEqual(activeBefore.filter(id => !['original-cr-vs-leo', 'original-jackie-chan'].includes(id)).sort(),
  Object.keys(games).sort(), 'Review the requested games');
assert.deepEqual(flagModes, stakePolicies[flags].choices);
assert.equal(stakePolicies[roulette].kind, 'roulette');

export const options = Object.fromEntries(Object.keys(slots).map(id => [id, stakePolicies[id].choices]));
for (const risk of risks) assert(stakePolicies[plinko].choices.includes(rows + ':' + risk));
export const boosts = ['double', 'hot', 'booster', 'hyper'];
export const purchases = ['buy', 'bank', 'heist', 'festival', 'spotlight', 'super-encore',
  'cosmic-chaos', 'ufo-invasion', 'deep-echo', 'buy-raid', 'buy-flagship'];

// Choice strings match scripts/game-math/stake-runtime.mjs, including later decisions.
export function modeOf(game, choice) {
  switch (game) {
    case 'studio-heatwave': return choice.split(':')[0];
    case 'studio-caribbean-treasures': return choice.includes('-buy-') ? choice.split('-').slice(2).join('-') : 'normal';
    case 'studio-neopolis':
    case 'studio-forest-heart':
    case 'panda-dragon-preview': return 'normal';
    default: return choice;
  }
}

export const modes = Object.fromEntries(Object.entries(options).map(([id, choices]) => {
  const groups = { ordinary: [], boost: [], buy: [] };
  for (const choice of choices) {
    const mode = modeOf(id, choice);
    if (mode === 'normal') groups.ordinary.push(choice);
    else if (boosts.includes(mode)) groups.boost.push(choice);
    else if (purchases.includes(mode)) groups.buy.push(choice);
    else throw Error('Unclassified option ' + id + ' ' + choice);
  }
  assert(groups.ordinary.length);
  return [id, groups];
}));

export function fullCost(game, choice, cents) {
  const stake = String(cents);
  assert(Object.hasOwn(games, game) && Number.isSafeInteger(cents) && validGameStake(stake, gameStakeMaximum(game)));
  if (game === roulette || game === flags) {
    assert((game === roulette ? rouletteBets : flagModes).includes(choice));
    return cents;
  }
  if (game === crash) {
    assert.equal(choice, 'all-server-cashout-times');
    return cents;
  }
  if (game === plinko) {
    assert(risks.some(risk => choice === rows + ':' + risk));
    return cents;
  }
  assert(options[game].includes(choice));
  const mode = modeOf(game, choice);
  switch (game) {
    case 'studio-heatwave': return Number(heatwavePrice(mode, stake));
    case 'studio-thunder-hall': return Number(thunderPrice(mode, stake));
    case 'studio-caribbean-treasures':
      return Number(caribbeanInitialCost({ lines: Number(choice.split('-')[1]), mode, stakeBasis: 'total' }, stake));
    case 'studio-caramel-carnival': return cents * caramelCost({ caramel: { mode } });
    case 'studio-cosmic-escape':
    case 'studio-velvet-reign': return cents * luelonSlotInitialCost(game, { luelon: { mode } });
    default: return cents;
  }
}

export const minimum = MIN_GAME_STAKE_CENTS;
