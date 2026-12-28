import { PostgresDatabase, type DatabaseRow } from '../database';
import { applySchemaMigration } from '../database-migrations';
import { DemoWalletStore } from '../demoWallet';
import { demoBalanceUnits, demoReservedUnits, recordDemoUnits, saveDemoUnits } from '../demoWalletAmounts';
import { debitRefusal } from '../admin/validation';
import { CryptoError } from '../crypto/config';
import type { PaymentClient } from '../payments/client';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import { CASHIER_DEBIT_SOURCE, CASHIER_RETURN_SOURCE, CASHIER_SOURCE, UNITS_PER_CENT } from '../../src/shared/cashBalance';
import { writeOffPlan, type WriteOffGames } from '../../src/shared/chainWriteOff';
import { assertOpen, writeOffRequest, writeOffSum, writeOffView, writtenOff, type WriteOff, type WriteOffResult } from './writeoff';
import type { CryptoWallet } from '../../src/shared/cryptoWallet';
import type { FinanceAdjustment, FinanceFilters, FinanceReport } from '../../src/shared/financeAdmin';
import { cashPlay } from './play';
import { duelPairs } from './pairs';
import { SkinPurchases } from '../skinPayments';

// The cash balance of the games (docs/crypto-gateway.md, «Деньги кассы в играх»).
// The games run on the same engines, stakes and mathematics as the test balance, in a database schema of their own: nothing that fills
// the test balance (test top-ups, a percent of a deposit, wins against its players) can ever reach money a player may withdraw. Besides
// deposits and wins only the free spins of the club pay into it, up to a sum a day (server/cash/gifts.ts).
// Money moves between the cashier (the payment service's ledger) and this balance in two ways, each exactly once:
//   in:  the payment service moves the available balance of a player into the games with the event to-games; deposit() adds it here once
//        per event id, however often the event is delivered.
//   out: withdraw() takes the amount of a payout request from this balance and records the transfer (sent) before the payment service hears
//        of it. The payment service posts the same amount into its ledger in the one transaction that makes the payout (fundUnits), or makes
//        no payout at all. When the answer is a refusal or is lost, the request id is voided there: from then on it can never make a payout,
//        so the money returns here. Until the void is answered the transfer stays sent and resolve() asks again.
//        debit() does the same for the owner's debit of a player: the adjustment and the money from the games are one transaction there.
//        writeOff() is such a debit for a deposit that disappeared from the chain, with the sum counted here (server/cash/writeoff.ts).

const VOIDED = 'Эта заявка отменена, вывода по ней не будет. Создай новую заявку.';
const ID_USED = 'Номер заявки уже использован.';
const NO_ANSWER = 'Касса не ответила. Проверь статус чуть позже.';
const DEBIT_VOIDED = 'Это списание не выполнено, деньги остались у игрока. Создай новое действие.';
const DEBIT_ID_USED = 'Этот номер действия уже использован с другими параметрами.';
const OPEN_ROUND = 'У игрока не закончен раунд в игре: выигрыш с него пришёл бы уже после списания. Повтори, когда раунд закончится. Выводы игрока до этого стоят.';
const STILL_MOVING = 'Деньги игрока сейчас переходят между кассой и играми. Повтори через минуту.';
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

export type CashPayments = Pick<PaymentClient, 'snapshot' | 'chainPayout' | 'chainPayoutVoid' | 'admin' | 'adjustmentVoid'>;
/** cashier: deposits and payouts of the player; debit: the owner's debit. */
type TransferKind = 'cashier' | 'debit';
type Debit = Omit<FinanceAdjustment, 'createdAt'>;
type PayoutRequest = { id: string; network: string; token: string; address: string; amountUnits: string };
const requestKey = (v: PayoutRequest) => JSON.stringify([v.network, v.token, v.address, v.amountUnits]);

