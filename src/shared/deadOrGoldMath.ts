// DEAD OR GOLD, proposed rules v1. One draw uniformly selects [0, maximum).
// Only the server should hold the unseen vault and supply draws during play.
export const DEAD_OR_GOLD_GAME = 'studio-dead-or-gold' as const;
export const DG_RULES_VERSION = 1;
export const DG_MAX_WIN = 10_000;
export const DG_BUY_COST = 100;
export const DG_SHOTS = 6;
export const DG_DYNAMITE = 9, DG_BULLET = 10, DG_SAFE = 11;
export type DgDraw = (maximum: number) => number;
export type DgMode = 'normal' | 'buy';
export type DgGrid = readonly (readonly number[])[];

// [symbol from the gallery, value in tenths of a stake, weight out of 100]
export const DG_LOOT = [
  [4, 1, 40], [14, 1, 10], [12, 2, 15], [5, 3, 10],
  [6, 4, 10], [8, 5, 8], [13, 10, 5], [7, 20, 2],
] as const;
export const DG_SAFE_WEIGHTS = [700, 250, 46, 4] as const;
export const DG_MATCH_WEIGHTS = [84, 15, 1] as const; // 1, 2 or 4 given a match
export const DG_MATCH_RADICES = [1249, 1627, 2671, 4451] as const;
export const DG_MATCH_TICKETS = 9_216_000_000_000;
export const DG_RARE = [
  [5, 47_894_420], [20, 23_500_620], [50, 26_773_459],
  [100, 6_409_260], [250, 2_136_420], [1250, 106_821],
] as const;

function pick(draw: DgDraw, maximum: number): number {
  const value = draw(maximum);
  if (!Number.isInteger(value) || value < 0 || value >= maximum) throw Error('Invalid DEAD OR GOLD draw');
  return value;
}

