import { ChainRpcError, postJson, rpcRequest, type RpcOptions, type RpcSource } from './rpc';
import { JsonRpcSweepClient, PROBE_FROM, quantity256, type SweepFees, type SweepReceipt, type SweepRpc } from './sweep-rpc';
import { TRON_PAY_REFUSED_TOPIC, TRON_SEQUENCE_SELECTOR, TRON_SWEEP_REFUSED_TOPIC } from './transaction';
import { SUN, readTronSigned, TRON_TX_MS, type TronReference } from './tron';

// A node of TRON answers most reads the way an EVM node does (its /jsonrpc), so the scanner works with it unchanged. What differs is here:
// - a transaction is sent, and its fee and its account's energy are read, over the node's own HTTP interface (/wallet, /walletsolidity);
// - accounts count no transactions there. The factory and the vault count instead, so nonce() is asked with the address of that contract and
//   reads the number its next call must name (counterOn in family.ts). A transaction that failed used no number: it is as if it had never been
//   in a block, and receipt() says so;
// - our contracts answer a refused work with an event instead of failing, because a failed one would not use its number up. For the sweeper
//   and the payouts it is what a reverted transaction is elsewhere: a used number and nothing done.
// Read on 25.12.2026 from the network itself: shapes of the answers, error texts and limits.

const HTTP = /^wallet(solidity)?\/[a-z]+$/;
export const TRON_SEND = 'wallet/broadcasthex';

/**
 * One request to a TRON node: eth_* and the like to its /jsonrpc, wallet/... to the path of that name. A key of TronGrid follows the address
 * of the node after #, which no server ever sees as a part of an address; it goes into the header that service asks for.
 */
export async function tronRequest(url: string, method: string, params: unknown[], options: RpcOptions = {}): Promise<unknown> {
  const cut = url.indexOf('#'), base = (cut < 0 ? url : url.slice(0, cut)).replace(/\/+$/, ''), key = cut < 0 ? '' : url.slice(cut + 1);
  const headers = { ...options.headers, ...(key ? { 'TRON-PRO-API-KEY': key } : {}) };
  if (!HTTP.test(method)) return rpcRequest(base + '/jsonrpc', method, params, { ...options, headers });
  const answer = await postJson(base + '/' + method, method, params[0] ?? {}, { ...options, headers });
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw new ChainRpcError(method + ' failed: invalid answer');
  // The node's own trouble, whatever the request; the text is not kept.
  if ('Error' in answer) throw new ChainRpcError(method + ' failed: provider error', 'transport');
  return answer;
}

const account = (address: string) => '41' + address.replace(/^0x/, '').toLowerCase();
const id = (hash: string) => hash.replace(/^0x/, '').toLowerCase();
const word = (value: unknown) => typeof value === 'string' && /^(0x)?[0-9a-f]{64}$/.test(value) ? BigInt('0x' + value.replace(/^0x/, '')) : null;
/** An amount in a JSON number: a whole one, absent when it is zero. */
const amount = (value: unknown, field: string) => {
  if (value === undefined) return 0n;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new ChainRpcError('Invalid ' + field);
  return BigInt(value);
};

// The answers of broadcasthex (GrpcAPI.Return.response_code). An expired transaction, or one whose block the node does not know, is told like an
// underpriced one elsewhere: these bytes will not get into a block, new ones may. BANDWITH_ERROR is spelled so by the network.
const REFUSALS: Record<string, 'underpriced' | 'funds' | 'rejected' | null> = {
  TRANSACTION_EXPIRATION_ERROR: 'underpriced', TAPOS_ERROR: 'underpriced', BANDWITH_ERROR: 'funds', SIGERROR: 'rejected', TOO_BIG_TRANSACTION_ERROR: 'rejected',
  CONTRACT_VALIDATE_ERROR: 'rejected', CONTRACT_EXE_ERROR: 'rejected', SERVER_BUSY: null, NO_CONNECTION: null, NOT_ENOUGH_EFFECTIVE_CONNECTION: null, BLOCK_UNSOLIDIFIED: null,
};
const text = (value: unknown) => {
  if (typeof value !== 'string') return '';
  return /^([0-9a-f]{2})+$/i.test(value) ? Buffer.from(value, 'hex').toString('utf8').slice(0, 500) : value.slice(0, 500);
};

/** How far the time of the final block may be from our clock. It is about a minute behind when the network and both clocks are well. */
export const TRON_CLOCK_ROOM_MS = 5n * 60_000n;
/**
 * The reference of a transaction to be signed. Its end is counted from the time the node gives, so one wrong answer would make a transaction whose
 * end never comes: nothing else of that number could be signed until then, and the signing server would refuse it. Such a node is passed over for
 * the other provider; when neither agrees with our clock, nothing is signed now.
 */
export async function tronReference(rpc: Record<'primary' | 'secondary', Pick<SweepRpc, 'reference'>>, now: number): Promise<TronReference> {
  for (const role of ['primary', 'secondary'] as const) {
    const found = await rpc[role].reference!(), ahead = found.timestamp - BigInt(now);
    if (ahead <= TRON_CLOCK_ROOM_MS && ahead >= -TRON_CLOCK_ROOM_MS) return found;
  }
  throw new ChainRpcError('The time of the final block is not that of our clock');
}

/** The number of the factory or the vault in the final blocks. eth_call knows no other state than the latest; /walletsolidity answers from the final blocks. */
export async function finalSequence(request: (method: string, params: unknown[]) => Promise<unknown>, counter: string) {
  const answer = await request('walletsolidity/triggerconstantcontract', [{ owner_address: account(PROBE_FROM), contract_address: account(counter),
    data: TRON_SEQUENCE_SELECTOR.slice(2) }]) as { constant_result?: unknown; result?: { result?: unknown } };
  const number = answer.result?.result === true && Array.isArray(answer.constant_result) ? word(answer.constant_result[0]) : null;
  if (number === null) throw new ChainRpcError('Invalid sequence');
  return number;
}

