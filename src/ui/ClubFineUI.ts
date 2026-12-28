import { t, tr } from '../i18n/index';
import { SKIN_UUID } from '../shared/skinStudio';
import type { ClubFineRequest, ClubFineResponse, ClubFineStatus, ClubSanction } from '../shared/security';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import { FINE_MONEY_CHANGED } from '../shared/cashBalance';
import { coins, demoWallet } from '../wallet/WalletClient';
import { followGameLabels } from './GameMoneyLabels';
import type { PlayerControls } from './PlayerControls';
import '../i18n/casinoFineLockEn';
import './club-fine.css';

const fineUrl = '/api/demo-wallet/club-fine';
class FineRequestError extends Error {}
const paymentMessages = {
  paid: 'Штраф оплачен.',
  changed: 'Условия штрафа изменились. Проверь срок и сумму.',
  inactive: 'Нет активного штрафа для оплаты.',
  insufficient: 'На общем балансе недостаточно средств для оплаты штрафа.',
  'id-conflict': 'Этот номер оплаты уже использован. Начни новую оплату.',
};

function validRequest(value: unknown): value is ClubFineRequest {
  const request = value as ClubFineRequest | null;
  return !!request && typeof request.id === 'string' && SKIN_UUID.test(request.id)
    && typeof request.sanctionId === 'string' && SKIN_UUID.test(request.sanctionId)
    && Number.isSafeInteger(request.revision) && request.revision > 0
    && Number.isSafeInteger(request.amountCents) && request.amountCents > 0;
}

function validSnapshot(value: unknown): value is ClubFineStatus {
  const snapshot = value as ClubFineStatus | null;
  if (!snapshot || !Number.isSafeInteger(snapshot.serverNow)) return false;
  const sanction = snapshot.sanction;
  return sanction === null || (!!sanction && typeof sanction.id === 'string' && SKIN_UUID.test(sanction.id)
    && Number.isSafeInteger(sanction.until) && Number.isSafeInteger(sanction.revision) && sanction.revision > 0
    && Number.isSafeInteger(sanction.amountCents) && sanction.amountCents >= 0);
}

export class ClubFineUI {
  private readonly trigger = document.createElement('button');
  private readonly dialog = document.createElement('dialog');
  private readonly countdown: HTMLElement;
  private readonly quote: HTMLElement;
  private readonly status: HTMLElement;
  private readonly pay: HTMLButtonElement;
  private accountId: string | null = null;
  private epoch = 0;
  private readVersion = 0;
  private sanction: ClubSanction | null = null;
  private pending?: ClubFineRequest;
  private clockOffset = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private paying = false;
  private message = '';
  // The casino view has no guards, so an active fine closes it until it is paid or expires.
  private readonly lock = document.createElement('section');
  private readonly lockCountdown: HTMLElement;
  private readonly lockQuote: HTMLElement;
  private readonly lockPay: HTMLButtonElement;
  private readonly catalog = document.querySelector<HTMLElement>('#casino-catalog');
  private readonly gameDialog = document.querySelector<HTMLDialogElement>('#mini-dialog');

