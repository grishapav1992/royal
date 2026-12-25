import { ChainRpcError, JsonRpcReader, parseLog, type ChainBlock, type ChainLog, type ChainReceipt, type LogFilter } from './rpc';
import { DEPLOYED_TOPIC, SWEPT_TOPIC } from './transaction';
import type { TronReference } from './tron';
import type { ChainSweepSettings } from './config';

// JSON-RPC calls of the sweeper: reads for its decisions and eth_sendRawTransaction of bytes signed and saved before sending.
// Nothing here signs. As in the reader, errors carry neither the provider URL nor the provider's text.

/** Sender of eth_call probes: an address with no code and no key of ours. */
export const PROBE_FROM = '0x0000000000000000000000000000000000000001';
const MAX_CODE_BYTES = 24_576;
const MAX_CALL_BYTES = 4096;

export interface SweepFees { nextBase: bigint | null; tip: bigint | null; gasPrice: bigint | null }
export interface SweepReceipt {
  status: boolean; blockNumber: bigint; blockHash: string; transactionHash: string; from: string; to: string | null;
  gasUsed: bigint; effectiveGasPrice: bigint;
  /** L1 data fee of OP Stack networks; null elsewhere. */
  l1Fee: bigint | null;
  /** Lowest log index of the whole receipt, -1 without logs: deposits before it in the same block were swept. */
  firstLogIndex: number;
  /** Only Swept and DepositAddressDeployed of the factory (or the topics asked for, of the contract asked for), in receipt order. */
  logs: ChainLog[];
}
/** The calls the sweeper makes; tests replace it with an in-memory chain. */
export interface SweepRpc {
  chainId(): Promise<number>; finalized(): Promise<ChainBlock>;
  code(address: string): Promise<string>;
  /** eth_call from PROBE_FROM, or from `from` (the treasury, to see whether it can move one unit of a token). */
  call(to: string, data: string, from?: string): Promise<string>;
  fees(type: ChainSweepSettings['txType']): Promise<SweepFees>;
  /** The transactions `address` has sent; on TRON the work it has numbered (tron-rpc.ts), so there it is a contract. */
  nonce(address: string, tag: 'latest' | 'finalized' | 'pending'): Promise<bigint>;
  balance(address: string): Promise<bigint>;
  estimateGas(from: string, to: string, data: string): Promise<bigint>;
  send(raw: string, hash: string): Promise<'accepted' | 'known'>;
  /** Whether the provider knows the transaction, in its pool or in a block (eth_getTransactionByHash); false when it answers null. */
  transaction(hash: string): Promise<boolean>;
  /** Logs of `contract` with the given first topics only: Swept and DepositAddressDeployed of the factory by default. */
  receipt(hash: string, contract: string, maxLogs: number, topics?: string[]): Promise<SweepReceipt | null>;
  /** TRON only (tron-rpc.ts): the block a new transaction refers to and the time it ends at. */
  reference?(): Promise<TronReference>;
  /** TRON only: whether a block took the transaction and it failed there; receipt() shows nothing of such a one. */
  failed?(hash: string): Promise<boolean>;
  /** TRON only: the energy the account has from staked or rented coin now; it is spent before any coin is burned. */
  energy?(owner: string): Promise<bigint>;
}

/**
 * The calls of player payouts: the sweeper's, the newest block number and the log search, so a payout is looked for on the chain
 * (Transfer of the casino wallet to the player's address) before it is signed in a new round or its money is returned.
 */
export interface PayoutRpc extends SweepRpc {
  blockNumber(): Promise<bigint>;
  transfers(filter: LogFilter): Promise<ChainLog[]>;
}

/** A quantity of up to 256 bits; the reader's quantity stops at 64 bits, too few for wei balances. */
export function quantity256(value: unknown, field: string): bigint {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(value)) throw new ChainRpcError('Invalid ' + field);
  return BigInt(value);
}
const hexData = (value: unknown, field: string, maxBytes: number) => {
  const text = typeof value === 'string' ? value.toLowerCase() : '';
  if (!/^0x([0-9a-f]{2})*$/.test(text) || text.length > 2 + 2 * maxBytes) throw new ChainRpcError('Invalid ' + field);
  return text;
};
const hash = (value: unknown, field: string) => {
  const text = typeof value === 'string' ? value.toLowerCase() : '';
  if (!/^0x[0-9a-f]{64}$/.test(text)) throw new ChainRpcError('Invalid ' + field);
  return text;
};
const address = (value: unknown, field: string) => {
  const text = typeof value === 'string' ? value.toLowerCase() : '';
  if (!/^0x[0-9a-f]{40}$/.test(text)) throw new ChainRpcError('Invalid ' + field);
  return text;
};
const blockNumber = (value: unknown, field: string) => {
  const number = quantity256(value, field);
  if (number >= 1n << 63n) throw new ChainRpcError('Invalid ' + field);
  return number;
};
// The same bound as parseLog: the sweeper stores the lowest index as a database integer.
const logIndex = (log: unknown) => {
  const index = (log as Record<string, unknown> | null)?.logIndex;
  if (typeof index !== 'string' || !/^0x[0-9a-fA-F]{1,8}$/.test(index) || Number(BigInt(index)) > 999999) throw new ChainRpcError('Invalid logIndex');
  return Number(BigInt(index));
};

export class JsonRpcSweepClient extends JsonRpcReader implements PayoutRpc {
  /** The newest block number (eth_blockNumber). */
  async blockNumber() {
    return blockNumber(await this.request('eth_blockNumber', []), 'block number');
  }

  async code(target: string) {
    return hexData(await this.request('eth_getCode', [target, 'latest']), 'code', MAX_CODE_BYTES);
  }

