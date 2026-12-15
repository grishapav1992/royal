import { createHash } from 'node:crypto';
import { flagCountries } from '../../../src/shared/flagBattle.ts';
import { crash, flagModes, flags, games, modes, plinko, release, risks, roulette, rouletteBets, rows } from './catalogue.mjs';

export const defaultSeed = 'royal-players-v1';
export const styles = {
  careful:    { name: 'Осторожный',        rate: 45,  win:  5, loss: -20, buy:  1, boost:  5, risk: 0, change: 12, limit: 45, goal: 20, rounds: 300 },
  fixed:      { name: 'Фиксированная ставка', rate: 90, win:  0, loss:   0, buy:  0, boost:  0, risk: 1, change: 15, limit: 70, goal: 65, rounds: 350 },
  balanced:   { name: 'Умеренный',         rate: 120, win: 10, loss: -10, buy:  4, boost: 10, risk: 1, change: 25, limit: 65, goal: 45, rounds: 220 },
  impulsive:  { name: 'Импульсивный',      rate: 410, win: 60, loss:  25, buy: 16, boost: 20, risk: 2, change: 55, limit: 95, goal: 90, rounds: 100 },
  streak:     { name: 'На удачной серии',   rate: 125, win: 75, loss: -15, buy:  5, boost: 12, risk: 1, change: 18, limit: 65, goal: 80, rounds: 240 },
  recovery:   { name: 'Отыгрывается',      rate: 160, win:-15, loss:  60, buy:  4, boost: 10, risk: 1, change: 10, limit: 95, goal: 30, rounds: 180 },
  bonus:      { name: 'Любитель бонусов',  rate:  80, win: 20, loss:  -5, buy: 38, boost: 25, risk: 1, change: 35, limit: 85, goal: 85, rounds: 175 },
  explorer:   { name: 'Исследователь',     rate: 100, win: 10, loss:  -5, buy: 10, boost: 22, risk: 1, change: 90, limit: 70, goal: 55, rounds: 400 },
  highRisk:   { name: 'Высокий риск',      rate: 530, win: 35, loss:  10, buy: 11, boost: 25, risk: 2, change: 25, limit:100, goal:180, rounds: 125 },
  lockProfit: { name: 'Фиксирует прибыль', rate: 190, win:-30, loss: -10, buy:  2, boost:  6, risk: 0, change: 28, limit: 55, goal: 12, rounds: 110 },
};

// Synthetic design, not an estimate of real player frequencies. Upper bounds are exclusive.
// Each style gets the same number of players from each deposit band.
export const bands = [[500, 2000, 20], [2000, 5000, 30], [5000, 10000, 25],
  [10000, 25000, 15], [25000, 100001, 10]];

