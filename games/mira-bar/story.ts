// «Бар Миры»: presentation of a confirmed round. The record is replayed with the same pure
// rules as the server (miraBarMath.ts), under the rules version stored in the record (an
// accepted version 1 round keeps its own reels and prizes), step by step, so the screen can show every spin,
// shaker reveal, poured order and shift step. Nothing here changes the outcome: the paid
// amount always comes from the server session.
import {
  MB_BELL, MB_COLS, MB_MAX_WIN, MB_ORDER_PRIZE_BY_RULES, MB_ROWS, MB_SHAKER, MB_SHIFT_MULT, MB_SYMBOLS,
  mbBells, mbBonusOver, mbBonusSpin, mbSpin, mbStartBonus, mbWays, mbWaysTotal,
  type MbBonus, type MbGrid, type MbOrder, type MbRandom, type MbRulesVersion, type MbSpin, type MbTier,
} from '../../src/shared/miraBarMath';
import { readMiraBar } from '../../src/shared/miraBarRound';

export const OUTFITS = ['dress', 'noapron', 'lowered', 'lingerie'] as const;
export type Outfit = typeof OUTFITS[number];
export const OUTFIT_NAMES: Record<Outfit, string> = { dress: 'Платье и фартук', noapron: 'Без фартука', lowered: 'Платье спущено', lingerie: 'Бельё' };

export const SYMBOL_NAMES: Record<string, string> = {
  lemon: 'Лимон', mint: 'Мята', cherry: 'Вишня', ice: 'Лёд', beer: 'Пиво', wine: 'Вино', whisky: 'Виски',
  cocktail: 'Коктейль «Рояль»', shaker: 'Шейкер', bell: 'Колокольчик «Последний заказ»',
};
export const TIER_NAMES: Record<MbTier, string> = { simple: 'Простой заказ', medium: 'Средний заказ', signature: 'Фирменный «Рояль»' };
export const symbolArt = (symbol: number) => `/assets/mira-bar/sym-${MB_SYMBOLS[symbol]}.webp`;
export const symbolName = (symbol: number) => SYMBOL_NAMES[MB_SYMBOLS[symbol]];
export const BACKDROP = '/assets/mira-bar/backdrop.webp';
export const DEFAULT_GRID: MbGrid = [[4, 0, 9], [1, 6, 2], [7, 3, 5], [2, 8, 0], [5, 1, 3]];

/** One free spin of the bonus with the orders as they looked after pouring, before completed ones were replaced. */
export type MbStep = Readonly<{ spin: MbSpin; before: MbBonus; after: MbBonus; poured: MbOrder[]; done: MbTier[] }>;
export type MbStory = Readonly<{
  rules: MbRulesVersion; stakeUnits: string; base: MbSpin; baseHundredths: number; bells: number;
  bonusStart: MbBonus | null; steps: readonly MbStep[]; totalHundredths: number; creditUnits: string;
}>;

/** Replays a confirmed record into the steps of its round. Throws if the record is not a complete round of these rules. */
export function miraBarStory(record: unknown): MbStory {
  const result = readMiraBar(record);
  const draws = result.round.draws, rules = result.round.version;
  let cursor = 0;
  const random: MbRandom = maximum => {
    if (cursor >= draws.length || draws[cursor] >= maximum) throw Error('Mira Bar record does not match its rules');
    return draws[cursor++];
  };
  const base = mbSpin('base', random, rules);
  const baseHundredths = mbWaysTotal(base.grid), bells = mbBells(base.grid);
  let bonusStart: MbBonus | null = null;
  const steps: MbStep[] = [];
  if (bells >= 3) {
    let bonus = bonusStart = mbStartBonus(bells, random, rules);
    while (!mbBonusOver(bonus)) {
      const before = bonus, next = mbBonusSpin(before, random);
      const landed = new Array(MB_SYMBOLS.length).fill(0);
      for (const symbol of next.spin.grid.flat()) landed[symbol]++;
      const poured = before.orders.map(o => ({ ...o, have: o.symbols.map((s, k) => Math.min(o.need[k], o.have[k] + landed[s])) }));
      steps.push({ spin: next.spin, before, after: next.bonus, poured, done: next.done });
      bonus = next.bonus;
    }
  }
  const last = steps.length ? steps[steps.length - 1].after : bonusStart;
  const total = Math.min(MB_MAX_WIN * 100, baseHundredths + (last ? last.ordersHundredths + last.waysHundredths : 0));
  if (cursor !== draws.length || total !== result.play.totalHundredths) throw Error('Mira Bar record does not match its rules');
  return { rules, stakeUnits: result.round.stakeUnits, base, baseHundredths, bells, bonusStart, steps, totalHundredths: total, creditUnits: result.baseCreditUnits };
}