  async call(to: string, data: string, from = PROBE_FROM) {
    return hexData(await this.request('eth_call', [{ from, to, data }, 'latest']), 'call result', MAX_CALL_BYTES);
  }

  async fees(type: ChainSweepSettings['txType']): Promise<SweepFees> {
    if (type !== 'eip1559') return { nextBase: null, tip: null, gasPrice: quantity256(await this.request('eth_gasPrice', []), 'gas price') };
    const history = await this.request('eth_feeHistory', ['0x5', 'latest', [50]]) as Record<string, unknown> | null;
    const bases = history?.baseFeePerGas, rewards = history?.reward ?? [];
    // baseFeePerGas has one entry more than the blocks asked for: the last one is the next block's base fee.
    if (!Array.isArray(bases) || !bases.length || bases.length > 64 || !Array.isArray(rewards) || rewards.length > 64) throw new ChainRpcError('Invalid fee history');
    const tips = rewards.filter(row => {
      if (!Array.isArray(row)) throw new ChainRpcError('Invalid fee history');
      return row.length > 0;
    }).map(row => quantity256(row[0], 'reward')).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    return { nextBase: quantity256(bases[bases.length - 1], 'base fee'), tip: tips.length ? tips[Math.floor(tips.length / 2)] : 0n, gasPrice: null };
  }

  async nonce(owner: string, tag: 'latest' | 'finalized' | 'pending') {
    return quantity256(await this.request('eth_getTransactionCount', [owner, tag]), 'nonce');
  }

  async balance(owner: string) {
    return quantity256(await this.request('eth_getBalance', [owner, 'latest']), 'balance');
  }

  /** No price fields, so the gas payer's balance does not limit the estimate; a revert has reason 'reverted'. */
  async estimateGas(from: string, to: string, data: string) {
    return quantity256(await this.request('eth_estimateGas', [{ from, to, data }]), 'gas estimate');
  }

  async send(raw: string, expected: string): Promise<'accepted' | 'known'> {
    let result: unknown;
    try {
      result = await this.request('eth_sendRawTransaction', [raw]);
    } catch (error) {
      if (error instanceof ChainRpcError && error.reason === 'known') return 'known';
      throw error;
    }
    if (typeof result !== 'string' || result.toLowerCase() !== expected.toLowerCase()) throw new ChainRpcError('Invalid transaction hash');
    return 'accepted';
  }

  /** Only the hash of the answer is read: a provider that knows the transaction returns it with the same hash. */
  async transaction(expected: string) {
    const found = await this.request('eth_getTransactionByHash', [expected]) as Record<string, unknown> | null;
    if (found === null) return false;
    if (hash(found?.hash, 'transaction') !== expected.toLowerCase()) throw new ChainRpcError('Invalid transaction');
    return true;
  }

  // The scanner's receipt(txHash, logIndex) stays available: a subclass must keep the signature of its base class.
  receipt(txHash: string, logIndex: number): Promise<ChainReceipt | null>;
  receipt(hash: string, contract: string, maxLogs: number, topics?: string[]): Promise<SweepReceipt | null>;
  async receipt(txHash: string, second: number | string, maxLogs = 0, topics: string[] = [SWEPT_TOPIC, DEPLOYED_TOPIC]): Promise<ChainReceipt | SweepReceipt | null> {
    if (typeof second === 'number') return super.receipt(txHash, second);
    return this.sweepReceipt(txHash, second, maxLogs, topics.map(t => t.toLowerCase()));
  }

  protected async sweepReceipt(txHash: string, contract: string, maxLogs: number, topics: string[]): Promise<SweepReceipt | null> {
    const raw = await this.request('eth_getTransactionReceipt', [txHash]) as Record<string, unknown> | null;
    return raw ? this.parseReceipt(raw, txHash, contract, maxLogs, topics) : null;
  }

  protected parseReceipt(raw: Record<string, unknown>, txHash: string, factory: string, maxLogs: number, topics: string[]): SweepReceipt {
    if (raw.status !== '0x1' && raw.status !== '0x0') throw new ChainRpcError('Invalid receipt status');
    if (!Array.isArray(raw.logs) || raw.logs.length > maxLogs) throw new ChainRpcError('Invalid receipt logs');
    const transactionHash = hash(raw.transactionHash, 'receipt transaction hash');
    if (transactionHash !== txHash.toLowerCase()) throw new ChainRpcError('Invalid receipt transaction hash');
    if (!('to' in raw)) throw new ChainRpcError('Invalid receipt recipient');
    const contract = factory.toLowerCase(), indexes = raw.logs.map(logIndex);
    const logs = raw.logs.filter(log => {
      const entry = log as Record<string, unknown>;
      return typeof entry.address === 'string' && entry.address.toLowerCase() === contract && Array.isArray(entry.topics)
        && typeof entry.topics[0] === 'string' && topics.includes(entry.topics[0].toLowerCase());
    }).map(parseLog);
    return {
      status: raw.status === '0x1', blockNumber: blockNumber(raw.blockNumber, 'receipt block'), blockHash: hash(raw.blockHash, 'receipt block hash'),
      transactionHash, from: address(raw.from, 'receipt sender'), to: raw.to === null ? null : address(raw.to, 'receipt recipient'),
      gasUsed: quantity256(raw.gasUsed, 'gas used'), effectiveGasPrice: quantity256(raw.effectiveGasPrice, 'effective gas price'),
      l1Fee: raw.l1Fee === undefined || raw.l1Fee === null ? null : quantity256(raw.l1Fee, 'l1 fee'),
      firstLogIndex: indexes.length ? Math.min(...indexes) : -1, logs,
    };
  }
}