// Independent streams for player attributes and each decision. Never use these for game outcomes.
export function stream(key, index = 0) {
  const int = (min, max) => {
    const n = createHash('sha256').update(JSON.stringify([key, index++])).digest().readUIntBE(0, 6);
    return min + Math.floor(n / 2 ** 48 * (max - min + 1));
  };
  const pick = list => list[int(0, list.length - 1)];
  const shuffle = values => {
    const items = [...values];
    for (let i = items.length - 1; i > 0; i--) {
      const j = int(0, i);
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  };
  return { int, pick, shuffle, chance: percent => int(1, 100) <= percent };
}

// Starting headcounts are scenario inputs. The same weights drive secondary preferences.
export const starts = {
  'studio-thunder-hall': 90, 'studio-mira-bar': 80, 'studio-heatwave': 70, 'studio-caribbean-treasures': 60,
  'studio-wild-nudge': 50, 'studio-cosmic-escape': 42, 'studio-velvet-reign': 39, 'studio-caramel-carnival': 35,
  'panda-dragon-preview': 33, 'studio-forest-heart': 30, 'studio-neopolis': 27, 'studio-afterglow': 23,
  'studio-nitro-run': 19, 'studio-meme-overload': 17, 'studio-last-convoy': 14,
  'studio-flooded-temple': 12, 'studio-dracona': 9,
  [crash]: 180, [roulette]: 100, [flags]: 60, [plinko]: 10,
};

function stakeProfile(s, random) {
  const vary = v => Math.round(v * random.int(75, 125) / 100);
  return { baseBps: vary(s.rate), winPct: vary(s.win), lossPct: vary(s.loss),
    input: random.chance(55) ? 'presets' : 'manual' };
}

function player(seed, id, style, depositCents) {
  const key = seed + '/' + id;
  const s = styles[style];
  // Retain the v1 draw positions, including gaps left by the removed compulsory tour,
  // old genre weights and uniform favorite. New attributes have their own stream.
  const base = stream(key);
  const preferred = {};
  const prefs = stream(key, 30);
  for (const [game, groups] of Object.entries(modes)) {
    if (groups.ordinary.length > 1 || groups.buy.length || groups.boost.length) {
      preferred[game] = Object.fromEntries(Object.entries(groups)
        .filter(([, values]) => values.length).map(([type, values]) => [type, prefs.pick(values)]));
    }
  }
  const limits = stream(key, style === 'bonus' ? 51 : 52);
  const { int, chance } = stream(key, style === 'bonus' ? 56 : 57);
  const riskIndex = () => chance(70) ? s.risk : int(0, 2);
  const targetRanges = [[110, 149], [150, 299], [300, 1500]];
  const vary = v => Math.round(v * int(75, 125) / 100);
  const extra = stream([key, 'tables']);
  const mode = extra.chance(65) ? flagModes[s.risk] : extra.pick(flagModes);
  const bet = extra.chance([8, 24, 55][s.risk]) ? 'number' : extra.pick(rouletteBets.slice(0, 4));
  return {
    id, key, style, depositCents,
    stakes: {
      slots: stakeProfile(s, base), crash: stakeProfile(s, base), plinko: stakeProfile(s, base),
      roulette: stakeProfile(s, extra), flags: stakeProfile(s, extra),
    },
    maxLossCents: Math.floor(depositCents * Math.min(100, s.limit + limits.int(-5, 5)) / 100),
    targetProfitCents: Math.ceil(depositCents * Math.round(s.goal * limits.int(75, 125) / 100) / 100),
    roundLimit: Math.round(s.rounds * limits.int(75, 125) / 100),
    slots: {
      buyPct: vary(s.buy), boostPct: vary(s.boost),
      maxExtraCostPct: style === 'bonus' ? int(40, 65) : int(10, 35),
      preferred,
    },
    crash: { targetX100: int(...targetRanges[riskIndex()]), variationPct: style === 'fixed' ? 0 : int(5, 28) },
    plinko: { rows, risk: risks[riskIndex()], explorePct: style === 'explorer' ? 65 : int(0, 25) },
    roulette: { bet, number: extra.int(0, 36), explorePct: extra.int(15, 60) },
    flags: { mode, country: extra.pick(flagCountries(mode)).id, explorePct: extra.int(15, 60) },
  };
}

function assignGames(players, seed) {
  const { shuffle } = stream([seed, 'popularity']);
  const deck = Object.entries(starts).flatMap(([game, count]) => Array(count).fill(game));
  const favorites = shuffle(deck);
  // Only 30 other players can visit Plinko. Longer sessions must not eventually
  // send the entire cohort through an otherwise rare game.
  const visitors = new Set(shuffle(players.filter((_, i) => favorites[i] !== plinko)).slice(0, 30));
  players.forEach((p, i) => {
    const random = stream([p.key, 'preferences']);
    const favorite = favorites[i];
    const pool = [favorite];
    if (visitors.has(p)) pool.push(plinko);
    const count = p.style === 'explorer' ? random.int(6, 9)
      : ['careful', 'fixed', 'recovery'].includes(p.style) ? random.int(2, 3) : random.int(3, 5);
    while (pool.length < count) {
      const next = random.pick(deck);
      if (next !== plinko && !pool.includes(next)) pool.push(next);
    }
    const change = styles[p.style].change;
    p.rotation = {
      favorite, pool,
      switchPct: Math.round(change * random.int(40, 65) / 100),
      minStay: change >= 50 ? 1 : random.int(2, 4),
      maxStay: change >= 50 ? random.int(5, 10) : random.int(12, 28),
    };
  });
}

export function createCohort(seed = defaultSeed) {
  const { shuffle, int } = stream([seed, 'deposits']);
  const roster = [];
  for (const [lo, hi, perStyle] of bands) {
    const stylesInBand = shuffle(Object.keys(styles).flatMap(style => Array(perStyle).fill(style)));
    // One random cent from each non-overlapping interval keeps all balances distinct.
    const edge = i => lo + Math.floor((hi - lo) * i / stylesInBand.length);
    stylesInBand.forEach((style, i) => roster.push([style, int(edge(i), edge(i + 1) - 1)]));
  }
  const players = shuffle(roster).map(([style, deposit], i) =>
    player(seed, 'BOT-' + String(i + 1).padStart(4, '0'), style, deposit));
  assignGames(players, seed);
  return {
    version: 2, seed, release, unit: 'simulated USD cents', stage: 'profiles-only', games, starts,
    styles: Object.fromEntries(Object.entries(styles).map(([id, s]) => [id, s.name])),
    players,
  };
}
