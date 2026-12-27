import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RLP } from '@ethereumjs/rlp';
import { createEVM } from '@ethereumjs/evm';
import { createAccount, createAddressFromString, privateToAddress } from '@ethereumjs/util';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import { depositAddressForAccount, depositAddressForSalt, depositAddressForVersion, depositSalt, forwarderImplementation, versionSalt } from '../../server/chain-gateway/address';
import type { ChainGatewayConfig, ChainNetwork, ChainSweepSettings } from '../../server/chain-gateway/config';
import { ChainDepositStore, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import {
  addressTopic, ChainRpcError, providerErrorKind, rpcErrorReason, TRANSFER_TOPIC, type ChainLog, type ChainReader, type ChainRpcErrorReason,
} from '../../server/chain-gateway/rpc';
import { createGasSigner } from '../../server/chain-gateway/signer';
import type { SweepReceipt, SweepRpc } from '../../server/chain-gateway/sweep-rpc';
import {
  ChainSweeper, CHECK_WAIT_MS, DECIDE_MS, FEE_WAIT_MS, FOREIGN_CHECKS, GAS_REFRESH_MS, GAS_WAIT_MS, MAX_ATTEMPTS, PAUSE_MS, PRICE_KEEP_MS, RECHECK_ALERT_FAILS,
  RECHECK_MS, RECONCILE_LATE_MS, RECONCILE_MS, RECONCILE_RETRY_MS, RETRY_MS, RPC_FEE_CAP_WEI, STUCK_ALERT_MS, UNCLASSIFIED_ROUNDS, WAIT_GRACE_MS, sameReceipt,
} from '../../server/chain-gateway/sweeps';
import {
  BALANCE_OF_SELECTOR, DEPLOYED_TOPIC, GAS_PRICE_ORACLE, MAX_TX_GAS, SWEEP_SELECTOR, SWEEPER_SELECTOR, SWEPT_TOPIC, TRANSFER_SELECTOR, l1FeeCall, sweepCalldata, transactionHash,
  word,
} from '../../server/chain-gateway/transaction';
import {
  CHAIN_SWEEP_WAIT_TEXT, chainAlertText, chainAttention, chainSweepRule, type ChainAlertCode,
} from '../../src/shared/chainGatewayAdmin';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const toBytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const min = (a: bigint, b: bigint) => a < b ? a : b;
const HOUR = 3_600_000, DAY = 24 * HOUR, START = Date.UTC(2026, 11, 13, 12);
const KEY_HEX = '8da4ef21b864d2cc526dbdb2a120bd2874c36c9d0a1fb7f8c63d7f7a8b41de8f';
const SIGNER = createGasSigner(Uint8Array.from(Buffer.from(KEY_HEX, 'hex')), '0x' + hex(privateToAddress(Uint8Array.from(Buffer.from(KEY_HEX, 'hex')))));
const PAYER = SIGNER.address;
const CHAIN_ID = 84532;
const USDC = '0x0000000000000000000000000000000000c0ffee', USDT = '0x0000000000000000000000000000000000000018';
const TREASURY = '0x7ea5000000000000000000000000000000000007', STRANGER = '0x5700000000000000000000000000000000000057';
const ARTIFACTS = JSON.parse(readFileSync('contracts/crypto-gateway/artifacts.json', 'utf8')) as {
  contracts: Record<string, { bytecode: string; deployedBytecode: string }> };

/** The factory of the build before 17.12.2026: its sweep open to anyone, no sweeper(). The gateway refuses it. */
const LEGACY = JSON.parse(readFileSync('server-tests/chain-gateway/legacy-factory.json', 'utf8')) as { RoyalDepositFactory: { bytecode: string } };

/**
 * The real factory deployed in an EVM, so the code the sweeper checks is the code a chain would serve. The sweeper is storage, not code;
 * `legacy` deploys the old build instead (constructor without a sweeper).
 */
async function deployFactory(treasury: string, legacy = false) {
  const evm = await createEVM(), deployer = '0x1000000000000000000000000000000000000001';
  await evm.stateManager.putAccount(createAddressFromString(deployer), createAccount({ balance: 10n ** 21n }));
  const data = legacy ? LEGACY.RoyalDepositFactory.bytecode + word(treasury) : ARTIFACTS.contracts.RoyalDepositFactory.bytecode + word(treasury) + word(PAYER);
  const result = await evm.runCall({ caller: createAddressFromString(deployer), data: toBytes(data), gasLimit: 10_000_000n });
  const factory = result.createdAddress!.toString().toLowerCase(), logic = forwarderImplementation(factory);
  const code = async (address: string) => '0x' + hex(await evm.stateManager.getCode(createAddressFromString(address)));
  return { factory, logic, factoryCode: await code(factory), logicCode: await code(logic) };
}
const REAL = await deployFactory(TREASURY), FOREIGN = await deployFactory('0x7ea5000000000000000000000000000000000008');
const OLD = await deployFactory(TREASURY, true);
const FACTORY = REAL.factory, LOGIC = REAL.logic;
assert.equal(FOREIGN.factory, FACTORY, 'the same deployer and nonce give the same factory address with another treasury');
assert.deepEqual([OLD.factory, OLD.logic], [FACTORY, LOGIC], 'the old build sits at the same addresses');

const SWEEP: ChainSweepSettings = { enabled: true, treasury: TREASURY, txType: 'eip1559', l1Fee: 'none', maxFeeWei: 1_000_000_000n, minTipWei: 1_000_000n,
  nativeUsdCents: 300_000n, maxFeeShareBps: 100, batchUnits: 100_000_000n, maxWaitMs: 72 * HOUR, maxAddresses: 50, lowGasWei: 10n ** 15n, symbol: 'ETH' };

const refusal = (reason: ChainRpcErrorReason) => new ChainRpcError('eth_sendRawTransaction failed: provider error -32000', 'invalid', reason);
/** A refusal in the provider's own words, classified as the JSON-RPC reader does it. */
const said = (text: string) => new ChainRpcError('eth_sendRawTransaction failed: provider error -32000', providerErrorKind(text), rpcErrorReason(-32000, text));
const unreachable = () => new ChainRpcError('eth_sendRawTransaction failed: provider unreachable', 'transport');
const reverted = (method: string) => new ChainRpcError(method + ' failed: execution reverted', 'invalid', 'reverted');

function decodeSweep(data: string) {
  assert.equal(data.slice(0, 10), SWEEP_SELECTOR);
  const words = data.slice(10).match(/.{64}/g)!;
  const count = Number(BigInt('0x' + words[2]));
  return { token: '0x' + words[1].slice(24), salts: words.slice(3, 3 + count).map(w => '0x' + w) };
}
function decodeRaw(raw: string) {
  const bytes = toBytes(raw), typed = bytes[0] === 2;
  const f = RLP.decode(typed ? bytes.slice(1) : bytes) as Uint8Array[];
  const n = (b: Uint8Array) => BigInt('0x' + (hex(b) || '0'));
  return typed
    ? { type: 2, chainId: n(f[0]), nonce: n(f[1]), tip: n(f[2]), maxFee: n(f[3]), gasLimit: n(f[4]), to: '0x' + hex(f[5]), data: '0x' + hex(f[7]) }
    : { type: 0, chainId: (n(f[6]) - 35n) / 2n, nonce: n(f[0]), tip: n(f[1]), maxFee: n(f[1]), gasLimit: n(f[2]), to: '0x' + hex(f[3]), data: '0x' + hex(f[5]) };
}
type Pending = ReturnType<typeof decodeRaw> & { hash: string; raw: string; from: string };
interface Mined { block: bigint; from: string; nonce: bigint; hash: string; receipt: SweepReceipt | null }

/** One chain both fake providers read: token balances, the factory's sweep, a pool with geth's replacement rule, blocks and reorgs. */
class FakeSweepChain {
  chainId = CHAIN_ID; head = 1000n; final = 1000n; epoch = 0n;
  baseFee = 10_000_000n; tip = 1_000_000n; l1Fee = 0n; opStack = false;
  /** The factory and its forwarder logic as deployed; the tokens only need to have code. */
  codes = new Map<string, string>([[FACTORY, REAL.factoryCode], [LOGIC, REAL.logicCode], [USDC, '0x6080'], [USDT, '0x6080']]);
  /** The factory's sweeper(): with the treasury, the only caller its sweep accepts. Null: a factory without sweeper() (the call reverts). */
  sweeper: string | null = PAYER;
  balances = new Map<string, bigint>(); deployed = new Set<string>(); native = new Map<string, bigint>([[PAYER, 10n ** 17n]]);
  /** `${token}|${address}` the issuer froze; tokens paused for every transfer; tokens refusing only transfers of a real amount. */
  frozen = new Set<string>(); paused = new Set<string>(); locked = new Set<string>();
  /** Tokens that answer false to every transfer instead of reverting; the forwarder reverts on that answer. */
  falsy = new Set<string>();
  /** Gas a token's transfer costs on top of the usual, per address (a token contract that became expensive). */
  extraGas = new Map<string, bigint>();
  pool = new Map<string, Pending>(); seen = new Set<string>(); mined: Mined[] = []; accepted: Pending[] = [];
  private snapshots = new Map<bigint, { balances: Map<string, bigint>; deployed: Set<string>; native: Map<string, bigint> }>();

  blockHash(n: bigint) { return '0x' + (n * 1_000_000n + this.epoch).toString(16).padStart(64, '0'); }
  balance(token: string, address: string) { return this.balances.get(token + '|' + address) ?? 0n; }
  mint(token: string, address: string, raw: bigint) { this.balances.set(token + '|' + address, this.balance(token, address) + raw); }
  nonceOf(address: string, tag: 'latest' | 'finalized') {
    const top = tag === 'finalized' ? this.final : this.head;
    return BigInt(this.mined.filter(m => m.from === address && m.block <= top).length);
  }
  finalize() { this.final = this.head; }

  /** factory.sweep(salts, token) called by `caller` as the contracts run it; state changes only with apply. */
  run(data: string, apply: boolean, caller = PAYER) {
    const { token, salts } = decodeSweep(data);
    let gas = 25_000n;
    if (caller !== this.sweeper && caller !== TREASURY) return { status: false, gas, events: [], token };
    const events: { kind: 'deployed' | 'transfer' | 'swept'; salt: string; address: string; amount: bigint }[] = [];
    const deploys = new Set<string>(), moves: [string, bigint][] = [];
    for (const salt of salts) {
      const address = depositAddressForSalt(FACTORY, salt);
      if (!this.deployed.has(address) && !deploys.has(address)) { gas += 60_000n; deploys.add(address); events.push({ kind: 'deployed', salt, address, amount: 0n }); }
      gas += 15_000n + (this.extraGas.get(token) ?? 0n);
      const amount = this.balance(token, address);
      if (amount === 0n) continue;
      if (this.paused.has(token) || this.falsy.has(token) || this.locked.has(token) || this.frozen.has(token + '|' + address)
        || this.frozen.has(token + '|' + TREASURY)) {
        return { status: false, gas, events: [], token };
      }
      moves.push([address, amount]);
      events.push({ kind: 'transfer', salt, address, amount }, { kind: 'swept', salt, address, amount });
    }
    if (apply) {
      for (const address of deploys) this.deployed.add(address);
      for (const [address, amount] of moves) { this.balances.set(token + '|' + address, 0n); this.mint(token, TREASURY, amount); }
    }
    return { status: true, gas, events, token };
  }
  estimate(to: string, data: string) {
    assert.equal(to, FACTORY);
    const result = this.run(data, false);
    if (!result.status) throw reverted('eth_estimateGas');
    return result.gas;
  }
  call(to: string, data: string, from?: string) {
    if (to === GAS_PRICE_ORACLE) return '0x' + word(this.l1Fee);
    if (to === FACTORY && data === SWEEPER_SELECTOR) {
      if (this.sweeper === null) throw reverted('eth_call');
      return '0x' + word(this.sweeper);
    }
    if (data.slice(0, 10) === BALANCE_OF_SELECTOR) return '0x' + word(this.balance(to, '0x' + data.slice(34)));
    assert.equal(data.slice(0, 10), TRANSFER_SELECTOR);
    if (this.falsy.has(to)) return '0x' + word(0n);
    if (this.paused.has(to) || this.frozen.has(to + '|' + TREASURY)) throw reverted('eth_call');
    // A real amount is moved only by the treasury, from what it holds; a locked token refuses it.
    if (BigInt('0x' + data.slice(74)) > 0n) {
      assert.equal(from, TREASURY);
      if (this.locked.has(to) || this.balance(to, from) < BigInt('0x' + data.slice(74))) throw reverted('eth_call');
    }
    return '0x' + word(1n);
  }
  send(raw: string): 'accepted' | 'known' {
    const hash = transactionHash(raw);
    if (this.seen.has(hash)) return 'known';
    const tx = decodeRaw(raw), from = PAYER;
    if (tx.chainId !== BigInt(this.chainId)) throw refusal('rejected');
    if (tx.nonce < this.nonceOf(from, 'latest')) throw refusal('nonce-low');
    if ((this.native.get(from) ?? 0n) < tx.gasLimit * tx.maxFee + this.l1Fee) throw refusal('funds');
    const held = this.pool.get(from + '|' + tx.nonce);
    if (held && (tx.maxFee * 10n < held.maxFee * 11n || tx.tip * 10n < held.tip * 11n)) throw refusal('underpriced');
    const pending = { ...tx, hash, raw, from };
    this.pool.set(from + '|' + tx.nonce, pending); this.seen.add(hash); this.accepted.push(pending);
    return 'accepted';
  }
  private newBlock() {
    const block = ++this.head;
    this.snapshots.set(block, { balances: new Map(this.balances), deployed: new Set(this.deployed), native: new Map(this.native) });
    return block;
  }
  /** One block: every pooled transaction whose nonce is next and whose price covers the base fee, after `logsBefore` other logs. */
  mine(logsBefore = 0) {
    const block = this.newBlock();
    let index = logsBefore;
    for (;;) {
      const tx = [...this.pool.values()].find(t => t.nonce === this.nonceOf(t.from, 'latest') && t.maxFee >= this.baseFee);
      if (!tx) break;
      this.pool.delete(tx.from + '|' + tx.nonce);
      const price = tx.type === 2 ? min(tx.maxFee, this.baseFee + tx.tip) : tx.maxFee;
      const dry = this.run(tx.data, false);
      const result = dry.gas > tx.gasLimit ? { status: false, gas: tx.gasLimit, events: [], token: dry.token } : this.run(tx.data, true);
      const l1 = this.opStack ? this.l1Fee : null;
      this.native.set(tx.from, this.native.get(tx.from)! - result.gas * price - (l1 ?? 0n));
      const first = result.events.length ? index : -1, logs: ChainLog[] = [];
      for (const event of result.events) {
        const logIndex = index++;
        if (event.kind === 'transfer') continue;
        logs.push({ address: FACTORY, topics: event.kind === 'swept'
          ? [SWEPT_TOPIC, event.salt, addressTopic(event.address), addressTopic(result.token)] : [DEPLOYED_TOPIC, event.salt, addressTopic(event.address)],
        data: event.kind === 'swept' ? '0x' + word(event.amount) : '0x', blockNumber: block, blockHash: this.blockHash(block), transactionHash: tx.hash,
        logIndex, removed: false });
      }
      this.mined.push({ block, from: tx.from, nonce: tx.nonce, hash: tx.hash, receipt: { status: result.status, blockNumber: block,
        blockHash: this.blockHash(block), transactionHash: tx.hash, from: tx.from, to: tx.to, gasUsed: result.gas, effectiveGasPrice: price, l1Fee: l1,
        firstLogIndex: first, logs } });
    }
    return block;
  }
  /** Blocks from `block` on are replaced by a reorganisation: their transactions are gone and the state goes back. */
  reorg(block: bigint) {
    const state = this.snapshots.get(block)!;
    this.balances = new Map(state.balances); this.deployed = new Set(state.deployed); this.native = new Map(state.native);
    for (const m of this.mined.filter(m => m.block >= block)) this.seen.delete(m.hash);
    this.mined = this.mined.filter(m => m.block < block);
    this.head = block - 1n; if (this.final > this.head) this.final = this.head;
    this.epoch++;
  }
  /** Someone holding the gas key used its next nonce; a pooled transaction of ours with that nonce is dropped. */
  foreign() {
    const nonce = this.nonceOf(PAYER, 'latest'), block = this.newBlock();
    this.pool.delete(PAYER + '|' + nonce);
    this.mined.push({ block, from: PAYER, nonce, hash: '0x' + 'ee'.repeat(31) + nonce.toString(16).padStart(2, '0'), receipt: null });
    return block;
  }
  /** The casino wallet calls the factory itself: it sweeps some addresses to the treasury first. */
  treasurySweep(token: string, accounts: string[]) {
    const block = this.newBlock();
    assert.ok(this.run(sweepCalldata(accounts.map(depositSalt), token), true, TREASURY).status);
    return block;
  }
  receiptOf(hash: string) {
    const found = this.mined.find(m => m.hash === hash && m.block <= this.head);
    return found?.receipt ? structuredClone(found.receipt) : null;
  }
}

/** A provider of the fake chain: it records calls and can fail, lag, lie, refuse or lose answers. */
class FakeSweepRpc implements SweepRpc {
  calls: string[] = []; failed = 0;
  /** Requests that fail before the provider answers again, by method or '*' for any. */
  failures = new Map<string, number>();
  hook?: (method: string) => void;
  chainIdOverride?: number; finalLag = 0n; nonceLag = 0n;
  /** Answers of the next sends, before the chain sees them. */
  replies: ChainRpcErrorReason[] = [];
  loseAnswers = 0;
  /** Says accepted but never passes the transaction on. */
  swallow = false;
  /** An error for a sent transaction, chosen by its hash, before the chain sees it. */
  refuse?: (hash: string) => ChainRpcError | undefined;
  /** Answers no receipt while set, as a provider whose node is behind or lost its index. */
  noReceipts = false;
  tamper?: (receipt: SweepReceipt) => SweepReceipt;
  codeOverride = new Map<string, string>();
  /** The factory's sweeper as this provider alone answers it (behind or ahead of a setSweeper); null: its call reverts. */
  sweeperOverride?: string | null;
  saved?: (raw: string) => Promise<boolean>;
  constructor(readonly chain: FakeSweepChain) {}
  private enter(method: string) {
    this.calls.push(method);
    try {
      this.hook?.(method);
      for (const key of [method, '*']) {
        const left = this.failures.get(key) ?? 0;
        if (left > 0) { this.failures.set(key, left - 1); throw new ChainRpcError(method + ' failed: provider unreachable', 'transport'); }
      }
    } catch (error) { this.failed++; throw error; }
  }
  private guard<T>(run: () => T) { try { return run(); } catch (error) { this.failed++; throw error; } }
  async chainId() { this.enter('chainId'); return this.chainIdOverride ?? this.chain.chainId; }
  async finalized() { this.enter('finalized'); const number = this.chain.final - this.finalLag; return { number, hash: this.chain.blockHash(number) }; }
  async code(address: string) { this.enter('code'); return this.codeOverride.get(address) ?? this.chain.codes.get(address) ?? '0x'; }
  async call(to: string, data: string, from?: string) {
    this.enter('call');
    if (to === FACTORY && data === SWEEPER_SELECTOR && this.sweeperOverride !== undefined) {
      const answer = this.sweeperOverride;
      return this.guard(() => { if (answer === null) throw reverted('eth_call'); return '0x' + word(answer); });
    }
    return this.guard(() => this.chain.call(to, data, from));
  }
  async fees(type: 'eip1559' | 'legacy') {
    this.enter('fees');
    const { baseFee, tip } = this.chain;
    return type === 'legacy' ? { nextBase: null, tip: null, gasPrice: baseFee + tip } : { nextBase: baseFee, tip, gasPrice: null };
  }
  async nonce(address: string, tag: 'latest' | 'finalized') {
    this.enter('nonce');
    const n = this.chain.nonceOf(address, tag);
    return n > this.nonceLag ? n - this.nonceLag : 0n;
  }
  async balance(address: string) { this.enter('balance'); return this.chain.native.get(address) ?? 0n; }
  async estimateGas(from: string, to: string, data: string) {
    this.enter('estimateGas');
    assert.equal(from, PAYER, 'estimates run from the gas payer');
    return this.guard(() => this.chain.estimate(to, data));
  }
  async send(raw: string, hash: string): Promise<'accepted' | 'known'> {
    this.enter('send');
    assert.equal(transactionHash(raw), hash);
    if (this.saved) assert.ok(await this.saved(raw), 'only saved bytes are sent');
    const reply = this.replies.shift();
    if (reply) { this.failed++; throw refusal(reply); }
    const refused = this.refuse?.(hash);
    if (refused) { this.failed++; throw refused; }
    if (this.swallow) return 'accepted';
    const result = this.guard(() => this.chain.send(raw));
    if (this.loseAnswers > 0) {
      this.loseAnswers--; this.failed++;
      throw new ChainRpcError('eth_sendRawTransaction failed: provider unreachable', 'transport');
    }
    return result;
  }
  async transaction(hash: string) {
    this.enter('transaction');
    return [...this.chain.pool.values()].some(t => t.hash === hash) || this.chain.mined.some(m => m.hash === hash && m.block <= this.chain.head);
  }
  async receipt(hash: string) {
    this.enter('receipt');
    if (this.noReceipts) return null;
    const receipt = this.chain.receiptOf(hash);
    return receipt && this.tamper ? this.tamper(receipt) : receipt;
  }
}

function network(sweep: Partial<ChainSweepSettings> = {}, overrides: Partial<ChainNetwork> = {}): ChainNetwork {
  return { id: 'base-sepolia', name: 'Base Sepolia', chainId: CHAIN_ID, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD' }, { symbol: 'USDT', contract: USDT, decimals: 18, currency: 'USD' }],
    primaryRpc: 'https://a.example/key', secondaryRpc: 'https://b.example/key', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
    depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 }, sweep: { ...SWEEP, ...sweep }, ...overrides };
}

// Everything the sweeper and the store wrote to the console, every signed transaction and every lock it took, over all scenarios.
const everyLine: string[] = [], everyRaw = new Set<string>(), everyHash = new Set<string>(), everyLockKey = new Set<string>();

// Each scenario has its own schema; closing it after the scenario keeps the test server under its connection limit.
const databases: PostgresDatabase[] = [];
afterEach(async () => { for (const db of databases.splice(0)) { await db.dropSchema().catch(() => {}); await db.close(); } });

