import { t as translateText, tr, locale, language } from '../i18n/index';
import type { RoomScene } from '../game/RoomScene';
import { cryptoWallet } from '../wallet/CryptoClient';
import { chainDeposits, chainPayouts, OPEN_PAYOUT_STATES, serverText, type ChainDepositState, type ChainNetworkView, type ChainPayoutRequest } from '../wallet/ChainClient';
import { chainAddressFault, chainAddressSample, hashBeside, shownHash } from '../shared/chainTron';
import { paymentQr } from '../wallet/paymentQr';
import type { CryptoOperation, CryptoWallet } from '../shared/cryptoWallet';
import { chainCreditRules, CHAIN_PAYOUT_TEXT, payoutDayUnits, payoutLeftover, type ChainPayoutNetworkView, type ChainPayoutPlayerState, type ChainPayoutView } from '../shared/chainPayouts';
import { formatNileUnits } from '../shared/nileWallet';
import '../i18n/paymentMethodsEn';
import '../i18n/cashierEn';
import '../cashier.css';

type Tab = 'deposit' | 'withdraw' | 'history';
type AddressState = 'idle' | 'searching' | 'credited' | 'received' | 'pooled' | 'review' | 'checking' | 'held' | 'frozen' | 'missing';
type Filter = 'all' | 'deposit' | 'withdrawal';
type Tone = 'wait' | 'ok' | 'bad';
type Row = { id: string; kind: 'deposit' | 'withdrawal'; title: string; detail: string; units: string; sign: string; status: string; tone: Tone; active: boolean; createdAt: number };
/** What the withdraw tab shows: the list is loading or did not load, payouts are closed, the form, its confirmation, or a request without an answer. */
type PayoutMode = 'loading' | 'error' | 'off' | 'away' | 'form' | 'confirm' | 'pending';
type PayoutDraft = { network: string; token: 'USDC' | 'USDT' | ''; address: string; amount: string };

const icon = (path: string) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICONS = {
  down: icon('<path d="M12 4v15M6 13l6 6 6-6"/>'), up: icon('<path d="M12 20V5M6 11l6-6 6 6"/>'),
  list: icon('<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>'), lock: icon('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  check: icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  flask: icon('<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3"/>'), info: icon('<circle cx="12" cy="12" r="8"/><path d="M12 11v5M12 8h.01"/>'),
  copy: icon('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>'), warn: icon('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>'),
  next: icon('<path d="M9 5l7 7-7 7"/>'),
  paste: icon('<rect x="6" y="5" width="12" height="16" rx="2"/><path d="M9 5V3.5h6V5M9 11h6M9 15h4"/>'),
};
const GUILLOCHE = `<svg class="cashier-guilloche" aria-hidden="true" viewBox="0 0 300 180" preserveAspectRatio="none">${
  Array.from({ length: 9 }, (_, line) => `<path d="${Array.from({ length: 51 }, (_, i) => {
    const y = 62 + line * 8 + Math.sin(i / 4 + line * .7) * (10 + line) + Math.sin(i / 9 - line) * 6;
    return (i ? 'L' : 'M') + i * 6 + ' ' + y.toFixed(1);
  }).join('')}"/>`).join('')}</svg>`;
const CRYPTO_STATUS: Record<string, string> = { creating: 'Подготовка', waiting: 'Ожидает перевода', confirming: 'Подтверждается в сети', confirmed: 'Обменивается',
  sending: 'Отправляется', finished: 'Завершено', partially_paid: 'Получена неполная сумма', expired: 'Срок платежа истек', refunded: 'Средства возвращены',
  failed: 'Требуется проверка', rejected: 'Отклонено', review: 'Требуется проверка сервиса', queued: 'Вывод принят', preparing: 'Подготовка вывода',
  conversion_sending: 'Обмен', converting: 'Обмен', converted: 'Обмен завершен', payout_preparing: 'Подготовка выплаты', payout_sending: 'Отправка выплаты',
  verifying: 'Подтверждение выплаты', processing: 'Обрабатывается' };
const CRYPTO_DONE = ['finished', 'expired', 'failed', 'refunded', 'rejected', 'review'];
const CHAIN_STATUS: Record<ChainDepositState, [string, Tone]> = {
  credited: ['Зачислено', 'ok'], below_minimum: ['Копится до минимума', 'wait'], review: ['Требуется проверка', 'wait'],
  checking: ['Перевод проверяется', 'wait'], held: ['Перевод на проверке у администратора', 'wait'], frozen: ['Перевод не принят, деньги заморожены', 'bad'],
  lost: ['Перевод пропал из сети, проверяем', 'wait'], written_off: ['Сеть отменила перевод', 'bad'],
};
/** Deposits still on their way to the balance: the history marks them as open. */
const OPEN_DEPOSIT_STATES: ChainDepositState[] = ['review', 'checking', 'held', 'lost'];
/** How long the cashier explains a deposit taken off the balance above every tab; the history keeps it. */
const WRITTEN_OFF_NOTICE_MS = 7 * 86400000;
const ADDRESS_TITLE: Record<AddressState, string> = {
  idle: 'Адрес для пополнения', searching: 'Ищем перевод', credited: 'Перевод зачислен', received: 'Перевод зачислен', pooled: 'Перевод найден', review: 'Перевод найден',
  checking: 'Перевод найден', held: 'Перевод найден', frozen: 'Перевод не принят', missing: 'Перевод не найден',
};
/** A payout's state in a word or two, as the list and the history show it; the server's sentence follows it. */
const PAYOUT_STATUS: Record<ChainPayoutPlayerState, [string, Tone]> = {
  checking: ['Проверка', 'wait'], approval: ['Ждёт подтверждения казино', 'wait'], processing: ['В очереди', 'wait'], sending: ['Отправляется', 'wait'],
  sent: ['Отправлен', 'wait'], done: ['Выплачен', 'ok'], rejected: ['Отклонён, деньги вернулись', 'bad'], cancelled: ['Отменён', 'bad'],
  failed: ['Не прошёл, деньги вернулись', 'bad'],
};
/** States whose money came back to the balance. */
const RETURNED: ChainPayoutPlayerState[] = ['rejected', 'cancelled', 'failed'];
const PAYOUT_TITLE: Record<PayoutMode, [string, string]> = {
  loading: ['ВЫВОД', 'Вывести'], error: ['ВЫВОД', 'Вывод не загрузился'], off: ['ВЫВОД', 'Вывод недоступен'], away: ['ВЫВОД', 'Вывести'], form: ['ВЫВОД', 'Вывести'],
  confirm: ['ВЫВОД · ПОДТВЕРЖДЕНИЕ', 'Проверь заявку'], pending: ['ВЫВОД · ПОДТВЕРЖДЕНИЕ', 'Ответ не получен'],
};
const shortAddress = (address: string) => address.slice(0, 6) + '…' + address.slice(-4);
/** How long «Подтвердить вывод» stays off after the confirmation opens: the second click of a double click or a held Enter meant for «Продолжить». */
const CONFIRM_HOLD_MS = 700;
/** Six digits of the code from a letter. */
const CODE = /^\d{6}$/;
/** How often the cashier asks for the balance, the transfers and the payouts. */
const POLL_MS = 15000;
/** Waits before asking for the balance again after a payout or a cancel: the payment service confirms the new balance within a second or two. */
const WALLET_RETRY_MS = [1500, 3000, 6000];