  constructor(scene: PlayerControls) {
    this.trigger.type = 'button'; this.trigger.id = 'club-fine-open'; this.trigger.className = 'primary-button club-fine-trigger';
    this.trigger.setAttribute('aria-haspopup', 'dialog'); this.trigger.setAttribute('aria-controls', 'club-fine-dialog');
    this.trigger.textContent = t('Штраф'); this.trigger.hidden = true;
    document.querySelector('.workspace')!.before(this.trigger);

    this.dialog.id = 'club-fine-dialog'; this.dialog.className = 'security-dialog';
    this.dialog.setAttribute('aria-labelledby', 'club-fine-title');
    this.dialog.innerHTML = t('<h2 id="club-fine-title">Клубный штраф</h2><p id="club-fine-countdown"></p><p id="club-fine-quote"></p><p id="club-fine-status" role="status"></p><button type="button" id="club-fine-pay" class="primary-button">Оплатить штраф</button><button type="button" id="club-fine-close" class="text-button" autofocus>Закрыть</button>');
    this.countdown = this.dialog.querySelector('#club-fine-countdown')!;
    this.quote = this.dialog.querySelector('#club-fine-quote')!;
    this.status = this.dialog.querySelector('#club-fine-status')!;
    this.pay = this.dialog.querySelector('#club-fine-pay')!;
    document.body.append(this.dialog);

    this.lock.className = 'casino-fine-lock'; this.lock.hidden = true;
    this.lock.setAttribute('aria-labelledby', 'casino-fine-lock-title');
    this.lock.innerHTML = `<span class="casino-fine-lock-mark" aria-hidden="true">!</span><span class="eyebrow">${t('ОХРАНА КЛУБА')}</span>`
      + `<h2 id="casino-fine-lock-title">${t('Казино закрыто на время штрафа')}</h2>`
      + `<p>${t('Пока штраф действует, игры казино недоступны. Оплати штраф или дождись окончания срока.')}</p>`
      + '<p class="casino-fine-lock-time" role="timer"></p><p class="casino-fine-lock-quote"></p>'
      + `<div class="casino-fine-lock-actions"><button type="button" class="primary-button" data-fine-lock="pay">${t('Оплатить штраф')}</button>`
      + `<button type="button" class="casino-fine-lock-club" data-fine-lock="club">${t('Перейти в клуб')}</button></div>`;
    this.lockCountdown = this.lock.querySelector('.casino-fine-lock-time')!;
    this.lockQuote = this.lock.querySelector('.casino-fine-lock-quote')!;
    this.lockPay = this.lock.querySelector('[data-fine-lock="pay"]')!;
    this.catalog?.before(this.lock);
    followGameLabels(demoWallet, [this.dialog, this.lock]);

    const open = () => {
      if (this.dialog.open) return;
      scene.setLocked(true); this.dialog.showModal();
      this.render(); void this.refresh();
    };
    this.trigger.onclick = open;
    this.lockPay.onclick = open;
    this.lock.querySelector<HTMLButtonElement>('[data-fine-lock="club"]')!.onclick = () =>
      document.querySelector<HTMLButtonElement>('[data-view-mode="club"]')?.click();
    // A game opened from the casino view, including a recovery, does not stay open under an active fine.
    if (this.gameDialog) new MutationObserver(() => this.closeCasinoGame()).observe(this.gameDialog, { attributes: true, attributeFilter: ['open'] });
    new MutationObserver(() => this.render()).observe(document.body, { attributes: true, attributeFilter: ['data-entry-mode'] });
    this.pay.onclick = () => { void this.submit(); };
    this.dialog.querySelector<HTMLButtonElement>('#club-fine-close')!.onclick = () => this.dialog.close();
    this.dialog.addEventListener('close', () => {
      const anotherDialog = !!document.querySelector('dialog[open]');
      scene.setLocked(anotherDialog);
      this.render(); void this.refresh();
      // Focus goes back to the hall, not to the fine button: Shift+Space would otherwise press it again.
      if (!anotherDialog) document.querySelector<HTMLElement>('#game')?.focus({ preventScroll: true });
    });
    window.addEventListener('royal-account', event => this.bind((event as CustomEvent<string | null>).detail));
    window.addEventListener('royal-club-sanction', () => { void this.refresh(); });
    window.addEventListener('focus', () => { void this.refresh(); });
  }

  private storageKey() { return 'royal-club-fine:' + this.accountId; }

  private bind(accountId: string | null) {
    if (accountId === this.accountId) return;
    this.epoch++;
    this.accountId = accountId;
    this.sanction = null; this.pending = undefined; this.message = ''; this.paying = false;
    if (this.dialog.open) this.dialog.close();
    if (accountId) {
      try {
        const request: unknown = JSON.parse(sessionStorage.getItem(this.storageKey()) || 'null');
        if (validRequest(request)) {
          const { id, sanctionId, revision, amountCents } = request;
          this.pending = { id: id.toLowerCase(), sanctionId: sanctionId.toLowerCase(), revision, amountCents };
        }
      } catch { /* The current status can still load if session storage is unavailable. */ }
      void this.refresh();
    }
    this.render();
  }

  private async request(accountId: string, operation?: ClubFineRequest): Promise<unknown> {
    const response = await fetch(apiUrl(fineUrl), {
      method: operation ? 'POST' : 'GET', credentials: API_CREDENTIALS, cache: 'no-store',
      headers: { [WALLET_ACCOUNT_HEADER]: accountId, ...(operation ? { 'Content-Type': 'application/json' } : {}) },
      body: operation ? JSON.stringify(operation) : undefined, signal: AbortSignal.timeout(15000),
    });
    const value = await response.json();
    if (!response.ok) throw new FineRequestError(typeof value?.error === 'string' ? t(value.error) : '');
    return value;
  }

  private apply(snapshot: ClubFineStatus) {
    this.sanction = snapshot.sanction;
    this.clockOffset = snapshot.serverNow - Date.now();
  }

