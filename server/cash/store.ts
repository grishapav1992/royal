import { PostgresDatabase, type DatabaseRow } from '../database';
import { applySchemaMigration } from '../database-migrations';
import { DemoWalletStore } from '../demoWallet';
import { demoBalanceUnits, recordDemoUnits, saveDemoUnits } from '../demoWalletAmounts';
import { CryptoError } from '../crypto/config';
import type { PaymentClient } from '../payments/client';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import { CASHIER_RETURN_SOURCE, CASHIER_SOURCE, UNITS_PER_CENT } from '../../src/shared/cashBalance';
import type { CryptoWallet } from '../../src/shared/cryptoWallet';
import type { FinanceReport } from '../../src/shared/financeAdmin';

// The cash balance of the games (docs/crypto-gateway.md, «Деньги кассы в играх»).
// The games run on the same engines, stakes and mathematics as the test balance, in a database schema of their own: nothing that fills
// the test balance (test top-ups, promo codes, level rewards, wins against other players) can ever reach money a player may withdraw.
// Money moves between the cashier (the payment service's ledger) and this balance in two ways, each exactly once:
//   in:  the payment service moves the available balance of a player into the games with the event to-games; deposit() adds it here once
//        per event id, however often the event is delivered.
//   out: withdraw() takes the amount of a payout request from this balance and records the transfer (sent) before the payment service hears
//        of it. The payment service posts the same amount into its ledger in the one transaction that makes the payout (fundUnits), or makes
//        no payout at all. When the answer is a refusal or is lost, the request id is voided there: from then on it can never make a payout,
//        so the money returns here. Until the void is answered the transfer stays sent and resolve() asks again.

const VOIDED = 'Эта заявка отменена, вывода по ней не будет. Создай новую заявку.';
const ID_USED = 'Номер заявки уже использован.';
const NO_ANSWER = 'Касса не ответила. Проверь статус чуть позже.';
/** The first try of the background check waits until the request itself has surely ended: its own timeout is 17 s, its signature lives 60 s. */
const FIRST_CHECK = 90_000;
const RETRY = 30_000;

/** The wallet of this database already accepted a stake or a move with this id: its repeat gets the saved answer. */
export async function acceptedOperation(db: PostgresDatabase, accountId: string, id: unknown) {
  if (typeof id !== 'string' || !accountId) return false;
  return !!await db.prepare(`SELECT 1 FROM demo_operations WHERE account_id=? AND operation_id=? UNION ALL SELECT 1 FROM demo_mines_requests WHERE account_id=? AND id=?
    UNION ALL SELECT 1 FROM demo_flight_requests WHERE account_id=? AND id=? UNION ALL SELECT 1 FROM demo_casino_requests WHERE account_id=? AND id=? LIMIT 1`)
    .get(accountId, id, accountId, id, accountId, id, accountId, id);
}

export type CashPayments = Pick<PaymentClient, 'snapshot' | 'chainPayout' | 'chainPayoutVoid'>;
type PayoutRequest = { id: string; network: string; token: string; address: string; amountUnits: string };
const requestKey = (v: PayoutRequest) => JSON.stringify([v.network, v.token, v.address, v.amountUnits]);

export class CashGames {
  readonly db: PostgresDatabase;
  readonly wallet: DemoWalletStore;
  readonly ready: Promise<void>;
  /** Accounts that play with cash: those with a first deposit. One game server runs at a time, so memory follows the database. */
  private accounts = new Set<string>();
  private resolving?: Promise<void>;
  constructor(private payments: CashPayments, options: { db?: PostgresDatabase; draw?: (max: number) => number; now?: () => number } = {}) {
    this.db = options.db ?? new PostgresDatabase('royal_cash');
    this.now = options.now ?? Date.now;
    const prerequisite = this.db.transaction(() => this.db.exec('CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY)'));
    this.wallet = new DemoWalletStore(this.db, options.draw, this.now, prerequisite);
    this.ready = Promise.all([this.wallet.ready, this.wallet.expansion.ready]).then(async () => {
      await applySchemaMigration(this.db, { id: 'cash-transfers-v1', statements: [
        `CREATE TABLE cash_transfers(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),
          direction TEXT NOT NULL CHECK(direction IN ('in','out')),cents BIGINT NOT NULL CHECK(cents>=0),asked_cents BIGINT NOT NULL DEFAULT 0,
          state TEXT NOT NULL CHECK(state IN ('done','sent','returned')),request_key TEXT NOT NULL DEFAULT '',
          next_try_at BIGINT NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL,
          CHECK(direction='out' OR state='done' AND cents>0))`,
        "CREATE INDEX cash_transfers_open ON cash_transfers(next_try_at) WHERE state='sent'",
        'CREATE INDEX cash_transfers_account ON cash_transfers(account_id,created_at DESC)',
      ] });
      for (const row of await this.db.prepare('SELECT id FROM accounts').all()) this.accounts.add(String(row.id));
    });
    this.ready.catch(() => {});
  }
  private now: () => number;
  /** The account plays with cash. Known at once, without the database: every request of the games asks. */
  active(accountId: string | undefined) { return !!accountId && this.accounts.has(accountId); }

