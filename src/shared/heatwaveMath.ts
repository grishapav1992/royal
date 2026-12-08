// HEATWAVE: original Royal heist slot model, rules version 1.
// Pure rules and transitions only. The server supplies randomness, the wallet
// and persistence. Every random choice goes through one integer draw so that
// the exact model, the sampler and the server replay share the same code.
// No imports: Node can load this file directly for qualification scripts.

export const HEATWAVE_GAME = 'studio-heatwave' as const;
export const HW_RULES_VERSION = 1 as const;
export const HW_COLS = 5, HW_ROWS = 3, HW_CELLS = 15;
// Win cap in stakes for a whole round. The model proves the largest possible round
// (45 bags of 50 units, clean getaway ×12, top unit value, best lines) stays below it,
// so the cap never binds and the exact expectation is not distorted.
export const HW_MAX_WIN = 10000;

export type HwRandom = (maximum: number) => number;
export type HwMode = 'normal' | 'hot' | 'heist' | 'bank';
export type HwGroup = 'normal' | 'hot' | 'heist' | 'bank';

// Symbols: five paying, WILD mask, phone with a tip (scatter), siren (no line pay).
export const HW_SYMBOLS = ['glasses', 'gold', 'watch', 'diamond', 'car', 'wild', 'phone', 'siren'] as const;
export const HW_WILD = 5, HW_PHONE = 6, HW_SIREN = 7;

// Line pays in hundredths of the TOTAL stake for 3, 4 and 5 symbols from the left.
// One stake funds all 20 lines; the price never grows with lines.
export const HW_PAYTABLE: readonly (readonly [number, number, number])[] = [
  [15, 45, 120],   // glasses
  [15, 60, 150],   // gold
  [30, 90, 240],   // watch
  [45, 150, 450],  // diamond
  [75, 300, 1200], // car
  [0, 0, 3000],    // five WILD masks
];

export const HW_LINES: readonly (readonly number[])[] = [
  [1, 1, 1, 1, 1], [0, 0, 0, 0, 0], [2, 2, 2, 2, 2], [0, 1, 2, 1, 0], [2, 1, 0, 1, 2],
  [0, 0, 1, 0, 0], [2, 2, 1, 2, 2], [1, 0, 0, 0, 1], [1, 2, 2, 2, 1], [0, 1, 1, 1, 0],
  [2, 1, 1, 1, 2], [1, 0, 1, 0, 1], [1, 2, 1, 2, 1], [0, 1, 0, 1, 0], [2, 1, 2, 1, 2],
  [1, 1, 0, 1, 1], [1, 1, 2, 1, 1], [0, 2, 0, 2, 0], [2, 0, 2, 0, 2], [0, 2, 2, 2, 0],
];

// Reel strip composition per mode: counts of [glasses, gold, watch, diamond, car, wild, phone, siren].
// "hot" (Горячий район) costs 1.5 stakes and carries about twice as many phones.
export const HW_REEL_COUNTS: Record<'normal' | 'hot', readonly (readonly number[])[]> = {
  normal: [
    [17, 16, 11, 8, 5, 0, 2, 3],
    [16, 15, 11, 8, 5, 2, 2, 3],
    [16, 15, 11, 8, 5, 2, 2, 3],
    [16, 15, 11, 8, 5, 2, 2, 3],
    [17, 16, 11, 8, 5, 0, 2, 3],
  ],
  hot: [
    [16, 15, 11, 8, 5, 0, 3, 4],
    [16, 15, 11, 8, 5, 2, 2, 4],
    [15, 15, 11, 8, 5, 2, 3, 4],
    [16, 15, 11, 8, 5, 2, 2, 4],
    [16, 15, 11, 8, 5, 0, 3, 4],
  ],
};

