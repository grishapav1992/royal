// Бар Миры (studio-mira-bar): original Royal bartender slot, rules versions 1 and 2.
// New rounds use version 2; version 1 stays here unchanged so that every accepted
// version 1 round is still validated, settled and replayed under its own rules.
// Version 2 differs in two tables only: a third bell on base reels 1, 3 and 5, and
// smaller order prizes (the bonus comes about twice as often and pays about half).
// Pure rules and transitions only. The server supplies randomness, the wallet
// and persistence. Every random choice goes through one integer draw so that
// the model, the sampler and a server replay share the same code.
// No imports: Node can load this file directly for qualification scripts.

export const MIRA_BAR_GAME = 'studio-mira-bar' as const;
export type MbRulesVersion = 1 | 2;
/** Rules of every new round. Older versions only replay accepted rounds. */
export const MB_RULES_VERSION = 2 as const;
export const MB_RULES_VERSIONS: readonly MbRulesVersion[] = [1, 2];
export const validMbRulesVersion = (v: unknown): v is MbRulesVersion => v === 1 || v === 2;
export const MB_COLS = 5, MB_ROWS = 3;
// Win cap in stakes for a whole paid round. The model proves the largest possible
// round stays below it (see mbMaxRoundHundredths), so the cap never binds.
export const MB_MAX_WIN = 10000;

export type MbRandom = (maximum: number) => number;

// Symbols. Ingredients 0-3 are cheap and fill orders; drinks 4-7 are premium.
// SHAKER is the mystery symbol: all shakers on the screen open as one symbol.
// BELL ("Последний заказ") is the scatter that starts the bonus.
export const MB_SYMBOLS = ['lemon', 'mint', 'cherry', 'ice', 'beer', 'wine', 'whisky', 'cocktail', 'shaker', 'bell'] as const;
export const MB_LEMON = 0, MB_MINT = 1, MB_CHERRY = 2, MB_ICE = 3, MB_COCKTAIL = 7, MB_SHAKER = 8, MB_BELL = 9;
export const MB_INGREDIENTS = [MB_LEMON, MB_MINT, MB_CHERRY, MB_ICE] as const;
export const MB_PAYING = [0, 1, 2, 3, 4, 5, 6, 7] as const;

// 243 ways: a symbol pays when it stands on adjacent reels from the left, in any row.
// Pays are hundredths of the TOTAL stake per way for 3, 4 and 5 reels. One stake
// funds the whole spin; the price never grows with ways.
export const MB_PAYTABLE: readonly (readonly [number, number, number])[] = [
  [45, 90, 180],   // lemon
  [45, 90, 180],   // mint
  [45, 90, 180],   // cherry
  [45, 90, 180],   // ice
  [115, 200, 300], // beer
  [145, 250, 400], // wine
  [200, 350, 600], // whisky
  [280, 500, 900], // cocktail «Рояль»
];

// Reel composition: counts of [lemon, mint, cherry, ice, beer, wine, whisky, cocktail, shaker, bell].
// Every symbol is spread evenly, so no window shows two shakers or two bells, and a
// window holds at most two cells of one paying symbol counting a shaker that opens
// as it (checked by the model and the tests; the only repeats are one ingredient at
// the seam of each base strip, never next to a shaker).
// The bonus reels carry no bells and more shakers and cocktails; they are the same in both versions.
export type MbReelCounts = Record<'base' | 'bonus', readonly (readonly number[])[]>;
const MB_BONUS_COUNTS: readonly (readonly number[])[] = [
  [10, 10, 10, 10, 4, 4, 3, 4, 5, 0],
  [10, 10, 10, 10, 4, 4, 3, 4, 5, 0],
  [10, 10, 10, 10, 4, 4, 3, 4, 5, 0],
  [10, 10, 10, 10, 4, 4, 3, 4, 5, 0],
  [10, 10, 10, 10, 4, 4, 3, 4, 5, 0],
];
export const MB_REEL_COUNTS_BY_RULES: Readonly<Record<MbRulesVersion, MbReelCounts>> = {
  1: {
    base: [
      [11, 10, 10, 9, 9, 8, 6, 4, 1, 2],
      [9, 11, 10, 10, 9, 8, 6, 4, 1, 2],
      [10, 9, 11, 10, 9, 8, 6, 4, 1, 2],
      [10, 10, 9, 11, 9, 8, 6, 4, 1, 2],
      [11, 10, 10, 9, 9, 8, 6, 4, 1, 2],
    ],
    bonus: MB_BONUS_COUNTS,
  },
  // Version 2: reels 1, 3 and 5 carry a third bell (71 positions), reels 2 and 4 keep two.
  2: {
    base: [
      [11, 10, 10, 9, 9, 8, 6, 4, 1, 3],
      [9, 11, 10, 10, 9, 8, 6, 4, 1, 2],
      [10, 9, 11, 10, 9, 8, 6, 4, 1, 3],
      [10, 10, 9, 11, 9, 8, 6, 4, 1, 2],
      [11, 10, 10, 9, 9, 8, 6, 4, 1, 3],
    ],
    bonus: MB_BONUS_COUNTS,
  },
};

