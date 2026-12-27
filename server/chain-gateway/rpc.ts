// Minimal JSON-RPC reader for EVM providers. The reader class only reads: no signing, no transactions.
// Sending the signed sweep transactions lives in its subclass, server/chain-gateway/sweep-rpc.ts.
// Provider URLs carry API keys, so they never appear in errors or logs.

export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export interface ChainLog {
  address: string; topics: string[]; data: string; blockNumber: bigint; blockHash: string;
  transactionHash: string; logIndex: number; removed: boolean;
}
/** A receipt reduced to the one log the caller asked for; other logs of the transaction are never parsed. */
export interface ChainReceipt { status: boolean; blockNumber: bigint; blockHash: string; log: ChainLog | null }
/** timestamp: the block's time in seconds, when the provider gives it. */
export interface ChainBlock { number: bigint; hash: string; timestamp?: bigint }
/**
 * A receipt reduced to the Transfer logs of one token to one recipient (the finality check of deposits credited at the safe block): the
 * transaction may have moved to another block, where its log indexes differ. Other logs of the transaction are never parsed.
 */
export interface ChainTransferReceipt { status: boolean; blockNumber: bigint; blockHash: string; logs: ChainLog[] }
/** senders: only transfers from these addresses (topic 1); any sender when absent. */
/** Transfers to the recipients, or, with an empty list of them, every transfer of the senders. */
export interface LogFilter { fromBlock: bigint; toBlock: bigint; contracts: string[]; recipients: string[]; senders?: string[] }

/** The calls the gateway makes; tests replace it with an in-memory chain. */
export interface ChainReader {
  chainId(): Promise<number>;
  finalized(): Promise<ChainBlock>;
  /** The safe block (OP Stack: its batch is posted to the parent chain); asked only on networks that credit at it (creditAt safe). */
  safe(): Promise<ChainBlock>;
  transfers(filter: LogFilter): Promise<ChainLog[]>;
  receipt(txHash: string, logIndex: number): Promise<ChainReceipt | null>;
  /** Transfer logs of `contract` to `recipient` in the transaction, wherever it is now; null when the provider has no receipt for it. */
  transferReceipt(txHash: string, contract: string, recipient: string): Promise<ChainTransferReceipt | null>;
}

/**
 * transport: the provider was unreachable or temporarily refused (retry later).
 * limit: the provider answered but refused this request, e.g. too many logs or too large (a smaller request may pass).
 * invalid: the provider answered with malformed data.
 */
export type ChainRpcErrorKind = 'transport' | 'limit' | 'invalid';
/**
 * What a provider's JSON-RPC error says about a call or a sent transaction, for the sweeper only.
 * It never changes the kind, so the scanner treats these errors exactly as before.
 * unclassified: the provider answered with an error this code does not recognise, and it is not a rate limit or node trouble.
 */
export type ChainRpcErrorReason = 'reverted' | 'known' | 'nonce-low' | 'underpriced' | 'funds' | 'rejected' | 'unclassified';
export class ChainRpcError extends Error {
  constructor(message: string, readonly kind: ChainRpcErrorKind = 'invalid', readonly reason?: ChainRpcErrorReason) { super(message); }
}

/**
 * A provider refusal that a smaller request may pass: too many results, response too large, block range too wide.
 * Only explicit size wording counts; rate limits, plan limits and node trouble are transport errors, retried after a pause.
 * The text is only classified, never kept.
 */
export function providerErrorKind(message: unknown): ChainRpcErrorKind {
  const text = typeof message === 'string' ? message.slice(0, 500) : '';
  return /more than [\d,]+ (results|logs)|too many (results|logs)|response size|response (is )?too (large|big)|result (set )?too large|block range|range (is )?too (large|wide|big)|limited to (a )?[\d,]+ (block )?range|max(imum)? (block )?range|smaller (block )?range/i
    .test(text) ? 'limit' : 'transport';
}

/**
 * The reason of a JSON-RPC error by its code and wording, in the forms of geth and its forks (bor, bsc, op-geth), Erigon,
 * Nethermind and Besu. A fee above the provider's own cap (geth txfeecap, Besu fee cap) is final for those bytes: 'rejected'.
 * Rate limits and node trouble have none and stay transport errors; any other answer is 'unclassified'.
 * The text is only compared, never kept.
 */