export class TronClient extends JsonRpcSweepClient {
  constructor(source: string | RpcSource, options: RpcOptions = {}) {
    super(typeof source === 'string' ? { request: (method, params) => tronRequest(source, method, params, options) } : source);
  }

  async fees(): Promise<SweepFees> {
    const { gasPrice } = await super.fees('legacy');
    return { nextBase: null, tip: null, gasPrice: gasPrice! * SUN };
  }

  async balance(owner: string) { return await super.balance(owner) * SUN; }

  /** The number the next call of `counter`, the factory or the vault, must name. */
  async nonce(counter: string, tag: 'latest' | 'finalized' | 'pending') {
    if (tag !== 'finalized') {
      const number = word(await this.call(counter, TRON_SEQUENCE_SELECTOR));
      if (number === null) throw new ChainRpcError('Invalid sequence');
      return number;
    }
    return finalSequence((method, params) => this.request(method, params), counter);
  }

  async reference(): Promise<TronReference> {
    const block = await this.finalized();
    if (block.timestamp === undefined) throw new ChainRpcError('Invalid block timestamp');
    // The first eight bytes of a block hash are the block's number, so the hash holds both parts of a reference.
    const timestamp = block.timestamp * 1000n;
    return { refBytes: block.hash.slice(14, 18), refHash: block.hash.slice(18, 34), timestamp, expiration: timestamp + TRON_TX_MS };
  }

  async energy(owner: string) {
    const answer = await this.request('wallet/getaccountresource', [{ address: account(owner) }]) as Record<string, unknown>;
    const left = amount(answer.EnergyLimit, 'energy limit') - amount(answer.EnergyUsed, 'energy used');
    return left > 0n ? left : 0n;
  }

  async send(raw: string, expected: string): Promise<'accepted' | 'known'> {
    if (!readTronSigned(raw)) throw new ChainRpcError('Invalid TRON transaction', 'invalid', 'rejected');
    const answer = await this.request(TRON_SEND, [{ transaction: raw.slice(2) }]) as { result?: unknown; code?: unknown; txid?: unknown; message?: unknown };
    if (answer.result === true) {
      if (typeof answer.txid !== 'string' || answer.txid.toLowerCase() !== id(expected)) throw new ChainRpcError('Invalid transaction hash');
      return 'accepted';
    }
    const code = typeof answer.code === 'string' && /^[A-Z_]{1,40}$/.test(answer.code) ? answer.code : 'UNKNOWN';
    if (code === 'DUP_TRANSACTION_ERROR') return 'known';
    let reason: 'underpriced' | 'funds' | 'rejected' | 'unclassified' | null = Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : 'unclassified';
    // The coin of the key is checked with the contract; the text is only compared, never kept.
    if (code === 'CONTRACT_VALIDATE_ERROR' && /balance is not (sufficient|enough)|account .{0,60}(not exists?|does not exist)/i.test(text(answer.message))) reason = 'funds';
    if (code === 'OTHER_ERROR') reason = null;
    throw new ChainRpcError(TRON_SEND + ' failed: ' + code, 'transport', reason ?? undefined);
  }

  async transaction(expected: string) {
    if (await super.transaction(expected)) return true;
    const pending = await this.request('wallet/gettransactionfrompending', [{ value: id(expected) }]) as { txID?: unknown };
    return typeof pending.txID === 'string' && pending.txID.toLowerCase() === id(expected);
  }

  async failed(txHash: string) {
    return (await this.request('eth_getTransactionReceipt', [txHash]) as { status?: unknown } | null)?.status === '0x0';
  }

  protected async sweepReceipt(txHash: string, contract: string, maxLogs: number, topics: string[]): Promise<SweepReceipt | null> {
    const raw = await this.request('eth_getTransactionReceipt', [txHash]) as Record<string, unknown> | null;
    // Failed: it moved nothing and used no number, so another attempt of the same number is still to come.
    if (!raw || raw.status === '0x0') return null;
    const receipt = this.parseReceipt(raw, txHash, contract, maxLogs, topics);
    const own = this.parseReceipt(raw, txHash, receipt.to ?? '', maxLogs, [TRON_PAY_REFUSED_TOPIC, TRON_SWEEP_REFUSED_TOPIC]).logs;
    // A number skipped by our own cancel is refused with a zero id: that work was done.
    const refused = own.some(log => log.topics[0] === TRON_SWEEP_REFUSED_TOPIC || word(log.topics[1]) !== 0n);
    const info = await this.request('wallet/gettransactioninfobyid', [{ value: id(txHash) }]) as { id?: unknown; fee?: unknown; blockNumber?: unknown };
    if (typeof info.id !== 'string' || info.id.toLowerCase() !== id(txHash)) throw new ChainRpcError('No transaction fee yet', 'transport');
    if (typeof info.blockNumber !== 'number' || BigInt(info.blockNumber) !== receipt.blockNumber) throw new ChainRpcError('Invalid transaction block');
    // What was really burned, for energy and for bytes; staked or rented energy costs nothing here.
    return { ...receipt, status: !refused, effectiveGasPrice: 0n, l1Fee: amount(info.fee, 'transaction fee') * SUN };
  }

  async estimateGas(from: string, to: string, data: string) {
    return quantity256(await this.request('eth_estimateGas', [{ from, to, data }]), 'energy estimate');
  }
}