// ---------- timeline ----------

export type MiraEvent = 'shake' | 'bonus' | 'order' | 'stage' | 'end';
export type Sfx = 'stop' | 'shake' | 'reveal' | 'ways' | 'bell' | 'order' | 'stage' | 'end';
export type Banner =
  | { kind: 'reveal'; symbol: number; count: number }
  | { kind: 'bonus'; spins: number }
  | { kind: 'orders'; done: { tier: MbTier; hundredths: number }[] }
  | { kind: 'stage'; stage: number }
  | { kind: 'end'; completed: number };
export type Meter = Readonly<{ completed: number; stage: number; spinsLeft: number; spinsPlayed: number }>;
export type OrderView = Readonly<{ tier: MbTier; symbols: number[]; need: number[]; have: number[]; done: boolean }>;
export type Frame = Readonly<{
  /** How long this frame stays before the next one, in milliseconds. */
  ms: number;
  mode: 'base' | 'bonus';
  grid: MbGrid;
  /** Reels already stopped, 0..5; the others still roll. */
  landed: number;
  shakers: readonly number[];
  shaking: boolean;
  revealed: boolean;
  wins: readonly number[];
  orders: readonly OrderView[] | null;
  meter: Meter | null;
  banner: Banner | null;
  /** Round total so far in hundredths of the stake, for the running display only. */
  hundredths: number;
  event?: MiraEvent;
  sfx?: Sfx;
}>;

export const STOP_STEP = 150, SPIN_MIN = 450;
const cell = (col: number, row: number) => row * MB_COLS + col;

export function winningCells(grid: MbGrid): number[] {
  const cells = new Set<number>();
  for (const win of mbWays(grid)) for (let c = 0; c < win.reels; c++) for (let r = 0; r < MB_ROWS; r++) if (grid[c][r] === win.symbol) cells.add(cell(c, r));
  return [...cells].sort((a, b) => a - b);
}
export function shakerCells(spin: MbSpin): number[] {
  const cells: number[] = [];
  for (let c = 0; c < MB_COLS; c++) for (let r = 0; r < MB_ROWS; r++) if (spin.raw[c][r] === MB_SHAKER) cells.push(cell(c, r));
  return cells.sort((a, b) => a - b);
}
export function bellCells(grid: MbGrid): number[] {
  const cells: number[] = [];
  for (let c = 0; c < MB_COLS; c++) for (let r = 0; r < MB_ROWS; r++) if (grid[c][r] === MB_BELL) cells.push(cell(c, r));
  return cells.sort((a, b) => a - b);
}
const meterOf = (b: MbBonus): Meter => ({ completed: b.completed, stage: b.stage, spinsLeft: b.spinsLeft, spinsPlayed: b.spinsPlayed });
const ordersOf = (orders: readonly MbOrder[]): OrderView[] => orders.map(o => ({ tier: o.tier, symbols: o.symbols, need: o.need, have: o.have, done: o.need.every((n, k) => o.have[k] >= n) }));
const bonusHundredths = (b: MbBonus) => b.ordersHundredths + b.waysHundredths;

/**
 * Frames of the whole round from the stopped reels to the end of the shift. The last frame is
 * the settled picture shown after reopening, without any celebration.
 */
