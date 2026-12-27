import { chainAddress } from '../shared/chainTron';
import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import { language, t } from '../i18n/index';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { gameAccountId, nileUnits } from '../shared/nileWallet';
import { CHAIN_PAYOUT_TEXT, type ChainPayoutNetworkView, type ChainPayoutPlayerState, type ChainPayoutView, type ChainPayoutVoid, type ChainPayoutsSnapshot } from '../shared/chainPayouts';

export type ChainToken = { symbol: 'USDC' | 'USDT'; contract: string };
/**
 * address is the player's current deposit address on the network. addressChangedAt: when an earlier address was replaced by it (after the
 * administrator refused a transfer); null or absent when the address never changed. creditAt: the network credits at the safe block (a
 * withdrawal of a fresh deposit may wait for its final confirmation) or at the final one; absent from an older payment service: finalized.
 * test: a test network, whose coins are worth nothing: the cashier says so above the address.
 */
export type ChainNetworkView = { id: string; name: string; paused: boolean; lookbackMinutes: number; tokens: ChainToken[]; address: string;
  addressChangedAt?: number | null; creditAt?: 'safe' | 'finalized'; test?: boolean };

/** The latest search of a network: running, or ended in the last day (found or not). */
export type ChainSearch = { network: string; startedAt: number; expiresAt: number; found: boolean; active: boolean };
/**
 * credited, below_minimum (pooled until the minimum) and review (the service checks it by hand), and the states of the risk check of
 * the sender before crediting: checking, held (the administrator decides) and frozen (refused: never credited). A credited one the chain
 * dropped is lost while the administrator checks it, and written_off once it was taken off the balance: takenUnits, also with what was
 * won on it, and when.
 */
export type ChainDepositState = 'credited' | 'below_minimum' | 'review' | 'checking' | 'held' | 'frozen' | 'lost' | 'written_off';
export type ChainDeposit = { network: string; networkName: string; token: string; units: string; state: ChainDepositState; txHash: string;
  operationId: string | null; createdAt: number; takenUnits?: string; writtenOffAt?: number };
export type ChainSnapshot = { enabled: boolean; minDepositUnits: string; pooledUnits: string; networks: ChainNetworkView[]; searches: ChainSearch[]; deposits: ChainDeposit[] };

const NETWORK_ID = /^[a-z][a-z0-9-]{1,31}$/, TX = /^0x[0-9a-fA-F]{64}$/;
const STATES: ChainDepositState[] = ['credited', 'below_minimum', 'review', 'checking', 'held', 'frozen', 'lost', 'written_off'];
const time = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;
const validToken = (row: ChainToken) => !!row && ['USDC', 'USDT'].includes(row.symbol) && typeof row.contract === 'string' && chainAddress(row.contract);
const validName = (name: unknown) => typeof name === 'string' && name.trim().length > 0 && name.length <= 40;
const validNetwork = (row: ChainNetworkView) => !!row && typeof row.id === 'string' && NETWORK_ID.test(row.id) && validName(row.name)
  && typeof row.paused === 'boolean' && Number.isSafeInteger(row.lookbackMinutes) && row.lookbackMinutes > 0 && row.lookbackMinutes <= 1440
  && typeof row.address === 'string' && chainAddress(row.address) && Array.isArray(row.tokens) && row.tokens.length > 0 && row.tokens.every(validToken)
  && (row.addressChangedAt === undefined || row.addressChangedAt === null || time(row.addressChangedAt))
  && (row.creditAt === undefined || row.creditAt === 'safe' || row.creditAt === 'finalized')
  && (row.test === undefined || typeof row.test === 'boolean');
const validSearch = (row: ChainSearch) => !!row && typeof row.network === 'string' && NETWORK_ID.test(row.network)
  && time(row.startedAt) && time(row.expiresAt) && typeof row.found === 'boolean' && typeof row.active === 'boolean';
const validDeposit = (row: ChainDeposit) => !!row && typeof row.network === 'string' && NETWORK_ID.test(row.network) && validName(row.networkName)
  && ['USDC', 'USDT'].includes(row.token) && nileUnits(row.units) && STATES.includes(row.state) && typeof row.txHash === 'string' && TX.test(row.txHash)
  && (row.operationId === null || typeof row.operationId === 'string') && time(row.createdAt)
  && (row.state !== 'written_off' || nileUnits(row.takenUnits) && time(row.writtenOffAt));

