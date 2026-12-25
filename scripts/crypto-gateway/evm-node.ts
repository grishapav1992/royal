import assert from 'node:assert/strict';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { RLP } from '@ethereumjs/rlp';
import { createCustomCommon, Mainnet } from '@ethereumjs/common';
import { createEVM, type EVM } from '@ethereumjs/evm';
import { createAccount, createAddressFromString, ecrecover, publicToAddress, setLengthLeft } from '@ethereumjs/util';
import { GAS_PRICE_ORACLE, L1_FEE_SELECTOR } from '../../server/chain-gateway/transaction';

// A small one-node chain on @ethereumjs/evm: a pool, blocks, finality set by its owner and a reorganisation of the last block.
// The end-to-end tests drive it block by block (server-tests/chain-gateway/evm-node.ts adds the contracts as compiled);
// the local demo chain (scripts/crypto-gateway/dev-chain.ts) mines it on a timer behind an HTTP JSON-RPC server.
// It checks every transaction on its own (RLP, signature, chain id, low s, nonce, fees, balance, intrinsic gas, replacement rule) and
// answers the JSON-RPC methods the gateway and the demo scripts use. Development tooling only: never part of a service image.

export const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
export const toBytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
export const minimal = (n: bigint) => n === 0n ? new Uint8Array() : toBytes(n.toString(16).padStart(n.toString(16).length + (n.toString(16).length % 2), '0'));
export const int = (b: Uint8Array) => BigInt('0x' + (hex(b) || '0'));
export const pad = (value: string | bigint) => typeof value === 'bigint' ? value.toString(16).padStart(64, '0') : value.replace(/^0x/, '').toLowerCase().padStart(64, '0');
export const hexq = (n: bigint | number) => '0x' + BigInt(n).toString(16);
export const selector = (signature: string) => '0x' + hex(keccak_256(new TextEncoder().encode(signature))).slice(0, 8);
export const A = (address: string) => createAddressFromString(address);
export const min = (a: bigint, b: bigint) => a < b ? a : b;
/** Intrinsic gas: 21 000 and the data, plus 32 000 and the init code words (EIP-3860) for a contract creation. */
export const intrinsic = (data: Uint8Array, create = false) => 21_000n + data.reduce((sum, b) => sum + (b ? 16n : 4n), 0n)
  + (create ? 32_000n + 2n * BigInt(Math.ceil(data.length / 32)) : 0n);
export const HALF_N = secp256k1.Point.CURVE().n / 2n, N = secp256k1.Point.CURVE().n;
export const DEPLOYER = '0x1000000000000000000000000000000000000001', VIEWER = '0x5000000000000000000000000000000000000005';
/** The CREATE address of `from` at `nonce`: keccak256(rlp([from, nonce])), the last 20 bytes. */
export const createdBy = (from: string, nonce: bigint) => '0x' + hex(keccak_256(RLP.encode([toBytes(from), minimal(nonce)]))).slice(24);

export class NodeError extends Error { constructor(readonly code: number, message: string) { super(message); } }
/** to is null for a contract creation. */
export interface NodeTx {
  hash: string; from: string; nonce: bigint; tip: bigint; maxFee: bigint; gasLimit: bigint; to: string | null; value: bigint; data: Uint8Array;
  type: 0 | 2; floor: bigint;
}