export function miraBarTimeline(story: MbStory): Frame[] {
  const frames: Frame[] = [];
  const spinFrames = (spin: MbSpin, mode: 'base' | 'bonus', common: Omit<Frame, 'ms' | 'mode' | 'grid' | 'landed' | 'shakers' | 'shaking' | 'revealed' | 'wins'>, first: number) => {
    const shakers = shakerCells(spin);
    const plain = { ...common, mode, grid: spin.raw, shakers, shaking: false, revealed: false, wins: [] as number[], banner: null, event: undefined, sfx: undefined };
    if (mode === 'bonus') frames.push({ ...plain, ms: first, landed: 0 });
    for (let landed = 1; landed <= MB_COLS; landed++) frames.push({ ...plain, ms: landed < MB_COLS ? STOP_STEP : 200, landed, sfx: 'stop' });
    if (spin.reveal !== null) {
      frames.push({ ...plain, ms: 650, landed: MB_COLS, shaking: true, sfx: 'shake', event: shakers.length >= 3 ? 'shake' : undefined });
      frames.push({ ...plain, ms: 450, landed: MB_COLS, grid: spin.grid, revealed: true, banner: { kind: 'reveal', symbol: spin.reveal, count: shakers.length }, sfx: 'reveal' });
    }
    return { shakers, revealed: spin.reveal !== null };
  };

  // Base spin.
  const baseShown = spinFrames(story.base, 'base', { orders: null, meter: null, banner: null, hundredths: 0 }, 0);
  const baseWins = winningCells(story.base.grid);
  frames.push({
    ms: story.bonusStart ? 900 : 0, mode: 'base', grid: story.base.grid, landed: MB_COLS, shakers: baseShown.shakers, shaking: false,
    revealed: baseShown.revealed, wins: baseWins, orders: null, meter: null, banner: null, hundredths: story.baseHundredths,
    sfx: baseWins.length ? 'ways' : undefined,
  });
  if (!story.bonusStart) return frames;

  // «После закрытия».
  let shown = story.bonusStart, hundredths = story.baseHundredths;
  frames.push({
    ms: 2200, mode: 'bonus', grid: story.base.grid, landed: MB_COLS, shakers: [], shaking: false, revealed: false, wins: bellCells(story.base.grid),
    orders: ordersOf(shown.orders), meter: meterOf(shown), banner: { kind: 'bonus', spins: shown.spinsLeft }, hundredths, event: 'bonus', sfx: 'bell',
  });
  for (const step of story.steps) {
    const rolling = { ...meterOf(step.before), spinsLeft: step.before.spinsLeft - 1, spinsPlayed: step.before.spinsPlayed + 1 };
    const spun = spinFrames(step.spin, 'bonus', { orders: ordersOf(step.before.orders), meter: rolling, banner: null, hundredths }, 420);
    const waysHundredths = mbWaysTotal(step.spin.grid);
    hundredths += waysHundredths;
    const wins = winningCells(step.spin.grid);
    const settled = { mode: 'bonus' as const, grid: step.spin.grid, landed: MB_COLS, shakers: spun.shakers, shaking: false, revealed: spun.revealed, wins };
    frames.push({ ...settled, ms: step.done.length ? 750 : 900, orders: ordersOf(step.poured), meter: rolling, banner: null, hundredths, sfx: wins.length ? 'ways' : undefined });
    if (step.done.length) {
      const fresh = step.after.completions.slice(step.before.completions.length);
      const prizes = MB_ORDER_PRIZE_BY_RULES[story.rules];
      hundredths += fresh.reduce((sum, c) => sum + prizes[c.tier] * c.mult, 0);
      const staged = step.after.stage > step.before.stage;
      frames.push({
        // The new step (outfit and multiplier) appears with its own frame, right after the orders that reached it.
        ...settled, ms: 1000, orders: ordersOf(step.poured), meter: { ...meterOf(step.after), stage: step.before.stage }, hundredths, sfx: 'order', event: staged ? undefined : 'order',
        banner: { kind: 'orders', done: fresh.map(c => ({ tier: c.tier, hundredths: prizes[c.tier] * c.mult })) },
      });
      if (staged) frames.push({ ...settled, ms: 2600, orders: ordersOf(step.after.orders), meter: meterOf(step.after), hundredths, banner: { kind: 'stage', stage: step.after.stage }, event: 'stage', sfx: 'stage' });
      else frames.push({ ...settled, ms: 500, orders: ordersOf(step.after.orders), meter: meterOf(step.after), hundredths, banner: null });
    }
    shown = step.after;
  }
  hundredths = Math.min(MB_MAX_WIN * 100, story.baseHundredths + bonusHundredths(shown));
  const lastGrid = story.steps.length ? story.steps[story.steps.length - 1].spin.grid : story.base.grid;
  frames.push({
    ms: 0, mode: 'bonus', grid: lastGrid, landed: MB_COLS, shakers: [], shaking: false, revealed: false, wins: [], orders: ordersOf(shown.orders),
    meter: meterOf(shown), banner: { kind: 'end', completed: shown.completed }, hundredths, event: 'end', sfx: 'end',
  });
  return frames;
}

/** Display amount in cents for hundredths of the stake, rounded down. The credited amount always comes from the server. */
export const hundredthsCents = (stakeUnits: string, hundredths: number) => (BigInt(stakeUnits) * BigInt(hundredths) / 100n).toString();
export const multiplierOf = (stage: number) => MB_SHIFT_MULT[stage];

/** Size of a settled result relative to the price of the round. */
export type Tier = 'none' | 'partial' | 'win' | 'big' | 'huge';
export function tierOf(spentUnits: string, returnedUnits: string): Tier {
  const spent = BigInt(spentUnits), back = BigInt(returnedUnits);
  if (back <= 0n) return 'none';
  if (back < spent) return 'partial';
  if (back >= spent * 50n) return 'huge';
  return back >= spent * 10n ? 'big' : 'win';
}
