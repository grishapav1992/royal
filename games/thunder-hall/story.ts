// «Чертог грома»: the confirmed record replayed into what the player sees, spin by spin.
// Nothing here decides an outcome: every field, tumble and free spin comes from the server's draws.
import {
  TH_CAP_MILLI, TH_COLS, TH_FREE_AWARD, TH_MODES, TH_PAYTABLE, TH_SCATTER, TH_SYMBOLS, TH_TRIGGER_SCATTERS, thBand, thBaseSpinMilli,
  thFreeSpinMilli, thIsOrb, thOrbValue, thScatterPay, type ThBonus, type ThMode, type ThSpin,
} from '../../src/shared/thunderHallMath';
import { readThunder } from '../../src/shared/thunderHallRound';

export type ThSpinStory = Readonly<{
  /** 0 is the paid spin; free spins follow. A bought bonus has no paid spin. */
  index: number; free: boolean; spin: ThSpin;
  /** Value credited by this spin before the round cap, in thousandths of the nominal stake. */
  milli: number; scatterMilli: number;
  multiplierBefore: number; multiplierAfter: number;
  awardedAfter: number; playedAfter: number; extraSpins: number;
  /** Running round total after this spin, already capped. */
  totalAfter: number;
}>;

export type ThStory = Readonly<{
  mode: ThMode; stakeUnits: string; priceUnits: string; costMilli: number;
  spins: readonly ThSpinStory[]; triggered: boolean; capped: boolean; totalMilli: number;
  /** The credit before the final precision ticket; the server's settled amount may be one cent above it. */
  baseCreditUnits: string;
}>;

export function thunderStory(record: unknown): ThStory {
  const result = readThunder(record);
  const { round, play } = result, costMilli = TH_MODES[round.mode].costMilli;
  const spins: ThSpinStory[] = [];
  let bonus: ThBonus | null = round.mode === 'buy' ? { awarded: TH_FREE_AWARD, played: 0, multiplier: 0 } : null, total = 0;
  play.spins.forEach((spin, index) => {
    const free = round.mode === 'buy' || index > 0;
    if (!free) {
      const milli = thBaseSpinMilli(spin);
      total = Math.min(TH_CAP_MILLI, total + milli);
      if (spin.scatters >= TH_TRIGGER_SCATTERS && total < TH_CAP_MILLI) bonus = { awarded: TH_FREE_AWARD, played: 0, multiplier: 0 };
      spins.push({ index, free, spin, milli, scatterMilli: thScatterPay(spin.scatters), multiplierBefore: 0, multiplierAfter: 0,
        awardedAfter: bonus?.awarded ?? 0, playedAfter: 0, extraSpins: 0, totalAfter: total });
      return;
    }
    if (!bonus) throw Error('Free spin without a bonus');
    const before = bonus, step = thFreeSpinMilli(spin, before);
    bonus = step.bonus;
    total = Math.min(TH_CAP_MILLI, total + step.milli);
    spins.push({ index, free, spin, milli: step.milli, scatterMilli: 0, multiplierBefore: before.multiplier, multiplierAfter: bonus.multiplier,
      awardedAfter: bonus.awarded, playedAfter: bonus.played, extraSpins: bonus.awarded - before.awarded, totalAfter: total });
  });
  if (total !== play.totalMilli) throw Error('Thunder Hall story differs from the confirmed round');
  return { mode: round.mode, stakeUnits: round.stakeUnits, priceUnits: round.priceUnits, costMilli, spins, triggered: play.triggered,
    capped: play.capped, totalMilli: play.totalMilli, baseCreditUnits: result.baseCreditUnits };
}

// ---------- names, art and amounts ----------

export const SYMBOL_NAMES: readonly string[] = [
  'Руна льда', 'Руна леса', 'Руна тени', 'Руна солнца', 'Руна огня',
  'Топор', 'Щит', 'Ворон', 'Рог с мёдом', 'Шлем', 'Иггдрасиль',
];
const ART = '/assets/thunder-hall/';
export const BACKDROP = ART + 'hall.webp', BRIDGE = ART + 'bridge.webp', EMBLEM = ART + 'emblem.webp', BOLT = ART + 'bolt.webp';
export const THOR_IDLE = ART + 'thor-idle.webp', THOR_STRIKE = ART + 'thor-strike.webp';
export const symbolArt = (cell: number) => ART + 'sym-' + TH_SYMBOLS[cell] + '.webp';
export const symbolName = (cell: number) => thIsOrb(cell) ? 'Руна-множитель' : SYMBOL_NAMES[cell] ?? '';

export type OrbColour = 'blue' | 'green' | 'violet' | 'red' | 'gold';
export const orbColour = (value: number): OrbColour => value >= 250 ? 'gold' : value >= 50 ? 'red' : value >= 15 ? 'violet' : value >= 6 ? 'green' : 'blue';
export const ORB_GLOW: Readonly<Record<OrbColour, string>> = { blue: '#4cc3ff', green: '#45e08a', violet: '#b46bff', red: '#ff5a4d', gold: '#ffd36b' };
export const orbArt = (value: number) => ART + 'orb-' + orbColour(value) + '.webp';
export { thIsOrb, thOrbValue, thBand };
export const isScatter = (cell: number) => cell === TH_SCATTER;
export const position = (p: number) => ({ col: p % TH_COLS, row: Math.floor(p / TH_COLS) });

/** Exact cents of a milli-stake amount at the charged price, kept fractional for display only. */
export const centsOf = (story: Pick<ThStory, 'priceUnits' | 'costMilli'>, milli: number) => Number(story.priceUnits) * milli / story.costMilli;
/** Pays of a symbol for 8–9, 10–11 and 12+ as multiples of the stake. */
export const paysOf = (symbol: number) => TH_PAYTABLE[symbol].map(milli => milli / 1000);

/** Win scale relative to the nominal stake: the big-win plate starts at 20 stakes. */
export type WinTier = 'none' | 'small' | 'big' | 'mighty' | 'legend';
export const tierOf = (milli: number): WinTier => milli <= 0 ? 'none' : milli >= 100000 ? 'legend' : milli >= 50000 ? 'mighty' : milli >= 20000 ? 'big' : 'small';
export const TIER_TITLES: Readonly<Record<Exclude<WinTier, 'none' | 'small'>, string>> = { big: 'Крупный выигрыш', mighty: 'Могучий выигрыш', legend: 'Легендарный выигрыш' };

/** A calm field shown before the first round of this visit; no outcome is implied by it. */
export const DEFAULT_GRID: readonly number[] = [
  9, 3, 7, 0, 5, 8,
  1, 6, 2, 4, 9, 0,
  5, 8, 10, 3, 1, 7,
  2, 0, 6, 9, 4, 3,
  7, 4, 1, 8, 6, 2,
];