  private async refresh() {
    const accountId = this.accountId;
    if (!accountId || this.paying) return;
    const epoch = this.epoch, version = ++this.readVersion;
    const current = () => epoch === this.epoch && version === this.readVersion;
    try {
      const snapshot = await this.request(accountId);
      if (current() && validSnapshot(snapshot)) {
        // Let the server validate the price the player is seeing in the open dialog.
        const shown = this.sanction, next = snapshot.sanction;
        const quoteChanged = shown && next && (shown.id !== next.id || shown.revision !== next.revision || shown.amountCents !== next.amountCents);
        if (!this.dialog.open || !this.remaining() || !quoteChanged) this.apply(snapshot);
      }
    } catch { /* Keep the visible quote and any pending payment available for retry. */ }
    if (current()) this.render();
  }

  private casinoLocked() { return !!this.accountId && !!this.sanction && this.remaining() > 0; }

  private closeCasinoGame() {
    if (this.gameDialog?.open && document.body.dataset.entryMode === 'casino' && this.casinoLocked()) this.gameDialog.close();
  }

  private remaining() { return Math.max(0, (this.sanction?.until ?? 0) - Date.now() - this.clockOffset); }

  private async submit() {
    const accountId = this.accountId, sanction = this.sanction;
    if (!accountId || this.paying) return;
    let operation = this.pending;
    if (!operation) {
      if (!sanction?.amountCents || !this.remaining()) return;
      operation = { id: crypto.randomUUID(), sanctionId: sanction.id, revision: sanction.revision, amountCents: sanction.amountCents };
      try { sessionStorage.setItem(this.storageKey(), JSON.stringify(operation)); }
      catch { this.message = t('Не удалось сохранить запрос на оплату штрафа.'); this.render(); return; }
      this.pending = operation;
    }
    const epoch = this.epoch;
    this.readVersion++;
    this.paying = true; this.message = ''; this.render();
    try {
      const result = await this.request(accountId, operation);
      if (epoch !== this.epoch) return;
      if (!validSnapshot(result)) throw new Error();
      const payment = result as ClubFineResponse;
      if (!Object.hasOwn(paymentMessages, payment.status)) throw new Error();
      if (payment.status === 'paid') {
        const receipt = payment.receipt;
        if (!validRequest(receipt) || !Number.isSafeInteger(receipt.paidAt) || receipt.id !== operation.id
          || receipt.sanctionId !== operation.sanctionId || receipt.revision !== operation.revision
          || receipt.amountCents !== operation.amountCents) throw new Error();
        void demoWallet.refresh();
      }
      this.apply(payment);
      this.pending = undefined;
      try { sessionStorage.removeItem(this.storageKey()); } catch { /* A restored operation can be safely replayed. */ }
      this.message = t(paymentMessages[payment.status]);
    } catch (error) {
      if (epoch === this.epoch) this.message = error instanceof FineRequestError && error.message
        ? error.message : t('Ответ по оплате штрафа не подтверждён. Повтори тот же запрос.');
      // The wallet hears the same and turns the page to the right balance.
      if (this.message === t(FINE_MONEY_CHANGED)) void demoWallet.refresh();
    } finally {
      if (epoch === this.epoch) {
        this.paying = false;
        this.render(); void this.refresh();
      }
    }
  }

  private render() {
    clearTimeout(this.timer);
    const remaining = this.remaining(), sanction = remaining ? this.sanction : null;
    this.trigger.hidden = !this.accountId || !(sanction || this.pending);
    const seconds = Math.ceil(remaining / 1000);
    const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    this.countdown.textContent = sanction ? tr`До окончания штрафа ${time}` : t('Активного штрафа нет.');
    this.quote.textContent = sanction?.amountCents ? tr`К оплате ${coins(sanction.amountCents / 100)} USDT` : '';
    this.pay.hidden = !(this.pending || sanction?.amountCents);
    this.pay.disabled = this.paying;
    this.pay.textContent = this.pending ? tr`Повторить оплату ${coins(this.pending.amountCents / 100)} USDT` : t('Оплатить штраф');
    const status = this.paying ? t('Подтверждаем оплату штрафа…') : this.message;
    if (this.status.textContent !== status) this.status.textContent = status;
    const locked = this.casinoLocked();
    if (this.lock.hidden === locked) this.lock.hidden = !locked;
    if (this.catalog && this.catalog.hidden !== locked) this.catalog.hidden = locked;
    if (locked) {
      this.lockCountdown.textContent = this.countdown.textContent;
      this.lockQuote.textContent = this.quote.textContent;
      this.lockPay.hidden = this.pay.hidden;
      this.lockPay.disabled = this.paying;
      this.closeCasinoGame();
    }
    const visible = this.dialog.open || (locked && document.body.dataset.entryMode === 'casino');
    if (remaining) this.timer = setTimeout(() => this.render(), Math.min(remaining, visible ? 1000 : 2_147_483_647));
  }
}
