import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import { t as translateText } from '../i18n/index';
import { validProgressionSnapshot, type ProgressionSnapshot } from '../shared/progression';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { demoWallet } from './WalletClient';


export class ProgressionClient extends EventTarget {
  accountId: string | null = null;
  initialPublicLevel?: number;
  snapshot?: ProgressionSnapshot;
  loading = false;
  error = '';
  private epoch = 0;
  private readVersion = 0;
  private request?: AbortController;
  private refreshAgain = false;
  private acknowledgedRewards = new Set<number>();
  private notify() { this.dispatchEvent(new Event('change')); }

  rememberInitialPublicLevel(account: string | undefined, level: number) {
    if (!account || account !== this.accountId || this.initialPublicLevel !== undefined ||
      !Number.isInteger(level) || level < 1 || level > 100) return;
    this.initialPublicLevel = level;
    this.notify();
  }

  setAccount(account: string | null) {
    if (account === this.accountId) return;
    this.epoch++; this.readVersion++; this.request?.abort(); this.request = undefined;
    this.accountId = account; this.snapshot = undefined;
    this.initialPublicLevel = undefined;
    this.acknowledgedRewards.clear();
    this.loading = this.refreshAgain = false; this.error = '';
    this.notify();
    if (account) void this.refresh();
  }

  async refresh() {
    if (!this.accountId) return;
    if (this.loading) { this.refreshAgain = true; return; }
    const account = this.accountId, epoch = this.epoch, version = ++this.readVersion;
    const request = new AbortController(); this.request = request; this.loading = true; this.notify();
    const timer = setTimeout(() => request.abort(), 10000);
    try {
      const response = await fetch(apiUrl('/api/progression'), { credentials: API_CREDENTIALS, cache: 'no-store',
        headers: { [WALLET_ACCOUNT_HEADER]: account }, signal: request.signal });
      const data: unknown = await response.json();
      if (epoch !== this.epoch || version !== this.readVersion) return;
      if (!response.ok || !validProgressionSnapshot(data) || data.accountId !== account) throw Error('invalid_progression_snapshot');
      this.snapshot = { ...data, pendingRewardLevels: data.pendingRewardLevels?.filter(level => !this.acknowledgedRewards.has(level)) };
      this.error = '';
    } catch {
      if (epoch === this.epoch && version === this.readVersion) {
        this.error = translateText('Не удалось подтвердить уровни. Обнови данные.');
      }
    } finally {
      clearTimeout(timer);
      if (epoch === this.epoch && version === this.readVersion) {
        this.request = undefined; this.loading = false; this.notify();
        if (this.refreshAgain) { this.refreshAgain = false; void this.refresh(); }
      }
    }
  }

  async acknowledgeReward(level: number) {
    const account = this.accountId, epoch = this.epoch;
    if (!account || !this.snapshot?.pendingRewardLevels?.includes(level)) return;
    const response = await fetch(apiUrl('/api/progression/reward-notices'), {
      method: 'POST', credentials: API_CREDENTIALS, cache: 'no-store', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', [WALLET_ACCOUNT_HEADER]: account },
      body: JSON.stringify({ level }),
    });
    if (!response.ok) throw Error('reward_notice_unconfirmed');
    if (epoch !== this.epoch) return;
    this.acknowledgedRewards.add(level);
    if (this.snapshot) this.snapshot = { ...this.snapshot,
      pendingRewardLevels: this.snapshot.pendingRewardLevels?.filter(value => value !== level) };
    this.notify();
  }
}

export const progression = new ProgressionClient();
demoWallet.addEventListener('change', () => progression.setAccount(demoWallet.accountId));
demoWallet.addEventListener('settlement', () => { void progression.refresh(); });
