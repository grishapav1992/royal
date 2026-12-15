import { t as translateText, tr, locale, language } from '../i18n/index';
import type { RoomScene } from '../game/RoomScene';
import { cryptoWallet } from '../wallet/CryptoClient';
import { trybit, type TrybitOrder } from '../wallet/TrybitClient';
import type { CryptoOperation } from '../shared/cryptoWallet';
import { formatNileUnits } from '../shared/nileWallet';
import '../i18n/paymentMethodsEn';
import '../i18n/cashierEn';
import '../cashier.css';

type Tab = 'deposit' | 'withdraw' | 'history';
type Step = 'amount' | 'method' | 'pay';
type Filter = 'all' | 'deposit' | 'withdrawal';
type Tone = 'wait' | 'ok' | 'bad';
/** What the payment step shows for the current invoice. */
type Pay = 'creating' | 'open' | 'partial' | 'paid' | 'closed' | 'review';
type Row = { id: string; kind: 'deposit' | 'withdrawal' | 'spinwin'; title: string; detail: string; units: string; sign: string; status: string; tone: Tone; active: boolean; createdAt: number; payUrl?: string };

const icon = (path: string) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICONS = {
  down: icon('<path d="M12 4v15M6 13l6 6 6-6"/>'), up: icon('<path d="M12 20V5M6 11l6-6 6 6"/>'),
  list: icon('<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>'), lock: icon('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  check: icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>'), clock: icon('<circle cx="12" cy="12" r="8"/><path d="M12 8v4.5l3 2"/>'),
  coin: icon('<circle cx="12" cy="12" r="8"/><path d="M8.5 9h7M12 9v7"/>'), out: icon('<path d="M14 5h5v5M19 5l-8 8M18 14v5H5V6h5"/>'),
  flask: icon('<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3"/>'), info: icon('<circle cx="12" cy="12" r="8"/><path d="M12 11v5M12 8h.01"/>'),
  back: icon('<path d="M15 5l-7 7 7 7"/>'), next: icon('<path d="M9 5l7 7-7 7"/>'), refresh: icon('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>'),
};
const GUILLOCHE = `<svg class="cashier-guilloche" aria-hidden="true" viewBox="0 0 300 180" preserveAspectRatio="none">${
  Array.from({ length: 9 }, (_, line) => `<path d="${Array.from({ length: 51 }, (_, i) => {
    const y = 62 + line * 8 + Math.sin(i / 4 + line * .7) * (10 + line) + Math.sin(i / 9 - line) * 6;
    return (i ? 'L' : 'M') + i * 6 + ' ' + y.toFixed(1);
  }).join('')}"/>`).join('')}</svg>`;
/** Networks Trybit offers on the invoice page (server/payments/trybit-provider.ts TRYBIT_CURRENCIES). */
const NETWORKS: [string, string, string[]][] = [
  ['USDT', '₮', ['TRC-20', 'ERC-20', 'BSC', 'TON', 'Solana', 'Arbitrum', 'Optimism']],
  ['USDC', '$', ['ERC-20', 'BSC', 'Solana', 'Base', 'Arbitrum', 'Optimism']],
];
const TRYBIT_STATUS: Record<string, [string, Tone]> = {
  creating: ['Создаётся', 'wait'], unconfirmed: ['Счёт не подтверждён', 'bad'], created: ['Ожидает оплаты', 'wait'], partial: ['Оплачен частично', 'wait'],
  paid: ['Зачислено', 'ok'], overpaid: ['Зачислено', 'ok'], canceled: ['Счёт истёк', 'bad'], review: ['Требуется проверка', 'wait'], test: ['Тестовый платёж, без зачисления', 'bad'],
};
const CRYPTO_STATUS: Record<string, string> = { creating: 'Подготовка', waiting: 'Ожидает перевода', confirming: 'Подтверждается в сети', confirmed: 'Обменивается',
  sending: 'Отправляется', finished: 'Завершено', partially_paid: 'Получена неполная сумма', expired: 'Срок платежа истек', refunded: 'Средства возвращены',
  failed: 'Требуется проверка', rejected: 'Отклонено', review: 'Требуется проверка сервиса', queued: 'Вывод принят', preparing: 'Подготовка вывода',
  conversion_sending: 'Обмен', converting: 'Обмен', converted: 'Обмен завершен', payout_preparing: 'Подготовка выплаты', payout_sending: 'Отправка выплаты',
  verifying: 'Подтверждение выплаты', processing: 'Обрабатывается' };
