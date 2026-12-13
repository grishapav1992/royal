import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import { t } from '../i18n/index';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { nileUnits } from '../shared/nileWallet';

export type ChainToken = { symbol: 'USDC' | 'USDT'; contract: string };
export type ChainNetworkView = { id: string; name: string; paused: boolean; lookbackMinutes: number; tokens: ChainToken[]; address: string };
/** The latest search of a network: running, or ended in the last day (found or not). */
export type ChainSearch = { network: string; startedAt: number; expiresAt: number; found: boolean; active: boolean };
export type ChainDepositState = 'credited' | 'below_minimum' | 'review';
export type ChainDeposit = { network: string; networkName: string; token: string; units: string; state: ChainDepositState; txHash: string;
  operationId: string | null; createdAt: number };
export type ChainSnapshot = { enabled: boolean; minDepositUnits: string; pooledUnits: string; networks: ChainNetworkView[]; searches: ChainSearch[]; deposits: ChainDeposit[] };

const NETWORK_ID = /^[a-z][a-z0-9-]{1,31}$/, ADDRESS = /^0x[0-9a-fA-F]{40}$/, TX = /^0x[0-9a-fA-F]{64}$/;
const STATES: ChainDepositState[] = ['credited', 'below_minimum', 'review'];
const time = (value: unknown) => Number.isSafeInteger(value) && (value as number) > 0;
const validToken = (row: ChainToken) => !!row && ['USDC', 'USDT'].includes(row.symbol) && typeof row.contract === 'string' && ADDRESS.test(row.contract);
const validName = (name: unknown) => typeof name === 'string' && name.trim().length > 0 && name.length <= 40;
const validNetwork = (row: ChainNetworkView) => !!row && typeof row.id === 'string' && NETWORK_ID.test(row.id) && validName(row.name)
  && typeof row.paused === 'boolean' && Number.isSafeInteger(row.lookbackMinutes) && row.lookbackMinutes > 0 && row.lookbackMinutes <= 1440
  && typeof row.address === 'string' && ADDRESS.test(row.address) && Array.isArray(row.tokens) && row.tokens.length > 0 && row.tokens.every(validToken);
const validSearch = (row: ChainSearch) => !!row && typeof row.network === 'string' && NETWORK_ID.test(row.network)
  && time(row.startedAt) && time(row.expiresAt) && typeof row.found === 'boolean' && typeof row.active === 'boolean';
const validDeposit = (row: ChainDeposit) => !!row && typeof row.network === 'string' && NETWORK_ID.test(row.network) && validName(row.networkName)
  && ['USDC', 'USDT'].includes(row.token) && nileUnits(row.units) && STATES.includes(row.state) && typeof row.txHash === 'string' && TX.test(row.txHash)
  && (row.operationId === null || typeof row.operationId === 'string') && time(row.createdAt);

/**
 * Transfers to the player's own deposit address. The server derives the address, finds transfers and credits them;
 * the browser only shows the address and tells the server when to look («Я отправил перевод»).
 */
export class ChainClient extends EventTarget {
  account: string | null = null; snapshot?: ChainSnapshot; busy = false; error = '';
  private revision = 0;
  /** Number of the latest refresh: the periodic refresh and the one after a press can answer out of order. */
  private loads = 0;
  setAccount(account: string | null) {
    if (account === this.account) return;
    this.revision++; this.account = account; this.snapshot = undefined; this.busy = false; this.error = '';
    this.emit();
  }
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
    if (!response.ok) throw new Error(typeof value?.error === 'string' ? t(value.error) : t('Касса не ответила. Проверь статус чуть позже.'));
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
