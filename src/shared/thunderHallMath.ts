// «Чертог грома» (Thunder Hall): original Royal Norse slot model, rules version 1.
// Pure rules only. The server supplies randomness, the wallet and persistence.
// Every random choice goes through one integer draw `random(maximum)` so the tuning
// script, the qualification sampler and the server replay run the same code.
// No imports: Node can load this file directly for qualification scripts.
//
// Field 6×5, positions row * 6 + col, row 0 at the top. Every cell is drawn
// independently from the weight table of the current set. A paying symbol wins
// when 8 or more of it are anywhere on the field. Winning cells are removed, the
// rest fall down, new cells fall from above, and the field is evaluated again
// (a tumble). Rune orbs and Yggdrasil scatters never take part in a win and stay
// until the spin ends. Orbs multiply the spin only when the tumble sequence won.

export const THUNDER_GAME = 'studio-thunder-hall' as const;
export const TH_RULES_VERSION = 1 as const;
export const TH_COLS = 6, TH_ROWS = 5, TH_CELLS = 30;
// Whole-round cap in stakes. Reaching it ends the round, the bonus included.
export const TH_MAX_WIN = 5000;
// Money is kept in thousandths of the nominal stake ("milli-stakes").
export const TH_MILLI = 1000;
export const TH_CAP_MILLI = TH_MAX_WIN * TH_MILLI;
// Safety bound for one spin's tumble chain; the sampler shows it is never reached
// in practice, but it keeps every record finite and is part of the rules.
export const TH_MAX_TUMBLES = 60;
export const TH_FREE_AWARD = 15, TH_FREE_RETRIGGER = 5, TH_MAX_FREE_SPINS = 75;
export const TH_TRIGGER_SCATTERS = 4, TH_RETRIGGER_SCATTERS = 3, TH_MIN_CLUSTER = 8;

export type ThRandom = (maximum: number) => number;
export type ThSet = 'base' | 'double' | 'free';
export type ThMode = 'normal' | 'double' | 'buy';

// Paying symbols, lowest first, then the scatter. Index = cell value.
export const TH_SYMBOLS = [
  'rune-blue', 'rune-green', 'rune-violet', 'rune-amber', 'rune-red',
  'axe', 'shield', 'raven', 'horn', 'helm', 'tree',
] as const;
export const TH_PAYING = 10;
export const TH_SCATTER = 10;
// An orb cell stores its multiplier: cell = TH_ORB_CELL + value (102..600).
export const TH_ORB_CELL = 100;
export const thIsOrb = (cell: number) => cell > TH_ORB_CELL;
export const thOrbValue = (cell: number) => (cell > TH_ORB_CELL ? cell - TH_ORB_CELL : 0);

// Pays in thousandths of the whole stake for 8–9, 10–11 and 12+ symbols.
export const TH_PAYTABLE: readonly (readonly [number, number, number])[] = [
  [500, 1250, 4000],       // rune-blue
  [600, 1750, 5000],       // rune-green
  [750, 2250, 7500],       // rune-violet
  [1250, 3000, 10000],     // rune-amber
  [1750, 4500, 15000],     // rune-red
  [2500, 6000, 20000],     // axe
  [3500, 9000, 30000],     // shield
  [5000, 12500, 40000],    // raven
  [7500, 20000, 60000],    // horn
  [20000, 50000, 125000],  // helm
];
export const thBand = (count: number) => (count >= 12 ? 2 : count >= 10 ? 1 : 0);
// Scatter pay of the base spin, thousandths of stake, by Yggdrasil count 4 / 5 / 6+.
export const TH_SCATTER_PAY = [0, 0, 0, 0, 3000, 5000, 100000] as const;
export const thScatterPay = (count: number) => TH_SCATTER_PAY[Math.min(count, 6)];