export function rpcErrorReason(code: unknown, message: unknown): ChainRpcErrorReason | undefined {
  const text = typeof message === 'string' ? message.slice(0, 500) : '';
  // The last wording is TRON's for a call of an address without code, which the EVM networks answer with nothing.
  if (code === 3 || /execution reverted|revert|contract is not exist/i.test(text)) return 'reverted';
  if (/already ?known|known transaction|already imported|already in mempool|already_exists|existing tx with same hash/i.test(text)) return 'known';
  if (/nonce too low|nonce has already been used|old ?nonce/i.test(text)) return 'nonce-low';
  if (/exceeds the configured cap|fee ?cap exceeded|feecap_exceeded/i.test(text)) return 'rejected';
  if (/underpriced|fee ?too ?low|less than block base fee|below current base fee|tip too low|gas price too low/i.test(text)) return 'underpriced';
  if (/insufficient ?funds|upfront cost exceeds|overdraft/i.test(text)) return 'funds';
  if (/invalid sender|invalid signature|chain ?id|rlp|intrinsic gas too low|intrinsic gas exceeds|exceeds block gas limit|invalid transaction|type not supported|oversized data/i
    .test(text)) return 'rejected';
  if (code === -32005 || code === -32603 || code === 429
    || /rate|limit|trie node|pruned|too many|exceeded|capacity|throttl|quota|credit|timeout|timed out|unavailable|try again|busy|overload|internal|not found|sync|backend|upstream|gateway|connection|temporar|full|nonce too high/i
      .test(text)) return undefined;
  return text || typeof code === 'number' ? 'unclassified' : undefined;
}

const HASH = /^0x[0-9a-f]{64}$/;
/** The most addresses in one log request: both providers of TRON refuse 1001 (25.12.2026). */
const MAX_TOPICS = 1000;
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

/** Where a client sends its requests: one URL, or a place that may change the provider behind it (server/chain-gateway/providers.ts). */
export interface RpcSource { request(method: string, params: unknown[]): Promise<unknown> }
export interface RpcOptions { fetcher?: typeof fetch; timeoutMs?: number; maxBytes?: number; id?: number; headers?: Record<string, string> }

/** One JSON-RPC request to one provider, without a repeat. */
export async function rpcRequest(url: string, method: string, params: unknown[], options: RpcOptions = {}): Promise<unknown> {
  const body = await postJson(url, method, { jsonrpc: '2.0', id: options.id ?? 1, method, params }, options) as
    { result?: unknown; error?: { code?: number; message?: string } };
  if (body.error) {
    throw new ChainRpcError(method + ' failed: provider error ' + Number(body.error.code ?? 0), providerErrorKind(body.error.message),
      rpcErrorReason(body.error.code, body.error.message));
  }
  return body.result;
}

/** One POST of JSON to one provider and its JSON answer; `method` only names the request in errors. */
export async function postJson(url: string, method: string, content: unknown, options: RpcOptions = {}): Promise<unknown> {
  const { fetcher = fetch, timeoutMs = 15000, maxBytes = 8 * 1024 * 1024, headers = {} } = options;
  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(content),
    });
  } catch {
    throw new ChainRpcError(method + ' failed: provider unreachable', 'transport');
  }
  if (!response.ok) {
    // Some providers send a size refusal with HTTP 400; its JSON-RPC message decides. Rate limits (429) and 5xx stay transport.
    let kind: ChainRpcErrorKind = response.status === 413 ? 'limit' : 'transport', reason: ChainRpcErrorReason | undefined;
    if (response.status === 400) {
      try {
        const error = JSON.parse(await readCapped(response, method, 16 * 1024))?.error;
        kind = providerErrorKind(error?.message);
        reason = rpcErrorReason(error?.code, error?.message);
      } catch { kind = 'transport'; }
    } else await response.body?.cancel().catch(() => {});
    throw new ChainRpcError(method + ' failed: HTTP ' + response.status, kind, reason);
  }
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > maxBytes) { await response.body?.cancel().catch(() => {}); throw new ChainRpcError(method + ' failed: response too large', 'limit'); }
  const text = await readCapped(response, method, maxBytes);
  try { return JSON.parse(text); } catch { throw new ChainRpcError(method + ' failed: invalid JSON'); }
}

// The body is read in pieces and abandoned as soon as it exceeds the cap.
async function readCapped(response: Response, method: string, maxBytes: number) {
  if (!response.body) return '';
  const reader = response.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try { chunk = await reader.read(); } catch { throw new ChainRpcError(method + ' failed: response interrupted', 'transport'); }
    if (chunk.done) break;
    size += chunk.value.length;
    if (size > maxBytes) { await reader.cancel().catch(() => {}); throw new ChainRpcError(method + ' failed: response too large', 'limit'); }
    parts.push(chunk.value);
  }
  return Buffer.concat(parts).toString('utf8');
}