/**
 * Transfers to the player's own deposit address. The server derives the address, finds transfers and credits them;
 * the browser only shows the address and tells the server when to look («Я отправил перевод»).
 */
export class ChainClient extends EventTarget {
  account: string | null = null; snapshot?: ChainSnapshot; busy = false; error = '';
  /**
   * The snapshot was loaded after the cashier was last opened. An address from before may be one the administrator has since replaced
   * (a freeze gives the player a new one), so the cashier shows no address, QR or copy button until a load after opening succeeds.
   */
  fresh = false;
  private revision = 0;
  /** Number of the latest refresh: the periodic refresh and the one after a press can answer out of order. */
  private loads = 0;
  /** Number of the last refresh started before the cashier was last opened: only a later one makes the snapshot fresh. */
  private openedAt = 0;
  setAccount(account: string | null) {
    if (account === this.account) return;
    this.revision++; this.account = account; this.snapshot = undefined; this.busy = false; this.error = ''; this.fresh = false;
    this.emit();
  }
  /** The cashier opens: the snapshot it has is no longer fresh until the next refresh succeeds. */
  opened() { this.openedAt = this.loads; this.fresh = false; this.error = ''; }
  /** At least one network is open to this player. */
  get enabled() { return !!this.snapshot?.enabled && this.snapshot.networks.length > 0; }
  get min() { return BigInt(this.snapshot?.minDepositUnits ?? '1000000'); }
  get pooled() { return BigInt(this.snapshot?.pooledUnits ?? '0'); }
  network(id: string) { return this.snapshot?.networks.find(network => network.id === id); }
  /**
   * The search running for this network, if the player pressed the button in the last 24 hours.
   * The server decides by its own clock; a device clock that is off must not end or extend the search on screen.
   */
  search(network: string) { return this.snapshot?.searches.find(search => search.network === network && search.active); }
  /** A search of this network ended in the last day without finding a transfer, and none was credited since it started. */
  notFound(network: string) {
    const last = this.snapshot?.searches.find(search => search.network === network);
    if (!last || last.found || this.search(network)) return false;
    return !this.snapshot!.deposits.some(deposit => deposit.network === network && deposit.createdAt >= last.startedAt);
  }
  /** Wallet operations that credited a transfer listed here: the history shows the transfer, not the operation again. */
  operationIds() { return new Set((this.snapshot?.deposits ?? []).map(deposit => deposit.operationId).filter((id): id is string => !!id)); }
  private emit() { this.dispatchEvent(new Event('change')); }
  private async request(path: string, body?: unknown) {
    if (!this.account) throw new Error(t('Войди в аккаунт.'));
    const account = this.account, revision = this.revision;
    let response: Response, value: any;
    try {
      response = await fetch(apiUrl('/api/crypto-wallet/' + path), { method: body ? 'POST' : 'GET', credentials: API_CREDENTIALS, cache: 'no-store',
        headers: { [WALLET_ACCOUNT_HEADER]: account, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(25000) });
      value = await response.json();
    } catch { throw new Error(t('Касса не ответила. Проверь статус чуть позже.')); }
    if (revision !== this.revision) throw new Error(t('Аккаунт изменился. Проверь баланс после входа.'));
    if (!response.ok) throw new Error(typeof value?.error === 'string' ? serverText(value.error, 'Не удалось подтвердить поиск. Проверь пополнение в истории.') : t('Касса не ответила. Проверь статус чуть позже.'));
    return value;
  }
  async refresh() {
    const revision = this.revision, load = ++this.loads;
    try {
      const value = await this.request('chain');
      if (revision !== this.revision || load !== this.loads) return;
      if (!value || typeof value.enabled !== 'boolean' || !nileUnits(value.minDepositUnits) || !nileUnits(value.pooledUnits)
        || !Array.isArray(value.networks) || !Array.isArray(value.searches) || !Array.isArray(value.deposits)) throw new Error();
      this.snapshot = { enabled: value.enabled, minDepositUnits: value.minDepositUnits, pooledUnits: value.pooledUnits,
        networks: (value.networks as ChainNetworkView[]).filter(validNetwork).filter((row, index, rows) => rows.findIndex(other => other.id === row.id) === index), searches: (value.searches as ChainSearch[]).filter(validSearch),
        deposits: (value.deposits as ChainDeposit[]).filter(validDeposit) };
      this.error = '';
      if (load > this.openedAt) this.fresh = true;
    } catch { if (revision === this.revision && load === this.loads) this.error = t('Касса не ответила. Проверь статус чуть позже.'); }
    if (revision === this.revision && load === this.loads) this.emit();
  }
  /**
   * «Я отправил перевод»: the server searches this network for the next 24 hours.
   * During a running search a repeat only checks sooner; after a credit or once it ended it starts a new search.
   */
  async requestSearch(network: string) {
    if (this.busy || !this.account || !this.network(network)) return false;
    const revision = this.revision;
    this.busy = true; this.error = ''; this.emit();
    try {
      await this.request('chain/search', { network });
      if (revision !== this.revision) return false;
      await this.refresh();
      return true;
    } catch (error) {
      if (revision === this.revision) this.error = error instanceof Error ? error.message : t('Касса не ответила. Проверь статус чуть позже.');
      return false;
    } finally { if (revision === this.revision) { this.busy = false; this.emit(); } }
  }
}

export const chainDeposits = new ChainClient();

/** A payout request as the browser sends it; the id is made once per confirmed request and kept until the cashier answers. */
export type ChainPayoutRequest = { id: string; network: string; token: 'USDC' | 'USDT'; address: string; amountUnits: string };
/** The cashier refused the request with a definite answer: no payout was made with this id. */
class ChainRefusal extends Error { constructor(message: string, readonly code = '', readonly retryAt = 0, readonly status = 0) { super(message); } }
/**
 * A text of the payment service in the player's language. The service writes amounts as the Russian cashier does (1 234,50 USD);
 * the English cashier shows them as it shows its own amounts (1,234.50 USD).
 */
export function serverText(text: string, fallback = 'Перед повторной попыткой проверь статус операции в истории.') {
  const translated = t(text);
  if (language !== 'en') return translated;
  // A newer service can return an unknown sentence or one for which only a fragment is translated.
  if (/\p{Script=Cyrillic}/u.test(translated)) return t(fallback);
  return translated.replace(/(?<!\d)\d{1,3}(?:[\u00a0\u202f ]\d{3})*,\d{1,6}(?=\s*(?:USD|USDC|USDT)\b)/g, amount => {
    const [whole, fraction] = amount.replace(/[\u00a0\u202f ]/g, '').split(',');
    return BigInt(whole).toLocaleString('en-US') + '.' + fraction;
  });
}

const TOKENS = ['USDC', 'USDT'];
const PAYOUT_STATES = Object.keys(CHAIN_PAYOUT_TEXT) as ChainPayoutPlayerState[];
/** Payouts that still move: the money is reserved and the state can change. */
export const OPEN_PAYOUT_STATES: ChainPayoutPlayerState[] = ['checking', 'approval', 'processing', 'sending', 'sent'];
const validPayoutNetwork = (row: ChainPayoutNetworkView) => !!row && typeof row.id === 'string' && NETWORK_ID.test(row.id) && validName(row.name)
  && Array.isArray(row.tokens) && row.tokens.length > 0 && row.tokens.every(token => TOKENS.includes(token))
  && (row.manualApproval === undefined || typeof row.manualApproval === 'boolean') && (row.test === undefined || typeof row.test === 'boolean')
  && (row.offered === undefined || typeof row.offered === 'boolean')
  && (row.depositSender === undefined || typeof row.depositSender === 'string' && chainAddress(row.depositSender))
  && (row.dailyWithdrawals === undefined || Number.isSafeInteger(row.dailyWithdrawals) && row.dailyWithdrawals > 0)
  && (row.withdrawalsLeft === undefined || Number.isSafeInteger(row.withdrawalsLeft) && row.withdrawalsLeft >= 0)
  && [row.minUnits, row.maxUnits, row.dailyUnits, row.leftUnits].every(nileUnits);
const validPayout = (row: ChainPayoutView) => !!row && gameAccountId(row.id) && typeof row.network === 'string' && NETWORK_ID.test(row.network)
  && validName(row.networkName) && TOKENS.includes(row.token) && typeof row.address === 'string' && chainAddress(row.address) && nileUnits(row.units)
  && PAYOUT_STATES.includes(row.state) && typeof row.text === 'string' && row.text.length <= 200 && typeof row.cancellable === 'boolean'
  && (row.txHash === null || typeof row.txHash === 'string' && TX.test(row.txHash)) && time(row.createdAt) && (row.endedAt === null || time(row.endedAt));
const validRequest = (row: ChainPayoutRequest) => !!row && typeof row === 'object' && Object.keys(row).sort().join(',') === 'address,amountUnits,id,network,token'
  && gameAccountId(row.id) && typeof row.network === 'string' && NETWORK_ID.test(row.network) && TOKENS.includes(row.token)
  && typeof row.address === 'string' && row.address.length <= 64 && nileUnits(row.amountUnits);

/**
 * Payouts from the casino wallet to the player's own address. The server checks the request, the address and the limits and sends the transfer;
 * the browser shows the form and the payouts. A request keeps its id until the cashier answers it: a retry after a lost answer sends the same id,
 * and the server answers with the payout it already made, never a second one. The request and the time it was last sent wait in this tab's
 * storage across a reload. «Не отправлять заявку» asks the server to void the id, so the request can never make a payout later.
 */
export class ChainPayoutClient extends EventTarget {
  account: string | null = null; snapshot?: ChainPayoutsSnapshot; busy = false;
  /** The answer to the player's last action (a request, a void or a cancel), as the cashier gave it; loadError: the list did not load. */
  error = ''; loadError = '';
  /** The request sent without an answer, and when it was last sent. */
  pending?: ChainPayoutRequest; sentAt = 0;
  /**
   * The request goes to a wallet the casino does not know with this player: it needs the code from a letter. challenge: what the letter
   * was asked with, empty until one was sent; resendAt: when another letter may be asked for; known: no code is needed after all. A code belongs to the wallet, so another request
   * to the same one is asked with the same challenge.
   */
  letter?: { request: ChainPayoutRequest; challenge: string; resendAt: number; known?: true };
  /** The payout being cancelled now; voiding: the request without an answer is being voided. */
  cancelling = ''; voiding = false;
  private revision = 0; private loads = 0;
  private key() { return 'royal-chain-payout:' + this.account; }
  setAccount(account: string | null) {
    if (account === this.account) return;
    this.revision++; this.account = account; this.snapshot = undefined; this.busy = false; this.error = ''; this.loadError = '';
    this.pending = undefined; this.sentAt = 0; this.cancelling = ''; this.voiding = false; this.letter = undefined;
    if (account) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(this.key()) ?? 'null');
        if (saved !== null) {
          if (!saved || typeof saved !== 'object' || Object.keys(saved).sort().join(',') !== 'request,sentAt' || !validRequest(saved.request) || !time(saved.sentAt)) throw new Error();
          this.pending = saved.request; this.sentAt = saved.sentAt;
        }
      } catch { this.error = t('Не удалось восстановить заявку на вывод. Проверь список выводов.'); }
    }
    this.emit();
  }
  /** At least one network takes payout requests from this player. */
  get enabled() { return !!this.snapshot?.enabled && this.snapshot.networks.length > 0; }
  network(id: string) { return this.snapshot?.networks.find(network => network.id === id); }
  /** The request without an answer may be dropped whenever no send of it is running: the server voids its id, or answers with its payout. */
  get discardable() { return !!this.pending && !this.busy; }
  clearError() { if (this.error) { this.error = ''; this.emit(); } }
  private emit() { this.dispatchEvent(new Event('change')); }
  private remember(request: ChainPayoutRequest | undefined, sentAt = 0) {
    this.pending = request; this.sentAt = request ? sentAt : 0;
    try { if (request) sessionStorage.setItem(this.key(), JSON.stringify({ request, sentAt })); else sessionStorage.removeItem(this.key()); } catch { /* Storage is optional; the request stays in memory. */ }
  }
  private async request(path: string, body?: unknown) {
    if (!this.account) throw new ChainRefusal(t('Войди в аккаунт.'));
    const account = this.account, revision = this.revision;
    let response: Response, value: any;
    try {
      response = await fetch(apiUrl('/api/crypto-wallet/' + path), { method: body ? 'POST' : 'GET', credentials: API_CREDENTIALS, cache: 'no-store',
        headers: { [WALLET_ACCOUNT_HEADER]: account, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(25000) });
      value = await response.json();
    } catch { throw new Error(t('Касса не ответила. Проверь статус чуть позже.')); }
    if (revision !== this.revision) throw new ChainRefusal(t('Аккаунт изменился. Проверь баланс после входа.'));
    if (!response.ok) {
      const message = typeof value?.error === 'string' ? serverText(value.error) : t('Касса не ответила. Проверь статус чуть позже.');
      // A server failure may come after the payout was made: only a refusal of the request itself is final.
      const code = typeof value?.code === 'string' ? value.code : '', retryAt = time(value?.retryAt) ? value.retryAt : 0;
      throw response.status < 500 || code === 'mail_failed' || code === 'mail_unavailable' ? new ChainRefusal(message, code, retryAt, response.status) : new Error(message);
    }
    return value;
  }
  async refresh() {
    const revision = this.revision, load = ++this.loads;
    try {
      const value = await this.request('chain/payouts');
      if (revision !== this.revision || load !== this.loads) return;
      if (!value || typeof value.enabled !== 'boolean' || !Array.isArray(value.networks) || !Array.isArray(value.payouts)) throw new Error();
      this.snapshot = { enabled: value.enabled,
        networks: (value.networks as ChainPayoutNetworkView[]).filter(validPayoutNetwork).filter((row, index, rows) => rows.findIndex(other => other.id === row.id) === index),
        payouts: (value.payouts as ChainPayoutView[]).filter(validPayout) };
      this.loadError = '';
      // The request reached the cashier: its payout is listed, so it is answered.
      if (this.pending && !this.busy && this.snapshot.payouts.some(payout => payout.id === this.pending!.id)) { this.remember(undefined); this.error = ''; }
    } catch { if (revision === this.revision && load === this.loads) this.loadError = t('Касса не ответила. Проверь статус чуть позже.'); }
    if (revision === this.revision && load === this.loads) this.emit();
  }
  /**
   * Sends a confirmed request. While an earlier request has no answer only that same request is sent again.
   * Returns the payout, also when the answer was lost but the list loaded after it shows the payout; nothing when the cashier refused
   * or did not answer (the error says which; without an answer the request stays to be sent again). For a wallet the casino does not know yet
   * nothing is made: a letter with a code is asked for, and the same request goes again with the code.
   */
  async submit(request: ChainPayoutRequest, code = ''): Promise<ChainPayoutView | undefined> {
    if (this.busy || !this.account || !validRequest(request)) return undefined;
    if (this.pending && JSON.stringify(this.pending) !== JSON.stringify(request)) {
      this.error = t('Сначала отправь ещё раз заявку, на которую не пришёл ответ.'); this.emit(); return undefined;
    }
    const revision = this.revision, resent = !!this.pending;
    this.remember(request, Date.now()); this.busy = true; this.error = ''; this.emit();
    let payout: ChainPayoutView | undefined;
    try {
      const challenge = this.letter?.request.id === request.id ? this.letter.challenge : '';
      const value = await this.request('chain/payouts', { ...request, ...(challenge && code ? { challenge, code } : {}) });
      if (revision !== this.revision) return undefined;
      if (!validPayout(value) || value.id !== request.id) throw new Error(t('Касса не ответила. Проверь статус чуть позже.'));
      this.remember(undefined); this.letter = undefined; payout = value;
    } catch (error) {
      if (revision !== this.revision) return undefined;
      if (error instanceof ChainRefusal && error.code === 'confirm_address') {
        try { payout = await this.askCode(request, resent); }
        catch (failure) { this.error = failure instanceof Error ? failure.message : t('Касса не ответила. Проверь статус чуть позже.'); }
        if (revision !== this.revision) return undefined;
      } else if (error instanceof ChainRefusal) {
        this.remember(undefined); this.error = error.message;
        // The code was right and is used up, so whatever is asked next starts without one. After too many requests or a lost sign-in it was
        // not looked at and still works.
        if (error.code !== 'signup_code_invalid' && error.status !== 429 && error.status !== 401) this.letter = undefined;
      }
      else this.error = (error instanceof Error ? error.message + ' ' : '') + t('Заявка сохранена: отправь её ещё раз, второго вывода не будет.');
    }
    this.busy = false;
    await this.refresh();
    if (revision !== this.revision) return undefined;
    // Without an answer the list decides: the payout listed under the request's id was made.
    return payout ?? (this.pending ? undefined : this.snapshot?.payouts.find(row => row.id === request.id));
  }
  /** Asks for the letter of this request, also for another one once resendAt has come. */
  async sendLetter(request: ChainPayoutRequest) {
    if (this.busy || !this.account || this.letter?.request.id !== request.id || Date.now() < this.letter.resendAt) return;
    const revision = this.revision;
    this.busy = true; this.error = ''; this.emit();
    await this.askLetter(request);
    if (revision !== this.revision) return;
    this.busy = false; this.emit();
  }
  /**
   * The cashier wants a code for this request. One sent before may still be on its way with a code of its own, so its id is voided first and
   * the code is asked for under a new one; a payout it made after all is the answer.
   */
  private async askCode(request: ChainPayoutRequest, resent: boolean): Promise<ChainPayoutView | undefined> {
    const revision = this.revision;
    if (resent) {
      const value = await this.request('chain/payouts/' + request.id + '/void', {}) as ChainPayoutVoid;
      if (value?.voided === false && validPayout(value.payout) && value.payout.id === request.id) { this.remember(undefined); this.letter = undefined; return value.payout; }
      if (value?.voided !== true) throw new Error(t('Касса не ответила. Проверь статус чуть позже.'));
      request = { ...request, id: crypto.randomUUID() };
    }
    if (revision !== this.revision) return undefined;
    this.remember(undefined);
    await this.askLetter(request);
    return undefined;
  }
  private async askLetter(request: ChainPayoutRequest) {
    const revision = this.revision, last = this.letter;
    const known = last && last.request.network === request.network && last.request.address === request.address ? last.challenge : '';
    this.letter = { request, challenge: known, resendAt: 0 };
    try {
      const value = await this.request('chain/payouts/letter', { id: request.id, network: request.network, address: request.address, ...(known ? { challenge: known } : {}) });
      if (revision !== this.revision) return;
      // The wallet became known meanwhile: the request, maybe under a new id, goes without a code.
      if (value?.known === true) { this.letter = { request, challenge: '', resendAt: 0, known: true }; return; }
      if (typeof value?.challenge !== 'string' || !Number.isSafeInteger(value.retryIn)) throw new Error(t('Касса не ответила. Проверь статус чуть позже.'));
      this.letter = { request, challenge: value.challenge, resendAt: Date.now() + value.retryIn * 1000 };
    } catch (error) {
      if (revision !== this.revision) return;
      this.letter = { request, challenge: known, resendAt: error instanceof ChainRefusal ? error.retryAt : 0 };
      this.error = error instanceof Error ? error.message : t('Касса не ответила. Проверь статус чуть позже.');
    }
  }
  /**
   * «Не отправлять заявку»: the server voids the id of the request without an answer, so it never makes a payout, also if it is still on its
   * way. If the request had already made a payout, the server answers with it and nothing is voided. Returns 'voided', that payout, or nothing
   * when the server did not answer or refused (the error says why; the request stays to be sent again or dropped again).
   */
  async discard(): Promise<'voided' | ChainPayoutView | undefined> {
    if (!this.discardable || !this.account) return undefined;
    const revision = this.revision, request = this.pending!;
    this.busy = true; this.voiding = true; this.error = ''; this.emit();
    let result: 'voided' | ChainPayoutView | undefined;
    try {
      const value = await this.request('chain/payouts/' + request.id + '/void', {}) as ChainPayoutVoid;
      if (revision !== this.revision) return undefined;
      if (value?.voided === true && value.payout === null) result = 'voided';
      else if (value?.voided === false && validPayout(value.payout) && value.payout.id === request.id) result = value.payout;
      else throw new Error(t('Касса не ответила. Проверь статус чуть позже.'));
      this.remember(undefined);
    } catch (error) {
      if (revision !== this.revision) return undefined;
      this.error = error instanceof Error ? error.message : t('Касса не ответила. Проверь статус чуть позже.');
    }
    // voiding stays on while the list reloads: a payout the void found is announced by the cashier as found, not as a new request.
    this.busy = false;
    await this.refresh();
    if (revision !== this.revision) return undefined;
    this.voiding = false; this.emit();
    return result;
  }
  /** Takes back a payout the server says can still be cancelled; the money returns to the balance. */
  async cancel(id: string) {
    if (this.busy || this.cancelling || !this.account || !this.snapshot?.payouts.some(payout => payout.id === id && payout.cancellable)) return false;
    const revision = this.revision;
    this.cancelling = id; this.error = ''; this.emit();
    let done = false;
    try { await this.request('chain/payouts/' + id + '/cancel', {}); done = true; }
    catch (error) { if (revision === this.revision) this.error = error instanceof Error ? error.message : t('Касса не ответила. Проверь статус чуть позже.'); }
    if (revision !== this.revision) return false;
    this.cancelling = '';
    await this.refresh();
    return done;
  }
}

export const chainPayouts = new ChainPayoutClient();