// Deterministic strip layout: every symbol spread as evenly as possible by the
// largest-remainder rule, reels rotated so that neighbouring reels do not line up.
function layoutStrip(counts: readonly number[], rotate: number): number[] {
  const total = counts.reduce((a, b) => a + b, 0);
  const placed = counts.map(() => 0);
  const strip: number[] = [];
  for (let p = 0; p < total; p++) {
    let best = -1, bestScore = -Infinity;
    for (let s = 0; s < counts.length; s++) {
      if (placed[s] >= counts[s]) continue;
      const score = (counts[s] * (p + 1)) / total - placed[s];
      if (score > bestScore + 1e-12) { best = s; bestScore = score; }
    }
    placed[best]++; strip.push(best);
  }
  const k = rotate % strip.length;
  return [...strip.slice(k), ...strip.slice(0, k)];
}
export type MbStrips = Record<'base' | 'bonus', readonly (readonly number[])[]>;
const stripsOf = (counts: MbReelCounts): MbStrips => ({
  base: counts.base.map((c, i) => layoutStrip(c, i * 13)),
  bonus: counts.bonus.map((c, i) => layoutStrip(c, i * 11)),
});
export const MB_STRIPS_BY_RULES: Readonly<Record<MbRulesVersion, MbStrips>> = { 1: stripsOf(MB_REEL_COUNTS_BY_RULES[1]), 2: stripsOf(MB_REEL_COUNTS_BY_RULES[2]) };
/** Reels of the current rules, for the info panel and the rolling picture. Replays use MB_STRIPS_BY_RULES. */
export const MB_REEL_COUNTS = MB_REEL_COUNTS_BY_RULES[MB_RULES_VERSION];
export const MB_STRIPS = MB_STRIPS_BY_RULES[MB_RULES_VERSION];

// Symbol the shakers open as: integer weights over the eight paying symbols.
export const MB_REVEAL_WEIGHTS: readonly number[] = [5, 5, 5, 5, 3, 3, 2, 1];

// Bonus «Смена Миры». Bells anywhere: 3, 4 or 5 give 8, 10 or 12 free spins.
export const MB_FREE_SPINS: Readonly<Record<number, number>> = {3: 8, 4: 10, 5: 12};
export const MB_MAX_BONUS_SPINS = 20;
// Orders. need: how many of each symbol the recipe takes. Ingredients are drawn at
// random (a permutation of the four). prize: hundredths of the stake before the
// shift multiplier, by rules version. spin: extra free spins on completion.
export type MbTier = 'simple' | 'medium' | 'signature';
export const MB_TIERS: readonly MbTier[] = ['simple', 'medium', 'signature'];
export const MB_ORDER_NEEDS: Readonly<Record<MbTier, readonly number[]>> = {
  simple: [7, 7],          // two ingredients
  medium: [10, 10, 9],     // three ingredients
  signature: [5, 12, 12],  // cocktails, then two ingredients
};
export const MB_ORDER_PRIZE_BY_RULES: Readonly<Record<MbRulesVersion, Readonly<Record<MbTier, number>>>> = {
  1: {simple: 200, medium: 500, signature: 2000},
  2: {simple: 90, medium: 220, signature: 880},
};
/** Order prizes of the current rules, for the info panel. Replays use MB_ORDER_PRIZE_BY_RULES. */
export const MB_ORDER_PRIZE = MB_ORDER_PRIZE_BY_RULES[MB_RULES_VERSION];
export const MB_ORDER_SPINS: Readonly<Record<MbTier, number>> = {simple: 0, medium: 1, signature: 1};
// Shift: completed orders 3, 6 and 8 raise the prize multiplier (and Mira's outfit stage).
export const MB_SHIFT_STEPS: readonly number[] = [3, 6, 8];
export const MB_SHIFT_MULT: readonly number[] = [1, 2, 3, 5]; // by stage 0..3