  accepted(accountId: string, id: unknown) { return acceptedOperation(this.db, accountId, id); }

  private locked<T>(accountId: string, run: () => Promise<T>) { return this.db.transaction(run, { lockKey: 'account:' + accountId }); }

  /** Money the payment service moved into the games (event to-games): added once per event id. */
  async deposit(accountId: string, eventId: string, units: bigint) {
    if (!gameAccountId(accountId) || !/^[0-9a-f]{64}$/.test(eventId) || units <= 0n || units % UNITS_PER_CENT) throw new Error('Invalid cash deposit');
    await this.ready;
    const cents = Number(units / UNITS_PER_CENT);
    await this.locked(accountId, async () => {
      const known = await this.db.prepare('SELECT account_id,cents FROM cash_transfers WHERE id=?').get(eventId);
      if (known) {
        if (known.account_id !== accountId || Number(known.cents) !== cents) throw new Error('A cash deposit event changed');
        return;
      }
      await this.db.prepare('INSERT INTO accounts(id) VALUES(?) ON CONFLICT DO NOTHING').run(accountId);
      await this.add(accountId, eventId, cents, CASHIER_SOURCE);
      await this.db.prepare(`INSERT INTO cash_transfers(id,account_id,direction,cents,state,created_at,updated_at) VALUES(?,?,'in',?,'done',?,?)`)
        .run(eventId, accountId, cents, this.now(), this.now());
    });
    this.accounts.add(accountId);
  }
  private async add(accountId: string, operationId: string, cents: number, source: string) {
    const balance = await demoBalanceUnits(this.db, accountId) + cents;
    await saveDemoUnits(this.db, accountId, balance);
    await recordDemoUnits(this.db, accountId, operationId, 'deposit', cents, balance, source);
  }

  /**
   * A payout request of a player with cash in the games. The same request again (the same id) answers with the payout it made.
   * A refusal of the payment service returns the money to the games before it is answered, and such a request is over: its id is void.
   */
  async withdraw(accountId: string, v: PayoutRequest): Promise<unknown> {
    await this.ready;
    if (!gameAccountId(accountId) || !gameAccountId(v.id) || !nileUnits(v.amountUnits) || BigInt(v.amountUnits) <= 0n) throw new CryptoError(400, 'Некорректная заявка на вывод.');
    const known = await this.transfer(v.id) ?? await this.take(accountId, v);
    if (known.account_id !== accountId) throw new CryptoError(409, ID_USED);
    if (known.request_key !== requestKey(v)) throw new CryptoError(409, 'Номер заявки уже использован для другого вывода.');
    if (known.state === 'returned') throw new CryptoError(409, VOIDED);
    let payout: unknown;
    try { payout = await this.payments.chainPayout(accountId, { ...v }, BigInt(known.asked_cents) * UNITS_PER_CENT); }
    catch (error) {
      // Refused, or the answer was lost. Either way the id is voided: no payout can follow, or the payout it made is the answer.
      const answer = await this.settle(accountId, v.id);
      if (answer.payout) return answer.payout;
      throw new CryptoError(error instanceof CryptoError && error.status === 400 ? 400 : 409,
        error instanceof CryptoError ? error.message : 'Вывод не создан. Деньги на балансе, попробуй ещё раз.');
    }
    return this.done(accountId, v.id, payout);
  }
  private transfer(id: string) { return this.db.prepare("SELECT * FROM cash_transfers WHERE id=? AND direction='out'").get(id); }