// Deterministic strip layout: phones, sirens and WILDs evenly spaced (never two
// phones or two sirens in one 3-row window), ordinary symbols interleaved by
// largest remainder so equal symbols do not clump.
export function hwBuildStrip(counts: readonly number[]): number[] {
  const length = counts.reduce((a, b) => a + b, 0);
  const strip: number[] = Array(length).fill(-1);
  const place = (symbol: number, count: number, offset: number) => {
    for (let i = 0; i < count; i++) {
      let pos = Math.floor(offset + (i * length) / count) % length;
      while (strip[pos] !== -1) pos = (pos + 1) % length;
      strip[pos] = symbol;
    }
  };
  place(HW_PHONE, counts[HW_PHONE], 0);
  place(HW_SIREN, counts[HW_SIREN], Math.floor(length / (2 * Math.max(1, counts[HW_SIREN]))) + 1);
  place(HW_WILD, counts[HW_WILD], Math.floor(length / 3) + 2);
  const ordinary = [0, 1, 2, 3, 4];
  const total = ordinary.reduce((a, s) => a + counts[s], 0);
  const used = ordinary.map(() => 0);
  let filled = 0;
  for (let pos = 0; pos < length; pos++) {
    if (strip[pos] !== -1) continue;
    filled++;
    let best = 0, bestScore = -Infinity;
    ordinary.forEach((s, i) => {
      const score = (counts[s] * filled) / total - used[i];
      if (used[i] < counts[s] && score > bestScore) { bestScore = score; best = i; }
    });
    used[best]++;
    strip[pos] = ordinary[best];
  }
  return strip;
}

export const HW_STRIPS: Record<'normal' | 'hot', number[][]> = {
  normal: HW_REEL_COUNTS.normal.map(hwBuildStrip),
  hot: HW_REEL_COUNTS.hot.map(hwBuildStrip),
};

// Paid modes. cost is in hundredths of the selected stake and is shown before acceptance.
export const HW_MODES: Record<HwMode, { costHundredths: number; group: HwGroup }> = {
  normal: { costHundredths: 100, group: 'normal' },
  hot: { costHundredths: 150, group: 'hot' },
  heist: { costHundredths: 7000, group: 'heist' },  // Купить наводку: full heist from the jeweller, 3 bags
  bank: { costHundredths: 4000, group: 'bank' },    // Сразу в банк: only the bank, 6 bags, 3 stars
};

// ---------- base spin ----------

export type HwLineWin = { line: number; symbol: number; count: number; payHundredths: number };

export function hwLineWins(grid: readonly number[]): HwLineWin[] {
  const wins: HwLineWin[] = [];
  HW_LINES.forEach((rows, line) => {
    const symbols = rows.map((row, col) => grid[row * HW_COLS + col]);
    const pay = hwLinePay(symbols);
    if (pay) wins.push({ line, ...pay });
  });
  return wins;
}

// Best of the WILD-only run and the substituted run of the first ordinary symbol.
export function hwLinePay(symbols: readonly number[]): { symbol: number; count: number; payHundredths: number } | null {
  let wildRun = 0;
  while (wildRun < 5 && symbols[wildRun] === HW_WILD) wildRun++;
  const wildPay = wildRun >= 3 ? HW_PAYTABLE[HW_WILD][wildRun - 3] : 0;
  let best: { symbol: number; count: number; payHundredths: number } | null =
    wildPay ? { symbol: HW_WILD, count: wildRun, payHundredths: wildPay } : null;
  const first = symbols.find((s) => s !== HW_WILD);
  if (first !== undefined && first < HW_WILD) {
    let count = 0;
    while (count < 5 && (symbols[count] === first || symbols[count] === HW_WILD)) count++;
    const pay = count >= 3 ? HW_PAYTABLE[first][count - 3] : 0;
    if (pay > (best?.payHundredths ?? 0)) best = { symbol: first, count, payHundredths: pay };
  }
  return best;
}

export type HwBaseSpin = { stops: number[]; grid: number[]; wins: HwLineWin[]; lineHundredths: number; phones: number; sirens: number };

export function hwBaseSpin(mode: 'normal' | 'hot', random: HwRandom): HwBaseSpin {
  const strips = HW_STRIPS[mode];
  const stops = strips.map((strip) => random(strip.length));
  const grid: number[] = Array(HW_CELLS);
  for (let col = 0; col < HW_COLS; col++)
    for (let row = 0; row < HW_ROWS; row++) grid[row * HW_COLS + col] = strips[col][(stops[col] + row) % strips[col].length];
  const wins = hwLineWins(grid);
  return {
    stops, grid, wins,
    lineHundredths: wins.reduce((a, w) => a + w.payHundredths, 0),
    phones: grid.filter((s) => s === HW_PHONE).length,
    sirens: grid.filter((s) => s === HW_SIREN).length,
  };
}

// ---------- heist ----------