// ---- base game ----
export type MbGrid = number[][]; // [reel][row], symbols after the shaker reveal
export type MbSpin = { stops: number[]; raw: MbGrid; grid: MbGrid; reveal: number | null; shakers: number };

export function mbWindow(strip: readonly number[], stop: number): number[] {
  return [0, 1, 2].map(r => strip[(stop + r) % strip.length]);
}
export function mbDrawWeighted(weights: readonly number[], random: MbRandom): number {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = random(total);
  for (let i = 0; i < weights.length; i++) { r -= weights[i]; if (r < 0) return i; }
  throw Error('weighted draw out of range');
}
// One spin: five stops, then (only if a shaker is visible) one reveal draw.
export function mbSpin(kind: 'base' | 'bonus', random: MbRandom, rules: MbRulesVersion): MbSpin {
  const strips = MB_STRIPS_BY_RULES[rules][kind];
  const stops = strips.map(strip => random(strip.length));
  const raw = strips.map((strip, i) => mbWindow(strip, stops[i]));
  const shakers = raw.flat().filter(s => s === MB_SHAKER).length;
  const reveal = shakers ? MB_PAYING[mbDrawWeighted(MB_REVEAL_WEIGHTS, random)] : null;
  const grid = raw.map(col => col.map(s => (s === MB_SHAKER ? (reveal as number) : s)));
  return {stops, raw, grid, reveal, shakers};
}
export type MbWaysWin = { symbol: number; reels: number; ways: number; payHundredths: number };
// 243 ways evaluation in hundredths of the stake.
export function mbWays(grid: MbGrid): MbWaysWin[] {
  const wins: MbWaysWin[] = [];
  for (const s of MB_PAYING) {
    const counts = grid.map(col => col.filter(x => x === s).length);
    let n = 0; while (n < MB_COLS && counts[n] > 0) n++;
    if (n < 3) continue;
    const ways = counts.slice(0, n).reduce((a, b) => a * b, 1);
    wins.push({symbol: s, reels: n, ways, payHundredths: MB_PAYTABLE[s][n - 3] * ways});
  }
  return wins;
}
export const mbWaysTotal = (grid: MbGrid): number => mbWays(grid).reduce((a, w) => a + w.payHundredths, 0);
export const mbBells = (grid: MbGrid): number => grid.flat().filter(s => s === MB_BELL).length;