  /**
   * Takes the money of a payout from the games, rounded up to a cent, and records the transfer. The cashier adds only what the games do not
   * have: what it holds itself is on its way into the games and may be gone when the request arrives.
   */
  private async take(accountId: string, v: PayoutRequest): Promise<DatabaseRow> {
    const wallet = await this.payments.snapshot(accountId);
    if (wallet.state !== 'enabled') throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    // Less than a cent always stays in the cashier: the games count in cents.
    const held = BigInt(wallet.balanceUnits) / UNITS_PER_CENT * UNITS_PER_CENT, units = BigInt(v.amountUnits);
    const whole = Number((units + UNITS_PER_CENT - 1n) / UNITS_PER_CENT);
    await this.locked(accountId, async () => {
      if (await this.transfer(v.id)) return;
      const balance = await demoBalanceUnits(this.db, accountId), cents = Math.min(whole, balance);
      if (units - BigInt(cents) * UNITS_PER_CENT > held) throw new CryptoError(409, 'Недостаточно денег на доступном балансе.');
      const now = this.now();
      if (cents) {
        await saveDemoUnits(this.db, accountId, balance - cents);
        await recordDemoUnits(this.db, accountId, v.id, 'deposit', -cents, balance - cents, CASHIER_SOURCE);
      }
      await this.db.prepare(`INSERT INTO cash_transfers(id,account_id,direction,cents,asked_cents,state,request_key,next_try_at,created_at,updated_at)
        VALUES(?,?,'out',?,?,'sent',?,?,?,?)`).run(v.id, accountId, cents, cents, requestKey(v), now + FIRST_CHECK, now, now);
    });
    return (await this.transfer(v.id))!;
  }

  /** «Не отправлять заявку» of the player, for a request whose answer was lost. */
  async voidRequest(accountId: string, id: string) {
    await this.ready;
    const row = await this.transfer(id);
    if (row && row.account_id !== accountId) throw new CryptoError(409, ID_USED);
    return this.settle(accountId, id);
  }

  /**
   * Voids the request id at the payment service and closes the transfer by its answer. Both answers are final: a voided id never makes a
   * payout, a payout that exists has the money. A conflict means the id belongs to another player's request, so this one never counts.
   */
  private async settle(accountId: string, id: string): Promise<{ voided: boolean; payout: unknown }> {
    let answer: { voided?: unknown; payout?: unknown };
    try { answer = await this.payments.chainPayoutVoid(accountId, id) as typeof answer; }
    catch (error) {
      // Any other failure says nothing about the request. The player is told to ask again: an answer below 500 would end the request for them.
      if (!(error instanceof CryptoError) || error.status !== 409) throw new CryptoError(503, NO_ANSWER);
      answer = { voided: true, payout: null };
    }
    if (typeof answer?.voided !== 'boolean' || answer.voided === !!answer.payout) throw new CryptoError(503, NO_ANSWER);
    if (answer.payout) return { voided: false, payout: await this.done(accountId, id, answer.payout) };
    await this.close(accountId, id, 'returned', 0);
    return { voided: true, payout: null };
  }
  /**
   * The payout exists. fundUnits in the answer is what its transaction took from the games. It is less than the transfer when the payout was
   * made before (a request repeated after the player's first deposit moved into the games): the difference returns to the games.
   */
  private async done(accountId: string, id: string, payout: unknown) {
    const { fundUnits, ...view } = (payout && typeof payout === 'object' ? payout : {}) as Record<string, unknown>;
    if (!nileUnits(fundUnits) || BigInt(fundUnits) % UNITS_PER_CENT || view.id !== id) throw new CryptoError(503, NO_ANSWER);
    await this.close(accountId, id, 'done', Number(BigInt(fundUnits) / UNITS_PER_CENT));
    return view;
  }
  private async close(accountId: string, id: string, state: 'done' | 'returned', taken: number) {
    await this.locked(accountId, async () => {
      const row = await this.transfer(id);
      if (!row || row.state !== 'sent') return;
      const back = Number(row.cents) - taken;
      if (back < 0) throw new Error('A payout took more from the games than its transfer holds');
      if (back) await this.add(accountId, id, back, CASHIER_RETURN_SOURCE);
      await this.db.prepare('UPDATE cash_transfers SET state=?,cents=?,updated_at=? WHERE id=?').run(state, taken, this.now(), id);
    });
  }

  /** Closes transfers whose request ended without an answer. Never makes a payout: it only voids, or finds the payout that was made. */
  async resolve() {
    if (this.resolving) return this.resolving;
    return this.resolving = this.resolveDue().finally(() => { this.resolving = undefined; });
  }
  private async resolveDue() {
    await this.ready;
    const due = await this.db.prepare("SELECT id,account_id,attempts FROM cash_transfers WHERE state='sent' AND next_try_at<=? ORDER BY next_try_at LIMIT 20").all(this.now());
    for (const row of due) {
      try { await this.settle(String(row.account_id), String(row.id)); }
      catch {
        await this.db.prepare("UPDATE cash_transfers SET attempts=attempts+1,next_try_at=? WHERE id=? AND state='sent'").run(this.now() + RETRY, row.id);
        // The money is in neither balance until the payment service answers: the log says so once, after about five minutes.
        if (Number(row.attempts) === 9) console.error(`Cash transfer ${row.id} still waits for the payment service.`);
      }
    }
  }

