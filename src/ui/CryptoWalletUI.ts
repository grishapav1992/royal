import { t as translateText, tr, locale, language } from '../i18n/index';
import type { RoomScene } from '../game/RoomScene';
import { cryptoWallet } from '../wallet/CryptoClient';
import { chainDeposits, type ChainDepositState, type ChainNetworkView } from '../wallet/ChainClient';
import { paymentQr } from '../wallet/paymentQr';
import type { CryptoOperation } from '../shared/cryptoWallet';
import { formatNileUnits } from '../shared/nileWallet';
import '../i18n/paymentMethodsEn';
import '../i18n/cashierEn';
import '../cashier.css';

type Tab = 'deposit' | 'withdraw' | 'history';
type AddressState = 'idle' | 'searching' | 'credited' | 'received' | 'pooled' | 'review' | 'missing';
type Filter = 'all' | 'deposit' | 'withdrawal';
type Tone = 'wait' | 'ok' | 'bad';
type Row = { id: string; kind: 'deposit' | 'withdrawal'; title: string; detail: string; units: string; sign: string; status: string; tone: Tone; active: boolean; createdAt: number };

const icon = (path: string) => `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICONS = {
  down: icon('<path d="M12 4v15M6 13l6 6 6-6"/>'), up: icon('<path d="M12 20V5M6 11l6-6 6 6"/>'),
  list: icon('<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>'), lock: icon('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  check: icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  flask: icon('<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3"/>'), info: icon('<circle cx="12" cy="12" r="8"/><path d="M12 11v5M12 8h.01"/>'),
  copy: icon('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>'), warn: icon('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>'),
  next: icon('<path d="M9 5l7 7-7 7"/>'),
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
};
const ADDRESS_TITLE: Record<AddressState, string> = {
  idle: 'Адрес для пополнения', searching: 'Ищем перевод', credited: 'Перевод зачислен', received: 'Перевод зачислен', pooled: 'Перевод найден', review: 'Перевод найден',
  missing: 'Перевод не найден',
};

/** Two decimals at least, the stored precision when it is finer. */
function money(units: string) {
  const text = formatNileUnits(units), separator = language === 'en' ? '.' : ',';
  const [whole, fraction = ''] = text.split(separator);
  return whole + separator + fraction.padEnd(2, '0');
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag); if (className) node.className = className; if (text) node.textContent = text; return node;
}
/** «Касса клуба»: the money balance and transfers to the player's own deposit address. NOWPayments and Telegram Stars are not offered here. */
export class CryptoWalletUI {
  private button = document.createElement('button'); private dialog = document.createElement('dialog');
  private tab: Tab = 'deposit'; private filter: Filter = 'all'; private message = ''; private working = false;
  private network = ''; private addressKey = ''; private copied?: ReturnType<typeof setTimeout>;
  private poll?: ReturnType<typeof setInterval>;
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
      <nav class="cashier-nav" aria-label="Разделы кассы"><button type="button" data-tab="deposit">${ICONS.down}<span>Пополнить</span></button><button type="button" data-tab="withdraw">${ICONS.up}<span>Вывести</span></button><button type="button" data-tab="history">${ICONS.list}<span>История</span><b class="cashier-badge" id="cashier-badge" hidden></b></button></nav>
      <button type="button" class="cashier-test-link" id="cashier-test-balance">${ICONS.flask}<span>Тестовый баланс</span>${ICONS.next}</button>
    </aside><section class="cashier-main">
      <div class="cashier-head"><div><span class="cashier-label" id="cashier-kicker"></span><h3 id="cashier-title"></h3></div><button type="button" class="cashier-close" id="crypto-wallet-close" aria-label="Закрыть кассу">×</button></div>
      <div class="cashier-body">
        <div class="cashier-panel" id="cashier-address" hidden></div>
        <div class="cashier-panel" id="cashier-withdraw" hidden><div class="cashier-empty"><span class="cashier-empty-icon">${ICONS.lock}</span><strong>Вывод пока недоступен</strong><p>Вывод средств подключим отдельно. Пополненная сумма остаётся на балансе клуба.</p></div></div>
        <div class="cashier-panel" id="cashier-history" hidden><div class="cashier-filters" role="group" aria-label="Какие операции показать"><button type="button" data-filter="all">Все</button><button type="button" data-filter="deposit">Пополнения</button><button type="button" data-filter="withdrawal">Выводы</button></div><div id="cashier-history-list"></div></div>
        <div class="cashier-panel" id="cashier-off" hidden><div class="cashier-empty"><span class="cashier-empty-icon">${ICONS.lock}</span><strong id="cashier-off-title"></strong><p>Денежный баланс хранится отдельно от тестового. Ставки на реальные средства пока недоступны.</p><button type="button" class="cashier-ghost" id="cashier-off-test">${ICONS.flask}<span>Открыть тестовый баланс</span></button></div></div>
      </div>
      <p class="cashier-message" id="crypto-wallet-message" role="status" aria-live="polite"></p>
      <div class="cashier-footer" id="cashier-footer"><button type="button" class="cashier-ghost" id="cashier-to-history">${ICONS.list}<span>К истории</span></button>
        <button type="button" class="cashier-ghost" id="crypto-wallet-retry" hidden>Проверить отправленную операцию</button>
        <span class="cashier-spacer"></span>
        <button type="button" class="cashier-btn" id="cashier-next"><span id="cashier-next-text"></span>${ICONS.next}</button></div>
    </section></div>`);
    document.body.append(this.dialog);
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(button => { button.onclick = () => this.go(button.dataset.tab as Tab); });
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach(button => { button.onclick = () => { this.filter = button.dataset.filter as Filter; this.render(); }; });
    this.$<HTMLButtonElement>('#crypto-wallet-close').onclick = () => this.dialog.close();
    this.$<HTMLButtonElement>('#cashier-test-balance').onclick = this.$<HTMLButtonElement>('#cashier-off-test').onclick = () => {
      this.dialog.close(); window.dispatchEvent(new Event('royal-open-wallet'));
    };
    this.$<HTMLButtonElement>('#cashier-next').onclick = () => this.next();
    this.$<HTMLButtonElement>('#cashier-to-history').onclick = () => this.go('history');
    this.$<HTMLButtonElement>('#crypto-wallet-retry').onclick = () => { void this.run(async () => { await cryptoWallet.retryTransfer(); this.message = translateText('Операция проверена. Смотри историю.'); }); };
    this.dialog.addEventListener('close', () => { clearInterval(this.poll); this.scene.setLocked(!!document.querySelector('dialog[open]')); });
    cryptoWallet.addEventListener('change', () => this.render());
    chainDeposits.addEventListener('change', () => this.render());
    window.addEventListener('royal-account', event => {
      this.dialog.close(); this.reset();
      const account = (event as CustomEvent<string | null>).detail;
      cryptoWallet.setAccount(account); chainDeposits.setAccount(account); this.render();
    });
    window.addEventListener('royal-open-crypto-wallet', () => this.show());
  }
  private $<T extends Element = HTMLElement>(selector: string) { return this.dialog.querySelector<T>(selector)!; }
  private reset() {
    this.tab = 'deposit'; this.filter = 'all'; this.message = ''; this.working = false; this.network = ''; this.addressKey = '';
  }
  private show() {
    if (!cryptoWallet.accountId) return;
    this.scene.setLocked(true); if (!this.dialog.open) this.dialog.showModal();
    clearInterval(this.poll); this.poll = setInterval(() => { void this.refresh(); }, 15000);
    void this.refresh(); this.render();
  }
  private async refresh() { await Promise.all([cryptoWallet.refresh(), chainDeposits.refresh()]); }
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
    const network = this.view() === 'address' ? this.chainNetwork() : undefined;
    if (network) { this.network = network.id; void this.run(async () => { await chainDeposits.requestSearch(network.id); }); }
  }
  /** The deposit tab shows the player's address while the server opened the gateway to this account. */
  private view() {
    if (this.tab !== 'deposit') return this.tab;
    return chainDeposits.enabled ? 'address' : 'off';
  }
  /** The network the player chose, while it is offered; otherwise the first one that is not paused (not remembered as a choice). */
  private chainNetwork(): ChainNetworkView | undefined {
    const networks = chainDeposits.snapshot?.networks ?? [];
    return networks.find(item => item.id === this.network) ?? networks.find(item => !item.paused) ?? networks[0];
  }
  private rows(): Row[] {
    const rows: Row[] = [];
    for (const deposit of chainDeposits.snapshot?.deposits ?? []) {
      const [label, tone] = CHAIN_STATUS[deposit.state];
      rows.push({ id: deposit.txHash, kind: 'deposit', title: translateText('Пополнение · перевод'),
        detail: `${deposit.token} · ${deposit.networkName} · ${this.when(deposit.createdAt)} · tx ${deposit.txHash.slice(0, 10)}…`,
        units: deposit.units, sign: deposit.state === 'credited' ? '+' : '', status: translateText(label), tone, active: deposit.state === 'review', createdAt: deposit.createdAt });
    }
    const wallet = cryptoWallet.wallet, shown = chainDeposits.operationIds();
    for (const op of wallet?.state === 'enabled' ? wallet.operations : [] as CryptoOperation[]) {
      // A credit of transfers to the own address is already listed transfer by transfer, pooled ones included.
      if (shown.has(op.id)) continue;
      const done = CRYPTO_DONE.includes(op.state), deposit = op.kind === 'deposit';
      rows.push({ id: op.id, kind: op.kind, title: translateText(deposit ? 'Пополнение' : 'Вывод'), detail: `${op.currency.toUpperCase()} · ${this.when(op.createdAt)}${op.txHash ? ' · tx ' + op.txHash.slice(0, 10) + '…' : ''}`,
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
    const wallet = cryptoWallet.wallet, walletOn = wallet?.state === 'enabled';
    const off = !walletOn && !chainDeposits.enabled && !chainDeposits.snapshot?.deposits.length;
    this.button.hidden = !cryptoWallet.accountId;
    if (off && this.tab === 'withdraw') this.tab = 'deposit';
    const view = this.view();
    const zero = '0' + (language === 'en' ? '.' : ',') + '00';
    // Card and side column.
    this.$('#cashier-card').classList.toggle('is-off', off);
    this.$('#cashier-card-mark').textContent = '•••• ' + (cryptoWallet.accountId ?? '').replace(/-/g, '').slice(-4).toUpperCase();
    this.$('#crypto-wallet-balance').textContent = walletOn ? money(wallet.balanceUnits) : zero;
    this.$('#crypto-wallet-reserved').textContent = (walletOn ? money(wallet.reservedUnits) : zero) + ' USDT';
    this.$('#cashier-quick').hidden = off; this.$('#cashier-reserve').hidden = off;
    this.dialog.querySelectorAll<HTMLButtonElement>('.cashier-nav [data-tab]').forEach(button => {
      button.setAttribute('aria-current', String(button.dataset.tab === this.tab)); button.hidden = off && button.dataset.tab === 'withdraw';
    });
    const rows = this.rows(), active = rows.filter(row => row.active).length;
    this.$('#cashier-badge').hidden = !active; this.$('#cashier-badge').textContent = String(active);
    // Heading and panels.
    const heading: Record<string, [string, string]> = {
      off: ['ПОПОЛНЕНИЕ', off ? 'Платежи ещё не подключены' : 'Пополнение недоступно'],
      address: ['ПОПОЛНЕНИЕ · ПЕРЕВОД', this.addressTitle()],
      withdraw: ['ВЫВОД', 'Вывести'], history: ['ИСТОРИЯ', 'Операции'],
    };
    const [kicker, title] = heading[view];
    this.$('#cashier-kicker').textContent = translateText(kicker);
    this.$('#cashier-title').textContent = translateText(title);
    const panels: Record<string, string> = { off: '#cashier-off', address: '#cashier-address', withdraw: '#cashier-withdraw', history: '#cashier-history' };
    for (const [name, selector] of Object.entries(panels)) this.$(selector).hidden = name !== view;
    this.$('#cashier-off-title').textContent = translateText(off ? 'Пополнение появится после подключения сервиса' : 'Пополнение сейчас недоступно');
    if (view === 'address') this.renderAddress();
    if (view === 'history') this.renderHistory(rows);
    this.renderFooter(view);
    this.renderMessage();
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
    if (search.found) return 'credited';
    const newest = (chainDeposits.snapshot?.deposits ?? []).filter(deposit => deposit.network === network.id && deposit.createdAt >= search.startedAt)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    // Credited without ending the search: a pooled transfer credited with a transfer on another network,
    // or a transfer an earlier search had found. The search runs on for the next one.
    if (!newest) return 'searching';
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
  private renderAddress() {
    const panel = this.$('#cashier-address'), network = this.chainNetwork(), networks = chainDeposits.snapshot?.networks ?? [];
    if (!network) { this.addressKey = ''; panel.replaceChildren(el('p', 'cashier-empty-line', translateText('Загружаем адрес…'))); return; }
    const search = chainDeposits.search(network.id), min = chainDeposits.min, pooled = chainDeposits.pooled, state = this.addressState(network);
    const until = search ? this.until(search.expiresAt) : '';
    // The panel is rebuilt only when what it shows changes, so a selected address survives the periodic refresh.
    const key = JSON.stringify([network.id, networks, search, state, until, String(min), String(pooled)]);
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
    if (pooled > 0n) notes.push(el('p', 'cashier-note', pooled >= min ? tr`Копятся мелкие переводы: ${money(String(pooled))} USD. Зачислим их вместе со следующим переводом.`
      : tr`Копятся мелкие переводы: ${money(String(pooled))} USD. Зачислим их вместе со следующим, когда наберётся ${money(String(min))} USD.`));
    const rules = el('ul', 'cashier-bullets'), symbols = network.tokens.map(token => token.symbol).join(translateText(' или '));
    for (const line of [
      tr`Отправляй только ${symbols} в сети ${network.name}. Перевод другой монетой или в другой сети не зачислится.`,
      tr`Минимум ${money(String(min))} USD. Переводы меньше копятся и зачисляются, когда вместе наберут минимум.`,
      translateText('Переводы меньше 1 цента не зачисляются.'),
      network.tokens.length > 1 ? tr`${network.tokens.map(token => token.symbol).join(translateText(' и '))} зачисляются один к одному: на баланс поступает столько, сколько дошло на адрес.`
        : tr`${symbols} зачисляется один к одному: на баланс поступает столько, сколько дошло на адрес.`,
      translateText('Зачисление идёт после окончательного подтверждения в сети, обычно от нескольких минут до часа.'),
      translateText('Адрес закреплён за твоим аккаунтом и не меняется: на него можно переводить много раз.'),
    ]) rules.append(el('li', '', line));
    panel.replaceChildren(...(networks.length > 1 ? [picker] : []), card, status, ...notes, rules);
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
    const next = this.$<HTMLButtonElement>('#cashier-next'), retry = this.$<HTMLButtonElement>('#crypto-wallet-retry');
    retry.hidden = !cryptoWallet.transfer; retry.disabled = cryptoWallet.busy;
    this.$('#cashier-footer').hidden = view !== 'address' && retry.hidden;
    const network = view === 'address' ? this.chainNetwork() : undefined, state = network ? this.addressState(network) : 'idle';
    this.$('#cashier-to-history').hidden = !network || !['credited', 'received', 'pooled', 'review'].includes(state);
    next.hidden = !network; next.disabled = this.working || chainDeposits.busy;
    this.$('#cashier-next-text').textContent = translateText(chainDeposits.busy ? 'Проверяем…' : state === 'credited' ? 'Я отправил ещё перевод'
      : state === 'idle' || state === 'missing' ? 'Я отправил перевод' : 'Проверить ещё раз');
  }
  private renderMessage() {
    // The gateway error belongs to the address screen; where top-up is closed the panel already says so.
    const deposit = this.view() === 'address' ? chainDeposits.error : '';
    this.$('#crypto-wallet-message').textContent = this.message || deposit || cryptoWallet.error;
  }
}
