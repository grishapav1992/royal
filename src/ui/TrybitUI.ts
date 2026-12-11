import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import { t, tr } from '../i18n/index';
import '../i18n/paymentMethodsEn';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { gameAccountId, formatNileUnits, nileUnits } from '../shared/nileWallet';
import { usdtUnits } from '../shared/cryptoWallet';
import { cryptoWallet } from '../wallet/CryptoClient';

type Order = { id: string; amountUnits: string; receivedUnits: string; status: string; test: boolean; payUrl: string; expiresAt: number };
type Snapshot = { enabled: boolean; minUnits: string; maxUnits: string; operations: Order[] };
const PAY_URL = /^https:\/\/([a-z0-9-]+\.)*trybit\.com\/[A-Za-z0-9/_-]{1,128}$/;
export class TrybitUI {
  private section = document.createElement('section');
  private snapshot?: Snapshot; private account: string | null = null; private revision = 0; private busy = false;
  private timer?: ReturnType<typeof setInterval>;
  private pending?: { id: string; amountUnits: string };
  constructor(parent: HTMLElement) {
    this.section.id = 'trybit'; this.section.hidden = true;
    this.section.innerHTML = t(`<h3>Trybit</h3><p>Оплата USDT или USDC в удобной сети на странице Trybit. На баланс поступает сумма, которая дошла после комиссии Trybit.</p>
      <form id="trybit-form"><label>Сумма в USDT<input id="trybit-amount" inputmode="decimal" autocomplete="off" required value="10"></label>
      <button id="trybit-create" class="primary-button" type="submit">Перейти к оплате Trybit</button></form>
      <p id="trybit-message" role="status" aria-live="polite"></p><ol id="trybit-history"></ol>`);
    parent.querySelector('#crypto-deposit-form')!.before(this.section);
    this.el<HTMLFormElement>('#trybit-form').onsubmit = event => { event.preventDefault(); void this.create(); };
    window.addEventListener('royal-account', event => {
      this.close(); this.revision++; this.account = (event as CustomEvent<string | null>).detail;
      this.busy = false; this.snapshot = undefined; this.pending = undefined; this.section.hidden = true;
      this.el<HTMLFormElement>('#trybit-form').reset(); this.el('#trybit-history').replaceChildren(); this.el('#trybit-message').textContent = '';
      if (this.account) try {
        const saved = JSON.parse(sessionStorage.getItem(this.key()) ?? 'null');
        if (saved && gameAccountId(saved.id) && nileUnits(saved.amountUnits)) this.pending = saved;
      } catch { /* The server history is still available without browser storage. */ }
    });
  }
  private el<T extends HTMLElement = HTMLElement>(selector: string) { return this.section.querySelector<T>(selector)!; }
  private key() { return 'royal-trybit-pending:' + this.account; }
  private async request(body?: unknown) {
    if (!this.account) throw new Error(t('Войди в аккаунт.'));
    const account = this.account, revision = this.revision;
    const response = await fetch(apiUrl('/api/crypto-wallet/trybit'), { method: body ? 'POST' : 'GET', credentials: API_CREDENTIALS, cache: 'no-store',
      headers: { [WALLET_ACCOUNT_HEADER]: account, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(25000) });
    const value = await response.json();
    if (revision !== this.revision) throw new Error(t('Аккаунт изменился. Проверь баланс после входа.'));
    if (!response.ok) throw new Error(typeof value.error === 'string' ? t(value.error) : t('Платёж Trybit не подтверждён.'));
    return value;
  }
  private async refresh() {
    const revision = this.revision;
    try {
      const value = await this.request();
      if (revision !== this.revision) return;
      if (!Array.isArray(value.operations) || value.enabled && (!nileUnits(value.minUnits) || !nileUnits(value.maxUnits))) throw new Error();
      this.snapshot = value; this.section.hidden = !value.enabled && !value.operations.length;
      this.el<HTMLFormElement>('#trybit-form').hidden = !value.enabled && !this.pending;
      this.el('#trybit-history').replaceChildren();
      const labels: Record<string, string> = { creating: t('Создаётся'), unconfirmed: t('Счёт не подтверждён'), created: t('Ожидает оплаты'),
        partial: t('Оплачен частично'), paid: t('Зачислено'), overpaid: t('Зачислено'), canceled: t('Счёт истёк'),
        review: t('Требуется проверка'), test: t('Тестовый платёж, без зачисления') };
      for (const order of value.operations as Order[]) {
        if (!gameAccountId(order.id) || !nileUnits(order.amountUnits) || !nileUnits(order.receivedUnits)) continue;
        const item = document.createElement('li');
        item.textContent = `${formatNileUnits(order.amountUnits)} USDT · ${labels[order.status] ?? t('Проверяется')}`
          + (order.receivedUnits !== '0' ? tr` · зачислено ${formatNileUnits(order.receivedUnits)} USDT` : '') + ' ';
        if (['created', 'partial'].includes(order.status) && order.expiresAt > Date.now() && PAY_URL.test(order.payUrl)) {
          const link = document.createElement('a'); link.href = order.payUrl; link.target = '_blank'; link.rel = 'noopener noreferrer';
          link.textContent = t('Оплатить'); item.append(link);
        }
        this.el('#trybit-history').append(item);
      }
      this.el<HTMLButtonElement>('#trybit-create').textContent = this.pending ? t('Проверить сохранённый платёж Trybit') : t('Перейти к оплате Trybit');
      void cryptoWallet.refresh();
    } catch { if (revision === this.revision && !this.section.hidden) this.el('#trybit-message').textContent = t('Платёж Trybit не подтверждён.'); }
  }
  private async create() {
    if (this.busy || !this.account) return;
    const revision = this.revision;
    this.busy = true; this.el<HTMLButtonElement>('#trybit-create').disabled = true;
    try {
      if (!this.pending) {
        let amountUnits: string;
        try { amountUnits = usdtUnits(this.el<HTMLInputElement>('#trybit-amount').value.trim().replace(',', '.')); }
        catch { throw new Error(t('Проверь сумму пополнения.')); }
        const min = BigInt(this.snapshot?.minUnits ?? '1000000'), max = BigInt(this.snapshot?.maxUnits ?? '10000000000');
        if (BigInt(amountUnits) < min || BigInt(amountUnits) > max) throw new Error(tr`Укажи сумму от ${formatNileUnits(String(min))} до ${formatNileUnits(String(max))} USDT.`);
        this.pending = { id: crypto.randomUUID(), amountUnits };
        // Persist before sending so a lost response retries the same order and amount.
        sessionStorage.setItem(this.key(), JSON.stringify(this.pending));
      }
      const order = await this.request(this.pending) as Order;
      if (revision !== this.revision) return;
      sessionStorage.removeItem(this.key()); this.pending = undefined;
      this.el('#trybit-message').textContent = order.status === 'created' ? t('Счёт создан. Нажми «Оплатить» ниже: страница Trybit откроется в новой вкладке.')
        : t('Trybit не подтвердил счёт. Проверь историю ниже или создай новый платёж.');
      await this.refresh();
    } catch (error) { if (revision === this.revision) this.el('#trybit-message').textContent = error instanceof Error ? error.message : t('Платёж Trybit не подтверждён.'); }
    finally { if (revision === this.revision) { this.busy = false; this.el<HTMLButtonElement>('#trybit-create').disabled = false; } }
  }
  open() { if (this.account) { void this.refresh(); clearInterval(this.timer); this.timer = setInterval(() => { void this.refresh(); }, 15000); } }
  close() { clearInterval(this.timer); }
}
