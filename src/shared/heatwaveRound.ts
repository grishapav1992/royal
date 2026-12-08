// HEATWAVE round: the saved record, deterministic replay, actions and the exact award.
// The saved record holds only the player's inputs (mode, crew, decisions) and the
// sequence of random draws. Everything else (grids, bags, stars, outcome, payout)
// is recomputed from it with the pure rules in heatwaveMath.ts. The server extends
// the draw sequence with fresh randomness; validation replays it and requires
// every draw to be in range and fully consumed.
import { validGameStake } from './gameStakes.ts';
import {
  HEATWAVE_GAME, HW_CREWS, HW_MAX_WIN, HW_MODES, HW_RULES_VERSION,
  hwBaseSpin, hwDecide, hwEntryStart, hwLootUnits, hwRespin, hwStartHeist, hwTriggerEntry,
  type HwBaseSpin, type HwHeist, type HwMode, type HwRandom,
} from './heatwaveMath.ts';
import { HW_UNIT_NANO, HW_UNIT_SCALE } from './heatwaveCalibration.ts';

export { HEATWAVE_GAME, HW_RULES_VERSION } from './heatwaveMath.ts';
export const HEATWAVE_TITLE = 'HEATWAVE';
export const HEATWAVE_CLIENT_HEADER = 'X-Royal-Heatwave';
export const HW_MOVE_CREW = 'heatwave-crew';
export const HW_MOVE_LEAVE = 'heatwave-leave';
export const HW_MOVE_CONTINUE = 'heatwave-continue';
export const HW_MOVES = [HW_MOVE_CREW, HW_MOVE_LEAVE, HW_MOVE_CONTINUE] as const;
export type HwMove = typeof HW_MOVES[number];
export const HW_MODE_LIST: readonly HwMode[] = ['normal', 'hot', 'heist', 'bank'];
// A heist has at most three objects of at most about 64 respins, each with at most
// 31 draws; the bound only rejects corrupt records and is far above real rounds.
export const HW_MAX_DRAWS = 8000;
// Decisions: at most five successful steps (stars 0..4 to the clean getaway) and one leave.
export const HW_MAX_DECISIONS = 6;
export const HW_MAX_REVISION = 2 + HW_MAX_DECISIONS;

export class HeatwaveMoveError extends Error {}

export type HeatwaveSettings = { heatwave: { mode: HwMode } };
export type HwDecision = 'leave' | 'continue';
export type HeatwaveRound = Readonly<{
  version: typeof HW_RULES_VERSION;
  stakeUnits: string;
  mode: HwMode;
  priceUnits: string;
  crew: number | null;
  decisions: readonly HwDecision[];
  draws: readonly number[];
}>;
export type HwPhase = 'crew' | 'decision' | 'complete';

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const keyed = (v: Record<string, unknown>, list: string) => Object.keys(v).sort().join(',') === list.split(',').sort().join(',');
const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

export const validHeatwaveMode = (v: unknown): v is HwMode => typeof v === 'string' && (HW_MODE_LIST as readonly string[]).includes(v);
export function validHeatwaveSettings(v: unknown): v is HeatwaveSettings {
  return plain(v) && keyed(v, 'heatwave') && plain(v.heatwave) && keyed(v.heatwave, 'mode') && validHeatwaveMode(v.heatwave.mode);
}
export const validHeatwaveStake = (v: unknown): v is string => validGameStake(v);

/** Complete price of the paid round in cents, shown before acceptance. Hot spins round up to a whole cent. */
export function heatwavePrice(mode: HwMode, stakeUnits: string): string {
  if (!validHeatwaveMode(mode) || !validHeatwaveStake(stakeUnits)) throw new HeatwaveMoveError('Недопустимая ставка или режим.');
  const cost = BigInt(HW_MODES[mode].costHundredths), stake = BigInt(stakeUnits);
  return String((stake * cost + 99n) / 100n);
}

// ---------- replay ----------

export type HwRespinStep = Readonly<{ before: HwHeist; after: HwHeist }>;
export type HeatwaveReplay = Readonly<{
  round: HeatwaveRound;
  revision: number;
  phase: HwPhase;
  base: HwBaseSpin | null;
  entry: string | null;
  start: HwHeist | null;       // heist right after the crew choice (starting bags placed)
  respins: readonly HwRespinStep[];
  heist: HwHeist | null;       // final state of the heist so far
}>;

