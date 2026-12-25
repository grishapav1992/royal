import { existsSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { CHAINS, READ_RETRY, RpcError, writePrivateJson, type providers, type testWallets, type TestTxTerms } from './testnet';

// The public test chain survives a restart. Keep only the public identifiers needed for recovery and the test report.
// Two journals of Base Sepolia: the network setup (base-sepolia-setup.json, every transaction sent by the operator) and the Safe mode
// setup (base-sepolia-safe-setup.json, scripts/crypto-gateway/safe-setup.ts: the operator and the casino wallet send, each attempt names
// its sender). The format of the first journal is unchanged.
type Wallets = ReturnType<typeof testWallets> & { owner?: string };
type Providers = ReturnType<typeof providers>;
export type SetupAction = 'factory' | 'USDC' | 'USDT' | 'mint' | 'fund';
/**
 * Transactions of the Safe mode setup: safe-contract (a Safe 1.5.0 contract through the Safe singleton factory), safe (the Safe proxy),
 * module (the payout module v3), enable and payer (Safe transactions of the owner key: enableModule and setPayer), safe-factory (the
 * deposit factory of the Safe), usdc (the casino wallet's test USDC to the Safe), safe-mint (test USDC minted to the Safe), payer-fund
 * (test ETH for the payout key), treasury-fund (test ETH for the casino wallet: the gas of its transfer, or back to its own target after it).
 */
export type SafeSetupAction = 'safe-contract' | 'safe' | 'module' | 'enable' | 'payer' | 'safe-factory' | 'usdc' | 'safe-mint' | 'payer-fund'
  | 'treasury-fund';
export type JournalKind<A extends string> = {
  file: string;
  /** Contract creations (to null, created address) and calls (to an address, nothing created). */
  creations: readonly A[]; calls: readonly A[];
  /** The wallets the journal belongs to, all compared on every start; a journal of other wallets stops the setup. */
  wallets: readonly (keyof Wallets)[];
  /** Senders other than the operator: each attempt then names its sender; null keeps the original format (the operator sends all). */
  senders: readonly (keyof Wallets)[] | null;
};
const SETUP: JournalKind<SetupAction> = { file: 'base-sepolia-setup.json', creations: ['factory', 'USDC', 'USDT'], calls: ['mint', 'fund'],
  wallets: ['operator', 'treasury', 'gasPayer'], senders: null };
export const SAFE_JOURNAL: JournalKind<SafeSetupAction> = { file: 'base-sepolia-safe-setup.json', creations: ['module', 'safe-factory'],
  calls: ['safe-contract', 'safe', 'enable', 'payer', 'usdc', 'safe-mint', 'payer-fund', 'treasury-fund'], wallets: ['operator', 'treasury', 'gasPayer', 'owner'],
  senders: ['operator', 'treasury'] };
type Attempt<A extends string> = TestTxTerms & { action: A; hash: string; to: string | null; created: string | null; from?: string };
type Confirmed<A extends string> = Attempt<A> & { block: string; blockHash: string };
/**
 * An attempt that never left and can never be mined, kept for the record: `refused` the provider refused it and neither provider knows it;
 * `superseded` another transaction of its sender took its nonce at both providers.
 */
type Dropped<A extends string> = Attempt<A> & { reason: 'refused' | 'superseded' };
type Progress<A extends string> = Record<string, unknown> & Wallets & { chain: 'base-sepolia'; chainId: number; pending: Attempt<A> | null;
  confirmed: Confirmed<A>[]; dropped?: Dropped<A>[] };
type Receipt = { transactionHash: string; from: string; to: string | null; contractAddress: string | null;
  blockNumber: string; blockHash: string; status: string };
const hash = /^0x[0-9a-f]{64}$/;
const address = /^0x[0-9a-f]{40}$/;

export class SetupJournal<A extends string = SetupAction> {
  private readonly file: string;
  private saved: string;
  private readonly progress: Progress<A>;
  private readonly kind: JournalKind<A>;

  constructor(directory: string, wallets: Wallets, kind?: JournalKind<A>) {
    this.kind = kind ?? SETUP as unknown as JournalKind<A>;
    this.file = join(directory, this.kind.file);
    this.saved = this.read();
    const chain = 'base-sepolia', chainId = CHAINS[chain].chainId;
    const own = Object.fromEntries(this.kind.wallets.map(key => [key, wallets[key]]));
    try {
      if (!this.kind.wallets.every(key => typeof wallets[key] === 'string' && address.test(wallets[key]!))) throw Error();
      const row: Progress<A> = existsSync(this.file) ? JSON.parse(this.saved) : { ...own, chain, chainId, pending: null, confirmed: [] };
      if (row.chain !== chain || row.chainId !== chainId || !this.kind.wallets.every(key => row[key] === wallets[key]) ||
          (row.pending !== null && !this.valid(row.pending, row)) ||
          !row.confirmed.every(tx => this.valid(tx, row) && hash.test(tx.blockHash) && /^[0-9]+$/.test(tx.block)) ||
          !(row.dropped ?? []).every(tx => this.valid(tx, row) && (tx.reason === 'refused' || tx.reason === 'superseded'))) throw Error();
      this.progress = row;
    } catch { throw new Error('Проверь журнал подготовки Base Sepolia (' + this.kind.file + ') и адреса тестовых кошельков. Отправка остановлена.'); }
  }

  private valid(a: Attempt<A>, row: Wallets) {
    const senders = this.kind.senders;
    return !!a && hash.test(a.hash)
      && [a.nonce, a.tip, a.maxFee, a.gasLimit].every(n => typeof n === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(n))
      && (senders === null ? a.from === undefined : senders.some(key => row[key] === a.from)) && (
        (this.kind.creations.includes(a.action) && a.to === null && !!a.created && address.test(a.created)) ||
        (this.kind.calls.includes(a.action) && !!a.to && address.test(a.to) && a.created === null));
  }

  /** The account that sent an attempt: its own sender in a journal with several, the operator otherwise. */
  private sender(a: Attempt<A>) { return a.from ?? this.progress.operator; }

  private read() { return existsSync(this.file) ? readFileSync(this.file, 'utf8') : ''; }

  private save() {
    // Two launchers can have read the same old balances. Compare their versions under a local lock before either can send.
    const lock = this.file + '.lock';
    try { mkdirSync(lock, { mode: 0o700 }); }
    catch {
      throw new Error(`Журнал подготовки Base Sepolia ${this.kind.file} занят. Проверь, не запущена ли ещё одна подготовка. Если запуск был прерван `
        + `во время записи и подготовка не идёт, удали пустую папку ${lock} и запусти снова.`);
    }
    try {
      if (this.read() !== this.saved) throw new Error(`Журнал подготовки ${this.kind.file} изменился. Повтори запуск.`);
      writePrivateJson(this.file, this.progress);
      this.saved = this.read();
    } finally { rmdirSync(lock); }
  }

  get started() { return this.progress.confirmed.length > 0; }

  /** The newest confirmed contract of the action: a factory replaced with --new-factory is followed by its successor. */
  contract(action: A) {
    return [...this.progress.confirmed].reverse().find(tx => tx.action === action)?.created;
  }

  get retry() { return this.progress.pending ?? undefined; }

  /** `from`: the sender, required in a journal with several senders; the operator otherwise. */
  begin(action: A, to: string | null, txHash: string, created: string | null, terms: TestTxTerms, from?: string) {
    const several = this.kind.senders !== null;
    if (several ? !from : from !== undefined && from !== this.progress.operator) throw new Error('Нельзя начать следующую тестовую транзакцию.');
    const attempt: Attempt<A> = { action, hash: txHash, to, created, ...terms, ...(several ? { from } : {}) };
    const prior = this.progress.pending;
    if (prior && prior.hash === txHash && prior.action === action && prior.from === attempt.from && this.read() === this.saved) return;
    if (prior || !this.valid(attempt, this.progress)) throw new Error('Нельзя начать следующую тестовую транзакцию.');
    this.progress.pending = attempt;
    this.save();
  }

  /** Only a restart can reconstruct a send lost before acceptance. Both providers must be at the original nonce
   * with no receipt or pooled transaction. sendAndWait compares the full signed hash before the bytes can leave.
   */
  private async canRetry(rpc: Providers, pending: Attempt<A>) {
    for (const p of [rpc.primary, rpc.secondary]) {
      if (await p.call('eth_getTransactionByHash', [pending.hash]) !== null) return false;
      for (const tag of ['latest', 'pending']) {
        const value = await p.call<string>('eth_getTransactionCount', [this.sender(pending), tag]);
        if (!/^0x[0-9a-f]{1,64}$/i.test(value) || String(BigInt(value)) !== pending.nonce) return false;
      }
    }
    return true;
  }

  /** Neither provider knows the transaction of the attempt: no receipt and nothing in a pool. A provider error counts as known. */
  private async unknown(rpc: Providers, pending: Attempt<A>) {
    try {
      for (const p of [rpc.primary, rpc.secondary]) {
        if (await p.call('eth_getTransactionByHash', [pending.hash]) !== null) return false;
        if (await p.call('eth_getTransactionReceipt', [pending.hash]) !== null) return false;
      }
      return true;
    } catch (error) {
      if (error instanceof RpcError) return false;
      throw error;
    }
  }

  private drop(pending: Attempt<A>, reason: Dropped<A>['reason']) {
    (this.progress.dropped ??= []).push({ ...pending, reason });
    this.progress.pending = null;
    this.save();
  }

  /**
   * The provider refused the pending attempt `txHash` when it was sent. If neither provider knows it now and after three pauses, it never
   * left and is dropped, so the next run reads the nonce again and signs anew; if either knows it, it stays pending for confirm. Only a
   * refusal comes here: a lost answer may have reached a pool and stays pending.
   */
  async refused(rpc: Providers, txHash: string) {
    const pending = this.progress.pending;
    if (!pending || pending.hash !== txHash) return false;
    for (let i = 0; i < 3; i++) {
      await wait(READ_RETRY.waitMs);
      if (!await this.unknown(rpc, pending)) return false;
    }
    this.drop(pending, 'refused');
    return true;
  }

  /**
   * An attempt that can never be mined: neither provider knows it, and at both the sender's latest count is past its nonce, so another
   * transaction of the sender took that nonce (a nonce read from a provider that was behind, then refused, in a run cut off before the
   * refusal was recorded).
   */
  private async superseded(rpc: Providers, pending: Attempt<A>) {
    if (!await this.unknown(rpc, pending)) return false;
    for (const p of [rpc.primary, rpc.secondary]) {
      const value = await p.call<string>('eth_getTransactionCount', [this.sender(pending), 'latest']);
      if (!/^0x[0-9a-f]{1,64}$/i.test(value) || BigInt(value) <= BigInt(pending.nonce)) return false;
    }
    return true;
  }

  /** Run before reading balances on restart and after every broadcast. Never treat an RPC error as absence. */
  async confirm(rpc: Providers, fresh = false) {
    const pending = this.progress.pending;
    if (!pending) return;
    const created = (r: Receipt) => r.contractAddress === null ? null : r.contractAddress?.toLowerCase();
    // A failed contract creation has no contract. go-ethereum and the chains built on it still report the address it would have had,
    // other nodes report none: either is accepted, nothing else, and both providers must report the same.
    const matches = (r: Receipt) => r.transactionHash?.toLowerCase() === pending.hash && r.from?.toLowerCase() === this.sender(pending)
      && (r.to === null ? null : r.to?.toLowerCase()) === pending.to && hash.test(r.blockHash) && /^0x[0-9a-f]{1,64}$/i.test(r.blockNumber)
      && (r.status === '0x1' ? created(r) === pending.created : created(r) === null || created(r) === pending.created);
    for (let i = 0; i < (fresh ? 5 : 1); i++) {
      if (i) await wait(1000);
      const [a, b] = await Promise.all([rpc.primary, rpc.secondary].map(p =>
        p.call<Receipt | null>('eth_getTransactionReceipt', [pending.hash])));
      if (!fresh && a === null && b === null && await this.canRetry(rpc, pending)) return;
      if (!fresh && a === null && b === null && await this.superseded(rpc, pending)) {
        this.drop(pending, 'superseded');
        console.log('Транзакция ' + pending.hash + ' не была отправлена: её номер занят другой транзакцией у обоих провайдеров. Попытка снята с журнала.');
        return;
      }
      if (!a || !b) continue;
      if (!matches(a) || !matches(b) || a.status !== b.status || a.blockHash !== b.blockHash || created(a) !== created(b) ||
          BigInt(a.blockNumber) !== BigInt(b.blockNumber)) break;
      if (a.status === '0x0') {
        const heads = await Promise.all([rpc.primary, rpc.secondary].map(p =>
          p.call<{ number: string }>('eth_getBlockByNumber', ['finalized', false])));
        if (heads.some(head => !/^0x[0-9a-f]{1,64}$/i.test(head?.number) || BigInt(head.number) < BigInt(a.blockNumber))) break;
        this.progress.pending = null;
        this.save();
        throw new Error('Тестовая транзакция не прошла. Проверь её перед повторным запуском: ' + pending.hash);
      }
      if (a.status !== '0x1') break;
      this.progress.confirmed.push({ ...pending, block: String(BigInt(a.blockNumber)), blockHash: a.blockHash });
      this.progress.pending = null;
      this.save();
      console.log('Оба провайдера видят транзакцию в блоке ' + BigInt(a.blockNumber) + ': ' + pending.hash);
      return;
    }
    throw new Error('Нет двух совпадающих квитанций. Проверь транзакцию и повтори запуск позже: ' + pending.hash);
  }
}