async function fixture(options: { sweep?: Partial<ChainSweepSettings>; network?: Partial<ChainNetwork> } = {}) {
  const db = new PostgresDatabase(':memory:');
  databases.push(db);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  let clock = START, stepping = false, transfers = 0, nextLog = 0;
  const wallet = new CryptoStore(db, outbox.ready, () => clock,
    change => outbox.record(change), true);
  const config: ChainGatewayConfig = { enabled: true, minDepositUnits: 1_000_000n, gasPayer: PAYER, networks: [network(options.sweep, options.network)] };
  const lockKeys: (string | null)[] = [];
  const transaction = db.transaction.bind(db);
  db.transaction = (async (run: () => Promise<unknown>, opts?: { readOnly?: boolean; lockKey?: string }) => {
    if (stepping) { lockKeys.push(opts?.lockKey ?? null); if (opts?.lockKey) everyLockKey.add(opts.lockKey); }
    return transaction(async () => {
      const result = await run();
      if (opts?.lockKey?.startsWith('chain-sweep:') && f.beforeCommit) await f.beforeCommit();
      return result;
    }, opts);
  }) as typeof db.transaction;
  const refuse = new Proxy({}, { get: () => () => { throw new Error('the sweeper never reads through the scanner'); } }) as ChainReader;
  const alerts: (ChainAlertInput & { gated: boolean })[] = [], messages: string[] = [], lines: string[] = [];
  const open = async () => {
    const store = new ChainDepositStore(wallet, config, () => ({ primary: refuse, secondary: refuse }), () => clock,
      message => { messages.push(message); everyLine.push(message); });
    const report = store.report.bind(store);
    store.report = (alert, message, gated) => { alerts.push({ ...alert, gated }); report(alert, message, gated); };
    await store.ready;
    return store;
  };
  const chain = new FakeSweepChain(), primary = new FakeSweepRpc(chain), secondary = new FakeSweepRpc(chain);
  primary.saved = secondary.saved = async raw => {
    everyRaw.add(raw); everyHash.add(transactionHash(raw));
    return !!await db.prepare('SELECT 1 AS ok FROM chain_sweep_txs WHERE raw=?').get(raw);
  };
  const f = {
    db, config, network: config.networks[0], chain, primary, secondary, alerts, messages, lines, lockKeys,
    store: await open(), sweeper: undefined as unknown as ChainSweeper,
    beforeCommit: undefined as undefined | (() => Promise<void>),
    get now() { return clock; },
    advance(ms: number) { clock += ms; },
    make(signer: typeof SIGNER | null = SIGNER): ChainSweeper {
      return new ChainSweeper(f.store, db, config, () => ({ primary, secondary }), signer, () => clock, line => { lines.push(line); everyLine.push(line); });
    },
    /** A restart of the payment service: counts are saved, a new store and sweeper open on the same database and chain. */
    async restart() { await f.store.flush(); f.store = await open(); f.sweeper = f.make(); },
    async step(sweeper?: ChainSweeper) { stepping = true; try { await (sweeper ?? f.sweeper).step(); } finally { stepping = false; } },
    async player() { const id = randomUUID(); await db.prepare('INSERT INTO accounts VALUES (?)').run(id); return id; },
    address: (id: string) => depositAddressForAccount(FACTORY, id),
    /**
     * The address row the scanner writes when it gives the player an address (version 0 unless given): every recorded deposit has one,
     * and the sweeper takes the salt from it.
     */
    give: (id: string, address = depositAddressForAccount(FACTORY, id), version = 0, network = 'base-sepolia') =>
      db.prepare('INSERT INTO chain_addresses(network,account_id,address,version,created_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(network, id, address, version, clock),
    /** A transfer on the chain, recorded as the scanner records a finalized deposit; an address given as an option has no address row. */
    async deposit(id: string, units: bigint, o: { token?: string; block?: bigint; log?: number; at?: number; onChain?: boolean; address?: string } = {}) {
      const token = o.token ?? USDC, raw = units * 10n ** BigInt(token === USDT ? 12 : 0), address = o.address ?? depositAddressForAccount(FACTORY, id);
      if (!o.address) await f.give(id);
      const block = o.block ?? chain.final, log = o.log ?? nextLog++, tx = '0x' + (++transfers).toString(16).padStart(64, '0');
      if (o.onChain !== false) chain.mint(token, address, raw);
      await db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,created_at)
        VALUES (?,'base-sepolia',?,?,?,?,?,?,?,?,?,?,'credited',?)`).run(`base-sepolia:${tx}:${log}`, id, address, token === USDT ? 'USDT' : 'USDC', token, tx,
        log, block, chain.blockHash(block), String(raw), units, o.at ?? clock);
    },
    calls: () => primary.calls.length + secondary.calls.length,
    count: (method: string) => [...primary.calls, ...secondary.calls].filter(c => c === method).length,
    codes: (code: string) => alerts.filter(a => a.code === code),
    sweeps: () => db.prepare('SELECT * FROM chain_sweeps ORDER BY id').all(),
    open: () => db.prepare("SELECT * FROM chain_sweeps WHERE state='open'").get(),
    txs: () => db.prepare('SELECT * FROM chain_sweep_txs ORDER BY sweep_id,attempt').all(),
    marks: () => db.prepare('SELECT * FROM chain_sweep_marks ORDER BY address').all(),
    async status(): ReturnType<ChainSweeper['decorate']> { return f.sweeper.decorate(await f.store.status()); },
    /** The scanner finished a safety pass up to `block`. */
    async scanned(block: bigint) {
      await db.prepare(`INSERT INTO chain_networks(network,safety_cursor,updated_at) VALUES ('base-sepolia',?,?)
        ON CONFLICT (network) DO UPDATE SET safety_cursor=excluded.safety_cursor`).run(block, clock);
    },
  };
  f.sweeper = f.make();
  return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Mines and finalizes a block and steps a minute later, until no sweep is open. */
async function settle(f: Fixture, logsBefore = 0) {
  for (let i = 0; i < 40; i++) {
    if (!await f.open()) return;
    f.chain.mine(logsBefore); f.chain.finalize();
    f.advance(60_000); await f.step();
  }
  throw new Error('the sweep stayed open');
}
const sortByAddress = (f: Fixture, ids: string[]) => [...ids].sort((a, b) => f.address(a) < f.address(b) ? -1 : 1);
/** The owner's title and advice of an alert the sweeper raised, as the cabinet shows them; ledger units as they are. */
const ownerText = (a: { code: string; params?: Record<string, string | number> }) => chainAlertText({ id: 1, day: '2026-12-13', network: 'base-sepolia',
  key: a.code, code: a.code as ChainAlertCode, params: a.params ?? {}, firstAt: 0, lastAt: 0, repeats: 1 }, 'Base Sepolia', units => units);
/** A transfer the scanner found and queued for the other provider's confirmation, its log stored as storedLog in deposits.ts does. */
async function queued(f: Fixture, key: string, account: string, o: { block: bigint; log?: number; token?: string; network?: string }) {
  const log = { address: o.token ?? USDC, topics: [TRANSFER_TOPIC, addressTopic(STRANGER), addressTopic(f.address(account))], data: '0x' + word(1_000_000n),
    blockNumber: String(o.block), blockHash: f.chain.blockHash(o.block), transactionHash: '0x' + 'ab'.repeat(32), logIndex: o.log ?? 0, removed: false };
  await f.db.prepare(`INSERT INTO chain_pending(id,network,account_id,log_json,confirm_with,attempts,next_try_at,created_at) VALUES (?,?,?,?,'primary',8,?,?)`)
    .run(key, o.network ?? 'base-sepolia', account, JSON.stringify(log), f.now, f.now);
}
/** A block of an address the scanner set aside: too many logs for one request. */
async function setAside(f: Fixture, account: string, block: bigint) {
  await f.db.prepare(`INSERT INTO chain_skipped(network,reader,block_number,address,attempts,next_try_at,state,created_at)
    VALUES ('base-sepolia','secondary',?,?,2,?,'open',?)`).run(block, f.address(account), f.now, f.now);
}

test('an idle network asks nothing after the start-up checks, also with deposits below the threshold', async () => {
  const f = await fixture();
  await f.step();
  // Start-up: chain id, factory and forwarder code from both providers, and the gas payer balance once.
  assert.deepEqual([f.primary.calls, f.secondary.calls], [['chainId', 'code', 'code', 'balance'], ['chainId', 'code', 'code']]);
  const before = f.calls();
  for (let i = 0; i < 100; i++) { f.advance(5000); await f.step(); }
  const p = await f.player();
  await f.deposit(p, 5_000_000n);
  for (let i = 0; i < 100; i++) { f.advance(5000); await f.step(); }
  assert.equal(f.calls(), before, 'no request in 200 idle steps');
  await f.store.flush();
  const usage = await f.db.prepare("SELECT role,sum(requests) AS n FROM chain_usage WHERE kind='sweep' GROUP BY role ORDER BY role").all();
  assert.deepEqual(usage.map(r => [r.role, Number(r.n)]), [['primary', 4], ['secondary', 3]]);
  assert.equal((await f.status()).networks[0].sweep!.wait!.reason, 'amount');

  // With sweeping off and nothing open the network costs nothing at all.
  const off = await fixture({ sweep: { enabled: false } });
  const q = await off.player();
  await off.deposit(q, 500_000_000n, { at: off.now - 100 * HOUR });
  for (let i = 0; i < 100; i++) { off.advance(5000); await off.step(); }
  assert.equal(off.calls(), 0);
  assert.deepEqual((await off.status()).networks[0].sweep!.wait, { reason: 'off', since: null, until: null });
});

test('the chain id, the factory with its treasury and the forwarder logic are checked before signing, hourly after a failure and after a resume', async () => {
  const f = await fixture();
  const p = await f.player();
  await f.deposit(p, 150_000_000n);
  f.secondary.chainIdOverride = 1;
  await f.step();
  const causes = () => f.codes('sweep-factory').map(a => a.params!.cause);
  assert.deepEqual(causes(), ['chain-id']);
  assert.equal(f.count('send') + f.count('estimateGas') + f.count('fees'), 0, 'nothing is decided or signed');
  const waiting = f.calls();
  f.advance(59 * 60_000); await f.step();
  assert.equal(f.calls(), waiting, 'nothing is asked during the hour');
  assert.equal((await f.status()).networks[0].sweep!.wait!.reason, 'factory');
  f.secondary.chainIdOverride = undefined;
  // The factory of another treasury at the same address, then no factory at all, then a foreign forwarder logic.
  for (const [role, address, code, cause] of [['primary', FACTORY, FOREIGN.factoryCode, 'factory'], ['secondary', FACTORY, '0x', 'factory'],
    ['primary', LOGIC, FOREIGN.logicCode, 'forwarder'],
    // Our code with zero immutables proves neither the treasury nor the logic.
    ['secondary', FACTORY, ARTIFACTS.contracts.RoyalDepositFactory.deployedBytecode, 'factory'],
    ['primary', LOGIC, ARTIFACTS.contracts.RoyalDepositForwarder.deployedBytecode, 'forwarder']] as const) {
    f.primary.codeOverride.clear(); f.secondary.codeOverride.clear();
    f[role].codeOverride.set(address, code);
    f.advance(HOUR); await f.step();
    assert.equal(causes().at(-1), cause);
    assert.equal(f.count('send'), 0);
  }
  // The factory of the old build (its sweep open to anyone) at both providers has a cause of its own; at one provider it is a mismatch.
  for (const [both, cause] of [[true, 'legacy'], [false, 'factory']] as const) {
    f.primary.codeOverride.clear(); f.secondary.codeOverride.clear();
    f.primary.codeOverride.set(FACTORY, OLD.factoryCode);
    if (both) f.secondary.codeOverride.set(FACTORY, OLD.factoryCode);
    f.advance(HOUR); await f.step();
    assert.equal(causes().at(-1), cause);
    assert.equal(f.count('send') + f.count('estimateGas'), 0);
  }
  const old = ownerText(f.codes('sweep-factory').find(a => a.params!.cause === 'legacy')!);
  assert.equal(old.title, 'Сеть Base Sepolia: сбор в кошелёк казино не запускается, фабрика в настройках старой сборки: сбор с неё может запустить кто угодно.');
  assert.match(old.advice, /^Разверни новую фабрику, в которой сбор запускают только сервер и кошелёк казино/);
  f.primary.codeOverride.clear(); f.secondary.codeOverride.clear();
  f.advance(CHECK_WAIT_MS); await f.step();
  assert.equal(f.chain.accepted.length, 1, 'once the check passes the sweep goes');
  await settle(f);

  // The scanner halts the network: no request at all; after the owner resumes it, the check runs again first.
  await f.db.prepare(`INSERT INTO chain_networks(network,halted_reason,halted_at,halt_seq,updated_at) VALUES ('base-sepolia','provider chain id mismatch',?,1,?)
    ON CONFLICT (network) DO UPDATE SET halted_reason=excluded.halted_reason,halted_at=excluded.halted_at,halt_seq=1`).run(f.now, f.now);
  const halted = f.calls();
  for (let i = 0; i < 5; i++) { f.advance(10 * 60_000); await f.step(); }
  assert.equal(f.calls(), halted);
  await f.store.resumeHalt(randomUUID(), { commandId: randomUUID(), network: 'base-sepolia', haltSeq: 1, reason: 'Проверил провайдеров' });
  const mark = f.primary.calls.length;
  f.advance(60_000); await f.step();
  assert.deepEqual(f.primary.calls.slice(mark, mark + 3), ['chainId', 'code', 'code']);
});

test('a factory found to be of the old build after an upgrade lets the sweep already signed for it end, its price raised, and starts no new one', async () => {
  const f = await fixture();
  await f.deposit(await f.player(), 150_000_000n);
  await f.step();
  assert.equal(f.chain.accepted.length, 1);
  // The payment service restarts and finds the old build at both providers, the sweep still below the market.
  f.primary.codeOverride.set(FACTORY, OLD.factoryCode); f.secondary.codeOverride.set(FACTORY, OLD.factoryCode);
  await f.restart();
  f.chain.baseFee = 30_000_000n; f.chain.mine();
  f.advance(61_000); await f.step();
  assert.deepEqual(f.codes('sweep-factory').map(a => a.params!.cause), ['legacy']);
  assert.match(ownerText(f.codes('sweep-factory')[0]).advice, /Уже отправленный сбор доводится до конца, новый не начинается\.$/);
  assert.equal(f.chain.accepted.length, 2, 'its price is raised: the gas payer\'s nonce is not left stuck');
  await settle(f);
  assert.equal((await f.sweeps())[0].state, 'final');
  assert.equal(f.chain.balance(USDC, TREASURY), 150_000_000n);
  // No new sweep while the factory is of the old build, checked again hourly; nothing is estimated.
  await f.deposit(await f.player(), 150_000_000n);
  const estimates = f.count('estimateGas'), checks = f.count('chainId');
  for (let i = 0; i < 6; i++) { f.advance(HOUR); await f.step(); }
  assert.deepEqual([f.chain.accepted.length, f.count('estimateGas') - estimates], [2, 0]);
  assert.ok(f.count('chainId') - checks >= 2 * 5 && f.count('chainId') - checks <= 2 * 6, 'the check runs about hourly');
  assert.ok(f.codes('sweep-factory').every(a => a.params!.cause === 'legacy'));
  // Once the settings name a factory of the current build, sweeps go again.
  f.primary.codeOverride.clear(); f.secondary.codeOverride.clear();
  f.advance(HOUR); await f.step();
  assert.equal(f.chain.accepted.length, 3);
});

test('the factory must name the gas payer as its sweeper: otherwise nothing is estimated or signed, no address is taken as frozen, and it is read again hourly', async () => {
  const f = await fixture();
  const ids = sortByAddress(f, [await f.player(), await f.player()]);
  for (const id of ids) await f.deposit(id, 80_000_000n);
  // The casino wallet set another sweeper (RoyalDepositFactory.setSweeper): every estimate from the gas payer would revert.
  f.chain.sweeper = STRANGER;
  await f.step();
  assert.equal(f.count('estimateGas') + f.count('send'), 0, 'a refused estimate would look like frozen addresses');
  assert.deepEqual(f.codes('sweep-sweeper').map(a => [a.params, a.subject, a.gated]), [[{ cause: 'other', sweeper: STRANGER, payer: PAYER }, STRANGER, true]]);
  assert.equal((await f.marks()).filter(m => m.frozen_at !== null).length, 0);
  const status = await f.status();
  assert.equal(status.networks[0].sweep!.wait!.reason, 'sweeper');
  assert.ok(chainAttention(status, f.now).some(i => i.level === 'critical'
    && i.text === 'Сеть Base Sepolia: сбор остановлен, фабрика не принимает сбор от адреса оплаты комиссий.'));
  assert.match(CHAIN_SWEEP_WAIT_TEXT.sweeper, /setSweeper/);
  const text = ownerText(f.codes('sweep-sweeper')[0]);
  assert.equal(text.title, 'Сеть Base Sepolia: сбор в кошелёк казино остановлен, фабрика принимает сбор не от адреса оплаты комиссий сервера.');
  assert.ok(text.advice.startsWith(`В фабрике указан сборщик ${STRANGER}, а сервер платит комиссии с адреса ${PAYER}. `));
  assert.ok(text.advice.includes(`отправь из кошелька казино вызов setSweeper фабрики с адресом ${PAYER}`));
  const calls = f.count('call');
  f.advance(59 * 60_000); await f.step();
  assert.equal(f.count('call') + f.count('estimateGas') + f.count('send'), calls, 'nothing is asked during the hour');
  // The casino wallet sets the server's address back: the next hourly read lets the sweep go.
  f.chain.sweeper = PAYER;
  f.advance(60_000); await f.step();
  assert.equal(f.chain.accepted.length, 1);
  await settle(f);
  assert.equal(f.chain.balance(USDC, TREASURY), 160_000_000n);
  assert.equal(f.codes('sweep-sweeper').length, 1);

  // A factory that answers no sweeper at all (its sweeper() reverts) is refused the same way, with a cause of its own.
  const g = await fixture();
  await g.deposit(await g.player(), 150_000_000n);
  g.chain.sweeper = null;
  await g.step();
  assert.equal(g.count('estimateGas') + g.count('send'), 0);
  assert.deepEqual(g.codes('sweep-sweeper').map(a => [a.params, a.subject]), [[{ cause: 'missing', payer: PAYER }, 'missing']]);
  assert.equal(ownerText(g.codes('sweep-sweeper')[0]).title,
    'Сеть Base Sepolia: сбор в кошелёк казино остановлен, фабрика не назвала адрес, от которого принимает сбор.');

  // The daily recheck of an address the issuer froze estimates nothing either: the freeze is lifted, but the address waits, unchanged.
  const h = await fixture();
  const pair = sortByAddress(h, [await h.player(), await h.player()]);
  for (const id of pair) await h.deposit(id, 80_000_000n);
  const frozen = h.address(pair[0]);
  h.chain.frozen.add(USDC + '|' + frozen);
  await h.step(); await settle(h);
  const [mark] = (await h.marks()).filter(m => m.frozen_at !== null);
  assert.equal(mark.address, frozen);
  h.chain.frozen.delete(USDC + '|' + frozen);
  h.chain.sweeper = STRANGER;
  h.advance(Number(mark.frozen_checked_at) + RECHECK_MS - h.now);
  const estimates = h.count('estimateGas');
  await h.step();
  assert.equal(h.count('estimateGas'), estimates);
  assert.deepEqual(h.codes('sweep-sweeper').map(a => a.params!.cause), ['other']);
  const still = (await h.marks()).find(m => m.address === frozen)!;
  assert.deepEqual([Number(still.frozen_at), Number(still.frozen_checked_at)], [Number(mark.frozen_at), Number(mark.frozen_checked_at)]);
  assert.equal(h.codes('sweep-unfrozen').length, 0);
  h.chain.sweeper = PAYER;
  h.advance(CHECK_WAIT_MS); await h.step();
  assert.deepEqual(h.codes('sweep-unfrozen').map(a => a.params), [{ token: 'USDC', address: frozen }]);
});

test('the sweeper is read at both providers: a disagreement or a failure signs nothing, is retried every minute and reported once it lasts', async () => {
  const f = await fixture();
  await f.deposit(await f.player(), 150_000_000n);
  // The secondary provider already answers the sweeper the casino wallet just set, the primary one still the gas payer.
  f.secondary.sweeperOverride = STRANGER;
  await f.step();
  assert.equal(f.count('call'), 2, 'the sweeper at both providers');
  assert.equal(f.count('estimateGas') + f.count('send'), 0, 'nothing is estimated or signed while one provider names another sweeper');
  assert.equal((await f.status()).networks[0].sweep!.wait!.reason, 'retry', 'a disagreement is retried like a nonce disagreement');
  // Reported once it has lasted 30 minutes (at most every ten minutes), as a step that does not get through; never a refusal.
  for (let i = 0; i < 29; i++) { f.advance(60_000); await f.step(); }
  assert.equal(f.codes('sweep-step').length, 0, 'not before 30 minutes');
  assert.equal(f.count('call'), 60, 'read again every minute');
  for (let i = 0; i < 2; i++) { f.advance(60_000); await f.step(); }
  const disagreement = f.codes('sweep-step');
  assert.ok(disagreement.length >= 1);
  for (const x of disagreement) assert.deepEqual([x.params, x.gated], [{ detail: 'sweeper disagreement' }, true]);
  assert.deepEqual([f.count('estimateGas') + f.count('send'), f.codes('sweep-sweeper').length], [0, 0]);
  // The other way round: the primary provider names another sweeper, the secondary one the gas payer.
  f.secondary.sweeperOverride = undefined; f.primary.sweeperOverride = STRANGER;
  f.advance(60_000); await f.step();
  assert.equal(f.count('estimateGas') + f.count('send'), 0);
  assert.equal((await f.status()).networks[0].sweep!.wait!.reason, 'retry');
  // A provider failing to answer the sweeper signs nothing either: a failed step, retried every minute.
  f.primary.sweeperOverride = undefined;
  f.secondary.failures.set('call', 1);
  f.advance(60_000); await f.step();
  assert.equal(f.count('estimateGas') + f.count('send'), 0);
  assert.equal((await f.status()).networks[0].sweep!.wait!.reason, 'retry');
  // Both providers agree again: the sweep goes at the next minute.
  f.secondary.sweeperOverride = undefined;
  f.advance(60_000); await f.step();
  assert.equal(f.chain.accepted.length, 1);
  await settle(f);
  assert.equal(f.chain.balance(USDC, TREASURY), 150_000_000n);
  // Both providers naming the other address is the refusal of the factory, as before.
  await f.deposit(await f.player(), 150_000_000n);
  f.primary.sweeperOverride = f.secondary.sweeperOverride = STRANGER;
  f.advance(PAUSE_MS); await f.step();
  assert.deepEqual(f.codes('sweep-sweeper').map(a => a.params!.cause), ['other']);
  // The casino wallet named itself: a cause of its own.
  const g = await fixture();
  await g.deposit(await g.player(), 150_000_000n);
  g.chain.sweeper = TREASURY;
  await g.step();
  assert.deepEqual(g.codes('sweep-sweeper').map(a => [a.params, a.subject]), [[{ cause: 'treasury', sweeper: TREASURY, payer: PAYER }, TREASURY]]);
  assert.equal(g.count('estimateGas') + g.count('send'), 0);
});

test('the price of an open sweep is raised without reading the sweeper, so its nonce is never left stuck behind a low price', async () => {
  const f = await fixture();
  await f.deposit(await f.player(), 150_000_000n);
  await f.step();
  assert.equal(f.chain.accepted.length, 1);
  // The casino wallet changes the sweeper while the sweep waits below the market.
  f.chain.sweeper = STRANGER;
  f.chain.baseFee = 30_000_000n;
  f.chain.mine();
  const calls = f.count('call');
  f.advance(61_000); await f.step();
  assert.equal(f.chain.accepted.length, 2, 'the replacement goes');
  assert.equal(f.count('call'), calls, 'no sweeper read before a replacement');
  // The factory now refuses the gas payer: the sweep reverts in its block and the nonce is used up all the same.
  await settle(f);
  const [sweep] = await f.sweeps();
  assert.equal(sweep.state, 'reverted');
  assert.equal(f.chain.nonceOf(PAYER, 'finalized'), 1n);
  assert.equal(ownerText(f.codes('sweep-reverted')[0]).advice.includes('Если откат вызван сменой сборщика в фабрике, сбор не начнётся'), true);
});

test('while the factory refuses the gas payer the daily recheck still reads every frozen address and reports what left it', async () => {
  // An address the issuer froze, unfrozen later, emptied by the casino wallet and topped up again: 80 of 110 recorded are missing.
  const shortfall = async () => {
    const f = await fixture();
    const ids = sortByAddress(f, [await f.player(), await f.player()]);
    for (const id of ids) await f.deposit(id, 80_000_000n);
    const frozen = f.address(ids[0]);
    f.chain.frozen.add(USDC + '|' + frozen);
    await f.step(); await settle(f);
    const [mark] = (await f.marks()).filter(m => m.frozen_at !== null);
    assert.equal(mark.address, frozen);
    f.chain.frozen.delete(USDC + '|' + frozen);
    f.chain.treasurySweep(USDC, [ids[0]]); f.chain.finalize();
    await f.deposit(ids[0], 30_000_000n);
    f.chain.sweeper = STRANGER;
    f.advance(Number(mark.frozen_checked_at) + RECHECK_MS - f.now);
    return { f, frozen, mark };
  };
  const { f, frozen, mark } = await shortfall();
  const before = f.count('estimateGas');
  await f.step();
  assert.equal(f.count('estimateGas'), before, 'no estimate while the factory refuses the gas payer');
  assert.deepEqual(f.codes('sweep-emptied').map(a => a.params), [{ token: 'USDC', address: frozen, units: '80000000' }]);
  assert.deepEqual(f.codes('sweep-sweeper').map(a => a.params!.cause), ['other']);
  const row = (await f.marks()).find(m => m.address === frozen)!;
  assert.equal(BigInt(row.emptied_units), 80_000_000n);
  assert.deepEqual([Number(row.frozen_at), Number(row.frozen_checked_at)], [Number(mark.frozen_at), Number(mark.frozen_checked_at)],
    'freeze and check time stay: the address is estimated once the sweeper is right');
  // During the sweeper wait no recheck runs: nothing at all is asked.
  const calls = f.calls(), estimates = f.count('estimateGas');
  for (let i = 0; i < 59; i++) { f.advance(60_000); await f.step(); }
  assert.equal(f.calls(), calls, 'nothing is asked during the sweeper wait');
  // Three days of hourly steps with the sweeper wrong: no second report, no estimate, no freeze lifted.
  for (let i = 0; i < 72; i++) { f.advance(HOUR); await f.step(); }
  assert.equal(f.codes('sweep-emptied').length, 1);
  assert.equal(f.count('estimateGas'), estimates);
  assert.equal(f.codes('sweep-unfrozen').length, 0);
  // The casino wallet sets the server's address back: the waiting address is estimated at once and can be swept again.
  f.chain.sweeper = PAYER;
  f.advance(HOUR); await f.step();
  assert.deepEqual(f.codes('sweep-unfrozen').map(a => a.params), [{ token: 'USDC', address: frozen }]);

  // Two frozen addresses: A frozen first and still holding money, B frozen later, unfrozen and emptied by a sweep of the factory's new
  // sweeper. The older row needing an estimate does not hide B.
  const g = await fixture();
  const [a, b, c] = [await g.player(), await g.player(), await g.player()];
  await g.deposit(a, 80_000_000n); await g.deposit(c, 80_000_000n);
  g.chain.frozen.add(USDC + '|' + g.address(a));
  await g.step(); await settle(g);
  g.advance(2 * HOUR);
  await g.deposit(b, 80_000_000n); await g.deposit(c, 80_000_000n);
  g.chain.frozen.add(USDC + '|' + g.address(b));
  await g.step(); await settle(g);
  const marks = (await g.marks()).filter(m => m.frozen_at !== null).sort((x, y) => Number(x.frozen_checked_at) - Number(y.frozen_checked_at));
  assert.deepEqual(marks.map(m => m.address), [g.address(a), g.address(b)]);
  g.chain.frozen.delete(USDC + '|' + g.address(b));
  g.chain.sweeper = STRANGER;
  assert.ok(g.chain.run(sweepCalldata([depositSalt(b)], USDC), true, STRANGER).status);
  g.chain.finalize();
  g.advance(Number(marks[1].frozen_checked_at) + RECHECK_MS - g.now);
  const estimated = g.count('estimateGas');
  await g.step();
  assert.deepEqual(g.codes('sweep-emptied').map(x => [x.params!.address, x.params!.units]), [[g.address(b), '80000000']]);
  assert.equal(g.count('estimateGas'), estimated);
});

test('more frozen addresses than one recheck reads: those waiting for the sweeper step aside for a day, so the later ones are read too', async () => {
  const f = await fixture();
  // Five addresses frozen first, then one more two hours later.
  const first = [await f.player(), await f.player(), await f.player(), await f.player(), await f.player()], late = await f.player();
  const free = await f.player();
  for (const id of first) { await f.deposit(id, 80_000_000n); f.chain.frozen.add(USDC + '|' + f.address(id)); }
  await f.deposit(free, 80_000_000n);
  for (let i = 0; i < 20 && (await f.marks()).filter(m => m.frozen_at !== null).length < 5; i++) { f.advance(PAUSE_MS); await f.step(); await settle(f); }
  assert.equal((await f.marks()).filter(m => m.frozen_at !== null).length, 5);
  f.advance(2 * HOUR);
  await f.deposit(late, 80_000_000n); await f.deposit(free, 80_000_000n);
  f.chain.frozen.add(USDC + '|' + f.address(late));
  for (let i = 0; i < 20 && (await f.marks()).filter(m => m.frozen_at !== null).length < 6; i++) { f.advance(PAUSE_MS); await f.step(); await settle(f); }
  const marks = (await f.marks()).filter(m => m.frozen_at !== null);
  assert.equal(marks.length, 6);
  const newest = Math.max(...marks.map(m => Number(m.frozen_checked_at)));
  assert.equal(Number(marks.find(m => m.address === f.address(late))!.frozen_checked_at), newest);
  // The late address is unfrozen and emptied by the factory's new sweeper; the five older ones stay frozen with their money.
  f.chain.frozen.delete(USDC + '|' + f.address(late));
  f.chain.sweeper = STRANGER;
  assert.ok(f.chain.run(sweepCalldata([depositSalt(late)], USDC), true, STRANGER).status);
  f.chain.finalize();
  f.advance(newest + RECHECK_MS - f.now);
  await f.step();
  assert.equal(f.codes('sweep-emptied').length, 0, 'the first recheck reads the five older addresses');
  f.advance(HOUR); await f.step();
  assert.deepEqual(f.codes('sweep-emptied').map(x => [x.params!.address, x.params!.units]), [[f.address(late), '80000000']]);
  assert.equal(f.count('send'), f.chain.accepted.length);
});

test('waiting addresses of one token go in one transaction, largest first, for amount, age or a full batch', async () => {
  const f = await fixture();
  const [a, b, c] = [await f.player(), await f.player(), await f.player()];
  await f.deposit(a, 30_000_000n); await f.deposit(b, 50_000_000n); await f.deposit(c, 40_000_000n);
  await f.step();
  assert.equal(f.chain.accepted.length, 1);
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data), { token: USDC, salts: [b, c, a].map(depositSalt) });
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.reason, sweep.addresses, Number(sweep.expected_units), sweep.state, Number(sweep.nonce), sweep.payer], ['amount', 3, 120_000_000, 'open', 0, PAYER]);
  assert.equal(f.lines.at(-1), `Chain gateway sweep ${sweep.id} on base-sepolia: nonce 0, 3 addresses, attempt 1 signed`);
  await settle(f);
  assert.equal(f.chain.balance(USDC, TREASURY), 120_000_000n);
  for (const id of [a, b, c]) assert.equal(f.chain.balance(USDC, f.address(id)), 0n);
  const [done] = await f.sweeps();
  assert.deepEqual([done.state, done.swept_raw, Number(done.swept_units), Number(done.final_block)], ['final', '120000000', 120_000_000, 1001]);
  const items = await f.db.prepare('SELECT address,swept_raw FROM chain_sweep_items ORDER BY position').all();
  assert.deepEqual(items.map(i => [i.address, i.swept_raw]), [[f.address(b), '50000000'], [f.address(c), '40000000'], [f.address(a), '30000000']]);
  assert.equal(f.lines.at(-1), `Chain gateway sweep ${sweep.id} on base-sepolia: nonce 0, 3 addresses, final`);
  const row = await f.db.prepare('SELECT payer,next_nonce FROM chain_sweep_networks').get();
  assert.deepEqual([row!.payer, Number(row!.next_nonce)], [PAYER, 1]);

  // Age: the old address goes first, a young one joins it.
  const g = await fixture();
  const [old, young] = [await g.player(), await g.player()];
  await g.deposit(old, 2_000_000n, { at: g.now - 73 * HOUR }); await g.deposit(young, 8_000_000n);
  await g.step();
  assert.deepEqual(decodeSweep(g.chain.accepted[0].data).salts, [old, young].map(depositSalt));
  assert.equal((await g.sweeps())[0].reason, 'age');

  // A full batch: maxAddresses waiting addresses, the largest of them.
  const h = await fixture({ sweep: { maxAddresses: 3 } });
  const ids = [await h.player(), await h.player(), await h.player(), await h.player()];
  for (const [i, id] of ids.entries()) await h.deposit(id, BigInt(2 + i) * 1_000_000n);
  await h.step();
  assert.deepEqual(decodeSweep(h.chain.accepted[0].data).salts, [ids[3], ids[2], ids[1]].map(depositSalt));
  assert.equal((await h.sweeps())[0].reason, 'full');
});

test('fees: an address must pay for its own gas, the batch for the transaction, and the L1 fee counts', async () => {
  // A dear network drops the small address by the address rule.
  const f = await fixture();
  f.chain.baseFee = 100_000_000n;
  const [a, b, c] = [await f.player(), await f.player(), await f.player()];
  await f.deposit(a, 60_000_000n); await f.deposit(b, 50_000_000n); await f.deposit(c, 1_000_000n);
  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data).salts, [a, b].map(depositSalt));

  // Three old addresses that each just pay for themselves cannot pay for the transaction: the batch rule drops them one by one.
  // That is not a fee above the limit: they wait for more money, silently.
  const g = await fixture();
  const small = [await g.player(), await g.player(), await g.player()];
  for (const id of small) await g.deposit(id, 330_000n, { at: g.now - 80 * HOUR });
  await g.step();
  assert.deepEqual([g.count('fees'), g.count('estimateGas'), g.count('send')], [1, 0, 0]);
  assert.equal((await g.status()).networks[0].sweep!.wait!.reason, 'amount');
  // A larger young deposit pays for them all.
  const big = await g.player();
  await g.deposit(big, 50_000_000n);
  g.advance(FEE_WAIT_MS); await g.step();
  assert.deepEqual(decodeSweep(g.chain.accepted[0].data).salts, [...sortByAddress(g, small), big].map(depositSalt));
  assert.equal((await g.sweeps())[0].reason, 'age');

  // An L1 data fee above the share pauses the sweep; a lower one lets it go and is paid on top of gas.
  const h = await fixture({ sweep: { l1Fee: 'op-stack' } });
  h.chain.opStack = true; h.chain.l1Fee = 10n ** 14n;
  const p = await h.player();
  await h.deposit(p, 20_000_000n, { at: h.now - 73 * HOUR });
  await h.step();
  assert.deepEqual([h.count('call'), h.count('send')], [3, 0], 'the factory\'s sweeper at both providers, then the L1 fee');
  assert.equal((await h.status()).networks[0].sweep!.wait!.reason, 'fee');
  h.chain.l1Fee = 10n ** 12n;
  h.advance(FEE_WAIT_MS); await h.step();
  assert.equal(h.chain.accepted.length, 1);
  await settle(h);
  const [sweep] = await h.sweeps();
  assert.deepEqual([sweep.state, sweep.l1_fee_wei, sweep.fee_wei], ['final', '1000000000000', String(100_000n * 11_000_000n + 10n ** 12n)]);

  // Frozen addresses and addresses the factory does not derive are left out.
  const k = await fixture();
  const [x, y, z] = [await k.player(), await k.player(), await k.player()];
  await k.deposit(x, 150_000_000n); await k.deposit(y, 150_000_000n); await k.deposit(z, 30_000_000n, { address: '0x' + 'de'.repeat(20) });
  await k.db.prepare(`INSERT INTO chain_sweep_marks(network,token,address,account_id,frozen_at,frozen_checked_at,updated_at)
    VALUES ('base-sepolia',?,?,?,?,?,?)`).run(USDC, k.address(y), y, k.now, k.now, k.now);
  await k.step();
  assert.deepEqual(decodeSweep(k.chain.accepted[0].data).salts, [depositSalt(x)]);
  assert.equal(k.codes('address').length, 1);
});

test('marks: transfers before the sweep in its block were swept, later ones wait, and a late find below the mark is not swept twice', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n, { block: 990n, log: 0 });
  await f.step();
  // Before the sweep is mined: a transfer the safety pass finds only later (block 995) and one earlier in the sweep's own block.
  f.chain.mint(USDC, f.address(a), 4_000_000n + 7_000_000n);
  await settle(f, 5);
  const [sweep] = await f.sweeps();
  assert.deepEqual([Number(sweep.final_block), sweep.mark_log, sweep.swept_raw], [1001, 5, '161000000']);
  const [mark] = await f.marks();
  assert.deepEqual([Number(mark.swept_block), mark.swept_log, Number(mark.sweep_id), mark.frozen_at], [1001, 5, Number(sweep.id), null]);
  // After it, in the same block, another transfer arrives.
  f.chain.mint(USDC, f.address(a), 9_000_000n);
  await f.deposit(a, 7_000_000n, { block: 1001n, log: 3, onChain: false });
  await f.deposit(a, 9_000_000n, { block: 1001n, log: 9, onChain: false });
  await f.deposit(a, 4_000_000n, { block: 995n, log: 0, onChain: false });
  const waiting = (await f.status()).networks[0].sweep!.waiting;
  assert.deepEqual(waiting.map(w => [w.token, w.units, w.addresses]), [['USDC', '9000000', 1]]);
  // The day after, every swept unit is matched by a recorded deposit: no alert.
  await f.scanned(BigInt(sweep.final_block));
  f.advance(RECONCILE_MS); await f.step();
  assert.equal(f.codes('sweep-unmatched').length, 0);
  assert.equal((await f.sweeps())[0].reconcile_at, null);

  // The casino wallet sweeps first: our sweep moves nothing, the mark is -1, so later transfers of that block stay candidates.
  const g = await fixture();
  const [b, c] = [await g.player(), await g.player()];
  await g.deposit(b, 80_000_000n); await g.deposit(c, 70_000_000n);
  await g.step();
  g.chain.treasurySweep(USDC, [b, c]);
  await settle(g);
  const [empty] = await g.sweeps();
  assert.deepEqual([empty.state, empty.swept_raw, empty.mark_log, Number(empty.swept_units)], ['final', '0', -1, 0]);
  assert.deepEqual(g.codes('sweep-short').map(a => a.params), [{ sweep: Number(empty.id), token: 'USDC', swept: '0', expected: '150000000' }]);
  assert.equal(g.chain.balance(USDC, TREASURY), 150_000_000n, 'the money reached the treasury anyway');
  await g.deposit(b, 120_000_000n, { block: BigInt(empty.final_block), log: 0 });
  await g.step();
  assert.deepEqual(decodeSweep(g.chain.accepted.at(-1)!.data).salts, [depositSalt(b)], 'one empty slot, then everything is right');
  await settle(g);
  assert.deepEqual((await g.sweeps()).map(s => [s.state, s.swept_raw]), [['final', '0'], ['final', '120000000']]);
  assert.equal(g.chain.balance(USDC, TREASURY), 270_000_000n);
});

test('every attempt is saved before it is sent: a failed save sends nothing, a crash after it resends the same bytes, a lost answer is known', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  let lost: string | undefined;
  f.beforeCommit = async () => {
    const row = await f.db.prepare('SELECT hash FROM chain_sweep_txs').get();
    if (row) { lost = String(row.hash); f.beforeCommit = undefined; throw new Error('commit failed ' + row.hash); }
  };
  await f.step();
  assert.ok(lost);
  assert.deepEqual([f.count('send'), (await f.sweeps()).length], [0, 0]);
  assert.deepEqual(f.codes('sweep-step').map(a => a.params), [{ detail: 'internal error' }], 'the database text is not repeated');
  f.advance(RETRY_MS); await f.step();
  assert.deepEqual(f.chain.accepted.map(t => t.hash), [lost], 'the same fields give the same bytes');

  // The process dies after the save, before the request leaves: a new process sends exactly the saved bytes.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  g.primary.hook = method => { if (method === 'send') throw new Error('killed'); };
  await g.step();
  assert.equal(g.chain.accepted.length, 0);
  const [attempt] = await g.txs();
  g.primary.hook = undefined;
  await g.restart();
  g.advance(30_000); await g.step();
  assert.deepEqual(g.chain.accepted.map(t => [t.hash, t.raw]), [[attempt.hash, attempt.raw]]);
  await settle(g);
  assert.equal((await g.sweeps())[0].final_hash, attempt.hash);

  // Both answers are lost: the resend is known, and the chain has one transaction for the nonce.
  const h = await fixture();
  const c = await h.player();
  await h.deposit(c, 150_000_000n);
  h.primary.loseAnswers = 1; h.secondary.loseAnswers = 1;
  await h.step();
  assert.equal((await h.open())!.accepted_at, null);
  h.advance(15_000); await h.step();
  h.advance(15_000); await h.step();
  assert.notEqual((await h.open())!.accepted_at, null, 'known counts as accepted');
  assert.deepEqual([h.chain.accepted.length, (await h.txs()).length], [1, 1]);
  await settle(h);
  assert.equal(h.chain.mined.filter(m => m.from === PAYER).length, 1);
});

test('two sweepers on one database: one sweep is open, the loser sends nothing', async () => {
  const f = await fixture();
  const other = f.make();
  await f.step(); await f.step(other);
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.advance(DECIDE_MS);
  await Promise.all([f.step(), f.step(other)]);
  assert.deepEqual([(await f.sweeps()).length, (await f.txs()).length, f.chain.accepted.length, f.count('send')], [1, 1, 1, 1]);
  await settle(f);
  assert.equal(f.chain.balance(USDC, TREASURY), 150_000_000n);
});

test('nonce: the first use needs both providers, a lagging provider waits, a nonce used elsewhere is reported and taken', async () => {
  const f = await fixture();
  f.chain.foreign(); f.chain.foreign();
  const pay = async () => { const id = await f.player(); await f.deposit(id, 150_000_000n); };
  await pay();
  f.secondary.nonceLag = 1n;
  await f.step();
  assert.equal(f.count('send'), 0, 'the providers disagree on a nonce nobody saved yet');
  f.secondary.nonceLag = 0n;
  f.advance(RETRY_MS); await f.step();
  assert.equal(f.chain.accepted[0].nonce, 2n);
  await settle(f);

  // The primary provider is behind the nonce this service already used.
  await pay();
  f.primary.nonceLag = 1n;
  for (let i = 0; i < 31; i++) { await f.step(); f.advance(60_000); }
  assert.equal(f.chain.accepted.length, 1);
  assert.ok(f.codes('sweep-step').some(a => a.params!.detail === 'nonce behind'));
  f.primary.nonceLag = 0n;
  await f.step();
  assert.equal(f.chain.accepted[1].nonce, 3n);
  await settle(f);

  // A nonce used outside: the second provider must agree before it is taken.
  await pay();
  f.chain.foreign();
  f.secondary.nonceLag = 1n;
  await f.step();
  assert.deepEqual([f.chain.accepted.length, f.codes('sweep-key').length], [2, 0]);
  f.secondary.nonceLag = 0n;
  f.advance(RETRY_MS); await f.step();
  assert.deepEqual(f.codes('sweep-key').map(a => [a.params, a.subject]), [[{ nonce: '4' }, '4']]);
  assert.equal(f.chain.accepted[2].nonce, 5n);
  await settle(f);
  assert.equal(Number((await f.db.prepare('SELECT next_nonce FROM chain_sweep_networks').get())!.next_nonce), 6);
});

test('a transaction below the market is replaced with the same nonce, data and gas limit at a higher price, saved before it is sent', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  f.chain.baseFee = 30_000_000n;
  f.chain.mine();
  f.advance(30_000); await f.step();
  assert.equal((await f.txs()).length, 1, 'not before replaceAfter');
  f.advance(31_000); await f.step();
  const [first, second] = f.chain.accepted;
  assert.ok(second, 'attempt 2 reached the chain');
  assert.deepEqual([second.nonce, second.data, second.gasLimit, second.to], [first.nonce, first.data, first.gasLimit, first.to]);
  assert.ok(second.maxFee * 8n >= first.maxFee * 9n && second.tip * 8n >= first.tip * 9n, 'at least 12.5% higher');
  assert.deepEqual([second.tip, second.maxFee], [1_125_001n, 61_125_001n]);
  const attempts = await f.txs();
  assert.deepEqual(attempts.map(t => [t.attempt, t.hash]), [[1, first.hash], [2, second.hash]]);
  assert.equal(f.lines.at(-1)!.endsWith('nonce 0, 1 addresses, attempt 2 signed'), true);
  await settle(f);
  assert.equal((await f.sweeps())[0].final_hash, second.hash);

  // At the ceiling only the same bytes are sent again, and a stuck sweep is reported once.
  const g = await fixture({ sweep: { maxFeeWei: 21_000_000n } });
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  await g.step();
  g.chain.baseFee = 30_000_000n;
  for (let i = 0; i < 62; i++) { g.advance(60_000); await g.step(); }
  const [only] = await g.txs();
  assert.deepEqual([(await g.txs()).length, g.chain.accepted.length], [1, 1]);
  assert.ok(Number(only.sends) >= 6, 'rebroadcast every 10 minutes');
  assert.equal(g.codes('sweep-stuck').length, 1);
  assert.ok(g.now - START >= STUCK_ALERT_MS);

  // No more than MAX_ATTEMPTS attempts. A fee share of 10% leaves room for all of them, since every attempt keeps to the share.
  const h = await fixture({ sweep: { maxFeeWei: 10n ** 12n, maxFeeShareBps: 1000 } });
  const c = await h.player();
  await h.deposit(c, 150_000_000n);
  await h.step();
  for (let i = 0; i < 15; i++) { h.chain.baseFee = h.chain.accepted.at(-1)!.maxFee + 1n; h.advance(61_000); await h.step(); }
  assert.equal((await h.txs()).length, MAX_ATTEMPTS);
  assert.equal(h.chain.accepted.length, MAX_ATTEMPTS);

  // A first attempt refused as underpriced is replaced at the next check, without waiting.
  const k = await fixture();
  const d = await k.player();
  await k.deposit(d, 150_000_000n);
  k.primary.replies = ['underpriced'];
  await k.step();
  k.advance(15_000); await k.step();
  assert.deepEqual((await k.txs()).map(t => [t.attempt, t.refusal, t.tip_wei, t.max_fee_wei]),
    [[1, 'underpriced', '1000000', '21000000'], [2, null, '1125001', '23625001']]);

  // When attempt 1 is the one mined, the sweep ends with attempt 1.
  const m = await fixture();
  const e = await m.player();
  await m.deposit(e, 150_000_000n);
  await m.step();
  m.chain.baseFee = 30_000_000n;
  m.primary.swallow = m.secondary.swallow = true;
  m.advance(61_000); await m.step();
  assert.equal((await m.txs()).length, 2);
  m.chain.baseFee = 10_000_000n;
  await settle(m);
  assert.equal((await m.sweeps())[0].final_hash, m.chain.accepted[0].hash);
});

test('a fee spike signs nothing, costs one request per 15 minutes, is reported after 6 hours, and the sweep goes once fees fall', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.chain.baseFee = 2_000_000_000n;
  for (let t = 0; t < 360; t += 5) { await f.step(); f.advance(5 * 60_000); }
  assert.deepEqual([f.count('fees'), f.count('estimateGas'), f.count('send'), f.codes('sweep-fee').length], [24, 0, 0, 0]);
  await f.step();
  assert.deepEqual(f.codes('sweep-fee').map(a => a.params), [{ cap: '1' }]);
  assert.equal((await f.status()).networks[0].sweep!.wait!.since, START);
  f.chain.baseFee = 10_000_000n;
  f.advance(FEE_WAIT_MS); await f.step();
  assert.equal(f.chain.accepted.length, 1);
});

test('gas: too little stops new sweeps until topped up, a low balance is reported once a day, funds refused at sending keep the sweep open', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.chain.native.set(PAYER, 10n ** 12n);
  await f.step();
  assert.equal(f.count('send'), 0);
  assert.deepEqual(f.codes('sweep-gas-empty').map(a => a.params), [{ needed: String(120_000n * 21_000_000n), balance: '1000000000000', symbol: 'ETH' }]);
  assert.equal(f.codes('sweep-gas-low').length, 1, 'the idle refresh saw it below the threshold');
  assert.equal((await f.status()).networks[0].sweep!.wait!.reason, 'gas');
  // The cabinet counts sweeps the payer can pay from what the sweeper requires before it signs, not from the average fee.
  assert.equal((await f.status()).networks[0].sweep!.gas.reserveWei, String(120_000n * 21_000_000n));
  f.chain.native.set(PAYER, 10n ** 17n);
  f.advance(GAS_WAIT_MS); await f.step();
  assert.equal(f.chain.accepted.length, 1);
  const [signed] = await f.sweeps(), [attempt] = await f.txs();
  const reserve = String(BigInt(signed.gas_limit) * BigInt(attempt.max_fee_wei) + BigInt(signed.l1_fee_wei));
  assert.equal((await f.status()).networks[0].sweep!.gas.reserveWei, reserve, 'the last decision of this process');
  assert.equal((await f.make().decorate(await f.store.status())).networks[0].sweep!.gas.reserveWei, reserve, 'after a restart: the newest attempt');

  // Below the threshold all day: one notice per UTC day.
  const g = await fixture({ sweep: { lowGasWei: 10n ** 18n } });
  for (let i = 0; i < 2; i++) { const id = await g.player(); await g.deposit(id, 150_000_000n); await g.step(); await settle(g); }
  assert.equal(g.codes('sweep-gas-low').length, 1);
  g.advance(DAY); await g.step();
  assert.equal(g.codes('sweep-gas-low').length, 2);

  // A provider says the payer cannot pay: the sweep stays open and is resent after the gas pause.
  const h = await fixture();
  const b = await h.player();
  await h.deposit(b, 150_000_000n);
  h.primary.replies = ['funds'];
  await h.step();
  assert.deepEqual([(await h.open())!.state, (await h.txs())[0].refusal, h.codes('sweep-gas-empty').length], ['open', 'funds', 1]);
  h.advance(GAS_WAIT_MS); await h.step();
  assert.equal(h.chain.accepted.length, 1);
  await settle(h);

  // Idle, the balance is read every 6 hours.
  const k = await fixture();
  for (let i = 0; i <= 26; i++) { await k.step(); k.advance(30 * 60_000); }
  assert.equal(k.count('balance'), 3);
  const gas = (await k.status()).networks[0].sweep!.gas;
  assert.deepEqual([gas.balanceWei, gas.lowWei, gas.perSweepWei, gas.reserveWei], ['100000000000000000', '1000000000000000', null, null]);
});

test('a frozen address is found by halving with few estimates, left out and rechecked daily; the report shows it without asking a provider', async () => {
  const f = await fixture();
  const ids = sortByAddress(f, await Promise.all(Array.from({ length: 8 }, () => f.player())));
  for (const id of ids) await f.deposit(id, 20_000_000n);
  const frozen = f.address(ids[2]);
  f.chain.frozen.add(USDC + '|' + frozen);
  await f.step();
  const frozenSince = f.now;
  assert.equal(f.count('estimateGas'), 8, '1 + 2 * log2(8) + 1');
  assert.equal(f.count('call'), 3, 'the factory\'s sweeper at both providers, then one probe tells a frozen address from a paused token');
  assert.deepEqual(f.codes('sweep-frozen').map(a => [a.params, a.subject]), [[{ token: 'USDC', address: frozen, units: '20000000' }, 'USDC:' + frozen]]);
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data).salts, ids.filter((_, i) => i !== 2).map(depositSalt));

  // The owner report comes from the database and memory only.
  const calls = f.calls();
  const status = await f.status();
  assert.equal(f.calls(), calls);
  const n = status.networks[0].sweep!;
  const [attempt] = await f.txs();
  assert.deepEqual({ ...n.open!, createdAt: 0, acceptedAt: 0 }, { id: Number(attempt.sweep_id), token: 'USDC', nonce: 0, addresses: 7, expectedUnits: '140000000',
    attempts: 1, txHash: attempt.hash, createdAt: 0, acceptedAt: 0, minedBlock: null });
  assert.deepEqual(n.frozen, { count: 1, recent: 1, emptied: 0 });
  assert.deepEqual(status.frozen, [{ network: 'base-sepolia', token: 'USDC', address: frozen, playerId: ids[2], units: '20000000', since: f.now, checkedAt: f.now }]);
  assert.deepEqual(status.sweeps!.map(s => [s.state, s.txHash, s.addresses]), [['open', attempt.hash, 7]]);
  const text = JSON.stringify(status);
  assert.ok(!text.includes('https://') && !text.includes('example') && !text.toLowerCase().includes(KEY_HEX) && !text.includes(attempt.raw.slice(2, 200)));

  await settle(f);
  assert.deepEqual([f.chain.balance(USDC, TREASURY), f.chain.balance(USDC, frozen)], [140_000_000n, 20_000_000n]);
  const week = (await f.status()).networks[0].sweep!;
  const [done] = await f.sweeps();
  assert.deepEqual([week.week, week.gas.perSweepWei], [{ sweeps: 1, units: '140000000', feeWei: done.fee_wei }, done.fee_wei]);

  // The issuer lifts the freeze: the daily recheck finds it and the address is a candidate again.
  f.chain.frozen.delete(USDC + '|' + frozen);
  f.advance(frozenSince + RECHECK_MS - 60_000 - f.now); await f.step();
  assert.equal(f.codes('sweep-unfrozen').length, 0);
  f.advance(2 * 60_000); await f.step();
  assert.deepEqual(f.codes('sweep-unfrozen').map(a => a.params), [{ token: 'USDC', address: frozen }]);
  const mark = (await f.marks()).find(m => m.address === frozen)!;
  assert.deepEqual([mark.frozen_at, mark.frozen_checked_at], [null, null]);
  assert.deepEqual((await f.status()).networks[0].sweep!.waiting.map(w => w.units), ['20000000']);
});

test('a paused token or a frozen treasury pauses the token, never freezes addresses; a provider failure or the estimate limit excludes nothing unchecked', async () => {
  const f = await fixture();
  const [a, b] = [await f.player(), await f.player()];
  await f.deposit(a, 80_000_000n); await f.deposit(b, 80_000_000n);
  f.chain.paused.add(USDC);
  await f.step();
  // Calls: the factory's sweeper at both providers, then the probe of the token.
  assert.deepEqual([f.count('estimateGas'), f.count('call'), f.codes('sweep-token').length, (await f.marks()).length], [1, 3, 1, 0]);
  assert.deepEqual((await f.status()).networks[0].sweep!.tokenWaits.map(w => w.token), ['USDC']);
  for (let i = 0; i < 5; i++) { f.advance(10 * 60_000); await f.step(); }
  assert.equal(f.count('estimateGas'), 1, 'the token waits an hour');
  f.chain.paused.delete(USDC);
  f.advance(CHECK_WAIT_MS); await f.step();
  assert.equal(f.chain.accepted.length, 1);

  // The probe passes, but every address alone reverts, and the treasury cannot move a unit it holds: that is the token too.
  const g = await fixture();
  const [c, d] = [await g.player(), await g.player()];
  await g.deposit(c, 80_000_000n); await g.deposit(d, 80_000_000n);
  g.chain.mint(USDC, TREASURY, 5n);
  g.chain.locked.add(USDC);
  await g.step();
  assert.deepEqual([g.count('estimateGas'), g.codes('sweep-token').length, g.codes('sweep-frozen').length, (await g.marks()).length], [3, 1, 0, 0]);

  // A transport failure during the search excludes nothing; the next decision finishes it.
  const h = await fixture();
  const ids = sortByAddress(h, await Promise.all(Array.from({ length: 4 }, () => h.player())));
  for (const id of ids) await h.deposit(id, 40_000_000n);
  h.chain.frozen.add(USDC + '|' + h.address(ids[0]));
  let estimates = 0;
  h.primary.hook = method => { if (method === 'estimateGas' && ++estimates === 2) throw new ChainRpcError('eth_estimateGas failed: provider unreachable', 'transport'); };
  await h.step();
  assert.deepEqual([(await h.marks()).length, h.count('send')], [0, 0]);
  assert.deepEqual(h.codes('sweep-step').map(a => a.params), [{ detail: 'eth_estimateGas failed: provider unreachable' }]);
  h.primary.hook = undefined;
  h.advance(RETRY_MS); await h.step();
  assert.deepEqual((await h.marks()).map(m => [m.address, m.frozen_at === null]), [[h.address(ids[0]), false]]);
  assert.equal(decodeSweep(h.chain.accepted[0].data).salts.length, 3);

  // The estimate limit ends the search: only groups that passed go, nothing unchecked is marked.
  const k = await fixture();
  const many = sortByAddress(k, await Promise.all(Array.from({ length: 40 }, () => k.player())));
  for (const id of many) await k.deposit(id, 5_000_000n);
  for (let i = 0; i < 40; i += 4) k.chain.frozen.add(USDC + '|' + k.address(many[i]));
  await k.step();
  assert.equal(k.count('estimateGas'), 34, 'the first estimate, 32 while halving and the rest');
  assert.deepEqual([(await k.marks()).length, k.codes('sweep-frozen').length], [0, 0]);
  const salts = decodeSweep(k.chain.accepted[0].data).salts;
  assert.equal(salts.length, 15);
  assert.ok(salts.every(salt => many.some((id, i) => i % 4 !== 0 && depositSalt(id) === salt)), 'no frozen address was sent');
  await settle(k);
  assert.deepEqual((await k.status()).networks[0].sweep!.waiting.map(w => [w.units, w.addresses]), [['125000000', 25]], 'the rest stay candidates');
});

test('a sweep that reverts in its block records the fee, keeps the marks, moves the nonce and pauses the network for 6 hours across a restart', async () => {
  const f = await fixture();
  const ids = sortByAddress(f, [await f.player(), await f.player(), await f.player()]);
  for (const id of ids) await f.deposit(id, 50_000_000n);
  await f.step();
  f.chain.frozen.add(USDC + '|' + f.address(ids[1]));
  await settle(f);
  const [sweep] = await f.sweeps();
  assert.equal(sweep.state, 'reverted');
  assert.ok(Number(sweep.gas_used) > 0);
  assert.equal(sweep.fee_wei, String(BigInt(sweep.gas_used) * 11_000_000n));
  assert.deepEqual([(await f.marks()).length, Number((await f.db.prepare('SELECT next_nonce FROM chain_sweep_networks').get())!.next_nonce)], [0, 1]);
  assert.deepEqual(f.codes('sweep-reverted').map(a => a.params), [{ sweep: Number(sweep.id), outOfGas: 0 }]);
  await f.restart();
  const decided = () => f.count('fees') + f.count('estimateGas');
  const before = decided();
  for (let i = 0; i < 5; i++) { f.advance(HOUR); await f.step(); }
  assert.equal(decided(), before, 'the pause comes from the database');
  assert.deepEqual((await f.status()).networks[0].sweep!.wait, { reason: 'reverted', since: Number(sweep.ended_at), until: Number(sweep.ended_at) + PAUSE_MS });
  f.advance(HOUR); await f.step();
  assert.equal(f.codes('sweep-frozen').length, 1, 'the next decision finds the frozen address');
  const next = f.chain.accepted.at(-1)!;
  assert.deepEqual([next.nonce, decodeSweep(next.data).salts], [1n, [ids[0], ids[2]].map(depositSalt)]);
});

test('finality and reorganisations: a sweep ends only on agreeing final receipts, a dropped one is resent', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  f.chain.mine(); f.chain.finalize();
  f.primary.finalLag = 3n;
  f.advance(60_000); await f.step();
  assert.equal(Number((await f.open())!.seen_block), 1001);
  f.advance(60_000); await f.step();
  assert.ok(await f.open(), 'one provider is not final yet');
  f.primary.finalLag = 0n;
  f.advance(60_000); await f.step();
  assert.equal((await f.sweeps())[0].state, 'final');

  // A reorganisation drops the mined transaction before it is final: it is sent again and ends in the new block.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  await g.step();
  const block = g.chain.mine();
  g.advance(60_000); await g.step();
  assert.equal(Number((await g.open())!.seen_block), 1001);
  g.chain.reorg(block);
  g.chain.mine(); g.chain.mine(); g.chain.finalize();
  // A final block does not reorganise: an answer without receipts counts as a gap of the providers, FOREIGN_CHECKS of them as a reorganisation.
  for (let i = 1; i < FOREIGN_CHECKS; i++) {
    g.advance(RETRY_MS); await g.step();
    assert.equal(Number((await g.open())!.seen_block), 1001);
  }
  g.advance(RETRY_MS); await g.step();
  assert.equal((await g.open())!.seen_block, null);
  assert.ok(g.lines.at(-1)!.endsWith('reorged out'));
  for (let i = 0; i < 12 && g.chain.accepted.length < 2; i++) { g.advance(60_000); await g.step(); }
  assert.equal(g.chain.accepted.length, 2, 'the same bytes went out again');
  await settle(g);
  const [done] = await g.sweeps();
  assert.deepEqual([done.state, Number(done.final_block), done.final_block_hash, done.final_hash], ['final', 1003, g.chain.blockHash(1003n), g.chain.accepted[0].hash]);
  assert.equal(g.chain.balance(USDC, TREASURY), 150_000_000n);

  // Providers that disagree on the receipt end nothing; the owner hears of it after 10 checks.
  const h = await fixture();
  const c = await h.player();
  await h.deposit(c, 150_000_000n);
  await h.step();
  h.chain.mine(); h.chain.finalize();
  h.secondary.tamper = receipt => ({ ...receipt, gasUsed: receipt.gasUsed + 1n });
  h.advance(60_000); await h.step();
  for (let i = 0; i < 10; i++) { h.advance(60_000); await h.step(); }
  assert.deepEqual([(await h.open())!.checks, h.codes('sweep-receipt').length], [10, 1]);
  h.secondary.tamper = undefined;
  h.advance(60_000); await h.step();
  assert.equal((await h.sweeps())[0].state, 'final');

  // The finalized height is asked on a schedule from the blocks still to go.
  const k = await fixture();
  const d = await k.player();
  await k.deposit(d, 150_000_000n);
  await k.step();
  k.chain.mine(); k.chain.final = 900n;
  k.advance(60_000); await k.step();
  k.advance(60_000); await k.step();
  const asked = k.count('finalized');
  for (let t = 0; t < 200; t += 10) { k.advance(10_000); await k.step(); }
  assert.equal(k.count('finalized'), asked, '101 blocks of 2 seconds: no request for 202 seconds');
  k.advance(10_000); await k.step();
  assert.equal(k.count('finalized'), asked + 2);
});

test('a nonce used outside while a sweep is open releases it once both providers have that nonce final', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  f.chain.foreign();
  f.advance(15_000); await f.step();
  assert.ok(await f.open(), 'not final yet: wait');
  assert.equal(f.codes('sweep-key').length, 0);
  f.chain.finalize();
  // A miss of every receipt is counted over FOREIGN_CHECKS checks RETRY_MS apart; a check in between (here forced, as after a provider
  // that briefly answered a lower nonce) counts nothing.
  for (let i = 1; i < FOREIGN_CHECKS; i++) {
    f.advance(RETRY_MS); await f.step();
    await f.db.prepare("UPDATE chain_sweeps SET next_check_at=0 WHERE state='open'").run();
    f.advance(5_000); await f.step();
    assert.deepEqual([(await f.open())!.misses, f.codes('sweep-key').length], [i, 0]);
  }
  f.advance(RETRY_MS); await f.step();
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, sweep.end_reason], ['released', 'foreign']);
  assert.equal((await f.db.prepare('SELECT next_nonce FROM chain_sweep_networks').get())!.next_nonce, null);
  assert.deepEqual(f.codes('sweep-key').map(a => [a.params, a.subject]), [[{ nonce: '0' }, '0']]);
  // The owner sees a possible key leak under attention for 7 days, not only in the list of sweeps.
  const leak = (items: ReturnType<typeof chainAttention>) => items.filter(i => i.text.includes('ключ оплаты комиссий использован вне платёжного сервиса'));
  const released = await f.status();
  assert.deepEqual(released.networks[0].sweep!.foreign, { recent: 1 });
  assert.deepEqual(leak(chainAttention(released, f.now)).map(i => i.level), ['critical']);
  await f.step();
  assert.equal(f.chain.accepted.at(-1)!.nonce, 1n, 'the next sweep reads the nonce from both providers');
  await settle(f);
  assert.equal(f.chain.balance(USDC, TREASURY), 150_000_000n);
  f.advance(7 * DAY);
  const later = await f.status();
  assert.deepEqual([later.networks[0].sweep!.foreign, leak(chainAttention(later, f.now))], [{ recent: 0 }, []]);
});

test('refusals: both providers refusing releases the sweep and pauses 6 hours, one refusing is not enough', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.primary.replies = ['rejected']; f.secondary.replies = ['rejected'];
  await f.step();
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, sweep.end_reason, (await f.txs())[0].refusal], ['released', 'rejected', 'rejected']);
  assert.deepEqual(f.codes('sweep-rejected').map(a => a.params), [{ sweep: Number(sweep.id) }]);
  assert.equal((await f.status()).networks[0].sweep!.wait!.reason, 'rejected');
  for (let i = 0; i < 5; i++) { f.advance(HOUR); await f.step(); }
  assert.equal(f.count('send'), 2);
  f.advance(HOUR); await f.step();
  assert.equal(f.chain.accepted[0].nonce, 0n, 'the same nonce');
  // The same fields would give the refused bytes again, whose hash is saved: one more unit of gas limit makes a new transaction.
  const [refused, retry] = await f.txs();
  assert.deepEqual([f.chain.accepted[0].hash, f.chain.accepted[0].gasLimit, BigInt((await f.sweeps())[1].gas_limit)], [retry.hash, 120_001n, 120_001n]);
  assert.notEqual(refused.hash, retry.hash);
  await settle(f);

  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  g.primary.replies = ['rejected'];
  await g.step();
  assert.deepEqual([(await g.open())!.state, g.chain.accepted.length], ['open', 1]);
});

test('refusals in words the sweeper does not know: three rounds from both providers end an attempt; the fee cap of geth is final at once', async () => {
  const policy = 'transaction refused by policy 42';
  assert.equal(rpcErrorReason(-32000, policy), 'unclassified');
  // No provider ever took the sweep: after UNCLASSIFIED_ROUNDS rounds it is released like a double refusal.
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  for (const p of [f.primary, f.secondary]) p.refuse = () => said(policy);
  await f.step();
  assert.deepEqual([(await f.open())!.state, Number((await f.txs())[0].unclassified)], ['open', 1]);
  for (let i = 0; i < 40 && await f.open(); i++) { f.advance(15_000); await f.step(); }
  const [sweep] = await f.sweeps(), [tx] = await f.txs();
  assert.deepEqual([sweep.state, sweep.end_reason, tx.refusal, Number(tx.unclassified)], ['released', 'rejected', 'rejected', UNCLASSIFIED_ROUNDS]);
  assert.equal(f.count('send'), 2 * UNCLASSIFIED_ROUNDS);
  assert.deepEqual(f.codes('sweep-rejected').map(x => x.params), [{ sweep: Number(sweep.id) }]);
  assert.equal((await f.status()).networks[0].sweep!.wait!.reason, 'rejected');

  // A fee above the provider's own cap is refused for good in the first round.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  for (const p of [g.primary, g.secondary]) p.refuse = () => said('tx fee (6.40 ether) exceeds the configured cap (5.00 ether)');
  await g.step();
  assert.deepEqual((await g.sweeps()).map(s => [s.state, s.end_reason]), [['released', 'rejected']]);
  assert.equal(g.count('send'), 2);

  // A provider took attempt 1: a replacement refused that way only stops being sent, and attempt 1 is the one that goes on.
  const k = await fixture();
  const c = await k.player();
  await k.deposit(c, 150_000_000n);
  await k.step();
  const [first] = await k.txs();
  k.chain.baseFee = 30_000_000n;
  for (const p of [k.primary, k.secondary]) p.refuse = hash => hash === first.hash ? undefined : said(policy);
  k.advance(61_000); await k.step();
  for (let i = 0; i < 12; i++) { k.advance(15_000); await k.step(); }
  const [, second] = await k.txs();
  assert.deepEqual([second.refusal, Number(second.unclassified), Number(second.sends), (await k.open())!.state], ['rejected', 3, 6, 'open']);
  assert.equal(k.codes('sweep-rejected').length, 0);
  for (let i = 0; i < 20; i++) { k.advance(60_000); await k.step(); }
  assert.equal(Number((await k.txs())[1].sends), 6, 'the refused replacement is not sent again');
  assert.ok(Number((await k.txs())[0].sends) >= 2, 'attempt 1 is resent');
  k.chain.baseFee = 10_000_000n;
  await settle(k);
  assert.equal((await k.sweeps())[0].final_hash, first.hash);
});

test('while a replacement is not taken by any provider, the older attempt a provider took is resent too', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  const [first] = await f.txs();
  f.chain.baseFee = 30_000_000n;
  for (const p of [f.primary, f.secondary]) p.refuse = hash => hash === first.hash ? undefined : unreachable();
  f.advance(61_000); await f.step();
  assert.equal((await f.txs()).length, 2);
  // The pools drop attempt 1 and the fee falls back: only attempt 1 can still be mined.
  f.chain.pool.clear(); f.chain.seen.clear(); f.chain.baseFee = 10_000_000n;
  for (let i = 0; i < 80 && await f.open(); i++) { f.advance(15_000); await f.step(); f.chain.mine(); f.chain.finalize(); }
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, sweep.final_hash], ['final', first.hash]);
  assert.equal(f.chain.balance(USDC, TREASURY), 150_000_000n);
});

test('a sweep no provider takes is resent less and less often, and after an hour the owner hears that the providers do not take it', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.primary.failures.set('send', 100_000); f.secondary.failures.set('send', 100_000);
  await f.step();
  for (let t = 0; t < HOUR; t += 5_000) { f.advance(5_000); await f.step(); }
  const hour = f.count('send');
  for (let t = 0; t < HOUR; t += 5_000) { f.advance(5_000); await f.step(); }
  const sends = f.count('send') - hour, calls = f.calls();
  // At most one round of two sends per 10 minutes once the wait has grown; without it, a round every 30 seconds.
  assert.ok(hour <= 24 && sends <= 14, `${hour} sends in the first hour, ${sends} in the second`);
  assert.ok(calls <= 120, `${calls} requests in two hours`);
  assert.deepEqual(f.codes('sweep-refused').map(x => x.params), [{ sweep: Number((await f.open())!.id) }]);
  assert.equal(f.codes('sweep-stuck').length, 0, 'not a matter of price');
  // Two hours without an answer release nothing, and the advice promises no release while a provider does not answer.
  const refused = ownerText(f.codes('sweep-refused')[0]).advice;
  assert.match(refused, /только если оба провайдера откажут и ни один не держит его попыток.+Пока провайдер не отвечает, сбор ждёт\.$/);
  assert.doesNotMatch(refused, /трижды/);
  assert.equal((await f.sweeps()).filter(x => x.state === 'released').length, 0);
  f.primary.failures.clear(); f.secondary.failures.clear();
  for (let i = 0; i < 12 && !f.chain.accepted.length; i++) { f.advance(60_000); await f.step(); }
  assert.equal(f.chain.accepted.length, 1, 'sent again within 10 minutes once the providers answer');
  await settle(f);
  assert.equal((await f.sweeps())[0].state, 'final');
});

test('no attempt passes the providers\' fee cap of one coin: a batch is halved until it fits, a replacement stops below the cap', async () => {
  const f = await fixture({ sweep: { maxFeeWei: 10n ** 13n, nativeUsdCents: 1n, maxFeeShareBps: 1000 } });
  f.chain.native.set(PAYER, 10n ** 19n);
  f.chain.baseFee = 2_000_000_000_000n;
  for (let i = 0; i < 4; i++) { const id = await f.player(); await f.deposit(id, 150_000_000n); }
  await f.step();
  const [tx] = f.chain.accepted;
  assert.equal(decodeSweep(tx.data).salts.length, 2, 'four addresses at 4000 gwei pass one coin, two fit');
  assert.ok(tx.gasLimit * tx.maxFee <= RPC_FEE_CAP_WEI);
  f.chain.baseFee = 4_500_000_000_000n;
  for (let i = 0; i < 10; i++) { f.advance(61_000); await f.step(); }
  const attempts = f.chain.accepted;
  assert.equal(attempts.length, 2, 'one replacement up to the cap, then the bytes wait');
  assert.equal(attempts[1].maxFee, RPC_FEE_CAP_WEI / attempts[1].gasLimit);
  for (const attempt of attempts) assert.ok(attempt.gasLimit * attempt.maxFee <= RPC_FEE_CAP_WEI);
});

test('the fee share holds for every attempt: the first is capped at the share, a replacement stops at it and the bytes wait for the market', async () => {
  // 150 USDC at 1% with the coin at 3000 USD allow 0.0005 ETH; the estimate of one new address is 100000 gas, so at most 5 gwei.
  const share = 5_000_000_000n;
  const f = await fixture({ sweep: { maxFeeWei: 20_000_000_000n } });
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.chain.baseFee = 3_000_000_000n;
  await f.step();
  const [first] = f.chain.accepted;
  assert.deepEqual([first.tip, first.maxFee], [1_000_000n, share], '2 × base + tip would be 6.001 gwei');
  f.chain.baseFee = 15_000_000_000n;
  for (let i = 0; i < 10; i++) { f.advance(61_000); await f.step(); }
  assert.equal((await f.txs()).length, 1, 'no room for a rise: only the same bytes again');
  assert.ok(Number((await f.txs())[0].sends) >= 2);

  // From a low price the replacement goes up to the share, not to maxFeeGwei, and no further.
  const g = await fixture({ sweep: { maxFeeWei: 20_000_000_000n } });
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  await g.step();
  g.chain.baseFee = 15_000_000_000n;
  for (let i = 0; i < 10; i++) { g.advance(61_000); await g.step(); }
  assert.deepEqual(g.chain.accepted.map(t => t.maxFee), [21_000_000n, share]);
  g.chain.baseFee = 4_000_000_000n;
  await settle(g);
  const [sweep] = await g.sweeps();
  assert.equal(sweep.final_hash, g.chain.accepted[1].hash);
  // The fee paid stays within 1% of the 150 USD swept at the configured coin price.
  assert.ok(BigInt(sweep.fee_wei) * 300_000n * 10_000n <= 1_500_000n * 10n ** 18n, String(sweep.fee_wei));
});

test('a short gap in receipts on both providers neither releases a mined sweep nor reports the key', async () => {
  // Mined and final at the first look, but both providers answer without receipts twice.
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  f.chain.mine(); f.chain.finalize();
  f.primary.noReceipts = f.secondary.noReceipts = true;
  f.advance(15_000); await f.step();
  f.advance(RETRY_MS); await f.step();
  assert.deepEqual([(await f.open())!.misses, f.codes('sweep-key').length], [2, 0]);
  f.primary.noReceipts = f.secondary.noReceipts = false;
  f.advance(RETRY_MS); await f.step();
  assert.equal((await f.open())!.misses, 0, 'a receipt found starts the count over');
  await settle(f);
  const [done] = await f.sweeps();
  assert.deepEqual([done.state, done.swept_raw, f.codes('sweep-key').length], ['final', '150000000', 0]);

  // Seen in a final block, then both providers lose the receipt for two checks: the sweep stays seen and ends final.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  await g.step();
  g.chain.mine(); g.chain.finalize();
  g.advance(15_000); await g.step();
  assert.equal(Number((await g.open())!.seen_block), 1001);
  g.primary.noReceipts = g.secondary.noReceipts = true;
  for (let i = 0; i < 2; i++) { g.advance(RETRY_MS); await g.step(); }
  assert.deepEqual([Number((await g.open())!.seen_block), (await g.open())!.misses], [1001, 2]);
  assert.ok(!g.lines.some(line => line.endsWith('reorged out')));
  g.primary.noReceipts = g.secondary.noReceipts = false;
  g.advance(RETRY_MS); await g.step();
  const [sweep] = await g.sweeps();
  assert.deepEqual([sweep.state, sweep.swept_raw, g.codes('sweep-key').length], ['final', '150000000', 0]);
});

test('a replacement is built against the saved sweep; one that is due but cannot be signed names its cause, and only then', async () => {
  // maxAddresses lowered below the open sweep's addresses applies to new sweeps only.
  const f = await fixture();
  for (let i = 0; i < 3; i++) { const id = await f.player(); await f.deposit(id, 60_000_000n); }
  await f.step();
  const [first] = f.chain.accepted;
  assert.equal(decodeSweep(first.data).salts.length, 3);
  f.network.sweep!.maxAddresses = 2;
  f.chain.baseFee = 30_000_000n;
  f.advance(61_000); await f.step();
  const [, second] = f.chain.accepted;
  assert.ok(second, 'replaced');
  assert.equal(second.data, first.data);
  assert.equal(f.codes('sweep-blocked').length, 0);

  // Settings that no longer describe the saved transaction: the owner hears it (gated: the store repeats it at most every 10 minutes),
  // and the bytes are resent.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  await g.step();
  g.network.sweep!.txType = 'legacy';
  for (let i = 0; i < 5; i++) { g.advance(61_000); await g.step(); }
  assert.equal(g.codes('sweep-blocked').length, 0, 'no replacement is due while the price is fine');
  g.chain.baseFee = 30_000_000n;
  for (let i = 0; i < 5; i++) { g.advance(61_000); await g.step(); }
  const id = Number((await g.open())!.id), blocked = g.codes('sweep-blocked');
  assert.ok(blocked.length >= 1);
  for (const x of blocked) assert.deepEqual([x.params, x.subject, x.gated], [{ sweep: id, cause: 'settings' }, String(id), true]);
  assert.equal((await g.txs()).length, 1);
  assert.ok(Number((await g.txs())[0].sends) >= 2, 'the saved bytes are resent');

  // No key: the same, with its own cause.
  const h = await fixture();
  const c = await h.player();
  await h.deposit(c, 150_000_000n);
  await h.step();
  h.sweeper = h.make(null);
  h.chain.baseFee = 30_000_000n;
  h.advance(61_000); await h.step();
  assert.deepEqual([...new Set(h.codes('sweep-blocked').map(x => x.params!.cause))], ['signer']);
});

test('an open sweep is followed to its end after its sweep block is removed, at its signed price, and the owner hears why', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  const [first] = await f.txs();
  const { sweep: _removed, ...bare } = f.network;
  f.config.networks[0] = bare;
  await f.restart();
  const codes = f.count('code');
  f.chain.baseFee = 30_000_000n;
  for (let i = 0; i < 20; i++) { f.advance(61_000); await f.step(); }
  assert.equal(f.count('code'), codes, 'without the treasury only the chain id is checked');
  assert.ok(f.count('chainId') >= 2);
  const [only] = await f.txs();
  assert.deepEqual([(await f.txs()).length, only.hash], [1, first.hash], 'no replacement without the settings');
  assert.ok(Number(only.sends) >= 2, 'the saved bytes are resent');
  const id = Number((await f.open())!.id);
  const removed = f.codes('sweep-blocked');
  assert.ok(removed.length >= 1 && removed.every(x => x.params!.cause === 'removed' && x.params!.sweep === id && x.gated));
  f.chain.baseFee = 10_000_000n;
  await settle(f);
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, sweep.final_hash, sweep.swept_raw], ['final', first.hash, '150000000']);
});

test('a failing or unfinished step shows a retry until a step gets through; a lasting nonce disagreement is reported', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.primary.failures.set('fees', 2);
  await f.step();
  const wait = async () => (await f.status()).networks[0].sweep!.wait;
  assert.deepEqual(await wait(), { reason: 'retry', since: START, until: START + RETRY_MS });
  f.advance(RETRY_MS); await f.step();
  assert.equal((await wait())!.since, START, 'since stays while the step keeps failing');
  f.advance(RETRY_MS); await f.step();
  assert.equal(f.chain.accepted.length, 1);
  assert.equal(await wait(), null);
  // A failed check of the open sweep shows it as well; the next check that gets through clears it.
  f.primary.failures.set('nonce', 1);
  f.advance(15_000); await f.step();
  assert.equal((await wait())!.reason, 'retry');
  f.advance(RETRY_MS); await f.step();
  assert.equal(await wait(), null);

  // A failed step inside a fee wait shows the retry, and the fee wait that follows keeps its start: the 6-hour report is not put off.
  const h = await fixture();
  const c = await h.player();
  await h.deposit(c, 150_000_000n);
  h.chain.baseFee = 2_000_000_000n;
  await h.step();
  assert.equal((await h.status()).networks[0].sweep!.wait!.reason, 'fee');
  h.advance(3 * 3600_000); h.primary.failures.set('fees', 1); await h.step();
  assert.equal((await h.status()).networks[0].sweep!.wait!.reason, 'retry');
  h.advance(RETRY_MS); await h.step();
  assert.deepEqual([(await h.status()).networks[0].sweep!.wait!.reason, (await h.status()).networks[0].sweep!.wait!.since], ['fee', START]);
  for (let t = 0; t < 3 * 3600_000; t += FEE_WAIT_MS) { h.advance(FEE_WAIT_MS); await h.step(); }
  assert.equal(h.codes('sweep-fee').length, 1);

  // The second provider counts another nonce: retried every minute with the reason shown, reported after 30 minutes.
  const g = await fixture();
  g.chain.foreign();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  g.secondary.nonceLag = 1n;
  await g.step();
  assert.deepEqual([(await g.status()).networks[0].sweep!.wait!.reason, g.codes('sweep-step').length], ['retry', 0]);
  for (let i = 0; i < 29; i++) { g.advance(60_000); await g.step(); }
  assert.equal(g.codes('sweep-step').length, 0, 'not before 30 minutes');
  for (let i = 0; i < 2; i++) { g.advance(60_000); await g.step(); }
  const disagreement = g.codes('sweep-step');
  assert.ok(disagreement.length >= 1);
  for (const x of disagreement) assert.deepEqual([x.params, x.gated], [{ detail: 'nonce disagreement' }, true]);
  assert.equal(g.count('send'), 0);
  g.secondary.nonceLag = 0n;
  g.advance(RETRY_MS); await g.step();
  assert.equal(g.chain.accepted[0].nonce, 1n);
  assert.equal((await g.status()).networks[0].sweep!.wait, null);
});

test('requests count as sweep against the daily budget; near the limit no new sweep starts but an open one is carried on', async () => {
  const f = await fixture({ network: { dailyRequestBudget: { primary: 100, secondary: 100 } } });
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  for (let i = f.primary.calls.length; i < 90; i++) await f.store.meter(f.network, 'primary', async () => {});
  await settle(f);
  assert.equal((await f.sweeps())[0].state, 'final');
  const b = await f.player();
  await f.deposit(b, 150_000_000n);
  const decided = f.count('fees');
  f.advance(DECIDE_MS); await f.step();
  assert.equal(f.count('fees'), decided);
  assert.equal((await f.status()).networks[0].sweep!.wait!.reason, 'budget');

  // Counted per role with failures, saved by flush and read back after a restart.
  const g = await fixture();
  const c = await g.player();
  await g.deposit(c, 150_000_000n);
  g.primary.failures.set('fees', 1);
  await g.step();
  g.advance(RETRY_MS); await g.step();
  await settle(g);
  await g.store.flush();
  const usage = await g.db.prepare("SELECT role,requests,failed FROM chain_usage WHERE kind='sweep' ORDER BY role").all();
  assert.deepEqual(usage.map(r => [r.role, Number(r.requests), Number(r.failed)]),
    [['primary', g.primary.calls.length, g.primary.failed], ['secondary', g.secondary.calls.length, g.secondary.failed]]);
  assert.ok(g.primary.failed >= 1);
  const used = g.store.budgetUsedPercent(g.network);
  await g.restart();
  assert.equal(g.store.budgetUsedPercent(g.network), used);
  assert.equal((await g.store.status()).networks[0].usage.primary.byKind.sweep, g.primary.calls.length);
});

test('a network the scanner halted gets no sweep request, even with a sweep open; after the resume the sweep is checked again and ends', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  await f.db.prepare(`INSERT INTO chain_networks(network,halted_reason,halted_at,halt_seq,updated_at) VALUES ('base-sepolia','provider chain id mismatch',?,1,?)
    ON CONFLICT (network) DO UPDATE SET halted_reason=excluded.halted_reason,halted_at=excluded.halted_at,halt_seq=1`).run(f.now, f.now);
  f.chain.mine(); f.chain.finalize();
  const before = f.calls();
  for (let i = 0; i < 10; i++) { f.advance(60_000); await f.step(); }
  assert.equal(f.calls(), before);
  await f.store.resumeHalt(randomUUID(), { commandId: randomUUID(), network: 'base-sepolia', haltSeq: 1, reason: 'Проверил провайдеров' });
  const mark = f.primary.calls.length;
  f.advance(60_000); await f.step();
  assert.deepEqual(f.primary.calls.slice(mark, mark + 3), ['chainId', 'code', 'code']);
  await settle(f);
  assert.equal((await f.sweeps())[0].state, 'final');
});

test('crediting is untouched: scanner tables and balances stay the same and the sweeper never takes the ledger lock', async () => {
  const f = await fixture();
  const tables = ['chain_deposits', 'chain_pending', 'chain_watches', 'chain_networks', 'chain_addresses', 'crypto_wallets'];
  const snapshot = async () => Promise.all(tables.map(async t => JSON.stringify(await f.db.prepare('SELECT * FROM ' + t + ' ORDER BY 1').all())));
  const ids = sortByAddress(f, [await f.player(), await f.player(), await f.player()]);
  for (const id of ids) await f.deposit(id, 60_000_000n);
  const before = await snapshot();
  await f.step();
  f.chain.frozen.add(USDC + '|' + f.address(ids[0]));
  await settle(f);
  f.advance(PAUSE_MS); await f.step();
  await settle(f);
  f.advance(RECONCILE_MS); await f.step();
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual((await f.sweeps()).map(s => s.state), ['reverted', 'final']);
  assert.ok(f.lockKeys.length > 5 && f.lockKeys.every(key => key === 'chain-sweep:base-sepolia'), JSON.stringify([...new Set(f.lockKeys)]));
});

test('reconciliation a day after a sweep reports an address that gave more than the deposits found for it', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.chain.mint(USDC, f.address(a), 50_000n);
  await f.step();
  await settle(f);
  const [sweep] = await f.sweeps();
  assert.equal(sweep.swept_raw, '150050000');
  await f.scanned(BigInt(sweep.final_block));
  f.advance(RECONCILE_MS - HOUR); await f.step();
  assert.equal(f.codes('sweep-unmatched').length, 0);
  f.advance(HOUR); await f.step();
  assert.deepEqual(f.codes('sweep-unmatched').map(x => [x.params, x.subject]),
    [[{ sweep: Number(sweep.id), address: f.address(a), token: 'USDC', units: '50000' }, `${sweep.id}:${f.address(a)}`]]);
  f.advance(HOUR); await f.step();
  assert.equal(f.codes('sweep-unmatched').length, 1, 'once');
});

test('reconciliation waits, address by address, while the scanner may still find a transfer the sweep moved: safety pass behind, confirmation queue, set-aside block', async () => {
  const f = await fixture();
  const [a, b] = sortByAddress(f, [await f.player(), await f.player()]);
  await f.deposit(a, 100_000_000n); await f.deposit(b, 60_000_000n);
  // A later transfer of a that the scanner has not recorded yet, and a transfer of b it will never find.
  f.chain.mint(USDC, f.address(a), 50_000_000n); f.chain.mint(USDC, f.address(b), 20_000n);
  await f.step(); await settle(f);
  const [sweep] = await f.sweeps();
  const final = BigInt(sweep.final_block), due = Number(sweep.ended_at) + RECONCILE_MS;
  const reconcileAt = async () => (await f.sweeps())[0].reconcile_at;
  const unmatched = () => f.codes('sweep-unmatched').map(x => [x.params!.address, x.params!.units]);
  const putOff = async (label: string, reported: unknown[][] = []) => {
    await f.step();
    assert.deepEqual(unmatched(), reported, label);
    assert.equal(Number(await reconcileAt()), f.now + RECONCILE_RETRY_MS, label);
    f.advance(RECONCILE_RETRY_MS);
  };
  f.advance(due - f.now);
  // No safety pass has finished (as right after the owner lifts a halt), then one finished below the sweep's block: every address waits.
  await putOff('no safety pass yet');
  await f.scanned(final - 1n);
  await putOff('the safety pass is behind the sweep');
  // The pass reached the block. The transfer of a was found and waits for the other provider's confirmation; a block of b is set aside.
  await f.scanned(final);
  await queued(f, 'late', a, { block: final - 1n });
  await setAside(f, b, final - 2n);
  // Rows the sweep could not have moved hold nothing up: another token, a block after the sweep's, another network.
  await queued(f, 'other-token', a, { block: final - 1n, token: USDT });
  await queued(f, 'after', a, { block: final + 1n });
  await queued(f, 'elsewhere', a, { block: final - 1n, network: 'polygon' });
  await setAside(f, b, final + 1n);
  await putOff('a transfer of a waits for confirmation and a block of b is set aside');
  // b's block is read again: b is compared now, while a still waits for its confirmation.
  await f.db.prepare('UPDATE chain_skipped SET state=\'resolved\' WHERE block_number=?').run(final - 2n);
  await putOff('b is compared, a waits', [[f.address(b), '20000']]);
  // Confirmed and credited: a is compared too, and the sweep is done.
  await f.db.prepare("DELETE FROM chain_pending WHERE id='late'").run();
  await f.deposit(a, 50_000_000n, { block: final - 1n, onChain: false });
  await f.step();
  assert.deepEqual(unmatched(), [[f.address(b), '20000']], 'only the transfer nobody found, once');
  assert.equal(await reconcileAt(), null);
  assert.deepEqual((await f.db.prepare('SELECT reconciled_at FROM chain_sweep_items ORDER BY position').all()).map(i => i.reconciled_at !== null), [true, true]);
  f.advance(DAY); await f.step();
  assert.equal(f.codes('sweep-unmatched').length, 1);
});

test('a held reconciliation counts only the sweep\'s own window, and after 7 days the owner hears what holds it up, once a day', async () => {
  const f = await fixture();
  const [a, c] = sortByAddress(f, [await f.player(), await f.player()]);
  await f.deposit(a, 100_000_000n);
  await f.step(); await settle(f);
  const [first] = await f.sweeps();
  const firstBlock = BigInt(first.final_block);
  // A transfer of a found in the first sweep's window never gets its confirmation, and a block of a there is never read.
  await queued(f, 'stuck', a, { block: firstBlock - 1n });
  await setAside(f, a, firstBlock - 1n);
  // A second sweep of a and c; c gave 5 USDC the scanner never found.
  f.chain.mine(); f.chain.finalize();
  await f.deposit(a, 100_000_000n); await f.deposit(c, 60_000_000n);
  f.chain.mint(USDC, f.address(c), 5_000_000n);
  f.advance(DECIDE_MS); await f.step(); await settle(f);
  const second = (await f.sweeps())[1];
  assert.equal(Number(second.addresses), 2);
  await f.scanned(BigInt(second.final_block) + 100n);
  const due = Number(first.ended_at) + RECONCILE_MS;
  for (let t = f.now; t < due + RECONCILE_LATE_MS + 2 * DAY; t += HOUR) { f.advance(HOUR); await f.step(); }
  // The rows of a lie before the second sweep's window: its reconciliation goes on time and reports c.
  assert.deepEqual(f.codes('sweep-unmatched').map(x => [x.params!.sweep, x.params!.address, x.params!.units]),
    [[Number(second.id), f.address(c), '5000000']]);
  assert.deepEqual((await f.sweeps()).map(s => s.reconcile_at !== null), [true, false]);
  const late = f.codes('sweep-reconcile');
  assert.ok(late.length >= 2 && late.length <= 4, String(late.length));
  for (const x of late) {
    assert.deepEqual([x.params, x.subject, x.gated], [{ sweep: Number(first.id), cause: 'pending', address: f.address(a) }, String(first.id), false]);
  }
  // Not before 7 days after it was due.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 100_000_000n);
  await g.step(); await settle(g);
  const [only] = await g.sweeps();
  await g.scanned(BigInt(only.final_block) - 1n);
  g.advance(Number(only.ended_at) + RECONCILE_MS + RECONCILE_LATE_MS - HOUR - g.now);
  await g.step();
  assert.equal(g.codes('sweep-reconcile').length, 0);
  g.advance(HOUR); await g.step();
  assert.deepEqual(g.codes('sweep-reconcile').map(x => x.params), [{ sweep: Number(only.id), cause: 'safety' }]);
});

test('small old amounts that cannot pay their own gas wait silently: no fee wait or alert, the price asked at most hourly', async () => {
  const f = await fixture();
  const p = await f.player();
  // 0.30 USD, older than maxWaitHours, with gas far below the ceiling: it cannot pay for its own gas within the 1% share.
  await f.deposit(p, 300_000n, { at: f.now - 80 * HOUR });
  await f.step();
  assert.deepEqual([f.count('fees'), f.count('estimateGas'), f.count('send')], [1, 0, 0]);
  for (let t = 0; t < 2 * DAY; t += 5 * 60_000) { f.advance(5 * 60_000); await f.step(); }
  const status = await f.status(), sweep = status.networks[0].sweep!;
  assert.equal(sweep.wait!.reason, 'amount');
  assert.equal(f.codes('sweep-fee').length, 0);
  assert.deepEqual(chainAttention(status, f.now), [], 'a healthy gateway stays silent');
  assert.ok(f.count('fees') <= 1 + 2 * DAY / PRICE_KEEP_MS, String(f.count('fees')));
  // A young deposit below the batch amount waits for the amount, not for the old small one.
  const q = await f.player();
  await f.deposit(q, 50_000_000n);
  const asked = f.count('fees');
  f.advance(DECIDE_MS); await f.step();
  assert.deepEqual([f.count('fees'), f.count('send'), (await f.status()).networks[0].sweep!.wait!.reason], [asked, 0, 'amount']);
  // One that reaches it goes at once; the small amount stays safe on its address until more arrives there.
  const r = await f.player();
  await f.deposit(r, 60_000_000n);
  f.advance(DECIDE_MS); await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data).salts, [r, q].map(depositSalt));
});

test('a fault of one token\'s batch gives the other token its turn; the network waits only when every batch fails', async () => {
  const f = await fixture();
  const [a, b] = [await f.player(), await f.player()];
  await f.deposit(a, 300_000_000n, { token: USDT }); await f.deposit(b, 120_000_000n);
  // A token contract that became expensive: its estimate is above the expected limit.
  f.chain.extraGas.set(USDT, 400_000n);
  await f.step();
  assert.equal(f.chain.accepted.length, 1);
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data), { token: USDC, salts: [depositSalt(b)] });
  assert.deepEqual(f.codes('sweep-estimate').map(x => x.params!.token), ['USDT']);
  await settle(f);
  // Only the faulty token waits: the network pauses for an hour without a request.
  f.advance(DECIDE_MS); await f.step();
  assert.equal((await f.status()).networks[0].sweep!.wait!.reason, 'estimate');
  const estimates = f.count('estimateGas');
  for (let i = 0; i < 5; i++) { f.advance(10 * 60_000); await f.step(); }
  assert.equal(f.count('estimateGas'), estimates);
  f.chain.extraGas.delete(USDT);
  f.advance(CHECK_WAIT_MS); await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted[1].data), { token: USDT, salts: [depositSalt(a)] });
});

test('two or more frozen addresses alone are told from a broken token by one unit the treasury moves', async () => {
  // The treasury holds the token and can move it: the addresses are frozen, each is marked and reported, the token is not paused.
  const f = await fixture();
  const ids = sortByAddress(f, [await f.player(), await f.player(), await f.player()]);
  for (const id of ids) { await f.deposit(id, 80_000_000n); f.chain.frozen.add(USDC + '|' + f.address(id)); }
  f.chain.mint(USDC, TREASURY, 5n);
  await f.step();
  assert.deepEqual([f.codes('sweep-token').length, f.chain.accepted.length], [0, 0]);
  assert.deepEqual(f.codes('sweep-frozen').map(x => x.params!.address).sort(), ids.map(f.address).sort());
  assert.deepEqual((await f.marks()).map(m => m.frozen_at !== null), [true, true, true]);
  const status = await f.status();
  assert.deepEqual([status.networks[0].sweep!.tokenWaits, status.frozen!.length], [[], 3]);
  // Then the next decision has nothing to try.
  f.advance(RETRY_MS); await f.step();
  assert.equal(f.codes('sweep-token').length, 0);

  // A token that refuses every real amount: the treasury's own unit does not move either, so the token is paused and nothing is marked.
  const g = await fixture();
  const [c, d] = [await g.player(), await g.player()];
  await g.deposit(c, 80_000_000n); await g.deposit(d, 80_000_000n);
  g.chain.mint(USDC, TREASURY, 5n);
  g.chain.locked.add(USDC);
  await g.step();
  assert.deepEqual([g.codes('sweep-token').length, g.codes('sweep-frozen').length, (await g.marks()).length], [1, 0, 0]);

  // Frozen addresses while the treasury holds nothing of the token (it pays out, or the network has swept nothing yet): an empty
  // treasury proves nothing against the token, so the addresses are marked and reported; the daily recheck returns them if it was the token.
  const h = await fixture();
  const [e, k] = sortByAddress(h, [await h.player(), await h.player()]);
  for (const id of [e, k]) { await h.deposit(id, 80_000_000n); h.chain.frozen.add(USDC + '|' + h.address(id)); }
  await h.step();
  assert.deepEqual([h.codes('sweep-token').length, h.codes('sweep-frozen').map(x => x.params!.address), (await h.marks()).map(m => m.frozen_at !== null)],
    [0, [e, k].map(h.address), [true, true]]);
  const marked = await h.status();
  assert.deepEqual([marked.networks[0].sweep!.tokenWaits, marked.frozen!.map(r => r.address)], [[], [e, k].map(h.address)]);

  // A token contract without code answers the zero probe with nothing, as an address without code does: the token is the cause.
  const n = await fixture();
  const [m, q] = [await n.player(), await n.player()];
  for (const id of [m, q]) { await n.deposit(id, 80_000_000n); n.chain.frozen.add(USDC + '|' + n.address(id)); }
  n.chain.codes.delete(USDC);
  await n.step();
  assert.deepEqual([n.codes('sweep-token').length, n.codes('sweep-frozen').length, (await n.marks()).length], [1, 0, 0]);
});

test('a failing recheck of frozen addresses backs off and is reported; marks of a token no longer configured hold up no recheck', async () => {
  const f = await fixture();
  const p = await f.player();
  await f.deposit(p, 20_000_000n);
  await f.db.prepare(`INSERT INTO chain_sweep_marks(network,token,address,account_id,frozen_at,frozen_checked_at,updated_at)
    VALUES ('base-sepolia',?,?,?,?,?,?)`).run(USDC, f.address(p), p, f.now - 2 * DAY, f.now - 2 * DAY, f.now);
  f.primary.failures.set('estimateGas', 1000);
  for (let i = 0; i < 100; i++) { await f.step(); f.advance(5000); }
  assert.ok(f.count('estimateGas') <= 5, String(f.count('estimateGas')));
  const failed = f.codes('sweep-step');
  assert.ok(failed.length >= 1);
  for (const x of failed) assert.deepEqual([x.params, x.gated], [{ detail: 'estimateGas failed: provider unreachable' }, true]);
  // Not before RECHECK_ALERT_FAILS failures in a row.
  const g = await fixture();
  const q = await g.player();
  await g.deposit(q, 20_000_000n);
  await g.db.prepare(`INSERT INTO chain_sweep_marks(network,token,address,account_id,frozen_at,frozen_checked_at,updated_at)
    VALUES ('base-sepolia',?,?,?,?,?,?)`).run(USDC, g.address(q), q, g.now - 2 * DAY, g.now - 2 * DAY, g.now);
  g.primary.failures.set('estimateGas', RECHECK_ALERT_FAILS - 1);
  for (let i = 0; i < 100; i++) { await g.step(); g.advance(5000); }
  assert.equal(g.codes('sweep-step').length, 0);
  assert.deepEqual(g.codes('sweep-unfrozen').map(x => x.params!.address), [g.address(q)], 'the provider is back: the recheck goes through');

  // Five old marks of a contract taken out of the settings come first by date, yet the configured token's address is rechecked.
  const h = await fixture();
  const gone = '0x000000000000000000000000000000000000dead', x = await h.player();
  for (let i = 0; i < 5; i++) {
    const id = await h.player();
    await h.db.prepare(`INSERT INTO chain_sweep_marks(network,token,address,account_id,frozen_at,frozen_checked_at,updated_at)
      VALUES ('base-sepolia',?,?,?,?,?,?)`).run(gone, h.address(id), id, h.now - 9 * DAY, h.now - 9 * DAY, h.now);
  }
  await h.deposit(x, 20_000_000n);
  await h.db.prepare(`INSERT INTO chain_sweep_marks(network,token,address,account_id,frozen_at,frozen_checked_at,updated_at)
    VALUES ('base-sepolia',?,?,?,?,?,?)`).run(USDC, h.address(x), x, h.now - 2 * DAY, h.now - 2 * DAY, h.now);
  const before = await h.status();
  assert.deepEqual([before.networks[0].sweep!.frozen.count, before.frozen!.map(r => r.token)], [1, ['USDC']], 'the report shows configured tokens only');
  await h.step();
  assert.deepEqual(h.codes('sweep-unfrozen').map(a => a.params!.address), [h.address(x)]);
});

test('a frozen address whose balance the issuer took away stays out of sweeps and is reported once, with the amount', async () => {
  const f = await fixture();
  const [a, b] = sortByAddress(f, [await f.player(), await f.player()]);
  await f.deposit(a, 80_000_000n); await f.deposit(b, 500_000_000n);
  f.chain.frozen.add(USDC + '|' + f.address(b));
  await f.step(); await settle(f);
  assert.deepEqual(f.codes('sweep-frozen').map(x => x.params!.address), [f.address(b)]);
  // The issuer burns the frozen balance (Tether's destroyBlackFunds): still frozen, nothing left on the address.
  f.chain.balances.set(USDC + '|' + f.address(b), 0n);
  const calls = f.count('call');
  f.advance(RECHECK_MS); await f.step();
  assert.equal(f.count('call'), calls + 1, 'one balance read after the estimate passed');
  assert.deepEqual([f.codes('sweep-unfrozen').length, f.chain.accepted.length], [0, 1]);
  assert.deepEqual(f.codes('sweep-emptied').map(x => [x.params, x.subject]),
    [[{ token: 'USDC', address: f.address(b), units: '500000000' }, 'USDC:' + f.address(b)]]);
  const [row] = (await f.status()).frozen!;
  assert.deepEqual([row.address, row.units, row.emptiedAt], [f.address(b), '500000000', f.now]);
  f.advance(RECHECK_MS); await f.step();
  assert.equal(f.codes('sweep-emptied').length, 1, 'once');
  assert.equal(f.chain.accepted.length, 1, 'no sweep pays gas to move nothing');
});

test('a burn is the shortfall against everything recorded after the mark: neither dust nor a later deposit hides it, and it is never swept', async () => {
  const frozenB = async (sweep: Partial<ChainSweepSettings> = {}) => {
    const f = await fixture({ sweep });
    const [a, b] = sortByAddress(f, [await f.player(), await f.player()]);
    await f.deposit(a, 80_000_000n); await f.deposit(b, 500_000_000n);
    f.chain.frozen.add(USDC + '|' + f.address(b));
    await f.step(); await settle(f);
    assert.deepEqual(f.codes('sweep-frozen').map(x => x.params!.address), [f.address(b)]);
    // The issuer burns the frozen balance (Tether's destroyBlackFunds).
    f.chain.balances.set(USDC + '|' + f.address(b), 0n);
    return { f, a, b, treasury: f.chain.balance(USDC, TREASURY) };
  };
  const emptied = (f: Fixture) => f.codes('sweep-emptied').map(x => x.params!.units);
  const markOf = async (f: Fixture, id: string) => (await f.marks()).find(m => m.address === f.address(id))!;
  const day = async (f: Fixture, days = 1) => { for (let d = 0; d < days; d++) { f.advance(RECHECK_MS); await f.step(); await settle(f); } };
  const reconciled = async (f: Fixture) => {
    await f.scanned(BigInt((await f.sweeps()).at(-1)!.final_block) + 10n);
    f.advance(2 * RECONCILE_MS); await f.step(); f.advance(HOUR); await f.step();
    assert.equal(f.codes('sweep-unmatched').length, 0);
  };

  // Dust after the burn, still frozen: the estimate reverts on the dust, the balance is read and the burn reported with the missing amount.
  {
    const { f, b } = await frozenB();
    f.chain.mint(USDC, f.address(b), 1n);
    await day(f);
    assert.deepEqual(f.codes('sweep-emptied').map(x => [x.params, x.subject]),
      [[{ token: 'USDC', address: f.address(b), units: '499999999' }, 'USDC:' + f.address(b)]]);
    const [row] = (await f.status()).frozen!;
    assert.deepEqual([row.address, row.units, row.emptiedAt], [f.address(b), '500000000', f.now]);
    await day(f, 3);
    assert.deepEqual([emptied(f), f.codes('sweep-unfrozen').length], [['499999999'], 0], 'once');
  }
  // The player deposits more than the burn before the next recheck: the full recorded amount still shows the shortfall. After the lift
  // the address goes with what it holds, and the burned part is neither expected nor swept.
  {
    const { f, a, b, treasury } = await frozenB();
    await f.deposit(b, 600_000_000n);
    await day(f);
    assert.deepEqual(emptied(f), ['500000000']);
    const [row] = (await f.status()).frozen!;
    assert.deepEqual([row.units, row.emptiedAt], ['1100000000', f.now], 'the recorded amount with its burn label');
    await day(f, 2);
    f.chain.frozen.delete(USDC + '|' + f.address(b));
    await f.deposit(a, 1_200_000_000n);
    await day(f);
    assert.deepEqual([emptied(f), f.codes('sweep-unfrozen').map(x => x.params!.address)], [['500000000'], [f.address(b)]]);
    const last = (await f.sweeps()).at(-1)!;
    assert.deepEqual([Number(last.addresses), Number(last.expected_units), Number(last.swept_units)], [2, 1_800_000_000, 1_800_000_000]);
    assert.equal(f.chain.balance(USDC, TREASURY) - treasury, 1_800_000_000n);
    assert.equal(f.codes('sweep-short').length, 0);
    const mark = await markOf(f, b);
    assert.deepEqual([mark.frozen_at, mark.emptied_units, mark.swept_block !== null], [null, null, true], 'the shortfall ends with the mark it was found for');
    await reconciled(f);
  }
  // The freeze is lifted while the address is empty: it stays out without an estimate. Real deposits after the lift bring it back,
  // with them alone, and they reach the casino wallet.
  {
    const { f, b, treasury } = await frozenB({ maxWaitMs: 10 * 24 * HOUR });
    await day(f);
    assert.deepEqual(emptied(f), ['500000000']);
    f.chain.frozen.delete(USDC + '|' + f.address(b));
    const estimates = f.count('estimateGas');
    await day(f);
    assert.deepEqual([f.codes('sweep-unfrozen').length, f.count('estimateGas'), (await markOf(f, b)).frozen_at !== null], [0, estimates, true]);
    await f.deposit(b, 50_000_000n);
    await day(f);
    assert.deepEqual([emptied(f), f.codes('sweep-unfrozen').length, f.chain.accepted.length], [['500000000'], 1, 1]);
    assert.deepEqual((await f.status()).networks[0].sweep!.waiting.map(w => [w.token, w.units, w.addresses]), [['USDC', '50000000', 1]],
      'the cabinet shows what the address holds, not the burned part');
    f.advance(7 * DAY); await f.step(); await settle(f);
    const last = (await f.sweeps()).at(-1)!;
    assert.deepEqual([Number(last.addresses), Number(last.expected_units), Number(last.swept_units)], [1, 50_000_000, 50_000_000]);
    assert.equal(f.chain.balance(USDC, TREASURY) - treasury, 50_000_000n);
    await reconciled(f);
  }
  // A deposit larger than the burn after the lift: swept as it is, and a later deposit counts in full once the mark has moved.
  {
    const { f, b, treasury } = await frozenB();
    await day(f);
    f.chain.frozen.delete(USDC + '|' + f.address(b));
    await f.deposit(b, 600_000_000n);
    await day(f);
    let last = (await f.sweeps()).at(-1)!;
    assert.deepEqual([Number(last.expected_units), Number(last.swept_units), f.codes('sweep-short').length], [600_000_000, 600_000_000, 0]);
    await f.deposit(b, 120_000_000n);
    f.advance(DECIDE_MS); await f.step(); await settle(f);
    last = (await f.sweeps()).at(-1)!;
    assert.deepEqual([Number(last.expected_units), Number(last.swept_units)], [120_000_000, 120_000_000]);
    assert.deepEqual([emptied(f), f.chain.balance(USDC, TREASURY) - treasury], [['500000000'], 720_000_000n]);
  }
  // A shortfall within dust (a cent or 1%) is no burn; a burn is reported again only when it grows by more than that.
  {
    const { f, b } = await frozenB();
    f.chain.balances.set(USDC + '|' + f.address(b), 497_000_000n);
    await day(f);
    assert.deepEqual(emptied(f), []);
    f.chain.balances.set(USDC + '|' + f.address(b), 200_000_000n);
    await day(f);
    f.chain.balances.set(USDC + '|' + f.address(b), 199_000_000n);
    await day(f);
    assert.deepEqual(emptied(f), ['300000000']);
    f.chain.balances.set(USDC + '|' + f.address(b), 0n);
    await day(f, 2);
    assert.deepEqual(emptied(f), ['300000000', '500000000']);
    assert.equal(Number((await markOf(f, b)).emptied_units), 500_000_000);
  }
});

test('the gas payer balance stays current with sweeping switched off and is never shown for another payer', async () => {
  const f = await fixture();
  await f.step();
  const gas = async () => (await f.status()).networks[0].sweep!.gas;
  assert.equal((await gas()).balanceWei, '100000000000000000');
  // Sweeping is switched off; the owner tops the payer up. The reading follows within GAS_REFRESH_MS, without a low-balance notice.
  f.network.sweep!.enabled = false;
  f.chain.native.set(PAYER, 3n * 10n ** 17n);
  const balances = f.count('balance');
  for (let t = 0; t <= GAS_REFRESH_MS; t += HOUR) { f.advance(HOUR); await f.step(); }
  assert.equal(f.count('balance'), balances + 1);
  assert.equal((await gas()).balanceWei, '300000000000000000');
  f.network.sweep!.enabled = true;

  // A new gas payer: the old payer's balance is not shown for it, and the new one is read at the next step.
  const OTHER = '0x0000000000000000000000000000000000000abc';
  f.chain.native.set(OTHER, 7n);
  const other = new ChainSweeper(f.store, f.db, { ...f.config, gasPayer: OTHER }, () => ({ primary: f.primary, secondary: f.secondary }), null, () => f.now);
  const shown = async () => (await other.decorate(await f.store.status())).networks[0].sweep!.gas;
  assert.deepEqual([(await shown()).balanceWei, (await shown()).checkedAt], [null, null]);
  f.advance(60_000); await other.step();
  assert.deepEqual([(await shown()).balanceWei, (await shown()).checkedAt], ['7', f.now]);
  const saved = await f.db.prepare('SELECT payer,gas_payer FROM chain_sweep_networks').get();
  assert.deepEqual([saved!.payer, saved!.gas_payer], [PAYER, OTHER], 'the nonce owner is left alone');
  assert.equal((await gas()).balanceWei, null, 'the first payer does not see the new payer\'s balance either');
});

// Safety rules of the two providers, the reconciliation window, the frozen recheck and the L1 fee, each with a case that breaks it.

test('an agreed receipt ends the sweep only in a final block: moved by a reorganisation above the final height, the sweep waits', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  const [tx] = f.chain.accepted;
  const block = f.chain.mine();
  f.advance(60_000); await f.step();
  assert.equal(Number((await f.open())!.seen_block), 1001);
  // Before block 1001 is final it is reorganised away; the transaction goes back to the pool and lands in block 1002.
  f.chain.reorg(block);
  f.chain.pool.set(tx.from + '|' + tx.nonce, tx); f.chain.seen.add(tx.hash);
  f.chain.baseFee = tx.maxFee + 1n; f.chain.mine();
  f.chain.baseFee = 10_000_000n; f.chain.mine();
  f.chain.final = 1001n;
  for (let i = 0; i < 3; i++) { f.advance(60_000); await f.step(); }
  const open = await f.open();
  assert.ok(open, 'both providers agree on block 1002, which is above the final height 1001');
  assert.deepEqual([Number(open!.seen_block), (await f.marks()).length], [1002, 0], 'nothing is recorded as swept yet');
  f.chain.finalize();
  f.advance(10 * 60_000); await f.step();
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, Number(sweep.final_block), sweep.final_block_hash, sweep.swept_raw], ['final', 1002, f.chain.blockHash(1002n), '150000000']);

  // A block final on the primary provider only is not final: the second provider must have it final too.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  await g.step();
  g.chain.mine(); g.chain.finalize();
  g.secondary.finalLag = 1n;
  for (let i = 0; i < 3; i++) { g.advance(60_000); await g.step(); }
  assert.deepEqual([Number((await g.open())?.seen_block), (await g.marks()).length], [1001, 0]);
  g.secondary.finalLag = 0n;
  g.advance(10 * 60_000); await g.step();
  assert.equal((await g.sweeps())[0].state, 'final');
});

test('a nonce used outside is taken as final only when both providers have it final: a lagging second provider keeps the sweep open, silently', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  f.chain.foreign(); f.chain.finalize();
  // The primary provider counts the nonce as final, the second one does not yet.
  f.secondary.nonceLag = 1n;
  for (let i = 0; i < 2 * FOREIGN_CHECKS; i++) { f.advance(RETRY_MS); await f.step(); }
  const open = await f.open();
  assert.ok(open, 'one provider alone releases nothing');
  assert.deepEqual([open!.misses, f.codes('sweep-key').length], [0, 0]);
  f.secondary.nonceLag = 0n;
  for (let i = 0; i < FOREIGN_CHECKS; i++) { f.advance(RETRY_MS); await f.step(); }
  assert.deepEqual((await f.sweeps()).map(s => [s.state, s.end_reason]), [['released', 'foreign']]);
  assert.deepEqual(f.codes('sweep-key').map(x => x.params), [{ nonce: '0' }]);
});

test('a mined sweep whose receipt only the second provider has is found there and waits for the first: never taken as a nonce used outside', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  f.chain.mine(); f.chain.finalize();
  // The primary provider counts the nonce as used and final, but its node has lost the receipt.
  f.primary.noReceipts = true;
  for (let i = 0; i < 2 * FOREIGN_CHECKS; i++) { f.advance(RETRY_MS); await f.step(); }
  const open = await f.open();
  assert.ok(open, 'one provider without the receipt neither ends nor releases the sweep');
  assert.deepEqual([Number(open!.seen_block), open!.misses, f.codes('sweep-key').length], [1001, 0, 0]);
  assert.ok(!f.lines.some(line => line.endsWith('reorged out')));
  f.primary.noReceipts = false;
  f.advance(RETRY_MS); await f.step();
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, sweep.swept_raw, f.codes('sweep-key').length], ['final', '150000000', 0]);
});

test('two receipts agree only when every field the sweeper uses is the same, the factory\'s events included', () => {
  const blockHash = '0x' + 'aa'.repeat(32), hash = '0x' + 'bb'.repeat(32);
  const log = (logIndex: number, amount: bigint): ChainLog => ({ address: FACTORY, topics: [SWEPT_TOPIC, '0x' + '11'.repeat(32), addressTopic(STRANGER),
    addressTopic(USDC)], data: '0x' + word(amount), blockNumber: 1001n, blockHash, transactionHash: hash, logIndex, removed: false });
  const base: SweepReceipt = { status: true, blockNumber: 1001n, blockHash, transactionHash: hash, from: PAYER, to: FACTORY, gasUsed: 100_000n,
    effectiveGasPrice: 11_000_000n, l1Fee: null, firstLogIndex: 3, logs: [log(3, 5n), log(4, 7n)] };
  assert.equal(sameReceipt(base, structuredClone(base)), true);
  const logs = (change: (log: ChainLog) => ChainLog) => ({ ...base, logs: [base.logs[0], change(base.logs[1])] });
  const changed: [string, SweepReceipt][] = [
    ['status', { ...base, status: false }], ['block', { ...base, blockNumber: 1002n }], ['block hash', { ...base, blockHash: '0x' + 'cc'.repeat(32) }],
    ['hash', { ...base, transactionHash: '0x' + 'dd'.repeat(32) }], ['sender', { ...base, from: STRANGER }], ['recipient', { ...base, to: STRANGER }],
    ['gas used', { ...base, gasUsed: 100_001n }], ['gas price', { ...base, effectiveGasPrice: 11_000_001n }], ['L1 fee', { ...base, l1Fee: 1n }],
    ['first log', { ...base, firstLogIndex: 2 }],
    ['amount', logs(l => ({ ...l, data: '0x' + word(8n) }))], ['address topic', logs(l => ({ ...l, topics: [l.topics[0], l.topics[1], addressTopic(PAYER), l.topics[3]] }))],
    ['emitter', logs(l => ({ ...l, address: STRANGER }))], ['log index', logs(l => ({ ...l, logIndex: 5 }))],
    ['one log more', { ...base, logs: [...base.logs, log(5, 7n)] }], ['one log less', { ...base, logs: [base.logs[0]] }],
  ];
  for (const [label, other] of changed) {
    assert.equal(sameReceipt(base, other), false, label);
    assert.equal(sameReceipt(other, base), false, label);
  }
});

test('providers that describe the factory\'s events differently end nothing: amount, address, emitter, order or number of logs', async () => {
  const swept = (l: ChainLog) => l.topics[0] === SWEPT_TOPIC;
  const variants: [string, (logs: ChainLog[]) => ChainLog[]][] = [
    ['amount', logs => logs.map(l => swept(l) ? { ...l, data: '0x' + word(1n) } : l)],
    ['address topic', logs => logs.map(l => swept(l) ? { ...l, topics: [l.topics[0], l.topics[1], addressTopic(STRANGER), l.topics[3]] } : l)],
    ['emitter', logs => logs.map(l => swept(l) ? { ...l, address: STRANGER } : l)],
    ['log index', logs => logs.map(l => ({ ...l, logIndex: l.logIndex + 1 }))],
    ['one log more', logs => [...logs, { ...logs.find(swept)!, logIndex: logs.at(-1)!.logIndex + 1 }]],
  ];
  for (const [label, change] of variants) {
    const f = await fixture();
    const a = await f.player();
    await f.deposit(a, 150_000_000n);
    await f.step();
    f.chain.mine(); f.chain.finalize();
    // The primary provider's receipt is right; the second one reports other events.
    f.secondary.tamper = receipt => ({ ...receipt, logs: change(receipt.logs) });
    for (let i = 0; i < 3; i++) { f.advance(60_000); await f.step(); }
    const open = await f.open();
    assert.ok(open, label);
    assert.deepEqual([Number(open!.seen_block), Number(open!.checks)], [1001, 2], label);
    assert.deepEqual([(await f.marks()).length, f.codes('sweep-step').length], [0, 0], label);
    f.secondary.tamper = undefined;
    f.advance(60_000); await f.step();
    const [sweep] = await f.sweeps();
    assert.deepEqual([sweep.state, sweep.swept_raw], ['final', '150000000'], label);
  }
});

test('a Swept event counts only for the deposit address and the token it names, even when both providers report it so', async () => {
  for (const [label, topic, value] of [['address', 2, addressTopic(STRANGER)], ['token', 3, addressTopic(USDT)]] as const) {
    const f = await fixture();
    const a = await f.player();
    await f.deposit(a, 150_000_000n);
    await f.step();
    f.chain.mine(); f.chain.finalize();
    f.primary.tamper = f.secondary.tamper = receipt => ({ ...receipt,
      logs: receipt.logs.map(l => l.topics[0] === SWEPT_TOPIC ? { ...l, topics: l.topics.map((t, i) => i === topic ? value : t) } : l) });
    await settle(f);
    const [sweep] = await f.sweeps();
    const items = await f.db.prepare('SELECT swept_raw FROM chain_sweep_items WHERE sweep_id=?').all(sweep.id);
    assert.deepEqual([sweep.state, sweep.swept_raw, items.map(i => i.swept_raw)], ['final', '0', ['0']], label);
    assert.equal(f.codes('sweep-short').length, 1, label);
  }
});

test('an agreed final receipt ends the sweep only when it is from the gas payer to the factory', async () => {
  for (const [label, change] of [['sender', { from: STRANGER }], ['recipient', { to: STRANGER }]] as const) {
    const f = await fixture();
    const a = await f.player();
    await f.deposit(a, 150_000_000n);
    await f.step();
    f.chain.mine(); f.chain.finalize();
    f.primary.tamper = f.secondary.tamper = receipt => ({ ...receipt, ...change });
    for (let i = 0; i < 4; i++) { f.advance(60_000); await f.step(); }
    assert.deepEqual([(await f.open())?.state, (await f.marks()).length], ['open', 0], label);
  }
});

test('a sweep a provider took is not given up when both providers refuse its replacement: the taken attempt goes on and is mined', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  const [first] = await f.txs();
  assert.notEqual((await f.open())!.accepted_at, null);
  f.chain.baseFee = 30_000_000n; f.chain.mine();
  f.primary.replies = ['rejected']; f.secondary.replies = ['rejected'];
  f.advance(61_000); await f.step();
  const attempts = await f.txs();
  assert.deepEqual(attempts.map(t => [t.attempt, t.refusal]), [[1, null], [2, 'rejected']]);
  assert.deepEqual((await f.sweeps()).map(s => [s.state, s.end_reason]), [['open', null]], 'attempt 1 is in the pools: its nonce is not given up');
  assert.deepEqual([f.codes('sweep-rejected').length, (await f.status()).networks[0].sweep!.wait], [0, null], 'no 6-hour pause');
  f.chain.baseFee = 10_000_000n;
  await settle(f);
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, sweep.final_hash, f.chain.balance(USDC, TREASURY)], ['final', first.hash, 150_000_000n]);
});

test('reconciliation counts only the deposits of the sweep\'s own window: one above its mark or one of an earlier sweep hides no missed transfer', async () => {
  // Above the mark: a transfer the scanner missed, then later payments of the same player recorded after the sweep's first log.
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.chain.mint(USDC, f.address(a), 50_000n);
  await f.step(); await settle(f);
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.swept_raw, sweep.mark_log], ['150050000', 0]);
  const final = BigInt(sweep.final_block);
  await f.deposit(a, 5_000_000n, { block: final, log: 1, onChain: false });
  await f.deposit(a, 5_000_000n, { block: final + 5n, log: 0, onChain: false });
  await f.scanned(final + 5n);
  f.advance(RECONCILE_MS); await f.step();
  assert.deepEqual(f.codes('sweep-unmatched').map(x => x.params), [{ sweep: Number(sweep.id), address: f.address(a), token: 'USDC', units: '50000' }]);

  // Below the previous mark: the second sweep of an address does not count the deposit the first one already moved.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  await g.step(); await settle(g);
  const [first] = await g.sweeps();
  const next = g.chain.mine();
  await g.deposit(b, 120_000_000n, { block: next, log: 0 });
  g.chain.mint(USDC, g.address(b), 50_000n);
  g.chain.finalize();
  g.advance(DECIDE_MS); await g.step(); await settle(g);
  const [, second] = await g.sweeps();
  assert.deepEqual([second.state, second.swept_raw], ['final', '120050000']);
  const [item] = await g.db.prepare('SELECT from_block,from_log FROM chain_sweep_items WHERE sweep_id=?').all(second.id);
  assert.deepEqual([Number(item.from_block), item.from_log], [Number(first.final_block), first.mark_log]);
  await g.scanned(BigInt(second.final_block));
  g.advance(RECONCILE_MS); await g.step();
  g.advance(60_000); await g.step();
  assert.deepEqual((await g.sweeps()).map(s => s.reconcile_at), [null, null], 'both reconciled');
  assert.deepEqual(g.codes('sweep-unmatched').map(x => x.params), [{ sweep: Number(second.id), address: g.address(b), token: 'USDC', units: '50000' }]);
});

test('a frozen address that stays frozen is estimated once a day, not on every step', async () => {
  const f = await fixture();
  const ids = sortByAddress(f, [await f.player(), await f.player()]);
  for (const id of ids) await f.deposit(id, 80_000_000n);
  const frozen = f.address(ids[0]);
  f.chain.frozen.add(USDC + '|' + frozen);
  await f.step(); await settle(f);
  const [mark] = (await f.marks()).filter(m => m.frozen_at !== null);
  assert.equal(mark.address, frozen);
  f.advance(Number(mark.frozen_checked_at) + RECHECK_MS - f.now);
  const before = f.count('estimateGas');
  await f.step();
  assert.equal(f.count('estimateGas'), before + 1, 'the daily recheck');
  const checked = f.now;
  for (let i = 0; i < 20; i++) { f.advance(5_000); await f.step(); }
  assert.equal(f.count('estimateGas'), before + 1, 'still frozen: the next recheck is a day later');
  const still = (await f.marks()).find(m => m.address === frozen)!;
  assert.deepEqual([Number(still.frozen_at), Number(still.frozen_checked_at)], [Number(mark.frozen_at), checked]);
  assert.equal(f.codes('sweep-unfrozen').length, 0);
  f.advance(checked + RECHECK_MS - f.now); await f.step();
  assert.equal(f.count('estimateGas'), before + 2, 'and again a day after that');
});

test('the L1 fee is asked for the unsigned size plus 8 bytes and counts in the gas the payer must hold, for the first attempt and a replacement', async () => {
  // The oracle prices what it is asked for, as GasPriceOracle.getL1FeeUpperBound does: the fee grows with the size passed in.
  const PER_BYTE = 10_000_000_000n;
  const f = await fixture({ sweep: { l1Fee: 'op-stack' } });
  f.chain.opStack = true; f.chain.l1Fee = 10n ** 12n;
  const sizes: bigint[] = [], call = f.chain.call.bind(f.chain);
  f.chain.call = (to: string, data: string, from?: string) => {
    if (to !== GAS_PRICE_ORACLE) return call(to, data, from);
    const size = BigInt('0x' + data.slice(10));
    assert.equal(data, l1FeeCall(size));
    sizes.push(size);
    return '0x' + word(size * PER_BYTE);
  };
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  const [attempt] = await f.txs(), [sweep] = await f.sweeps();
  // The signed type 2 transaction is 0x02 || rlp([9 fields, v, r, s]); the oracle prices 0x02 || rlp([9 fields]).
  const fields = RLP.decode(toBytes(String(attempt.raw)).slice(1)) as Uint8Array[];
  const unsigned = BigInt(1 + RLP.encode(fields.slice(0, 9)).length);
  assert.deepEqual(sizes, [unsigned + 8n]);
  assert.equal(sweep.l1_fee_wei, String((unsigned + 8n) * PER_BYTE));

  // The payer must hold the gas limit at the highest price plus the L1 fee: one wei less signs nothing.
  const L1 = 10n ** 12n, worst = 120_000n * 21_000_000n + L1;
  const g = await fixture({ sweep: { l1Fee: 'op-stack' } });
  g.chain.opStack = true; g.chain.l1Fee = L1;
  g.chain.native.set(PAYER, worst - 1n);
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  await g.step();
  assert.deepEqual([g.count('send'), (await g.sweeps()).length], [0, 0]);
  assert.deepEqual(g.codes('sweep-gas-empty').map(x => x.params), [{ needed: String(worst), balance: String(worst - 1n), symbol: 'ETH' }]);
  g.chain.native.set(PAYER, worst);
  g.advance(GAS_WAIT_MS); await g.step();
  assert.equal(g.chain.accepted.length, 1, 'exactly enough');

  // A replacement needs its own highest price plus the L1 fee: until the payer holds it, nothing new is signed and the saved bytes wait.
  const h = await fixture({ sweep: { l1Fee: 'op-stack' } });
  h.chain.opStack = true; h.chain.l1Fee = L1;
  const c = await h.player();
  await h.deposit(c, 150_000_000n);
  await h.step();
  h.chain.baseFee = 30_000_000n;
  const needed = 120_000n * 61_125_001n + L1;
  h.chain.native.set(PAYER, needed - 1n);
  h.advance(61_000); await h.step();
  assert.equal((await h.txs()).length, 1);
  assert.deepEqual(h.codes('sweep-gas-empty').map(x => x.params), [{ needed: String(needed), balance: String(needed - 1n), symbol: 'ETH' }]);
  assert.equal((await h.status()).networks[0].sweep!.wait!.reason, 'gas');
  // During the gas wait no replacement is tried, so the balance is not read again.
  const reads = h.count('balance');
  for (let i = 0; i < 10; i++) { h.advance(61_000); await h.step(); }
  assert.deepEqual([h.count('balance'), (await h.txs()).length], [reads, 1]);
  h.chain.native.set(PAYER, needed);
  h.advance(GAS_WAIT_MS); await h.step();
  const [, second] = await h.txs();
  assert.deepEqual([second?.max_fee_wei, second?.accepted_at !== null], ['61125001', true]);
});

test('an estimate above the gas a transaction may have halves the batch; the other half goes in the next sweep', async () => {
  const f = await fixture({ sweep: { maxAddresses: 100 } });
  // A token whose transfer costs 100000 gas more: 80 new addresses need 14.0 million gas, 16.8 million with the margin.
  f.chain.extraGas.set(USDC, 100_000n);
  const ids = sortByAddress(f, await Promise.all(Array.from({ length: 80 }, () => f.player())));
  for (const id of ids) await f.deposit(id, 5_000_000n);
  await f.step();
  assert.equal(f.count('estimateGas'), 2, 'the batch, then its first half');
  const [tx] = f.chain.accepted;
  assert.deepEqual(decodeSweep(tx.data).salts, ids.slice(0, 40).map(depositSalt));
  assert.equal(tx.gasLimit, (25_000n + 40n * 175_000n) * 6n / 5n);
  assert.ok(tx.gasLimit <= MAX_TX_GAS && tx.gasLimit * tx.maxFee < RPC_FEE_CAP_WEI, 'the gas limit alone made the halving');
  assert.deepEqual([f.codes('sweep-estimate').length, f.codes('sweep-step').length], [0, 0]);
  await settle(f);
  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted[1].data).salts, ids.slice(40).map(depositSalt));
});

test('a token that answers false instead of reverting is paused as a token: its only waiting address is not taken as frozen', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.chain.falsy.add(USDC);
  await f.step();
  assert.deepEqual([f.codes('sweep-token').map(x => x.params), f.codes('sweep-frozen').length, (await f.marks()).length, f.count('send')],
    [[{ token: 'USDC' }], 0, 0, 0]);
  assert.deepEqual((await f.status()).networks[0].sweep!.tokenWaits.map(w => w.token), ['USDC']);
  f.chain.falsy.delete(USDC);
  f.advance(CHECK_WAIT_MS); await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data).salts, [depositSalt(a)]);
});

test('a provider that says it took a sweep but never passes it on is not the only one asked: the resend goes to the other provider first', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.primary.swallow = true;
  await f.step();
  assert.deepEqual([f.primary.calls.filter(c => c === 'send').length, f.secondary.calls.filter(c => c === 'send').length, f.chain.accepted.length], [1, 0, 0]);
  await settle(f);
  assert.ok(f.secondary.calls.includes('send'));
  assert.deepEqual([(await f.sweeps())[0].state, f.chain.balance(USDC, TREASURY)], ['final', 150_000_000n]);
});

test('with sweeping switched off, an open sweep is followed only after the chain id and the factory are checked again', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  f.network.sweep!.enabled = false;
  await f.restart();
  f.secondary.chainIdOverride = 1;
  f.chain.mine(); f.chain.finalize();
  const followed = () => f.count('nonce') + f.count('receipt') + f.count('finalized') + f.count('send');
  const before = followed();
  for (let i = 0; i < 3; i++) { f.advance(60_000); await f.step(); }
  assert.equal(followed(), before, 'no request of the sweep goes to a provider of another chain');
  assert.deepEqual([f.codes('sweep-factory').map(x => x.params!.cause), !!await f.open()], [['chain-id'], true]);
  f.secondary.chainIdOverride = undefined;
  f.advance(CHECK_WAIT_MS); await f.step();
  await settle(f);
  assert.deepEqual((await f.sweeps()).map(s => [s.state, s.swept_raw]), [['final', '150000000']]);
});

test('a replacement of a sweep the previous gas payer signed is not signed with the new key: the owner hears why and the saved bytes go on', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  const [first] = await f.txs();
  // The owner put in another gas payer while the sweep was open.
  const key = Uint8Array.from(Buffer.from('4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318', 'hex'));
  const next = createGasSigner(key, '0x' + hex(privateToAddress(key)));
  f.sweeper = new ChainSweeper(f.store, f.db, { ...f.config, gasPayer: next.address }, () => ({ primary: f.primary, secondary: f.secondary }), next,
    () => f.now, line => { f.lines.push(line); everyLine.push(line); });
  f.chain.baseFee = 30_000_000n;
  for (let i = 0; i < 3; i++) { f.advance(61_000); await f.step(); }
  assert.deepEqual((await f.txs()).map(t => t.hash), [first.hash], 'nothing is signed with the new key for the old payer\'s nonce');
  const blocked = f.codes('sweep-blocked');
  assert.ok(blocked.length >= 1 && blocked.every(x => x.params!.cause === 'payer'));
  f.chain.baseFee = 10_000_000n;
  await settle(f);
  assert.deepEqual((await f.sweeps()).map(s => [s.state, s.final_hash]), [['final', first.hash]]);
});

test('legacy networks sign EIP-155 transactions at the gas price', async () => {
  const f = await fixture({ sweep: { txType: 'legacy', symbol: 'BNB' }, network: { id: 'bsc-testnet', name: 'BNB Testnet', chainId: 97 } });
  f.chain.chainId = 97;
  const a = await f.player();
  await f.give(a, f.address(a), 0, 'bsc-testnet');
  await f.db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,created_at)
    VALUES ('x','bsc-testnet',?,?,'USDC',?,?,0,1000,?,'150000000',150000000,'credited',?)`).run(a, f.address(a), USDC, '0x' + '1'.repeat(64), '0x' + '2'.repeat(64), f.now);
  f.chain.mint(USDC, f.address(a), 150_000_000n);
  await f.step();
  const [tx] = f.chain.accepted;
  assert.deepEqual([tx.type, tx.chainId, tx.tip, tx.maxFee], [0, 97n, 11_000_000n, 11_000_000n]);
  await settle(f);
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.network, sweep.tx_type, sweep.state], ['bsc-testnet', 0, 'final']);
});

