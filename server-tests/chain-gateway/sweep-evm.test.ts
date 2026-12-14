import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { RLP } from '@ethereumjs/rlp';
import { createEVM, type EVM } from '@ethereumjs/evm';
import { createAccount, createAddressFromString, ecrecover, privateToAddress, publicToAddress, setLengthLeft } from '@ethereumjs/util';
import { compileGatewayContracts } from '../../scripts/crypto-gateway/compile-contracts.mjs';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import { depositAddressForAccount } from '../../server/chain-gateway/address';
import type { ChainGatewayConfig, ChainNetwork, ChainSweepSettings } from '../../server/chain-gateway/config';
import { ChainDepositStore, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import { ChainRpcError, type ChainReader } from '../../server/chain-gateway/rpc';
import { createGasSigner } from '../../server/chain-gateway/signer';
import { JsonRpcSweepClient } from '../../server/chain-gateway/sweep-rpc';
import { ChainSweeper, PAUSE_MS, RECHECK_MS } from '../../server/chain-gateway/sweeps';
import { SWEPT_TOPIC, buildSweepTransaction, signedRaw, signingDigest, transactionHash } from '../../server/chain-gateway/transaction';

// End to end on a real EVM: the contracts as compiled, real signatures, and the real JSON-RPC clients talking to a small node
// that checks every transaction on its own (RLP, signature, chain id, low s, nonce, fees, balance, intrinsic gas, replacement rule).

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const toBytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const minimal = (n: bigint) => n === 0n ? new Uint8Array() : toBytes(n.toString(16).padStart(n.toString(16).length + (n.toString(16).length % 2), '0'));
const int = (b: Uint8Array) => BigInt('0x' + (hex(b) || '0'));
const pad = (value: string | bigint) => typeof value === 'bigint' ? value.toString(16).padStart(64, '0') : value.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const hexq = (n: bigint | number) => '0x' + BigInt(n).toString(16);
const selector = (signature: string) => '0x' + hex(keccak_256(new TextEncoder().encode(signature))).slice(0, 8);
const A = (address: string) => createAddressFromString(address);
const min = (a: bigint, b: bigint) => a < b ? a : b;
const intrinsic = (data: Uint8Array) => 21_000n + data.reduce((sum, b) => sum + (b ? 16n : 4n), 0n);
const HALF_N = secp256k1.Point.CURVE().n / 2n, N = secp256k1.Point.CURVE().n;
const HOUR = 3_600_000, START = Date.UTC(2026, 11, 13, 12);
const KEY = Uint8Array.from(Buffer.from('2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6', 'hex'));
const SIGNER = createGasSigner(KEY, '0x' + hex(privateToAddress(KEY))), PAYER = SIGNER.address;
const DEPLOYER = '0x1000000000000000000000000000000000000001', VIEWER = '0x5000000000000000000000000000000000000005';
const TREASURY = '0x7ea5000000000000000000000000000000000007';
const ARTIFACTS = JSON.parse(readFileSync('contracts/crypto-gateway/artifacts.json', 'utf8')) as { contracts: Record<string, { bytecode: string }> };
const COMPILED = compileGatewayContracts({ includeTests: true }).contracts;
const SWEEP: ChainSweepSettings = { enabled: true, treasury: TREASURY, txType: 'eip1559', l1Fee: 'none', maxFeeWei: 1_000_000_000n, minTipWei: 1_000_000n,
  nativeUsdCents: 300_000n, maxFeeShareBps: 100, batchUnits: 100_000_000n, maxWaitMs: 72 * HOUR, maxAddresses: 50, lowGasWei: 10n ** 15n, symbol: 'ETH' };

class NodeError extends Error { constructor(readonly code: number, message: string) { super(message); } }
interface NodeTx { hash: string; from: string; nonce: bigint; tip: bigint; maxFee: bigint; gasLimit: bigint; to: string; data: Uint8Array; type: 0 | 2; floor: bigint }

/** A one-node chain on @ethereumjs/evm with a pool, blocks, finality set by the test and a reorganisation of the last block. */
class EvmNode {
  evm!: EVM; factory = ''; usdc = ''; usdt = '';
  head = 100n; final = 100n; baseFee = 10_000_000n; tip = 1_000_000n; epoch = 0n;
  pool = new Map<string, NodeTx>(); seen = new Set<string>(); sent: string[] = [];
  mined: { block: bigint; from: string; nonce: bigint; hash: string; type: 0 | 2 }[] = [];
  receipts = new Map<string, Record<string, unknown>>();
  /** Only the last block stays revertible; older ones are committed. */
  private open = false;
  constructor(readonly chainId: number) {}
  static async create(chainId: number, payerWei = 10n ** 18n) {
    const node = new EvmNode(chainId);
    node.evm = await createEVM();
    await node.evm.stateManager.putAccount(A(DEPLOYER), createAccount({ balance: 10n ** 21n }));
    await node.evm.stateManager.putAccount(A(PAYER), createAccount({ balance: payerWei }));
    node.factory = await node.deploy(ARTIFACTS.contracts.RoyalDepositFactory.bytecode + pad(TREASURY));
    node.usdc = await node.deploy(COMPILED.TestStableToken.bytecode);
    node.usdt = await node.deploy(COMPILED.TestNoReturnToken.bytecode);
    return node;
  }
  private async deploy(code: string) {
    const result = await this.evm.runCall({ caller: A(DEPLOYER), data: toBytes(code), gasLimit: 10_000_000n });
    assert.ok(!result.execResult.exceptionError && result.createdAddress);
    return result.createdAddress!.toString().toLowerCase();
  }
  blockHash(n: bigint) { return '0x' + (n * 1_000_000n + this.epoch).toString(16).padStart(64, '0'); }
  nonceOf(address: string, top: bigint) { return BigInt(this.mined.filter(m => m.from === address && m.block <= top).length); }
  async balance(address: string) { return (await this.evm.stateManager.getAccount(A(address)))?.balance ?? 0n; }
  async code(address: string) { return '0x' + hex(await this.evm.stateManager.getCode(A(address))); }
  finalize() { this.final = this.head; }
  /** eth_call and eth_estimateGas run on a checkpoint that is always undone. */
  async simulate(from: string, to: string, data: string) {
    await this.evm.stateManager.checkpoint();
    try {
      const result = await this.evm.runCall({ caller: A(from), to: A(to), data: toBytes(data), gasLimit: 15_000_000n });
      return { ok: !result.execResult.exceptionError, gas: intrinsic(toBytes(data)) + result.execResult.executionGasUsed, value: '0x' + hex(result.execResult.returnValue) };
    } finally { await this.evm.stateManager.revert(); }
  }
  async tokenBalance(token: string, owner: string) {
    return BigInt((await this.simulate(VIEWER, token, selector('balanceOf(address)') + pad(owner))).value);
  }
  /** One block: calls of the test (mints, blacklists) first, then every pooled transaction whose nonce is next and whose price covers the base fee. */
  async mine(calls: { to: string; data: string }[] = []) {
    if (this.open) await this.evm.stateManager.commit();
    await this.evm.stateManager.checkpoint();
    this.open = true;
    const block = ++this.head, logs: number[][] = [];
    let index = 0;
    for (const call of calls) {
      const result = await this.evm.runCall({ caller: A(DEPLOYER), to: A(call.to), data: toBytes(call.data), gasLimit: 1_000_000n });
      assert.ok(!result.execResult.exceptionError, 'a test call failed');
      logs.push((result.execResult.logs ?? []).map(() => index++));
    }
    for (;;) {
      const tx = [...this.pool.values()].find(t => t.nonce === this.nonceOf(t.from, this.head) && t.maxFee >= this.baseFee);
      if (!tx) break;
      this.pool.delete(tx.from + '|' + tx.nonce);
      const price = tx.type === 2 ? min(tx.maxFee, this.baseFee + tx.tip) : tx.maxFee;
      const result = await this.evm.runCall({ caller: A(tx.from), to: A(tx.to), data: tx.data, gasLimit: tx.gasLimit - tx.floor });
      const ok = !result.execResult.exceptionError, gasUsed = tx.floor + result.execResult.executionGasUsed;
      const account = (await this.evm.stateManager.getAccount(A(tx.from)))!;
      account.balance -= gasUsed * price;
      await this.evm.stateManager.putAccount(A(tx.from), account);
      const receiptLogs = (ok ? result.execResult.logs ?? [] : []).map(([address, topics, data]) => ({ address: '0x' + hex(address),
        topics: topics.map(t => '0x' + hex(t)), data: '0x' + hex(data), blockNumber: hexq(block), blockHash: this.blockHash(block), transactionHash: tx.hash,
        logIndex: hexq(index++), removed: false }));
      this.mined.push({ block, from: tx.from, nonce: tx.nonce, hash: tx.hash, type: tx.type });
      this.receipts.set(tx.hash, { transactionHash: tx.hash, blockNumber: hexq(block), blockHash: this.blockHash(block), from: tx.from, to: tx.to,
        status: ok ? '0x1' : '0x0', gasUsed: hexq(gasUsed), effectiveGasPrice: hexq(price), logs: receiptLogs });
    }
    return { block, logs };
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
    let chainId: bigint, nonce: bigint, tip: bigint, maxFee: bigint, gasLimit: bigint, to: string, data: Uint8Array, v: bigint, r: bigint, s: bigint, digest: Uint8Array;
    if (typed) {
      [chainId, nonce, tip, maxFee, gasLimit] = f.slice(0, 5).map(int); to = '0x' + hex(f[5]); data = f[7];
      if (int(f[9]) > 1n) throw new NodeError(-32000, 'invalid sender');
      v = int(f[9]) + 27n; r = int(f[10]); s = int(f[11]);
      digest = keccak_256(Uint8Array.of(2, ...RLP.encode(f.slice(0, 9))));
    } else {
      [nonce, maxFee, gasLimit] = [int(f[0]), int(f[1]), int(f[2])]; tip = maxFee; to = '0x' + hex(f[3]); data = f[5];
      v = int(f[6]); r = int(f[7]); s = int(f[8]);
      if (v < 35n) throw new NodeError(-32000, 'invalid transaction: only replay-protected (EIP-155) transactions allowed');
      chainId = (v - 35n) / 2n;
      digest = keccak_256(RLP.encode([...f.slice(0, 6), minimal(chainId), new Uint8Array(), new Uint8Array()]));
    }
    if (chainId !== BigInt(this.chainId)) throw new NodeError(-32000, 'invalid chain id for signer');
    if (r === 0n || s === 0n || s > HALF_N) throw new NodeError(-32000, 'invalid transaction v, r, s values');
    let from: string;
    try {
      const key = ecrecover(digest, v, setLengthLeft(minimal(r), 32), setLengthLeft(minimal(s), 32), typed ? undefined : chainId);
      from = '0x' + hex(publicToAddress(key));
    } catch { throw new NodeError(-32000, 'invalid sender'); }
    // This node knows one funded sender; any other signer is a broken signature.
    if (from !== PAYER) throw new NodeError(-32000, 'invalid sender');
    const floor = intrinsic(data);
    if (gasLimit < floor) throw new NodeError(-32000, 'intrinsic gas too low');
    if (tip > maxFee) throw new NodeError(-32000, 'invalid transaction: max priority fee per gas higher than max fee per gas');
    if (nonce < this.nonceOf(from, this.head)) throw new NodeError(-32000, 'nonce too low');
    if (await this.balance(from) < gasLimit * maxFee) throw new NodeError(-32000, 'insufficient funds for gas * price + value');
    const held = this.pool.get(from + '|' + nonce);
    if (held && (maxFee * 10n < held.maxFee * 11n || tip * 10n < held.tip * 11n)) throw new NodeError(-32000, 'replacement transaction underpriced');
    this.pool.set(from + '|' + nonce, { hash, from, nonce, tip, maxFee, gasLimit, to, data, type: typed ? 2 : 0, floor });
    this.seen.add(hash); this.sent.push(hash);
    return hash;
  }
  private async handle(method: string, params: unknown[], lag: bigint): Promise<unknown> {
    const p = params as [Record<string, string> & string, string];
    switch (method) {
      case 'eth_chainId': return hexq(this.chainId);
      case 'eth_getBlockByNumber': { assert.equal(params[0], 'finalized'); const n = this.final - lag; return { number: hexq(n), hash: this.blockHash(n) }; }
      case 'eth_getCode': return this.code(String(p[0]));
      case 'eth_call': case 'eth_estimateGas': {
        const call = p[0] as Record<string, string>, result = await this.simulate(call.from, call.to, call.data);
        if (!result.ok) throw new NodeError(3, 'execution reverted');
        return method === 'eth_call' ? result.value : hexq(result.gas);
      }
      case 'eth_feeHistory': return { oldestBlock: hexq(this.head - 4n), baseFeePerGas: Array.from({ length: 6 }, () => hexq(this.baseFee)),
        reward: Array.from({ length: 5 }, () => [hexq(this.tip)]) };
      case 'eth_gasPrice': return hexq(this.baseFee + this.tip);
      case 'eth_getTransactionCount': return hexq(this.nonceOf(String(p[0]).toLowerCase(), params[1] === 'finalized' ? this.final - lag : this.head));
      case 'eth_getBalance': return hexq(await this.balance(String(p[0])));
      case 'eth_sendRawTransaction': return this.accept(String(p[0]));
      case 'eth_getTransactionReceipt': return this.receipts.get(String(p[0]).toLowerCase()) ?? null;
      default: throw new NodeError(-32601, 'method not found');
    }
  }
  /** A provider of this node for the real JSON-RPC clients; it may lag on finality or lose the answer to a send. */
  fetcher(lag: () => bigint = () => 0n, loseSend: () => boolean = () => false): typeof fetch {
    return (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init!.body)) as { id: number; method: string; params: unknown[] };
      let payload: Record<string, unknown>;
      try {
        payload = { result: await this.handle(body.method, body.params, lag()) };
      } catch (error) {
        if (!(error instanceof NodeError)) throw error;
        payload = { error: { code: error.code, message: error.message } };
      }
      if (body.method === 'eth_sendRawTransaction' && loseSend()) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...payload }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  }
}

