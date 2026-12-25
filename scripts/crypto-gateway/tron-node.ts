import { createAccount, ecrecover, publicToAddress } from '@ethereumjs/util';
import type { EVM } from '@ethereumjs/evm';
import { TRON_SEQUENCE_SELECTOR } from '../../server/chain-gateway/transaction';
import { readTronSigned, tronDigest, type TronCall } from '../../server/chain-gateway/tron';
import { A, EvmNode, NodeError, VIEWER, hex, hexq, min, toBytes } from './evm-node';
import { createdAddress, readCreation, type TronCreation } from './tron-create';
import { createTronEvm, type TronEvm } from './tron-evm';

// The one-node test chain as a node of TRON answers it (the shapes were read from the network on 25.12.2026): its own transactions without
// nonces, which refer to a block and end at a time; energy at one price, burned from the coin after what is staked; a price for every byte;
// /wallet and /walletsolidity beside /jsonrpc. Amounts of the coin are in sun, as on TRON. Development tooling only.

/** The price of a unit of energy and of a byte of a transaction, in sun. */
const ENERGY_SUN = 100n, BYTE_SUN = 1000n;
const BLOCK_SECONDS = 3, MAX_LIFE_MS = 24n * 3_600_000n, MAX_FEE_LIMIT = 15_000_000_000n;
/** A transaction that calls a contract, or one that creates one (`to` null) at the address its id gives. */
type Asked = Omit<TronCall, 'to'> & { to: string | null; at?: string };
interface Waiting { hash: string; call: Asked; size: number }
const asked = (c: TronCreation, id: string): Asked => ({ ...c, to: null, data: c.code, at: createdAddress(id, c.owner) });

export class TronNode extends EvmNode {
  energyPrice = ENERGY_SUN;
  /** Energy an address has from staked coin, spent before any coin is burned. */
  staked = new Map<string, bigint>();
  /** Contracts that count their work (sequence()): what they answer in the final block is kept for them. */
  counters: string[] = [];
  private counts = new Map<string, { block: bigint; value: string }[]>();
  private waiting = new Map<string, Waiting>();
  private infos = new Map<string, Record<string, unknown>>();
  /** broadcasthex answers this code instead of taking the transaction. */
  refusal: { code: string; message?: string } | null = null;
  protected machine(): Promise<EVM> { return createTronEvm(this.chainId); }

  blockHash(n: bigint) { return '0x' + n.toString(16).padStart(16, '0') + (0xabcdef0123456789n + n * 7n).toString(16).padStart(16, '0') + this.epoch.toString(16).padStart(32, '0'); }
  /** The time of the newest block, in milliseconds. */
  get time() { return BigInt(this.times.get(this.head) ?? 0) * 1000n; }
  pending() { return this.waiting.size; }
  /** Blocks leave the waiting transactions out, as when the network is full, until the returned function is called. */
  hold() { this.held = true; return () => { this.held = false; }; }
  private held = false;
  /** Coin from outside, in sun. */
  async fund(address: string, sun: bigint) {
    const account = (await this.evm.stateManager.getAccount(A(address))) ?? createAccount({ balance: 0n });
    account.balance += sun;
    await this.evm.stateManager.putAccount(A(address), account);
  }

  /** Blocks are three seconds apart unless the test gives the time. */
  async mine(calls: { to: string; data: string; from?: string }[] = [], time?: number) {
    const mined = await super.mine(calls, time ?? (this.times.get(this.head) ?? 0) + BLOCK_SECONDS);
    for (const contract of this.counters) {
      const kept = this.counts.get(contract) ?? [], value = (await this.simulate(VIEWER, contract, TRON_SEQUENCE_SELECTOR)).value;
      if (kept.at(-1)?.value !== value) kept.push({ block: mined.block, value });
      this.counts.set(contract, kept);
    }
    return mined;
  }
  async reorg() {
    await super.reorg();
    for (const [contract, kept] of this.counts) this.counts.set(contract, kept.filter(c => c.block <= this.head));
  }

