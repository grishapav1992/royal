// Minimal JSON-RPC reader for EVM providers. Read-only: no signing, no transactions.
// Provider URLs carry API keys, so they never appear in errors or logs.

export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export interface ChainLog {
  address: string; topics: string[]; data: string; blockNumber: bigint; blockHash: string;
  transactionHash: string; logIndex: number; removed: boolean;
}
export interface ChainReceipt { status: boolean; blockNumber: bigint; blockHash: string; logs: ChainLog[] }
export interface ChainBlock { number: bigint; hash: string }
export interface LogFilter { fromBlock: bigint; toBlock: bigint; contracts: string[]; recipients: string[] }

/** The calls the gateway makes; tests replace it with an in-memory chain. */
export interface ChainReader {
  chainId(): Promise<number>;
  finalized(): Promise<ChainBlock>;
  transfers(filter: LogFilter): Promise<ChainLog[]>;
  receipt(txHash: string): Promise<ChainReceipt | null>;
}

export class ChainRpcError extends Error {}

const HASH = /^0x[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const quantity = (value: unknown, field: string) => {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{1,16}$/.test(value)) throw new ChainRpcError('Invalid ' + field);
  return BigInt(value);
};
const hash = (value: unknown, field: string) => {
  const text = String(value ?? '').toLowerCase();
  if (!HASH.test(text)) throw new ChainRpcError('Invalid ' + field);
  return text;
};
const hexQuantity = (value: bigint) => '0x' + value.toString(16);
export const addressTopic = (address: string) => '0x' + '0'.repeat(24) + address.slice(2).toLowerCase();

export function parseLog(raw: unknown): ChainLog {
  const log = raw as Record<string, unknown>;
  const address = String(log?.address ?? '').toLowerCase();
  if (!ADDRESS.test(address) || !Array.isArray(log.topics) || log.topics.length > 4) throw new ChainRpcError('Invalid log');
  const data = String(log.data ?? '').toLowerCase();
  if (!/^0x([0-9a-f]{2})*$/.test(data) || data.length > 2 + 2 * 4096) throw new ChainRpcError('Invalid log data');
  const logIndex = Number(quantity(log.logIndex, 'logIndex'));
  if (logIndex > 999999) throw new ChainRpcError('Invalid logIndex');
  return {
    address, topics: log.topics.map((t, i) => hash(t, 'topic ' + i)), data,
    blockNumber: quantity(log.blockNumber, 'blockNumber'), blockHash: hash(log.blockHash, 'blockHash'),
    transactionHash: hash(log.transactionHash, 'transactionHash'), logIndex, removed: log.removed === true,
  };
}

export class JsonRpcReader implements ChainReader {
  private serial = 0;
  constructor(private url: string, private fetcher: typeof fetch = fetch, private timeoutMs = 15000, private maxBytes = 8 * 1024 * 1024) {}

  private async request(method: string, params: unknown[]) {
    let response: Response;
    try {
      response = await this.fetcher(this.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++this.serial, method, params }),
      });
    } catch {
      throw new ChainRpcError(method + ' failed: provider unreachable');
    }
    const text = await response.text();
    if (text.length > this.maxBytes) throw new ChainRpcError(method + ' failed: response too large');
    if (!response.ok) throw new ChainRpcError(method + ' failed: HTTP ' + response.status);
    let body: { result?: unknown; error?: { code?: number; message?: string } };
    try { body = JSON.parse(text); } catch { throw new ChainRpcError(method + ' failed: invalid JSON'); }
    if (body.error) throw new ChainRpcError(method + ' failed: provider error ' + Number(body.error.code ?? 0));
    return body.result;
  }

  async chainId() { return Number(quantity(await this.request('eth_chainId', []), 'chainId')); }

  async finalized() {
    const block = await this.request('eth_getBlockByNumber', ['finalized', false]) as Record<string, unknown> | null;
    if (!block) throw new ChainRpcError('No finalized block');
    return { number: quantity(block.number, 'block number'), hash: hash(block.hash, 'block hash') };
  }

  async transfers(filter: LogFilter) {
    if (filter.toBlock < filter.fromBlock || !filter.contracts.length || !filter.recipients.length) return [];
    const result = await this.request('eth_getLogs', [{
      fromBlock: hexQuantity(filter.fromBlock), toBlock: hexQuantity(filter.toBlock), address: filter.contracts,
      topics: [TRANSFER_TOPIC, null, filter.recipients.map(addressTopic)],
    }]);
    if (!Array.isArray(result)) throw new ChainRpcError('Invalid eth_getLogs result');
    return result.map(parseLog);
  }

  async receipt(txHash: string) {
    const raw = await this.request('eth_getTransactionReceipt', [txHash]) as Record<string, unknown> | null;
    if (!raw) return null;
    if (!Array.isArray(raw.logs)) throw new ChainRpcError('Invalid receipt');
    return {
      status: raw.status === '0x1', blockNumber: quantity(raw.blockNumber, 'receipt block'), blockHash: hash(raw.blockHash, 'receipt block hash'),
      logs: raw.logs.map(parseLog),
    };
  }
}
