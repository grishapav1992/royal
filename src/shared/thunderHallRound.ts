// «Чертог грома» round: the saved record, deterministic replay and the exact award.
// The record holds only the player's input (mode), the stake, the charged price and
// the sequence of random draws. Fields, tumbles, orbs, free spins and the payout are
// recomputed from it with the pure rules in thunderHallMath.ts. The whole round,
// every free spin included, is resolved when it starts: there are no paid or free
// moves afterwards, so reconnecting can never debit again or change the outcome.
// Validation replays the draws and requires every draw to be in range and used.
import { validGameStake } from './gameStakes.ts';
import {
  THUNDER_GAME, TH_CELLS, TH_MAX_FREE_SPINS, TH_MAX_TUMBLES, TH_MAX_WIN, TH_MODES, TH_RULES_VERSION,
  thPlayRound, type ThMode, type ThRandom, type ThRound,
} from './thunderHallMath.ts';

export { THUNDER_GAME, TH_RULES_VERSION } from './thunderHallMath.ts';
export const THUNDER_TITLE = 'Чертог грома';
export const THUNDER_CLIENT_HEADER = 'X-Royal-Thunder-Hall';
export const TH_MODE_LIST: readonly ThMode[] = ['normal', 'double', 'buy'];
// Largest possible record: the base spin and 75 free spins, each with 30 cells and
// 60 refills of 30 cells, two draws for an orb cell. Real rounds use a few hundred.
export const TH_MAX_DRAWS = (1 + TH_MAX_FREE_SPINS) * TH_CELLS * (1 + TH_MAX_TUMBLES) * 2;
// The largest weight-table total; every draw range must stay below it.
const TH_MAX_RANGE = 100000;

export class ThunderMoveError extends Error {}

export type ThunderSettings = { thunderHall: { mode: ThMode } };
export type ThunderRound = Readonly<{
  version: typeof TH_RULES_VERSION;
  stakeUnits: string;
  mode: ThMode;
  priceUnits: string;
  draws: readonly number[];
}>;

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const keyed = (v: Record<string, unknown>, list: string) => Object.keys(v).sort().join(',') === list.split(',').sort().join(',');
const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const invalid = () => new ThunderMoveError('Раунд «Чертога грома» несовместим с правилами.');

export const validThunderMode = (v: unknown): v is ThMode => typeof v === 'string' && (TH_MODE_LIST as readonly string[]).includes(v);
export function validThunderSettings(v: unknown): v is ThunderSettings {
  return plain(v) && keyed(v, 'thunderHall') && plain(v.thunderHall) && keyed(v.thunderHall, 'mode') && validThunderMode(v.thunderHall.mode);
}
export const validThunderStake = (v: unknown): v is string => validGameStake(v);

/** Complete price of the paid round in cents, shown before acceptance. «Двойной шанс» rounds up to a whole cent. */
export function thunderPrice(mode: ThMode, stakeUnits: string): string {
  if (!validThunderMode(mode) || !validThunderStake(stakeUnits)) throw new ThunderMoveError('Недопустимая ставка или режим.');
  const cost = BigInt(TH_MODES[mode].costMilli), stake = BigInt(stakeUnits);
  return String((stake * cost + 999n) / 1000n);
}

// ---------- replay ----------

class OutOfDraws extends Error {}

export type ThunderReplay = Readonly<{ round: ThunderRound; play: ThRound }>;

/**
 * Replays the record. Without `extend` the record must be complete: every draw in
 * range and all draws consumed. With `extend` the replay draws fresh randomness past
 * the saved draws and returns the extended record.
 */
export function replayThunder(value: unknown, extend?: ThRandom): ThunderReplay {
  if (!plain(value) || !keyed(value, 'version,stakeUnits,mode,priceUnits,draws')) throw invalid();
  const r = value as ThunderRound;
  if (r.version !== TH_RULES_VERSION || !validThunderMode(r.mode) || !validThunderStake(r.stakeUnits) || r.priceUnits !== thunderPrice(r.mode, r.stakeUnits)
    || !Array.isArray(r.draws) || r.draws.length > TH_MAX_DRAWS || !r.draws.every(d => int(d, 0, TH_MAX_RANGE - 1))) throw invalid();
  const draws = [...r.draws];
  let cursor = 0;
  const random: ThRandom = max => {
    if (!int(max, 1, TH_MAX_RANGE)) throw Error('Invalid Thunder Hall draw range');
    if (cursor === draws.length) {
      if (!extend) throw new OutOfDraws();
      const fresh = extend(max);
      if (!int(fresh, 0, max - 1)) throw Error('Invalid Thunder Hall randomness');
      draws.push(fresh);
    }
    const v = draws[cursor++];
    if (v >= max) throw invalid();
    return v;
  };
  try {
    const play = thPlayRound(r.mode, random);
    if (cursor !== draws.length || draws.length > TH_MAX_DRAWS) throw invalid();
    return { round: { ...r, draws }, play };
  } catch (error) {
    if (error instanceof OutOfDraws) throw invalid();
    throw error;
  }
}

// ---------- award ----------

/**
 * Exact award in cents as a fraction: price × totalMilli / costMilli, where totalMilli
 * is the whole round in thousandths of the nominal stake, already capped at 5000
 * stakes. Every award is proportional to the charged price, so the normalized reward
 * and the RTP are the same at every cent. For «Двойной шанс» the cap is therefore
 * 4000 prices: at least 5000 stakes, at most about 5231 at $0.13 (price $0.17).
 */
export function thunderAwardParts(replay: ThunderReplay): { numerator: bigint; denominator: bigint } {
  const { round, play } = replay;
  return { numerator: BigInt(round.priceUnits) * BigInt(play.totalMilli), denominator: BigInt(TH_MODES[round.mode].costMilli) };
}
// Whole-stake bound on the largest award over every allowed stake: «Двойной шанс» at
// $0.13 costs $0.17 and can pay 4000 × $0.17 = 5230.77 stakes. The test checks every cent.
export const TH_RESERVE_FACTOR = 5231;
export const thunderMaxAwardUnits = (mode: ThMode, stakeUnits: string) => BigInt(thunderPrice(mode, stakeUnits)) * BigInt(TH_MAX_WIN) * 1000n / BigInt(TH_MODES[mode].costMilli);

// ---------- result ----------

export function readThunder(value: unknown, extend?: ThRandom) {
  const replay = replayThunder(value, extend);
  const award = thunderAwardParts(replay);
  return { ...replay, revision: 1, ended: true, actions: [] as const, baseCreditUnits: String(award.numerator / award.denominator) } as const;
}
export type ThunderResult = ReturnType<typeof readThunder>;

export const validThunderRound = (value: unknown): value is ThunderRound => { try { readThunder(value); return true; } catch { return false; } };

/** Starts and resolves the whole paid round. Randomness is supplied by the caller. */
export function startThunder(settings: unknown, stakeUnits: unknown, draw: ThRandom): ThunderResult {
  if (!validThunderSettings(settings) || !validThunderStake(stakeUnits)) throw new ThunderMoveError('Недопустимая ставка или режим «Чертога грома».');
  const mode = settings.thunderHall.mode;
  return readThunder({ version: TH_RULES_VERSION, stakeUnits, mode, priceUnits: thunderPrice(mode, stakeUnits), draws: [] }, draw);
}
