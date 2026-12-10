// «Бар Миры» round: the saved record, deterministic replay and the exact award.
// The round has no player choices: one paid start plays the base spin and, after
// three or more bells, the whole «Смена Миры» bonus. The saved record holds only the
// stake and the sequence of random draws; grids, orders, shift and payout are
// recomputed from it with the pure rules in miraBarMath.ts. The server extends the
// draw sequence with fresh randomness; validation replays it and requires every
// draw to be in range and fully consumed.
// The record keeps the rules version it was accepted under. New rounds use
// MB_RULES_VERSION; a version 1 record is replayed and settled with version 1 rules.
import { validGameStake } from './gameStakes.ts';
import {
  MIRA_BAR_GAME, MB_MAX_BONUS_SPINS, MB_MAX_WIN, MB_RULES_VERSION, MB_RULES_VERSIONS, MB_STRIPS_BY_RULES, MB_TIERS,
  mbPlayRound, validMbRulesVersion, type MbRandom, type MbRound, type MbRulesVersion,
} from './miraBarMath.ts';

export { MIRA_BAR_GAME, MB_RULES_VERSION, validMbRulesVersion, type MbRulesVersion } from './miraBarMath.ts';
export const MIRA_BAR_TITLE = 'Бар Миры';
/** The host sends the newest rules version it can replay: '2' now; '1' marks a host that only knows version 1. */
export const MIRA_BAR_CLIENT_HEADER = 'X-Royal-Mira-Bar';
// Base spin: five stops and one shaker reveal. Bonus start: one new order per tier,
// three draws each. Every free spin: five stops, one reveal and at most one new
// order per tier. The bound only rejects corrupt records.
export const MB_MAX_DRAWS = 6 + 3 * MB_TIERS.length + MB_MAX_BONUS_SPINS * (6 + 3 * MB_TIERS.length);
const MB_MAX_DRAW_RANGE = Math.max(...MB_RULES_VERSIONS.flatMap(v => [...MB_STRIPS_BY_RULES[v].base, ...MB_STRIPS_BY_RULES[v].bonus].map(s => s.length)), 100);

export class MiraBarMoveError extends Error {}

// The round has no options; the settings object is empty and reserved for later versions.
export type MiraBarSettings = Record<string, never>;
export type MiraBarRound = Readonly<{ version: MbRulesVersion; stakeUnits: string; draws: readonly number[] }>;

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const incompatible = () => new MiraBarMoveError('Раунд «Бара Миры» несовместим с правилами.');

export const validMiraBarSettings = (v: unknown): v is MiraBarSettings => plain(v) && Object.keys(v).length === 0;
export const validMiraBarStake = (v: unknown): v is string => validGameStake(v);

// ---------- replay ----------

export type MiraBarReplay = Readonly<{ round: MiraBarRound; play: MbRound }>;
class OutOfDraws extends Error {}

/**
 * Replays the record. Without `extend` the record must be complete and consistent:
 * every draw in range and all draws consumed. With `extend` the replay continues past
 * the saved draws with fresh randomness and returns the extended record.
 */
export function replayMiraBar(value: unknown, extend?: MbRandom): MiraBarReplay {
  if (!plain(value) || Object.keys(value).sort().join(',') !== 'draws,stakeUnits,version') throw incompatible();
  const r = value as MiraBarRound;
  if (!validMbRulesVersion(r.version) || !validMiraBarStake(r.stakeUnits) || !Array.isArray(r.draws) || r.draws.length > MB_MAX_DRAWS
    || !r.draws.every(d => int(d, 0, MB_MAX_DRAW_RANGE - 1))) throw incompatible();
  const draws = [...r.draws];
  let cursor = 0;
  const random: MbRandom = max => {
    if (!int(max, 1, MB_MAX_DRAW_RANGE)) throw Error('Invalid Mira Bar draw range');
    if (cursor === draws.length) {
      if (!extend) throw new OutOfDraws();
      const fresh = extend(max);
      if (!int(fresh, 0, max - 1)) throw Error('Invalid Mira Bar randomness');
      draws.push(fresh);
    }
    const v = draws[cursor++];
    if (v >= max) throw incompatible();
    return v;
  };
  try {
    const play = mbPlayRound(random, r.version);
    if (cursor !== draws.length || draws.length > MB_MAX_DRAWS) throw incompatible();
    return { round: { version: r.version, stakeUnits: r.stakeUnits, draws }, play };
  } catch (error) {
    if (error instanceof OutOfDraws) throw incompatible();
    throw error;
  }
}

// ---------- award ----------

/** Exact award in cents as a fraction: stake × round hundredths / 100, capped at MB_MAX_WIN stakes. */
export function miraBarAwardParts(replay: MiraBarReplay): { numerator: bigint; denominator: bigint } {
  const stake = BigInt(replay.round.stakeUnits), hundredths = BigInt(replay.play.totalHundredths);
  if (hundredths < 0n) throw Error('Negative Mira Bar award');
  let numerator = stake * hundredths, denominator = 100n;
  const cap = stake * BigInt(MB_MAX_WIN);
  if (numerator > cap * denominator) { numerator = cap; denominator = 1n; }
  return { numerator, denominator };
}

// ---------- result ----------

export function readMiraBar(value: unknown, extend?: MbRandom) {
  const replay = replayMiraBar(value, extend);
  const award = miraBarAwardParts(replay);
  return { ...replay, ended: true as const, actions: [] as const, baseCreditUnits: String(award.numerator / award.denominator) } as const;
}
export type MiraBarResult = ReturnType<typeof readMiraBar>;

export const validMiraBarRound = (value: unknown): value is MiraBarRound => { try { readMiraBar(value); return true; } catch { return false; } };

/** The only transition: a paid start plays the complete round under the current rules. Randomness is supplied by the caller. */
export function startMiraBar(settings: unknown, stakeUnits: unknown, draw: MbRandom): MiraBarResult {
  if (!validMiraBarSettings(settings) || !validMiraBarStake(stakeUnits)) throw new MiraBarMoveError('Недопустимая ставка «Бара Миры».');
  return readMiraBar({ version: MB_RULES_VERSION, stakeUnits, draws: [] }, draw);
}
