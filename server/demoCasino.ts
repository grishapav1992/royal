import type { PostgresDatabase } from './database';
import type { DemoWallet } from '../src/shared/demoWallet';
import { casinoActionKey, validCasinoAction, type CasinoSession } from '../src/shared/casinoSessions';
import { publicSession } from './games/casinoSessions';
import { WalletError } from './demoWallet';

export async function casinoDemoSchema(db:PostgresDatabase) {
  await db.exec(`CREATE TABLE IF NOT EXISTS demo_casino_sessions (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,id TEXT NOT NULL,game_id TEXT NOT NULL,
    state TEXT NOT NULL,payload TEXT NOT NULL,reserved_units BIGINT NOT NULL CHECK(reserved_units>=0),PRIMARY KEY(account_id,id));
    CREATE UNIQUE INDEX IF NOT EXISTS demo_casino_active ON demo_casino_sessions(account_id,game_id) WHERE state='active';
    CREATE TABLE IF NOT EXISTS demo_casino_requests(account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    id TEXT NOT NULL,request_key TEXT NOT NULL,session_id TEXT NOT NULL,created_at BIGINT NOT NULL,PRIMARY KEY(account_id,id),
    FOREIGN KEY(account_id,session_id) REFERENCES demo_casino_sessions(account_id,id));
    CREATE INDEX IF NOT EXISTS demo_casino_request_time ON demo_casino_requests(account_id,created_at);
    CREATE INDEX IF NOT EXISTS demo_casino_request_session ON demo_casino_requests(account_id,session_id);`);
}
export class DemoCasinoStore {
  readonly ready:Promise<void>;
  constructor(private db:PostgresDatabase,private snapshot:(id:string)=>Promise<DemoWallet>,_draw?:(n:number)=>number,
    _settleOther?:(id:string)=>Promise<void>,prerequisite:Promise<void>=Promise.resolve()) {
    this.ready=prerequisite.then(()=>db.transaction(()=>casinoDemoSchema(db))).then(async () => {
      if (await db.prepare("SELECT 1 FROM demo_casino_sessions WHERE game_id='github-hilo' AND (state='active' OR reserved_units<>0) LIMIT 1").get())
        throw Error('Unsettled Hi-Lo reservation. Complete the round on the previous version before upgrading.');
    });
  }
  async reservedUnits(id:string) {await this.ready;return Number((await this.db.prepare("SELECT COALESCE(SUM(reserved_units),0) AS units FROM demo_casino_sessions WHERE account_id=? AND state='active'").get(id))!.units);}
  async active(id: string) {
    await this.ready;
    return this.db.transaction(async () => ({wallet: await this.snapshot(id), sessions: [] as CasinoSession[]}),
      {lockKey: 'account:' + id});
  }
  async operate(account: string, value: unknown) {
    await this.ready;
    if (!validCasinoAction(value)) throw new WalletError(400, 'Некорректное действие казино.');
    const {id} = value, key = casinoActionKey(value);
    return this.db.transaction(async () => {
      const row = await this.db.prepare(`SELECT r.request_key,s.payload,s.state,s.reserved_units FROM demo_casino_requests r
        JOIN demo_casino_sessions s ON r.account_id=s.account_id AND r.session_id=s.id
        WHERE r.account_id=? AND r.id=? AND s.game_id='github-hilo'`).get(account,id);
      if (!row) throw new WalletError(410, 'Игра закрыта. Ставка не списана.');
      if (row.request_key !== key) throw new WalletError(409, 'Нельзя изменить уже отправленную операцию.');
      const saved = JSON.parse(row.payload);
      if (saved.gameId !== 'github-hilo' || saved.state !== row.state || row.state === 'active' || Number(row.reserved_units) !== 0)
        throw Error('Invalid historical session receipt');
      return {wallet: await this.snapshot(account), session: publicSession(saved), sessions: [] as CasinoSession[], replayed: true};
    }, {lockKey: 'account:' + account});
  }
}