// Each scenario has its own schema; closing it after the scenario keeps the test server under its connection limit.
const databases: PostgresDatabase[] = [];
afterEach(async () => { for (const db of databases.splice(0)) { await db.dropSchema().catch(() => {}); await db.close(); } });

async function setup(o: { chainId?: number; id?: string; txType?: 'eip1559' | 'legacy'; symbol?: string } = {}) {
  const node = await EvmNode.create(o.chainId ?? 84532);
  const db = new PostgresDatabase(':memory:');
  databases.push(db);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  const nowpayments = new Proxy({}, { get() { return () => { throw new Error('must not call NOWPayments'); }; } }) as CryptoProvider;
  let clock = START, transfers = 0;
  const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, nowpayments, outbox.ready, () => clock, undefined,
    change => outbox.record(change), true);
  const network: ChainNetwork = { id: o.id ?? 'base-sepolia', name: 'Test', chainId: node.chainId, factory: node.factory, blockSeconds: 2, maxBlockRange: 500,
    lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: node.usdc, decimals: 6, currency: 'USD' }, { symbol: 'USDT', contract: node.usdt, decimals: 6, currency: 'USD' }],
    primaryRpc: 'https://a.example/key', secondaryRpc: 'https://b.example/key', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
    sweep: { ...SWEEP, txType: o.txType ?? 'eip1559', symbol: o.symbol ?? 'ETH' } };
  const config: ChainGatewayConfig = { enabled: true, minDepositUnits: 1_000_000n, gasPayer: PAYER, networks: [network] };
  const refuse = new Proxy({}, { get: () => () => { throw new Error('the sweeper never reads through the scanner'); } }) as ChainReader;
  const alerts: ChainAlertInput[] = [], lines: string[] = [];
  const store = new ChainDepositStore(wallet, config, () => ({ primary: refuse, secondary: refuse }), () => clock, () => {});
  const report = store.report.bind(store);
  store.report = (alert, message, gated) => { alerts.push(alert); report(alert, message, gated); };
  await store.ready;
  const lag = { primary: 0n, secondary: 0n }, lose = { primary: 0, secondary: 0 };
  const client = (role: 'primary' | 'secondary') => new JsonRpcSweepClient(network[role === 'primary' ? 'primaryRpc' : 'secondaryRpc'],
    node.fetcher(() => lag[role], () => lose[role] > 0 && lose[role]-- > 0));
  const f = {
    node, db, network, alerts, lines, lag, lose, minted: new Map<string, bigint>(),
    clients: { primary: client('primary'), secondary: client('secondary') },
    get now() { return clock; },
    advance(ms: number) { clock += ms; },
    make() { return new ChainSweeper(store, db, config, () => f.clients, SIGNER, () => clock, line => lines.push(line)); },
    sweeper: undefined as unknown as ChainSweeper,
    restart() { f.clients = { primary: client('primary'), secondary: client('secondary') }; f.sweeper = f.make(); },
    async player() { const id = randomUUID(); await db.prepare('INSERT INTO accounts VALUES (?)').run(id); return id; },
    address: (id: string) => depositAddressForAccount(node.factory, id),
    /** Mints in one block and records each as the scanner would: the block and log index of the token's Transfer, three days old. */
    async mint(list: [token: string, id: string, units: bigint][]) {
      const { block, logs } = await node.mine(list.map(([token, id, units]) => ({ to: token, data: selector('mint(address,uint256)') + pad(f.address(id)) + pad(units) })));
      for (const [i, [token, id, units]] of list.entries()) {
        const tx = '0x' + (++transfers).toString(16).padStart(64, '0');
        await db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'credited',?)`).run(`${network.id}:${tx}:${logs[i][0]}`, network.id, id, f.address(id), token === node.usdc ? 'USDC' : 'USDT',
          token, tx, logs[i][0], block, node.blockHash(block), String(units), units, clock - 80 * HOUR);
        f.minted.set(token, (f.minted.get(token) ?? 0n) + units);
      }
    },
    blacklist: (address: string, value: boolean) => node.mine([{ to: node.usdc, data: selector('setBlacklisted(address,bool)') + pad(address) + pad(value ? 1n : 0n) }]),
    /** Steps two minutes apart, each followed by a block that becomes final at once. */
    async drive(iterations = 10) {
      for (let i = 0; i < iterations; i++) { f.advance(2 * 60_000); await f.sweeper.step(); await node.mine(); node.finalize(); }
    },
    sweeps: () => db.prepare('SELECT * FROM chain_sweeps ORDER BY id').all(),
    txs: () => db.prepare('SELECT * FROM chain_sweep_txs ORDER BY sweep_id,attempt').all(),
    marks: () => db.prepare('SELECT * FROM chain_sweep_marks ORDER BY address').all(),
    codes: (code: string) => alerts.filter(a => a.code === code),
    ours: () => node.mined.filter(m => m.from === PAYER),
  };
  f.sweeper = f.make();
  return f;
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** Sum of the Swept amounts of a receipt on the node, per deposit address. */
function sweptLogs(f: Setup, hash: string) {
  const receipt = f.node.receipts.get(hash) as { logs: { address: string; topics: string[]; data: string }[] };
  return receipt.logs.filter(l => l.address === f.node.factory && l.topics[0] === SWEPT_TOPIC)
    .map(l => ['0x' + l.topics[2].slice(26), BigInt(l.data)] as const);
}

test('two tokens on a real EVM: everything minted reaches the treasury and the fees match the gas payer balance to the wei', async () => {
  const f = await setup();
  const players = [await f.player(), await f.player(), await f.player(), await f.player(), await f.player()];
  const gasBefore = await f.node.balance(PAYER);
  await f.mint([[f.node.usdc, players[0], 60_000_000n], [f.node.usdc, players[1], 45_000_000n], [f.node.usdt, players[2], 70_000_000n],
    [f.node.usdt, players[3], 35_000_000n]]);
  await f.drive(12);
  const first = await f.sweeps();
  assert.deepEqual(first.map(s => [s.state, Number(s.nonce), s.symbol, s.addresses]), [['final', 0, 'USDC', 2], ['final', 1, 'USDT', 2]]);
  assert.deepEqual([await f.node.tokenBalance(f.node.usdc, TREASURY), await f.node.tokenBalance(f.node.usdt, TREASURY)], [105_000_000n, 105_000_000n]);
  for (const [i, token] of [[0, f.node.usdc], [1, f.node.usdc], [2, f.node.usdt], [3, f.node.usdt]] as const) {
    assert.equal(await f.node.tokenBalance(token, f.address(players[i])), 0n);
    assert.ok((await f.node.code(f.address(players[i]))).length > 2, 'the clone is deployed');
  }
  assert.equal(await f.node.code(f.address(players[4])), '0x', 'no clone for a player without money');
  for (const sweep of first) {
    const items = await f.db.prepare('SELECT address,swept_raw FROM chain_sweep_items WHERE sweep_id=? ORDER BY position').all(sweep.id);
    assert.deepEqual(items.map(i => [i.address, BigInt(i.swept_raw)]), sweptLogs(f, sweep.final_hash).map(([a, v]) => [a, v]));
    assert.equal(BigInt(sweep.swept_raw), sweptLogs(f, sweep.final_hash).reduce((s, [, v]) => s + v, 0n));
  }
  const fees = (rows: typeof first) => rows.reduce((sum, s) => sum + BigInt(s.fee_wei), 0n);
  assert.equal(gasBefore - await f.node.balance(PAYER), fees(first), 'the fee recorded is what the gas payer paid');
  assert.deepEqual((await f.marks()).map(m => m.swept_block !== null), [true, true, true, true]);

  // Second round on two addresses already deployed: only they are swept, with less gas per address.
  // The second provider now sees finality two blocks later than the first.
  f.lag.secondary = 2n;
  await f.mint([[f.node.usdc, players[0], 30_000_000n], [f.node.usdc, players[1], 80_000_000n]]);
  await f.drive(8);
  const all = await f.sweeps();
  assert.equal(all.length, 3);
  assert.deepEqual([all[2].state, Number(all[2].nonce), all[2].addresses, all[2].swept_raw], ['final', 2, 2, '110000000']);
  assert.ok(Number(all[2].gas_used) < Number(all[0].gas_used), 'known clones cost less');
  assert.equal(await f.node.tokenBalance(f.node.usdc, TREASURY), 215_000_000n);
  assert.equal(gasBefore - await f.node.balance(PAYER), fees(all));
  assert.deepEqual(f.ours().map(m => m.nonce), [0n, 1n, 2n]);
});

test('a legacy network signs EIP-155 transactions the node accepts and runs', async () => {
  const f = await setup({ chainId: 97, id: 'bsc-testnet', txType: 'legacy', symbol: 'BNB' });
  const p = await f.player();
  await f.mint([[f.node.usdt, p, 150_000_000n]]);
  await f.drive(6);
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, sweep.tx_type], ['final', 0]);
  const [attempt] = await f.txs();
  const fields = RLP.decode(toBytes(attempt.raw)) as Uint8Array[];
  assert.ok([97n * 2n + 35n, 97n * 2n + 36n].includes(int(fields[6])), 'v carries the chain id');
  assert.deepEqual(f.ours().map(m => m.type), [0]);
  assert.equal(await f.node.tokenBalance(f.node.usdt, TREASURY), 150_000_000n);
});

test('an address the issuer blacklisted is found by real estimates and left out, and swept after the issuer lifts it', async () => {
  const f = await setup();
  const ids = [await f.player(), await f.player(), await f.player(), await f.player()];
  await f.mint(ids.map(id => [f.node.usdc, id, 40_000_000n] as [string, string, bigint]));
  const frozen = f.address(ids[2]);
  await f.blacklist(frozen, true);
  await f.drive(6);
  assert.deepEqual(f.codes('sweep-frozen').map(a => a.params), [{ token: 'USDC', address: frozen, units: '40000000' }]);
  assert.deepEqual([await f.node.tokenBalance(f.node.usdc, TREASURY), await f.node.tokenBalance(f.node.usdc, frozen)], [120_000_000n, 40_000_000n]);
  assert.deepEqual((await f.marks()).filter(m => m.frozen_at !== null).map(m => m.address), [frozen]);
  await f.blacklist(frozen, false);
  f.advance(RECHECK_MS);
  await f.drive(6);
  assert.equal(f.codes('sweep-unfrozen').length, 1);
  assert.deepEqual([await f.node.tokenBalance(f.node.usdc, TREASURY), await f.node.tokenBalance(f.node.usdc, frozen)], [160_000_000n, 0n]);
});

test('a blacklisted treasury fails the probe: the token waits and no address is marked', async () => {
  const f = await setup();
  const ids = [await f.player(), await f.player()];
  await f.mint(ids.map(id => [f.node.usdc, id, 80_000_000n] as [string, string, bigint]));
  await f.blacklist(TREASURY, true);
  await f.drive(4);
  assert.deepEqual([f.codes('sweep-token').length, (await f.marks()).length, f.ours().length, f.node.sent.length], [1, 0, 0, 0]);
});

test('a transaction below the base fee waits in the pool; the node takes only a replacement 10% higher, and that one is mined', async () => {
  const f = await setup();
  const p = await f.player();
  await f.mint([[f.node.usdc, p, 150_000_000n]]);
  await f.sweeper.step();
  const [sweep] = await f.sweeps(), [attempt] = await f.txs();
  f.node.baseFee = 30_000_000n;
  await f.node.mine();
  assert.equal(f.ours().length, 0, 'held below the base fee');
  // A replacement 5% higher is refused by the node's own rule.
  const salts = (await f.db.prepare('SELECT salt FROM chain_sweep_items WHERE sweep_id=? ORDER BY position').all(sweep.id)).map(i => String(i.salt));
  const held = { tip: BigInt(attempt.tip_wei), maxFee: BigInt(attempt.max_fee_wei) };
  const low = buildSweepTransaction(f.network, f.node.usdc, salts, 0n, { tip: held.tip * 105n / 100n, maxFee: held.maxFee * 105n / 100n }, BigInt(sweep.gas_limit));
  const lowRaw = signedRaw(low, SIGNER.sign(signingDigest(low)));
  await assert.rejects(f.clients.primary.send(lowRaw, transactionHash(lowRaw)), (error: ChainRpcError) => error.reason === 'underpriced');
  f.advance(61_000); await f.sweeper.step();
  const attempts = await f.txs();
  assert.equal(attempts.length, 2);
  assert.ok(BigInt(attempts[1].max_fee_wei) * 10n >= BigInt(attempt.max_fee_wei) * 11n);
  await f.drive(4);
  const [done] = await f.sweeps();
  assert.deepEqual([done.state, done.final_hash], ['final', attempts[1].hash]);
  assert.deepEqual(f.ours().map(m => m.hash), [attempts[1].hash]);
});

test('a crash after saving and before sending, and a lost answer, both end with exactly one mined transaction of the saved bytes', async () => {
  const f = await setup();
  const p = await f.player();
  await f.mint([[f.node.usdc, p, 150_000_000n]]);
  for (const role of ['primary', 'secondary'] as const) f.clients[role].send = async () => { throw new Error('killed'); };
  await f.sweeper.step();
  const [attempt] = await f.txs();
  assert.deepEqual([f.node.sent.length, attempt.accepted_at], [0, null]);
  f.restart();
  f.advance(30_000); await f.sweeper.step();
  assert.deepEqual(f.node.sent, [attempt.hash]);
  await f.drive(4);
  assert.deepEqual(f.ours().map(m => m.hash), [attempt.hash]);

  const g = await setup();
  const q = await g.player();
  await g.mint([[g.node.usdc, q, 150_000_000n]]);
  g.lose.primary = 1; g.lose.secondary = 1;
  await g.sweeper.step();
  const [lost] = await g.txs();
  assert.deepEqual([g.node.sent, lost.accepted_at], [[lost.hash], null], 'the node took it, the answers never came');
  g.restart();
  g.advance(30_000); await g.sweeper.step();
  assert.notEqual((await g.txs())[0].accepted_at, null, 'already known counts as accepted');
  await g.drive(4);
  assert.deepEqual(g.ours().map(m => m.hash), [lost.hash]);
  assert.equal((await g.sweeps())[0].state, 'final');
});

test('a reorganisation drops the mined sweep: it is sent again, mined once in a new block, and the treasury gets the money once', async () => {
  const f = await setup();
  const p = await f.player();
  await f.mint([[f.node.usdc, p, 150_000_000n]]);
  await f.sweeper.step();
  const { block } = await f.node.mine();
  f.advance(60_000); await f.sweeper.step();
  assert.equal(Number((await f.sweeps())[0].seen_block), Number(block));
  await f.node.reorg();
  assert.equal(await f.node.tokenBalance(f.node.usdc, TREASURY), 0n);
  await f.drive(10);
  const [done] = await f.sweeps();
  assert.equal(done.state, 'final');
  assert.ok(Number(done.final_block) > Number(block));
  assert.ok(f.lines.some(line => line.endsWith('reorged out')));
  assert.equal(await f.node.tokenBalance(f.node.usdc, TREASURY), 150_000_000n);
  assert.equal(f.ours().length, 1);
});

test('the node refuses a changed byte, the same bytes on another chain and a high s', async () => {
  const f = await setup();
  const p = await f.player();
  await f.mint([[f.node.usdc, p, 150_000_000n]]);
  await f.sweeper.step();
  const [attempt] = await f.txs();
  const raw = String(attempt.raw), refused = (error: ChainRpcError) => error instanceof ChainRpcError && error.reason === 'rejected';
  const at = raw.indexOf(f.node.usdc.slice(2));
  const changed = raw.slice(0, at) + (raw[at] === 'a' ? 'b' : 'a') + raw.slice(at + 1);
  await assert.rejects(f.clients.secondary.send(changed, transactionHash(changed)), refused);
  const other = await EvmNode.create(1);
  await assert.rejects(new JsonRpcSweepClient('https://c.example/key', other.fetcher()).send(raw, attempt.hash), refused);
  const fields = RLP.decode(toBytes(raw).slice(1)) as Uint8Array[];
  const high = '0x02' + hex(RLP.encode([...fields.slice(0, 9), minimal(1n - int(fields[9])), fields[10], minimal(N - int(fields[11]))]));
  await assert.rejects(f.clients.secondary.send(high, transactionHash(high)), refused);
  assert.deepEqual(f.node.sent, [attempt.hash]);
});

test('20 random rounds of deposits and blacklists: the treasury plus the blacklisted addresses hold everything minted', async () => {
  const f = await setup();
  let seed = 7;
  const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const ids = await Promise.all(Array.from({ length: 8 }, () => f.player()));
  const blacklisted = new Set<string>();
  for (let round = 0; round < 20; round++) {
    const list: [string, string, bigint][] = [];
    for (let i = 0, n = 1 + random(4); i < n; i++) {
      list.push([random(3) === 0 ? f.node.usdt : f.node.usdc, ids[random(ids.length)], BigInt(1 + random(80)) * 1_000_000n]);
    }
    await f.mint(list);
    if (random(4) === 0) {
      const address = f.address(ids[random(ids.length)]);
      const value = !blacklisted.has(address);
      await f.blacklist(address, value);
      if (value) blacklisted.add(address); else blacklisted.delete(address);
    }
    await f.drive(5);
  }
  // Time for paused networks, daily rechecks and the last sweeps.
  for (let i = 0; i < 3; i++) { f.advance(PAUSE_MS + RECHECK_MS); await f.drive(10); }
  const sweeps = await f.sweeps();
  assert.ok(sweeps.length >= 5 && sweeps.every(s => s.state !== 'open'));
  assert.ok(f.codes('sweep-frozen').length > 0 && sweeps.some(s => s.token === f.node.usdt), 'the rounds froze an address and swept both tokens');
  for (const token of [f.node.usdc, f.node.usdt]) {
    let held = 0n;
    for (const id of ids) {
      const balance = await f.node.tokenBalance(token, f.address(id));
      if (token === f.node.usdc && blacklisted.has(f.address(id))) held += balance;
      else assert.equal(balance, 0n, 'every address the issuer did not block is empty');
    }
    const treasury = await f.node.tokenBalance(token, TREASURY);
    assert.equal(treasury + held, f.minted.get(token) ?? 0n);
    const swept = sweeps.filter(s => s.token === token && s.state === 'final').reduce((sum, s) => sum + BigInt(s.swept_raw), 0n);
    assert.equal(swept, treasury, 'the recorded swept amounts are the treasury balance');
  }
});
