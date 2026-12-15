import type { PostgresDatabase } from './database';
import { DEMO_BETS, type DemoWallet } from '../src/shared/demoWallet';
import type { MinesOperation, MinesResult, MinesSession } from '../src/shared/minesGame';
import { minesOdds } from '../src/shared/originalGames';
import { WalletError } from './demoWallet';
import { inputRecord } from './games/types';
import { applyMinesSchemaMigrations } from './game-database-migrations';

type StoredSession = {
  id: string; account_id: string; state: MinesSession['state']; amount: number; mine_count: number;
  mine_cells: string; revealed: string; payout_units: number; reserved_units: number;
};
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value);

function operation(value: unknown): MinesOperation {
  try {
    const row = inputRecord(value);
    if (!uuid(row.id)) throw new Error();
    const expected = row.action === 'start' ? 'action,amount,id,mineCount' : row.action === 'reveal' ? 'action,cell,id,sessionId' : row.action === 'cashout' ? 'action,id,sessionId' : '';
    if (!expected || Object.keys(row).sort().join(',') !== expected || Reflect.ownKeys(row).length !== expected.split(',').length) throw new Error();
    if (row.action === 'start') {
      if (!Number.isSafeInteger(row.amount) || !(DEMO_BETS as readonly unknown[]).includes(row.amount)
        || typeof row.mineCount !== 'number' || Object.keys(minesOdds.validate({ mineCount: row.mineCount })).length) throw new Error();
      return { id: row.id, action: 'start', amount: row.amount as number, mineCount: row.mineCount };
    }
    if (!uuid(row.sessionId)) throw new Error();
    if (row.action === 'cashout') return { id: row.id, action: 'cashout', sessionId: row.sessionId };
    if (typeof row.cell !== 'number' || !Number.isSafeInteger(row.cell) || row.cell < 0 || row.cell >= 25) throw new Error();
    return { id: row.id, action: 'reveal', sessionId: row.sessionId, cell: row.cell };
  } catch { throw new WalletError(400, 'Некорректное действие Mines.'); }
}

export class DemoMinesStore {
  readonly ready: Promise<void>;
  constructor(private db: PostgresDatabase, private snapshot: (accountId: string) => Promise<DemoWallet>, _draw?: (max: number) => number,
    _otherReserved?: (accountId: string) => Promise<number>, private settleOther: (accountId: string) => Promise<void> = async () => {}, prerequisite: Promise<void> = Promise.resolve()) {
    this.ready = prerequisite.then(() => db.transaction(async () => db.exec(`CREATE TABLE IF NOT EXISTS demo_mines_sessions (
      id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK(state IN ('active','lost','cashed_out')), amount INTEGER NOT NULL,
      mine_count INTEGER NOT NULL CHECK(mine_count BETWEEN 1 AND 24), mine_cells TEXT NOT NULL,
      revealed TEXT NOT NULL, payout_units INTEGER NOT NULL DEFAULT 0, reserved_units INTEGER NOT NULL,
      created_at INTEGER NOT NULL, PRIMARY KEY(account_id,id));
      CREATE UNIQUE INDEX IF NOT EXISTS demo_mines_active ON demo_mines_sessions(account_id) WHERE state='active';
      CREATE TABLE IF NOT EXISTS demo_mines_requests (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id TEXT NOT NULL,
      request_key TEXT NOT NULL, result TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(account_id,id));`))).then(() => applyMinesSchemaMigrations(db))
      .then(async () => {
        if (await db.prepare("SELECT 1 FROM demo_mines_sessions WHERE state='active' OR reserved_units<>0 LIMIT 1").get())
          throw Error('Unsettled mines reservation. Complete the round on the previous version before upgrading.');
      });
  }
  async reservedUnits(accountId: string): Promise<number> {
    await this.ready;
    return Number((await this.db.prepare("SELECT reserved_units AS units FROM demo_mines_sessions WHERE account_id=? AND state='active'").get(accountId))?.units ?? 0);
  }
  private publicSession(row: StoredSession): MinesSession {
    if (row.state === 'active' || Number(row.reserved_units) !== 0) throw Error('Unsettled mines receipt');
    const revealed = JSON.parse(row.revealed) as number[];
    const count = row.state === 'lost' ? revealed.length - 1 : revealed.length;
    const multiplier = row.state === 'lost' ? 0 : minesOdds.getMultiplier(row.mine_count, count);
    return {
      id: row.id, state: row.state, amount: row.amount, mineCount: row.mine_count, revealed,
      mineCells: JSON.parse(row.mine_cells) as number[],
      multiplier,
      nextMultiplier: null,
      payout: row.payout_units / 100,
    };
  }
  async active(accountId: string): Promise<MinesResult> {
    await this.ready;
    return this.db.transaction(async () => ({wallet: await this.snapshot(accountId), session: null}),
      {lockKey: 'account:' + accountId});
  }
  async hasAcceptedOperation(accountId: string, id: string) {
    await this.ready;
    return !!await this.db.prepare('SELECT 1 FROM demo_mines_requests WHERE account_id=? AND id=?').get(accountId, id);
  }
  async operate(accountId: string, value: unknown): Promise<MinesResult> {
    await this.ready;
    const op = operation(value), requestKey = JSON.stringify(op);
    await this.settleOther(accountId);
    return this.db.transaction(async () => {
      if(await this.db.prepare('SELECT 1 FROM demo_casino_requests WHERE account_id=? AND id=?').get(accountId,op.id))throw new WalletError(409,'Этот номер операции уже использован в казино.');
      const previous = (await this.db.prepare('SELECT request_key,result FROM demo_mines_requests WHERE account_id=? AND id=?').get(accountId, op.id));
      if (previous) {
        if (previous.request_key !== requestKey) throw new WalletError(409, 'Нельзя изменить отправленное действие Mines.');
        const saved = JSON.parse(String(previous.result)) as MinesSession;
        const current = (await this.db.prepare('SELECT * FROM demo_mines_sessions WHERE account_id=? AND id=?').get(accountId, saved.id)) as StoredSession | undefined;
        if (!current) throw new Error('Missing saved Mines session');
        const result = { wallet: await this.snapshot(accountId), session: this.publicSession(current) };
        return result;
      }
      throw new WalletError(410, 'Игра закрыта. Ставка не списана.');
    }, { lockKey: 'account:' + accountId });
  }
}
