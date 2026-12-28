import type { PostgresDatabase } from '../database';
import { applySchemaMigration } from '../database-migrations';
import { NativeProgressionSources, type ProgressionSourceContext, type ProgressionSourceSink } from '../progression/sources';
import type { CashGames } from './store';
import { cashView } from './view';

/** What the collections of the games ask about the paid rounds of a player, on whichever balance they were played. */
export interface PlayedRounds {
  /** Counts what is finished and not counted yet. Never fails: a level is not worth an unanswered request. */
  catchUp(accountId: string): Promise<void>;
  /** The database that has the rounds of this player's games. */
  database(accountId: string): PostgresDatabase;
}

const PAGE = 200;
/** The start of a round and the kind of game it belongs to; the other debits (a paid step of a round, a look, a fine, a duel) have none. */
const BETS = `SELECT l.id,l.operation_id,CASE WHEN o.operation_id IS NOT NULL THEN '/operations' WHEN c.id IS NOT NULL THEN '/casino-sessions'
    WHEN m.id IS NOT NULL THEN '/mines' WHEN f.id IS NOT NULL THEN '/flight' END AS path
  FROM demo_ledger l LEFT JOIN demo_operations o ON o.account_id=l.account_id AND o.operation_id=l.operation_id AND o.kind IN ('play','spin')
    LEFT JOIN demo_casino_sessions c ON c.account_id=l.account_id AND c.id=l.operation_id
    LEFT JOIN demo_mines_sessions m ON m.account_id=l.account_id AND m.id=l.operation_id
    LEFT JOIN demo_flight_sessions f ON f.account_id=l.account_id AND f.id=l.operation_id
  WHERE l.account_id=? AND l.entry_type='bet' AND l.id>? ORDER BY l.id LIMIT ${PAGE}`;

/**
 * Experience for the casino rounds on the money of the cashier (docs/crypto-gateway.md, «Опыт и накопления»). On the test balance a round and
 * its experience are one transaction of one database. Here the round is already over in the ledger of the cash balance, and this reads it
 * after that: every debit once, in the order of the ledger, by the same rules (server/progression/sources.ts). Nothing here can stop or
 * change a stake, and what a crash leaves uncounted the next request counts.
 * A round reaches the experience only when it is finished. Until then it waits in a table of its own: the wallet of the test balance looks
 * up every unfinished round of the player among its own ones and would refuse to work over one it does not have.
 */
export class CashProgress implements PlayedRounds {
  readonly ready: Promise<void>;
  private readonly view: PostgresDatabase;
  private readonly sources: NativeProgressionSources;
  /** The newest debit of a player that is counted, while no round is open: without a newer one there is nothing to do. */
  private readonly counted = new Map<string, number>();
  constructor(private options: { game: PostgresDatabase; cash: Pick<CashGames, 'db' | 'ready' | 'active'>; progression: ProgressionSourceSink }) {
    const { game, cash, progression } = options;
    this.view = cashView(game, cash.db.schema, cash.db);
    const rounds: ProgressionSourceSink = {
      ready: progression.ready,
      acceptRound: context => game.prepare('INSERT INTO cash_progress_rounds(account_id,source_id,context) VALUES(?,?,?) ON CONFLICT DO NOTHING')
        .run(context.accountId, context.sourceId, JSON.stringify(context)),
      pendingRounds: accountId => this.open(accountId),
      recordSettled: async event => {
        const context = (await this.open(event.accountId)).find(round => round.sourceId === event.sourceId)!, sourceId = 'cash:' + event.sourceId;
        await progression.acceptRound({ ...context, sourceId });
        await progression.recordSettled({ ...event, sourceId });
        await game.prepare('DELETE FROM cash_progress_rounds WHERE account_id=? AND source_id=?').run(event.accountId, event.sourceId);
      },
    };
    this.sources = new NativeProgressionSources(this.view, rounds, cash.ready);
    this.ready = this.sources.ready.then(() => applySchemaMigration(game, { id: 'cash-progress-v1', statements: [
      // Rounds from before this table are not counted: they were played by other rules.
      'CREATE TABLE cash_progress_start(id INTEGER PRIMARY KEY CHECK(id=1),started_at BIGINT NOT NULL CHECK(started_at>0))',
      'INSERT INTO cash_progress_start(id,started_at) VALUES(1,floor(extract(epoch FROM clock_timestamp())*1000)::bigint)',
      'CREATE TABLE cash_progress_accounts(account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,last_entry BIGINT NOT NULL CHECK(last_entry>=0))',
      `CREATE TABLE cash_progress_rounds(account_id TEXT NOT NULL REFERENCES cash_progress_accounts(account_id) ON DELETE CASCADE,source_id TEXT NOT NULL,
        context TEXT NOT NULL,PRIMARY KEY(account_id,source_id))`,
    ] })).then(() => {});
    this.ready.catch(() => {});
  }

  database(accountId: string) { return this.options.cash.active(accountId) ? this.view : this.options.game; }

  async catchUp(accountId: string) {
    try { await this.follow(accountId); }
    catch { console.error('Rounds on the cash balance were not counted for the level; the next request tries again.'); }
  }

  async follow(accountId: string) {
    const { cash } = this.options;
    if (!cash.active(accountId)) return;
    await this.ready;
    const newest = Number((await cash.db.prepare("SELECT max(id) AS id FROM demo_ledger WHERE account_id=? AND entry_type='bet'").get(accountId))?.id ?? 0);
    if (this.counted.get(accountId) === newest) return;
    let page: { full: boolean; open: boolean };
    do page = await this.page(accountId); while (page.full);
    if (this.counted.size > 10_000) this.counted.clear();
    if (page.open) this.counted.delete(accountId); else this.counted.set(accountId, newest);
  }

  private async open(accountId: string) {
    return (await this.options.game.prepare('SELECT context FROM cash_progress_rounds WHERE account_id=?').all(accountId)).map(row => JSON.parse(String(row.context)) as ProgressionSourceContext);
  }

  /** The lock of the game database keeps two passes of one player apart. A stake does not wait: the lock of the cash balance is not taken. */
  private page(accountId: string) {
    const { game } = this.options, { view, sources } = this;
    return game.transaction(async () => {
      const saved = await game.prepare('SELECT last_entry FROM cash_progress_accounts WHERE account_id=?').get(accountId);
      let last = Number(saved?.last_entry ?? 0);
      if (!saved) {
        const start = await game.prepare('SELECT started_at FROM cash_progress_start WHERE id=1').get();
        last = Number((await view.prepare('SELECT max(id) AS id FROM demo_ledger WHERE account_id=? AND created_at<?').get(accountId, Number(start!.started_at)))?.id ?? 0);
        await game.prepare('INSERT INTO cash_progress_accounts(account_id,last_entry) VALUES(?,?)').run(accountId, last);
      }
      const bets = await view.prepare(BETS).all(accountId, last);
      for (const bet of bets) if (bet.path) await sources.afterCommand(accountId, { path: String(bet.path), method: 'POST', body: { id: String(bet.operation_id), kind: 'play', action: 'start' } }, false);
      if (bets.length) await game.prepare('UPDATE cash_progress_accounts SET last_entry=? WHERE account_id=?').run(Number(bets[bets.length - 1].id), accountId);
      // Rounds that were open before and are over now.
      await sources.afterCommand(accountId, { path: '/', method: 'GET', body: null }, false);
      return { full: bets.length === PAGE, open: (await this.open(accountId)).length > 0 };
    }, { lockKey: 'account:' + accountId });
  }
}