test('a sweep a provider may hold after a lost answer is never released: unknown words or a fee-cap refusal first ask both providers', async () => {
  // One normal sweep first, so the saved next nonce is set as in steady work.
  const started = async () => {
    const f = await fixture();
    const o = await f.player();
    await f.deposit(o, 150_000_000n);
    await f.step(); await settle(f);
    const p = await f.player();
    await f.deposit(p, 150_000_000n);
    return f;
  };
  // Path 1: the primary takes attempt 1 but its answer is lost (an HTTP timeout); then both providers answer every send in words the
  // code does not know, for minutes.
  const f = await started();
  f.primary.loseAnswers = 1;
  let outage = true;
  for (const provider of [f.primary, f.secondary]) {
    const send = provider.send.bind(provider);
    provider.send = async (raw: string, hash: string) => {
      if (outage && !(provider === f.primary && provider.loseAnswers > 0)) throw said('no suitable peers available');
      return send(raw, hash);
    };
  }
  await f.step();
  const sweep = async () => (await f.sweeps())[1];
  const [, first] = await f.txs();
  assert.deepEqual([f.chain.pool.size, (await sweep()).accepted_at, Number(first.unanswered)], [1, null, 1], 'held by the primary, unknown to the sweeper');
  for (let i = 0; i < 120; i++) { f.advance(5000); await f.step(); }
  const held = await sweep(), [, attempt] = await f.txs();
  assert.equal(held.state, 'open', 'a sweep whose bytes a provider holds is never released');
  assert.ok(held.accepted_at !== null && attempt.accepted_at !== null && attempt.refusal === null, 'the providers were asked and one knows it');
  assert.ok(f.count('transaction') >= 2);
  assert.deepEqual([f.codes('sweep-rejected').length, f.chain.pool.size], [0, 1]);
  outage = false;
  await settle(f);
  assert.deepEqual([(await sweep()).state, (await sweep()).final_hash], ['final', first.hash]);
  // The next sweep takes the next nonce and only the new deposit; no nonce is reported as used outside.
  const q = await f.player();
  await f.deposit(q, 150_000_000n);
  f.advance(PAUSE_MS); await f.step(); await settle(f);
  assert.deepEqual((await f.sweeps()).map(s => [s.state, Number(s.nonce), Number(s.addresses)]), [['final', 0, 1], ['final', 1, 1], ['final', 2, 1]]);
  assert.equal(f.codes('sweep-key').length, 0);

  // Path 2: attempt 1 is held after a lost answer and a minute without answers; then both providers refuse the replacement for their
  // own fee cap, which is final for those bytes. Only the replacement stops; attempt 1 goes on and is mined.
  const g = await started();
  g.primary.loseAnswers = 1;
  let blip = true, firstHash = '';
  for (const provider of [g.primary, g.secondary]) {
    const send = provider.send.bind(provider);
    provider.send = async (raw: string, hash: string) => {
      firstHash ||= hash;
      if (hash !== firstHash) throw said('tx fee (1.20 ether) exceeds the configured cap (1.00 ether)');
      if (blip && !(provider === g.primary && provider.loseAnswers > 0)) throw unreachable();
      return send(raw, hash);
    };
  }
  await g.step();
  for (let i = 0; i < 12; i++) { g.advance(5000); await g.step(); }
  blip = false;
  g.chain.baseFee = 30_000_000n;
  for (let i = 0; i < 6; i++) { g.advance(5000); await g.step(); }
  const [, one, two] = await g.txs();
  assert.equal((await g.sweeps())[1].state, 'open');
  assert.deepEqual([one.refusal, one.accepted_at !== null, two.refusal], [null, true, 'rejected']);
  g.chain.baseFee = 10_000_000n;
  await settle(g);
  assert.deepEqual([(await g.sweeps())[1].state, (await g.sweeps())[1].final_hash], ['final', firstHash]);
  assert.equal(g.codes('sweep-rejected').length, 0);

  // A send that never reached a node: a double refusal releases the sweep once both providers deny knowing the attempt, not while one
  // of them cannot be asked.
  const k = await fixture();
  const r = await k.player();
  await k.deposit(r, 150_000_000n);
  k.primary.failures.set('send', 1);
  for (const provider of [k.primary, k.secondary]) provider.refuse = () => said('invalid sender');
  await k.step();
  assert.equal(Number((await k.txs())[0].unanswered), 1);
  k.primary.failures.set('transaction', 1);
  for (let i = 0; i < 20 && !k.count('transaction'); i++) { k.advance(15_000); await k.step(); }
  assert.deepEqual([(await k.open())!.state, (await k.txs())[0].refusal], ['open', 'rejected'], 'one provider could not be asked');
  for (let i = 0; i < 20 && await k.open(); i++) { k.advance(15_000); await k.step(); }
  assert.deepEqual((await k.sweeps()).map(s => [s.state, s.end_reason]), [['released', 'rejected']]);
  assert.equal(k.codes('sweep-rejected').length, 1);
});