/** Two decimals at least, the stored precision when it is finer. */
function money(units: string) {
  const text = formatNileUnits(units), separator = language === 'en' ? '.' : ',';
  const [whole, fraction = ''] = text.split(separator);
  return whole + separator + fraction.padEnd(2, '0');
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag); if (className) node.className = className; if (text) node.textContent = text; return node;
}
/** «Касса клуба»: the money balance and transfers to the player's own deposit address. */
export class CryptoWalletUI {
  private button = document.createElement('button'); private dialog = document.createElement('dialog');
  private tab: Tab = 'deposit'; private filter: Filter = 'all'; private message = ''; private working = false;
  private network = ''; private addressKey = ''; private copied?: ReturnType<typeof setTimeout>;
  private poll?: ReturnType<typeof setInterval>;
  /** The withdraw form as typed. */
  private draft: PayoutDraft = { network: '', token: '', address: '', amount: '' };
  /** The player typed, pasted or cleared the address: from then on the form never puts the wallet of the deposits there. */
  private ownAddress = false;
  /** The request fixed when the confirmation opened: the card shows it and exactly it is sent, whatever the form or a late paste does. */
  private request?: ChainPayoutRequest;
  private step: 'form' | 'confirm' = 'form'; private withdrawKey = ''; private payoutListKey = '';
  /** Until when «Подтвердить вывод» stays off after the confirmation opened. */
  private confirmAt = 0; private confirmTimer?: ReturnType<typeof setTimeout>;
  /** The code from the letter as typed, and the clock until another letter may be asked for. */
  private code = ''; private codeTimer?: ReturnType<typeof setTimeout>;
  /** The wallet last confirmed for this account: a refresh refused while the balance is being updated keeps it on screen. */
  private lastWallet?: CryptoWallet;
  /** The id of a request on its first send: until it is answered or lost the confirmation step stays on screen. */
  private firstSend = '';
  /** The request without an answer seen on the last render: once the list shows it, the request was accepted. */
  private lastPending = ''; private acceptedId = '';
  constructor(private scene: Pick<RoomScene, 'setLocked'>) {
    this.button.id = 'crypto-wallet-button'; this.button.type = 'button'; this.button.className = 'wallet-button'; this.button.hidden = true;
    this.button.textContent = translateText('Пополнить'); this.button.onclick = () => this.show();
    (document.querySelector('.header-wallets') ?? document.querySelector('.profile')!).append(this.button);
    this.dialog.id = 'crypto-wallet-dialog'; this.dialog.className = 'wallet-dialog cashier'; this.dialog.setAttribute('aria-labelledby', 'crypto-wallet-title');
    this.dialog.innerHTML = translateText(`<div class="cashier-shell"><aside class="cashier-side">
      <div class="cashier-brand"><span class="cashier-label">РОЯЛЬ</span><h2 id="crypto-wallet-title">Касса клуба</h2></div>
      <div class="cashier-card" id="cashier-card">${GUILLOCHE}<div class="cashier-card-top"><span>РОЯЛЬ · КАРТА КЛУБА</span><span id="cashier-card-mark"></span><span class="cashier-card-lock">${ICONS.lock}</span></div>
        <div class="cashier-card-value"><strong id="crypto-wallet-balance">…</strong><span>USD</span></div>
        <div class="cashier-card-off"><strong>Платежи скоро</strong><span>Баланс появится после подключения</span></div></div>
      <div class="cashier-quick" id="cashier-quick"><button type="button" class="cashier-btn" data-tab="deposit">${ICONS.down}<span>Пополнить</span></button><button type="button" class="cashier-ghost" data-tab="withdraw">${ICONS.up}<span>Вывести</span></button></div>
      <p class="cashier-reserve" id="cashier-reserve"><span>В резерве на вывод</span><strong id="crypto-wallet-reserved"></strong></p>
      <nav class="cashier-nav" aria-label="Разделы кассы"><button type="button" data-tab="deposit">${ICONS.down}<span>Пополнить</span></button><button type="button" data-tab="withdraw">${ICONS.up}<span>Вывести</span></button><button type="button" data-tab="history">${ICONS.list}<span>История</span><b class="cashier-badge" id="cashier-badge" hidden></b></button></nav>
      <button type="button" class="cashier-test-link" id="cashier-test-balance">${ICONS.flask}<span id="cashier-games-link"></span>${ICONS.next}</button>
    </aside><section class="cashier-main">
      <div class="cashier-head"><div><span class="cashier-label" id="cashier-kicker"></span><h3 id="cashier-title"></h3></div><button type="button" class="cashier-close" id="crypto-wallet-close" aria-label="Закрыть кассу">×</button></div>
      <div class="cashier-body"><div class="cashier-lost" id="cashier-lost" role="status" hidden></div>
        <div class="cashier-panel" id="cashier-address" hidden></div>
        <div class="cashier-panel" id="cashier-withdraw" hidden><div id="cashier-withdraw-body" class="cashier-panel"></div><div id="cashier-payout-list"></div></div>
        <div class="cashier-panel" id="cashier-history" hidden><div class="cashier-filters" role="group" aria-label="Какие операции показать"><button type="button" data-filter="all">Все</button><button type="button" data-filter="deposit">Пополнения</button><button type="button" data-filter="withdrawal">Выводы</button></div><div id="cashier-history-list"></div></div>
        <div class="cashier-panel" id="cashier-off" hidden><div class="cashier-empty"><span class="cashier-empty-icon">${ICONS.lock}</span><strong id="cashier-off-title"></strong><p id="cashier-off-note"></p><button type="button" class="cashier-ghost" id="cashier-off-test">${ICONS.flask}<span id="cashier-off-link"></span></button></div></div>
      </div>
      <p class="cashier-message" id="crypto-wallet-message" role="status" aria-live="polite"></p>
      <div class="cashier-footer" id="cashier-footer"><button type="button" class="cashier-ghost" id="cashier-to-history">${ICONS.list}<span>К истории</span></button>
        <button type="button" class="cashier-ghost" id="cashier-back" hidden>Изменить</button>
        <button type="button" class="cashier-ghost" id="cashier-discard" hidden>Не отправлять заявку</button>
        <span class="cashier-spacer"></span>
        <button type="button" class="cashier-btn" id="cashier-next"><span id="cashier-next-text"></span>${ICONS.next}</button>
        <button type="button" class="cashier-btn" id="cashier-confirm" hidden><span id="cashier-confirm-text"></span>${ICONS.check}</button></div>
    </section></div>`);
    document.body.append(this.dialog);
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(button => { button.onclick = () => this.go(button.dataset.tab as Tab); });
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach(button => { button.onclick = () => { this.filter = button.dataset.filter as Filter; this.render(); }; });
    this.$<HTMLButtonElement>('#crypto-wallet-close').onclick = () => this.dialog.close();
    this.$<HTMLButtonElement>('#cashier-test-balance').onclick = this.$<HTMLButtonElement>('#cashier-off-test').onclick = () => {
      this.dialog.close(); window.dispatchEvent(new Event('royal-open-wallet'));
    };
    this.$<HTMLButtonElement>('#cashier-next').onclick = () => this.next();
    this.$<HTMLButtonElement>('#cashier-confirm').onclick = () => this.confirmPayout();
    this.$<HTMLButtonElement>('#cashier-to-history').onclick = () => this.go('history');
    this.$<HTMLButtonElement>('#cashier-back').onclick = () => {
      if (this.payoutMode() === 'confirm' && !chainPayouts.busy) { this.step = 'form'; this.request = undefined; this.message = ''; this.code = ''; this.render(); }
    };
    this.$<HTMLButtonElement>('#cashier-discard').onclick = () => this.discardPayout();
    this.dialog.addEventListener('close', () => { this.follow(); this.scene.setLocked(!!document.querySelector('dialog[open]')); });
    cryptoWallet.addEventListener('change', () => this.render());
    chainDeposits.addEventListener('change', () => this.render());
    chainPayouts.addEventListener('change', () => this.render());
    window.addEventListener('royal-account', event => {
      this.dialog.close(); this.reset();
      const account = (event as CustomEvent<string | null>).detail;
      cryptoWallet.setAccount(account); chainDeposits.setAccount(account); chainPayouts.setAccount(account); this.render();
    });
    window.addEventListener('royal-open-crypto-wallet', () => this.show());
  }
  private $<T extends Element = HTMLElement>(selector: string) { return this.dialog.querySelector<T>(selector)!; }
  private reset() {
    clearInterval(this.poll);
    this.tab = 'deposit'; this.filter = 'all'; this.message = ''; this.working = false; this.network = ''; this.addressKey = '';
    this.draft = { network: '', token: '', address: '', amount: '' }; this.ownAddress = false; this.step = 'form'; this.withdrawKey = ''; this.payoutListKey = '';
    this.request = undefined; this.confirmAt = 0; clearTimeout(this.confirmTimer); this.code = ''; clearTimeout(this.codeTimer); this.lastWallet = undefined;
    this.firstSend = ''; this.lastPending = ''; this.acceptedId = '';
  }
  private show() {
    if (!cryptoWallet.accountId) return;
    this.scene.setLocked(true); if (!this.dialog.open) this.dialog.showModal();
    clearInterval(this.poll); this.poll = setInterval(() => { void this.refresh(); }, POLL_MS);
    // An address kept from an earlier opening may have been replaced since: none is shown until this opening's first load.
    chainDeposits.opened();
    void this.refresh(); this.render();
  }
  /**
   * The player left the cashier, usually for a game, while a transfer is on its way: the page goes on asking, so that the money appears
   * where they play. For half an hour at most, and twice more after the transfer arrived: it moves into the games a moment later.
   */
  private follow() {
    clearInterval(this.poll);
    const coming = () => !!chainDeposits.snapshot && (chainDeposits.snapshot.searches.some(row => row.active) || chainDeposits.snapshot.deposits.some(row => row.state === 'checking'));
    if (!coming()) return;
    let left = 120, after = 0;
    this.poll = setInterval(() => {
      after = coming() ? 0 : after + 1;
      if (left-- > 0 && after <= 2) void this.refresh(); else clearInterval(this.poll);
    }, POLL_MS);
  }
  private async refresh() { await Promise.all([cryptoWallet.refresh(), chainDeposits.refresh(), chainPayouts.refresh()]); }
  private async run(fn: () => Promise<void>) {
    if (this.working) return;
    const account = cryptoWallet.accountId; this.working = true; this.message = ''; this.render();
    try { await fn(); } catch (error) { if (account === cryptoWallet.accountId) this.message = error instanceof Error ? translateText(error.message) : translateText('Операция не подтверждена.'); }
    finally { if (account === cryptoWallet.accountId) { this.working = false; this.render(); } }
  }
  private go(tab: Tab) { this.tab = tab; this.message = ''; this.render(); }
  /** «Я отправил перевод»: the search starts for the network on screen, which becomes the player's choice. */
  private next() {
    this.message = '';
    if (this.view() === 'withdraw') { this.nextPayout(); return; }
    const network = this.view() === 'address' ? this.chainNetwork() : undefined;
    if (network) { this.network = network.id; void this.run(async () => { await chainDeposits.requestSearch(network.id); }); }
  }
  /**
   * «Продолжить» on the withdraw form: once the form passes the checks, the request is fixed with a fresh id and the confirmation opens.
   * «Подтвердить вывод» is a separate button that stays off for a moment and the focus moves to the card, so a double click or a held Enter
   * on «Продолжить» never confirms.
   */
  private nextPayout() {
    if (this.payoutMode() !== 'form') return;
    const network = this.payoutNetwork(), token = this.payoutToken(network), units = this.amountUnits(this.draft.amount);
    chainPayouts.clearError();
    const problem = network && token ? this.payoutProblem(network, this.draft.address, units) : translateText('Выбери сеть и монету.');
    if (problem) { this.message = problem; this.render(); return; }
    this.draft = { ...this.draft, network: network!.id, token: token!, address: this.draft.address.trim() };
    this.request = { id: crypto.randomUUID(), network: network!.id, token: token!, address: this.draft.address, amountUnits: units! };
    this.code = '';
    this.step = 'confirm'; this.confirmAt = Date.now() + CONFIRM_HOLD_MS;
    clearTimeout(this.confirmTimer); this.confirmTimer = setTimeout(() => this.render(), CONFIRM_HOLD_MS + 20);
    this.render();
    this.dialog.querySelector<HTMLElement>('#cashier-withdraw-body .cashier-confirm')?.focus();
  }
  /**
   * «Подтвердить вывод» sends exactly the request fixed on the card; «Отправить ещё раз» sends a request without an answer again with its own id,
   * so the server answers with the payout it made instead of a second one. A fixed request that no longer passes the checks says why.
   */
  private confirmPayout() {
    const mode = this.payoutMode();
    if (mode !== 'confirm' && mode !== 'pending') return;
    if (mode === 'confirm' && Date.now() < this.confirmAt) return;
    const request = chainPayouts.pending ?? this.request;
    if (!request || this.needsCode() && !CODE.test(this.code)) return;
    if (!chainPayouts.pending) {
      chainPayouts.clearError();
      const problem = this.requestProblem(request);
      if (problem) { this.message = problem; this.render(); return; }
    }
    void this.run(async () => {
      if (!chainPayouts.pending) this.firstSend = request.id;
      try {
        const payout = await chainPayouts.submit(request, this.code);
        if (payout) this.accepted(payout.id);
        // The wallet is new: the request waits on its card for the code from the letter, one sent before under a new number.
        else if (chainPayouts.letter && !chainPayouts.pending) { this.request = chainPayouts.letter.request; this.step = 'confirm'; }
      } finally { this.firstSend = ''; }
    });
    // A wrong code is typed anew.
    this.code = '';
  }
  /** The request on the card goes to a wallet the casino does not know yet: its card asks for the code from the letter. */
  private needsCode() {
    const letter = chainPayouts.letter;
    return !chainPayouts.pending && !!this.request && letter?.request.id === this.request.id && !letter.known;
  }
  /** Why a fixed request would not pass now: its network or coin closed, or the limits or the balance changed since it was fixed. */
  private requestProblem(request: ChainPayoutRequest) {
    const network = chainPayouts.network(request.network);
    if (!network) return translateText('Вывод в этой сети сейчас недоступен.');
    if (!network.tokens.includes(request.token)) return translateText('Эта монета не выводится в выбранной сети.');
    return this.payoutProblem(network, request.address, request.amountUnits);
  }
  /**
   * «Не отправлять заявку»: the server voids the request, also if it is still on its way. If the request had already made a payout,
   * the server answers with it and the payout is shown below like an accepted one.
   */
  private discardPayout() {
    const id = chainPayouts.pending?.id;
    if (!id || this.payoutMode() !== 'pending') return;
    void this.run(async () => {
      const result = await chainPayouts.discard();
      if (result === 'voided') {
        this.step = 'form'; this.request = undefined; this.withdrawKey = '';
        this.message = translateText('Заявка отменена: касса её не выполнит. Деньги остались на балансе.');
      } else if (result) this.accepted(result.id, translateText('Заявка уже дошла до кассы, вывод создан. Пока перевод не отправлен, его можно отменить в списке ниже.'));
    });
  }
  /** The cashier took the request: back to an empty amount, the payout on top of the list below. Said once per request. */
  private accepted(id: string, text = translateText('Заявка на вывод принята. Статус виден ниже и в истории.')) {
    if (id === this.acceptedId) return;
    this.acceptedId = id; this.step = 'form'; this.request = undefined; this.code = ''; this.draft.amount = ''; this.withdrawKey = '';
    this.message = text;
    void this.reloadWallet();
  }
  /** The balance after a payout or a cancel. Until the payment service confirms it, the wallet answers «обновляет баланс»: it is asked again. */
  private async reloadWallet() {
    const account = cryptoWallet.accountId;
    await cryptoWallet.refresh();
    for (const wait of WALLET_RETRY_MS) {
      if (cryptoWallet.wallet || account !== cryptoWallet.accountId) return;
      await new Promise(resolve => setTimeout(resolve, wait));
      if (account !== cryptoWallet.accountId) return;
      await cryptoWallet.refresh();
    }
  }
  /** The wallet as last confirmed for this account: a refresh refused for a moment keeps the last balance instead of showing none. */
  private shownWallet() {
    if (cryptoWallet.wallet) this.lastWallet = cryptoWallet.wallet;
    return this.lastWallet;
  }
  /** The deposit tab shows the player's address while the server opened the gateway to this account. */
  private view() {
    if (this.tab !== 'deposit') return this.tab;
    return chainDeposits.enabled ? 'address' : 'off';
  }
  /**
   * The network the player chose, while it is offered; otherwise the first one that is not paused (not remembered as a choice). None
   * until the address list was loaded after the cashier opened (ChainClient.fresh).
   */
  private chainNetwork(): ChainNetworkView | undefined {
    if (!chainDeposits.fresh) return undefined;
    const networks = chainDeposits.snapshot?.networks ?? [];
    return networks.find(item => item.id === this.network) ?? networks.find(item => !item.paused) ?? networks[0];
  }
  private rows(): Row[] {
    const rows: Row[] = [];
    for (const deposit of chainDeposits.snapshot?.deposits ?? []) {
      const [label, tone] = CHAIN_STATUS[deposit.state];
      rows.push({ id: deposit.txHash, kind: 'deposit', title: translateText('Пополнение · перевод'),
        detail: `${deposit.token} · ${deposit.networkName} · ${this.when(deposit.createdAt)} · tx ${shownHash(deposit.network, deposit.txHash).slice(0, 10)}…`,
        units: deposit.units, sign: deposit.state === 'credited' || deposit.state === 'lost' ? '+' : '', status: translateText(label), tone, active: OPEN_DEPOSIT_STATES.includes(deposit.state), createdAt: deposit.createdAt });
    }
    const payouts = chainPayouts.snapshot?.payouts ?? [];
    for (const payout of payouts) {
      const [label, tone] = PAYOUT_STATUS[payout.state];
      rows.push({ id: payout.id, kind: 'withdrawal', title: translateText('Вывод · перевод'),
        detail: `${payout.token} · ${payout.networkName} · ${this.when(payout.createdAt)} · ${shortAddress(payout.address)}${payout.txHash ? ' · tx ' + shownHash(payout.network, payout.txHash).slice(0, 10) + '…' : ''}`,
        units: payout.units, sign: RETURNED.includes(payout.state) ? '' : '−', status: translateText(label), tone,
        active: OPEN_PAYOUT_STATES.includes(payout.state), createdAt: payout.createdAt });
    }
    const wallet = this.shownWallet(), shown = chainDeposits.operationIds();
    // A payout is also a withdrawal operation of the wallet with the payout's id: the history lists the payout once.
    for (const payout of payouts) shown.add(payout.id);
    for (const op of wallet?.state === 'enabled' ? wallet.operations : [] as CryptoOperation[]) {
      // A credit of transfers to the own address is already listed transfer by transfer, pooled ones included.
      if (shown.has(op.id)) continue;
      const done = CRYPTO_DONE.includes(op.state), deposit = op.kind === 'deposit';
      rows.push({ id: op.id, kind: op.kind, title: translateText(deposit ? 'Пополнение' : 'Вывод'), detail: `${op.currency.toUpperCase()} · ${this.when(op.createdAt)}${op.txHash ? ' · tx ' + hashBeside(op.address, op.txHash).slice(0, 10) + '…' : ''}`,
        units: deposit && op.state === 'finished' ? op.creditedUnits : op.amountUnits, sign: deposit ? (op.state === 'finished' ? '+' : '') : '−',
        status: translateText(CRYPTO_STATUS[op.state] ?? 'Проверяется'), tone: op.state === 'finished' ? 'ok' : done ? 'bad' : 'wait', active: !done, createdAt: op.createdAt });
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
    this.notePending();
    const wallet = this.shownWallet(), walletOn = wallet?.state === 'enabled';
    const off = !walletOn && !chainDeposits.enabled && !chainDeposits.snapshot?.deposits.length && !chainPayouts.enabled && !chainPayouts.snapshot?.payouts.length;
    this.button.hidden = !cryptoWallet.accountId;
    if (off && this.tab === 'withdraw') this.tab = 'deposit';
    const view = this.view();
    const zero = '0' + (language === 'en' ? '.' : ',') + '00';
    // Card and side column.
    this.$('#cashier-card').classList.toggle('is-off', off);
    this.$('#cashier-card-mark').textContent = '•••• ' + (cryptoWallet.accountId ?? '').replace(/-/g, '').slice(-4).toUpperCase();
    // The balance is in dollars (USD), paid out as USDC or USDT one to one. Before the first answer it is not known, not zero.
    const balance = this.$('#crypto-wallet-balance'), amount = walletOn ? money(wallet.balanceUnits) : wallet ? zero : '…';
    balance.style.setProperty('--amount-length', String(amount.length));
    // Keep the exact amount, allowing unusually long balances to wrap between groups of three digits.
    const groups = amount.split(language === 'en' ? /(?<=,)/ : /(?<=[\u00a0\u202f ])/);
    balance.replaceChildren(...groups.flatMap((group, i) => i ? [el('wbr'), group] : [group]));
    this.$('#crypto-wallet-reserved').textContent = walletOn ? money(wallet.reservedUnits) + ' USD' : wallet ? zero + ' USD' : '…';
    this.$('#cashier-quick').hidden = off; this.$('#cashier-reserve').hidden = off;
    // With the money of the cashier in the games there is one balance: the link opens the history of stakes and wins on it.
    const inGames = walletOn && wallet.gamesUnits !== undefined;
    this.button.textContent = translateText(inGames ? 'Касса' : 'Пополнить');
    this.$('#cashier-games-link').textContent = translateText(inGames ? 'Ставки и выигрыши' : 'Игровой баланс');
    this.$('#cashier-off-link').textContent = translateText(inGames ? 'Ставки и выигрыши' : 'Открыть игровой баланс');
    this.$('#cashier-off-note').textContent = translateText(inGames ? 'Деньги на балансе остаются твоими: на них можно играть.'
      : 'Баланс кассы хранится отдельно от игрового. Ставки на деньги кассы пока недоступны.');
    this.dialog.querySelectorAll<HTMLButtonElement>('.cashier-nav [data-tab]').forEach(button => {
      button.setAttribute('aria-current', String(button.dataset.tab === this.tab)); button.hidden = off && button.dataset.tab === 'withdraw';
    });
    const rows = this.rows(), active = rows.filter(row => row.active).length;
    this.$('#cashier-badge').hidden = !active; this.$('#cashier-badge').textContent = String(active);
    // Heading and panels.
    const heading: Record<string, [string, string]> = {
      off: ['ПОПОЛНЕНИЕ', off ? 'Платежи ещё не подключены' : 'Пополнение недоступно'],
      address: ['ПОПОЛНЕНИЕ · ПЕРЕВОД', this.addressTitle()],
      withdraw: PAYOUT_TITLE[this.payoutMode()], history: ['ИСТОРИЯ', 'Операции'],
    };
    const [kicker, title] = heading[view];
    this.$('#cashier-kicker').textContent = translateText(kicker);
    this.$('#cashier-title').textContent = translateText(title);
    const panels: Record<string, string> = { off: '#cashier-off', address: '#cashier-address', withdraw: '#cashier-withdraw', history: '#cashier-history' };
    for (const [name, selector] of Object.entries(panels)) this.$(selector).hidden = name !== view;
    this.$('#cashier-off-title').textContent = translateText(off ? 'Пополнение появится после подключения сервиса' : 'Пополнение сейчас недоступно');
    if (view === 'address') this.renderAddress();
    if (view === 'withdraw') this.renderWithdraw();
    if (view === 'history') this.renderHistory(rows);
    this.renderLost();
    this.renderFooter(view);
    this.renderMessage();
  }
  /** Why the balance got smaller, or a withdrawal stopped, without the player: a transfer the chain dropped after it was credited. */
  private renderLost() {
    const now = Date.now(), lines = (chainDeposits.snapshot?.deposits ?? []).filter(deposit => deposit.state === 'lost'
      || deposit.state === 'written_off' && now - deposit.writtenOffAt! < WRITTEN_OFF_NOTICE_MS).slice(0, 3).map(deposit => {
      const sum = `${money(deposit.units)} ${deposit.token}`;
      return deposit.state === 'lost' ? tr`Сеть больше не показывает твой перевод ${sum}. Администратор проверяет его, решение появится здесь.`
        // The same sum means nothing was won or lost on it, or the winnings stayed: the stakes are not spoken of.
        : deposit.takenUnits === deposit.units ? tr`Сеть отменила твой перевод ${sum}, деньги остались у тебя в кошельке. Эта сумма убрана с баланса. Пополни ещё раз и играй.`
          : tr`Сеть отменила твой перевод ${sum}, деньги остались у тебя в кошельке. Ставки на них не засчитаны. Пополни ещё раз и играй.`;
    });
    const box = this.$('#cashier-lost'), text = lines.join('\n');
    box.hidden = !lines.length;
    // Rebuilt only when the words change: a screen reader would read them again with every refresh.
    if (box.dataset.text === text) return;
    box.dataset.text = text;
    box.replaceChildren(...lines.map(line => { const warn = el('div', 'cashier-warn'); warn.innerHTML = ICONS.warn; warn.append(el('p', '', line)); return warn; }));
  }
  /**
   * Where the player's transfer is on the selected network: credited (the search ends soon, a press starts a new one),
   * credited while the search runs on, found but pooled or under review, searched for, not found by the last search, or no search asked for.
   * Without a credit that ended the search, the newest transfer since the press decides: a later small or doubtful one is not hidden by an earlier credit.
   */
  private addressState(network = this.chainNetwork()): AddressState {
    if (!network) return 'idle';
    const search = chainDeposits.search(network.id);
    // A paused network did not really search, so its ended search is not reported as «не найден».
    if (!search) return chainDeposits.notFound(network.id) && !network.paused ? 'missing' : 'idle';
    const newest = (chainDeposits.snapshot?.deposits ?? []).filter(deposit => deposit.network === network.id && deposit.createdAt >= search.startedAt)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    // A transfer the chain dropped is not «зачислен» any more: the notice above explains it, and the player can send another one.
    const dropped = newest?.state === 'lost' || newest?.state === 'written_off';
    if (search.found) return dropped ? 'idle' : 'credited';
    // Credited without ending the search: a pooled transfer credited with a transfer on another network,
    // or a transfer an earlier search had found. The search runs on for the next one.
    if (!newest || dropped) return 'searching';
    if (newest.state === 'checking' || newest.state === 'held' || newest.state === 'frozen') return newest.state;
    return newest.state === 'credited' ? 'received' : newest.state === 'review' ? 'review' : 'pooled';
  }
  private addressTitle() { return ADDRESS_TITLE[this.addressState()]; }
  /** How far back a search starts: about an hour before the press. */
  private lookback(minutes: number) {
    if (minutes === 60) return translateText('час');
    return minutes % 60 === 0 ? tr`${minutes / 60} ч` : tr`${minutes} мин`;
  }
  /** Day and time a search ends: it runs for 24 hours, so usually tomorrow. */
  private until(at: number) {
    const time = new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    return (this.daysAgo(at) < 0 ? translateText('завтра') + ', ' : '') + time;
  }
  /** Coins of a test network are worth nothing, and real ones sent to its address are lost: said before the address and before the form. */
  private testNote(text: string) {
    const warn = el('div', 'cashier-warn cashier-test'), body = el('p'); warn.innerHTML = ICONS.warn;
    body.append(el('strong', '', translateText('Тестовая сеть.')), ' ' + translateText(text)); warn.append(body);
    return warn;
  }
  private renderAddress() {
    const panel = this.$('#cashier-address'), network = this.chainNetwork(), networks = chainDeposits.snapshot?.networks ?? [];
    if (!network) {
      // Until the first load after opening: loading, or the cashier's error when that load failed. No address, QR or copy button.
      this.addressKey = ''; panel.replaceChildren(el('p', 'cashier-empty-line', (!chainDeposits.fresh && chainDeposits.error) || translateText('Загружаем адрес…'))); return;
    }
    const search = chainDeposits.search(network.id), min = chainDeposits.min, pooled = chainDeposits.pooled, state = this.addressState(network);
    const until = search ? this.until(search.expiresAt) : '';
    // The player learns how a big win is paid before sending money: the rule of this network, or of the first one that pays out.
    const payouts = chainPayouts.snapshot?.networks ?? [], payout = payouts.find(item => item.id === network.id) ?? payouts[0];
    const parts = payout ? this.payoutParts(payout) : '';
    // The panel is rebuilt only when what it shows changes, so a selected address survives the periodic refresh.
    const key = JSON.stringify([network.id, networks, search, state, until, String(min), String(pooled), parts]);
    if (key === this.addressKey && panel.childElementCount) return;
    this.addressKey = key;
    const picker = el('div', 'cashier-filters cashier-pick'); picker.setAttribute('role', 'group'); picker.setAttribute('aria-label', translateText('Сеть перевода'));
    for (const item of networks) {
      const button = el('button', '', item.name); button.type = 'button'; button.dataset.network = item.id;
      button.setAttribute('aria-pressed', String(item.id === network.id));
      button.onclick = () => { this.network = item.id; this.message = ''; this.render(); };
      picker.append(button);
    }
    const card = el('div', 'cashier-receipt cashier-deposit'), top = el('div', 'cashier-receipt-top'), body = el('div', 'cashier-deposit-body');
    top.append(el('span', '', tr`ТВОЙ АДРЕС В СЕТИ ${network.name.toUpperCase()}`));
    const qr = el('div', 'cashier-qr');
    try { const image = el('img'); image.src = paymentQr(network.address); image.alt = tr`QR-код адреса в сети ${network.name}`; qr.append(image); } catch { qr.hidden = true; }
    const info = el('div', 'cashier-deposit-info'), address = el('p', 'cashier-address', network.address);
    address.id = 'cashier-address-text';
    const copy = el('button', 'cashier-copy'); copy.type = 'button'; copy.innerHTML = ICONS.copy; copy.append(el('span', '', translateText('Копировать адрес')));
    copy.onclick = () => this.copyAddress(network.address, copy);
    const tokens = el('ul', 'cashier-tokens');
    for (const token of network.tokens) {
      const item = el('li');
      item.append(el('span', 'cashier-coin cashier-coin-' + token.symbol.toLowerCase(), token.symbol === 'USDT' ? '₮' : '$'), el('strong', '', token.symbol),
        el('span', 'cashier-contract', tr`контракт ${token.contract.slice(0, 6)}…${token.contract.slice(-4)}`));
      tokens.append(item);
    }
    info.append(address, copy, tokens);
    body.append(qr, info); card.append(top, body);
    // After the administrator refused a transfer the player got a new address: only it is shown, and the old one must not be used.
    const changed: HTMLElement[] = [];
    if (network.addressChangedAt) {
      const warn = el('div', 'cashier-warn cashier-address-changed'); warn.innerHTML = ICONS.warn;
      // The year only when it is not this year; the Russian «г.» would end the sentence twice.
      const when = new Date(network.addressChangedAt), year = when.getFullYear() !== new Date().getFullYear();
      const day = when.toLocaleDateString(locale, { day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}) }).replace(/\s*г\.$/, '');
      warn.append(el('p', '', tr`Адрес пополнения в сети ${network.name} изменился ${day}. Старый адрес больше не используй: переводи только на адрес выше.`));
      changed.push(warn);
    }
    const status = el('div', 'cashier-search'), mark = el('span', 'cashier-search-mark'), text = el('div', 'cashier-search-text');
    status.dataset.state = state;
    const pace = network.paused ? tr`Сеть ${network.name} на проверке: поиск продолжится, когда она закончится. Кассу можно закрыть.`
      : tr`Сначала проверяем каждые 30 секунд, потом раз в 5 минут, до ${until}. Кассу можно закрыть.`;
    if (state === 'credited') {
      status.classList.add('is-found'); mark.innerHTML = ICONS.check;
      text.append(el('strong', '', translateText('Перевод найден и зачислен')), el('p', '', translateText('Сумма уже на балансе клуба. Если отправил ещё перевод, нажми кнопку снова.')));
    } else if (state === 'received') {
      status.classList.add('is-found'); mark.innerHTML = ICONS.check;
      text.append(el('strong', '', translateText('Перевод найден и зачислен')),
        el('p', '', network.paused ? tr`Сумма уже на балансе клуба. Сеть ${network.name} на проверке: поиск продолжится, когда она закончится.`
          : tr`Сумма уже на балансе клуба. Поиск в сети ${network.name} идёт до ${until}: если отправил ещё перевод, он тоже найдётся.`));
    } else if (state === 'pooled') {
      status.classList.add('is-found'); mark.innerHTML = ICONS.check;
      text.append(el('strong', '', translateText('Перевод найден, он меньше минимума')),
        el('p', '', network.paused ? tr`Сумма копится и зачислится вместе со следующим переводом, когда наберётся ${money(String(min))} USD. Сеть ${network.name} на проверке: поиск продолжится, когда она закончится.`
          : tr`Сумма копится и зачислится вместе со следующим переводом, когда наберётся ${money(String(min))} USD. Поиск идёт до ${until}.`));
    } else if (state === 'review') {
      status.classList.add('is-wait'); mark.innerHTML = ICONS.warn;
      text.append(el('strong', '', translateText('Перевод найден и проверяется')),
        el('p', '', translateText('Его нужно проверить вручную, деньги не потеряются. Статус виден в истории.')));
    } else if (state === 'checking') {
      mark.classList.add('is-busy');
      text.append(el('strong', '', translateText('Перевод проверяется')),
        el('p', '', translateText('Касса проверяет, откуда пришли деньги. Обычно это занимает несколько минут, потом сумма зачислится. Кассу можно закрыть.')));
    } else if (state === 'held') {
      status.classList.add('is-wait'); mark.innerHTML = ICONS.warn;
      text.append(el('strong', '', translateText('Перевод на проверке у администратора')),
        el('p', '', translateText('Администратор проверит, откуда пришли деньги, и решит, зачислить ли перевод. До решения сумма не зачисляется на баланс. Статус виден в истории.')));
    } else if (state === 'frozen') {
      status.classList.add('is-wait'); mark.innerHTML = ICONS.warn;
      text.append(el('strong', '', translateText('Перевод не принят, деньги заморожены')),
        el('p', '', translateText('Администратор не принял этот перевод после проверки. Сумма не зачислена на баланс.')));
    } else if (state === 'searching') {
      mark.classList.add('is-busy');
      text.append(el('strong', '', tr`Ищем перевод в сети ${network.name}`), el('p', '', pace));
    } else if (state === 'missing') {
      status.classList.add('is-wait'); mark.innerHTML = ICONS.warn;
      text.append(el('strong', '', translateText('Перевод не найден, проверь сеть и адрес')),
        el('p', '', tr`Касса искала сутки. Проверь там, откуда отправлял: сеть ${network.name}, монету и адрес. Если перевод ушёл сюда, он зачислится при ежедневной проверке.`));
    } else {
      status.classList.add('is-idle'); mark.innerHTML = ICONS.info;
      text.append(el('strong', '', translateText('Перевёл? Нажми «Я отправил перевод»')),
        el('p', '', tr`Нажми сразу после отправки: касса будет искать перевод сутки, начиная за ${this.lookback(network.lookbackMinutes)} до нажатия. Перевод без нажатия или отправленный раньше тоже зачислится, но позже, при ежедневной проверке.`));
    }
    status.append(mark, text);
    const notes: HTMLElement[] = [];
    if (network.paused) {
      const warn = el('div', 'cashier-warn'); warn.innerHTML = ICONS.warn;
      const other = networks.some(item => item.id !== network.id && !item.paused);
      warn.append(el('p', '', other ? tr`В сети ${network.name} идёт проверка, зачисление задержится. Отправленные переводы не потеряются. Лучше выбери другую сеть.`
        : tr`В сети ${network.name} идёт проверка, зачисление задержится. Отправленные переводы не потеряются.`));
      notes.push(warn);
    }
    if (pooled > 0n) notes.push(el('p', 'cashier-note', pooled >= min ? tr`Мелкие переводы набрали минимум: ${money(String(pooled))} USD. Скоро зачислим их.`
      : tr`Копятся мелкие переводы: ${money(String(pooled))} USD. Зачислим их вместе со следующим, когда наберётся ${money(String(min))} USD.`));
    const rules = el('ul', 'cashier-bullets'), symbols = network.tokens.map(token => token.symbol).join(translateText(' или '));
    for (const line of [
      tr`Отправляй только ${symbols} в сети ${network.name}. Перевод другой монетой или в другой сети не зачислится.`,
      tr`Минимум ${money(String(min))} USD. Переводы меньше копятся и зачисляются, когда вместе наберут минимум.`,
      translateText('Переводы меньше 1 цента не зачисляются.'),
      network.tokens.length > 1 ? tr`${network.tokens.map(token => token.symbol).join(translateText(' и '))} зачисляются один к одному: на баланс поступает столько, сколько дошло на адрес.`
        : tr`${symbols} зачисляется один к одному: на баланс поступает столько, сколько дошло на адрес.`,
      ...parts ? [parts] : [],
      ...chainCreditRules(network.creditAt).map(line => translateText(line)),
      ...networks.length > 1 ? [translateText('Вывод обычно идёт в ту же сеть, из которой пришло пополнение: понадобится адрес своего кошелька в ней.')] : [],
      translateText('Адрес закреплён за твоим аккаунтом: на него можно переводить много раз. Если адрес сменится, касса предупредит здесь.'),
    ]) rules.append(el('li', '', line));
    panel.replaceChildren(...(networks.length > 1 ? [picker] : []), ...(network.test ? [this.testNote('Монеты здесь ничего не стоят. Настоящие деньги на этот адрес не отправляй: они потеряются.')] : []), card, ...changed, status, ...notes, rules);
  }
  private copyAddress(address: string, button: HTMLButtonElement) {
    const label = button.querySelector('span')!;
    const done = (copied: boolean) => {
      label.textContent = translateText(copied ? 'Адрес скопирован' : 'Выдели адрес и скопируй вручную');
      clearTimeout(this.copied);
      this.copied = setTimeout(() => { if (button.isConnected) label.textContent = translateText('Копировать адрес'); }, 2500);
    };
    if (!navigator.clipboard?.writeText) { done(false); return; }
    navigator.clipboard.writeText(address).then(() => done(true), () => done(false));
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
        mark.innerHTML = row.kind === 'deposit' ? ICONS.down : ICONS.up;
        text.append(el('strong', '', row.title), el('span', '', row.detail));
        side.append(el('strong', '', `${row.sign}${money(row.units)}`), el('span', 'cashier-pill tone-' + row.tone, row.status));
        li.append(mark, text, side); ul.append(li);
      }
      nodes.push(el('h4', 'cashier-group', title), ul);
    }
    list.replaceChildren(...nodes);
  }
  private renderFooter(view: string) {
    const next = this.$<HTMLButtonElement>('#cashier-next');
    const payout = view === 'withdraw' ? this.payoutMode() : undefined, payoutStep = payout === 'form' || payout === 'confirm' || payout === 'pending';
    this.$('#cashier-footer').hidden = view !== 'address' && !payoutStep;
    const network = view === 'address' ? this.chainNetwork() : undefined, state = network ? this.addressState(network) : 'idle';
    this.$('#cashier-to-history').hidden = !network || !['credited', 'received', 'pooled', 'review', 'checking', 'held', 'frozen'].includes(state);
    const back = this.$<HTMLButtonElement>('#cashier-back'), discard = this.$<HTMLButtonElement>('#cashier-discard');
    back.hidden = payout !== 'confirm'; back.disabled = this.working || chainPayouts.busy;
    discard.hidden = payout !== 'pending' || !chainPayouts.pending; discard.disabled = this.working || !chainPayouts.discardable;
    // «Продолжить» and «Подтвердить вывод» are two buttons: the confirmation never takes a click or a key meant for the form.
    const sending = payout === 'confirm' || payout === 'pending', confirm = this.$<HTMLButtonElement>('#cashier-confirm');
    next.hidden = sending || (!network && !payoutStep); next.disabled = this.working || chainDeposits.busy || chainPayouts.busy || !!chainPayouts.cancelling;
    confirm.hidden = !sending;
    confirm.disabled = this.working || chainPayouts.busy || !!chainPayouts.cancelling || (payout === 'confirm' && Date.now() < this.confirmAt)
      || (payout === 'confirm' && this.needsCode() && !CODE.test(this.code));
    this.$('#cashier-confirm-text').textContent = translateText(chainPayouts.busy && !chainPayouts.voiding ? 'Отправляем…'
      : payout === 'confirm' ? 'Подтвердить вывод' : 'Отправить ещё раз');
    this.$('#cashier-next-text').textContent = translateText(payout === 'form' ? 'Продолжить'
      : chainDeposits.busy ? 'Проверяем…' : state === 'credited' ? 'Я отправил ещё перевод'
        : state === 'idle' || state === 'missing' ? 'Я отправил перевод' : 'Проверить ещё раз');
  }
  private renderMessage() {
    // The gateway error belongs to the address screen; where top-up is closed the panel already says so.
    const view = this.view(), deposit = view === 'address' && chainDeposits.fresh ? chainDeposits.error : '';
    // The cashier's answer to a payout request or cancel, as it came; a list that did not load is said by the panel itself until it loads once.
    const payout = view === 'withdraw' ? chainPayouts.error || (chainPayouts.snapshot ? chainPayouts.loadError : '') : '';
    this.$('#crypto-wallet-message').textContent = serverText(this.message) || deposit || payout || serverText(cryptoWallet.error);
  }
  /** What the withdraw tab shows now. A request on its first send keeps the confirmation step; one whose answer was lost asks to be sent again. */
  private payoutMode(): PayoutMode {
    const pending = chainPayouts.pending;
    if (pending && pending.id !== this.firstSend) return 'pending';
    if (pending) return 'confirm';
    if (!chainPayouts.snapshot) return chainPayouts.loadError ? 'error' : 'loading';
    if (!chainPayouts.enabled) return 'off';
    return this.step === 'confirm' && this.request ? 'confirm' : this.payoutNetwork() ? 'form' : 'away';
  }
  /** The networks the form offers: without the ones this player's money does not go out by now, unless its own pay no sum this small. */
  private payoutNetworks() { return [...this.smallPayoutNetworks(), ...this.ownPayoutNetworks()]; }
  private ownPayoutNetworks() { return (chainPayouts.snapshot?.networks ?? []).filter(item => item.offered !== false); }
  /** The whole balance is under the least that every offered network pays: the others that do pay it, which the server allows then. */
  private smallPayoutNetworks() {
    const own = this.ownPayoutNetworks(), balance = this.balance();
    if (!own.length || balance === null || own.some(item => balance >= BigInt(item.minUnits))) return [];
    return (chainPayouts.snapshot?.networks ?? []).filter(item => item.offered === false && balance >= BigInt(item.minUnits));
  }
  /**
   * The network of the form: the first one until the player chooses or types. From then on only that one: an address typed for one network
   * may lose the money in another, so a network that is gone for now is said (payoutMode 'away') and never replaced by itself.
   */
  private payoutNetwork(): ChainPayoutNetworkView | undefined {
    const networks = this.payoutNetworks();
    return this.draft.network ? networks.find(item => item.id === this.draft.network) : networks[0];
  }
  private payoutToken(network?: ChainPayoutNetworkView): 'USDC' | 'USDT' | undefined {
    if (!network) return undefined;
    return this.draft.token && network.tokens.includes(this.draft.token) ? this.draft.token : network.tokens[0];
  }
  /**
   * Dollars as typed, at most six decimals, in ledger units; null when it is not such an amount. Spaces group thousands. In Russian the
   * decimal mark is a comma or a point; in English a point, and commas only group thousands (1,000.50): «1,5» is not taken for 1.5 or 15.
   */
  private amountUnits(text: string): string | null {
    let value = text.replace(/\s/g, '');
    if (language !== 'en') value = value.replace(',', '.');
    else if (value.includes(',')) {
      if (!/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(value)) return null;
      value = value.replace(/,/g, '');
    }
    if (!/^\d{1,9}(\.\d{0,6})?$/.test(value)) return null;
    const [whole, fraction = ''] = value.split('.');
    return String(BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0')));
  }
  /** An amount for the input: no grouping, the decimal mark of the language, two decimals at least. */
  private amountText(units: bigint) {
    const fraction = (units % 1000000n).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
    return (units / 1000000n).toString() + (language === 'en' ? '.' : ',') + fraction;
  }
  /** The available balance; null while the wallet has not loaded for this account. */
  private balance(): bigint | null {
    const wallet = this.shownWallet();
    return wallet?.state === 'enabled' ? BigInt(wallet.balanceUnits) : wallet ? 0n : null;
  }
  /** Everything the player may withdraw now on the network: the balance, within one request's maximum and what is left of the 24 hours. */
  private allAvailable(network: ChainPayoutNetworkView, balance: bigint) {
    return [balance, BigInt(network.maxUnits), BigInt(network.leftUnits)].reduce((a, b) => a < b ? a : b);
  }
  /** How an amount over the limits of 24 hours is paid, in the limits of now; empty when the network cannot tell (payoutDayUnits). */
  private payoutParts(network: ChainPayoutNetworkView) {
    const units = payoutDayUnits(network);
    if (units === null) return '';
    const least = money(network.minUnits), day = money(String(units)), four = money(String(units * 4n));
    return network.dailyWithdrawals === 1
      ? tr`Вывод в сети ${network.name}: один раз в 24 часа, сейчас от ${least} до ${day} USD. Большую сумму получишь частями: например, ${four} USD это минимум 4 дня по ${day} USD.`
      : tr`Вывод в сети ${network.name}: сейчас от ${least} USD, до ${day} USD за 24 часа. Большую сумму получишь частями: например, ${four} USD это минимум 4 дня по ${day} USD.`;
  }
  /** The typed amount would leave a rest too small to withdraw: what to ask for instead. Advice only, the player may still go on. */
  private payoutRest(network: ChainPayoutNetworkView, units: string | null): string {
    const balance = this.balance(), rest = units === null || balance === null ? null : payoutLeftover(network, balance, BigInt(units));
    if (!rest) return '';
    const said = tr`После вывода на балансе останется ${money(String(rest.restUnits))} USD, это меньше минимума для вывода ${money(network.minUnits)} USD.`;
    return said + ' ' + (rest.advise === 'wait' ? tr`Забрать остаток можно будет, когда на балансе снова наберётся ${money(network.minUnits)} USD.`
      : rest.advise === 'all' ? tr`Чтобы забрать всё, выведи сразу ${money(String(rest.units))} USD.`
        : tr`Чтобы забрать всё, выведи сейчас ${money(String(rest.units))} USD, а остальное следующим выводом.`);
  }
  /** The checks the server makes on a request, with its own texts; the server checks again and has the last word. */
  private payoutProblem(network: ChainPayoutNetworkView, address: string, units: string | null): string {
    if (network.withdrawalsLeft === 0) return translateText('Достигнуто максимальное количество выводов за 24 часа.');
    if (network.withdrawalsLeft !== undefined && network.leftUnits === '0') return translateText('Вывод в этой сети сейчас недоступен.');
    const fault = chainAddressFault(network.id, address.trim());
    if (fault) return translateText(fault);
    if (units === null || units === '0') return translateText('Укажи сумму вывода в долларах, например 25,50.');
    const amount = BigInt(units), balance = this.balance();
    if (amount < BigInt(network.minUnits)) return tr`Минимальная сумма вывода ${money(network.minUnits)} USD.`;
    if (amount > BigInt(network.maxUnits)) return tr`Максимальная сумма одного вывода ${money(network.maxUnits)} USD.`;
    if (amount > BigInt(network.leftUnits)) return tr`Превышен суточный лимит вывода в этой сети. Сейчас можно вывести до ${money(network.leftUnits)} USD.`;
    if (balance === null) return translateText('Баланс ещё не загрузился. Попробуй через несколько секунд.');
    if (amount > balance) return translateText('Недостаточно денег на доступном балансе.');
    return '';
  }
  /** A request without an answer that the list now shows was accepted: the tab says so once. */
  private notePending() {
    const pending = chainPayouts.pending?.id ?? '';
    // A void that found the payout says so itself (discardPayout).
    if (this.lastPending && !pending && !chainPayouts.voiding && chainPayouts.snapshot?.payouts.some(payout => payout.id === this.lastPending)) this.accepted(this.lastPending);
    this.lastPending = pending;
  }
  private renderWithdraw() {
    const body = this.$('#cashier-withdraw-body'), mode = this.payoutMode(), network = this.payoutNetwork(), token = this.payoutToken(network);
    const networks = this.payoutNetworks(), pending = chainPayouts.pending;
    // The form is rebuilt only when its choices change, so typing, focus and a selected address survive refreshes.
    const key = JSON.stringify([mode, mode === 'pending' || mode === 'confirm' ? [pending, this.request, this.needsCode()] : null,
      mode === 'form' ? [networks.map(item => [item.id, item.name, item.tokens]), chainPayouts.snapshot?.networks.length, network?.id, network?.manualApproval, token] : null,
      mode === 'error' ? chainPayouts.loadError : mode === 'away' ? [this.payoutElsewhere(), networks.map(item => [item.id, item.name])] : null, mode === 'off' ? !!chainPayouts.snapshot?.payouts.length : null]);
    if (key !== this.withdrawKey || !body.childElementCount) {
      this.withdrawKey = key;
      body.replaceChildren(...mode === 'form' ? this.payoutForm(network!, token!, networks)
        : mode === 'confirm' || mode === 'pending' ? this.payoutConfirm(mode) : this.payoutClosed(mode));
      if (this.needsCode()) this.dialog.querySelector<HTMLElement>('#cashier-code')?.focus();
    }
    if (this.needsCode()) this.updateCode();
    if (mode === 'form') this.updatePayoutForm(network!, token!);
    if (mode === 'pending') this.updatePending();
    this.renderPayoutList(mode === 'confirm' || mode === 'loading' || mode === 'error' ? [] : chainPayouts.snapshot?.payouts ?? []);
  }
  /** The network of the form answers, but this player's money goes out by another one: waiting would not help. */
  private payoutElsewhere() { return chainPayouts.network(this.draft.network)?.offered === false; }
  private payoutClosed(mode: PayoutMode): HTMLElement[] {
    if (mode === 'loading') return [el('p', 'cashier-empty-line', translateText('Загружаем вывод…'))];
    const box = el('div', 'cashier-empty'), mark = el('span', 'cashier-empty-icon');
    mark.innerHTML = ICONS.lock;
    if (mode === 'error') {
      const again = el('button', 'cashier-ghost', translateText('Проверить ещё раз')); again.type = 'button';
      again.onclick = () => { void chainPayouts.refresh(); };
      box.append(mark, el('strong', '', translateText('Вывод не загрузился')), el('p', '', chainPayouts.loadError), again);
      return [box];
    }
    if (mode === 'away') {
      const others = this.payoutNetworks(), pick = el('div', 'cashier-filters cashier-pick');
      pick.setAttribute('role', 'group'); pick.setAttribute('aria-label', translateText('Сеть вывода')); pick.dataset.payoutPick = 'network';
      for (const item of others) {
        const button = el('button', '', item.name); button.type = 'button';
        button.onclick = () => { this.draft.network = item.id; this.message = ''; chainPayouts.clearError(); this.render(); };
        pick.append(button);
      }
      const again = el('button', 'cashier-ghost', translateText('Проверить ещё раз')); again.type = 'button';
      again.onclick = () => { void chainPayouts.refresh(); };
      if (others.length && this.payoutElsewhere()) {
        box.append(mark, el('strong', '', translateText('Вывод идёт в другую сеть')), el('p', '', tr`Пополнение пришло из сети ${others.map(item => item.name).join(', ')}, поэтому вывод идёт туда же. Выбери её и укажи адрес своего кошелька в ней.`), pick);
        return [box];
      }
      box.append(mark, el('strong', '', translateText(others.length ? 'Выбранная сеть сейчас недоступна' : 'Сеть сейчас не отвечает')),
        el('p', '', translateText(others.length ? 'Подожди минуту или выбери другую сеть. Если меняешь сеть, проверь, что адрес получателя работает и в ней.'
          : 'Вывод идёт в ту сеть, из которой пришло пополнение, а она сейчас не отвечает. Деньги остаются на балансе клуба. Попробуй через минуту.')),
        ...others.length ? [pick] : [], again);
      return [box];
    }
    box.append(mark, el('strong', '', translateText('Вывод сейчас недоступен')),
      el('p', '', translateText('Сейчас ни одна сеть не принимает заявки на вывод для твоего аккаунта. Деньги остаются на балансе клуба.')));
    if (chainPayouts.snapshot?.payouts.length) box.append(el('p', '', translateText('Начатые выводы ниже продолжаются.')));
    return [box];
  }
  private payoutForm(network: ChainPayoutNetworkView, token: 'USDC' | 'USDT', networks: ChainPayoutNetworkView[]): HTMLElement[] {
    const field = (label: string, control: HTMLElement, id = '') => {
      const box = el('div', 'cashier-field'), caption = el(id ? 'label' : 'span', 'cashier-field-label', translateText(label));
      if (id) (caption as HTMLLabelElement).htmlFor = id;
      box.append(caption, control); return box;
    };
    const choose = (name: string, items: { value: string; text: string; coin?: boolean }[], selected: string, pick: (value: string) => void) => {
      const group = el('div', 'cashier-filters cashier-pick'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', translateText(name));
      for (const item of items) {
        const button = el('button'); button.type = 'button'; button.setAttribute('aria-pressed', String(item.value === selected));
        if (item.coin) button.append(el('span', 'cashier-coin cashier-coin-' + item.value.toLowerCase(), item.value === 'USDT' ? '₮' : '$'));
        button.append(el('span', '', item.text));
        button.onclick = () => { pick(item.value); this.message = ''; chainPayouts.clearError(); this.render(); };
        group.append(button);
      }
      return group;
    };
    const networkPick = choose('Сеть вывода', networks.map(item => ({ value: item.id, text: item.name })), network.id, value => { this.draft.network = value; });
    networkPick.dataset.payoutPick = 'network';
    const tokenPick = choose('Монета вывода', network.tokens.map(symbol => ({ value: symbol, text: symbol, coin: true })), token, value => { this.draft.token = value as 'USDC' | 'USDT'; });
    tokenPick.dataset.payoutPick = 'token';
    const typed = () => { this.draft.network ||= network.id; if (this.message) { this.message = ''; this.renderMessage(); } chainPayouts.clearError(); };
    const address = el('input', 'cashier-input cashier-input-address');
    Object.assign(address, { id: 'cashier-payout-address', type: 'text', autocomplete: 'off', spellcheck: false, maxLength: 64, value: this.draft.address, placeholder: chainAddressSample(network.id) });
    address.setAttribute('autocapitalize', 'off');
    address.oninput = () => { this.draft.address = address.value; this.ownAddress = true; typed(); this.offerSender(network); };
    const paste = el('button', 'cashier-ghost cashier-mini'); paste.type = 'button'; paste.innerHTML = ICONS.paste; paste.append(el('span', '', translateText('Вставить')));
    paste.onclick = () => { void this.pasteAddress(address); };
    const addressRow = el('div', 'cashier-input-row'); addressRow.append(address, paste);
    const sender = el('p', 'cashier-note', translateText('Подставлен кошелёк, с которого приходили пополнения. Проверь, что он твой. Если пополнял с биржи, впиши свой личный адрес: деньги, отправленные на общий кошелёк биржи, могут потеряться.'));
    sender.id = 'cashier-payout-sender'; sender.hidden = true;
    const amount = el('input', 'cashier-input cashier-input-amount');
    Object.assign(amount, { id: 'cashier-payout-amount', type: 'text', inputMode: 'decimal', autocomplete: 'off', maxLength: 20, value: this.draft.amount,
      placeholder: language === 'en' ? '0.00' : '0,00' });
    amount.oninput = () => { this.draft.amount = amount.value; typed(); this.updatePayoutForm(this.payoutNetwork() ?? network, token); };
    const all = el('button', 'cashier-ghost cashier-mini', translateText('Всё доступное')); all.type = 'button'; all.id = 'cashier-payout-all';
    all.onclick = () => {
      const network = this.payoutNetwork(), balance = this.balance(); if (!network) return;
      if (balance === null) { this.message = translateText('Баланс ещё не загрузился. Попробуй через несколько секунд.'); this.renderMessage(); return; }
      amount.value = this.draft.amount = this.amountText(this.allAvailable(network, balance)); typed(); this.updatePayoutForm(network, this.payoutToken(network)!);
    };
    const amountRow = el('div', 'cashier-input-row cashier-amount-row'); amountRow.append(amount, el('span', 'cashier-input-unit', 'USD'), all);
    const rest = el('div', 'cashier-warn'); rest.id = 'cashier-payout-rest'; rest.hidden = true; rest.setAttribute('role', 'status');
    rest.innerHTML = ICONS.warn; rest.append(el('p'));
    const limits = el('ul', 'cashier-limits'); limits.id = 'cashier-payout-limits';
    const parts = el('p', 'cashier-note'); parts.id = 'cashier-payout-parts';
    const sum = el('div', 'cashier-payout-sum'); sum.id = 'cashier-payout-sum';
    const warn = el('div', 'cashier-warn'); warn.innerHTML = ICONS.warn;
    warn.append(el('p', '', tr`Адрес должен быть в сети ${network.name}. Если отправить на адрес в другой сети, перевод не дойдёт и деньги потеряются.`));
    const rules = el('ul', 'cashier-bullets');
    for (const line of [
      tr`${token} выводится один к одному: сколько долларов спишется с баланса, столько ${token} придёт на адрес.`,
      translateText('Сумма уходит в резерв сразу после заявки. Пока перевод не отправлен, вывод можно отменить, и деньги вернутся на баланс.'),
      ...this.smallPayoutNetworks().length ? [translateText('На балансе меньше, чем выводит сеть, из которой пришло пополнение, поэтому можно вывести через другую.')]
        : networks.length < (chainPayouts.snapshot?.networks.length ?? 0) ? [tr`Вывод идёт в сеть, из которой пришло пополнение: ${networks.map(item => item.name).join(', ')}.`] : [],
      network.manualApproval ? translateText('Каждую заявку на вывод проверяет администратор.')
        : translateText('Некоторые выводы казино проверяет вручную, тогда вывод занимает больше времени.'),
    ]) rules.append(el('li', '', line));
    return [
      ...network.test ? [this.testNote('Выводятся тестовые монеты, они ничего не стоят.')] : [],
      ...networks.length > 1 ? [field('Сеть вывода', networkPick)] : [], field('Монета вывода', tokenPick),
      field('Адрес получателя', addressRow, address.id), sender, field('Сумма, USD', amountRow, amount.id), rest, limits, parts, sum, warn, rules,
    ];
  }
  /** Puts the wallet of the player's deposits on this network into an address field the player has not touched, with a note about it. */
  private offerSender(network: ChainPayoutNetworkView) {
    const input = this.dialog.querySelector<HTMLInputElement>('#cashier-payout-address'), note = this.dialog.querySelector<HTMLElement>('#cashier-payout-sender');
    if (!input || !note) return;
    if (!this.ownAddress) {
      this.draft.address = network.depositSender ?? '';
      if (input.value !== this.draft.address) input.value = this.draft.address;
    }
    note.hidden = this.ownAddress || !this.draft.address;
  }
  /** Limits, the balance and what arrives at the address follow the typed amount without rebuilding the form. */
  private updatePayoutForm(network: ChainPayoutNetworkView, token: 'USDC' | 'USDT') {
    const limits = this.dialog.querySelector('#cashier-payout-limits'), sum = this.dialog.querySelector('#cashier-payout-sum');
    if (!limits || !sum) return;
    this.offerSender(network);
    const item = (title: string, value: string) => { const li = el('li'); li.append(el('span', '', title), el('strong', '', value)); return li; };
    limits.replaceChildren(
      item(translateText('За один вывод'), BigInt(network.maxUnits) < BigInt(network.minUnits)
        ? translateText('Вывод сейчас недоступен') : tr`от ${money(network.minUnits)} до ${money(network.maxUnits)} USD`),
      ...network.withdrawalsLeft === undefined ? [] : [item(translateText('Осталось выводов за 24 часа'), String(network.withdrawalsLeft))],
      item(tr`Осталось на 24 часа в сети ${network.name}`, tr`${money(network.leftUnits)} из ${money(network.dailyUnits)} USD`),
      item(translateText('Доступно на балансе'), this.balance() === null ? translateText(cryptoWallet.error ? 'не загрузился' : 'загружается…') : `${money(String(this.balance()))} USD`));
    const parts = this.dialog.querySelector<HTMLElement>('#cashier-payout-parts');
    if (parts) { parts.textContent = this.payoutParts(network); parts.hidden = !parts.textContent; }
    const units = this.amountUnits(this.draft.amount);
    const rest = this.dialog.querySelector<HTMLElement>('#cashier-payout-rest'), said = this.payoutRest(network, units);
    if (rest) { rest.hidden = !said; const line = rest.querySelector('p')!; if (line.textContent !== said) line.textContent = said; }
    const arrive = el('div', 'cashier-payout-arrive');
    arrive.append(el('span', '', translateText('Придёт на адрес')), el('strong', '', `${money(units ?? '0')} ${token}`));
    sum.replaceChildren(arrive, el('span', 'cashier-free', translateText('Без комиссии')));
  }
  /** The confirmation step shows exactly the request that will be sent; a request without an answer is shown as it was sent. */
  private payoutConfirm(mode: 'confirm' | 'pending'): HTMLElement[] {
    const request = (chainPayouts.pending ?? this.request)!;
    const draft = { network: request.network, token: request.token, address: request.address, units: request.amountUnits };
    const name = chainPayouts.network(draft.network)?.name ?? chainPayouts.snapshot?.payouts.find(payout => payout.network === draft.network)?.networkName ?? draft.network;
    const card = el('div', 'cashier-receipt cashier-confirm'), top = el('div', 'cashier-receipt-top');
    // The focus moves here when the confirmation opens, so Enter held on «Продолжить» does not press «Подтвердить вывод».
    card.tabIndex = -1; card.setAttribute('aria-label', translateText('Проверь заявку'));
    top.append(el('span', '', translateText('ЗАЯВКА НА ВЫВОД')));
    const list = el('dl', 'cashier-confirm-list');
    const row = (title: string, value: string | HTMLElement, wide = false) => {
      const line = el('div', wide ? 'is-wide' : ''), dd = el('dd');
      dd.append(value); line.append(el('dt', '', translateText(title)), dd); list.append(line);
    };
    row('Сеть', name); row('Монета', draft.token);
    const address = el('p', 'cashier-address cashier-address-groups'); address.id = 'cashier-confirm-address';
    address.title = draft.address;
    for (const part of [draft.address.slice(0, 2), ...draft.address.slice(2).match(/.{1,4}/g) ?? []]) address.append(el('span', '', part));
    row('Адрес получателя', address, true);
    row('Спишется с баланса', `${money(draft.units)} USD`); row('Придёт на адрес', `${money(draft.units)} ${draft.token}`); row('Комиссия', translateText('Без комиссии'));
    card.append(top, list);
    const warn = el('div', 'cashier-warn'); warn.innerHTML = ICONS.warn;
    warn.append(el('p', '', tr`Сверь адрес по группам символов с адресом в своём кошельке. Адрес должен быть в сети ${name}: перевод в другую сеть не дойдёт, и деньги потеряются.`));
    const nodes: HTMLElement[] = [card, warn];
    if (mode === 'pending') {
      const status = el('div', 'cashier-search is-wait'), mark = el('span', 'cashier-search-mark'), text = el('div', 'cashier-search-text');
      status.id = 'cashier-payout-pending';
      status.append(mark, text); nodes.unshift(status);
    } else if (this.needsCode()) nodes.push(this.codeStep());
    else nodes.push(el('p', 'cashier-note', translateText('После подтверждения сумма уйдёт в резерв. Пока перевод не отправлен, вывод можно отменить.')));
    return nodes;
  }
  /** The field for the code from the letter, below the card of a request to a new wallet. */
  private codeStep() {
    const box = el('div', 'cashier-field cashier-code'), label = el('label', 'cashier-field-label', translateText('Код из письма'));
    label.htmlFor = 'cashier-code';
    const input = el('input', 'cashier-input cashier-input-amount');
    Object.assign(input, { id: 'cashier-code', type: 'text', inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 6, placeholder: '000000', value: this.code });
    input.setAttribute('aria-describedby', 'cashier-code-note');
    input.oninput = () => {
      this.code = input.value = input.value.replace(/\D/g, '');
      if (this.message) this.message = '';
      chainPayouts.clearError(); this.render();
    };
    input.onkeydown = event => { if (event.key === 'Enter' && !event.repeat) { event.preventDefault(); this.confirmPayout(); } };
    const again = el('button', 'cashier-ghost cashier-mini'); again.type = 'button'; again.id = 'cashier-code-again';
    again.onclick = () => { if (this.request) void chainPayouts.sendLetter(this.request); };
    const row = el('div', 'cashier-input-row'); row.append(input, again);
    const note = el('p', 'cashier-note'); note.id = 'cashier-code-note';
    box.append(label, row, note);
    return box;
  }
  private updateCode() {
    clearTimeout(this.codeTimer);
    const letter = chainPayouts.letter, input = this.dialog.querySelector<HTMLInputElement>('#cashier-code'), again = this.dialog.querySelector<HTMLButtonElement>('#cashier-code-again');
    if (!letter || !input || !again) return;
    if (input.value !== this.code) input.value = this.code;
    input.readOnly = chainPayouts.busy;
    const left = Math.max(0, Math.ceil((letter.resendAt - Date.now()) / 1000));
    again.disabled = chainPayouts.busy || left > 0;
    again.textContent = left > 0 ? tr`Новый код через ${`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}` : translateText('Запросить новый код');
    this.dialog.querySelector('#cashier-code-note')!.textContent = translateText(letter.challenge
      ? 'На этот кошелёк ты ещё не выводил. Мы отправили код на почту твоего аккаунта, он действует 10 минут. Никому его не сообщай.'
      : 'На этот кошелёк ты ещё не выводил, поэтому нужен код из письма. Письмо не ушло: запроси новый код.');
    if (left > 0) this.codeTimer = setTimeout(() => this.updateCode(), 1000);
  }
  /** The state of a request without an answer: being sent again, or waiting for the player to send it again. */
  private updatePending() {
    const status = this.dialog.querySelector('#cashier-payout-pending');
    if (!status) return;
    const mark = status.querySelector('.cashier-search-mark')!, text = status.querySelector('.cashier-search-text')!;
    mark.className = 'cashier-search-mark' + (chainPayouts.busy ? ' is-busy' : ''); mark.innerHTML = chainPayouts.busy ? '' : ICONS.warn;
    const sent = chainPayouts.sentAt ? tr`Последняя отправка: ${this.moment(chainPayouts.sentAt)}.` : '';
    text.replaceChildren(el('strong', '', translateText(chainPayouts.voiding ? 'Отменяем заявку' : chainPayouts.busy ? 'Отправляем заявку ещё раз' : 'Ответ кассы не получен')),
      el('p', '', translateText('Отправь заявку ещё раз: у неё тот же номер, поэтому второго вывода не будет. Если заявка уже дошла, она появится в списке выводов.')),
      el('p', '', translateText('«Не отправлять заявку» отменит её в кассе: даже если она ещё в пути, вывода по ней не будет. Если касса уже создала вывод, он появится в списке ниже.')
        + (sent ? ' ' + sent : '')));
  }
  /** The player's payouts on the withdraw tab: every open one and the last few that ended. */
  private renderPayoutList(payouts: ChainPayoutView[]) {
    const container = this.$('#cashier-payout-list');
    const open = payouts.filter(payout => OPEN_PAYOUT_STATES.includes(payout.state));
    const shown = [...open, ...payouts.filter(payout => !OPEN_PAYOUT_STATES.includes(payout.state)).slice(0, 3)].sort((a, b) => b.createdAt - a.createdAt);
    const busy = this.working || chainPayouts.busy || chainPayouts.cancelling;
    // Rebuilt only when it changes, so a press on «Отменить вывод» is not lost to a refresh.
    const key = JSON.stringify([shown, busy, chainPayouts.cancelling, language]);
    if (key === this.payoutListKey && (container.childElementCount || !shown.length)) return;
    this.payoutListKey = key;
    if (!shown.length) { container.replaceChildren(); return; }
    const list = el('ul', 'cashier-rows cashier-payouts');
    for (const payout of shown) {
      const [label, tone] = PAYOUT_STATUS[payout.state];
      const item = el('li', 'cashier-row cashier-payout'), mark = el('span', 'cashier-row-icon'), text = el('div', 'cashier-row-text'), side = el('div', 'cashier-row-side');
      item.dataset.payout = payout.id; mark.innerHTML = ICONS.up;
      text.append(el('strong', '', `${money(payout.units)} ${payout.token} · ${payout.networkName}`), el('span', '', serverText(payout.text, CHAIN_PAYOUT_TEXT[payout.state])),
        el('span', '', tr`на ${shortAddress(payout.address)} · ${this.moment(payout.createdAt)}`));
      if (payout.txHash) {
        const hash = shownHash(payout.network, payout.txHash), tx = el('span', 'cashier-tx', tr`Транзакция ${hash.slice(0, 10)}…${hash.slice(-6)}`); tx.title = hash; text.append(tx);
      }
      side.append(el('strong', '', `${RETURNED.includes(payout.state) ? '' : '−'}${money(payout.units)}`), el('span', 'cashier-pill tone-' + tone, translateText(label)));
      if (payout.cancellable) {
        const cancel = el('button', 'cashier-cancel', translateText(chainPayouts.cancelling === payout.id ? 'Отменяем…' : 'Отменить вывод'));
        cancel.type = 'button'; cancel.disabled = !!busy;
        cancel.onclick = () => this.cancelPayout(payout.id);
        side.append(cancel);
      }
      item.append(mark, text, side); list.append(item);
    }
    container.replaceChildren(el('h4', 'cashier-group', translateText('ТВОИ ВЫВОДЫ')), list);
  }
  private cancelPayout(id: string) {
    void this.run(async () => {
      if (await chainPayouts.cancel(id)) { this.message = translateText('Вывод отменён, деньги вернулись на баланс.'); void this.reloadWallet(); }
    });
  }
  /** Pastes the address from the clipboard. A paste that answers after the player left the form changes nothing: the request may already be fixed. */
  private async pasteAddress(input: HTMLInputElement) {
    const current = () => input.isConnected && this.view() === 'withdraw' && this.payoutMode() === 'form';
    let text = '';
    try { text = (await navigator.clipboard.readText()).trim(); } catch { /* Said below. */ }
    if (!current()) return;
    if (text) {
      input.value = this.draft.address = text.slice(0, 64); this.ownAddress = true; this.message = ''; chainPayouts.clearError();
      const network = this.payoutNetwork(); if (network) { this.draft.network = network.id; this.offerSender(network); }
    }
    else this.message = translateText('Браузер не дал прочитать буфер обмена. Вставь адрес вручную.');
    this.renderMessage();
  }
  /** Day and time of a payout: today, yesterday or the date. */
  private moment(at: number) {
    const days = this.daysAgo(at), time = new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    return (days === 0 ? translateText('сегодня') : days === 1 ? translateText('вчера') : new Date(at).toLocaleDateString(locale, { day: 'numeric', month: 'long' })) + ', ' + time;
  }
}