class OutOfDraws extends Error {}

/**
 * Replays the record. Without `extend` the record must be complete and consistent:
 * every draw in range and all draws consumed. With `extend` the replay continues past
 * the saved draws with fresh randomness and returns the extended record.
 */
export function replayHeatwave(value: unknown, extend?: HwRandom): HeatwaveReplay {
  if (!plain(value) || !keyed(value, 'version,stakeUnits,mode,priceUnits,crew,decisions,draws')) throw new HeatwaveMoveError('Раунд HEATWAVE несовместим с правилами.');
  const r = value as HeatwaveRound;
  if (r.version !== HW_RULES_VERSION || !validHeatwaveMode(r.mode) || !validHeatwaveStake(r.stakeUnits) || r.priceUnits !== heatwavePrice(r.mode, r.stakeUnits)
    || !(r.crew === null || int(r.crew, 0, HW_CREWS.length - 1)) || !Array.isArray(r.decisions) || r.decisions.length > HW_MAX_DECISIONS
    || !r.decisions.every(d => d === 'leave' || d === 'continue') || !Array.isArray(r.draws) || r.draws.length > HW_MAX_DRAWS
    || !r.draws.every(d => int(d, 0, 999999)) || r.crew === null && r.decisions.length) throw new HeatwaveMoveError('Раунд HEATWAVE несовместим с правилами.');
  const draws = [...r.draws];
  let cursor = 0;
  const random: HwRandom = max => {
    if (!int(max, 1, 1000000)) throw Error('Invalid HEATWAVE draw range');
    if (cursor === draws.length) {
      if (!extend) throw new OutOfDraws();
      const fresh = extend(max);
      if (!int(fresh, 0, max - 1)) throw Error('Invalid HEATWAVE randomness');
      draws.push(fresh);
    }
    const v = draws[cursor++];
    if (v >= max) throw new HeatwaveMoveError('Раунд HEATWAVE несовместим с правилами.');
    return v;
  };
  try {
    let base: HwBaseSpin | null = null, entry: string | null = null;
    if (r.mode === 'normal' || r.mode === 'hot') {
      base = hwBaseSpin(r.mode, random);
      if (base.phones >= 3) entry = hwTriggerEntry(base.phones, base.sirens);
    } else entry = r.mode;
    let phase: HwPhase = entry ? 'crew' : 'complete', start: HwHeist | null = null, heist: HwHeist | null = null;
    const respins: HwRespinStep[] = [];
    if (entry && r.crew !== null) {
      const at = hwEntryStart(entry);
      heist = start = hwStartHeist(HW_MODES[r.mode].group, entry, r.crew, at.object, at.bags, at.stars, random);
      while (heist.phase === 'running') { const after = hwRespin(heist, random); respins.push({ before: heist, after }); heist = after; }
      for (const decision of r.decisions) {
        if (heist.phase !== 'decision') throw new HeatwaveMoveError('Раунд HEATWAVE несовместим с правилами.');
        heist = hwDecide(heist, decision, random);
      }
      phase = heist.phase === 'complete' ? 'complete' : 'decision';
    } else if (!entry && r.crew !== null) throw new HeatwaveMoveError('Раунд HEATWAVE несовместим с правилами.');
    if (cursor !== draws.length || draws.length > HW_MAX_DRAWS) throw new HeatwaveMoveError('Раунд HEATWAVE несовместим с правилами.');
    const round: HeatwaveRound = { ...r, decisions: [...r.decisions], draws };
    return { round, revision: 1 + (r.crew === null ? 0 : 1) + r.decisions.length, phase, base, entry, start, respins, heist };
  } catch (error) {
    if (error instanceof OutOfDraws) throw new HeatwaveMoveError('Раунд HEATWAVE несовместим с правилами.');
    throw error;
  }
}

// ---------- award ----------