test('an hour without a block: refused for its price is a wait for the market, refused for gas is told by the gas alert alone', async () => {
  // Providers that refuse a fee cap below the current base fee (as the Arbitrum sequencer does); attempt 1 is signed at maxFeeGwei,
  // just above the market, and the base fee ticks up before the first send.
  const f = await fixture({ sweep: { maxFeeWei: 11_500_000n } });
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  const raws = new Map<string, string>();
  for (const provider of [f.primary, f.secondary]) {
    const saved = provider.saved!;
    provider.saved = async raw => { raws.set(transactionHash(raw), raw); return saved(raw); };
    provider.refuse = hash => decodeRaw(raws.get(hash)!).maxFee < f.chain.baseFee ? said('max fee per gas less than block base fee: maxFeePerGas: 11500000') : undefined;
  }
  let once = true;
  f.primary.hook = method => { if (method === 'send' && once) { once = false; f.chain.baseFee = 12_000_000n; } };
  await f.step();
  for (let t = 0; t < 2 * HOUR; t += 15_000) { f.advance(15_000); await f.step(); }
  const [tx] = await f.txs();
  assert.deepEqual([tx.refusal, tx.accepted_at, (await f.txs()).length, (await f.open())!.state], ['underpriced', null, 1, 'open']);
  assert.deepEqual([f.codes('sweep-stuck').length, f.codes('sweep-refused').length], [1, 0]);
  // The advice holds for a transaction the providers refuse for its price: it waits for the market, which is what happens next.
  assert.match(ownerText(f.codes('sweep-stuck')[0]).advice, /^Транзакция ждёт, когда цена газа в сети опустится до её цены.+пока её цена ниже рыночной, провайдеры могут и не принимать её\./);
  // The market comes back below the signed price: the same bytes are taken and mined.
  f.chain.baseFee = 10_000_000n;
  for (let i = 0; i < 20 && !f.chain.accepted.length; i++) { f.advance(60_000); await f.step(); }
  await settle(f);
  assert.equal((await f.sweeps())[0].final_hash, tx.hash);

  // The gas payer is emptied elsewhere between the decision and the first send: only sweep-gas-empty speaks, not the providers' alert.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  let drain = true;
  g.primary.hook = method => { if (method === 'send' && drain) { drain = false; g.chain.native.set(PAYER, 1000n); } };
  await g.step();
  for (let t = 0; t < 75 * 60_000; t += 15_000) { g.advance(15_000); await g.step(); }
  assert.equal((await g.txs())[0].refusal, 'funds');
  assert.ok(g.codes('sweep-gas-empty').length >= 1);
  assert.deepEqual([g.codes('sweep-refused').length, g.codes('sweep-stuck').length], [0, 0]);
});