export const HW_CREW = ['hacker', 'driver', 'safecracker', 'muscle'] as const;
export type HwCrewMember = (typeof HW_CREW)[number];
// The six two-member crews, in a fixed order used by calibration tables.
export const HW_CREWS: readonly (readonly [HwCrewMember, HwCrewMember])[] = [
  ['hacker', 'safecracker'], ['hacker', 'driver'], ['hacker', 'muscle'],
  ['driver', 'safecracker'], ['safecracker', 'muscle'], ['driver', 'muscle'],
];

// Jeweller, casino yacht, bank. Per respin every empty cell gains a bag with
// bagPerMille/1000; one siren check per respin with sirenPerMille/1000.
export const HW_OBJECTS = [
  { target: 6, bagPerMille: 70, sirenPerMille: 90, startBags: 0 },
  { target: 7, bagPerMille: 70, sirenPerMille: 110, startBags: 3 },
  { target: 8, bagPerMille: 70, sirenPerMille: 130, startBags: 3 },
] as const;
export const HW_RESPINS = 3;
export const HW_STAR_MULT = [1, 2, 3, 5, 8] as const; // stars 0..4
export const HW_CLEAN_MULT = 12;                       // clean getaway after a successful fifth step
export const HW_RAID_SHARE = { normal: [1, 2], driver: [3, 4] } as const; // share kept in a raid
// Bag values in loot units. Money value of one unit depends on the entry and crew (calibration).
export const HW_BAG_UNITS = [1, 2, 3, 5, 10, 20, 50] as const;
export const HW_BAG_WEIGHTS = [400, 250, 150, 100, 60, 30, 10] as const; // per 1000

export type HwHeist = {
  group: HwGroup;
  entry: string;            // calibration key, for example "b3s1" or "bank"
  crew: number;             // index into HW_CREWS
  object: number;           // 0 jeweller, 1 yacht, 2 bank
  grid: number[];           // loot units per cell, 0 = empty
  respins: number;
  stars: number;            // 0..4 while running
  spareUsed: boolean;       // hacker: one extra respin per object
  tankUsed: boolean;        // muscle: blocks the first raid
  bankedUnits: number;      // loot from finished objects
  phase: 'running' | 'decision' | 'complete';
  outcome: 'none' | 'raid' | 'escaped' | 'clean';
  // Final factor applied to the loot: multiplier × share as a fraction.
  factorNumerator: number;
  factorDenominator: number;
};

const has = (h: HwHeist, member: HwCrewMember) => HW_CREWS[h.crew].includes(member);
const target = (h: HwHeist, object: number) => HW_OBJECTS[object].target - (has(h, 'safecracker') ? 1 : 0);
export const hwRaidShare = (h: HwHeist): readonly [number, number] => (has(h, 'driver') ? HW_RAID_SHARE.driver : HW_RAID_SHARE.normal);

export function hwDrawBag(random: HwRandom): number {
  let roll = random(1000);
  for (let i = 0; i < HW_BAG_UNITS.length; i++) { if (roll < HW_BAG_WEIGHTS[i]) return HW_BAG_UNITS[i]; roll -= HW_BAG_WEIGHTS[i]; }
  throw Error('Invalid bag weights');
}

function placeBags(grid: number[], count: number, random: HwRandom) {
  for (let i = 0; i < count; i++) {
    const empty = grid.flatMap((v, pos) => (v ? [] : [pos]));
    if (!empty.length) return;
    grid[empty[random(empty.length)]] = hwDrawBag(random);
  }
}

export function hwStartHeist(group: HwGroup, entry: string, crew: number, object: number, startBags: number, stars: number, random: HwRandom): HwHeist {
  if (!Number.isInteger(crew) || crew < 0 || crew >= HW_CREWS.length) throw Error('Invalid crew');
  const grid = Array(HW_CELLS).fill(0);
  placeBags(grid, startBags, random);
  return {
    group, entry, crew, object, grid, respins: HW_RESPINS, stars: Math.min(stars, 3), spareUsed: false, tankUsed: false,
    bankedUnits: 0, phase: 'running', outcome: 'none', factorNumerator: 1, factorDenominator: 1,
  };
}

const lootOnGrid = (h: HwHeist) => h.grid.reduce((a, v) => a + v, 0);
export const hwLootUnits = (h: HwHeist) => h.bankedUnits + lootOnGrid(h);

