import { randomInt, randomUUID } from 'node:crypto';
import { PostgresDatabase, type DatabaseRow } from '../database';
import { applySchemaMigration } from '../database-migrations';
import { CRYPTO_SETTLEMENT, validCurrency, type CryptoQuote, type CryptoWallet, type CryptoOperation } from '../../src/shared/cryptoWallet';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import { validUsdtRequest, type UsdtRequest, type UsdtRound } from '../../src/shared/usdtWallet';
import { prepareGame, verifyGameRound } from '../games/core';
import { amount, decimal, units } from './amounts';
import { CryptoError, type CryptoConfig } from './config';
import { providerId, validIpn, type CryptoProvider } from './nowpayments';
import type { LedgerChange } from '../payments/outbox';
import { CryptoDisplayRates } from './displayRates';
import { adjustmentRequest, creditRefusal, debitRefusal, requireFinanceAdmin, sameAdjustment } from '../admin/validation';
import type { FinanceAdjustment } from '../../src/shared/financeAdmin';
import { immutableLedgerTables } from '../finance/pg-ledger-schema';
import { PROVISIONAL_UNITS_SQL } from '../chain-gateway/finality-schema';
import { UNITS_PER_CENT } from '../../src/shared/cashBalance';

const fail = (status: number, message: string): never => { throw new CryptoError(status, message); };
const json = (row: DatabaseRow) => JSON.parse(String(row.detail));
const money = (value: unknown): bigint => {
  if (!nileUnits(value) || BigInt(value) < 1n || BigInt(value) > 1000000000000n) fail(400, 'Недопустимая сумма USDT.');
  return BigInt(value as string);
};
/** The casino's money in the own gateway (server/chain-gateway/reserve.ts): in its wallets, asked from the chain, and what the database adds. */
export interface CasinoReserve {
  wallets(): Promise<bigint>;
  shown(): Promise<{ units: bigint | null; at: number }>;
  recorded(): Promise<{ units: bigint; waiting: bigint }>;
  /** Every network is a test one: its coins are worth nothing. */
  readonly test: boolean;
}
/**
 * What a credit of the owner is checked against. held: the casino's money at the provider and in its wallets, read before the ledger lock
 * (casinoHeld). gamesWonUnits: what the players together won in the casino games (below zero: lost); only the game server knows it, and once
 * money moved into the games no credit passes without it. kind 'return': what a write-off took comes back (server/chain-gateway/writeoff.ts).
 */
export interface CreditCover { held?: bigint; gamesWonUnits?: bigint; kind?: OwnerCredit['kind'] }
/** A credit of the owner as the notice about it names it. */
export interface OwnerCredit { id: string; playerId: string; units: string; kind: 'adjust' | 'return' }
/** Ledger moves of own gateway payouts, available only inside CryptoStore.chainPayoutLedger (the ledger lock). */
export interface ChainPayoutLedger {
  available(accountId: string): Promise<bigint>;
  held(accountId: string): Promise<boolean>;
  /** Money that comes back from the games for the payout `id`, in the same transaction that reserves it; once per payout. */
  fromGames(accountId: string, id: string, units: bigint): Promise<void>;
  /** What came back from the games for the payout `id`; 0 when nothing did. */
  funded(id: string): Promise<bigint>;
  operation(id: string): Promise<{ accountId: string; requestKey: string; state: string; kind: string } | null>;
  reserve(accountId: string, id: string, requestKey: string, units: string, detail: Record<string, string>): Promise<void>;
  /** The state shown in the wallet history while the payout is open; final states come only from finish and refund. */
  state(id: string, state: string, txHash?: string): Promise<void>;
  finish(id: string, txHash: string): Promise<void>;
  refund(id: string, txHash?: string): Promise<void>;
}
const schema = [
  `CREATE TABLE IF NOT EXISTS crypto_wallets(account_id TEXT PRIMARY KEY REFERENCES accounts(id),
    balance_units BIGINT NOT NULL DEFAULT 0 CHECK(balance_units>=0 AND balance_units<=1000000000000),
    reserved_units BIGINT NOT NULL DEFAULT 0 CHECK(reserved_units>=0 AND reserved_units<=1000000000000))`,
  `CREATE TABLE IF NOT EXISTS crypto_operations(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),
    kind TEXT NOT NULL CHECK(kind IN ('deposit','withdrawal')),request_key TEXT NOT NULL,state TEXT NOT NULL,
    amount_units BIGINT NOT NULL CHECK(amount_units>0 AND amount_units<=1000000000000),credited_units BIGINT NOT NULL DEFAULT 0 CHECK(credited_units>=0),
    payment_id TEXT UNIQUE,conversion_id TEXT UNIQUE,payout_id TEXT UNIQUE,batch_id TEXT,
    detail TEXT NOT NULL,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS crypto_operations_account ON crypto_operations(account_id,created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS crypto_operations_pending ON crypto_operations(updated_at) WHERE state NOT IN ('finished','rejected','expired','refunded')`,
  `CREATE TABLE IF NOT EXISTS crypto_quotes(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),request_key TEXT NOT NULL,detail TEXT NOT NULL,created_at BIGINT NOT NULL,expires_at BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS crypto_quotes_account ON crypto_quotes(account_id,created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS crypto_ledger(id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),operation_id TEXT NOT NULL,entry_key TEXT UNIQUE NOT NULL,
    available_delta BIGINT NOT NULL,reserved_delta BIGINT NOT NULL,counterparty_delta BIGINT NOT NULL,
    balance_units BIGINT NOT NULL CHECK(balance_units>=0),reserved_units BIGINT NOT NULL CHECK(reserved_units>=0),created_at BIGINT NOT NULL,
    CHECK(available_delta+reserved_delta+counterparty_delta=0))`,
  `CREATE INDEX IF NOT EXISTS crypto_ledger_account ON crypto_ledger(account_id,id DESC)`,
  `CREATE TABLE IF NOT EXISTS crypto_rounds(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),request_key TEXT NOT NULL,result TEXT NOT NULL,created_at BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS crypto_rounds_account ON crypto_rounds(account_id,created_at DESC)`,
];