export class EvmNode {
  evm!: EVM; factory = ''; usdc = ''; usdt = '';
  head = 100n; final = 100n; baseFee = 10_000_000n; tip = 1_000_000n; epoch = 0n;
  /** The safe block (OP Stack: its batch is posted to the parent chain); null answers the final block, as a node without the tag. */
  safe: bigint | null = null;
  pool = new Map<string, NodeTx>(); seen = new Set<string>(); sent: string[] = [];
  mined: { block: bigint; from: string; nonce: bigint; hash: string; type: 0 | 2 | 41 }[] = [];
  receipts = new Map<string, Record<string, unknown>>();
  /** Seconds of each mined block, for eth_getBlockByNumber; blocks mined by tests without a clock have none. */
  times = new Map<bigint, number>();
  /**
   * The L1 data fee of an OP Stack chain (Base): every transaction pays it on top of its gas, the GasPriceOracle answers it as the upper
   * bound, and receipts carry it. null: not an OP Stack chain.
   */
  l1Fee: bigint | null = null;
  /** Only the last block stays revertible; older ones are committed. */
  protected open = false;
  /** senders: the only addresses whose signatures are accepted; null accepts any signer with the coin to pay. */
  constructor(readonly chainId: number, protected senders: Set<string> | null) {}
  /** The machine contracts run on. */
  protected machine(): Promise<EVM> { return createEVM({ common: createCustomCommon({ chainId: this.chainId }, Mainnet) }); }
  /** A node with these funded addresses and nothing deployed; null senders accepts any signer. */
  static async blank<T extends EvmNode>(this: new (chainId: number, senders: Set<string> | null) => T, chainId: number,
    o: { funded: [address: string, wei: bigint][]; anySender?: boolean; l1Fee?: bigint }): Promise<T> {
    const node = new this(chainId, o.anySender ? null : new Set(o.funded.map(([address]) => address.toLowerCase())));
    node.l1Fee = o.l1Fee ?? null;
    node.evm = await node.machine();
    await node.evm.stateManager.putAccount(A(DEPLOYER), createAccount({ balance: 10n ** 21n }));
    for (const [address, wei] of o.funded) await node.evm.stateManager.putAccount(A(address), createAccount({ balance: wei }));
    return node;
  }
  /** Keep CHAINID and TIMESTAMP in contract calls consistent with this simulated network. */
  evmBlock() {
    return { header: { number: this.head, timestamp: BigInt(this.times.get(this.head) ?? 0), coinbase: A(DEPLOYER), difficulty: 0n,
      prevRandao: new Uint8Array(32), gasLimit: 30_000_000n, baseFeePerGas: this.baseFee, getBlobGasPrice: () => undefined } };
  }
  /** Code present from the start, as the preinstalls of an OP Stack chain (the Safe singleton factory on Base). */
  async preinstall(address: string, code: string) { await this.evm.stateManager.putCode(A(address), toBytes(code)); }
  /** Deploys code from DEPLOYER outside any block, as a test fixture. */
  async deploy(code: string) {
    const result = await this.evm.runCall({ block: this.evmBlock(), caller: A(DEPLOYER), data: toBytes(code), gasLimit: 10_000_000n });
    assert.ok(!result.execResult.exceptionError && result.createdAddress);
    return result.createdAddress!.toString().toLowerCase();
  }
  blockHash(n: bigint) { return '0x' + (n * 1_000_000n + this.epoch).toString(16).padStart(64, '0'); }
  nonceOf(address: string, top: bigint) { return BigInt(this.mined.filter(m => m.from === address && m.block <= top).length); }
  async balance(address: string) { return (await this.evm.stateManager.getAccount(A(address)))?.balance ?? 0n; }
  async code(address: string) { return '0x' + hex(await this.evm.stateManager.getCode(A(address))); }
  finalize() { this.final = this.head; }
  /** Never below the final block, never above the newest. */
  safeHead() { const safe = this.safe ?? this.final; return safe < this.final ? this.final : safe > this.head ? this.head : safe; }
  /** eth_call and eth_estimateGas run on a checkpoint that is always undone; a null `to` simulates a contract creation. */
  async simulate(from: string, to: string | null, data: string, value = 0n) {
    await this.evm.stateManager.checkpoint();
    try {
      const bytes = toBytes(data);
      const result = await this.evm.runCall({ block: this.evmBlock(), caller: A(from), ...(to ? { to: A(to) } : {}), value, data: bytes, gasLimit: 15_000_000n });
      return { ok: !result.execResult.exceptionError, gas: intrinsic(bytes, !to) + result.execResult.executionGasUsed, value: '0x' + hex(result.execResult.returnValue) };
    } finally { await this.evm.stateManager.revert(); }
  }
  async tokenBalance(token: string, owner: string) {
    return BigInt((await this.simulate(VIEWER, token, selector('balanceOf(address)') + pad(owner))).value);
  }
  /**
   * One block: calls of the test (mints, blacklists; from DEPLOYER unless `from` is given, unsigned) first, then every pooled transaction
   * whose nonce is next and whose price covers the base fee.
   */
  async mine(calls: { to: string; data: string; from?: string }[] = [], time?: number) {
    if (this.open) await this.evm.stateManager.commit();
    await this.evm.stateManager.checkpoint();
    this.open = true;
    const block = ++this.head, logs: number[][] = [];
    const timestamp = time ?? this.times.get(block - 1n);
    if (timestamp !== undefined) this.times.set(block, timestamp);
    let index = 0;
    for (const call of calls) {
      const result = await this.evm.runCall({ block: this.evmBlock(), caller: A(call.from ?? DEPLOYER), to: A(call.to), data: toBytes(call.data), gasLimit: 1_000_000n });
      assert.ok(!result.execResult.exceptionError, 'a test call failed');
      logs.push((result.execResult.logs ?? []).map(() => index++));
    }
    while (await this.include(block, () => index++));
    return { block, logs };
  }
  /** Runs the next pooled transaction in `block` and writes its receipt; false when none is left. */
  protected async include(block: bigint, next: () => number): Promise<boolean> {
    const tx = [...this.pool.values()].find(t => t.nonce === this.nonceOf(t.from, this.head) && t.maxFee >= this.baseFee);
    if (!tx) return false;
    this.pool.delete(tx.from + '|' + tx.nonce);
    const price = tx.type === 2 ? min(tx.maxFee, this.baseFee + tx.tip) : tx.maxFee;
    const result = await this.evm.runCall({ block: this.evmBlock(), caller: A(tx.from), ...(tx.to ? { to: A(tx.to) } : {}), value: tx.value, data: tx.data,
      gasLimit: tx.gasLimit - tx.floor });
    const ok = !result.execResult.exceptionError, gasUsed = tx.floor + result.execResult.executionGasUsed;
    const account = (await this.evm.stateManager.getAccount(A(tx.from)))!;
    account.balance -= gasUsed * price + (this.l1Fee ?? 0n);
    await this.evm.stateManager.putAccount(A(tx.from), account);
    const receiptLogs = (ok ? result.execResult.logs ?? [] : []).map(([address, topics, data]) => ({ address: '0x' + hex(address),
      topics: topics.map(t => '0x' + hex(t)), data: '0x' + hex(data), blockNumber: hexq(block), blockHash: this.blockHash(block), transactionHash: tx.hash,
      logIndex: hexq(next()), removed: false }));
    this.mined.push({ block, from: tx.from, nonce: tx.nonce, hash: tx.hash, type: tx.type });
    this.receipts.set(tx.hash, { transactionHash: tx.hash, blockNumber: hexq(block), blockHash: this.blockHash(block), from: tx.from, to: tx.to,
      status: ok ? '0x1' : '0x0', gasUsed: hexq(gasUsed), effectiveGasPrice: hexq(price), logs: receiptLogs,
      // Like go-ethereum: a creation names its contract address even when it failed and no contract exists there.
      contractAddress: tx.to ? null : ok && result.createdAddress ? result.createdAddress.toString().toLowerCase() : createdBy(tx.from, tx.nonce),
      ...(this.l1Fee === null ? {} : { l1Fee: hexq(this.l1Fee) }) });
    return true;
  }
  /** The last block is replaced by a reorganisation: its transactions are gone and its state is undone. */
  async reorg() {
    assert.ok(this.open, 'only the last block can be replaced');
    await this.evm.stateManager.revert();
    this.open = false;
    const block = this.head--;
    for (const m of this.mined.filter(m => m.block === block)) { this.seen.delete(m.hash); this.receipts.delete(m.hash); }
    this.mined = this.mined.filter(m => m.block !== block);
    if (this.final > this.head) this.final = this.head;
    this.epoch++;
  }
  /** eth_sendRawTransaction with the checks of a real node, using its own RLP, hashing and recovery. */
  async accept(raw: string) {
    const bytes = toBytes(raw), hash = '0x' + hex(keccak_256(bytes));
    if (this.seen.has(hash)) throw new NodeError(-32000, 'already known');
    const typed = bytes[0] === 2;
    let f: Uint8Array[];
    try { f = RLP.decode(typed ? bytes.slice(1) : bytes) as Uint8Array[]; } catch { throw new NodeError(-32000, 'rlp: invalid transaction encoding'); }
    if (!Array.isArray(f) || f.length !== (typed ? 12 : 9)) throw new NodeError(-32000, 'rlp: invalid transaction encoding');
    let chainId: bigint, nonce: bigint, tip: bigint, maxFee: bigint, gasLimit: bigint, toField: Uint8Array, value: bigint, data: Uint8Array,
      v: bigint, r: bigint, s: bigint, digest: Uint8Array;
    if (typed) {
      [chainId, nonce, tip, maxFee, gasLimit] = f.slice(0, 5).map(int); toField = f[5]; value = int(f[6]); data = f[7];
      if (int(f[9]) > 1n) throw new NodeError(-32000, 'invalid sender');
      v = int(f[9]) + 27n; r = int(f[10]); s = int(f[11]);
      digest = keccak_256(Uint8Array.of(2, ...RLP.encode(f.slice(0, 9))));
    } else {
      [nonce, maxFee, gasLimit] = [int(f[0]), int(f[1]), int(f[2])]; tip = maxFee; toField = f[3]; value = int(f[4]); data = f[5];
      v = int(f[6]); r = int(f[7]); s = int(f[8]);
      if (v < 35n) throw new NodeError(-32000, 'invalid transaction: only replay-protected (EIP-155) transactions allowed');
      chainId = (v - 35n) / 2n;
      digest = keccak_256(RLP.encode([...f.slice(0, 6), minimal(chainId), new Uint8Array(), new Uint8Array()]));
    }
    if (toField.length !== 0 && toField.length !== 20) throw new NodeError(-32000, 'rlp: invalid transaction encoding');
    const to = toField.length ? '0x' + hex(toField) : null;
    if (chainId !== BigInt(this.chainId)) throw new NodeError(-32000, 'invalid chain id for signer');
    if (r === 0n || s === 0n || s > HALF_N) throw new NodeError(-32000, 'invalid transaction v, r, s values');
    let from: string;
    try {
      const key = ecrecover(digest, v, setLengthLeft(minimal(r), 32), setLengthLeft(minimal(s), 32), typed ? undefined : chainId);
      from = '0x' + hex(publicToAddress(key));
    } catch { throw new NodeError(-32000, 'invalid sender'); }
    // A node with a list of funded senders knows only those; any other signer is a broken signature.
    if (this.senders && !this.senders.has(from)) throw new NodeError(-32000, 'invalid sender');
    const floor = intrinsic(data, !to);
    if (gasLimit < floor) throw new NodeError(-32000, 'intrinsic gas too low');
    if (tip > maxFee) throw new NodeError(-32000, 'invalid transaction: max priority fee per gas higher than max fee per gas');
    if (nonce < this.nonceOf(from, this.head)) throw new NodeError(-32000, 'nonce too low');
    if (await this.balance(from) < gasLimit * maxFee + value + (this.l1Fee ?? 0n)) throw new NodeError(-32000, 'insufficient funds for gas * price + value');
    const held = this.pool.get(from + '|' + nonce);
    if (held && (maxFee * 10n < held.maxFee * 11n || tip * 10n < held.tip * 11n)) throw new NodeError(-32000, 'replacement transaction underpriced');
    this.pool.set(from + '|' + nonce, { hash, from, nonce, tip, maxFee, gasLimit, to, value, data, type: typed ? 2 : 0, floor });
    this.seen.add(hash); this.sent.push(hash);
    return hash;
  }
  protected block(tag: unknown, lag: bigint) {
    const n = tag === 'finalized' ? this.final - lag : tag === 'safe' ? this.safeHead() - lag : tag === 'latest' || tag === 'pending' ? this.head
      : typeof tag === 'string' && /^0x[0-9a-f]+$/i.test(tag) ? BigInt(tag) : null;
    if (n === null) throw new NodeError(-32602, 'invalid block tag');
    if (n < 0n || n > this.head) return null;
    const time = this.times.get(n);
    return { number: hexq(n), hash: this.blockHash(n), parentHash: n ? this.blockHash(n - 1n) : '0x' + '0'.repeat(64), baseFeePerGas: hexq(this.baseFee),
      ...(time === undefined ? {} : { timestamp: hexq(time) }), transactions: this.mined.filter(m => m.block === n).map(m => m.hash) };
  }
  /** One JSON-RPC call; `lag` holds the finalized block that many blocks behind (a provider slower on finality). */
  async rpc(method: string, params: unknown[], lag = 0n): Promise<unknown> {
    const p = params as [Record<string, string> & string, string];
    switch (method) {
      case 'eth_chainId': return hexq(this.chainId);
      case 'net_version': return String(this.chainId);
      case 'eth_getBlockByNumber': return this.block(params[0], lag);
      case 'eth_getCode': return this.code(String(p[0]));
      case 'eth_call': case 'eth_estimateGas': {
        const call = p[0] as Record<string, string>;
        if (method === 'eth_call' && this.l1Fee !== null && call.to?.toLowerCase() === GAS_PRICE_ORACLE && call.data.startsWith(L1_FEE_SELECTOR)) return '0x' + pad(this.l1Fee);
        const data = call.data ?? call.input ?? '0x';
        const result = await this.simulate(call.from ?? VIEWER, call.to ?? null, data, call.value ? BigInt(call.value) : 0n);
        if (!result.ok) throw new NodeError(3, 'execution reverted');
        return method === 'eth_call' ? result.value : hexq(result.gas);
      }
      case 'eth_feeHistory': return { oldestBlock: hexq(this.head - 4n), baseFeePerGas: Array.from({ length: 6 }, () => hexq(this.baseFee)),
        reward: Array.from({ length: 5 }, () => [hexq(this.tip)]) };
      case 'eth_gasPrice': return hexq(this.baseFee + this.tip);
      case 'eth_maxPriorityFeePerGas': return hexq(this.tip);
      case 'eth_getTransactionCount': {
        const owner = String(p[0]).toLowerCase();
        if (params[1] === 'pending') return hexq(this.nonceOf(owner, this.head) + BigInt([...this.pool.values()].filter(t => t.from === owner).length));
        return hexq(this.nonceOf(owner, params[1] === 'finalized' ? this.final - lag : params[1] === 'safe' ? this.safeHead() - lag : this.head));
      }
      case 'eth_getBalance': return hexq(await this.balance(String(p[0])));
      case 'eth_sendRawTransaction': return this.accept(String(p[0]));
      case 'eth_getTransactionReceipt': return this.receipts.get(String(p[0]).toLowerCase()) ?? null;
      case 'eth_blockNumber': return hexq(this.head);
      case 'eth_getTransactionByHash': {
        const wanted = String(p[0]).toLowerCase(), mined = this.mined.find(m => m.hash === wanted);
        if (mined) return { hash: wanted, blockNumber: hexq(mined.block) };
        return [...this.pool.values()].some(t => t.hash === wanted) ? { hash: wanted, blockNumber: null } : null;
      }
      case 'eth_getLogs': {
        const filter = p[0] as unknown as { fromBlock: string; toBlock: string; address: string | string[]; topics?: (string | string[] | null)[] };
        const from = BigInt(filter.fromBlock), to = BigInt(filter.toBlock);
        const addresses = (Array.isArray(filter.address) ? filter.address : [filter.address]).map(a => String(a).toLowerCase());
        const fits = (wanted: string | string[] | null, value: string) => wanted === null || (Array.isArray(wanted) ? wanted.includes(value) : wanted === value);
        return [...this.receipts.values()].flatMap(r => r.logs as { address: string; topics: string[]; blockNumber: string }[])
          .filter(l => BigInt(l.blockNumber) >= from && BigInt(l.blockNumber) <= to && addresses.includes(l.address)
            && (filter.topics ?? []).every((t, i) => fits(t, l.topics[i])));
      }
      default: throw new NodeError(-32601, 'method not found');
    }
  }
  /** A provider of this node for the real JSON-RPC clients; it may lag on finality or lose the answer to a send. */
  fetcher(lag: () => bigint = () => 0n, loseSend: () => boolean = () => false): typeof fetch {
    return (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init!.body)) as { id: number; method: string; params: unknown[] };
      let payload: Record<string, unknown>;
      try {
        payload = { result: await this.rpc(body.method, body.params, lag()) };
      } catch (error) {
        if (!(error instanceof NodeError)) throw error;
        payload = { error: { code: error.code, message: error.message } };
      }
      if (body.method === 'eth_sendRawTransaction' && loseSend()) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...payload }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  }
}
