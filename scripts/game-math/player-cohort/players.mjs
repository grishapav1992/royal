import { createHash } from 'node:crypto';
import { crash, fullCost, games, minimum, modes, options, plinko, release, risks, rows, slots } from './catalogue.mjs';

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
export function stream(key) {
  let index = 0;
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

function player(seed, id, style, depositCents) {
  const key = seed + '/' + id;
  const { int, pick, shuffle, chance } = stream(key);
  const s = styles[style];
  const vary = v => Math.round(v * int(75, 125) / 100);
  const stakes = {};
  for (const kind of ['slots', 'crash', 'plinko']) {
    stakes[kind] = {
      baseBps: vary(s.rate), winPct: vary(s.win), lossPct: vary(s.loss),
      input: chance(55) ? 'presets' : 'manual',
    };
  }
  const route = shuffle(Object.keys(slots));
  const first = shuffle([route.shift(), crash, plinko]);
  const riskIndex = () => chance(70) ? s.risk : int(0, 2);
  const targetRanges = [[110, 149], [150, 299], [300, 1500]];
  const preferred = {};
  for (const [game, groups] of Object.entries(modes)) {
    if (groups.ordinary.length > 1 || groups.buy.length || groups.boost.length) {
      preferred[game] = Object.fromEntries(Object.entries(groups)
        .filter(([, values]) => values.length).map(([type, values]) => [type, pick(values)]));
    }
  }
  const weights = { slots: int(35, 75), crash: int(10, 40), plinko: int(10, 40) };
  if (style === 'bonus') weights.slots += 100;
  else weights[pick(Object.keys(weights))] += 40;
  return {
    id, key, style, depositCents, stakes,
    maxLossCents: Math.floor(depositCents * Math.min(100, s.limit + int(-5, 5)) / 100),
    targetProfitCents: Math.ceil(depositCents * vary(s.goal) / 100),
    roundLimit: vary(s.rounds),
    route: [...first, ...route], weights, switchPct: Math.min(100, vary(s.change)),
    slots: {
      favorite: pick(Object.keys(slots)), buyPct: vary(s.buy), boostPct: vary(s.boost),
      maxExtraCostPct: style === 'bonus' ? int(40, 65) : int(10, 35),
      preferred,
    },
    crash: { targetX100: int(...targetRanges[riskIndex()]), variationPct: style === 'fixed' ? 0 : int(5, 28) },
    plinko: { rows, risk: risks[riskIndex()], explorePct: style === 'explorer' ? 65 : int(0, 25) },
  };
}

// Give explorers one deliberate first visit each. Match expensive options first.
// The other nine styles freely sample modes. No draw or payout is used to assign coverage.
function assignExplorers(players) {
  const available = players.filter(p => p.style === 'explorer');
  const visits = Object.entries(options).filter(([, choices]) => choices.length > 1)
    .flatMap(([game, choices]) => choices.map(choice => ({ game, choice, cost: fullCost(game, choice, minimum) })));
  for (const { game, choice, cost } of visits.sort((a, b) => b.cost - a.cost)) {
    const index = available.findIndex(p =>
      cost <= p.maxLossCents - (p.route.length - 1) * minimum &&
      cost <= Math.floor(p.depositCents * p.slots.maxExtraCostPct / 100));
    if (index < 0) throw Error('Cannot assign an affordable visit for ' + game + ' ' + choice);
    const [p] = available.splice(index, 1);
    p.slots.testVisit = { game, choice };
    const firstSlot = p.route.findIndex(id => Object.hasOwn(slots, id));
    const i = p.route.indexOf(game);
    [p.route[firstSlot], p.route[i]] = [game, p.route[firstSlot]];
  }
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
  assignExplorers(players);
  return {
    version: 1, seed, release, unit: 'simulated USD cents', stage: 'profiles-only', games,
    styles: Object.fromEntries(Object.entries(styles).map(([id, s]) => [id, s.name])),
    players,
  };
}
