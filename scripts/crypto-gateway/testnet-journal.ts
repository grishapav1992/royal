import { existsSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { CHAINS, writePrivateJson, type providers, type testWallets, type TestTxTerms } from './testnet';

// The public test chain survives a restart. Keep only the public identifiers needed for recovery and the test report.
type Wallets = ReturnType<typeof testWallets>;
type Providers = ReturnType<typeof providers>;
export type SetupAction = 'factory' | 'USDC' | 'USDT' | 'mint' | 'fund';
type Attempt = TestTxTerms & { action: SetupAction; hash: string; to: string | null; created: string | null };
type Confirmed = Attempt & { block: string; blockHash: string };
type Progress = Wallets & { chain: 'base-sepolia'; chainId: number; pending: Attempt | null; confirmed: Confirmed[] };
type Receipt = { transactionHash: string; from: string; to: string | null; contractAddress: string | null;
  blockNumber: string; blockHash: string; status: string };
const hash = /^0x[0-9a-f]{64}$/;
const address = /^0x[0-9a-f]{40}$/;
const valid = (a: Attempt) => a && hash.test(a.hash)
  && [a.nonce, a.tip, a.maxFee, a.gasLimit].every(n => typeof n === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(n)) && (
  (['factory', 'USDC', 'USDT'].includes(a.action) && a.to === null && !!a.created && address.test(a.created)) ||
  (['mint', 'fund'].includes(a.action) && !!a.to && address.test(a.to) && a.created === null));

export class SetupJournal {
  private readonly file: string;
  private saved: string;
  private readonly progress: Progress;

  constructor(directory: string, wallets: Wallets) {
    this.file = join(directory, 'base-sepolia-setup.json');
    this.saved = this.read();
    const chain = 'base-sepolia', chainId = CHAINS[chain].chainId;
    try {
      const row: Progress = existsSync(this.file) ? JSON.parse(this.saved) : { ...wallets, chain, chainId, pending: null, confirmed: [] };
      if (row.chain !== chain || row.chainId !== chainId || row.operator !== wallets.operator || row.treasury !== wallets.treasury ||
          row.gasPayer !== wallets.gasPayer || (row.pending !== null && !valid(row.pending)) ||
          !row.confirmed.every(tx => valid(tx) && hash.test(tx.blockHash) && /^[0-9]+$/.test(tx.block))) throw Error();
      this.progress = row;
    } catch { throw new Error('Проверь журнал подготовки Base Sepolia и адреса тестовых кошельков. Отправка остановлена.'); }
  }

  private read() { return existsSync(this.file) ? readFileSync(this.file, 'utf8') : ''; }

  private save() {
    // Two launchers can have read the same old balances. Compare their versions under a local lock before either can send.
    const lock = this.file + '.lock';
    try { mkdirSync(lock, { mode: 0o700 }); }
    catch { throw new Error('Журнал подготовки Base Sepolia занят. Проверь, не запущена ли ещё одна подготовка.'); }
    try {
      if (this.read() !== this.saved) throw new Error('Журнал подготовки изменился. Повтори запуск.');
      writePrivateJson(this.file, this.progress);
      this.saved = this.read();
    } finally { rmdirSync(lock); }
  }

  get started() { return this.progress.confirmed.length > 0; }

  /** The newest confirmed contract of the action: a factory replaced with --new-factory is followed by its successor. */
  contract(action: 'factory' | 'USDC' | 'USDT') {
    return [...this.progress.confirmed].reverse().find(tx => tx.action === action)?.created;
  }

  get retry() { return this.progress.pending ?? undefined; }

  begin(action: SetupAction, to: string | null, txHash: string, created: string | null, terms: TestTxTerms) {
    const attempt = { action, hash: txHash, to, created, ...terms };
    const prior = this.progress.pending;
    if (prior && prior.hash === txHash && prior.action === action && this.read() === this.saved) return;
    if (prior || !valid(attempt)) throw new Error('Нельзя начать следующую тестовую транзакцию.');
    this.progress.pending = attempt;
    this.save();
  }

  /** Only a restart can reconstruct a send lost before acceptance. Both providers must be at the original nonce
   * with no receipt or pooled transaction. sendAndWait compares the full signed hash before the bytes can leave.
   */
  private async canRetry(rpc: Providers, pending: Attempt) {
    for (const p of [rpc.primary, rpc.secondary]) {
      if (await p.call('eth_getTransactionByHash', [pending.hash]) !== null) return false;
      for (const tag of ['latest', 'pending']) {
        const value = await p.call<string>('eth_getTransactionCount', [this.progress.operator, tag]);
        if (!/^0x[0-9a-f]{1,64}$/i.test(value) || String(BigInt(value)) !== pending.nonce) return false;
      }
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
    const matches = (r: Receipt) => r.transactionHash?.toLowerCase() === pending.hash && r.from?.toLowerCase() === this.progress.operator
      && (r.to === null ? null : r.to?.toLowerCase()) === pending.to && hash.test(r.blockHash) && /^0x[0-9a-f]{1,64}$/i.test(r.blockNumber)
      && (r.status === '0x1' ? created(r) === pending.created : created(r) === null || created(r) === pending.created);
    for (let i = 0; i < (fresh ? 5 : 1); i++) {
      if (i) await wait(1000);
      const [a, b] = await Promise.all([rpc.primary, rpc.secondary].map(p =>
        p.call<Receipt | null>('eth_getTransactionReceipt', [pending.hash])));
      if (!fresh && a === null && b === null && await this.canRetry(rpc, pending)) return;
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