const CRYPTO_DONE = ['finished', 'expired', 'failed', 'refunded', 'rejected', 'review'];
const PAY_TITLE: Record<Pay, string> = { creating: 'Создаём счёт', open: 'Оплати счёт в Trybit', partial: 'Счёт оплачен частично', paid: 'Счёт оплачен', closed: 'Счёт закрыт', review: 'Счёт на проверке' };

/** Two decimals at least, the stored precision when it is finer. */
function money(units: string) {
  const text = formatNileUnits(units), separator = language === 'en' ? '.' : ',';
  const [whole, fraction = ''] = text.split(separator);
  return whole + separator + fraction.padEnd(2, '0');
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag); if (className) node.className = className; if (text) node.textContent = text; return node;
}
function orderStatus(order: TrybitOrder): [string, Tone] {
  if (order.status === 'created' && order.expiresAt <= Date.now()) return ['Срок оплаты истёк', 'bad'];
  return TRYBIT_STATUS[order.status] ?? ['Проверяется', 'wait'];
}

/** «Касса клуба»: the money balance and Trybit top-ups. NOWPayments and Telegram Stars are not offered here. */
export class CryptoWalletUI {
  private button = document.createElement('button'); private dialog = document.createElement('dialog');
  private tab: Tab = 'deposit'; private step: Step = 'amount'; private filter: Filter = 'all';
  private amountUnits = ''; private orderId = ''; private message = ''; private working = false;
  private poll?: ReturnType<typeof setInterval>; private clock?: ReturnType<typeof setInterval>;
  constructor(private scene: Pick<RoomScene, 'setLocked'>) {
    this.button.id = 'crypto-wallet-button'; this.button.type = 'button'; this.button.className = 'wallet-button'; this.button.hidden = true;
    this.button.textContent = translateText('Денежный баланс'); this.button.onclick = () => this.show();
    (document.querySelector('.header-wallets') ?? document.querySelector('.profile')!).append(this.button);
    this.dialog.id = 'crypto-wallet-dialog'; this.dialog.className = 'wallet-dialog cashier'; this.dialog.setAttribute('aria-labelledby', 'crypto-wallet-title');
    this.dialog.innerHTML = translateText(`<div class="cashier-shell"><aside class="cashier-side">
      <div class="cashier-brand"><span class="cashier-label">РОЯЛЬ</span><h2 id="crypto-wallet-title">Касса клуба</h2></div>
      <div class="cashier-card" id="cashier-card">${GUILLOCHE}<div class="cashier-card-top"><span>РОЯЛЬ · КАРТА КЛУБА</span><span id="cashier-card-mark"></span><span class="cashier-card-lock">${ICONS.lock}</span></div>
        <div class="cashier-card-value"><strong id="crypto-wallet-balance">…</strong><span>USDT</span></div>
        <div class="cashier-card-off"><strong>Платежи скоро</strong><span>Баланс появится после подключения</span></div></div>
      <div class="cashier-quick" id="cashier-quick"><button type="button" class="cashier-btn" data-tab="deposit">${ICONS.down}<span>Пополнить</span></button><button type="button" class="cashier-ghost" data-tab="withdraw">${ICONS.up}<span>Вывести</span></button></div>
      <p class="cashier-reserve" id="cashier-reserve"><span>В резерве на вывод</span><strong id="crypto-wallet-reserved"></strong></p>
      <section id="cashier-promo" class="cashier-promo" hidden>
        <strong>Бонус за фриспины ×3</strong>
        <div><span>Заморожено</span><b id="cashier-promo-locked"></b></div>
        <div><span>Текущий бонус</span><b id="cashier-promo-active"></b></div>
        <div><span>Оборот ставок</span><b id="cashier-promo-progress"></b></div>
        <div><span>Осталось</span><b id="cashier-promo-left"></b></div>
        <div id="cashier-promo-queue"><span>В очереди</span><b></b></div>
        <small>Учитываются только ставки с денежного баланса. Бонус не ограничивает вывод собственных средств.</small>
      </section>
      <section id="cashier-promo-pending" class="cashier-promo" hidden>
        <div><span>Отыгрыш выполнен</span><b></b></div>
        <small>Достигнут лимит кошелька. Бонус поступит автоматически, когда на балансе освободится место. Можно вывести часть средств.</small>
      </section>
      <nav class="cashier-nav" aria-label="Разделы кассы"><button type="button" data-tab="deposit">${ICONS.down}<span>Пополнить</span></button><button type="button" data-tab="withdraw">${ICONS.up}<span>Вывести</span></button><button type="button" data-tab="history">${ICONS.list}<span>История</span><b class="cashier-badge" id="cashier-badge" hidden></b></button></nav>
      <button type="button" class="cashier-test-link" id="cashier-test-balance">${ICONS.flask}<span>Тестовый баланс</span>${ICONS.next}</button>
    </aside><section class="cashier-main">
      <div class="cashier-head"><div><span class="cashier-label" id="cashier-kicker"></span><h3 id="cashier-title"></h3></div><button type="button" class="cashier-close" id="crypto-wallet-close" aria-label="Закрыть кассу">×</button></div>
      <ol class="cashier-steps" id="cashier-steps"><li data-step="amount"><i></i><span>Сумма</span></li><li data-step="method"><i></i><span>Способ</span></li><li data-step="pay"><i></i><span>Оплата</span></li></ol>
      <div class="cashier-body">
        <form class="cashier-panel" id="cashier-amount" novalidate><span class="cashier-label">СУММА ПОПОЛНЕНИЯ</span>
          <label class="cashier-amount-field"><span class="sr-only">Сумма пополнения в USDT</span><input id="cashier-amount-input" inputmode="decimal" autocomplete="off" value="10"><b>USDT</b></label>
          <div class="cashier-hint">${ICONS.info}<p><strong id="cashier-limits"></strong> Платишь USDT или USDC в удобной сети на странице Trybit. На баланс поступает сумма, которая дошла после комиссии Trybit.</p></div>
          <p class="cashier-note">Баланс хранится в USDT. Счёт Trybit действует один час.</p>
          <div class="cashier-open-order" id="cashier-open-order" hidden><p id="cashier-open-order-text"></p><button type="button" class="cashier-ghost" id="cashier-open-order-button">Открыть счёт</button></div></form>
        <div class="cashier-panel" id="cashier-method" hidden><div class="cashier-methods"><button type="button" class="cashier-method" aria-pressed="true"><span class="cashier-method-icon">${ICONS.coin}</span><span class="cashier-method-check">${ICONS.check}</span>
          <strong>Криптовалютой</strong><span>USDT или USDC из своего кошелька или с биржи. Оплата на странице Trybit.</span><ul class="cashier-chips"><li>USDT</li><li>USDC</li><li>13 сетей</li></ul></button></div></div>
        <div class="cashier-panel" id="cashier-pay" hidden></div>
        <div class="cashier-panel" id="cashier-withdraw" hidden><div class="cashier-empty"><span class="cashier-empty-icon">${ICONS.lock}</span><strong>Вывод пока недоступен</strong><p>Вывод средств подключим отдельно. Пополненная сумма остаётся на балансе клуба.</p></div></div>
        <div class="cashier-panel" id="cashier-history" hidden><div class="cashier-filters" role="group" aria-label="Какие операции показать"><button type="button" data-filter="all">Все</button><button type="button" data-filter="deposit">Пополнения</button><button type="button" data-filter="withdrawal">Выводы</button></div><div id="cashier-history-list"></div></div>
        <div class="cashier-panel" id="cashier-off" hidden><div class="cashier-empty"><span class="cashier-empty-icon">${ICONS.lock}</span><strong id="cashier-off-title"></strong><p>Денежный баланс хранится отдельно от тестового. Ставки на реальные средства пока недоступны.</p><button type="button" class="cashier-ghost" id="cashier-off-test">${ICONS.flask}<span>Открыть тестовый баланс</span></button></div></div>
      </div>
      <p class="cashier-message" id="crypto-wallet-message" role="status" aria-live="polite"></p>
      <div class="cashier-footer" id="cashier-footer"><button type="button" class="cashier-ghost" id="cashier-back">${ICONS.back}<span id="cashier-back-text">Назад</span></button>
        <button type="button" class="cashier-ghost" id="cashier-to-history">${ICONS.list}<span>К истории</span></button>
        <button type="button" class="cashier-ghost" id="cashier-check">${ICONS.refresh}<span>Проверить оплату</span></button>
        <button type="button" class="cashier-ghost" id="crypto-wallet-retry" hidden>Проверить отправленную операцию</button>
        <span class="cashier-spacer"></span>
        <button type="button" class="cashier-btn" id="cashier-next"><span id="cashier-next-text"></span>${ICONS.next}</button>
        <a class="cashier-btn" id="cashier-pay-link" target="_blank" rel="noopener noreferrer" hidden><span id="cashier-pay-link-text"></span>${ICONS.out}</a></div>
    </section></div>`);
    document.body.append(this.dialog);
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(button => { button.onclick = () => this.go(button.dataset.tab as Tab); });
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach(button => { button.onclick = () => { this.filter = button.dataset.filter as Filter; this.render(); }; });
    this.$<HTMLButtonElement>('#crypto-wallet-close').onclick = () => this.dialog.close();
    this.$<HTMLButtonElement>('#cashier-test-balance').onclick = this.$<HTMLButtonElement>('#cashier-off-test').onclick = () => {
      this.dialog.close(); window.dispatchEvent(new Event('royal-open-wallet'));
    };
    this.$<HTMLFormElement>('#cashier-amount').onsubmit = event => { event.preventDefault(); this.next(); };
    this.$<HTMLInputElement>('#cashier-amount-input').oninput = () => { this.message = ''; this.renderMessage(); };
    this.$<HTMLButtonElement>('#cashier-next').onclick = () => this.next();
    this.$<HTMLButtonElement>('#cashier-back').onclick = () => this.back();
    this.$<HTMLButtonElement>('#cashier-to-history').onclick = () => this.go('history');
    this.$<HTMLButtonElement>('#cashier-check').onclick = () => { void this.refresh(); };
    this.$<HTMLButtonElement>('#cashier-open-order-button').onclick = () => {
      const open = this.openOrder(); if (open) { this.orderId = open.id; this.amountUnits = open.amountUnits; this.step = 'pay'; this.message = ''; this.render(); }
    };
    this.$<HTMLButtonElement>('#crypto-wallet-retry').onclick = () => { void this.run(async () => { await cryptoWallet.retryTransfer(); this.message = translateText('Операция проверена. Смотри историю.'); }); };
    this.dialog.addEventListener('close', () => { clearInterval(this.poll); clearInterval(this.clock); this.scene.setLocked(!!document.querySelector('dialog[open]')); });
    cryptoWallet.addEventListener('change', () => this.render());
    trybit.addEventListener('change', () => this.render());
    window.addEventListener('royal-account', event => {
      this.dialog.close(); this.reset(); this.$<HTMLInputElement>('#cashier-amount-input').value = '10';
      const account = (event as CustomEvent<string | null>).detail;
      cryptoWallet.setAccount(account); trybit.setAccount(account); this.render();
    });
    window.addEventListener('royal-open-crypto-wallet', () => this.show());
  }
  private $<T extends Element = HTMLElement>(selector: string) { return this.dialog.querySelector<T>(selector)!; }
  private reset() { this.tab = 'deposit'; this.step = 'amount'; this.filter = 'all'; this.amountUnits = ''; this.orderId = ''; this.message = ''; this.working = false; }
  private show() {
    if (!cryptoWallet.accountId) return;
    this.scene.setLocked(true); if (!this.dialog.open) this.dialog.showModal();
    if (trybit.pending) { this.tab = 'deposit'; this.step = 'pay'; this.orderId = ''; this.amountUnits = trybit.pending.amountUnits; }
    clearInterval(this.poll); this.poll = setInterval(() => { void this.refresh(); }, 15000);
    clearInterval(this.clock); this.clock = setInterval(() => this.renderClock(), 1000);
    void this.refresh(); this.render();
  }
  private async refresh() { await Promise.all([cryptoWallet.refresh(), trybit.refresh()]); }
  private async run(fn: () => Promise<void>) {
    if (this.working) return;
    const account = cryptoWallet.accountId; this.working = true; this.message = ''; this.render();
    try { await fn(); } catch (error) { if (account === cryptoWallet.accountId) this.message = error instanceof Error ? translateText(error.message) : translateText('Операция не подтверждена.'); }
    finally { if (account === cryptoWallet.accountId) { this.working = false; this.render(); } }
  }
  private go(tab: Tab) { this.tab = tab; this.message = ''; this.render(); }
  private next() {
    this.message = '';
    if (this.step === 'amount') {
      try { this.amountUnits = trybit.amount(this.$<HTMLInputElement>('#cashier-amount-input').value); this.step = 'method'; }
      catch (error) { this.message = (error as Error).message; }
      this.render(); return;
    }
    if (this.step === 'method') {
      void this.run(async () => {
        this.step = 'pay'; this.orderId = '';
        const id = await trybit.create(this.amountUnits);
        if (id) this.orderId = id; else if (trybit.error) this.message = trybit.error;
        if (!id && !trybit.pending) this.step = 'method';
      });
      return;
    }
    if (trybit.pending && !this.payOrder()) { void this.run(async () => { const id = await trybit.create(); if (id) this.orderId = id; else if (trybit.error) this.message = trybit.error; }); return; }
    this.orderId = ''; this.step = 'amount'; this.render();
  }
  private back() {
    this.message = '';
    if (this.step === 'method') this.step = 'amount';
    else if (this.step === 'pay') { if (trybit.pending && !this.orderId) trybit.discardPending(); this.orderId = ''; this.step = 'amount'; }
    this.render();
  }
  private openOrder() { return trybit.snapshot?.operations.find(order => trybit.payable(order)); }
  private payOrder(): TrybitOrder | undefined { return this.orderId ? trybit.order(this.orderId) : undefined; }
  private payState(order = this.payOrder()): Pay {
    if (!order) return 'creating';
    const [, tone] = orderStatus(order);
    if (order.status === 'paid' || order.status === 'overpaid') return 'paid';
    if (order.status === 'review' || order.status === 'creating') return 'review';
    if (order.receivedUnits !== '0') return 'partial';
    return tone === 'bad' ? 'closed' : 'open';
  }
  private rows(): Row[] {
    const rows: Row[] = [];
    for (const order of trybit.snapshot?.operations ?? []) {
      const [label, tone] = orderStatus(order), credited = order.receivedUnits !== '0';
      rows.push({ id: order.id, kind: 'deposit', title: translateText('Пополнение · Trybit'), detail: tr`счёт на ${money(order.amountUnits)} USD` + ' · ' + this.when(order.createdAt),
        units: order.receivedUnits, sign: credited ? '+' : '', status: translateText(label), tone, active: tone === 'wait',
        createdAt: order.createdAt ?? 0, payUrl: trybit.payable(order) ? order.payUrl : undefined });
    }
    const wallet = cryptoWallet.wallet;
    for (const op of wallet?.state === 'enabled' ? wallet.operations : [] as CryptoOperation[]) {
      const done = CRYPTO_DONE.includes(op.state), deposit = op.kind === 'deposit';
      rows.push({ id: op.id, kind: op.kind, title: translateText(deposit ? 'Пополнение' : 'Вывод'), detail: `${op.currency.toUpperCase()} · ${this.when(op.createdAt)}${op.txHash ? ' · tx ' + op.txHash.slice(0, 10) + '…' : ''}`,
        units: deposit && op.state === 'finished' ? op.creditedUnits : op.amountUnits, sign: deposit ? (op.state === 'finished' ? '+' : '') : '−',
        status: translateText(CRYPTO_STATUS[op.state] ?? 'Проверяется'), tone: op.state === 'finished' ? 'ok' : done ? 'bad' : 'wait', active: !done, createdAt: op.createdAt });
    }
    if (wallet?.state === 'enabled') for (const bonus of wallet.promoCredits ?? []) {
      rows.push({ id: bonus.packageId, kind: 'spinwin', title: translateText('Бонус за фриспины'),
        detail: 'USDT · ' + this.when(bonus.createdAt) + ' · #' + bonus.packageId.slice(0, 8),
        units: bonus.amountUnits, sign: '+', status: translateText('Зачислено'), tone: 'ok', active: false, createdAt: bonus.createdAt });
    }
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  }
  private when(at?: number) {
    if (!at) return '';
    const time = new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    return this.daysAgo(at) === 0 ? translateText('сегодня') + ', ' + time : time;
  }
  private daysAgo(at: number) {
    const today = new Date(), day = new Date(at); today.setHours(0, 0, 0, 0); day.setHours(0, 0, 0, 0);
    return Math.round((today.getTime() - day.getTime()) / 86400000);
  }
  private day(at: number) {
    const days = this.daysAgo(at);
    return days === 0 ? translateText('Сегодня') : days === 1 ? translateText('Вчера') : new Date(at).toLocaleDateString(locale, { day: 'numeric', month: 'long' });
  }
  private render() {
    const wallet = cryptoWallet.wallet, walletOn = wallet?.state === 'enabled', depositOn = trybit.enabled;
    const off = !walletOn && !depositOn && !trybit.snapshot?.operations.length;
    this.button.hidden = !cryptoWallet.accountId;
    if (off && this.tab === 'withdraw') this.tab = 'deposit';
    const view = this.tab !== 'deposit' ? this.tab : !depositOn && !trybit.pending && !(this.step === 'pay' && this.payOrder()) ? 'off' : this.step;
    const zero = '0' + (language === 'en' ? '.' : ',') + '00';
    // Card and side column.
    this.$('#cashier-card').classList.toggle('is-off', off);
    this.$('#cashier-card-mark').textContent = '•••• ' + (cryptoWallet.accountId ?? '').replace(/-/g, '').slice(-4).toUpperCase();
    this.$('#crypto-wallet-balance').textContent = walletOn ? money(wallet.balanceUnits) : zero;
    this.$('#crypto-wallet-reserved').textContent = (walletOn ? money(wallet.reservedUnits) : zero) + ' USDT';
    this.$('#cashier-quick').hidden = off; this.$('#cashier-reserve').hidden = off;
    const promo = walletOn ? wallet.promoWager : undefined;
    this.$('#cashier-promo').hidden = !promo;
    const promoAmount = (value: string) => formatNileUnits(value) + ' USDT';
    const awaitingCredit = walletOn ? wallet.promoPendingUnits : undefined;
    this.$('#cashier-promo-pending').hidden = !awaitingCredit;
    this.$('#cashier-promo-pending b').textContent = awaitingCredit ? promoAmount(awaitingCredit) : '';
    this.$('#cashier-promo-locked').textContent = promo ? promoAmount(promo.lockedUnits) : '';
    this.$('#cashier-promo-active').textContent = promo ? promoAmount(promo.winUnits) : '';
    this.$('#cashier-promo-progress').textContent = promo
      ? formatNileUnits(promo.wageredUnits) + ' / ' + promoAmount(promo.targetUnits) : '';
    this.$('#cashier-promo-left').textContent = promo
      ? promoAmount(String(BigInt(promo.targetUnits) - BigInt(promo.wageredUnits))) : '';
    this.$('#cashier-promo-queue').hidden = !promo?.queued;
    this.$('#cashier-promo-queue b').textContent = promo?.queued ? String(promo.queued) : '';
    this.dialog.querySelectorAll<HTMLButtonElement>('.cashier-nav [data-tab]').forEach(button => {
      button.setAttribute('aria-current', String(button.dataset.tab === this.tab)); button.hidden = off && button.dataset.tab === 'withdraw';
    });
    const rows = this.rows(), active = rows.filter(row => row.active).length;
    this.$('#cashier-badge').hidden = !active; this.$('#cashier-badge').textContent = String(active);
    // Heading, steps and panels.
    const heading: Record<string, [string, string]> = {
      off: ['ПОПОЛНЕНИЕ', off ? 'Платежи ещё не подключены' : 'Пополнение недоступно'],
      amount: ['ПОПОЛНЕНИЕ', 'Сколько пополнить?'], method: ['ПОПОЛНЕНИЕ', 'Как оплатить?'], pay: ['ПОПОЛНЕНИЕ · TRYBIT', PAY_TITLE[this.payState()]],
      withdraw: ['ВЫВОД', 'Вывести'], history: ['ИСТОРИЯ', 'Операции'],
    };
    const [kicker, title] = heading[view];
    this.$('#cashier-kicker').textContent = translateText(kicker) + (view === 'method' && this.amountUnits ? ' · ' + money(this.amountUnits) + ' USDT' : '');
    this.$('#cashier-title').textContent = translateText(title);
    const steps = ['amount', 'method', 'pay'], current = steps.indexOf(view);
    this.$('#cashier-steps').hidden = current < 0;
    this.dialog.querySelectorAll<HTMLElement>('#cashier-steps li').forEach(item => {
      const index = steps.indexOf(item.dataset.step!);
      item.dataset.state = index < current ? 'done' : index === current ? 'current' : 'next';
      item.querySelector('i')!.innerHTML = index < current ? ICONS.check : String(index + 1);
    });
    const panels: Record<string, string> = { off: '#cashier-off', amount: '#cashier-amount', method: '#cashier-method', pay: '#cashier-pay', withdraw: '#cashier-withdraw', history: '#cashier-history' };
    for (const [name, selector] of Object.entries(panels)) this.$(selector).hidden = name !== view;
    this.$('#cashier-off-title').textContent = translateText(off ? 'Пополнение появится после подключения сервиса' : 'Пополнение сейчас недоступно');
    if (view === 'amount') this.renderAmount();
    if (view === 'pay') this.renderPay();
    if (view === 'history') this.renderHistory(rows);
    this.renderFooter(view);
    this.renderMessage();
  }
  private renderAmount() {
    this.$('#cashier-limits').textContent = tr`От ${money(String(trybit.min))} до ${money(String(trybit.max))} USDT за один платёж.`;
    const open = this.openOrder();
    this.$('#cashier-open-order').hidden = !open;
    if (open) this.$('#cashier-open-order-text').textContent = tr`Есть неоплаченный счёт на ${money(open.amountUnits)} USD. Его можно оплатить, пока он действует.`;
  }
  private renderPay() {
    const panel = this.$('#cashier-pay'), order = this.payOrder(), state = this.payState(order);
    if (!order) {
      const receipt = el('div', 'cashier-receipt'), units = trybit.pending?.amountUnits ?? this.amountUnits;
      receipt.append(el('div', 'cashier-receipt-top', translateText('СЧЁТ TRYBIT')), el('span', 'cashier-receipt-label', translateText('К ОПЛАТЕ')),
        el('strong', 'cashier-receipt-sum', (units ? money(units) : '…') + ' USD'),
        el('p', 'cashier-receipt-text', translateText(trybit.busy || this.working ? 'Создаём счёт в Trybit…'
          : trybit.pending ? 'Ответ Trybit не пришёл. Нажми «Проверить платёж»: повтор не создаст второй счёт.' : 'Счёт не создан. Вернись назад и попробуй ещё раз.')));
      panel.replaceChildren(receipt); return;
    }
    if (state === 'open') {
      const receipt = el('div', 'cashier-receipt'), top = el('div', 'cashier-receipt-top');
      const timer = el('span', 'cashier-timer'); timer.dataset.timer = '';
      top.append(el('span', '', translateText('СЧЁТ TRYBIT') + ' № ' + order.id.replace(/-/g, '').slice(0, 8).toUpperCase().replace(/^(.{4})/, '$1-')), timer);
      const nets = el('div', 'cashier-networks');
      for (const [coin, mark, names] of NETWORKS) {
        const row = el('div', 'cashier-network'), badge = el('span', 'cashier-coin cashier-coin-' + coin.toLowerCase(), mark), chips = el('ul', 'cashier-chips');
        for (const name of names) chips.append(el('li', '', name));
        const body = el('div'); body.append(el('strong', '', coin), chips); row.append(badge, body); nets.append(row);
      }
      receipt.append(top, el('span', 'cashier-receipt-label', translateText('К ОПЛАТЕ')), el('strong', 'cashier-receipt-sum', money(order.amountUnits) + ' USD'),
        el('p', 'cashier-receipt-sub', translateText('в USDT или USDC, монету и сеть выберешь на странице Trybit')), el('hr', 'cashier-perforation'), nets);
      const notes = el('ul', 'cashier-bullets');
      for (const text of ['На баланс поступит сумма, которая дошла после комиссии Trybit.', 'Недоплата зачисляется сразу. Доплатить можно по той же ссылке, пока счёт действует.',
        'Страница Trybit откроется в новой вкладке, касса останется открытой.']) notes.append(el('li', '', translateText(text)));
      panel.replaceChildren(receipt, notes); this.renderClock(); return;
    }
    const card = el('div', 'cashier-progress'), head = el('div', 'cashier-progress-head'), sum = el('p', 'cashier-progress-sum');
    sum.append(el('strong', '', money(order.receivedUnits)), ' ' + tr`из ${money(order.amountUnits)} USD зачислено`);
    head.append(sum);
    if (trybit.payable(order)) {
      const timer = el('span', 'cashier-progress-timer'); timer.append(translateText('счёт действует') + ' ');
      const left = el('b'); left.dataset.timer = ''; timer.append(left); head.append(timer);
    }
    const bar = el('div', 'cashier-bar'), fill = el('span');
    const ratio = BigInt(order.amountUnits) > 0n ? Number(BigInt(order.receivedUnits) * 1000n / BigInt(order.amountUnits)) / 10 : 0;
    fill.style.width = Math.min(100, ratio) + '%'; bar.append(fill);
    const rest = BigInt(order.amountUnits) - BigInt(order.receivedUnits);
    const text = el('p', 'cashier-progress-text');
    if (state === 'partial' && trybit.payable(order) && rest > 0n) {
      text.append(translateText('Недоплата уже на балансе. Можно доплатить') + ' ', el('b', '', money(String(rest)) + ' USD'), ' ' + translateText('по той же ссылке до конца срока счёта или оставить как есть.'));
    } else text.textContent = translateText(state === 'paid' ? 'Платёж завершён. Сумма уже на балансе клуба.' : state === 'partial' ? 'Срок счёта закончился. Полученная часть уже на балансе клуба.'
      : state === 'review' ? 'Trybit проверяет платёж. Статус обновится сам.' : order.status === 'test' ? 'Тестовый платёж Trybit, на баланс он не зачисляется.' : 'Этот счёт больше нельзя оплатить. Создай новый платёж.');
    card.classList.toggle('is-closed', state === 'closed');
    card.append(head, bar, text);
    const track = el('ol', 'cashier-track'), reached = state === 'paid' ? 3 : state === 'partial' ? 2 : 1;
    ['Ожидает оплаты', 'Оплачен частично', 'Зачислено'].forEach((label, index) => {
      const item = el('li'); item.dataset.state = index + 1 < reached ? 'done' : index + 1 === reached ? 'current' : 'next';
      if (state === 'closed' || state === 'review') item.dataset.state = index === 0 ? 'done' : 'next';
      const mark = el('i'); mark.innerHTML = item.dataset.state === 'done' ? ICONS.check : '';
      item.append(mark, el('span', '', translateText(label))); track.append(item);
    });
    const [label] = orderStatus(order);
    panel.replaceChildren(card, ...(state === 'closed' ? [el('p', 'cashier-note', tr`Статус счёта: ${translateText(label)}.`)] : [track]));
    this.renderClock();
  }
  private renderClock() {
    const order = this.payOrder();
    if (!order || !this.dialog.open) return;
    const left = Math.max(0, Math.floor((order.expiresAt - Date.now()) / 1000)), text = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    this.dialog.querySelectorAll<HTMLElement>('[data-timer]').forEach(timer => {
      if (timer.classList.contains('cashier-timer')) { timer.innerHTML = ICONS.clock; timer.append(' ' + text); } else timer.textContent = text;
    });
    if (!left && this.tab === 'deposit' && this.step === 'pay' && this.dialog.querySelector('[data-timer]')) this.render();
  }
  private renderHistory(rows: Row[]) {
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.filter === this.filter)));
    const list = this.$('#cashier-history-list'), shown = rows.filter(row => this.filter === 'all' || row.kind === this.filter);
    if (!shown.length) { list.replaceChildren(el('p', 'cashier-empty-line', translateText('Операций пока нет.'))); return; }
    const groups = new Map<string, Row[]>(), working = shown.filter(row => row.active).length;
    for (const row of shown) {
      const key = row.active ? translateText('В РАБОТЕ') + ' · ' + working : this.day(row.createdAt).toUpperCase();
      groups.set(key, [...groups.get(key) ?? [], row]);
    }
    const nodes: HTMLElement[] = [];
    for (const [title, items] of groups) {
      const ul = el('ul', 'cashier-rows');
      for (const row of items) {
        const li = el('li', 'cashier-row'), mark = el('span', 'cashier-row-icon'), text = el('div', 'cashier-row-text'), side = el('div', 'cashier-row-side');
        mark.innerHTML = row.kind === 'spinwin' ? ICONS.coin : row.kind === 'deposit' ? ICONS.down : ICONS.up;
        if (row.kind === 'spinwin') li.title = row.id;
        text.append(el('strong', '', row.title), el('span', '', row.detail));
        if (row.payUrl) {
          const link = el('a', 'cashier-row-pay', translateText('Оплатить в Trybit'));
          link.href = row.payUrl; link.target = '_blank'; link.rel = 'noopener noreferrer'; text.append(link);
        }
        side.append(el('strong', '', `${row.sign}${money(row.units)}`), el('span', 'cashier-pill tone-' + row.tone, row.status));
        li.append(mark, text, side); ul.append(li);
      }
      nodes.push(el('h4', 'cashier-group', title), ul);
    }
    list.replaceChildren(...nodes);
  }
  private renderFooter(view: string) {
    const order = this.payOrder(), state = this.payState(order), busy = this.working || trybit.busy || cryptoWallet.busy;
    const next = this.$<HTMLButtonElement>('#cashier-next'), back = this.$<HTMLButtonElement>('#cashier-back'), link = this.$<HTMLAnchorElement>('#cashier-pay-link');
    const retry = this.$<HTMLButtonElement>('#crypto-wallet-retry'), steps = ['amount', 'method', 'pay'].includes(view);
    retry.hidden = !cryptoWallet.transfer; retry.disabled = cryptoWallet.busy;
    this.$('#cashier-footer').hidden = !steps && retry.hidden;
    const settled = view === 'pay' && !!order && state !== 'open';
    back.hidden = !(view === 'method' || view === 'pay' && !settled); back.disabled = busy;
    this.$('#cashier-back-text').textContent = translateText(view === 'pay' && trybit.pending && !order ? 'Новый платёж' : 'Назад');
    this.$('#cashier-to-history').hidden = !settled;
    this.$('#cashier-check').hidden = !(view === 'pay' && order && (state === 'open' || state === 'review')); this.$<HTMLButtonElement>('#cashier-check').disabled = busy;
    const payable = view === 'pay' && !!order && trybit.payable(order);
    link.hidden = !payable;
    if (payable) { link.href = order.payUrl; this.$('#cashier-pay-link-text').textContent = translateText(state === 'partial' ? 'Доплатить в Trybit' : 'Перейти к оплате в Trybit'); }
    next.hidden = payable || !steps || (view === 'pay' && !order && !trybit.pending);
    next.disabled = busy;
    this.$('#cashier-next-text').textContent = translateText(view === 'amount' ? 'Далее: способ' : view === 'method' ? 'Далее: оплата'
      : order ? 'Новое пополнение' : busy ? 'Проверяем…' : 'Проверить платёж');
  }
  private renderMessage() {
    this.$('#crypto-wallet-message').textContent = this.message || (this.tab === 'deposit' ? trybit.error : '') || cryptoWallet.error;
  }
}