  /**
   * The balance of the cashier as the player sees it: the money in the games and in the cashier are one sum, in whole cents; a transfer
   * that still waits for its answer shows as reserved.
   */
  async cashier(accountId: string, read: () => Promise<CryptoWallet>): Promise<CryptoWallet> {
    if (!this.active(accountId)) return read();
    await this.ready;
    const state = async () => (await this.db.prepare(`SELECT coalesce((SELECT balance*100+fraction_units FROM demo_wallets WHERE account_id=?),0)::text AS cents,
      coalesce((SELECT jsonb_object_agg(id,cents) FROM cash_transfers WHERE account_id=? AND state='sent'),'{}')::text AS sent,
      (SELECT count(*) FROM cash_transfers WHERE account_id=?)::text AS moves`).get(accountId, accountId, accountId))!;
    for (let i = 0; ; i++) {
      // A move between the two reads would be counted twice or not at all: then both are read again.
      const before = await state(), wallet = await read(), after = await state();
      if (wallet.state !== 'enabled') return wallet;
      if ((before.moves !== after.moves || before.sent !== after.sent) && i < 3) continue;
      // A transfer whose payout is already among the operations is in the reserve of the cashier.
      const held = Object.entries(JSON.parse(String(after.sent)) as Record<string, number>)
        .filter(([id]) => !wallet.operations.some(op => op.id === id)).reduce((sum, [, cents]) => sum + BigInt(cents), 0n);
      const games = BigInt(after.cents) * UNITS_PER_CENT, total = games + BigInt(wallet.balanceUnits);
      return { ...wallet, balanceUnits: String(total - total % UNITS_PER_CENT), gamesUnits: String(games),
        reservedUnits: String(BigInt(wallet.reservedUnits) + held * UNITS_PER_CENT) };
    }
  }

  /** What the casino owes players in the games: for the owner's cabinet. Units of the cashier. */
  async totals(accountIds: string[] = []) {
    await this.ready;
    const row = (await this.db.prepare(`SELECT coalesce((SELECT sum(balance*100+fraction_units) FROM demo_wallets),0)::text AS balance,
      coalesce((SELECT sum(cents) FROM cash_transfers WHERE state='sent'),0)::text AS held,
      coalesce((SELECT sum(cents) FROM cash_transfers WHERE direction='in'),0)::text AS moved_in,
      coalesce((SELECT sum(cents) FROM cash_transfers WHERE direction='out' AND state<>'returned'),0)::text AS moved_out`).get())!;
    const units = (cents: unknown) => BigInt(String(cents)) * UNITS_PER_CENT;
    const players = accountIds.length ? await this.db.prepare(`SELECT account_id,(balance*100+fraction_units)::text AS cents FROM demo_wallets
      WHERE account_id=ANY(?::text[])`).all(accountIds) : [];
    const games = units(row.balance) + units(row.held);
    return { gamesUnits: String(games), waitingUnits: String(units(row.held)),
      // What the players together won (above zero) or lost (below zero) in the games.
      wonUnits: String(games + units(row.moved_out) - units(row.held) - units(row.moved_in)),
      players: Object.fromEntries(players.map(r => [String(r.account_id), String(units(r.cents))])) };
  }
  /** The owner's report of the cashier with the money in the games added: what the casino owes players does not depend on where it is. */
  async report(report: FinanceReport): Promise<FinanceReport> {
    const totals = await this.totals(Object.keys(report.wallets)), add = (a: string, b: string) => String(BigInt(a) + BigInt(b));
    const { players, house } = report.balances;
    return { ...report,
      balances: { ...report.balances, players: add(players, totals.gamesUnits), house: house === null ? null : add(house, '-' + totals.gamesUnits),
        games: totals.gamesUnits, gamesResult: String(-BigInt(totals.wonUnits)) },
      wallets: Object.fromEntries(Object.entries(report.wallets).map(([id, wallet]) => [id, { ...wallet, available: add(wallet.available, totals.players[id] ?? '0') }])) };
  }
  async stop() { await this.resolving?.catch(() => {}); await this.db.close(); }
}