export const TH_ORB_VALUES = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 50, 100, 250, 500] as const;
// Weight tables: ten paying symbols, scatter, orb. Then the orb value weights.
export const TH_WEIGHTS: Readonly<Record<ThSet, readonly number[]>> = {
  base:   [1900, 1750, 1600, 1400, 1200, 950, 800, 660, 520, 400, 236, 20],
  double: [1900, 1750, 1600, 1400, 1200, 950, 800, 660, 520, 400, 268, 20],
  free:   [1900, 1750, 1600, 1400, 1200, 950, 800, 660, 520, 400, 80, 347],
};
export const TH_ORB_WEIGHTS: Readonly<Record<ThSet, readonly number[]>> = {
  base:   [300, 260, 200, 160, 120, 90, 70, 50, 35, 25, 15, 7, 3, 1, 1],
  double: [300, 260, 200, 160, 120, 90, 70, 50, 35, 25, 15, 7, 3, 1, 1],
  free:   [300, 260, 200, 160, 120, 90, 70, 50, 35, 25, 15, 7, 3, 1, 1],
};
const total = (w: readonly number[]) => w.reduce((a, b) => a + b, 0);
const TOTALS: Record<ThSet, [number, number]> = {
  base: [total(TH_WEIGHTS.base), total(TH_ORB_WEIGHTS.base)],
  double: [total(TH_WEIGHTS.double), total(TH_ORB_WEIGHTS.double)],
  free: [total(TH_WEIGHTS.free), total(TH_ORB_WEIGHTS.free)],
};
const pick = (weights: readonly number[], ticket: number) => {
  for (let i = 0; i < weights.length; i++) { ticket -= weights[i]; if (ticket < 0) return i; }
  throw new Error('ticket outside the weight table');
};

// Prices in thousandths of the chosen stake. "Двойной шанс" is charged as
// ceil(1.25 × stake) in cents; the server pays it in proportion to the actual price.
export const TH_MODES: Readonly<Record<ThMode, {set: ThSet; costMilli: number}>> = {
  normal: {set: 'base', costMilli: 1000},
  double: {set: 'double', costMilli: 1250},
  buy: {set: 'free', costMilli: 100000},
};

export function thDraw(set: ThSet, random: ThRandom): number {
  const [all, orbs] = TOTALS[set];
  const symbol = pick(TH_WEIGHTS[set], random(all));
  if (symbol <= TH_SCATTER) return symbol;
  return TH_ORB_CELL + TH_ORB_VALUES[pick(TH_ORB_WEIGHTS[set], random(orbs))];
}

export function thFill(set: ThSet, random: ThRandom): number[] {
  const grid = new Array<number>(TH_CELLS);
  for (let i = 0; i < TH_CELLS; i++) grid[i] = thDraw(set, random);
  return grid;
}

export type ThWin = {symbol: number; positions: number[]; payMilli: number};
export function thWins(grid: readonly number[]): ThWin[] {
  const count = new Array<number>(TH_PAYING).fill(0);
  for (const cell of grid) if (cell < TH_PAYING) count[cell]++;
  const wins: ThWin[] = [];
  for (let symbol = 0; symbol < TH_PAYING; symbol++) {
    if (count[symbol] < TH_MIN_CLUSTER) continue;
    const positions: number[] = [];
    for (let i = 0; i < TH_CELLS; i++) if (grid[i] === symbol) positions.push(i);
    wins.push({symbol, positions, payMilli: TH_PAYTABLE[symbol][thBand(count[symbol])]});
  }
  return wins;
}

export type ThDrop = {from: number; to: number};
export type ThRefill = {position: number; cell: number};
// Remove cells, let survivors fall, then draw new cells column by column, top to bottom.
export function thTumble(grid: readonly number[], removed: readonly number[], set: ThSet, random: ThRandom) {
  const gone = new Set(removed), after = new Array<number>(TH_CELLS).fill(-1), drops: ThDrop[] = [], refills: ThRefill[] = [];
  for (let col = 0; col < TH_COLS; col++) {
    const keep: number[] = [];
    for (let row = 0; row < TH_ROWS; row++) { const p = row * TH_COLS + col; if (!gone.has(p)) keep.push(p); }
    const offset = TH_ROWS - keep.length;
    keep.forEach((from, k) => { const to = (k + offset) * TH_COLS + col; after[to] = grid[from]; if (to !== from) drops.push({from, to}); });
    for (let row = 0; row < offset; row++) { const position = row * TH_COLS + col, cell = thDraw(set, random); after[position] = cell; refills.push({position, cell}); }
  }
  return {after, drops, refills};
}

