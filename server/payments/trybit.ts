import { CryptoError } from '../crypto/config';
import type { CryptoStore } from '../crypto/store';
import { applySchemaMigration } from '../database-migrations';
import type { DatabaseRow } from '../database';
import { gameAccountId } from '../../src/shared/nileWallet';
import { amount, providerNumber, units } from '../crypto/amounts';
import { trybitInvoiceId, validTrybitToken, type TrybitConfig, type TrybitInvoice, type TrybitProvider } from './trybit-provider';

const fail = (status: number, message: string): never => { throw new CryptoError(status, message); };
const STATUSES = ['created', 'partial', 'paid', 'overpaid', 'canceled'];
const OPEN = "('created','partial')";
// Invoices live one hour; late blockchain confirmations are still polled for two days.
const WATCH_MS = 48 * 3600000;

export class TrybitStore {
  readonly ready: Promise<void>;
  private reconciliation?: Promise<void>;
  constructor(private wallet: CryptoStore, readonly config: TrybitConfig, private api: TrybitProvider, private now = Date.now) {
    this.ready = wallet.ready.then(() => applySchemaMigration(wallet.db, { id: 'trybit-invoices-v1', statements: [
      `CREATE TABLE trybit_invoices(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),
        amount_units BIGINT NOT NULL CHECK(amount_units>0 AND amount_units<=1000000000000),invoice_id TEXT UNIQUE,pay_url TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT 'creating',test_mode BOOLEAN NOT NULL DEFAULT false,
        received_units BIGINT NOT NULL DEFAULT 0 CHECK(received_units>=0),currency TEXT NOT NULL DEFAULT '',
        created_at BIGINT NOT NULL,expires_at BIGINT NOT NULL,updated_at BIGINT NOT NULL)`,
      `CREATE INDEX trybit_invoices_account ON trybit_invoices(account_id,created_at DESC)`,
      `CREATE INDEX trybit_invoices_open ON trybit_invoices(updated_at) WHERE state IN ${OPEN}`,
    ] }));
  }
  available(accountId: string) {
    return this.config.enabled && (!this.config.trialAccountIds || this.config.trialAccountIds.includes(accountId));
  }
  private view(row: DatabaseRow) {
    return { id: String(row.id), amountUnits: String(row.amount_units), receivedUnits: String(row.received_units), status: String(row.state),
      test: !!row.test_mode, payUrl: String(row.pay_url), createdAt: Number(row.created_at), expiresAt: Number(row.expires_at) };
  }
  async snapshot(accountId: string) {
    await this.ready;
    const rows = await this.wallet.db.prepare('SELECT * FROM trybit_invoices WHERE account_id=? ORDER BY created_at DESC,id DESC LIMIT 20').all(accountId);
    return { enabled: this.available(accountId), minUnits: String(this.config.minUnits), maxUnits: String(this.config.maxUnits),
      operations: rows.map(row => this.view(row)) };
  }
  async create(accountId: string, value: unknown) {
    await this.ready;
    const op = value as { id: string; amountUnits: string };
    if (!gameAccountId(accountId) || !op || Object.keys(op).sort().join(',') !== 'amountUnits,id' || !gameAccountId(op.id)
      || typeof op.amountUnits !== 'string' || !/^[1-9]\d{0,12}$/.test(op.amountUnits)
      || BigInt(op.amountUnits) < this.config.minUnits || BigInt(op.amountUnits) > this.config.maxUnits) {
      fail(400, 'Укажи сумму от ' + amount(this.config.minUnits) + ' до ' + amount(this.config.maxUnits) + ' USDT.');
    }
    const claimed = await this.wallet.db.transaction(async () => {
      const old = await this.wallet.db.prepare('SELECT * FROM trybit_invoices WHERE id=?').get(op.id);
      if (old) {
        if (old.account_id !== accountId || String(old.amount_units) !== op.amountUnits) fail(409, 'Нельзя изменить сохранённый платёж Trybit.');
        return false;
      }
      if (!this.available(accountId)) fail(503, 'Оплата через Trybit пока не подключена для этого аккаунта.');
      const recent = await this.wallet.db.prepare('SELECT count(*) AS n FROM trybit_invoices WHERE account_id=? AND created_at>?').get(accountId, this.now() - 60000);
      if (Number(recent?.n) >= 5) fail(429, 'Подожди минуту перед новым платежом.');
      await this.wallet.db.prepare('INSERT INTO accounts(id) VALUES (?) ON CONFLICT DO NOTHING').run(accountId);
      await this.wallet.db.prepare(`INSERT INTO trybit_invoices(id,account_id,amount_units,created_at,expires_at,updated_at) VALUES (?,?,?,?,?,?)`)
        .run(op.id, accountId, op.amountUnits, this.now(), this.now() + 3600000, this.now());
      return true;
    }, { lockKey: 'crypto-ledger' });
    if (claimed) {
      try { await this.apply(await this.api.createInvoice(op.id, providerNumber(amount(BigInt(op.amountUnits)))), true); }
      catch {
        // Trybit may have issued the invoice anyway: its notification carries our order id and binds it later.
        await this.wallet.db.prepare("UPDATE trybit_invoices SET state='unconfirmed',updated_at=? WHERE id=? AND state='creating'").run(this.now(), op.id);
      }
    }
    const row = await this.wallet.db.prepare('SELECT * FROM trybit_invoices WHERE id=?').get(op.id);
    return this.view(row!);
  }
  private payUrl(invoice: TrybitInvoice) {
    for (const value of [invoice.link, invoice.pay_url]) {
      try {
        const url = new URL(String(value));
        if (url.protocol === 'https:' && !url.username && !url.password && /(^|\.)trybit\.com$/.test(url.hostname)) return url.href;
      } catch { /* Not a payment page link. */ }
    }
    return '';
  }
  private stablecoin(invoice: TrybitInvoice) {
    const currency = invoice.currency;
    const codes = typeof currency === 'string' ? [currency] : [currency?.fullcode, currency?.code];
    const code = codes.find(code => typeof code === 'string' && /^(USDT|USDC)/i.test(code));
    return typeof code === 'string' ? code : undefined;
  }
  // Only an invoice read through the authenticated API (or returned when it was created) changes the balance.
  async apply(invoice: TrybitInvoice, created = false) {
    const id = trybitInvoiceId(invoice?.uuid), order = invoice?.order_id;
    if (!id || !gameAccountId(order)) return;
    const status = String(invoice.status);
    if (!STATUSES.includes(status)) throw new Error('Unknown Trybit invoice status');
    await this.wallet.db.transaction(async () => {
      const row = await this.wallet.db.prepare('SELECT * FROM trybit_invoices WHERE id=?').get(order);
      if (!row) return;
      if (row.invoice_id && row.invoice_id !== id) throw new Error('Trybit invoice mismatch');
      const test = invoice.test_mode === true;
      const received = invoice.received_usd == null ? 0n : units(invoice.received_usd);
      const code = this.stablecoin(invoice) ?? '';
      let state = status;
      if (test) state = 'test';
      else if (received > 0n && !code) state = 'review';
      else if (received > BigInt(row.received_units)) {
        await this.wallet.creditTrybitDeposit(String(row.account_id), String(row.id), id, String(received), code);
      } else if (received < BigInt(row.received_units)) state = 'review';
      const receivedUnits = test || state === 'review' ? BigInt(row.received_units) : received;
      const expires = Date.parse(String(invoice.expiry_date ?? '').replace(' ', 'T') + 'Z');
      await this.wallet.db.prepare(`UPDATE trybit_invoices SET invoice_id=?,pay_url=CASE WHEN ?='' THEN pay_url ELSE ? END,state=?,test_mode=?,
        received_units=?,currency=?,expires_at=?,updated_at=? WHERE id=?`).run(id, this.payUrl(invoice), this.payUrl(invoice), state, test,
        String(receivedUnits), code || String(row.currency), Number.isFinite(expires) ? expires : Number(row.expires_at), this.now(), row.id);
      if (created && !this.payUrl(invoice) && state === 'created') throw new Error('Trybit returned no payment link');
    }, { lockKey: 'crypto-ledger' });
  }
  async receive(body: unknown) {
    await this.ready;
    const value = body as Record<string, unknown>;
    if (!value || typeof value !== 'object' || !validTrybitToken(value.token, this.config.secretKey, this.now())) fail(401, 'Некорректная подпись уведомления.');
    const id = trybitInvoiceId(value.invoice_id);
    if (!id) fail(400, 'Некорректное уведомление Trybit.');
    for (const invoice of await this.api.invoices([id!])) if (trybitInvoiceId(invoice?.uuid) === id) await this.apply(invoice);
    return { message: 'Postback received' };
  }
  async reconcile() {
    if (!this.config.apiKey) return;
    if (this.reconciliation) return this.reconciliation;
    this.reconciliation = (async () => {
      await this.ready;
      const rows = await this.wallet.db.prepare(`SELECT invoice_id FROM trybit_invoices WHERE state IN ${OPEN} AND invoice_id IS NOT NULL
        AND created_at>? AND updated_at<? ORDER BY updated_at LIMIT 100`).all(this.now() - WATCH_MS, this.now() - 20000);
      if (!rows.length) return;
      for (const invoice of await this.api.invoices(rows.map(row => String(row.invoice_id)))) {
        try { await this.apply(invoice); } catch { console.error('Trybit invoice needs review.'); }
      }
    })().finally(() => { this.reconciliation = undefined; });
    return this.reconciliation;
  }
}