  async broadcast(raw: string): Promise<Record<string, unknown>> {
    const no = (code: string, message = '') => ({ result: false, code, message: Buffer.from(message).toString('hex') });
    const plain = /^([0-9a-f]{2})+$/.test(raw), read = plain ? readTronSigned('0x' + raw) : null, made = plain && !read ? readCreation('0x' + raw) : null;
    if (!read && !made) return { Error: 'internal server error' };
    const digest = read ? tronDigest(read.call) : toBytes(made!.id), hash = '0x' + hex(digest), txid = hash.slice(2), signature = toBytes(raw).subarray(-65);
    const call: Asked = read ? read.call : asked(made!.creation, made!.id);
    if (this.refusal) return { ...no(this.refusal.code, this.refusal.message), txid };
    let signer = '';
    try { signer = '0x' + hex(publicToAddress(ecrecover(digest, BigInt(signature[64]) + 27n, signature.subarray(0, 32), signature.subarray(32, 64)))); } catch { /* refused below */ }
    if (signer !== call.owner) return { ...no('SIGERROR', 'Validate signature error'), txid };
    if (this.seen.has(hash)) return { ...no('DUP_TRANSACTION_ERROR', 'Dup transaction.'), txid };
    const block = this.referred(call);
    if (block === null) return { ...no('TAPOS_ERROR', 'Tapos check error.'), txid };
    if (call.expiration <= this.time || call.expiration > this.time + MAX_LIFE_MS) return { ...no('TRANSACTION_EXPIRATION_ERROR', 'Transaction expired'), txid };
    if (call.feeLimit > MAX_FEE_LIMIT) return { ...no('CONTRACT_VALIDATE_ERROR', 'Contract validate error : feeLimit must be >= 0 and <= 15000000000'), txid };
    const size = raw.length / 2 + 64;
    if (await this.balance(call.owner) < BigInt(size) * BYTE_SUN) return { ...no('BANDWITH_ERROR', 'Account resource insufficient error.'), txid };
    this.waiting.set(hash, { hash, call, size });
    this.seen.add(hash); this.sent.push(hash);
    return { result: true, txid };
  }
  /** One of the last 65 536 blocks with these bytes of its number and hash. */
  private referred(call: Asked) {
    for (let n = this.head; n >= 0n && this.head - n < 400n; n--) if (this.blockHash(n).slice(14, 34) === call.refBytes + call.refHash) return n;
    return null;
  }

  protected async include(block: bigint, next: () => number): Promise<boolean> {
    // A transaction may still enter a block whose parent is older than its end.
    const parent = BigInt(this.times.get(block - 1n) ?? 0) * 1000n;
    for (const [hash, { call }] of this.waiting) if (call.expiration <= parent) this.waiting.delete(hash);
    const tx = this.waiting.values().next().value;
    if (!tx || this.held) return false;
    this.waiting.delete(tx.hash);
    const { call, hash } = tx, bytes = BigInt(tx.size) * BYTE_SUN, account = (await this.evm.stateManager.getAccount(A(call.owner)))!;
    // Every transaction starts with empty transient storage.
    this.evm.transientStorage.clear();
    const staked = this.staked.get(call.owner) ?? 0n, coin = account.balance - bytes;
    const limit = min(staked + coin / this.energyPrice, call.feeLimit / this.energyPrice);
    const evm = this.evm as TronEvm;
    evm.createAt = call.at ?? null;
    const result = await evm.runCall({ block: this.evmBlock(), caller: A(call.owner), ...(call.to ? { to: A(call.to) } : {}), value: 0n, data: toBytes(call.data), gasLimit: limit });
    evm.createAt = null;
    const ok = !result.execResult.exceptionError, energy = result.execResult.executionGasUsed, free = min(energy, staked);
    const fee = bytes + (energy - free) * this.energyPrice, after = (await this.evm.stateManager.getAccount(A(call.owner)))!;
    after.balance -= fee;
    await this.evm.stateManager.putAccount(A(call.owner), after);
    this.staked.set(call.owner, staked - free);
    const logs = (ok ? result.execResult.logs ?? [] : []).map(([address, topics, data]) => ({ address: '0x' + hex(address), topics: topics.map(t => '0x' + hex(t)),
      data: '0x' + hex(data), blockNumber: hexq(block), blockHash: this.blockHash(block), transactionHash: hash, logIndex: hexq(next()), removed: false }));
    this.mined.push({ block, from: call.owner, nonce: -1n, hash, type: 41 });
    this.receipts.set(hash, { transactionHash: hash, blockNumber: hexq(block), blockHash: this.blockHash(block), from: call.owner, to: call.to,
      status: ok ? '0x1' : '0x0', gasUsed: hexq(energy), effectiveGasPrice: hexq(this.energyPrice), logs });
    this.infos.set(hash, { id: hash.slice(2), blockNumber: Number(block), contract_address: '41' + (call.to ?? call.at!).slice(2), ...(fee ? { fee: Number(fee) } : {}),
      receipt: { ...(energy ? { energy_usage_total: Number(energy) } : {}), net_usage: 0, result: ok ? 'SUCCESS' : result.execResult.exceptionError!.error === 'out of gas' ? 'OUT_OF_ENERGY' : 'REVERT' }, ...(ok ? {} : { result: 'FAILED' }) });
    return true;
  }

