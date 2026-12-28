import { API_CREDENTIALS, apiUrl, cashGamesShown } from '../network/apiBase';
import { isUserMessage, t as translateText } from '../i18n/index';
import { FREE_SPIN_NOMINAL_UNITS, rewardGames, validProgressionSnapshot, validRewardSpinRequest, validRewardSpinResult,
  type ProgressionSnapshot, type ProgressionGrant, type RewardGame, type RewardSpinRequest, type RewardSpinResult } from '../shared/progression';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { demoWallet } from './WalletClient';

const owner = 'progression';
const uncertain = () => translateText('Ответ бесплатного спина не подтверждён. Повтори проверку той же операции.');
type RecoveryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export class ProgressionClient extends EventTarget {
  accountId: string | null = null;
  initialPublicLevel?: number;
  snapshot?: ProgressionSnapshot;
  pending?: RewardSpinRequest;
  last?: RewardSpinResult;
  lastOperation?: RewardSpinRequest;
  busy = false;
  loading = false;
  recoveryBlocked = false;
  error = '';
  freeNominal: string | null = null;
  private epoch = 0;
  private readVersion = 0;
  private request?: AbortController;
  private refreshAgain = false;
  private held = false;
  private acknowledgedRewards = new Set<number>();
  constructor(private recoveryStorage?: RecoveryStorage) { super(); }
  private get storage() { return this.recoveryStorage ?? globalThis.sessionStorage; }
  private key(account = this.accountId) { return `royal-reward-spin:${account}`; }
  private notify() { this.dispatchEvent(new Event('change')); }
  private lock() { demoWallet.setExternalBusy(owner, this.held || this.busy || !!this.pending || this.recoveryBlocked); }
  /** Keeps paid stakes waiting while free spins are used over an open game. */
  holdGames(held: boolean) { this.held = held; this.lock(); }
  get walletBlocked() { return demoWallet.busy || !!demoWallet.pending || demoWallet.hasExternalBusy(owner); }

  rememberInitialPublicLevel(account: string | undefined, level: number) {
    if (!account || account !== this.accountId || this.initialPublicLevel !== undefined ||
      !Number.isInteger(level) || level < 1 || level > 100) return;
    this.initialPublicLevel = level;
    this.notify();
  }

  setAccount(account: string | null) {
    if (account === this.accountId) return;
    this.epoch++; this.readVersion++; this.request?.abort(); this.request = undefined;
    this.accountId = account; this.snapshot = undefined; this.pending = undefined; this.last = undefined; this.lastOperation = undefined;
    this.initialPublicLevel = undefined;
    this.acknowledgedRewards.clear();
    this.freeNominal = null;
    this.busy = this.loading = this.refreshAgain = this.recoveryBlocked = false; this.error = '';
    if (account) {
      try {
        const nominal = this.storage.getItem(`royal-reward-funding:${account}`);
        if (nominal && (FREE_SPIN_NOMINAL_UNITS as readonly string[]).includes(nominal)) this.freeNominal = nominal;
        const saved = this.storage.getItem(this.key());
        if (saved) {
          const operation: unknown = JSON.parse(saved);
          if (!validRewardSpinRequest(operation)) throw Error('invalid_saved_reward_spin');
          this.pending = operation;
        }
      } catch {
        this.recoveryBlocked = true;
        this.error = translateText('Не удалось восстановить бесплатный спин. Проверь данные перед игрой.');
      }
    }
    this.lock(); this.notify();
    if (account) void this.refresh();
  }

  async refresh() {
    if (!this.accountId) return;
    if (this.loading || this.busy) { this.refreshAgain = true; return; }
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
      if (!this.pending && !this.recoveryBlocked) this.error = '';
    } catch {
      if (epoch === this.epoch && version === this.readVersion && !this.pending && !this.recoveryBlocked) {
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

  get spinGrants(): ProgressionGrant[] {
    const snapshot = this.snapshot;
    return snapshot ? [...snapshot.grants, ...snapshot.bonusTrack?.earned.flatMap(b => b.grant ?? []) ?? []] : [];
  }

  async selectBonus(id: string, choice: number) {
    const account = this.accountId, epoch = this.epoch;
    if (!account || this.busy || !this.snapshot?.bonusTrack?.earned.some(b => b.id === id && b.choice === null)) return;
    this.request?.abort(); this.request = undefined; this.loading = false; this.readVersion++;
    this.busy = true; this.notify();
    let refused = '';
    try {
      const result = await fetch(apiUrl('/api/progression/bonus-choice'), {
        method: 'POST', credentials: API_CREDENTIALS, cache: 'no-store', signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json', [WALLET_ACCOUNT_HEADER]: account },
        body: JSON.stringify({ id, choice }),
      });
      if (result.status === 409) refused = (await result.json()).error;
    } catch {
      // A lost response is resolved by reading the same server-issued offer below.
    } finally {
      if (epoch === this.epoch) {
        this.busy = false; this.refreshAgain = false;
        await this.refresh();
      }
    }
    if (epoch !== this.epoch) return;
    const saved = this.snapshot?.bonusTrack?.earned.find(b => b.id === id)?.choice;
    if (saved == null) throw Error(translateText(refused || 'Не удалось подтвердить выбор. Обнови награды.'));
    if (saved !== choice) throw Error(translateText('В другой вкладке уже выбран другой пакет.'));
  }

  chooseFunding(nominal: string | null) {
    if (nominal !== null && !(FREE_SPIN_NOMINAL_UNITS as readonly string[]).includes(nominal)) throw Error('invalid_reward_nominal');
    if (this.busy || this.pending) return;
    this.freeNominal = nominal;
    try { if (nominal) this.storage.setItem(`royal-reward-funding:${this.accountId}`, nominal);
      else this.storage.removeItem(`royal-reward-funding:${this.accountId}`); } catch { /* Preference persistence is optional. */ }
    this.notify();
  }
  async spin(grantId: string, gameId?: RewardGame) {
    if (this.pending) throw Error(translateText('Сначала проверь предыдущий бесплатный спин.'));
    return this.send({ id: crypto.randomUUID(), grantId, ...(gameId ? { gameId } : {}) });
  }
  async retry() {
    if (!this.pending) return;
    return this.send(this.pending);
  }
  private message(error: unknown) {
    return error instanceof Error && isUserMessage(error.message) ? translateText(error.message) : uncertain();
  }
  private async send(operation: RewardSpinRequest): Promise<RewardSpinResult> {
    if (!this.accountId) throw Error(translateText('Войди в аккаунт, чтобы открыть уровни.'));
    if (this.busy) throw Error(translateText('Дождись завершения бесплатного спина.'));
    if (this.recoveryBlocked) throw Error(this.error);
    if (this.walletBlocked) throw Error(translateText('Сначала проверь незавершённую операцию в другой игре.'));
    if (!validRewardSpinRequest(operation)) throw Error(translateText('Некорректный запрос бесплатного спина.'));
    if (this.pending && (operation.id !== this.pending.id || operation.grantId !== this.pending.grantId || operation.gameId !== this.pending.gameId)) {
      throw Error(translateText('Сначала проверь предыдущий бесплатный спин.'));
    }
    const account = this.accountId, epoch = this.epoch, key = this.key(), storage = this.storage;
    try { storage.setItem(key, JSON.stringify(operation)); }
    catch { throw Error(translateText('Разреши хранилище браузера для сохранения бесплатного спина.')); }
    this.request?.abort(); this.request = undefined; this.loading = false; this.readVersion++;
    this.pending = operation; this.busy = true; this.error = ''; this.lock(); this.notify();
    try {
      const response = await fetch(apiUrl('/api/progression/spins'), { method: 'POST', credentials: API_CREDENTIALS, cache: 'no-store',
        headers: { 'Content-Type': 'application/json', [WALLET_ACCOUNT_HEADER]: account },
        body: JSON.stringify(operation), signal: AbortSignal.timeout(15000) });
      const result = await response.json();
      if (epoch !== this.epoch) throw Error(translateText('Аккаунт изменился. Проверь бесплатный спин после входа в прежний аккаунт.'));
      if (!response.ok) {
        if ([400, 403, 404, 409].includes(response.status) && result?.rejected === true) {
          storage.removeItem(key); this.pending = undefined;
        }
        throw Error(result?.error ?? uncertain());
      }
      const grant = this.spinGrants.find(value => value.id === operation.grantId);
      if (!validRewardSpinResult(result) || result.id !== operation.id || result.grantId !== operation.grantId
        || !('balance' in result.wallet) || result.wallet.asset === 'USDT_NILE_TEST'
        || result.gameId !== operation.gameId || operation.gameId && result.gameRound.gameId !== operation.gameId
        || grant && (!rewardGames(grant).includes(result.gameRound.gameId as RewardGame)
          || BigInt(result.gameRound.stakeUnits) * 10000n !== BigInt(grant.stakeUnits))) throw Error(uncertain());
      // The win goes to the balance the games use. While the page still shows the other one, the wallet asks for itself and turns the page.
      // A server without the word pays every free spin to the test balance.
      if ((result as { money?: string }).money === 'cash' === cashGamesShown()) demoWallet.acceptExternalWallet(account, result.wallet);
      else void demoWallet.refresh();
      this.last = result;
      this.lastOperation = operation;
      this.dispatchEvent(new CustomEvent('settlement', { detail: { accountId: account, operation, result } }));
      if (grant) grant.remaining = Math.min(grant.remaining, result.remaining);
      storage.removeItem(key); this.pending = undefined; this.error = ''; this.readVersion++;
      return result;
    } catch (error) {
      const message = this.message(error);
      if (epoch === this.epoch) this.error = message;
      throw Error(message);
    } finally {
      if (epoch === this.epoch) {
        this.busy = false; this.lock(); this.notify(); this.refreshAgain = false;
        if (!this.pending) void this.refresh();
      }
    }
  }
}

export const progression = new ProgressionClient();
demoWallet.addEventListener('change', () => progression.setAccount(demoWallet.accountId));
demoWallet.addEventListener('settlement', () => { void progression.refresh(); });