export class CryptoStore {
  readonly ready: Promise<void>;
  private treasury?: { units: bigint; until: number };
  private reconciliation?: Promise<void>;
  private displayRates: CryptoDisplayRates;
  /** Set by the payment service while the own gateway has a casino wallet. */
  reserve?: CasinoReserve;
  /** Set with the own gateway: called inside the transaction of every credit of the owner, so there is no credit without its notice. */
  credited?: (credit: OwnerCredit) => Promise<void>;
  constructor(readonly db: PostgresDatabase, readonly config: CryptoConfig, readonly provider: CryptoProvider,
    prerequisite: Promise<void> = Promise.resolve(), private now = Date.now, private draw = randomInt,
    private ledgerChanged?: (change: LedgerChange) => Promise<void>,
    readonly externalCreditsEnabled: boolean | ((accountId: string) => boolean) = false) {
    this.ready = prerequisite.then(async () => {
      await applySchemaMigration(db, { id: 'crypto-gateway-v1', statements: schema });
      await applySchemaMigration(db,{id:'finance-admin-adjustments-v1',statements:[
        `CREATE TABLE IF NOT EXISTS finance_adjustments(id TEXT PRIMARY KEY,actor_id TEXT NOT NULL,player_id TEXT NOT NULL REFERENCES accounts(id),
          delta_units BIGINT NOT NULL CHECK(delta_units<>0),reason TEXT NOT NULL,created_at BIGINT NOT NULL)`,
      ]});
      // Numbers of debits that were refused or lost their answer: such a number never debits later (server/cash returns the money to the games).
      await applySchemaMigration(db,{id:'finance-adjustment-voids-v1',statements:[
        `CREATE TABLE finance_adjustment_voids(id TEXT PRIMARY KEY,player_id TEXT NOT NULL REFERENCES accounts(id),created_at BIGINT NOT NULL)`,
      ]});
      await db.transaction(() => immutableLedgerTables(db,['finance_adjustments','finance_adjustment_voids'],'immutable finance adjustment'));
      await applySchemaMigration(db, { id: 'payment-wallet-holds-v1', statements: [
        `CREATE TABLE crypto_wallet_holds(account_id TEXT NOT NULL REFERENCES accounts(id),operation_id TEXT PRIMARY KEY,
          reason TEXT NOT NULL,created_at BIGINT NOT NULL)`,
      ] });
    });
    this.displayRates = new CryptoDisplayRates((from, to, value) => provider.estimate(from, to, value), now);
  }
  private enabled(withdrawal = false) {
    if (!this.config.enabled) fail(503, 'Криптовалютные платежи пока не подключены.');
    if (withdrawal && !this.config.withdrawals) fail(503, 'Вывод криптовалюты пока не подключен.');
  }
  private async atomic<T>(fn: () => Promise<T>) {
    await this.ready;
    return this.db.transaction(fn, { lockKey: 'crypto-ledger' });
  }
  private async walletRow(accountId: string) {
    await this.db.prepare('INSERT INTO crypto_wallets(account_id) VALUES (?) ON CONFLICT DO NOTHING').run(accountId);
    return (await this.db.prepare('SELECT * FROM crypto_wallets WHERE account_id=?').get(accountId))!;
  }
  private async post(accountId: string, id: string, key: string, available: bigint, reserved: bigint) {
    if (await this.db.prepare('SELECT 1 FROM crypto_ledger WHERE entry_key=?').get(key)) return;
    const row = await this.walletRow(accountId), balance = BigInt(row.balance_units) + available, pending = BigInt(row.reserved_units) + reserved;
    if (balance < 0n) fail(409, 'Недостаточно USDT на доступном балансе.');
    if (pending < 0n || balance + pending > 1000000000000n) fail(409, 'Операция превышает лимит кошелька.');
    await this.db.prepare('UPDATE crypto_wallets SET balance_units=?,reserved_units=? WHERE account_id=?').run(String(balance), String(pending), accountId);
    const createdAt = this.now();
    await this.db.prepare(`INSERT INTO crypto_ledger(account_id,operation_id,entry_key,available_delta,reserved_delta,counterparty_delta,balance_units,reserved_units,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(accountId, id, key, String(available), String(reserved), String(-available - reserved), String(balance), String(pending), createdAt);
    await this.ledgerChanged?.({ accountId, operationId: id, entryKey: key, available, reserved, createdAt });
  }
  async creditStarsDeposit(accountId: string, id: string, value: string, chargeId: string, stars: number) {
    const credited = money(value), key = JSON.stringify([accountId, 'telegram-stars', value, chargeId, stars]);
    return this.atomic(async () => {
      const existing = await this.row(id);
      if (existing) { if (existing.request_key !== key) fail(409, 'Платёж Stars уже использован.'); return; }
      await this.post(accountId, id, 'deposit:telegram-stars:' + chargeId, credited, 0n);
      await this.db.prepare(`INSERT INTO crypto_operations(id,account_id,kind,request_key,state,amount_units,credited_units,detail,created_at,updated_at)
        VALUES (?,?,'deposit',?,'finished',?,?,?,?,?)`).run(id, accountId, key, value, value,
        JSON.stringify({ currency: 'xtr', payAmount: String(stars), provider: 'telegram-stars' }), this.now(), this.now());
    });
  }
  // Own crypto gateway: one verified, finalized on-chain transfer credits once. `record` runs in the same ledger transaction.
  async creditChainDeposit(accountId: string, id: string, depositKey: string, value: string, detail: Record<string, string>, record: () => Promise<void>) {
    const credited = money(value), key = JSON.stringify([accountId, 'chain', depositKey]);
    if (!/^[a-z0-9-]{1,32}:0x[0-9a-f]{64}:\d{1,6}$/.test(depositKey)) throw new Error('Invalid chain deposit key');
    return this.atomic(async () => {
      const existing = await this.row(id);
      if (existing) {
        if (existing.request_key !== key || String(existing.credited_units) !== value) fail(409, 'Перевод уже использован.');
        await record();
        return;
      }
      await this.post(accountId, id, 'deposit:chain:' + depositKey, credited, 0n);
      await this.db.prepare(`INSERT INTO crypto_operations(id,account_id,kind,request_key,state,amount_units,credited_units,detail,created_at,updated_at)
        VALUES (?,?,'deposit',?,'finished',?,?,?,?,?)`).run(id, accountId, key, value, value,
        JSON.stringify({ ...detail, payAmount: amount(credited), provider: 'chain' }), this.now(), this.now());
      await record();
    });
  }
  /**
   * Moves the available balance of players into the games, in whole cents (server/cash: the player has one balance and plays with it).
   * The event to-games tells the game server, which adds the money there once. A balance under review (crypto_wallet_holds) stays here.
   * A crash between two players loses nothing: the next pass moves the rest.
   */
  async moveToGames(allowed: (accountId: string) => boolean) {
    await this.ready;
    const rows = await this.db.prepare(`SELECT account_id FROM crypto_wallets w WHERE balance_units>=?
      AND NOT EXISTS (SELECT 1 FROM crypto_wallet_holds h WHERE h.account_id=w.account_id) ORDER BY account_id`).all(String(UNITS_PER_CENT));
    let moved = 0;
    for (const row of rows) {
      const accountId = String(row.account_id);
      if (!allowed(accountId)) continue;
      await this.atomic(async () => {
        const balance = BigInt((await this.walletRow(accountId)).balance_units), units = balance - balance % UNITS_PER_CENT;
        if (!units || await this.db.prepare('SELECT 1 FROM crypto_wallet_holds WHERE account_id=?').get(accountId)) return;
        const id = randomUUID();
        await this.post(accountId, id, 'to-games:' + id, -units, 0n);
        moved++;
      });
    }
    return moved;
  }
  async holdStarsRefund(accountId: string, id: string) {
    return this.atomic(async () => {
      await this.db.prepare(`INSERT INTO crypto_wallet_holds(account_id,operation_id,reason,created_at)
        VALUES (?,?,'telegram-stars-refund',?) ON CONFLICT DO NOTHING`).run(accountId, id, this.now());
      await this.db.prepare("UPDATE crypto_operations SET state='review',updated_at=? WHERE id=? AND account_id=?")
        .run(this.now(), id, accountId);
    });
  }
  /**
   * Own gateway payouts (server/chain-gateway/payouts.ts): `run` gets the ledger moves of payouts under the ledger lock, in one transaction
   * with the payout's own writes. A payout is a crypto_operations row of kind withdrawal with detail.provider 'chain'; NOWPayments code
   * never advances it. reserve moves the amount from available to reserved, finish takes the reserve to the casino once the transfer is
   * final, refund returns it to available. Each move posts once per entry key, so a replay changes nothing.
   */
  async chainPayoutLedger<T>(run: (ledger: ChainPayoutLedger) => Promise<T>): Promise<T> {
    return this.atomic(() => run({
      available: async accountId => BigInt((await this.walletRow(accountId)).balance_units),
      held: async accountId => !!await this.db.prepare('SELECT 1 FROM crypto_wallet_holds WHERE account_id=?').get(accountId),
      fromGames: (accountId, id, value) => {
        if (value <= 0n || value % UNITS_PER_CENT) throw new Error('Invalid amount from the games');
        return this.post(accountId, id, 'from-games:' + id, value, 0n);
      },
      funded: async id => BigInt((await this.db.prepare('SELECT available_delta FROM crypto_ledger WHERE entry_key=?').get('from-games:' + id))?.available_delta ?? 0),
      operation: async id => {
        const row = await this.row(id);
        return row ? { accountId: String(row.account_id), requestKey: String(row.request_key), state: String(row.state), kind: String(row.kind) } : null;
      },
      reserve: async (accountId, id, requestKey, value, detail) => {
        const units = money(value);
        await this.post(accountId, id, 'reserve:' + id, -units, units);
        await this.db.prepare(`INSERT INTO crypto_operations(id,account_id,kind,request_key,state,amount_units,detail,created_at,updated_at)
          VALUES (?,?,'withdrawal',?,'checking',?,?,?,?)`).run(id, accountId, requestKey, value, JSON.stringify({ ...detail, provider: 'chain' }), this.now(), this.now());
      },
      state: async (id, state, txHash) => {
        const row = await this.row(id);
        if (!row || row.kind !== 'withdrawal' || json(row).provider !== 'chain' || ['finished', 'refunded'].includes(row.state)) return;
        const detail = json(row);
        if (txHash !== undefined) detail.txHash = txHash;
        await this.db.prepare('UPDATE crypto_operations SET state=?,detail=?,updated_at=? WHERE id=?').run(state, JSON.stringify(detail), this.now(), id);
      },
      finish: async (id, txHash) => {
        const row = await this.row(id);
        if (!row || row.kind !== 'withdrawal' || json(row).provider !== 'chain') throw new Error('Unknown chain payout');
        if (['finished', 'refunded'].includes(row.state)) return;
        await this.post(String(row.account_id), id, 'paid:' + id, 0n, -BigInt(row.amount_units));
        const detail = { ...json(row), txHash };
        await this.db.prepare("UPDATE crypto_operations SET state='finished',detail=?,updated_at=? WHERE id=?").run(JSON.stringify(detail), this.now(), id);
      },
      refund: async (id, txHash) => {
        const row = await this.row(id);
        if (!row || row.kind !== 'withdrawal' || json(row).provider !== 'chain') throw new Error('Unknown chain payout');
        if (['finished', 'refunded'].includes(row.state)) return;
        await this.post(String(row.account_id), id, 'refund:' + id, BigInt(row.amount_units), -BigInt(row.amount_units));
        const detail = { ...json(row), ...(txHash === undefined ? {} : { txHash }) };
        await this.db.prepare("UPDATE crypto_operations SET state='refunded',detail=?,updated_at=? WHERE id=?").run(JSON.stringify(detail), this.now(), id);
      },
    }));
  }
  /**
   * The rule of own gateway payouts for this withdrawal too (owner decision of 17.12.2026): money of a deposit credited at the safe block
   * leaves only once it is final, so the balance left after this reserve must cover the player's deposits that are not final
   * (PROVISIONAL_UNITS_SQL). Refused, never queued: the reserve is undone with the transaction. Called under the ledger lock, after the
   * reserve. A database without the gateway's finality table (a store without the gateway) holds no such money.
   */
  private async chainFinal(accountId: string) {
    if ((await this.db.prepare("SELECT to_regclass('chain_deposit_finality') IS NOT NULL AS present").get())?.present !== true) return;
    const row = await this.db.prepare(`SELECT ${PROVISIONAL_UNITS_SQL('?')}::text AS units`).get(accountId);
    if (BigInt((await this.walletRow(accountId)).balance_units) < BigInt(String(row?.units ?? '0'))) {
      fail(409, 'Вывод ждёт окончательного подтверждения недавнего пополнения. Попробуй через полчаса.');
    }
  }
  private async withdrawable(accountId: string) {
    if (await this.db.prepare('SELECT 1 FROM crypto_wallet_holds WHERE account_id=?').get(accountId))
      fail(409, 'Вывод приостановлен: требуется сверка возврата Stars. Обратись в поддержку.');
  }
  private async limit(accountId: string) {
    const row = await this.db.prepare('SELECT count(*) AS n FROM (SELECT 1 FROM crypto_operations WHERE account_id=? AND created_at>? LIMIT 20) recent').get(accountId, this.now() - 60000);
    if (Number(row?.n) >= 20) fail(429, 'Слишком много операций. Подожди минуту.');
  }
  private view(row: DatabaseRow): CryptoOperation {
    const detail = json(row);
    return { id: String(row.id), kind: row.kind, state: String(row.state), amountUnits: String(row.amount_units), creditedUnits: String(row.credited_units),
      currency: detail.currency, address: detail.address ?? '', memo: detail.memo ?? '', payAmount: detail.payAmount ?? '', txHash: detail.txHash ?? '', createdAt: Number(row.created_at) };
  }
  private async row(id: string) { return this.db.prepare('SELECT * FROM crypto_operations WHERE id=?').get(id); }
  async operation(accountId: string, id: string) {
    await this.ready;
    const row = await this.row(id);
    if (!row || row.account_id !== accountId) fail(404, 'Операция не найдена.');
    return this.view(row!);
  }
  async snapshot(accountId: string): Promise<CryptoWallet> {
    const external = typeof this.externalCreditsEnabled === 'function' ? this.externalCreditsEnabled(accountId) : this.externalCreditsEnabled;
    if (!this.config.enabled && !external) return { state: 'disabled' };
    return this.atomic(async () => {
      const row = await this.walletRow(accountId);
      const liabilities = BigInt((await this.db.prepare('SELECT coalesce(sum(balance_units+reserved_units),0)::text AS units FROM crypto_wallets').get())!.units);
      const ready = this.config.games && !!this.treasury && this.treasury.until > this.now();
      const capital = ready && this.treasury!.units > liabilities ? this.treasury!.units - liabilities : 0n;
      const operations = (await this.db.prepare('SELECT * FROM crypto_operations WHERE account_id=? ORDER BY created_at DESC,id DESC LIMIT 50').all(accountId)).map(row => this.view(row));
      const rounds = (await this.db.prepare('SELECT result FROM crypto_rounds WHERE account_id=? ORDER BY created_at DESC,id DESC LIMIT 50').all(accountId)).map(row => JSON.parse(String(row.result)) as UsdtRound);
      return { state: 'enabled', provider: 'nowpayments', asset: 'USDT', scale: 6, balanceUnits: String(row.balance_units), reservedUnits: String(row.reserved_units),
        cryptoDepositsEnabled: this.config.enabled,
        withdrawalsEnabled: this.config.enabled && this.config.withdrawals && !await this.db.prepare('SELECT 1 FROM crypto_wallet_holds WHERE account_id=?').get(accountId),
        gamesEnabled: this.config.enabled && this.config.games, ready, maxStakeUnits: { 'royal-coins': String(capital / 11n), 'royal-roulette': String(capital / 35n) }, operations, rounds };
    });
  }
  async currencies() { this.enabled(); return this.provider.currencies(); }
  async displayRate(currency: unknown) { this.enabled(); return this.displayRates.get(currency); }
  private async currency(code: unknown, memo?: string) {
    if (!validCurrency(code)) fail(400, 'Выбери валюту и сеть из списка.');
    const row = (await this.provider.currencies()).find(row => row.code === code);
    if (!row) fail(400, 'Это направление сейчас недоступно.');
    if (row!.memo && memo !== undefined && !memo) fail(400, 'Для этой валюты нужен memo или тег назначения.');
    return row!;
  }
  async deposit(accountId: string, value: unknown) {
    this.enabled();
    const request = value as any;
    if (!request || Object.keys(request).sort().join(',') !== 'amountUnits,currency,id' || !gameAccountId(request.id) || !validCurrency(request.currency)) fail(400, 'Некорректный запрос пополнения.');
    const requested = money(request.amountUnits), key = JSON.stringify([accountId, 'deposit', request.amountUnits, request.currency]);
    const existing = await this.atomic(() => this.row(request.id));
    if (existing) { if (existing.request_key !== key) fail(409, 'Нельзя изменить отправленную операцию.'); return this.view(existing); }
    await this.currency(request.currency);
    const [estimate, minimum] = await Promise.all([this.provider.estimate(CRYPTO_SETTLEMENT, request.currency, amount(requested)), this.provider.minimum(request.currency, CRYPTO_SETTLEMENT)]);
    if (units(estimate, 18) < units(minimum, 18)) fail(400, 'Сумма ниже минимального платежа для выбранной сети.');
    const claimed = await this.atomic(async () => {
      const row = await this.row(request.id);
      if (row) { if (row.request_key !== key) fail(409, 'Нельзя изменить отправленную операцию.'); return false; }
      await this.limit(accountId);
      await this.db.prepare(`INSERT INTO crypto_operations(id,account_id,kind,request_key,state,amount_units,detail,created_at,updated_at) VALUES (?,?,'deposit',?,'creating',?,?,?,?)`)
        .run(request.id, accountId, key, request.amountUnits, JSON.stringify({ currency: request.currency }), this.now(), this.now());
      return true;
    });
    if (claimed) {
      try { await this.applyPayment(await this.provider.createPayment(request.id, request.currency, amount(requested))); }
      catch {
        await this.atomic(() => this.db.prepare("UPDATE crypto_operations SET state='review',updated_at=? WHERE id=? AND state='creating'").run(this.now(), request.id));
      }
    }
    return this.operation(accountId, request.id);
  }
  async applyPayment(payment: Record<string, any>) {
    if (!gameAccountId(payment?.order_id)) throw new Error('Unknown provider order');
    const id = providerId(payment.payment_id);
    await this.atomic(async () => {
      const row = await this.row(payment.order_id);
      if (!row || row.kind !== 'deposit') throw new Error('Unknown provider deposit');
      const detail = json(row);
      if ((row.payment_id && row.payment_id !== id) || String(payment.pay_currency).toLowerCase() !== detail.currency
        || String(payment.price_currency).toLowerCase() !== CRYPTO_SETTLEMENT || units(payment.price_amount) !== BigInt(row.amount_units)) throw new Error('Provider deposit mismatch');
      const state = String(payment.payment_status).toLowerCase();
      if (!['waiting', 'confirming', 'confirmed', 'sending', 'finished', 'partially_paid', 'failed', 'expired', 'refunded'].includes(state)) throw new Error('Unknown payment state');
      detail.address = typeof payment.pay_address === 'string' ? payment.pay_address : detail.address;
      detail.payAmount = decimal(payment.pay_amount);
      detail.memo = String(payment.payin_extra_id ?? '');
      if (state === 'finished') {
        if (String(payment.outcome_currency).toLowerCase() !== CRYPTO_SETTLEMENT) throw new Error('Settlement currency must be USDT TRC20');
        const received = units(payment.outcome_amount), previous = BigInt(row.credited_units);
        if (received <= 0n || received > 1000000000000n || received < previous) throw new Error('Invalid settled amount');
        if (received > previous) await this.post(String(row.account_id), String(row.id), 'deposit:' + id + ':' + received, received - previous, 0n);
        await this.db.prepare('UPDATE crypto_operations SET credited_units=? WHERE id=?').run(String(received), row.id);
      }
      // A late callback can increase a completed deposit, but cannot rewind its state.
      await this.db.prepare('UPDATE crypto_operations SET payment_id=?,state=?,detail=?,updated_at=? WHERE id=?')
        .run(id, row.state === 'finished' ? 'finished' : state, JSON.stringify(detail), this.now(), row.id);
    });
  }
  async quote(accountId: string, value: unknown): Promise<CryptoQuote> {
    this.enabled(true);
    const request = value as any;
    if (!request || Object.keys(request).sort().join(',') !== 'address,amountUnits,currency,id,memo' || !gameAccountId(request.id)
      || typeof request.address !== 'string' || !/^[!-~]{8,200}$/.test(request.address) || typeof request.memo !== 'string' || !/^[ -~]{0,128}$/.test(request.memo)) fail(400, 'Проверь сумму и реквизиты вывода.');
    const requested = money(request.amountUnits), key = JSON.stringify([accountId, request.amountUnits, request.currency, request.address, request.memo]);
    const previous = await this.atomic(() => this.db.prepare('SELECT * FROM crypto_quotes WHERE id=?').get(request.id));
    if (previous) { if (previous.request_key !== key) fail(409, 'Нельзя изменить расчет вывода.'); return json(previous) as CryptoQuote; }
    await this.currency(request.currency, request.memo);
    await this.provider.validateAddress(request.currency, request.address, request.memo);
    const gross = request.currency === CRYPTO_SETTLEMENT ? amount(requested) : await this.provider.estimate(CRYPTO_SETTLEMENT, request.currency, amount(requested));
    const fee = await this.provider.fee(request.currency, gross);
    const expected = units(gross, 18), feeUnits = units(fee, 18, true);
    const lower = expected * BigInt(10000 - this.config.conversionMarginBps) / 10000n - 2n * feeUnits;
    if (lower <= 0n || units(amount(lower, 18)) === 0n) fail(400, 'Комиссия слишком велика для этой суммы. Увеличь сумму или выбери другую сеть.');
    const quote: CryptoQuote = { id: request.id, amountUnits: request.amountUnits, currency: request.currency, address: request.address, memo: request.memo,
      estimatedAmount: gross, networkFee: fee, minimumReceive: amount(lower, 18), expiresAt: this.now() + 120000 };
    await this.atomic(async () => {
      const recent = await this.db.prepare('SELECT count(*) AS n FROM crypto_quotes WHERE account_id=? AND created_at>?').get(accountId, this.now() - 60000);
      await this.withdrawable(accountId);
      if (Number(recent?.n) >= 20) fail(429, 'Слишком много расчетов. Подожди минуту.');
      const row = await this.walletRow(accountId);
      if (BigInt(row.balance_units) < requested) fail(409, 'Недостаточно USDT на доступном балансе.');
      const found = await this.db.prepare('SELECT * FROM crypto_quotes WHERE id=?').get(request.id);
      if (found && found.request_key !== key) fail(409, 'Нельзя изменить расчет вывода.');
      await this.db.prepare('INSERT INTO crypto_quotes(id,account_id,request_key,detail,created_at,expires_at) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(quote.id, accountId, key, JSON.stringify(quote), this.now(), quote.expiresAt);
    });
    return json((await this.db.prepare('SELECT * FROM crypto_quotes WHERE id=?').get(request.id))!) as CryptoQuote;
  }
  async withdraw(accountId: string, value: unknown) {
    this.enabled(true);
    const request = value as any;
    if (!request || Object.keys(request).sort().join(',') !== 'id,quoteId' || !gameAccountId(request.id) || !gameAccountId(request.quoteId)) fail(400, 'Подтверди расчет вывода.');
    await this.atomic(async () => {
      const key = JSON.stringify([accountId, 'withdrawal', request.quoteId]);
      const existing = await this.row(request.id);
      if (existing) { if (existing.request_key !== key) fail(409, 'Нельзя изменить отправленный вывод.'); return; }
      await this.withdrawable(accountId);
      const saved = await this.db.prepare('SELECT * FROM crypto_quotes WHERE id=? AND account_id=?').get(request.quoteId, accountId);
      if (!saved || Number(saved.expires_at) <= this.now()) fail(409, 'Расчет устарел. Получи новый курс.');
      // A confirmed quote can create only one withdrawal, even with another browser request id.
      if (await this.db.prepare("SELECT 1 FROM crypto_operations WHERE kind='withdrawal' AND request_key=?").get(key)) fail(409, 'Этот расчет уже использован для вывода.');
      await this.limit(accountId);
      const quote = json(saved!) as CryptoQuote;
      await this.post(accountId, request.id, 'reserve:' + request.id, -money(quote.amountUnits), money(quote.amountUnits));
      await this.chainFinal(accountId);
      await this.db.prepare(`INSERT INTO crypto_operations(id,account_id,kind,request_key,state,amount_units,detail,created_at,updated_at) VALUES (?,?,'withdrawal',?,'queued',?,?,?,?)`)
        .run(request.id, accountId, key, quote.amountUnits, JSON.stringify(quote), this.now(), this.now());
    });
    await this.advance(request.id);
    return this.operation(accountId, request.id);
  }
  private async claim(id: string, expected: string, next: string) {
    return this.atomic(async () => (await this.db.prepare(`UPDATE crypto_operations SET state=?,updated_at=? WHERE id=? AND state=?
      AND NOT EXISTS (SELECT 1 FROM crypto_wallet_holds h WHERE h.account_id=crypto_operations.account_id)`)
      .run(next, this.now(), id, expected)).changes === 1);
  }
  private async update(id: string, state: string, detail?: Record<string, any>) {
    await this.atomic(async () => {
      const row = await this.row(id);
      if (!row || ['finished', 'refunded'].includes(row.state)) return;
      await this.db.prepare('UPDATE crypto_operations SET state=?,detail=?,updated_at=? WHERE id=?').run(state, JSON.stringify(detail ?? json(row)), this.now(), id);
    });
  }
  private async refund(row: DatabaseRow) {
    await this.atomic(async () => {
      const current = (await this.row(row.id))!;
      if (['finished', 'refunded'].includes(current.state)) return;
      // Converted assets must be recovered and reconciled before restoring USDT liabilities.
      if (current.conversion_id) { await this.db.prepare("UPDATE crypto_operations SET state='review',updated_at=? WHERE id=?").run(this.now(), row.id); return; }
      await this.post(String(row.account_id), String(row.id), 'refund:' + row.id, BigInt(row.amount_units), -BigInt(row.amount_units));
      await this.db.prepare("UPDATE crypto_operations SET state='refunded',updated_at=? WHERE id=?").run(this.now(), row.id);
    });
  }
  async advance(id: string) {
    this.enabled(true);
    let row = await this.atomic(async () => {
      const row = await this.row(id);
      // Payouts of the own gateway are driven by server/chain-gateway/payouts.ts alone.
      if (row && json(row).provider === 'chain') return undefined;
      if (row?.kind === 'withdrawal' && !['finished', 'refunded'].includes(row.state)
        && await this.db.prepare('SELECT 1 FROM crypto_wallet_holds WHERE account_id=?').get(row.account_id)) {
        await this.db.prepare("UPDATE crypto_operations SET state='review',updated_at=? WHERE id=?").run(this.now(), id);
        return undefined;
      }
      return row;
    });
    if (!row || row.kind !== 'withdrawal' || ['finished', 'refunded', 'review'].includes(row.state)) return;
    const detail = json(row);
    if (row.state === 'queued' && await this.claim(id, 'queued', 'preparing')) {
      try {
        await this.currency(detail.currency, detail.memo);
        await this.provider.validateAddress(detail.currency, detail.address, detail.memo);
        const balance = await this.provider.balance();
        if (units(balance[CRYPTO_SETTLEMENT]?.amount ?? '0') < BigInt(row.amount_units)) throw new Error('Insufficient custody balance');
        if (detail.currency === CRYPTO_SETTLEMENT) { detail.convertedAmount = amount(BigInt(row.amount_units)); await this.update(id, 'converted', detail); }
        else if (await this.claim(id, 'preparing', 'conversion_sending')) {
          const converted = await this.provider.convert(detail.currency, amount(BigInt(row.amount_units)));
          const conversionId = providerId(converted.id);
          await this.atomic(() => this.db.prepare("UPDATE crypto_operations SET conversion_id=?,state='converting',updated_at=? WHERE id=? AND state='conversion_sending'").run(conversionId, this.now(), id));
        }
      } catch {
        const current = (await this.row(id))!;
        if (current.state === 'preparing') await this.refund(current);
        else await this.update(id, 'review');
        return;
      }
    }
    row = await this.row(id);
    if (!row) return;
    if (row.state === 'converting') {
      const converted = await this.provider.conversion(String(row.conversion_id));
      if (providerId(converted.id) !== row.conversion_id || String(converted.from_currency).toLowerCase() !== CRYPTO_SETTLEMENT
        || String(converted.to_currency).toLowerCase() !== detail.currency || units(converted.from_amount) !== BigInt(row.amount_units)) { await this.update(id, 'review'); return; }
      if (String(converted.status).toLowerCase() === 'rejected') { await this.update(id, 'review'); return; }
      if (String(converted.status).toLowerCase() !== 'finished') {
        await this.atomic(() => this.db.prepare("UPDATE crypto_operations SET updated_at=? WHERE id=? AND state='converting'").run(this.now(), id)); return;
      }
      detail.convertedAmount = decimal(converted.to_amount);
      await this.atomic(() => this.db.prepare("UPDATE crypto_operations SET state='converted',detail=?,updated_at=? WHERE id=? AND state='converting'").run(JSON.stringify(detail), this.now(), id));
    }
    row = (await this.row(id))!;
    if (row.state === 'converted' && await this.claim(id, 'converted', 'payout_preparing')) {
      try {
        const info = json(row), gross = units(info.convertedAmount, 18);
        const fee = units(await this.provider.fee(info.currency, info.convertedAmount), 18, true);
        // Keep a fee reserve in the payout asset. The operator covers any excess final network fee.
        const net = gross - 2n * fee, payoutUnits = net / 1000000000000n;
        if (net <= 0n || payoutUnits <= 0n || units(amount(payoutUnits), 18) < units(info.minimumReceive, 18)) throw new Error('Quote changed beyond accepted margin');
        info.payAmount = amount(payoutUnits); info.feeReserve = amount(gross - units(info.payAmount, 18), 18);
        await this.update(id, 'payout_preparing', info);
        if (await this.claim(id, 'payout_preparing', 'payout_sending')) {
          const batch = await this.provider.createPayout(id, info.currency, info.address, info.memo, info.payAmount);
          if (!Array.isArray(batch.withdrawals) || batch.withdrawals.length !== 1) throw new Error('Invalid provider batch');
          const payout = batch.withdrawals[0], payoutId = providerId(payout.id), batchId = providerId(batch.id);
          if (payout.unique_external_id !== id || payout.address !== info.address || String(payout.currency).toLowerCase() !== info.currency
            || units(payout.amount, 18) !== units(info.payAmount, 18)) throw new Error('Provider payout mismatch');
          await this.atomic(() => this.db.prepare("UPDATE crypto_operations SET payout_id=?,batch_id=?,state='verifying',updated_at=? WHERE id=? AND state='payout_sending'").run(payoutId, batchId, this.now(), id));
        }
      } catch { await this.update(id, 'review'); return; }
    }
    row = (await this.row(id))!;
    if (row.state === 'verifying') {
      // Verifying an existing batch can be retried; creating a money transfer cannot.
      const observed = await this.provider.payout(String(row.payout_id));
      if (['processing', 'sending', 'finished', 'failed', 'rejected'].includes(String(observed.status ?? observed.payout_status).toLowerCase())) await this.applyPayout(observed);
      else { await this.provider.verify(String(row.batch_id)); await this.claim(id, 'verifying', 'processing'); }
    }
    row = (await this.row(id))!;
    if (row.payout_id && ['processing', 'failed', 'sending', 'waiting', 'creating', 'verifying'].includes(row.state)) {
      await this.applyPayout(await this.provider.payout(String(row.payout_id)));
    }
  }
  async applyPayout(payout: Record<string, any>) {
    const payoutId = providerId(payout.id);
    await this.atomic(async () => {
      let row = await this.db.prepare('SELECT * FROM crypto_operations WHERE payout_id=?').get(payoutId);
      if (!row && gameAccountId(payout.unique_external_id)) {
        const candidate = await this.row(payout.unique_external_id);
        if (candidate?.kind === 'withdrawal' && !candidate.payout_id && ['payout_sending', 'review'].includes(candidate.state)) row = candidate;
      }
      if (!row || row.kind !== 'withdrawal') throw new Error('Unknown provider payout');
      const detail = json(row);
      if (payout.unique_external_id !== row.id || payout.address !== detail.address || String(payout.currency).toLowerCase() !== detail.currency
        || String(payout.extra_id ?? '') !== detail.memo || units(payout.amount, 18) !== units(detail.payAmount, 18)) throw new Error('Provider payout mismatch');
      if (!row.payout_id) {
        await this.db.prepare('UPDATE crypto_operations SET payout_id=?,batch_id=? WHERE id=? AND payout_id IS NULL').run(payoutId, providerId(payout.batch_withdrawal_id), row.id);
      }
      if (['finished', 'refunded'].includes(row.state)) return;
      const state = String(payout.status ?? payout.payout_status).toLowerCase();
      if (!['creating', 'waiting', 'processing', 'sending', 'finished', 'failed', 'rejected'].includes(state)) throw new Error('Unknown payout state');
      if (state === 'finished') {
        await this.post(String(row.account_id), String(row.id), 'paid:' + row.id, 0n, -BigInt(row.amount_units));
        detail.txHash = String(payout.hash ?? '').slice(0, 256);
      }
      // 'failed' is not final: NOWPayments can still resume this payout.
      const next = state === 'creating' && ['payout_sending', 'review', 'verifying'].includes(row.state) ? 'verifying' : state;
      await this.db.prepare('UPDATE crypto_operations SET state=?,detail=?,updated_at=? WHERE id=?').run(next, JSON.stringify(detail), this.now(), row.id);
      if (state === 'rejected') await this.refund(row);
    });
  }
  async handleIpn(event: Record<string, any>) {
    this.enabled();
    // Signed callbacks are hints; authoritative API reads also check the order and destination.
    if (event.payment_id !== undefined) await this.applyPayment(await this.provider.payment(providerId(event.payment_id)));
    else if (event.id !== undefined) await this.applyPayout(await this.provider.payout(providerId(event.id)));
    else throw new Error('Unknown provider notification');
  }
  async receiveIpn(body: unknown, signature: unknown) {
    this.enabled();
    if (!validIpn(body, signature, this.config.ipnSecret)) throw new CryptoError(401, 'Некорректная подпись уведомления.');
    await this.handleIpn(body as Record<string, any>); return { ok: true };
  }
  async refresh(accountId: string, id: string) {
    const op = await this.operation(accountId, id), row = (await this.row(id))!;
    if (op.kind === 'deposit' && row.payment_id) await this.applyPayment(await this.provider.payment(String(row.payment_id)));
    else if (op.kind === 'withdrawal' && json(row).provider !== 'chain') await this.advance(id);
    return this.operation(accountId, id);
  }
  async reconcile() {
    if (!this.config.enabled) return;
    if (this.reconciliation) return this.reconciliation;
    this.reconciliation = (async () => {
      await this.ready;
      if (this.config.games) {
        try { const balances = await this.provider.balance(); this.treasury = { units: units(balances[CRYPTO_SETTLEMENT]?.amount ?? '0'), until: this.now() + 45000 }; }
        catch { this.treasury = undefined; }
      }
      // Payouts of the own gateway are left to server/chain-gateway/payouts.ts.
      const pending = await this.db.prepare(`SELECT * FROM crypto_operations WHERE state NOT IN ('finished','refunded','rejected','expired','review')
        AND (kind<>'withdrawal' OR (detail::jsonb->>'provider') IS DISTINCT FROM 'chain') ORDER BY updated_at LIMIT 30`).all();
      for (const row of pending) {
        try {
          if (row.kind === 'deposit' && row.payment_id) await this.applyPayment(await this.provider.payment(String(row.payment_id)));
          else if (row.kind === 'deposit' && row.state === 'creating' && this.now() - Number(row.updated_at) > 60000) await this.update(String(row.id), 'review');
          else if (row.kind === 'withdrawal' && this.config.withdrawals) {
            if (['conversion_sending', 'payout_sending', 'creating', 'preparing', 'payout_preparing'].includes(row.state) && this.now() - Number(row.updated_at) > 60000) await this.update(String(row.id), 'review');
            else await this.advance(String(row.id));
          }
        } catch { /* Durable pending operations stay reserved until authoritative reconciliation. */ }
      }
    })().finally(() => { this.reconciliation = undefined; });
    return this.reconciliation;
  }
  async play(accountId: string, request: unknown) {
    this.enabled();
    if (!this.config.games) fail(503, 'Игры на криптовалютном балансе пока недоступны.');
    if (!validUsdtRequest(request)) fail(400, 'Некорректная ставка USDT.');
    const op = request as UsdtRequest, key = JSON.stringify([accountId, op.gameId, op.stakeUnits, op.input]);
    const round = await this.atomic(async () => {
      const previous = await this.db.prepare('SELECT * FROM crypto_rounds WHERE id=?').get(op.id);
      if (previous) { if (previous.request_key !== key) fail(409, 'Нельзя изменить отправленную ставку.'); return { round: JSON.parse(String(previous.result)) as UsdtRound, replayed: true }; }
      const recent = await this.db.prepare('SELECT count(*) AS n FROM crypto_rounds WHERE account_id=? AND created_at>?').get(accountId, this.now() - 60000);
      if (Number(recent?.n) >= 60) fail(429, 'Подожди минуту перед следующей ставкой.');
      const balances = await this.provider.balance();
      const treasury = units(balances[CRYPTO_SETTLEMENT]?.amount ?? '0');
      const liabilities = BigInt((await this.db.prepare('SELECT coalesce(sum(balance_units+reserved_units),0)::text AS units FROM crypto_wallets').get())!.units);
      const game = prepareGame(op.gameId, 1, op.input), stake = BigInt(op.stakeUnits);
      if (treasury < liabilities + stake * BigInt(game.maxMultiplier - 1)) fail(409, 'Эта ставка сейчас недоступна. Выбери ставку поменьше.');
      const wallet = await this.walletRow(accountId);
      if (BigInt(wallet.balance_units) < stake) fail(409, 'Недостаточно USDT для ставки.');
      const played = game.play(stake, this.draw);
      if (!verifyGameRound(played)) throw new Error('Invalid cash round');
      const round = { ...played, id: op.id, createdAt: this.now() } as UsdtRound;
      await this.post(accountId, op.id, 'game:' + op.id, BigInt(played.payoutUnits) - stake, 0n);
      await this.db.prepare('INSERT INTO crypto_rounds(id,account_id,request_key,result,created_at) VALUES (?,?,?,?,?)').run(op.id, accountId, key, JSON.stringify(round), this.now());
      this.treasury = { units: treasury, until: this.now() + 45000 };
      return { round, replayed: false };
    });
    return { ...round, wallet: await this.snapshot(accountId) };
  }
  async audit() {
    await this.ready;
    const invalid = await this.db.prepare(`SELECT w.account_id FROM crypto_wallets w LEFT JOIN
      (SELECT account_id,sum(available_delta) AS available,sum(reserved_delta) AS reserved FROM crypto_ledger GROUP BY account_id) l USING(account_id)
      WHERE w.balance_units<>coalesce(l.available,0) OR w.reserved_units<>coalesce(l.reserved,0)
      OR w.reserved_units<>(SELECT coalesce(sum(o.amount_units),0) FROM crypto_operations o WHERE o.account_id=w.account_id
        AND o.kind='withdrawal' AND o.state NOT IN ('finished','refunded'))`).all();
    const deposits = await this.db.prepare(`SELECT o.id FROM crypto_operations o WHERE o.kind='deposit' AND o.credited_units<>
      (SELECT coalesce(sum(l.available_delta),0) FROM crypto_ledger l WHERE l.account_id=o.account_id AND l.operation_id=o.id AND l.entry_key LIKE 'deposit:%')`).all();
    const adjustments = await this.db.prepare(`SELECT a.id FROM finance_adjustments a LEFT JOIN crypto_ledger l ON l.entry_key='adjustment:'||a.id
      WHERE l.id IS NULL OR l.account_id<>a.player_id OR l.operation_id<>a.id OR l.available_delta<>a.delta_units OR l.reserved_delta<>0
      UNION ALL SELECT l.operation_id FROM crypto_ledger l LEFT JOIN finance_adjustments a ON l.entry_key='adjustment:'||a.id
      WHERE l.entry_key LIKE 'adjustment:%' AND a.id IS NULL`).all();
    return { ok: invalid.length + deposits.length + adjustments.length === 0, mismatches: invalid.length + deposits.length + adjustments.length };
  }
  /** An adjustment already made, with what came back from the games for it; null when there is none with this id. */
  async adjustment(id: string) {
    const row=await this.db.prepare('SELECT * FROM finance_adjustments WHERE id=?').get(id);
    if(!row) return null;
    const adjustment:FinanceAdjustment={id:row.id,actorId:row.actor_id,playerId:row.player_id,deltaUnits:String(row.delta_units),reason:row.reason,createdAt:Number(row.created_at)};
    const funded=await this.db.prepare('SELECT available_delta FROM crypto_ledger WHERE entry_key=?').get('from-games:'+id);
    return {adjustment,fundUnits:String(funded?.available_delta??0)};
  }
  /**
   * The owner's adjustment, once per id. Below zero it takes only the available balance. fundUnits: what the game server already took from the
   * player's money in the casino games for this debit (server/cash); it comes back into this ledger in the same transaction, so a refused
   * debit never posts it.
   * Above zero it gives money nobody transferred, so the casino must have it: the free reserve is what the casino holds at the provider and
   * in its own wallets less everything owed to players, in the cashier, in withdrawals and in the games.
   */
  async adminAdjust(value: unknown, ids?: Set<string>, fundUnits = 0n, cover: CreditCover = {}) {
    const op=adjustmentRequest(value), delta=BigInt(op.deltaUnits); requireFinanceAdmin(op.actorId,ids);
    if(fundUnits<0n||fundUnits%UNITS_PER_CENT||fundUnits&&fundUnits>=UNITS_PER_CENT-delta) fail(400,'Некорректная корректировка.');
    await this.ready;
    // Read before the ledger lock, and not at all for a credit already made: its repeat is answered also while the network is silent.
    const held=delta>0n?cover.held??(await this.adjustment(op.id)?0n:await this.casinoHeld()):0n;
    return this.atomic(async () => {
      const prior=await this.adjustment(op.id);
      if(prior){ sameAdjustment(prior.adjustment,op); return {...prior,replayed:true}; }
      if(await this.db.prepare('SELECT 1 FROM finance_adjustment_voids WHERE id=?').get(op.id)) fail(409,'Это списание отменено. Создай новое действие.');
      if(!await this.db.prepare('SELECT 1 FROM accounts WHERE id=?').get(op.playerId)) fail(404,'Платёжный кошелёк игрока ещё не создан.');
      if(delta<0n){
        const wallet=await this.walletRow(op.playerId), available=BigInt(wallet.balance_units)+fundUnits;
        if(available+delta<0n) throw debitRefusal(available,BigInt(wallet.reserved_units));
        if(fundUnits) await this.post(op.playerId,op.id,'from-games:'+op.id,fundUnits,0n);
      } else {
        const {units:recorded,waiting}=await this.recorded(),free=held+recorded-await this.owed(cover.gamesWonUnits);
        if(free<delta) throw creditRefusal(free,waiting);
      }
      const adjustment:FinanceAdjustment={...op,createdAt:this.now()};
      await this.post(op.playerId,op.id,'adjustment:'+op.id,delta,0n);
      await this.db.prepare('INSERT INTO finance_adjustments VALUES(?,?,?,?,?,?)').run(op.id,op.actorId,op.playerId,op.deltaUnits,op.reason,adjustment.createdAt);
      if(delta>0n) await this.credited?.({id:op.id,playerId:op.playerId,units:op.deltaUnits,kind:cover.kind??'adjust'});
      return {adjustment,fundUnits:String(fundUnits),replayed:false};
    });
  }
  /** A credit can be covered: the provider or the own gateway with a casino wallet is connected. */
  get covered() { return this.config.enabled || !!this.reserve; }
  /**
   * The casino's money that is asked from outside: at the provider and in the casino wallets. Never asked under the ledger lock. A network
   * without an answer refuses the credit for good (409): nothing was posted, so the owner is not left with an action that waits for it.
   */
  async casinoHeld(): Promise<bigint> {
    if (!this.covered) fail(503, 'Криптовалютные платежи пока не подключены.');
    const wallets = await this.reserve?.wallets().catch(() => fail(409, 'Остаток кошелька казино сейчас не проверить: сеть не отвечает. Ничего не начислено, создай действие ещё раз позже.')) ?? 0n;
    return wallets + (this.config.enabled ? units((await this.provider.balance())[CRYPTO_SETTLEMENT]?.amount ?? '0') : 0n);
  }
  /** What the database adds to casinoHeld(), read after it; waiting: deposits the network has not confirmed yet, not part of it. */
  async recorded() { return await this.reserve?.recorded() ?? { units: 0n, waiting: 0n }; }
  /**
   * Everything the players have: in the cashier, in withdrawals and in the games. The ledger knows what moved into the games and back, and
   * wonUnits adds what was won or lost there, so money on its way between the two is counted once.
   */
  private async owed(wonUnits?: bigint) {
    const row = (await this.db.prepare(`SELECT coalesce((SELECT sum(balance_units+reserved_units) FROM crypto_wallets),0)::text AS cashier,
      (SELECT (-sum(available_delta))::text FROM crypto_ledger WHERE entry_key LIKE 'to-games:%' OR entry_key LIKE 'from-games:%') AS moved`).get())!;
    if (row.moved !== null && wonUnits === undefined) fail(409, 'Выигрыши игроков в играх сейчас не проверить. Ничего не начислено, создай действие ещё раз позже.');
    const games = BigInt(String(row.moved ?? 0)) + (wonUnits ?? 0n);
    return BigInt(String(row.cashier)) + (games > 0n ? games : 0n);
  }
  /**
   * What of `held` (the casino wallets alone, read before) nobody else owns, by the count of a credit, for the owner who takes it out
   * (server/chain-gateway/casino.ts): `use` runs under the ledger lock, so no credit counts the same money meanwhile. null: not known what the
   * players won in the games.
   */
  async casinoOwn<T>(held: bigint, wonUnits: bigint | undefined, use: (own: bigint | null) => Promise<T>): Promise<T> {
    return this.atomic(async () => {
      const { units: recorded } = await this.recorded();
      const owed = await this.owed(wonUnits).catch(error => { if (error instanceof CryptoError) return null; throw error; });
      return use(owed === null ? null : held + recorded - owed);
    });
  }
  /**
   * The game server asks about a debit that was refused or whose answer was lost. One made with this id is the answer; otherwise the id is
   * void and can never debit any more, also when that request is still on its way here. Asked again it answers the same.
   */
  async voidAdjustment(playerId: string, id: unknown) {
    if (!gameAccountId(playerId) || !gameAccountId(id)) fail(400, 'Некорректная корректировка.');
    return this.atomic(async () => {
      const prior = await this.adjustment(id as string);
      if (prior) {
        if (prior.adjustment.playerId !== playerId) fail(409, 'Этот номер действия уже использован с другими параметрами.');
        return { voided: false, ...prior };
      }
      const voided = await this.db.prepare('SELECT player_id FROM finance_adjustment_voids WHERE id=?').get(id);
      if (voided && voided.player_id !== playerId) fail(409, 'Этот номер действия уже использован с другими параметрами.');
      // A player the cashier never saw has no row here, and the refusal must still become final.
      await this.db.prepare('INSERT INTO accounts(id) VALUES (?) ON CONFLICT DO NOTHING').run(playerId);
      if (!voided) await this.db.prepare('INSERT INTO finance_adjustment_voids(id,player_id,created_at) VALUES(?,?,?)').run(id, playerId, this.now());
      return { voided: true, adjustment: null };
    });
  }
  async recoverConversion(id: string, conversionId: string) {
    this.enabled(true);
    const conversion = await this.provider.conversion(providerId(conversionId));
    await this.atomic(async () => {
      const row = await this.row(id);
      if (!row || row.kind !== 'withdrawal' || !['review', 'conversion_sending'].includes(row.state) || row.conversion_id || row.payout_id) throw new Error('Operation cannot attach a conversion');
      const detail = json(row), created = Date.parse(String(conversion.created_at));
      if (providerId(conversion.id) !== conversionId || String(conversion.from_currency).toLowerCase() !== CRYPTO_SETTLEMENT
        || String(conversion.to_currency).toLowerCase() !== detail.currency || units(conversion.from_amount) !== BigInt(row.amount_units)
        || !Number.isFinite(created) || created < Number(row.created_at) - 5000 || created > Number(row.updated_at) + 60000) throw new Error('Conversion does not match the selected operation');
      await this.db.prepare("UPDATE crypto_operations SET conversion_id=?,state='converting',updated_at=? WHERE id=?").run(conversionId, this.now(), id);
    });
    // Reconciliation continues the known conversion; it never recreates it.
  }
}
