import { readFileSync } from 'node:fs';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import { validCryptoWallet } from '../../src/shared/cryptoWallet';
import { CryptoError } from '../crypto/config';
import type { PaymentCredits } from './credits';
import { serviceSignature, validateServiceSecret } from './protocol';

export type PaymentClientConfig = { url: string; requestSecret: string; eventSecret: string };
export function paymentClientConfig(env: NodeJS.ProcessEnv = process.env): PaymentClientConfig {
  const secret = (name: string) => env[name + '_FILE'] ? readFileSync(env[name + '_FILE']!, 'utf8').trim() : env[name] ?? '';
  const config = { url: env.PAYMENTS_SERVICE_URL ?? '', requestSecret: secret('PAYMENTS_REQUEST_SECRET'), eventSecret: secret('PAYMENTS_EVENT_SECRET') };
  if (config.url) {
    const url = new URL(config.url);
    if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid private payment service URL');
    validateServiceSecret(config.requestSecret); validateServiceSecret(config.eventSecret);
  } else if (config.requestSecret || config.eventSecret) throw new Error('Configure PAYMENTS_SERVICE_URL with the service secrets');
  return config;
}
/** ok: the cashier works; mute: it does, but its messages to the owner do not arrive; down: it does not. */
export type CashierWork = 'ok' | 'mute' | 'down';
/** Players of a hall wait for each other while this is asked, and a match that is not looked after for 15 s is stopped (server/pvp/store.ts). */
const UNSETTLED_MS = 3000;
/** The answer about the payment service is asked anew after this time, however often somebody outside asks. */
const WORKS_MS = 5000;
export class PaymentClient {
  readonly ready = Promise.resolve();
  private asked?: { at: number; answer: Promise<CashierWork> };
  constructor(readonly config: PaymentClientConfig, private credits: PaymentCredits, private fetcher: typeof fetch = fetch) {}
  private async call(action: string, userId: string, value?: unknown, timeout = 17000) {
    if (!this.config.url) throw new CryptoError(503, 'Криптовалютные платежи еще не подключены.');
    if (userId && !gameAccountId(userId)) throw new CryptoError(400, 'Некорректный игрок.');
    const path = userId ? '/internal/users/' + userId + '/' + action : '/internal/' + action;
    const method = value === undefined ? 'GET' : 'POST', body = value === undefined ? '' : JSON.stringify(value), timestamp = String(Date.now());
    let response: Response, row: any;
    try {
      response = await this.fetcher(new URL(path, this.config.url), { method, ...(body ? { body } : {}), redirect: 'error', signal: AbortSignal.timeout(timeout), headers: {
        'Content-Type': 'application/json', 'x-royal-payments-timestamp': timestamp,
        'x-royal-payments-signature': serviceSignature(this.config.requestSecret, 'request', timestamp, method, path, body),
      } });
      const text = await response.text(); if (text.length > (action.startsWith('admin/')?1048576:128000)) throw new Error('Payment response too large'); row = JSON.parse(text);
    } catch { throw new CryptoError(503, 'Платежный сервис временно недоступен. Проверь ту же операцию позже.'); }
    if (!response.ok) throw new CryptoError([400, 401, 403, 404, 409, 429, 503].includes(response.status) ? response.status : 503,
      typeof row.error === 'string' && /[а-я]/i.test(row.error) ? row.error : 'Платежный сервис не подтвердил операцию.');
    return row;
  }
  /** The payment service answers and all its loops work (GET /healthz/loops). A service that is not connected does not. */
  works(): Promise<CashierWork> {
    const now = Date.now();
    if (!this.asked || now - this.asked.at >= WORKS_MS) this.asked = { at: now, answer: this.loops() };
    return this.asked.answer;
  }
  private async loops(): Promise<CashierWork> {
    if (!this.config.url) return 'down';
    try {
      const response = await this.fetcher(new URL('/healthz/loops', this.config.url), { redirect: 'error', signal: AbortSignal.timeout(8000) });
      const row = await response.json() as { ok?: unknown; silent?: unknown; mute?: unknown };
      if (response.ok && row?.ok === true) return 'ok';
      console.error(JSON.stringify({ event: 'cashier-not-working', silent: Array.isArray(row?.silent) ? row.silent.slice(0, 12).map(part => String(part).slice(0, 20)) : [] }));
      if (row?.mute === true && Array.isArray(row.silent) && !row.silent.length) return 'mute';
    } catch { console.error(JSON.stringify({ event: 'cashier-not-answering' })); }
    return 'down';
  }
  async snapshot(userId: string) {
    if (!this.config.url) return { state: 'disabled' as const };
    const row = await this.call('snapshot', userId);
    if (!validCryptoWallet(row)) throw new CryptoError(503, 'Платежный баланс не подтвержден.');
    if (row.state === 'disabled') return row;
    const local = await this.credits.snapshot(userId);
    if (local.balanceUnits !== row.balanceUnits || local.reservedUnits !== row.reservedUnits) throw new CryptoError(503, 'Подтвержденный платеж обновляет баланс. Повтори проверку позже.');
    return { ...row, ...local };
  }
  chain(id: string) {
    return this.config.url ? this.call('chain', id) : Promise.resolve({ enabled: false, minDepositUnits: '1000000', pooledUnits: '0', networks: [], searches: [], deposits: [] });
  }
  chainSearch(id: string, value: unknown) {
    if (!this.config.url) throw new CryptoError(503, 'Пополнение криптовалютой пока не подключено для этого аккаунта.');
    return this.call('chain/search', id, value);
  }
  /** Money of the player from deposits that are not final on their network yet, in ledger units (server/cash/duels.ts). */
  async chainUnsettled(id: string): Promise<bigint> {
    if (!this.config.url) return 0n;
    const units = (await this.call('chain/unsettled', id, undefined, UNSETTLED_MS))?.units;
    if (!nileUnits(units)) throw new CryptoError(503, 'Платежный сервис не подтвердил операцию.');
    return BigInt(units);
  }
  chainPayouts(id: string) {
    return this.config.url ? this.call('chain/payouts', id) : Promise.resolve({ enabled: false, networks: [], payouts: [] });
  }
  /** fundUnits: what the cash balance of the games already gave up for this payout; only server/cash passes it, never the request of a browser. */
  chainPayout(id: string, value: Record<string, unknown>, fundUnits = 0n) {
    if (!this.config.url) throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    const { fundUnits: _foreign, ...request } = value;
    return this.call('chain/payouts', id, { ...request, ...(fundUnits ? { fundUnits: String(fundUnits) } : {}) });
  }
  /** Whether the player's money may go to this wallet without a code from a letter; the payment service has the deposits and earlier answers. */
  async chainPayoutAddress(id: string, value: { id: string; network: string; address: string }): Promise<boolean> {
    if (!this.config.url) throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    return (await this.call('chain/payouts/address', id, value))?.known === true;
  }
  /** The player confirmed the wallet with a code from a letter (server/payoutConfirmation.ts). */
  async chainPayoutAddressConfirm(id: string, value: { network: string; address: string }): Promise<void> {
    if (!this.config.url) throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    if ((await this.call('chain/payouts/address/confirm', id, value))?.known !== true) throw new CryptoError(503, 'Платежный сервис не подтвердил операцию.');
  }
  chainPayoutCancel(id: string, payoutId: string) {
    if (!this.config.url) throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    if (!gameAccountId(payoutId)) throw new CryptoError(400, 'Некорректная заявка на вывод.');
    return this.call('chain/payouts/' + payoutId + '/cancel', id, {});
  }
  chainPayoutVoid(id: string, requestId: string) {
    if (!this.config.url) throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    if (!gameAccountId(requestId)) throw new CryptoError(400, 'Некорректная заявка на вывод.');
    return this.call('chain/payouts/' + requestId + '/void', id, {});
  }
  /** The debit with this id was made, or never will be (server/cash). */
  adjustmentVoid(id: string, adjustmentId: string) {
    if (!gameAccountId(adjustmentId)) throw new CryptoError(400, 'Некорректная корректировка.');
    return this.call('adjustments/' + adjustmentId + '/void', id, {});
  }
  admin(action:'report'|'adjust'|'chain-status'|'chain-resume'|'chain-payout-approve'|'chain-payout-reject'|'chain-payout-resume'|'chain-payout-mark-paid'|'chain-payout-cancel-stuck'|'chain-deposit-credit'|'chain-deposit-freeze'|'chain-deposit-resolve'|'chain-deposit-writeoff-view'|'chain-deposit-writeoff'|'chain-deposit-writeoff-due'|'chain-deposit-writeoff-leave'|'chain-deposit-return'|'chain-limit-set'|'chain-casino'|'chain-casino-request'|'chain-casino-send'|'chain-casino-cancel',actorId:string,value:unknown){ return this.call('admin/'+action,'',{actorId,value}); }
}