test('an hour without a block is judged by the attempt being sent: an older price refusal, a stale refusal or a gas refusal the balance covers is the providers\'', async () => {
  const sendsThrough = (f: Fixture, fail: () => ChainRpcError | undefined) => {
    for (const provider of [f.primary, f.secondary]) {
      const send = provider.send.bind(provider);
      provider.send = async (raw: string, hash: string) => { const error = fail(); if (error) throw error; return send(raw, hash); };
    }
  };
  const hours = async (f: Fixture, n: number) => { for (let t = 0; t < n * HOUR; t += 15_000) { f.advance(15_000); await f.step(); } };
  const verdict = (f: Fixture) => [f.codes('sweep-stuck').length, f.codes('sweep-refused').length];

  // One passing refusal for its price; the replacement goes above the market, and then the providers stop answering sends for 2 hours.
  // The old attempt's refusal is not the cause of the wait: the attempt being sent is not answered.
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  let priced = 1, down = false;
  sendsThrough(f, () => priced > 0 ? (priced--, said('transaction underpriced')) : down ? unreachable() : undefined);
  await f.step();
  down = true;
  await hours(f, 2);
  assert.deepEqual((await f.txs()).map(t => [t.attempt, t.refusal, t.accepted_at]), [[1, 'underpriced', null], [2, null, null]]);
  assert.deepEqual(verdict(f), [0, 1]);
  assert.match(ownerText(f.codes('sweep-refused')[0]).advice, /Отправляемую сейчас попытку отвергают не из-за низкой цены газа/);

  // The gas payer is emptied before the first send and topped up again; then the providers stop answering. The gas refusal of the
  // attempt is cleared by the first send that gets no answer, so the hour is the providers' and not silence.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  let drain = true, off = false;
  g.primary.hook = method => { if (method === 'send' && drain) { drain = false; g.chain.native.set(PAYER, 1000n); } };
  sendsThrough(g, () => off ? unreachable() : undefined);
  await g.step();
  const [refused] = await g.txs();
  assert.equal(refused.refusal, 'funds');
  assert.deepEqual(g.codes('sweep-gas-empty').map(x => x.params!.balance), ['1000'], 'the balance is read again after the refusal');
  g.chain.native.set(PAYER, 10n ** 17n);
  off = true;
  await hours(g, 2);
  const [cleared] = await g.txs();
  assert.deepEqual([cleared.refusal, Number(cleared.unanswered) > 0], [null, true]);
  assert.deepEqual(verdict(g), [0, 1]);

  // The providers say the gas payer lacks money although it holds plenty: the gas alert says the last check showed enough, and the
  // hour is the providers'.
  const h = await fixture();
  const c = await h.player();
  await h.deposit(c, 150_000_000n);
  sendsThrough(h, () => refusal('funds'));
  await h.step();
  await hours(h, 2);
  assert.equal((await h.txs())[0].refusal, 'funds');
  assert.match(ownerText(h.codes('sweep-gas-empty')[0]).advice, /хотя при последней проверке их хватало/);
  assert.deepEqual(verdict(h), [0, 1]);

  // Attempt 1 is signed at the price ceiling and refused once for its price, so no replacement fits; then no provider answers. Its price
  // refusal is cleared by the next send without an answer: the hour is the providers', not a wait for the market.
  const k = await fixture();
  k.chain.baseFee = 600_000_000n;
  const d = await k.player();
  await k.deposit(d, 150_000_000n);
  let once = 1, silent = false;
  sendsThrough(k, () => once > 0 ? (once--, said('replacement transaction underpriced')) : silent ? unreachable() : undefined);
  await k.step();
  silent = true;
  await hours(k, 2);
  const txs = await k.txs();
  assert.deepEqual(txs.map(t => [t.attempt, t.refusal, BigInt(t.max_fee_wei)]), [[1, null, SWEEP.maxFeeWei]]);
  assert.deepEqual(verdict(k), [0, 1]);
});

