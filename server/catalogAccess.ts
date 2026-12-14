import type { PostgresDatabase } from './database';
import { isPlatformGame } from '../src/shared/arcadeCatalog';
import { ACTIVE_CARD_GAME_IDS } from '../src/shared/cardTables';
import { gameModuleContract } from '../src/modules/GameModuleCatalog';

// These checks govern new casino bets. PvP has its own seat and escrow protocol.
// Receipts and moves in accepted rounds are checked by the original engine.
export function closedStart(path: string, value: unknown): boolean {
  const op = value as {kind?: string; action?: string; gameId?: string} | null;
  if (!op) return false;
  if (path === '/operations') {
    if (op.kind === 'spin') return true;
    if (op.kind !== 'play') return false;
    return !op.gameId || !gameModuleContract(op.gameId) ||
      (op.gameId !== 'royal-plinko' && op.gameId !== 'royal-roulette');
  }
  if (op.action !== 'start') return false;
  if (path !== '/expansion' || typeof op.gameId !== 'string') return true;
  return !gameModuleContract(op.gameId) || !(isPlatformGame(op.gameId) || ACTIVE_CARD_GAME_IDS.some(id => op.gameId === id));
}

export async function acceptedOperation(db: PostgresDatabase, accountId: string, path: string, id: unknown) {
  if (typeof id !== 'string') return false;
  const query = path === '/operations' ? 'SELECT 1 FROM demo_operations WHERE account_id=? AND operation_id=?'
    : path === '/flight' ? 'SELECT 1 FROM demo_flight_requests WHERE account_id=? AND id=?'
    : path === '/mines' ? 'SELECT 1 FROM demo_mines_requests WHERE account_id=? AND id=?'
    : path === '/expansion' || path === '/casino-sessions' ? 'SELECT 1 FROM demo_casino_requests WHERE account_id=? AND id=?' : null;
  return !!query && !!await db.prepare(query).get(accountId, id);
}
