// Самая большая возможная выплата новой ставки по запросу к общему игровому балансу.
// Повторяет расчёт покрытия из server/finance/nile-game-runtime.ts теми же функциями игр, ничего в них не меняя.
import { gameBetCents } from '../../src/shared/gameStakes';
import { isExpansionGame } from '../../src/shared/casinoExpansion';
import { isSessionGame } from '../../src/shared/casinoSessions';
import { minesOdds, exactPayoutUnits } from '../../src/shared/originalGames';
import { FLIGHT_MAX_MULTIPLIER } from '../../src/shared/flightGame';
import { prepareGame } from '../games/core';
import { expansionMax } from '../demoExpansion';
import { sessionReservation, type SessionState } from '../games/casinoSessions';

export type StakeExposure = { gameId: string; stakeUnits: bigint; maxPayoutUnits: bigint };

const digits = (value: unknown): value is string => typeof value === 'string' && /^\d{1,12}$/.test(value);

/** null: запрос не принимает новую ставку (ход, чтение, служебное действие) или нечитаем; его проверяет сам кошелёк. */
export function stakeExposure(path: string, op: any): StakeExposure | null {
  if (!op || typeof op !== 'object') return null;
  try {
    if (path === '/operations' && (op.kind === 'play' || op.kind === 'spin')) {
      const gameId = op.kind === 'spin' ? 'royal-coins' : String(op.gameId);
      const game = op.kind === 'spin' ? prepareGame('royal-coins', 1, {}) : prepareGame(op.gameId, op.rulesVersion, op.input);
      const cents = gameBetCents(op.amount);
      if (cents === undefined || cents < 1) return null;
      return { gameId, stakeUnits: BigInt(cents), maxPayoutUnits: BigInt(cents) * BigInt(game.maxMultiplier) };
    }
    if (op.action !== 'start') return null;
    if (path === '/expansion' && isExpansionGame(op.gameId) && digits(op.stakeUnits)) {
      const factor = Math.max(expansionMax(op.gameId, 1, op.settings), expansionMax(op.gameId, 2, op.settings));
      return { gameId: op.gameId, stakeUnits: BigInt(op.stakeUnits), maxPayoutUnits: BigInt(op.stakeUnits) * BigInt(factor) };
    }
    if (path === '/casino-sessions' && isSessionGame(op.gameId) && digits(op.stakeUnits))
      return { gameId: op.gameId, stakeUnits: BigInt(op.stakeUnits), maxPayoutUnits: BigInt(sessionReservation({ ...op, state: 'active' } as SessionState)) };
    if (path === '/flight' && Number.isSafeInteger(op.amount) && op.amount > 0)
      return { gameId: 'royal-flight', stakeUnits: BigInt(op.amount) * 100n, maxPayoutUnits: BigInt(op.amount) * 100n * BigInt(FLIGHT_MAX_MULTIPLIER) };
    if (path === '/mines' && Number.isSafeInteger(op.amount) && op.amount > 0 && Number.isInteger(op.mineCount) && op.mineCount >= 1 && op.mineCount <= 24)
      return { gameId: 'royal-mines', stakeUnits: BigInt(op.amount) * 100n,
        maxPayoutUnits: exactPayoutUnits(BigInt(op.amount) * 100n, minesOdds.getMultiplier(op.mineCount, 25 - op.mineCount)) };
  } catch { return null; }
  return null;
}

/** Наибольший множитель выигрыша игры без учёта режима: для таблицы лимитов в кабинете. */
export function expansionFactor(gameId: string): number | null {
  if (!isExpansionGame(gameId)) return null;
  let best = 0;
  for (const version of [1, 2, 3, 4] as const) { try { best = Math.max(best, expansionMax(gameId, version, undefined)); } catch { /* режим обязателен */ } }
  return best > 0 && Number.isFinite(best) ? best : null;
}