test('a double refusal never releases a sweep while either provider cannot be asked about its attempts, even when every send was answered', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  for (const provider of [f.primary, f.secondary]) provider.refuse = () => said('invalid sender');
  f.primary.failures.set('transaction', 3);
  await f.step();
  const [tx] = await f.txs();
  assert.deepEqual([(await f.open())?.state, tx.refusal, Number(tx.unanswered), f.count('transaction')], ['open', 'rejected', 0, 2],
    'both refused, the primary could not be asked: kept open');
  for (let i = 0; i < 60 && await f.open(); i++) { f.advance(15_000); await f.step(); }
  assert.deepEqual((await f.sweeps()).map(s => [s.state, s.end_reason]), [['released', 'rejected']]);
  // Released only at the fourth double refusal, the first one the primary could answer.
  assert.deepEqual([f.primary.failures.get('transaction'), f.primary.calls.filter(c => c === 'transaction').length, f.codes('sweep-rejected').length],
    [0, 4, 1]);
});

test('the cabinet keeps a retry until a step gets through and another wait while the step renewing it runs; a halt clears the retry', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.primary.failures.set('fees', 100_000);
  await f.step();
  for (let i = 0; i < 40; i++) { f.advance(RETRY_MS); await f.step(); }
  // The store's report is read before a step starts: it saves the journal, which a step never does.
  const report = async (base?: Awaited<ReturnType<typeof f.store.status>>) => {
    const s = await f.sweeper.decorate(base ?? await f.store.status());
    return { wait: s.networks[0].sweep!.wait, attention: chainAttention(s, f.now).map(i => i.text) };
  };
  const failing = await report();
  assert.equal(failing.wait!.reason, 'retry');
  assert.ok(failing.attention.some(t => t.includes('30 минут')));
  // The next step starts after `until` and waits for providers that time out one after another, longer than the grace of a timed
  // wait: the report keeps the retry and its start meanwhile.
  f.primary.failures.delete('fees');
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(r => { release = r; }), inFees = new Promise<void>(r => { entered = r; });
  const fees = f.primary.fees.bind(f.primary);
  f.primary.fees = async () => { entered(); await gate; throw new ChainRpcError('eth_feeHistory failed: provider unreachable', 'transport'); };
  f.advance(RETRY_MS + 3_000);
  const base = await f.store.status();
  const running = f.step();
  await inFees;
  f.advance(WAIT_GRACE_MS + 10_000);
  const during = await report(base);
  assert.deepEqual([during.wait!.reason, during.wait!.since], ['retry', START]);
  assert.ok(during.attention.some(t => t.includes('30 минут')));
  release(); await running;
  f.primary.fees = fees;
  assert.deepEqual([(await report()).wait!.reason, (await report()).wait!.since], ['retry', START]);
  // The scanner halts the network: no step runs, so the retry from before the halt is not shown as a failing step.
  await f.db.prepare(`INSERT INTO chain_networks(network,halted_reason,halted_at,halt_seq,updated_at) VALUES ('base-sepolia','provider chain id mismatch',?,1,?)
    ON CONFLICT (network) DO UPDATE SET halted_reason=excluded.halted_reason,halted_at=excluded.halted_at,halt_seq=1`).run(f.now, f.now);
  f.advance(RETRY_MS); await f.step();
  assert.deepEqual(await report(), { wait: null, attention: ['Сеть Base Sepolia остановлена, пополнения в ней не зачисляются.'] });

  // A fee wait stays a little past its end, while the step that renews it may still wait for a provider.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  g.chain.baseFee = 2_000_000_000n;
  await g.step();
  const fee = (await g.status()).networks[0].sweep!.wait!;
  assert.equal(fee.reason, 'fee');
  g.advance(fee.until! - g.now + 10_000);
  assert.deepEqual((await g.status()).networks[0].sweep!.wait, fee);
  g.advance(WAIT_GRACE_MS);
  assert.equal((await g.status()).networks[0].sweep!.wait, null);
});