// ---- bonus ----
export type MbOrder = { tier: MbTier; symbols: number[]; need: number[]; have: number[] };
export type MbBonus = {
  rules: MbRulesVersion;
  spinsLeft: number; spinsPlayed: number; completed: number; stage: number;
  orders: MbOrder[]; ordersHundredths: number; waysHundredths: number;
  completions: { tier: MbTier; mult: number; spin: number }[];
};
function shuffledIngredients(random: MbRandom): number[] {
  const a = [...MB_INGREDIENTS];
  for (let i = a.length - 1; i > 0; i--) { const j = random(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// New order: draws one permutation of the ingredients (3 draws).
export function mbNewOrder(tier: MbTier, random: MbRandom): MbOrder {
  const ing = shuffledIngredients(random);
  const symbols = tier === 'simple' ? ing.slice(0, 2) : tier === 'medium' ? ing.slice(0, 3) : [MB_COCKTAIL, ing[0], ing[1]];
  return {tier, symbols, need: [...MB_ORDER_NEEDS[tier]], have: symbols.map(() => 0)};
}
export function mbStartBonus(bells: number, random: MbRandom, rules: MbRulesVersion): MbBonus {
  const spins = MB_FREE_SPINS[Math.min(5, bells)];
  if (!spins) throw Error('bonus needs at least three bells');
  if (!validMbRulesVersion(rules)) throw Error('unknown Mira Bar rules version');
  return {
    rules, spinsLeft: spins, spinsPlayed: 0, completed: 0, stage: 0,
    orders: MB_TIERS.map(t => mbNewOrder(t, random)), ordersHundredths: 0, waysHundredths: 0, completions: [],
  };
}
export const mbMultiplier = (stage: number): number => MB_SHIFT_MULT[stage];
// One free spin: spin the bonus reels, pour every symbol into each open order that
// needs it, then settle completed orders in tier order (simple, medium, signature).
// A completed order pays at the multiplier in force before its own step, is replaced
// by a new order of the same tier, and its leftover symbols are discarded.
export function mbBonusSpin(bonus: MbBonus, random: MbRandom): { bonus: MbBonus; spin: MbSpin; done: MbTier[] } {
  if (bonus.spinsLeft <= 0 || bonus.spinsPlayed >= MB_MAX_BONUS_SPINS) throw Error('no free spins left');
  const spin = mbSpin('bonus', random, bonus.rules);
  const b: MbBonus = {
    ...bonus, spinsLeft: bonus.spinsLeft - 1, spinsPlayed: bonus.spinsPlayed + 1,
    orders: bonus.orders.map(o => ({...o, have: [...o.have]})), completions: [...bonus.completions],
  };
  b.waysHundredths += mbWaysTotal(spin.grid);
  const landed = new Array(MB_SYMBOLS.length).fill(0);
  for (const s of spin.grid.flat()) landed[s]++;
  for (const o of b.orders) o.symbols.forEach((s, i) => { o.have[i] = Math.min(o.need[i], o.have[i] + landed[s]); });
  const done: MbTier[] = [];
  for (let i = 0; i < b.orders.length; i++) {
    const o = b.orders[i];
    if (!o.need.every((n, k) => o.have[k] >= n)) continue;
    const mult = mbMultiplier(b.stage);
    b.ordersHundredths += MB_ORDER_PRIZE_BY_RULES[b.rules][o.tier] * mult;
    b.completions.push({tier: o.tier, mult, spin: b.spinsPlayed});
    b.completed++;
    if (b.stage < MB_SHIFT_STEPS.length && b.completed >= MB_SHIFT_STEPS[b.stage]) b.stage++;
    b.spinsLeft += MB_ORDER_SPINS[o.tier];
    done.push(o.tier);
  }
  // Replacements are drawn after all completions of this spin, in tier order.
  b.orders = b.orders.map(o => (o.need.every((n, k) => o.have[k] >= n) ? mbNewOrder(o.tier, random) : o));
  b.spinsLeft = Math.min(b.spinsLeft, MB_MAX_BONUS_SPINS - b.spinsPlayed);
  return {bonus: b, spin, done};
}
export const mbBonusOver = (b: MbBonus): boolean => b.spinsLeft <= 0 || b.spinsPlayed >= MB_MAX_BONUS_SPINS;

// ---- whole paid round (no player choices) ----
export type MbRound = { rules: MbRulesVersion; base: MbSpin; baseHundredths: number; bonus: MbBonus | null; totalHundredths: number };
export function mbPlayRound(random: MbRandom, rules: MbRulesVersion): MbRound {
  if (!validMbRulesVersion(rules)) throw Error('unknown Mira Bar rules version');
  const base = mbSpin('base', random, rules);
  const baseHundredths = mbWaysTotal(base.grid);
  const bells = mbBells(base.grid);
  let bonus: MbBonus | null = null;
  if (bells >= 3) {
    bonus = mbStartBonus(bells, random, rules);
    while (!mbBonusOver(bonus)) bonus = mbBonusSpin(bonus, random).bonus;
  }
  const totalHundredths = baseHundredths + (bonus ? bonus.ordersHundredths + bonus.waysHundredths : 0);
  return {rules, base, baseHundredths, bonus, totalHundredths: Math.min(totalHundredths, MB_MAX_WIN * 100)};
}

// Largest possible round in hundredths of the stake, from the strips themselves.
// For one spin and one revealed symbol r, the pay of symbol s is at most its
// five-reel pay times the product of the largest count of s (shakers included when
// r = s) that any window of each reel can show; summing over s bounds the spin.
// The bonus adds at most every order of every tier completing on every spin at the
// top multiplier. Used to prove the cap never binds.
export function mbSpinBoundHundredths(kind: 'base' | 'bonus', rules: MbRulesVersion): number {
  const strips = MB_STRIPS_BY_RULES[rules][kind];
  let best = 0;
  for (const r of MB_PAYING) {
    let sum = 0;
    for (const s of MB_PAYING) {
      let prod = MB_PAYTABLE[s][2];
      for (const strip of strips) {
        let m = 0;
        for (let stop = 0; stop < strip.length; stop++) {
          const c = mbWindow(strip, stop).filter(x => x === s || (x === MB_SHAKER && r === s)).length;
          if (c > m) m = c;
        }
        prod *= m;
      }
      sum += prod;
    }
    best = Math.max(best, sum);
  }
  return best;
}
export function mbMaxRoundHundredths(rules: MbRulesVersion): number {
  const ordersPerSpin = MB_TIERS.reduce((a, t) => a + MB_ORDER_PRIZE_BY_RULES[rules][t], 0) * Math.max(...MB_SHIFT_MULT);
  return mbSpinBoundHundredths('base', rules) + MB_MAX_BONUS_SPINS * (mbSpinBoundHundredths('bonus', rules) + ordersPerSpin);
}