/** Exact award in cents as a fraction: price × A / (cost × SCALE × factorDenominator), capped at HW_MAX_WIN stakes. */
export function heatwaveAwardParts(replay: HeatwaveReplay): { numerator: bigint; denominator: bigint } {
  if (replay.phase !== 'complete') throw new HeatwaveMoveError('Раунд ещё не завершён.');
  const { round, base, heist, entry } = replay;
  const scale = BigInt(HW_UNIT_SCALE), line = BigInt(base?.lineHundredths ?? 0);
  let fn = 1n, fd = 1n, loot = 0n, unit = 0n;
  if (heist) {
    const group = HW_MODES[round.mode].group, table = HW_UNIT_NANO[group]?.[entry!];
    if (!table || round.crew === null) throw Error('Missing HEATWAVE calibration');
    fn = BigInt(heist.factorNumerator); fd = BigInt(heist.factorDenominator); loot = BigInt(hwLootUnits(heist)); unit = BigInt(table[round.crew]);
  }
  // A is the round value in units of 1 / (100 × SCALE × fd) of the base stake.
  const a = line * scale * fd + 100n * loot * unit * fn;
  let numerator = BigInt(round.priceUnits) * a, denominator = BigInt(HW_MODES[round.mode].costHundredths) * scale * fd;
  const cap = BigInt(round.stakeUnits) * BigInt(HW_MAX_WIN);
  if (numerator > cap * denominator) { numerator = cap; denominator = 1n; }
  return { numerator, denominator };
}

// ---------- result ----------

export type HwAction =
  | Readonly<{ move: typeof HW_MOVE_CREW; cost: 0; minPicks: 1; maxPicks: 1 }>
  | Readonly<{ move: typeof HW_MOVE_LEAVE; cost: 0 }>
  | Readonly<{ move: typeof HW_MOVE_CONTINUE; cost: 0 }>;

export function readHeatwave(value: unknown, extend?: HwRandom) {
  const replay = replayHeatwave(value, extend);
  const ended = replay.phase === 'complete';
  const actions: readonly HwAction[] = replay.phase === 'crew' ? [{ move: HW_MOVE_CREW, cost: 0, minPicks: 1, maxPicks: 1 }]
    : replay.phase === 'decision' ? [{ move: HW_MOVE_LEAVE, cost: 0 }, { move: HW_MOVE_CONTINUE, cost: 0 }] : [];
  const award = ended ? heatwaveAwardParts(replay) : null;
  const baseCreditUnits = award ? String(award.numerator / award.denominator) : '0';
  return { ...replay, ended, actions, baseCreditUnits } as const;
}
export type HeatwaveResult = ReturnType<typeof readHeatwave>;

export const validHeatwaveRound = (value: unknown): value is HeatwaveRound => { try { readHeatwave(value); return true; } catch { return false; } };

// ---------- transitions (randomness supplied by the caller) ----------

export function startHeatwave(settings: unknown, stakeUnits: unknown, draw: HwRandom): HeatwaveResult {
  if (!validHeatwaveSettings(settings) || !validHeatwaveStake(stakeUnits)) throw new HeatwaveMoveError('Недопустимая ставка или режим HEATWAVE.');
  const mode = settings.heatwave.mode;
  return readHeatwave({ version: HW_RULES_VERSION, stakeUnits, mode, priceUnits: heatwavePrice(mode, stakeUnits), crew: null, decisions: [], draws: [] }, draw);
}

export function moveHeatwave(saved: unknown, revision: unknown, move: unknown, picks: unknown, draw: HwRandom): HeatwaveResult {
  let current: HeatwaveResult;
  try { current = readHeatwave(saved); } catch { throw new HeatwaveMoveError('Сохранённый раунд HEATWAVE несовместим с правилами.'); }
  if (revision !== current.revision) throw new HeatwaveMoveError('Раунд уже изменился. Обнови результат.');
  const round = current.round;
  if (current.phase === 'crew' && move === HW_MOVE_CREW && Array.isArray(picks) && picks.length === 1 && int(picks[0], 0, HW_CREWS.length - 1))
    return readHeatwave({ ...round, crew: picks[0] }, draw);
  if (current.phase === 'decision' && picks === undefined && (move === HW_MOVE_LEAVE || move === HW_MOVE_CONTINUE))
    return readHeatwave({ ...round, decisions: [...round.decisions, move === HW_MOVE_LEAVE ? 'leave' : 'continue'] }, draw);
  throw new HeatwaveMoveError('Ход недоступен на этом этапе раунда.');
}