test('a nonce disagreement or lag is reported only when it lasts 30 minutes without a break, not from a stale first sighting', async () => {
  // One decision sees the second provider one nonce behind; then a fee spike keeps every decision away from the nonce for 2 hours.
  const g = await fixture();
  g.chain.foreign();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  g.secondary.nonceLag = 1n;
  await g.step();
  g.secondary.nonceLag = 0n;
  g.chain.baseFee = 2_000_000_000n;
  for (let t = 0; t < 2 * HOUR; t += 60_000) { g.advance(60_000); await g.step(); }
  assert.equal((await g.status()).networks[0].sweep!.wait!.reason, 'fee');
  // The fee falls and one decision sees the lag again for a minute: not a disagreement of 2 hours.
  g.chain.baseFee = 10_000_000n;
  g.secondary.nonceLag = 1n;
  g.advance(FEE_WAIT_MS); await g.step();
  g.secondary.nonceLag = 0n;
  g.advance(RETRY_MS); await g.step();
  assert.deepEqual([g.codes('sweep-step').length, g.chain.accepted.length], [0, 1]);

  // The same for a primary provider behind the saved nonce.
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step(); await settle(f);
  const c = await f.player();
  await f.deposit(c, 150_000_000n);
  f.primary.nonceLag = 1n;
  f.advance(DECIDE_MS); await f.step();
  f.primary.nonceLag = 0n;
  f.chain.baseFee = 2_000_000_000n;
  for (let t = 0; t < 2 * HOUR; t += 60_000) { f.advance(60_000); await f.step(); }
  f.chain.baseFee = 10_000_000n;
  f.primary.nonceLag = 1n;
  f.advance(FEE_WAIT_MS); await f.step();
  assert.equal(f.codes('sweep-step').length, 0);
  // A lag that does last is still reported after 30 minutes.
  for (let i = 0; i < 31; i++) { f.advance(RETRY_MS); await f.step(); }
  const behind = f.codes('sweep-step');
  assert.ok(behind.length >= 1);
  for (const x of behind) assert.deepEqual(x.params, { detail: 'nonce behind' });
});

test('an abnormal gas estimate is reported once a day for each token, in a journal row of its own', async () => {
  const f = await fixture();
  f.chain.extraGas.set(USDC, 1_000_000n); f.chain.extraGas.set(USDT, 1_000_000n);
  const [a, b] = [await f.player(), await f.player()];
  await f.deposit(a, 150_000_000n); await f.deposit(b, 120_000_000n, { token: USDT });
  await f.step();
  assert.deepEqual(f.codes('sweep-estimate').map(x => [x.params!.token, x.subject]), [['USDC', 'USDC'], ['USDT', 'USDT']]);
  for (let i = 0; i < 5; i++) { f.advance(CHECK_WAIT_MS); await f.step(); }
  assert.equal(f.codes('sweep-estimate').length, 2, 'once a day');
  await f.store.flush();
  const journal = (await f.status()).alerts.filter(x => x.code === 'sweep-estimate').map(x => [x.key, x.params.token]).sort();
  assert.deepEqual(journal, [['sweep-estimate:USDC', 'USDC'], ['sweep-estimate:USDT', 'USDT']]);
});

test('the key and emptied attention items last 7 days from counts of the journal and the marks, however many newer rows the report lists', async () => {
  const f = await fixture();
  const pay = async () => { const id = await f.player(); await f.deposit(id, 150_000_000n); };
  await pay(); await f.step(); await settle(f);
  // Someone with the gas key spends from the payer while no sweep is open: the next decision finds the nonce ahead on both providers.
  // No sweep is taken over, so only the sweep-key row of the journal tells it.
  f.chain.foreign();
  await pay(); f.advance(DECIDE_MS); await f.step();
  assert.equal(f.codes('sweep-key').length, 1);
  await settle(f);
  const key = async () => {
    await f.store.flush();
    const s = await f.status();
    return { s, shown: chainAttention(s, f.now).some(i => i.text === 'Сеть Base Sepolia: ключ оплаты комиссий использован вне платёжного сервиса, проверь, не утёк ли он.') };
  };
  let r = await key();
  assert.deepEqual([r.s.networks[0].sweep!.foreign.recent, r.s.networks[0].sweep!.key?.recent, r.shown], [0, 1, true]);
  // Ordinary alerts of four other networks push the row out of the newest 50 the report lists; the item stays all the same.
  for (let day = 1; day <= 6; day++) {
    f.advance(DAY);
    for (const id of ['ethereum', 'arbitrum', 'optimism', 'polygon']) {
      f.store.report({ network: id, code: 'poll', params: { detail: 'timeout' } }, 'poll failed', false);
      f.store.report({ network: id, code: 'search', params: { detail: 'timeout' } }, 'search failed', false);
      f.store.report({ network: id, code: 'budget-80', subject: 'primary', params: { role: 'primary', used: 80, budget: 100 } }, 'budget 80', false);
      f.store.report({ network: id, code: 'sweep-gas-low', params: { balance: '1', low: '2', symbol: 'ETH' } }, 'gas low', false);
    }
    r = await key();
    assert.ok(r.shown, 'day ' + day);
  }
  assert.ok(!r.s.alerts.some(a => a.code === 'sweep-key'), 'the row itself is no longer listed');
  f.advance(DAY);
  r = await key();
  assert.deepEqual([r.s.networks[0].sweep!.key?.recent, r.shown], [0, false], 'gone after 7 days');

  // The issuer emptied an address it froze long ago, while 50 newer freezes fill the frozen list of the report.
  const g = await fixture();
  const ids: string[] = [];
  for (let i = 0; i < 51; i++) ids.push(await g.player());
  const mark = (id: string, frozenAt: number, emptiedAt: number | null, token = USDC) => g.db.prepare(`INSERT INTO chain_sweep_marks(network,token,address,
    account_id,frozen_at,frozen_checked_at,emptied_at,updated_at) VALUES ('base-sepolia',?,?,?,?,?,?,?)`).run(token, g.address(id), id, frozenAt, g.now, emptiedAt, g.now);
  await mark(ids[0], g.now - 60 * DAY, g.now - HOUR);
  for (let i = 1; i < 51; i++) await mark(ids[i], g.now - 30 * DAY + i, null);
  // A mark of a token no longer configured counts nowhere.
  await mark(ids[1], g.now - 30 * DAY, g.now - HOUR, STRANGER);
  const emptied = async () => {
    const s = await g.status();
    return { s, items: chainAttention(s, g.now).filter(i => i.text.includes('с расхождением')).map(i => i.text) };
  };
  let e = await emptied();
  assert.deepEqual([e.s.frozen!.length, e.s.frozen!.some(x => x.emptiedAt !== undefined), e.s.networks[0].sweep!.frozen.emptied], [50, false, 1]);
  assert.deepEqual(e.items, ['Сеть Base Sepolia: замороженных адресов с расхождением за 7 дней: 1.']);
  g.advance(7 * DAY);
  e = await emptied();
  assert.deepEqual([e.s.networks[0].sweep!.frozen.emptied, e.items], [0, []], 'gone after 7 days');
});

test('the gas payer is called low only when its balance is below the threshold, as the card and the attention list compare, and printed below it', async () => {
  // Above the threshold by less than one sweep's reserve: the sweep goes, nothing calls the balance low.
  const f = await fixture();
  const low = f.network.sweep!.lowGasWei, above = low + 10n ** 12n;
  f.chain.native.set(PAYER, above);
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  assert.equal(f.chain.accepted.length, 1);
  const status = await f.status();
  assert.ok(above - BigInt(status.networks[0].sweep!.gas.reserveWei!) < low, 'the balance less this sweep\'s reserve is below the threshold');
  assert.deepEqual([f.codes('sweep-gas-low').length, status.networks[0].sweep!.gas.balanceWei, chainAttention(status, f.now)], [0, String(above), []]);
  // Below the threshold by less than half a display unit: the alert, the attention item and the card agree, and the alert prints the
  // balance below the threshold, not as the same figure.
  const g = await fixture();
  const below = low - 400_000_000n;
  g.chain.native.set(PAYER, below);
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  await g.step();
  assert.equal(g.chain.accepted.length, 1);
  assert.deepEqual(g.codes('sweep-gas-low').map(x => x.params), [{ balance: String(below), low: String(low), symbol: 'ETH' }]);
  assert.equal(ownerText(g.codes('sweep-gas-low')[0]).title, 'Сеть Base Sepolia: на адресе оплаты комиссий 0,000999 ETH, это ниже порога 0,001 ETH.');
  assert.deepEqual(chainAttention(await g.status(), g.now).map(i => i.text), ['Сеть Base Sepolia: на адресе оплаты комиссий меньше порога.']);
});

test('amounts that cannot pay their own share of the fee wait past both thresholds, and the cabinet texts promise them no deadline', async () => {
  // Fifty addresses of 2.50 USDC, 100 hours old: 125 USD in all, above the 100 USD of the batch and past the 72 hours, and none pays its
  // own gas within the 1% share at this price.
  const f = await fixture();
  f.chain.baseFee = 100_000_000n;
  for (let i = 0; i < 50; i++) { const id = await f.player(); await f.deposit(id, 2_500_000n, { at: f.now - 100 * HOUR }); }
  for (let t = 0; t < DAY; t += 15 * 60_000) { f.advance(15 * 60_000); await f.step(); }
  const status = await f.status(), sweep = status.networks[0].sweep!;
  assert.equal(sweep.wait!.reason, 'amount');
  assert.ok(BigInt(sweep.waiting[0].units) > BigInt(sweep.batchUnits) && f.now - sweep.waiting[0].oldestAt! > sweep.maxWaitHours * HOUR);
  assert.deepEqual([f.count('send'), f.alerts.map(a => a.code), chainAttention(status, f.now)], [0, [], []]);
  // The texts say why instead of promising a sweep that is due by the amount or the age.
  assert.match(CHAIN_SWEEP_WAIT_TEXT[sweep.wait!.reason as keyof typeof CHAIN_SWEEP_WAIT_TEXT], /не окупают свою долю комиссии \(maxFeeShareBps\), ждёт без срока/);
  assert.equal(chainSweepRule(sweep, f.now, units => String(Number(units) / 1e6), at => new Date(at).toISOString()),
    'Сбор начнётся при 100 USD по одной монете или через 72 ч после перевода. Сумма и срок считаются только по адресам, которые окупают свою долю комиссии '
    + 'вместе с частью платы за саму транзакцию.');
  // A larger share lets the same amounts pay their way: they go at once.
  const g = await fixture({ sweep: { maxFeeShareBps: 500 } });
  g.chain.baseFee = 100_000_000n;
  for (let i = 0; i < 50; i++) { const id = await g.player(); await g.deposit(id, 2_500_000n, { at: g.now - 100 * HOUR }); }
  await g.step();
  assert.equal(g.chain.accepted.length, 1);

  // 0.40 USDC, 80 hours old, pays its own clone's gas within the 1% share but not the transaction's own cost as well: alone it waits
  // past the age with no deadline, as the rule line says; a second such address shares that cost, and both go.
  const h = await fixture();
  const p = await h.player();
  await h.deposit(p, 400_000n, { at: h.now - 80 * HOUR });
  for (let t = 0; t < DAY; t += 15 * 60_000) { h.advance(15 * 60_000); await h.step(); }
  const lone = (await h.status()).networks[0].sweep!;
  assert.deepEqual([h.count('send'), lone.wait!.reason, lone.waiting.map(w => w.units)], [0, 'amount', ['400000']]);
  assert.match(chainSweepRule(lone, h.now, units => units, at => String(at)), /окупают свою долю комиссии вместе с частью платы за саму транзакцию\.$/);
  const q = await h.player();
  await h.deposit(q, 400_000n, { at: h.now - 80 * HOUR });
  h.advance(PRICE_KEEP_MS); await h.step();
  assert.deepEqual([h.chain.accepted.length, decodeSweep(h.chain.accepted[0].data).salts.length], [1, 2]);
});

test('a failing step repeats every minute without growing, and the alert advice, the card text and the attention item give the same 30 minutes', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  f.primary.failures.set('fees', 1_000_000);
  const at: number[] = [];
  f.primary.hook = method => { if (method === 'fees') at.push(f.now); };
  // The worker ticks every 5 seconds.
  for (let t = 0; t <= 90 * 60_000; t += 5_000) { await f.step(); f.advance(5_000); }
  assert.deepEqual([...new Set(at.slice(1).map((x, i) => x - at[i]))], [RETRY_MS]);
  const status = await f.status();
  assert.equal(status.networks[0].sweep!.wait!.reason, 'retry');
  assert.deepEqual(chainAttention(status, f.now).map(i => i.text), ['Сеть Base Sepolia: шаг сбора не выполняется больше 30 минут, проверь провайдеров сети.']);
  const advice = ownerText(f.codes('sweep-step')[0]).advice;
  for (const text of [advice, CHAIN_SWEEP_WAIT_TEXT.retry]) assert.match(text, /через минуту.+больше 30 минут, проверь провайдеров сети\./);
  assert.doesNotMatch(advice, /больше часа|при новых сбоях реже/);
});

test('console lines and alert messages never show the key, the gas payer, addresses, hashes, transactions or providers', () => {
  assert.ok(everyLine.length > 50 && everyRaw.size > 10);
  for (const line of everyLine) {
    assert.ok(!line.toLowerCase().includes(KEY_HEX), line);
    assert.ok(!/0x[0-9a-fA-F]{40}/.test(line), line);
    assert.ok(!line.includes('https://') && !line.includes('example'), line);
    for (const hash of everyHash) assert.ok(!line.includes(hash.slice(2, 30)), line);
    assert.ok(!line.includes('\u2014'), line);
  }
  assert.deepEqual([...everyLockKey].filter(key => !key.startsWith('chain-sweep:')), [], 'the sweeper never takes the ledger lock');
});

test('outside collection after an unfreeze is a discrepancy to verify, never proof that the issuer took the money', async () => {
  const f = await fixture();
  const [a, b] = sortByAddress(f, [await f.player(), await f.player()]);
  await f.deposit(a, 80_000_000n); await f.deposit(b, 500_000_000n);
  const key = USDC + '|' + f.address(b);
  f.chain.frozen.add(key);
  await f.step(); await settle(f);
  assert.equal(f.codes('sweep-frozen').length, 1);
  f.chain.frozen.delete(key);
  f.chain.treasurySweep(USDC, [b]); f.chain.finalize();
  assert.equal(f.chain.balance(USDC, TREASURY), 580_000_000n);
  f.advance(RECHECK_MS); await f.step();
  const discrepancy = f.codes('sweep-emptied');
  assert.equal(discrepancy.length, 1);
  const { title, advice } = ownerText(discrepancy[0]);
  assert.match(title, /не хватает 500000000 USDC/);
  assert.match(advice, /кошелёк казино/);
  assert.doesNotMatch(title + advice, /эмитент .{0,7}списал|не придут|изымает/);
  f.advance(RECHECK_MS); await f.step();
  assert.equal(f.codes('sweep-emptied').length, 1);
  assert.equal(f.chain.accepted.length, 1);
});

