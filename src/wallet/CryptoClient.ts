import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import { isUserMessage, t as translateText } from '../i18n/index';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { validCryptoWallet, type CryptoWallet } from '../shared/cryptoWallet';
import type { GameInput } from '../shared/gameCore';
import type { UsdtGameId, UsdtRequest, UsdtRound } from '../shared/usdtWallet';

/** The money balance of the cashier. Transfers and withdrawals are in ChainClient.ts. */
export class CryptoClient extends EventTarget {
  accountId: string | null = null; wallet?: CryptoWallet; error = ''; private epoch = 0; private revision = 0;
  /** Read by the published Royal Coins package (GameHostContract.ts): nothing is ever staked from this balance directly. */
  readonly pending: UsdtRequest | undefined = undefined; readonly busy: boolean = false;
  private notify() { this.dispatchEvent(new Event('change')); }
  setAccount(id: string | null) {
    if (id === this.accountId) return;
    this.epoch++; this.revision++; this.accountId = id; this.wallet = undefined; this.error = '';
    if (id) void this.refresh();
    this.notify();
  }
  private async request(accountId: string) {
    const epoch = this.epoch;
    const response = await fetch(apiUrl('/api/crypto-wallet'), { cache: 'no-store', credentials: API_CREDENTIALS,
      headers: { [WALLET_ACCOUNT_HEADER]: accountId }, signal: AbortSignal.timeout(20000) });
    const value = await response.json();
    if (epoch !== this.epoch) throw new Error(translateText('Аккаунт изменился. Проверь операцию после входа.'));
    if (!response.ok) throw Object.assign(new Error(typeof value.error === 'string' ? value.error : translateText('Операция не подтверждена.')), { status: response.status });
    return value;
  }
  async refresh() {
    if (!this.accountId) return;
    const epoch = this.epoch, revision = ++this.revision;
    try {
      const row = await this.request(this.accountId);
      if (!validCryptoWallet(row)) throw new Error(translateText('Не удалось подтвердить баланс.'));
      if (epoch !== this.epoch || revision !== this.revision) return;
      this.wallet = row; this.error = '';
    } catch (error) { if (epoch === this.epoch && revision === this.revision) { this.wallet = undefined; this.error = this.message(error); } }
    this.notify();
  }
  private message(error: unknown) { return error instanceof Error && isUserMessage(error.message) ? translateText(error.message) : translateText('Ответ не получен. Проверь ту же операцию позже.'); }
  async play(_game: UsdtGameId, _input: GameInput, _stakeUnits: string): Promise<{ round: UsdtRound }> {
    throw new Error(translateText('Операция не подтверждена.'));
  }
}
export const cryptoWallet = new CryptoClient();