export class JsonRpcReader implements ChainReader {
  private source: RpcSource;
  constructor(source: string | RpcSource, fetcher?: typeof fetch, timeoutMs?: number, maxBytes?: number) {
    let id = 0;
    this.source = typeof source === 'string'
      ? { request: (method, params) => rpcRequest(source, method, params, { fetcher, timeoutMs, maxBytes, id: ++id }) } : source;
  }

  protected request(method: string, params: unknown[]) { return this.source.request(method, params); }

  async chainId() { return Number(quantity(await this.request('eth_chainId', []), 'chainId')); }

  async finalized() { return this.tagged('finalized'); }

  async safe() { return this.tagged('safe'); }

  private async tagged(tag: 'finalized' | 'safe') {
    const block = await this.request('eth_getBlockByNumber', [tag, false]) as Record<string, unknown> | null;
    if (!block) throw new ChainRpcError('No ' + tag + ' block');
    return { number: quantity(block.number, 'block number'), hash: hash(block.hash, 'block hash'),
      ...(typeof block.timestamp === 'string' ? { timestamp: quantity(block.timestamp, 'block timestamp') } : {}) };
  }

  async transfers(filter: LogFilter) {
    if (filter.toBlock < filter.fromBlock || !filter.contracts.length || (!filter.recipients.length && !filter.senders?.length)) return [];
    const logs: ChainLog[] = [];
    for (let i = 0; i < Math.max(1, filter.recipients.length); i += MAX_TOPICS) {
      const result = await this.request('eth_getLogs', [{
        fromBlock: hexQuantity(filter.fromBlock), toBlock: hexQuantity(filter.toBlock), address: filter.contracts,
        topics: [TRANSFER_TOPIC, filter.senders?.length ? filter.senders.map(addressTopic) : null,
          ...(filter.recipients.length ? [filter.recipients.slice(i, i + MAX_TOPICS).map(addressTopic)] : [])],
      }]);
      if (!Array.isArray(result)) throw new ChainRpcError('Invalid eth_getLogs result');
      for (const log of result) logs.push(parseLog(log));
    }
    return logs;
  }

  async receipt(txHash: string, logIndex: number) {
    const raw = await this.request('eth_getTransactionReceipt', [txHash]) as Record<string, unknown> | null;
    if (!raw) return null;
    if (!Array.isArray(raw.logs)) throw new ChainRpcError('Invalid receipt');
    // Only the requested log is parsed: an unrelated oversized log in the same transaction must not break the check.
    const wanted = raw.logs.filter(l => {
      const index = (l as Record<string, unknown>)?.logIndex;
      return typeof index === 'string' && /^0x[0-9a-fA-F]{1,8}$/.test(index) && Number(BigInt(index)) === logIndex;
    });
    if (wanted.length > 1) throw new ChainRpcError('Duplicate log index in receipt');
    return {
      status: raw.status === '0x1', blockNumber: quantity(raw.blockNumber, 'receipt block'), blockHash: hash(raw.blockHash, 'receipt block hash'),
      log: wanted.length ? parseLog(wanted[0]) : null,
    };
  }

  async transferReceipt(txHash: string, contract: string, recipient: string) {
    const raw = await this.request('eth_getTransactionReceipt', [txHash]) as Record<string, unknown> | null;
    if (!raw) return null;
    if (!Array.isArray(raw.logs)) throw new ChainRpcError('Invalid receipt');
    // Only Transfer logs of this token to this recipient are parsed, as in receipt(): an unrelated oversized log must not break the check.
    const to = addressTopic(recipient);
    const wanted = raw.logs.filter(l => {
      const log = l as Record<string, unknown>, topics = log?.topics;
      return String(log?.address ?? '').toLowerCase() === contract && Array.isArray(topics)
        && String(topics[0] ?? '').toLowerCase() === TRANSFER_TOPIC && String(topics[2] ?? '').toLowerCase() === to;
    }).map(parseLog);
    if (new Set(wanted.map(l => l.logIndex)).size !== wanted.length) throw new ChainRpcError('Duplicate log index in receipt');
    return {
      status: raw.status === '0x1', blockNumber: quantity(raw.blockNumber, 'receipt block'), blockHash: hash(raw.blockHash, 'receipt block hash'),
      logs: wanted.sort((a, b) => a.logIndex - b.logIndex),
    };
  }
}