test('unverifiable attempts keep the same sweep open with their own warning until both providers answer', async () => {
  const f = await fixture();
  await f.deposit(await f.player(), 150_000_000n);
  for (const provider of [f.primary, f.secondary]) provider.refuse = () => said('invalid sender');
  f.secondary.failures.set('transaction', 1000);
  await f.step();
  const original = (await f.open())!;
  assert.equal(f.codes('sweep-unknown').length, 0);
  for (let i = 0; i < 13; i++) { f.advance(HOUR / 6); await f.step(); }
  assert.equal((await f.open())?.id, original.id);
  assert.deepEqual(f.codes('sweep-unknown').map(x => x.params), [{ sweep: Number(original.id) }]);
  assert.equal(f.codes('sweep-refused').length + f.codes('sweep-rejected').length, 0);
  assert.equal((await f.txs()).length, 1);
  f.secondary.failures.clear();
  f.advance(HOUR / 6); await f.step();
  assert.deepEqual((await f.sweeps()).map(s => [s.state, s.end_reason]), [['released', 'rejected']]);
});

/**
 * A transfer the deposit risk check holds (server/chain-gateway/deposit-risk-schema.ts): on the chain at the player's address, in
 * chain_deposit_checks, and not in chain_deposits until it goes the normal way.
 */
async function riskHeld(f: Fixture, account: string, units: bigint, state: 'checking' | 'review' | 'frozen',
  o: { token?: string; block?: bigint; log?: number; onChain?: boolean } = {}) {
  const token = o.token ?? USDC, raw = units * 10n ** BigInt(token === USDT ? 12 : 0), address = f.address(account), block = o.block ?? f.chain.final;
  const tx = '0x' + randomUUID().replace(/-/g, '').padEnd(64, '0'), key = `base-sepolia:${tx}:${o.log ?? 0}`, held = state !== 'checking', frozen = state === 'frozen';
  if (o.onChain !== false) f.chain.mint(token, address, raw);
  await f.db.prepare(`INSERT INTO chain_deposit_checks(id,network,account_id,address,token,contract,sender,tx_hash,log_index,block_number,block_hash,raw_amount,
    units,log_json,state,cause,held_at,decision,decision_id,decided_by,decided_at,decision_reason,next_try_at,found_at,created_at,updated_at)
    VALUES (?,'base-sepolia',?,?,?,?,?,?,?,?,?,?,?,'{}',?,?,?,?,?,?,?,?,?,?,?,?)`).run(key, account, address, token === USDT ? 'USDT' : 'USDC', token, STRANGER, tx,
    o.log ?? 0, block, f.chain.blockHash(block), String(raw), units, state, held ? 'score' : null, held ? f.now : null, frozen ? 'freeze' : null,
    frozen ? randomUUID() : null, frozen ? randomUUID() : null, frozen ? f.now : null, frozen ? 'Отправитель под санкциями' : null, f.now, f.now, f.now, f.now);
  return key;
}

/** The scanner releases a held transfer the normal way: the check row is released and the deposit recorded, as store() does. */
async function riskReleased(f: Fixture, key: string) {
  const row = (await f.db.prepare('SELECT * FROM chain_deposit_checks WHERE id=?').get(key))!;
  await f.db.prepare("UPDATE chain_deposit_checks SET state='released',released_at=?,decision=NULL WHERE id=?").run(f.now, key);
  await f.give(String(row.account_id), String(row.address));
  await f.db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'credited',?)`).run(key, row.network, row.account_id, row.address, row.token, row.contract, row.tx_hash, row.log_index,
    row.block_number, row.block_hash, row.raw_amount, row.units, f.now);
}

test('an address and token with a deposit the risk check holds is not swept; its other token and other addresses are, a frozen one never', async () => {
  const f = await fixture();
  const [a, b, c] = [await f.player(), await f.player(), await f.player()];
  await f.deposit(a, 120_000_000n); await f.deposit(b, 150_000_000n); await f.deposit(c, 140_000_000n);
  await f.deposit(a, 110_000_000n, { token: USDT });
  const checking = await riskHeld(f, a, 5_000_000n, 'checking');
  await riskHeld(f, c, 7_000_000n, 'frozen');
  const status = await f.status();
  assert.deepEqual(status.networks[0].sweep!.waiting.map(w => [w.token, w.units, w.addresses]), [['USDT', '110000000', 1], ['USDC', '150000000', 1]],
    'the report waits only for what a sweep may take');
  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data), { token: USDC, salts: [depositSalt(b)] });
  await settle(f);
  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted.at(-1)!.data), { token: USDT, salts: [depositSalt(a)] }, 'the held deposit is USDC: USDT of the address is swept');
  await settle(f);
  assert.deepEqual([f.chain.balance(USDC, f.address(a)), f.chain.balance(USDC, f.address(c)), f.chain.balance(USDT, f.address(a))], [125_000_000n, 147_000_000n, 0n]);
  // Checked and credited, the held transfer goes with its address in the next sweep; the frozen address keeps its money.
  await riskReleased(f, checking);
  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted.at(-1)!.data), { token: USDC, salts: [depositSalt(a)] });
  await settle(f);
  assert.equal(f.chain.balance(USDC, f.address(a)), 0n);
  const sent = f.chain.accepted.length;
  for (let i = 0; i < 4; i++) { f.advance(100 * HOUR); await f.step(); }
  assert.equal(f.chain.accepted.length, sent, 'a frozen deposit keeps its address and token out of every sweep');
  assert.equal(f.chain.balance(USDC, f.address(c)), 147_000_000n);
  assert.deepEqual((await f.status()).networks[0].sweep!.waiting, []);
});

test('small transfers that wait for each other do not keep an address out of the sweeps until they add up to 5 dollars', async () => {
  const f = await fixture(), [a, b] = [await f.player(), await f.player()];
  await f.deposit(a, 120_000_000n); await f.deposit(b, 150_000_000n);
  const small = async (account: string, units: bigint, waits: 'small' | 'share') => {
    const key = await riskHeld(f, account, units, 'checking'); await f.db.prepare('UPDATE chain_deposit_checks SET waits=? WHERE id=?').run(waits, key);
  };
  await small(a, 10_000n, 'small'); await small(a, 4_989_999n, 'share');
  await small(b, 2_500_000n, 'small'); await small(b, 2_500_000n, 'share');
  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data), { token: USDC, salts: [depositSalt(a)] }, 'one cent short of the sum goes, the whole sum stays');
  await settle(f);
  assert.deepEqual([f.chain.balance(USDC, f.address(a)), f.chain.balance(USDC, f.address(b))], [0n, 155_000_000n]);
});

test('after a freeze the new address is swept with its own salt; the old one keeps the frozen token and gives its other; an address row the factory does not derive is never swept', async () => {
  const f = await fixture();
  const [a, b] = [await f.player(), await f.player()];
  const old = f.address(a), current = depositAddressForVersion(FACTORY, a, 1);
  await f.deposit(a, 120_000_000n);
  await f.deposit(a, 110_000_000n, { token: USDT });
  const frozen = await riskHeld(f, a, 7_000_000n, 'frozen');
  // The freeze retired version 0 and gave version 1, as ChainDepositStore.decideDeposit writes them.
  await f.db.prepare('UPDATE chain_addresses SET retired_at=?,retired_by=? WHERE network=? AND account_id=? AND version=0').run(f.now, frozen, 'base-sepolia', a);
  await f.give(a, current, 1);
  await f.deposit(a, 150_000_000n, { address: current });
  assert.deepEqual((await f.status()).networks[0].sweep!.waiting.map(w => [w.token, w.units, w.addresses]), [['USDT', '110000000', 1], ['USDC', '150000000', 1]],
    'the new address waits for USDC, the old one only for USDT');
  // b's stored version 1 is not the address the factory derives for it: its money is never swept, the owner hears of it.
  const wrong = depositAddressForVersion(FACTORY, b, 2);
  await f.give(b, wrong, 1);
  await f.deposit(b, 90_000_000n, { address: wrong });

  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data), { token: USDC, salts: [versionSalt(a, 1)] }, 'the salt of version 1, not the first salt of the account');
  assert.notEqual(versionSalt(a, 1), depositSalt(a));
  await settle(f);
  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted.at(-1)!.data), { token: USDT, salts: [depositSalt(a)] }, 'the old address gives its other token');
  await settle(f);
  const items = await f.db.prepare('SELECT s.token,i.address,i.salt,i.swept_raw FROM chain_sweep_items i JOIN chain_sweeps s ON s.id=i.sweep_id ORDER BY s.id').all();
  assert.deepEqual(items.map(i => [i.token, i.address, i.salt, i.swept_raw]),
    [[USDC, current, versionSalt(a, 1), '150000000'], [USDT, old, depositSalt(a), String(110_000_000n * 10n ** 12n)]]);
  assert.deepEqual([f.chain.balance(USDC, current), f.chain.balance(USDC, old), f.chain.balance(USDT, old), f.chain.balance(USDC, wrong)],
    [0n, 127_000_000n, 0n, 90_000_000n]);
  assert.equal(f.chain.balance(USDC, TREASURY), 150_000_000n);
  assert.ok(f.codes('address').length >= 1, 'the address the factory does not derive is reported');
  const sent = f.chain.accepted.length;
  for (let i = 0; i < 4; i++) { f.advance(100 * HOUR); await f.step(); }
  assert.equal(f.chain.accepted.length, sent, 'the frozen token of the old address and the wrong address are never swept');
  assert.deepEqual([f.chain.balance(USDC, old), f.chain.balance(USDC, wrong)], [127_000_000n, 90_000_000n]);
});

test('a deposit the risk check holds after the sweep was decided drops it unsent; one held after the sweep is no reconciliation mismatch', async () => {
  const f = await fixture();
  const [a, b] = sortByAddress(f, [await f.player(), await f.player()]);
  await f.deposit(a, 150_000_000n); await f.deposit(b, 60_000_000n);
  // Between the choice of addresses (the gas estimate of the batch) and the saved sweep, the scanner holds a new transfer of b:
  // the sweep is not written or sent.
  const estimate = f.primary.estimateGas.bind(f.primary);
  let once = true;
  f.primary.estimateGas = async (from: string, to: string, data: string) => {
    if (once) { once = false; await riskHeld(f, b, 3_000_000n, 'checking'); }
    return estimate(from, to, data);
  };
  await f.step();
  assert.equal(once, false, 'the batch was estimated');
  assert.deepEqual([f.chain.accepted.length, (await f.sweeps()).length], [0, 0]);
  f.primary.estimateGas = estimate;
  f.advance(10 * 60_000); await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data), { token: USDC, salts: [depositSalt(a)] }, 'the next decision leaves b out');
  await settle(f);
  const [sweep] = await f.sweeps();
  assert.equal(sweep.swept_raw, '150000000');

  // A transfer to a mined before the sweep block but found after it: the sweep moved it, the risk check holds it. Reconciliation knows it.
  const g = await fixture();
  const c = await g.player();
  await g.deposit(c, 150_000_000n);
  g.chain.mint(USDC, g.address(c), 2_000_000n);
  await g.step();
  await settle(g);
  const [moved] = await g.sweeps();
  assert.equal(moved.swept_raw, '152000000');
  await riskHeld(g, c, 2_000_000n, 'review', { block: BigInt(moved.final_block) - 1n, onChain: false });
  await g.scanned(BigInt(moved.final_block));
  g.advance(RECONCILE_MS); await g.step();
  g.advance(HOUR); await g.step();
  assert.equal(g.codes('sweep-unmatched').length, 0, 'the held transfer accounts for the extra money');
  assert.ok((await g.db.prepare('SELECT 1 FROM chain_sweep_items WHERE reconciled_at IS NOT NULL').get()), 'the sweep is reconciled');
  // Without the held row the same extra is reported, as before.
  const h = await fixture();
  const d = await h.player();
  await h.deposit(d, 150_000_000n);
  h.chain.mint(USDC, h.address(d), 2_000_000n);
  await h.step();
  await settle(h);
  const [other] = await h.sweeps();
  await h.scanned(BigInt(other.final_block));
  h.advance(RECONCILE_MS); await h.step();
  h.advance(HOUR); await h.step();
  assert.equal(h.codes('sweep-unmatched').length, 1);
});

test('a transfer found and waiting for confirmation keeps its address and token out of sweeps until checked, also when found after the decision', async () => {
  const f = await fixture();
  const [a, b] = sortByAddress(f, [await f.player(), await f.player()]);
  await f.deposit(a, 150_000_000n); await f.deposit(b, 150_000_000n);
  await f.deposit(a, 110_000_000n, { token: USDT });
  // A second transfer to a lies on the chain and was found by a search: it waits in chain_pending for the other provider's receipt, then for
  // the risk check. A sweep now would move it to the casino wallet before its sender is checked.
  f.chain.mint(USDC, f.address(a), 1_000_000n);
  const key = 'base-sepolia:0x' + 'ab'.repeat(32) + ':0';
  await queued(f, key, a, { block: f.chain.final });
  // A queued transfer of b on another network holds nothing here.
  await queued(f, 'base-other:0x' + 'ab'.repeat(32) + ':0', b, { block: f.chain.final, network: 'base-other' });
  assert.deepEqual((await f.status()).networks[0].sweep!.waiting.map(w => [w.token, w.units, w.addresses]), [['USDT', '110000000', 1], ['USDC', '150000000', 1]],
    'the report waits only for what a sweep may take');
  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted[0].data), { token: USDC, salts: [depositSalt(b)] });
  await settle(f);
  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted.at(-1)!.data), { token: USDT, salts: [depositSalt(a)] }, 'the queued transfer is USDC: USDT of the address is swept');
  await settle(f);
  assert.equal(f.chain.balance(USDC, f.address(a)), 151_000_000n, 'the queued transfer stays on its address');
  // Confirmed and released by the check, it goes with its address in the next sweep.
  await f.db.prepare('DELETE FROM chain_pending WHERE id=?').run(key);
  await f.step();
  assert.deepEqual(decodeSweep(f.chain.accepted.at(-1)!.data), { token: USDC, salts: [depositSalt(a)] });
  await settle(f);
  assert.equal(f.chain.balance(USDC, f.address(a)), 0n);

  // Found between the choice of addresses and the saved sweep: the bytes are dropped unsent, as for a deposit the check holds.
  const g = await fixture();
  const [c, d] = sortByAddress(g, [await g.player(), await g.player()]);
  await g.deposit(c, 150_000_000n); await g.deposit(d, 60_000_000n);
  const estimate = g.primary.estimateGas.bind(g.primary);
  let once = true;
  g.primary.estimateGas = async (from: string, to: string, data: string) => {
    if (once) {
      once = false;
      g.chain.mint(USDC, g.address(d), 1_000_000n);
      await queued(g, 'base-sepolia:0x' + 'ab'.repeat(32) + ':0', d, { block: g.chain.final });
    }
    return estimate(from, to, data);
  };
  await g.step();
  assert.equal(once, false, 'the batch was estimated');
  assert.deepEqual([g.chain.accepted.length, (await g.sweeps()).length], [0, 0]);
  g.primary.estimateGas = estimate;
  g.advance(10 * 60_000); await g.step();
  assert.deepEqual(decodeSweep(g.chain.accepted[0].data), { token: USDC, salts: [depositSalt(c)] }, 'the next decision leaves d out');
});

test('a held or frozen transfer a sweep already moved no longer holds back its address: later deposits are swept, the report counts no address', async () => {
  const f = await fixture();
  const c = await f.player();
  await f.deposit(c, 150_000_000n);
  // Mined before the sweep block and found after it: the sweep moved them with the address. The risk check holds them afterwards, the owner
  // freezes one. Their money is already in the casino wallet, so nothing is left on the address to keep.
  f.chain.mint(USDC, f.address(c), 3_000_000n);
  await f.step();
  await settle(f);
  const [moved] = await f.sweeps();
  assert.equal(moved.swept_raw, '153000000');
  await riskHeld(f, c, 2_000_000n, 'frozen', { block: BigInt(moved.final_block) - 1n, onChain: false });
  await riskHeld(f, c, 1_000_000n, 'review', { block: BigInt(moved.final_block) - 1n, log: 5, onChain: false });
  // The same for a transfer of the address still queued for confirmation below the mark.
  await queued(f, 'base-sepolia:0x' + 'ab'.repeat(32) + ':0', c, { block: BigInt(moved.final_block) - 1n, log: 7 });
  const risk = (await f.store.status()).networks[0].risk!;
  assert.deepEqual([risk.review, risk.frozen, risk.addresses], [1, 1, 0], 'no address is held back for them');
  await f.deposit(c, 150_000_000n);
  assert.deepEqual((await f.status()).networks[0].sweep!.waiting.map(w => [w.token, w.units, w.addresses]), [['USDC', '150000000', 1]]);
  await f.step();
  assert.equal(f.chain.accepted.length, 2);
  assert.deepEqual(decodeSweep(f.chain.accepted.at(-1)!.data), { token: USDC, salts: [depositSalt(c)] });
  await settle(f);
  assert.equal(f.chain.balance(USDC, f.address(c)), 0n);
  // A transfer held above the new mark (in a later block) holds the address again.
  f.chain.mine(); f.chain.finalize();
  await riskHeld(f, c, 4_000_000n, 'review');
  await f.deposit(c, 150_000_000n);
  const sent = f.chain.accepted.length;
  for (let i = 0; i < 3; i++) { f.advance(100 * HOUR); await f.step(); }
  assert.equal(f.chain.accepted.length, sent);
  assert.equal((await f.store.status()).networks[0].risk!.addresses, 1);
});

test('a transfer held or frozen on an address of a sweep already sent: the report says the sweep moves it, the replacement is still signed and the owner hears it once a day', async () => {
  const f = await fixture();
  const a = await f.player();
  await f.deposit(a, 150_000_000n);
  await f.step();
  assert.equal((await f.txs()).length, 1, 'the sweep is signed and sent');
  // While it waits for a block, the risk check holds a transfer to the address and the owner freezes it.
  const frozen = await riskHeld(f, a, 7_000_000n, 'frozen');
  let status = await f.store.status();
  const row = status.depositChecks!.find(r => r.id === frozen)!;
  assert.deepEqual([row.swept, row.sweeping, row.uncollectedUnits, row.addressFrozen], [false, true, '0', false]);
  assert.deepEqual(status.networks[0].risk!.stranded, { units: '0', addresses: 0 }, 'the sweep sent moves the credited money too');
  f.chain.baseFee = 30_000_000n;
  f.advance(61_000); await f.step();
  assert.equal((await f.txs()).length, 2, 'the replacement is signed');
  const id = Number((await f.sweeps())[0].id);
  assert.deepEqual(f.codes('sweep-held').map(x => [x.params, x.subject, x.gated]), [[{ sweep: id, token: 'USDC', address: f.address(a) }, String(id), false]]);
  const text = ownerText(f.codes('sweep-held')[0]);
  assert.match(text.title, new RegExp(`^Сеть Base Sepolia: отправленный сбор ${id} перенесёт в кошелёк казино и перевод USDC на адрес ${f.address(a)}, который проверяется, ждёт решения или заморожен\\.$`));
  assert.match(text.advice, /отменить его нельзя/);
  f.chain.baseFee = 80_000_000n;
  f.advance(61_000); await f.step();
  assert.equal((await f.txs()).length, 3);
  assert.equal(f.codes('sweep-held').length, 1, 'once a day');
  await settle(f);
  assert.equal(f.chain.balance(USDC, TREASURY), 157_000_000n, 'the frozen transfer went to the casino wallet with the sweep');
  status = await f.store.status();
  assert.deepEqual([status.depositChecks!.find(r => r.id === frozen)!.swept, status.depositChecks!.find(r => r.id === frozen)!.sweeping], [true, false]);
  assert.deepEqual(status.networks[0].risk!.stranded, { units: '0', addresses: 0 });

  // A sweep with no held transfer on its addresses is replaced without the alert.
  const g = await fixture();
  const b = await g.player();
  await g.deposit(b, 150_000_000n);
  await g.step();
  g.chain.baseFee = 30_000_000n;
  g.advance(61_000); await g.step();
  assert.deepEqual([(await g.txs()).length, g.codes('sweep-held').length], [2, 0]);
});

test('money that leaves an address a frozen deposit holds without a sweep of the service is reported once, with the amount, and no longer counted as stranded', async () => {
  const f = await fixture();
  const [a, b] = sortByAddress(f, [await f.player(), await f.player()]);
  await f.deposit(a, 25_000_000n); await f.deposit(a, 12_000_000n);
  const frozen = await riskHeld(f, a, 30_000_000n, 'frozen');
  await f.deposit(b, 150_000_000n);
  const stranded = async () => (await f.store.status()).networks[0].risk!.stranded;
  assert.deepEqual(await stranded(), { units: '37000000', addresses: 1 });
  await f.step(); await settle(f);
  f.advance(60_000); await f.step();
  assert.deepEqual([f.chain.balance(USDC, f.address(a)), f.chain.balance(USDC, f.address(b))], [67_000_000n, 0n], 'b is swept, a is held back');
  const checks = async () => f.db.prepare('SELECT address,left_units,reported_units FROM chain_hold_rechecks').all();
  assert.deepEqual((await checks()).map(r => [r.address, Number(r.left_units), Number(r.reported_units)]), [[f.address(a), 0, 0]], 'read: nothing missing');
  assert.equal(f.codes('sweep-hold-moved').length, 0);
  // A stranger's sweep is refused by the factory; the casino wallet itself can still sweep a's salt: the whole balance goes to it.
  assert.equal(f.chain.run(sweepCalldata([depositSalt(a)], USDC), true, STRANGER).status, false);
  assert.equal(f.chain.balance(USDC, f.address(a)), 67_000_000n);
  f.chain.run(sweepCalldata([depositSalt(a)], USDC), true, TREASURY);
  assert.deepEqual([f.chain.balance(USDC, f.address(a)), f.chain.balance(USDC, TREASURY)], [0n, 217_000_000n]);
  const calls = f.count('call');
  f.advance(RECHECK_MS); await f.step();
  assert.equal(f.count('call'), calls + 1, 'one balance read');
  assert.deepEqual(f.codes('sweep-hold-moved').map(x => [x.params, x.subject, x.gated]),
    [[{ token: 'USDC', address: f.address(a), units: '67000000' }, 'USDC:' + f.address(a), false]]);
  const text = ownerText(f.codes('sweep-hold-moved')[0]);
  assert.equal(text.title, `Сеть Base Sepolia: с адреса ${f.address(a)} с замороженным пополнением ушло 67000000 USDC, сервер этот адрес не собирал.`);
  assert.match(text.advice, /^Сбор с адреса запускают только сервер и кошелёк казино\. Сервер адрес с замороженным пополнением не собирает, /);
  assert.deepEqual(await stranded(), { units: '0', addresses: 0 }, 'the credited money left the address: no longer stranded');
  const row = (await f.store.status()).depositChecks!.find(r => r.id === frozen)!;
  assert.deepEqual([row.swept, row.sweeping], [false, false], 'still above the mark: the casino never swept it');
  f.advance(RECHECK_MS); await f.step();
  assert.equal(f.codes('sweep-hold-moved').length, 1, 'once');
  // A later transfer lies on the address again: credited, it counts, and nothing more is reported.
  await f.deposit(a, 5_000_000n);
  assert.deepEqual(await stranded(), { units: '5000000', addresses: 1 });
  f.advance(RECHECK_MS); await f.step();
  assert.equal(f.codes('sweep-hold-moved').length, 1);
  assert.deepEqual(await stranded(), { units: '5000000', addresses: 1 });
  assert.equal(f.chain.balance(USDC, f.address(a)), 5_000_000n, 'the frozen deposit still keeps the address out of the casino\'s sweeps');

  // A balance read that fails is put off like the recheck of addresses the issuer froze, without a report.
  const g = await fixture();
  const c = await g.player();
  await g.deposit(c, 20_000_000n);
  await riskHeld(g, c, 30_000_000n, 'frozen');
  await g.step();
  const checked = async () => Number((await g.db.prepare('SELECT checked_at FROM chain_hold_rechecks').get())!.checked_at);
  const first = await checked();
  g.advance(RECHECK_MS);
  g.primary.failures.set('call', 1);
  await g.step();
  assert.equal(await checked(), first, 'not read');
  g.advance(RETRY_MS); await g.step();
  assert.equal(await checked(), g.now, 'read after the wait');
  assert.equal(g.codes('sweep-hold-moved').length, 0);
});

/** The finality row the scanner writes for a deposit credited at the safe block (finality-schema.ts), for a deposit of `player`. */
async function finality(f: Fixture, player: string, state: 'provisional' | 'final' | 'rolled_back' | 'resolved') {
  await f.db.prepare(`INSERT INTO chain_deposit_finality(id,network,account_id,token,contract,address,tx_hash,raw_amount,units,block_number,block_hash,log_index,
      state,next_try_at,created_at,updated_at,final_at,rolled_back_at,resolve_id,resolved_by,resolved_at,resolve_reason)
    SELECT id,network,account_id,token,contract,address,tx_hash,raw_amount,units,block_number,block_hash,log_index,?,?,?,?,?,?,?,?,?,?
    FROM chain_deposits WHERE account_id=?`).run(state, f.now, f.now, f.now, state === 'final' ? f.now : null,
    state === 'rolled_back' || state === 'resolved' ? f.now : null, state === 'resolved' ? randomUUID() : null, state === 'resolved' ? randomUUID() : null,
    state === 'resolved' ? f.now : null, state === 'resolved' ? 'Проверено в обозревателе' : null, player);
}

test('sweeps take only final deposits: money credited at the safe block waits until final, a rolled back transfer never counts', async () => {
  const f = await fixture();
  const [a, b, c, d] = [await f.player(), await f.player(), await f.player(), await f.player()];
  await f.deposit(a, 150_000_000n); await f.deposit(b, 150_000_000n); await f.deposit(c, 150_000_000n, { onChain: false });
  await f.deposit(d, 150_000_000n);
  await finality(f, b, 'provisional'); await finality(f, c, 'rolled_back'); await finality(f, d, 'final');
  await f.step();
  assert.equal(f.chain.accepted.length, 1);
  assert.equal(decodeSweep(f.chain.accepted[0].data).token, USDC);
  assert.deepEqual(new Set(decodeSweep(f.chain.accepted[0].data).salts), new Set([a, d].map(depositSalt)),
    'the provisional deposit of b and the rolled back one of c wait; a final one goes');
  await settle(f);
  // b becomes final: swept on the next decision. c closed by the owner: its money never came, so nothing is left to sweep there.
  await f.db.prepare("UPDATE chain_deposit_finality SET state='final',final_at=? WHERE account_id=?").run(f.now, b);
  await f.db.prepare("UPDATE chain_deposit_finality SET state='resolved',resolve_id=?,resolved_by=?,resolved_at=?,resolve_reason=? WHERE account_id=?")
    .run(randomUUID(), randomUUID(), f.now, 'Проверено в обозревателе', c);
  f.advance(DECIDE_MS); await f.step();
  assert.equal(f.chain.accepted.length, 2);
  assert.deepEqual(decodeSweep(f.chain.accepted[1].data).salts, [depositSalt(b)]);
  await settle(f);
  f.advance(DECIDE_MS); await f.step();
  assert.equal(f.chain.accepted.length, 2, 'the rolled back deposit never makes a sweep');
  assert.deepEqual((await f.status()).networks[0].sweep!.waiting, []);
});