export type ThFrame = {before: number[]; wins: ThWin[]; winMilli: number; drops: ThDrop[]; refills: ThRefill[]};
export type ThSpin = {
  set: ThSet; initial: number[]; frames: ThFrame[]; final: number[];
  tumbleMilli: number; orbSum: number; scatters: number; limited: boolean;
};

// One spin with its whole tumble chain. Orbs and scatters are read from the final
// field: they never leave it during the chain, so every landed one is there.
export function thSpin(set: ThSet, random: ThRandom): ThSpin {
  const initial = thFill(set, random), frames: ThFrame[] = [];
  let grid = initial, tumbleMilli = 0, limited = false;
  for (;;) {
    const wins = thWins(grid);
    if (!wins.length) break;
    if (frames.length === TH_MAX_TUMBLES) { limited = true; break; }
    const winMilli = wins.reduce((a, w) => a + w.payMilli, 0);
    const removed = wins.flatMap(w => w.positions);
    const {after, drops, refills} = thTumble(grid, removed, set, random);
    frames.push({before: grid, wins, winMilli, drops, refills});
    tumbleMilli += winMilli;
    grid = after;
  }
  let orbSum = 0, scatters = 0;
  for (const cell of grid) { if (cell === TH_SCATTER) scatters++; else orbSum += thOrbValue(cell); }
  return {set, initial, frames, final: grid, tumbleMilli, orbSum, scatters, limited};
}

// Base spin value in milli-stakes before the cap: tumble win × orb sum (or ×1)
// plus the scatter pay, which orbs do not multiply.
export function thBaseSpinMilli(spin: ThSpin): number {
  const tumble = spin.tumbleMilli && spin.orbSum ? spin.tumbleMilli * spin.orbSum : spin.tumbleMilli;
  return tumble + thScatterPay(spin.scatters);
}

export type ThBonus = {awarded: number; played: number; multiplier: number};
// Free spin: on a winning tumble chain the orbs on the field join the bonus
// multiplier first, then the whole multiplier (or ×1 while it is zero) applies.
export function thFreeSpinMilli(spin: ThSpin, bonus: ThBonus): {milli: number; bonus: ThBonus} {
  const multiplier = spin.tumbleMilli ? bonus.multiplier + spin.orbSum : bonus.multiplier;
  const milli = spin.tumbleMilli * Math.max(1, multiplier);
  const extra = spin.scatters >= TH_RETRIGGER_SCATTERS ? Math.min(TH_FREE_RETRIGGER, TH_MAX_FREE_SPINS - bonus.awarded) : 0;
  return {milli, bonus: {awarded: bonus.awarded + extra, played: bonus.played + 1, multiplier}};
}

export type ThRound = {
  mode: ThMode; spins: ThSpin[]; totalMilli: number; rawMilli: number; capped: boolean;
  triggered: boolean; bonus: ThBonus | null; baseMilli: number;
};

// A complete paid round with every free continuation, capped at TH_MAX_WIN.
// Amounts are in milli-stakes of the nominal stake; the price is TH_MODES[mode].costMilli.
export function thPlayRound(mode: ThMode, random: ThRandom): ThRound {
  const spins: ThSpin[] = [];
  let totalMilli = 0, rawMilli = 0, baseMilli = 0, bonus: ThBonus | null = null, triggered = false;
  const add = (milli: number) => { rawMilli += milli; totalMilli = Math.min(TH_CAP_MILLI, totalMilli + milli); };
  if (mode === 'buy') {
    bonus = {awarded: TH_FREE_AWARD, played: 0, multiplier: 0};
  } else {
    const spin = thSpin(TH_MODES[mode].set, random);
    spins.push(spin);
    baseMilli = thBaseSpinMilli(spin);
    add(baseMilli);
    if (spin.scatters >= TH_TRIGGER_SCATTERS && totalMilli < TH_CAP_MILLI) {
      triggered = true;
      bonus = {awarded: TH_FREE_AWARD, played: 0, multiplier: 0};
    }
  }
  while (bonus && bonus.played < bonus.awarded && totalMilli < TH_CAP_MILLI) {
    const spin = thSpin('free', random);
    spins.push(spin);
    const step = thFreeSpinMilli(spin, bonus);
    bonus = step.bonus;
    add(step.milli);
  }
  return {mode, spins, totalMilli, rawMilli, capped: totalMilli === TH_CAP_MILLI, triggered, bonus, baseMilli};
}
