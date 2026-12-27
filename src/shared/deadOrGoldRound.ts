import { validGameStake } from './gameStakes.ts';
import {
  DG_RULES_VERSION, DG_SHOTS, DG_RARE, dgAwardParts, dgCost, dgReturnTenths, dgScore, dgShoot, dgSpin,
  type DgDraw, type DgMode, type DgPrize, type DgVault,
} from './deadOrGoldMath.ts';

export { DEAD_OR_GOLD_GAME, DG_RULES_VERSION } from './deadOrGoldMath.ts';
export const DEAD_OR_GOLD_CLIENT_HEADER = 'X-Royal-Dead-Or-Gold';
export const DG_SHOOT = 'dead-or-gold-shoot';
export const DG_MAX_SHOTS = DG_SHOTS + 2;
export type DeadOrGoldSettings = { deadOrGold: { mode: DgMode } };
export type DeadOrGoldShot = Readonly<{ index: number; prize: DgPrize }>;
// Public record. Draws cover the gallery only, even after the last shot.
export type DeadOrGoldRound = Readonly<{
  version: typeof DG_RULES_VERSION;
  stakeUnits: string;
  priceUnits: string;
  mode: DgMode;
  draws: readonly number[];
  shots: readonly DeadOrGoldShot[];
}>;
export class DeadOrGoldMoveError extends Error {}
const keyed = (v: unknown, keys: string): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys;
const mode = (v: unknown): v is DgMode => v === 'normal' || v === 'buy';
export const validDeadOrGoldStake = (v: unknown): v is string => validGameStake(v);
export function validDeadOrGoldSettings(v: unknown): v is DeadOrGoldSettings {
  return keyed(v, 'deadOrGold') && keyed(v.deadOrGold, 'mode') && mode(v.deadOrGold.mode);
}
export function deadOrGoldPrice(choice: DgMode, stakeUnits: string): string {
  if (!mode(choice) || !validDeadOrGoldStake(stakeUnits)) throw new DeadOrGoldMoveError('Недопустимая ставка или режим.');
  return String(BigInt(stakeUnits) * BigInt(dgCost(choice)));
}

export function startDeadOrGoldRound(settings: unknown, stakeUnits: unknown, draw: DgDraw): DeadOrGoldRound {
  if (!validDeadOrGoldSettings(settings) || !validDeadOrGoldStake(stakeUnits)) {
    throw new DeadOrGoldMoveError('Проверь ставку и режим игры.');
  }
  const choice = settings.deadOrGold.mode, draws: number[] = [];
  if (choice === 'normal') dgSpin(maximum => {
    const n = draw(maximum);
    draws.push(n);
    return n;
  });
  return { version: DG_RULES_VERSION, mode: choice, priceUnits: deadOrGoldPrice(choice, stakeUnits), stakeUnits, draws, shots: [] };
}

function corrupt(): never { throw Error('Некорректная запись раунда DEAD OR GOLD.'); }

// Reconstruct only observable quantities. Check that the revealed multiset
// can come from eleven fixed prizes and the one variable cash prize.
export function readDeadOrGold(value: unknown) {
  if (!keyed(value, 'draws,mode,priceUnits,shots,stakeUnits,version') || value.version !== DG_RULES_VERSION ||
      !mode(value.mode) || !validDeadOrGoldStake(value.stakeUnits) ||
      value.priceUnits !== deadOrGoldPrice(value.mode, value.stakeUnits) ||
      !Array.isArray(value.draws) || value.draws.length > 45 ||
      !Array.isArray(value.shots) || value.shots.length > DG_MAX_SHOTS) corrupt();
  const round = value as DeadOrGoldRound;
  let consumed = 0;
  const grid = round.mode === 'normal' ? dgSpin(() => round.draws[consumed++]) : null;
  if (consumed !== round.draws.length) corrupt();
  const score = grid && dgScore(grid), bonus = !score || score.bonus;
  if (!bonus && round.shots.length) corrupt();
  const known: DgPrize[] = [];
  let vault: DgVault | null = bonus ? { deck: known, opened: 0, remaining: DG_SHOTS, bank: 1 } : null;
  const fixed: DgPrize[] = [1, 2, 3, 5, 10, 15, 'cartridge', 'cartridge', 'double', 'double', 'double'];
  let special = false;
  for (const shot of round.shots) {
    if (!vault || !keyed(shot, 'index,prize') || !Number.isInteger(shot.index) ||
        shot.index < 0 || shot.index >= 12) corrupt();
    const slot = fixed.indexOf(shot.prize);
    if (slot !== -1) fixed.splice(slot, 1);
    else if (!special && DG_RARE.some(([n]) => n === shot.prize)) special = true;
    else corrupt();
    known[shot.index] = shot.prize;
    vault = dgShoot(vault, shot.index);
  }
  const ended = !vault || vault.remaining === 0;
  const totalTenths = ended ? dgReturnTenths(score, vault) : 0;
  const parts = dgAwardParts(BigInt(round.stakeUnits), totalTenths);
  return {
    round, grid, score, bonus, ended, totalTenths, revision: round.shots.length + 1,
    remaining: vault?.remaining ?? 0, bank: vault?.bank ?? 0,
    baseCreditUnits: String(parts.numerator / parts.denominator),
  };
}
export type DeadOrGoldResult = ReturnType<typeof readDeadOrGold>;
export function deadOrGoldAwardParts(result: DeadOrGoldResult) {
  if (!result.ended) throw Error('Бонус ещё не завершён.');
  return dgAwardParts(BigInt(result.round.stakeUnits), result.totalTenths);
}