function finishNormally(h: HwHeist) {
  h.phase = 'decision'; h.outcome = 'escaped';
  h.factorNumerator = HW_STAR_MULT[h.stars]; h.factorDenominator = 1;
}

// One respin of the current object. Returns the new state; input is not mutated.
export function hwRespin(value: HwHeist, random: HwRandom): HwHeist {
  if (value.phase !== 'running') throw Error('Heist is not running');
  const h: HwHeist = { ...value, grid: [...value.grid] };
  const object = HW_OBJECTS[h.object];
  let landed = 0;
  for (let pos = 0; pos < HW_CELLS; pos++)
    if (!h.grid[pos] && random(1000) < object.bagPerMille) { h.grid[pos] = hwDrawBag(random); landed++; }
  if (random(1000) < object.sirenPerMille) {
    if (h.stars === 4) {
      if (has(h, 'muscle') && !h.tankUsed) h.tankUsed = true;
      else {
        const [a, b] = hwRaidShare(h);
        h.phase = 'complete'; h.outcome = 'raid';
        h.factorNumerator = HW_STAR_MULT[4] * a; h.factorDenominator = b;
        return h;
      }
    } else h.stars++;
  }
  h.respins = landed ? HW_RESPINS : h.respins - 1;
  if (!h.respins && has(h, 'hacker') && !h.spareUsed) { h.respins = 1; h.spareUsed = true; }
  const bags = h.grid.filter(Boolean).length;
  if (h.respins && bags < HW_CELLS) return h;
  if (bags >= target(h, h.object) && h.object < 2) {
    h.bankedUnits += lootOnGrid(h);
    h.object++;
    h.grid = Array(HW_CELLS).fill(0);
    placeBags(h.grid, HW_OBJECTS[h.object].startBags, random);
    h.respins = HW_RESPINS; h.spareUsed = false;
    return h;
  }
  finishNormally(h);
  return h;
}

// "Ещё заход": a fair step. With probability p the multiplier rises one step
// (or to the clean getaway from four stars); otherwise a raid keeps the crew's
// share of the current value. p·r + (1−p)·share = 1, so the expected value of
// the round does not depend on whether or how often the player continues.
export function hwGambleOdds(h: HwHeist): { numerator: number; denominator: number } {
  const [fa, fb] = hwRaidShare(h);
  const m0 = HW_STAR_MULT[h.stars], m1 = h.stars < 4 ? HW_STAR_MULT[h.stars + 1] : HW_CLEAN_MULT;
  // p = (1 − fa/fb) / (m1/m0 − fa/fb) = (fb − fa)·m0 / (m1·fb − fa·m0)
  return { numerator: (fb - fa) * m0, denominator: m1 * fb - fa * m0 };
}

export function hwDecide(value: HwHeist, choice: 'leave' | 'continue', random: HwRandom): HwHeist {
  if (value.phase !== 'decision') throw Error('No decision pending');
  const h: HwHeist = { ...value, grid: [...value.grid] };
  if (choice === 'leave') { h.phase = 'complete'; return h; }
  const odds = hwGambleOdds(h);
  if (random(odds.denominator) < odds.numerator) {
    if (h.stars < 4) { h.stars++; h.factorNumerator = HW_STAR_MULT[h.stars]; h.factorDenominator = 1; return h; }
    h.phase = 'complete'; h.outcome = 'clean'; h.factorNumerator = HW_CLEAN_MULT; h.factorDenominator = 1; return h;
  }
  const [a, b] = hwRaidShare(h);
  h.phase = 'complete'; h.outcome = 'raid';
  h.factorNumerator = HW_STAR_MULT[h.stars] * a; h.factorDenominator = b;
  return h;
}

// Entry of a triggered heist: 3..5 phones give 3..5 starting bags; sirens on the
// triggering spin give up to two starting stars.
export const hwTriggerEntry = (phones: number, sirens: number) => `b${Math.min(phones, 5)}s${Math.min(sirens, 2)}`;
export function hwEntryStart(entry: string): { object: number; bags: number; stars: number } {
  if (entry === 'heist') return { object: 0, bags: 3, stars: 0 };
  if (entry === 'bank') return { object: 2, bags: 6, stars: 3 };
  const m = /^b([345])s([012])$/.exec(entry);
  if (!m) throw Error('Invalid heist entry');
  return { object: 0, bags: Number(m[1]), stars: Number(m[2]) };
}