export class CashGames {
  readonly db: PostgresDatabase;
  readonly wallet: DemoWalletStore;
  /** Looks bought with this balance (server/cash/skins.ts). */
  readonly purchases: SkinPurchases;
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
      await applySchemaMigration(this.db, { id: 'cash-transfers-v2', statements: [
        "ALTER TABLE cash_transfers ADD COLUMN kind TEXT NOT NULL DEFAULT 'cashier' CHECK(kind='cashier' OR kind='debit' AND direction='out')",
      ] });
      // The part of a write-off above the deposit itself: winnings already taken are not taken again with another deposit (sinceDeposit).
      await applySchemaMigration(this.db, { id: 'cash-transfers-v3', statements: [
        "ALTER TABLE cash_transfers ADD COLUMN won_cents BIGINT NOT NULL DEFAULT 0 CHECK(won_cents>=0 AND (won_cents=0 OR kind='debit'))",
      ] });
      for (const row of await this.db.prepare('SELECT id FROM accounts').all()) this.accounts.add(String(row.id));
    });
    this.ready.catch(() => {});
    this.purchases = new SkinPurchases(this.db, this.ready);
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
    const known = await this.transfer(v.id) ?? await this.takePayout(accountId, v);
    if (known.account_id !== accountId || known.kind !== 'cashier') throw new CryptoError(409, ID_USED);
    if (known.request_key !== requestKey(v)) throw new CryptoError(409, 'Номер заявки уже использован для другого вывода.');
    if (known.state === 'returned') throw new CryptoError(409, VOIDED);
    let payout: unknown;
    try { payout = await this.payments.chainPayout(accountId, { ...v }, BigInt(known.asked_cents) * UNITS_PER_CENT); }
    catch (error) {
      // Refused, or the answer was lost. Either way the id is voided: no payout can follow, or the payout it made is the answer.
      const answer = await this.settle(accountId, v.id, 'cashier');
      if (answer.made) return answer.made;
      throw new CryptoError(error instanceof CryptoError && error.status === 400 ? 400 : 409,
        error instanceof CryptoError ? error.message : 'Вывод не создан. Деньги на балансе, попробуй ещё раз.');
    }
    return this.done(accountId, v.id, payout);
  }

  /**
   * The owner's debit of a player (an adjustment below zero), wherever the money is: the games give it first, the cashier the rest. Only money
   * the player has now: what is already lost or paid out cannot be taken, the refusal names what is left. The same command again answers
   * with the debit it made. A refusal returns the money first, and such a command is over: its id is void.
   */
  async debit(op: Debit): Promise<unknown> {
    await this.ready;
    const { id, playerId } = op, units = -BigInt(op.deltaUnits);
    if (!gameAccountId(id) || !gameAccountId(playerId) || units <= 0n) throw new CryptoError(400, 'Некорректная корректировка.');
    const key = JSON.stringify([op.actorId, op.deltaUnits, op.reason]);
    let known = await this.transfer(id);
    if (!known) {
      // While money is between the cashier and the games this answers 503, and the owner repeats the same command a little later.
      const wallet = await this.payments.snapshot(playerId);
      // With the gateway closed for the player the cashier does not tell its balance; the payment service then decides alone.
      const held = wallet.state === 'enabled' ? BigInt(wallet.balanceUnits) : units, reserved = wallet.state === 'enabled' ? BigInt(wallet.reservedUnits) : 0n;
      try { if (this.active(playerId)) known = await this.take(playerId, id, units, held, 'debit', key, available => debitRefusal(available, reserved)); }
      catch (error) {
        if (error instanceof CryptoError) return this.refusedDebit(op, error);
        throw error;
      }
    }
    if (known && (known.account_id !== playerId || known.kind !== 'debit' || known.request_key !== key)) throw new CryptoError(409, DEBIT_ID_USED);
    if (known?.state === 'returned') throw new CryptoError(409, DEBIT_VOIDED);
    const fundUnits = BigInt(known?.asked_cents ?? 0) * UNITS_PER_CENT;
    let answer: unknown;
    try { answer = await this.payments.admin('adjust', op.actorId, { ...op, ...(fundUnits ? { fundUnits: String(fundUnits) } : {}) }); }
    catch (error) { return this.refusedDebit(op, error); }
    return this.debited(playerId, id, answer);
  }
  /** Refused, or the answer was lost: only once its id is void the debit can never happen, or the debit that was made is the answer. */
  private async refusedDebit(op: Debit, error: unknown) {
    const answer = await this.settle(op.playerId, op.id, 'debit');
    if (answer.made) return answer.made;
    throw error instanceof CryptoError && error.status < 500 ? error : new CryptoError(409, DEBIT_VOIDED);
  }
  /** The debit was made. fundUnits in the answer is what its transaction took from the games, like in done(). */
  private async debited(accountId: string, id: string, answer: unknown) {
    const { fundUnits, adjustment, replayed } = (answer && typeof answer === 'object' ? answer : {}) as { fundUnits?: unknown; adjustment?: { id?: unknown }; replayed?: unknown };
    if (!nileUnits(fundUnits) || BigInt(fundUnits) % UNITS_PER_CENT || adjustment?.id !== id) throw new CryptoError(503, NO_ANSWER);
    await this.close(accountId, id, 'done', Number(BigInt(fundUnits) / UNITS_PER_CENT));
    return { adjustment, replayed: replayed !== false };
  }
  /**
   * The money in the games and what the player won (above zero) or lost (below zero) there since the event that carried the deposit arrived.
   * Moves between the cashier and the games are no result, and winnings an earlier write-off already took do not count again. Those count
   * whole, also the part won before this deposit arrived: in doubt the sum is smaller, never larger.
   */
  async sinceDeposit(accountId: string, event: string | null): Promise<WriteOffGames> {
    await this.ready;
    return this.locked(accountId, async () => {
      const balance = await demoBalanceUnits(this.db, accountId), units = BigInt(balance) * UNITS_PER_CENT;
      if (!event) return { units, result: 0n };
      const arrived = await this.db.prepare(`SELECT l.id,l.balance_units,t.created_at FROM cash_transfers t JOIN demo_ledger l ON l.account_id=t.account_id AND l.operation_id=t.id
        WHERE t.id=? AND t.account_id=? AND t.direction='in'`).get(event, accountId);
      if (!arrived) throw new CryptoError(503, STILL_MOVING);
      const moved = await this.db.prepare('SELECT coalesce(sum(amount_units),0)::text AS cents FROM demo_ledger WHERE account_id=? AND id>? AND source=ANY(?::text[])')
        .get(accountId, arrived.id, [CASHIER_SOURCE, CASHIER_RETURN_SOURCE, CASHIER_DEBIT_SOURCE]);
      const taken = await this.db.prepare("SELECT coalesce(sum(won_cents),0)::text AS cents FROM cash_transfers WHERE account_id=? AND created_at>=? AND state<>'returned'")
        .get(accountId, arrived.created_at);
      const result = BigInt(balance) - BigInt(arrived.balance_units) - BigInt(String(moved!.cents)), before = BigInt(String(taken!.cents));
      return { units, result: (result <= 0n ? result : result > before ? result - before : 0n) * UNITS_PER_CENT };
    });
  }
  /** Every move between the cashier and the games of the player, and those without an answer yet: two equal answers mean nothing moved between. */
  private async moves(accountId: string) {
    const row = (await this.db.prepare("SELECT count(*)::text AS n,count(*) FILTER (WHERE state='sent')::text AS sent FROM cash_transfers WHERE account_id=?").get(accountId))!;
    return { count: String(row.n), waiting: String(row.sent) !== '0' };
  }
  /** A round whose win is not paid yet, or money held for one. A round that only waits for its time is settled by the snapshot before. */
  /** A round of the player not finished yet: its winnings would come after a write-off counted now. */
  async openRound(accountId: string) {
    return await demoReservedUnits(this.db, accountId) > 0 || !!await this.db.prepare(`SELECT 1 FROM demo_mines_sessions WHERE account_id=? AND state='active' UNION ALL SELECT 1 FROM demo_flight_sessions WHERE account_id=? AND state='active'
      UNION ALL SELECT 1 FROM demo_casino_sessions WHERE account_id=? AND state='active' LIMIT 1`).get(accountId, accountId, accountId);
  }

  /**
   * The owner's write-off of a deposit that disappeared from the chain (depositWriteOff). The sum is counted under the lock of the player's
   * balance, with the money taken from the games in the same step: a stake can come before it or after it, never between. The payment service
   * does the rest in one transaction or nothing at all; after a lost answer the id is voided like that of a debit, or its debit is the answer.
   */
  async writeOff(op: WriteOff): Promise<WriteOffResult> {
    await this.ready;
    const { id, playerId } = op, key = JSON.stringify([op.actorId, 'write-off', op.depositId, op.mode, op.reason]);
    const known = await this.transfer(id);
    if (known) {
      if (known.account_id !== playerId || known.kind !== 'debit' || known.request_key !== key) throw new CryptoError(409, DEBIT_ID_USED);
      return this.writeOffMade(playerId, id, new CryptoError(409, DEBIT_VOIDED));
    }
    for (let tries = 0; tries < 3; tries++) {
      const before = await this.moves(playerId), view = await writeOffView(this.payments, op.actorId, op.depositId, playerId), done = writtenOff(view, id);
      if (done) return done;
      assertOpen(view);
      await this.wallet.snapshot(playerId);
      const counted = await this.locked(playerId, async () => {
        const now = await this.moves(playerId);
        if (now.waiting) throw new CryptoError(503, STILL_MOVING);
        // Money crossed over since the cashier answered: both sides are read again.
        if (now.count !== before.count) return null;
        if (await this.openRound(playerId)) throw new CryptoError(409, OPEN_ROUND);
        const sum = writeOffSum(op, writeOffPlan(view, await this.sinceDeposit(playerId, view.gamesEvent))), won = sum.take - BigInt(view.units);
        if (sum.take) await this.takeUnder(playerId, id, sum.take, 'debit', key, won > 0n ? Number((won + UNITS_PER_CENT - 1n) / UNITS_PER_CENT) : 0);
        return sum;
      });
      if (!counted) continue;
      const fundUnits = BigInt((await this.transfer(id))?.asked_cents ?? 0) * UNITS_PER_CENT;
      let answer: WriteOffResult & { adjustment?: unknown };
      try { answer = await this.payments.admin('chain-deposit-writeoff', op.actorId, writeOffRequest(op, counted, fundUnits)) as typeof answer; }
      catch (error) {
        // Nothing was taken from the games, so there is nothing to return: without an answer the same command asks again.
        if (!counted.take) throw error;
        return this.writeOffMade(playerId, id, error);
      }
      if (counted.take) await this.debited(playerId, id, answer);
      return { takenUnits: answer.takenUnits, replayed: answer.replayed };
    }
    throw new CryptoError(503, STILL_MOVING);
  }
  /** The write-off of a refused or unanswered request: made after all, or void for good and the money is back in the games. */
  private async writeOffMade(playerId: string, id: string, error: unknown): Promise<WriteOffResult> {
    const { made } = await this.settle(playerId, id, 'debit') as { made: { adjustment?: { deltaUnits?: unknown } } | null };
    if (made) return { takenUnits: String(made.adjustment?.deltaUnits).replace('-', ''), replayed: true };
    throw error instanceof CryptoError && error.status < 500 ? error : new CryptoError(409, DEBIT_VOIDED);
  }
  private transfer(id: string) { return this.db.prepare("SELECT * FROM cash_transfers WHERE id=? AND direction='out'").get(id); }

  private async takePayout(accountId: string, v: PayoutRequest) {
    const wallet = await this.payments.snapshot(accountId);
    if (wallet.state !== 'enabled') throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    // Less than a cent always stays in the cashier: the games count in cents.
    const held = BigInt(wallet.balanceUnits) / UNITS_PER_CENT * UNITS_PER_CENT;
    return this.take(accountId, v.id, BigInt(v.amountUnits), held, 'cashier', requestKey(v), () => new CryptoError(409, 'Недостаточно денег на доступном балансе.'));
  }
  /**
   * Takes the money of a payout or a debit from the games, rounded up to a cent, and records the transfer. The cashier adds only what the
   * games do not have: what it holds itself is on its way into the games and may be gone when the request arrives.
   */
  private async take(accountId: string, id: string, units: bigint, held: bigint, kind: TransferKind, key: string,
    refusal: (available: bigint) => CryptoError): Promise<DatabaseRow> {
    await this.locked(accountId, async () => {
      if (await this.transfer(id)) return;
      const balance = BigInt(await demoBalanceUnits(this.db, accountId)) * UNITS_PER_CENT;
      if (units - balance > held) throw refusal(balance + held);
      await this.takeUnder(accountId, id, units, kind, key);
    });
    return (await this.transfer(id))!;
  }
  /** Under the lock of the player's balance: what the games have of the sum, and the transfer it travels in. won: see cash-transfers-v3. */
  private async takeUnder(accountId: string, id: string, units: bigint, kind: TransferKind, key: string, won = 0) {
    const whole = Number((units + UNITS_PER_CENT - 1n) / UNITS_PER_CENT), now = this.now();
    const balance = await demoBalanceUnits(this.db, accountId), cents = Math.min(whole, balance);
    if (cents) {
      await saveDemoUnits(this.db, accountId, balance - cents);
      await recordDemoUnits(this.db, accountId, id, 'deposit', -cents, balance - cents, kind === 'debit' ? CASHIER_DEBIT_SOURCE : CASHIER_SOURCE);
    }
    await this.db.prepare(`INSERT INTO cash_transfers(id,account_id,direction,kind,cents,asked_cents,won_cents,state,request_key,next_try_at,created_at,updated_at)
      VALUES(?,?,'out',?,?,?,?,'sent',?,?,?,?)`).run(id, accountId, kind, cents, cents, won, key, now + FIRST_CHECK, now, now);
  }

  /** «Не отправлять заявку» of the player, for a request whose answer was lost. */
  async voidRequest(accountId: string, id: string) {
    await this.ready;
    const row = await this.transfer(id);
    // The history of the player shows the number of a debit: it is not a request the player may drop.
    if (row && (row.account_id !== accountId || row.kind !== 'cashier')) throw new CryptoError(409, ID_USED);
    const { voided, made } = await this.settle(accountId, id, 'cashier');
    return { voided, payout: made };
  }

  /**
   * Voids the id at the payment service and closes the transfer by its answer. Both answers are final: a voided id never makes a payout or
   * a debit, one that exists has the money. A conflict means the id belongs to another player's request, so this one never counts.
   */
  private async settle(accountId: string, id: string, kind: TransferKind): Promise<{ voided: boolean; made: unknown }> {
    let answer: { voided?: unknown; payout?: unknown; adjustment?: unknown };
    try { answer = await (kind === 'debit' ? this.payments.adjustmentVoid(accountId, id) : this.payments.chainPayoutVoid(accountId, id)) as typeof answer; }
    catch (error) {
      // Any other failure says nothing about the request. The player is told to ask again: an answer below 500 would end the request for them.
      if (!(error instanceof CryptoError) || error.status !== 409) throw new CryptoError(503, NO_ANSWER);
      answer = { voided: true };
    }
    const made = kind === 'debit' ? answer?.adjustment : answer?.payout;
    if (typeof answer?.voided !== 'boolean' || answer.voided === !!made) throw new CryptoError(503, NO_ANSWER);
    if (made) return { voided: false, made: kind === 'debit' ? await this.debited(accountId, id, answer) : await this.done(accountId, id, made) };
    await this.close(accountId, id, 'returned', 0);
    return { voided: true, made: null };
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
      if (back < 0) throw new Error('The cashier took more from the games than the transfer holds');
      if (back) await this.add(accountId, id, back, row.kind === 'debit' ? CASHIER_DEBIT_SOURCE : CASHIER_RETURN_SOURCE);
      await this.db.prepare('UPDATE cash_transfers SET state=?,cents=?,updated_at=? WHERE id=?').run(state, taken, this.now(), id);
    });
  }

  /** Closes transfers whose request ended without an answer. Never makes a payout or a debit: it only voids, or finds what was made. */
  async resolve() {
    if (this.resolving) return this.resolving;
    return this.resolving = this.resolveDue().finally(() => { this.resolving = undefined; });
  }
  private async resolveDue() {
    await this.ready;
    const due = await this.db.prepare("SELECT id,account_id,kind,attempts FROM cash_transfers WHERE state='sent' AND next_try_at<=? ORDER BY next_try_at LIMIT 20").all(this.now());
    for (const row of due) {
      try { await this.settle(String(row.account_id), String(row.id), row.kind as TransferKind); }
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
      coalesce((SELECT sum(stake_units) FROM virtual_pvp_holds WHERE state='held'),0)::text AS stakes,
      coalesce((SELECT sum(cents) FROM cash_transfers WHERE direction='in'),0)::text AS moved_in,
      coalesce((SELECT sum(cents) FROM cash_transfers WHERE direction='out' AND state<>'returned'),0)::text AS moved_out`).get())!;
    const units = (cents: unknown) => BigInt(String(cents)) * UNITS_PER_CENT;
    const players = accountIds.length ? await this.db.prepare(`SELECT account_id,(balance*100+fraction_units)::text AS cents FROM demo_wallets
      WHERE account_id=ANY(?::text[])`).all(accountIds) : [];
    // The stakes of a match that is still played go to one of its players or back to both.
    const games = units(row.balance) + units(row.held) + units(row.stakes);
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
      wallets: Object.fromEntries(Object.entries(report.wallets).map(([id, wallet]) => {
        const games = totals.players[id];
        return [id, games === undefined ? wallet : { ...wallet, available: add(wallet.available, games), games }];
      })) };
  }
  /** What was played here, by the filters of the owner's report. */
  async play(filters: Partial<FinanceFilters>) { await this.ready; return cashPlay(this.db, filters); }
  /** Players who play against each other with this money (all, or the pairs of these players). */
  async pairs(players?: string[]) { await this.ready; return duelPairs(this.db, this.now(), { players }); }
  async stop() { await this.resolving?.catch(() => {}); await this.db.close(); }
}