// Mixed radices keep each input small enough for a bounded replay transcript.
// Products are exact integers below Number.MAX_SAFE_INTEGER.
function ticket(draw: DgDraw, radices: readonly number[]) {
  let n = 0;
  for (const radix of radices) n = n * radix + pick(draw, radix);
  return n;
}
function indexOfTicket(n: number, weights: readonly number[]) {
  for (let i = 0; i < weights.length; ++i) {
    n -= weights[i];
    if (n < 0) return i;
  }
  throw Error('Invalid DEAD OR GOLD weights');
}
function shuffled<T>(items: T[], draw: DgDraw) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = pick(draw, i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function permutations(items: number[]): number[][] {
  if (!items.length) return [[]];
  return items.flatMap(x => permutations(items.filter(y => x !== y)).map(rest => [x, ...rest]));
}
const layouts = permutations([0, 1, 2, 3]);
const posters = [0, 1, 2, 4].map(count =>
  layouts.filter(row => row.filter((x, i) => x === i).length === count));
const lootWeights = DG_LOOT.map(([, , weight]) => weight);
const lootValues = new Map<number, number>(DG_LOOT.map(([id, value]) => [id, value]));

export function dgSpin(draw: DgDraw): DgGrid {
  const left = layouts[pick(draw, layouts.length)];
  const group = ticket(draw, DG_MATCH_RADICES) < DG_MATCH_TICKETS
    ? 1 + indexOfTicket(pick(draw, 100), DG_MATCH_WEIGHTS) : 0;
  const options = posters[group];
  const right = options[pick(draw, options.length)];
  const count = indexOfTicket(pick(draw, 1000), DG_SAFE_WEIGHTS);
  const safeRows = layouts[pick(draw, layouts.length)].slice(0, count);
  return left.map((portrait, i) => {
    const middle: number[] = [];
    if (safeRows.includes(i)) middle.push(DG_SAFE);
    if (pick(draw, 10) === 0) middle.push(DG_DYNAMITE);
    if (pick(draw, 8) === 0) middle.push(DG_BULLET);
    while (middle.length < 4) middle.push(DG_LOOT[indexOfTicket(pick(draw, 100), lootWeights)][0]);
    return [portrait, ...shuffled(middle, draw), left[right[i]]];
  });
}

// Score a generated board. Only direct matches ignite dynamite. A shelf
// reached by two explosions or an explosion and a match pays exactly once.
export function dgScore(grid: DgGrid) {
  if (grid.length !== 4) throw Error('Invalid gallery');
  let matches = 0, collected = 0, safes = 0;
  const rowTenths: number[] = [];
  for (let i = 0; i < 4; i++) {
    const row = grid[i];
    if (row.length !== 6) throw Error('Invalid shelf');
    let loot = 0;
    for (let j = 1; j <= 4; ++j) {
      const symbol = row[j];
      if (symbol === DG_SAFE) ++safes;
      else if (symbol !== DG_DYNAMITE && symbol !== DG_BULLET) {
        const value = lootValues.get(symbol);
        if (value === undefined) throw Error('Invalid loot');
        loot += value;
      }
    }
    rowTenths.push(loot * (row.includes(DG_BULLET) ? 2 : 1));
    if (row[0] !== row[5]) continue;
    const bit = 1 << i;
    matches |= bit;
    collected |= bit;
    if (row.includes(DG_DYNAMITE)) collected |= (bit >> 1) | ((bit << 1) & 15);
  }
  const baseTenths = rowTenths.reduce((sum, n, i) => sum + (collected & (1 << i) ? n : 0), 0);
  return { matches, collected, rowTenths, baseTenths, bonus: safes === 3 };
}
export type DgPrize = number | 'double' | 'cartridge';
const rareWeights = DG_RARE.map(([, weight]) => weight);
export type DgVault = {
  readonly deck: readonly DgPrize[];
  readonly opened: number;
  readonly remaining: number;
  readonly bank: number; // whole stakes, excludes the gallery
};

export function dgVault(draw: DgDraw): DgVault {
  const special = DG_RARE[indexOfTicket(ticket(draw, [1000, 106821]), rareWeights)][0];
  const deck = shuffled<DgPrize>([
    1, 2, 3, 5, 10, 15, special, 'double', 'double', 'double', 'cartridge', 'cartridge',
  ], draw);
  return { deck, opened: 0, remaining: DG_SHOTS, bank: 1 };
}

export function dgShoot(vault: DgVault, position: number): DgVault {
  if (!Number.isInteger(position) || position < 0 || position >= 12 ||
      vault.remaining <= 0 || (vault.opened & (1 << position))) {
    throw Error('Invalid DEAD OR GOLD shot');
  }
  const prize = vault.deck[position];
  const bank = prize === 'double' ? vault.bank * 2 : vault.bank + (prize === 'cartridge' ? 2 : prize);
  return {
    deck: vault.deck, opened: vault.opened | (1 << position),
    remaining: vault.remaining - (prize === 'cartridge' ? 0 : 1), bank,
  };
}

export function dgCost(mode: DgMode) {
  if (mode === 'normal') return 1;
  if (mode === 'buy') return DG_BUY_COST;
  throw Error('Invalid DEAD OR GOLD mode');
}

export function dgStart(mode: DgMode, draw: DgDraw) {
  dgCost(mode);
  const grid = mode === 'normal' ? dgSpin(draw) : null;
  const score = grid && dgScore(grid);
  const vault = !score || score.bonus ? dgVault(draw) : null;
  return { grid, score, vault };
}

export function dgReturnTenths(score: ReturnType<typeof dgScore> | null, vault: DgVault | null) {
  if ((!score || score.bonus) !== !!vault || (vault && vault.remaining !== 0)) {
    throw Error('Incomplete or inconsistent DEAD OR GOLD round');
  }
  return Math.min(DG_MAX_WIN * 10, (score?.baseTenths ?? 0) + (vault?.bank ?? 0) * 10);
}

// Supply the selected stake in cents, never the purchase price. Settlement
// happens once through the common roundPrecision contract after the last shot.
export function dgAwardParts(stakeCents: bigint, totalTenths: number) {
  if (stakeCents <= 0n || !Number.isSafeInteger(totalTenths) || totalTenths < 0 || totalTenths > DG_MAX_WIN * 10) {
    throw Error('Invalid DEAD OR GOLD amount');
  }
  return { numerator: stakeCents * BigInt(totalTenths), denominator: 10n };
}
