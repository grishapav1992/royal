import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import { t, tr } from '../i18n/index';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { gameAccountId, formatNileUnits, nileUnits } from '../shared/nileWallet';
import { usdtUnits } from '../shared/cryptoWallet';

export type TrybitOrder = { id: string; amountUnits: string; receivedUnits: string; status: string; test: boolean; payUrl: string; createdAt: number; expiresAt: number };
export type TrybitSnapshot = { enabled: boolean; minUnits: string; maxUnits: string; operations: TrybitOrder[] };
type Pending = { id: string; amountUnits: string };

const PAY_URL = /^https:\/\/([a-z0-9-]+\.)*trybit\.com\/[A-Za-z0-9/_-]{1,128}$/;
const STATUSES = ['creating', 'unconfirmed', 'created', 'partial', 'paid', 'overpaid', 'canceled', 'review', 'test'];
const validOrder = (row: TrybitOrder) => !!row && gameAccountId(row.id) && nileUnits(row.amountUnits) && nileUnits(row.receivedUnits)
  && typeof row.status === 'string' && typeof row.payUrl === 'string' && Number.isSafeInteger(row.expiresAt)
  && (row.createdAt === undefined || Number.isSafeInteger(row.createdAt));

/** Trybit invoices of the signed-in player. The server decides availability and credits; this only mirrors it. */
export class TrybitClient extends EventTarget {
  account: string | null = null; snapshot?: TrybitSnapshot; pending?: Pending; busy = false; error = '';
  private revision = 0;
  setAccount(account: string | null) {
    if (account === this.account) return;
    this.revision++; this.account = account; this.snapshot = undefined; this.pending = undefined; this.busy = false; this.error = '';
    if (account) try {
      const saved = JSON.parse(sessionStorage.getItem(this.key()) ?? 'null');
      if (saved && gameAccountId(saved.id) && nileUnits(saved.amountUnits)) this.pending = saved;
    } catch { /* The server history is still available without browser storage. */ }
    this.emit();
  }
  get enabled() { return !!this.snapshot?.enabled; }
  get min() { return BigInt(this.snapshot?.minUnits ?? '1000000'); }
  get max() { return BigInt(this.snapshot?.maxUnits ?? '10000000000'); }
  /** An invoice the player can still pay on the Trybit page. */
  payable(order: TrybitOrder) { return ['created', 'partial'].includes(order.status) && order.expiresAt > Date.now() && PAY_URL.test(order.payUrl); }
  order(id: string) { return this.snapshot?.operations.find(order => order.id === id); }
  private key() { return 'royal-trybit-pending:' + this.account; }
  private emit() { this.dispatchEvent(new Event('change')); }
  private async request(body?: unknown) {
    if (!this.account) throw new Error(t('Войди в аккаунт.'));
    const account = this.account, revision = this.revision;
    let response: Response, value: any;
    try {
      response = await fetch(apiUrl('/api/crypto-wallet/trybit'), { method: body ? 'POST' : 'GET', credentials: API_CREDENTIALS, cache: 'no-store',
        headers: { [WALLET_ACCOUNT_HEADER]: account, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(25000) });
      value = await response.json();
    } catch { throw new Error(t('Платёж Trybit не подтверждён.')); }
    if (revision !== this.revision) throw new Error(t('Аккаунт изменился. Проверь баланс после входа.'));
    if (!response.ok) throw new Error(typeof value.error === 'string' ? t(value.error) : t('Платёж Trybit не подтверждён.'));
    return value;
  }
  async refresh() {
    const revision = this.revision;
    try {
      const value = await this.request();
      if (revision !== this.revision) return;
      if (!Array.isArray(value.operations) || value.enabled && (!nileUnits(value.minUnits) || !nileUnits(value.maxUnits))) throw new Error();
      this.snapshot = { enabled: !!value.enabled, minUnits: value.minUnits ?? '1000000', maxUnits: value.maxUnits ?? '10000000000',
        operations: (value.operations as TrybitOrder[]).filter(validOrder).filter(order => STATUSES.includes(order.status)) };
      this.error = '';
    } catch { if (revision === this.revision) this.error = t('Платёж Trybit не подтверждён.'); }
    if (revision === this.revision) this.emit();
  }
  /** Checks an amount typed by the player against the current server limits. */
  amount(text: string) {
    let units: string;
    try { units = usdtUnits(text.trim().replace(',', '.')); } catch { throw new Error(t('Проверь сумму пополнения.')); }
    if (BigInt(units) < this.min || BigInt(units) > this.max) throw new Error(tr`Укажи сумму от ${formatNileUnits(String(this.min))} до ${formatNileUnits(String(this.max))} USDT.`);
    return units;
  }
  /** Forget an unanswered request. If the server created it, the invoice still appears in the history. */
  discardPending() {
    if (this.busy || !this.pending) return;
    sessionStorage.removeItem(this.key()); this.pending = undefined; this.error = ''; this.emit();
  }
  /** Creates an invoice, or repeats the saved request with the same id after a lost response. */
  async create(amountUnits?: string) {
    if (this.busy || !this.account) return undefined;
    const revision = this.revision;
    this.busy = true; this.error = ''; this.emit();
    try {
      if (!this.pending) {
        if (!amountUnits) throw new Error(t('Проверь сумму пополнения.'));
        this.pending = { id: crypto.randomUUID(), amountUnits };
        // Persist before sending so a lost response retries the same order and amount.
        sessionStorage.setItem(this.key(), JSON.stringify(this.pending));
      }
      const order = await this.request(this.pending) as TrybitOrder;
      if (revision !== this.revision) return undefined;
      sessionStorage.removeItem(this.key()); this.pending = undefined;
      await this.refresh();
      return order.id;
    } catch (error) {
      if (revision === this.revision) this.error = error instanceof Error ? error.message : t('Платёж Trybit не подтверждён.');
      return undefined;
    } finally { if (revision === this.revision) { this.busy = false; this.emit(); } }
  }
}

export const trybit = new TrybitClient();