  /** One request to /wallet or /walletsolidity; the answer's shape is the network's. */
  async wallet(path: string, body: Record<string, unknown>, lag = 0n): Promise<Record<string, unknown>> {
    const address = (value: unknown) => '0x' + String(value).slice(2).toLowerCase();
    const hash = '0x' + String(body.value ?? '');
    switch (path) {
      case 'wallet/broadcasthex': return this.broadcast(String(body.transaction));
      case 'wallet/getaccountresource': {
        const energy = this.staked.get(address(body.address)) ?? 0n;
        return { freeNetLimit: 600, ...(energy ? { EnergyLimit: Number(energy) } : {}) };
      }
      case 'wallet/gettransactioninfobyid': return this.receipts.has(hash) ? this.infos.get(hash)! : {};
      case 'walletsolidity/gettransactioninfobyid': return this.receipts.has(hash) && BigInt(this.infos.get(hash)!.blockNumber as number) <= this.final - lag ? this.infos.get(hash)! : {};
      // The hash of the first block ends with the number of the network.
      case 'wallet/getblockbynum': return body.num === 0 ? { blockID: '0'.repeat(16) + 'ab'.repeat(20) + this.chainId.toString(16).padStart(8, '0') } : {};
      case 'wallet/getnowblock': case 'walletsolidity/getnowblock': {
        const n = path.startsWith('walletsolidity') ? this.final - lag : this.head;
        return { blockID: this.blockHash(n).slice(2), block_header: { raw_data: { number: Number(n), timestamp: (this.times.get(n) ?? 0) * 1000 } } };
      }
      case 'wallet/getaccount': {
        const sun = await this.balance(address(body.address));
        return sun ? { address: body.address, balance: Number(sun) } : {};
      }
      case 'wallet/getcontractinfo': {
        const code = await this.code(address(body.value));
        return code === '0x' ? {} : { smart_contract: {}, runtimecode: code.slice(2), contract_state: {} };
      }
      case 'wallet/getchainparameters': return { chainParameter: [{ key: 'getAllowTvmCancun', value: 1 }, { key: 'getTransactionFee', value: Number(BYTE_SUN) }, { key: 'getEnergyFee', value: Number(this.energyPrice) }] };
      case 'wallet/gettransactionfrompending': return this.waiting.has(hash) ? { txID: hash.slice(2) } : {};
      case 'wallet/triggerconstantcontract': case 'walletsolidity/triggerconstantcontract': {
        const contract = body.contract_address === undefined ? null : address(body.contract_address), data = '0x' + String(body.data);
        const kept = contract && path.startsWith('walletsolidity') && data === TRON_SEQUENCE_SELECTOR ? this.counts.get(contract)?.filter(c => c.block <= this.final - lag).at(-1)?.value : undefined;
        if (kept) return { result: { result: true }, constant_result: [kept.slice(2)] };
        if (contract && await this.code(contract) === '0x') return { result: { code: 'CONTRACT_VALIDATE_ERROR', message: Buffer.from('Smart contract is not exist.').toString('hex') } };
        const answer = await this.simulate(address(body.owner_address), contract, data), energy_used = Number(answer.gas);
        return answer.ok ? { result: { result: true }, energy_used, constant_result: [answer.value.slice(2)] }
          : { result: { result: true, message: Buffer.from('REVERT opcode executed').toString('hex') }, energy_used, constant_result: [''] };
      }
      default: return { Error: 'class java.lang.IllegalArgumentException' };
    }
  }

  async rpc(method: string, params: unknown[], lag = 0n): Promise<unknown> {
    const p = params as [Record<string, string>];
    if (method === 'eth_gasPrice') return hexq(this.energyPrice);
    if (method === 'eth_getBlockByNumber' && params[0] === 'safe') throw new NodeError(-32602, 'TAG safe not supported');
    if (method === 'eth_getTransactionCount' || method === 'eth_sendRawTransaction' || method === 'eth_feeHistory') throw new NodeError(-32601, 'the method does not exist/is not available');
    if (method === 'eth_call' || method === 'eth_estimateGas') {
      if (await this.code(p[0].to) === '0x') throw new NodeError(-32600, 'Smart contract is not exist.');
      const answer = await this.simulate(p[0].from ?? VIEWER, p[0].to, p[0].data);
      if (!answer.ok) throw new NodeError(3, 'REVERT opcode executed');
      return method === 'eth_call' ? answer.value : hexq(answer.gas);
    }
    if (method === 'eth_getTransactionByHash') {
      const wanted = String(params[0]).toLowerCase(), mined = this.mined.find(m => m.hash === wanted);
      return mined ? { hash: wanted, blockNumber: hexq(mined.block) } : null;
    }
    return super.rpc(method, params, lag);
  }
  /** Energy only: TRON charges the bytes of a transaction apart, and nothing for its being one. */
  async simulate(from: string, to: string | null, data: string, value = 0n) {
    this.evm.transientStorage.clear();
    const answer = await super.simulate(from, to, data, value), bytes = toBytes(data);
    return { ...answer, gas: answer.gas - 21_000n - bytes.reduce((sum, b) => sum + (b ? 16n : 4n), 0n) - (to ? 0n : 32_000n + 2n * BigInt(Math.ceil(bytes.length / 32))) };
  }

  fetcher(lag: () => bigint = () => 0n, loseSend: () => boolean = () => false): typeof fetch {
    const chain = super.fetcher(lag, loseSend);
    return (async (url: string | URL | Request, init?: RequestInit) => {
      const path = /\/(wallet(?:solidity)?\/[a-z]+)$/.exec(String(url))?.[1];
      if (!path) return chain(url, init);
      const answer = await this.wallet(path, JSON.parse(String(init!.body)), lag());
      if (path === 'wallet/broadcasthex' && loseSend()) throw new TypeError('fetch failed');
      return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  }
}
