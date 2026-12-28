import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import { redeemPromo } from '../network/PromoCode';
import { t, translateMessage } from '../i18n/index';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { validDailyChest, validPlayerPromoList, type DailyChest, type PlayerPromo, type PromoRedeemResult } from '../shared/promoContract';
import { progression } from './ProgressionClient';
import { demoWallet } from './WalletClient';

/** Personal promo codes of the signed-in player. The server decides ownership, terms and rewards. */
export class PromoClient extends EventTarget {
  accountId: string | null = null;
  promos: PlayerPromo[] = [];
  private grantCodes: Record<string, string> = {};
  busy = false;
  private epoch = 0;
  constructor() {
    super();
    if (typeof window !== 'undefined') window.addEventListener('royal-account', event => this.setAccount((event as CustomEvent<string | null>).detail));
  }
  private notify() { this.dispatchEvent(new Event('change')); }
  setAccount(account: string | null) {
    if (account === this.accountId) return;
    this.epoch++; this.accountId = account; this.promos = []; this.grantCodes = {}; this.busy = false; this.notify();
    if (account) void this.refresh();
  }
  /** Package ids of promo free spins, so "My rewards" can name their origin. */
  grantCode(grantId: string) { return this.grantCodes[grantId] ?? this.promos.find(p => p.rewardGrantId === grantId)?.code; }
  async refresh() {
    const account = this.accountId, epoch = this.epoch;
    if (!account) return;
    try {
      const response = await fetch(apiUrl('/api/promo'), { credentials: API_CREDENTIALS, cache: 'no-store', headers: { [WALLET_ACCOUNT_HEADER]: account } });
      const data = await response.json();
      if (epoch !== this.epoch || !response.ok || !validPlayerPromoList(data)) return;
      this.promos = data.promos; this.grantCodes = data.grantCodes; this.notify();
    } catch { /* The list is informational; entering a code still works. */ }
  }
  async dailyChest(openDay?: number): Promise<DailyChest> {
    const account = this.accountId, epoch = this.epoch;
    if (!account) throw Error(t('Войди в аккаунт, чтобы ввести промокод.'));
    const response = await fetch(apiUrl('/api/promo/chest'), {
      method: 'POST', credentials: API_CREDENTIALS, cache: 'no-store', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', [WALLET_ACCOUNT_HEADER]: account },
      body: JSON.stringify(openDay === undefined ? { action: 'check' } : { action: 'open', dayStartedAt: openDay }),
    });
    const result = await response.json();
    if (epoch !== this.epoch) throw Error(t('Войди в аккаунт, чтобы ввести промокод.'));
    if (!response.ok && typeof result?.error === 'string') throw Error(translateMessage(result.error));
    if (!response.ok || !validDailyChest(result)) throw Error(t('Сундуки сейчас недоступны.'));
    if (result.state === 'opened') void this.refresh();
    return result;
  }
  async redeem(code: string): Promise<PromoRedeemResult> {
    const account = this.accountId, epoch = this.epoch;
    if (!account) throw Error(t('Войди в аккаунт, чтобы ввести промокод.'));
    this.busy = true; this.notify();
    try {
      const data = await redeemPromo(account, code);
      if (epoch === this.epoch) {
        this.promos = [data.promo, ...this.promos.filter(p => p.id !== data.promo.id)];
        if (data.promo.rewardGrantId) void progression.refresh();
        void demoWallet.refresh();
      }
      return data;
    } finally { if (epoch === this.epoch) { this.busy = false; this.notify(); } }
  }
}

export const promoCodes = new PromoClient();
