import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RLP } from '@ethereumjs/rlp';
import { createEVM } from '@ethereumjs/evm';
import { createAccount, createAddressFromString, privateToAddress } from '@ethereumjs/util';
import { PostgresDatabase } from '../../server/database';
import { CryptoError } from '../../server/crypto/config';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import { checksumAddress, depositAddressForAccount, forwarderImplementation, depositAddressForVersion } from '../../server/chain-gateway/address';
import { chainGatewayConfig, type ChainGatewayConfig, type ChainNetwork, type ChainPayoutSettings } from '../../server/chain-gateway/config';
import { ChainDepositStore, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import { addressTopic, ChainRpcError, TRANSFER_TOPIC, type ChainLog, type ChainReader, type ChainRpcErrorReason, type LogFilter } from '../../server/chain-gateway/rpc';
import { createTreasurySigner, SignerFault, SignerUnavailable, type PayoutSigner, type TransactionPayoutSigner } from '../../server/chain-gateway/signer';
import { loadTurnkeyPayoutSigner, probeTransaction } from '../../server/chain-gateway/turnkey';
import { activity, apiKeyPair, FakeTurnkey, keyFileOf, ORG, USER, writeKeyFile } from './turnkey-fixture';
import type { PayoutRpc, SweepFees, SweepReceipt } from '../../server/chain-gateway/sweep-rpc';
import {
  BALANCE_OF_SELECTOR, CIRCLE_BLACKLIST_SELECTOR, GAS_PRICE_ORACLE, L1_FEE_SELECTOR, TRANSFER_SELECTOR, USDT_BLACKLIST_SELECTOR, signingDigest, transactionHash, word,
} from '../../server/chain-gateway/transaction';
import {
  ADVANCE_SCAN_MS, ADVANCE_SCAN_QUERIES, ChainPayouts, CHECKS_PER_STEP, FOREIGN_CHECKS, INLINE_SCAN_QUERIES, MAX_ATTEMPTS, PAYOUT_FACTORY_WAIT_MS, PAYOUT_PAUSE_MS,
  PAYOUT_RETRY_MS, PAYOUT_SLOW_DEPOSIT_MS, PAYOUT_SLOW_MS, PAYOUT_STUCK_ALERT_MS, PLAYER_LOCKED, RECHECK_MS, RISK_TRIES, TURNKEY_PROBE_MS, UNFINAL_SCAN_QUERIES,
  WALLET_WATCH_MS, WALLET_WATCH_QUERIES, payoutUsd,
} from '../../server/chain-gateway/payouts';
import { loadMistTrackKey, payoutDestination, RiskError, SanctionsList, MistTrackScorer, type RiskScorer, type SanctionsLookup } from '../../server/chain-gateway/payout-checks';
import { type OfficialSanctions, SanctionsScreen } from '../../server/chain-gateway/sanctions';
import { tokenUnits } from '../../server/chain-gateway/safe';
import { createChainPayouts } from '../../server/payments/runtime';
import { chainAlertText, chainAttention, chainRollbackText, chainStatusDisabled, CHAIN_ALERT_LEVEL } from '../../src/shared/chainGatewayAdmin';
import { cashierEnglish } from '../../src/i18n/cashierEn';
import { CHAIN_PAYOUT_DEPOSIT_CANCELLED_TEXT, CHAIN_PAYOUT_DEPOSIT_LOST_TEXT, CHAIN_PAYOUT_DEPOSIT_REVIEW_TEXT, CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT, payoutDayUnits } from '../../src/shared/chainPayouts';

// Payouts on a fake chain both fake providers read: token balances and blacklists, a pool with the replacement rule, blocks and finality.
// The ledger, the payout rows and the alerts are real (PostgreSQL); signatures are real (the treasury key-file signer).

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const toBytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const HOUR = 3_600_000, MINUTE = 60_000, START = Date.UTC(2026, 11, 14, 12);
const KEY = Uint8Array.from(Buffer.from('59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d', 'hex'));
const TREASURY = '0x' + hex(privateToAddress(KEY));
const SIGNER = createTreasurySigner(KEY, TREASURY);
const USDC = '0x0000000000000000000000000000000000c0ffee', USDT = '0x0000000000000000000000000000000000000018';
const PLAYER_WALLET = '0x52908400098527886e0f7030069857d2e4169ee7';
const ARTIFACTS = JSON.parse(readFileSync('contracts/crypto-gateway/artifacts.json', 'utf8')) as { contracts: Record<string, { bytecode: string }> };

/** The factory of the build before 17.12.2026 (its sweep open to anyone): payouts refuse it with a cause of its own. */
const LEGACY = JSON.parse(readFileSync('server-tests/chain-gateway/legacy-factory.json', 'utf8')) as { RoyalDepositFactory: { bytecode: string } };

/** The factory as deployed in an EVM; its sweeper (storage, not code) is a test gas payer. `legacy` deploys the old build instead. */
async function deployFactory(treasury: string, legacy = false) {
  const evm = await createEVM(), deployer = '0x1000000000000000000000000000000000000001';
  await evm.stateManager.putAccount(createAddressFromString(deployer), createAccount({ balance: 10n ** 21n }));
  const data = legacy ? LEGACY.RoyalDepositFactory.bytecode + word(treasury)
    : ARTIFACTS.contracts.RoyalDepositFactory.bytecode + word(treasury) + word('0x5eeb000000000000000000000000000000000005');
  const result = await evm.runCall({ caller: createAddressFromString(deployer), data: toBytes(data), gasLimit: 10_000_000n });
  const factory = result.createdAddress!.toString().toLowerCase();
  return { factory, code: '0x' + hex(await evm.stateManager.getCode(createAddressFromString(factory))) };
}
const REAL = await deployFactory(TREASURY), OTHER = await deployFactory('0x7ea5000000000000000000000000000000000008');
const OLD = await deployFactory(TREASURY, true);
const FACTORY = REAL.factory;

const PAYOUT: ChainPayoutSettings = { enabled: true, treasury: TREASURY, minUnits: 1_000_000n, maxUnits: 500_000_000n, playerDailyUnits: 1_000_000_000n,
  casinoDailyUnits: 1_500_000_000n, autoApproveUnits: 100_000_000n, riskReviewScore: 70, risk: 'testnet-skip', txType: 'eip1559',
  maxFeeWei: 1_000_000_000n, minTipWei: 1_000_000n, lowGasWei: 10n ** 15n, symbol: 'ETH' };

const refusal = (reason: ChainRpcErrorReason) => new ChainRpcError('eth_sendRawTransaction failed: provider error -32000', 'invalid', reason);
const unreachable = (method: string) => new ChainRpcError(method + ' failed: provider unreachable', 'transport');

function decodeRaw(raw: string) {
  const bytes = toBytes(raw), typed = bytes[0] === 2;
  const f = RLP.decode(typed ? bytes.slice(1) : bytes) as Uint8Array[];
  const n = (b: Uint8Array) => BigInt('0x' + (hex(b) || '0'));
  return typed
    ? { type: 2, nonce: n(f[1]), tip: n(f[2]), maxFee: n(f[3]), gasLimit: n(f[4]), to: '0x' + hex(f[5]), data: '0x' + hex(f[7]) }
    : { type: 0, nonce: n(f[0]), tip: n(f[1]), maxFee: n(f[1]), gasLimit: n(f[2]), to: '0x' + hex(f[3]), data: '0x' + hex(f[5]) };
}
type Pending = ReturnType<typeof decodeRaw> & { hash: string; raw: string };

/** One chain: tokens with balances and blacklists, the casino wallet's coin, a pool, blocks with finality. */
class FakeChain {
  chainId = 84532; head = 1000n; final = 1000n; baseFee = 10_000_000n; tip = 1_000_000n;
  /** Blocks the final block stays behind the head when finalize() runs (0: every block is final at once). */
  lag = 0n;
  /** The OP Stack L1 data fee of every transaction (0: none); the lowest tip the pools take; the gas of a transfer's estimate. */
  l1Fee = 0n; minTip = 0n; gasEstimate = 50_000n;
  /** The gas of an empty transfer: more than 21 000 where it carries the L1 data cost too (Arbitrum). */
  emptyGas = 21_000n;
  balances = new Map<string, bigint>(); native = new Map<string, bigint>([[TREASURY, 10n ** 17n]]);
  listed = new Set<string>(); paused = new Set<string>(); reverting = new Set<string>();
  factoryCode = REAL.code;
  pool = new Map<string, Pending>(); mined: { block: bigint; nonce: bigint; hash: string; foreign: boolean }[] = [];
  receipts = new Map<string, SweepReceipt>(); sent: string[] = [];
  balance(token: string, address: string) { return this.balances.get(token + '|' + address) ?? 0n; }
  mint(token: string, address: string, raw: bigint) { this.balances.set(token + '|' + address, this.balance(token, address) + raw); }
  nonceOf(tag: 'latest' | 'finalized') { return BigInt(this.mined.filter(m => m.block <= (tag === 'finalized' ? this.final : this.head)).length); }
  blockHash(n: bigint) { return '0x' + n.toString(16).padStart(64, '0'); }
  finalize() { this.final = this.head - this.lag; }
  accept(raw: string, hash: string) {
    const tx = decodeRaw(raw);
    if ([...this.pool.values()].some(p => p.hash === hash) || this.receipts.has(hash)) throw refusal('known');
    if (tx.nonce < this.nonceOf('latest')) throw refusal('nonce-low');
    const held = [...this.pool.values()].find(p => p.nonce === tx.nonce);
    if (held && (tx.maxFee * 10n < held.maxFee * 11n || tx.tip * 10n < held.tip * 11n)) throw refusal('underpriced');
    if (tx.tip < this.minTip) throw refusal('underpriced');
    if (tx.data === '0x' && tx.gasLimit < this.emptyGas) throw refusal('rejected');
    if ((this.native.get(TREASURY) ?? 0n) < tx.gasLimit * tx.maxFee + this.l1Fee) throw refusal('funds');
    this.pool.set(String(tx.nonce), { ...tx, hash, raw });
    this.sent.push(raw);
  }
  /** One block: the pooled transaction with the next nonce, if its price covers the base fee. */
  mine() {
    const block = ++this.head, tx = this.pool.get(String(this.nonceOf('latest')));
    if (!tx || tx.maxFee < this.baseFee) return null;
    this.pool.delete(String(tx.nonce));
    const price = tx.type === 2 ? (tx.maxFee < this.baseFee + tx.tip ? tx.maxFee : this.baseFee + tx.tip) : tx.maxFee;
    // A transfer of the casino wallet to itself without data cancels a stuck payout: no token moves.
    const cancel = tx.data === '0x';
    if (cancel) assert.equal(tx.to, TREASURY);
    else assert.equal(tx.data.slice(0, 10), TRANSFER_SELECTOR);
    const to = '0x' + tx.data.slice(34, 74), amount = cancel ? 0n : BigInt('0x' + tx.data.slice(74, 138));
    const ok = cancel || (!this.reverting.has(tx.to) && !this.listed.has(tx.to + '|' + to) && this.balance(tx.to, TREASURY) >= amount);
    if (ok && !cancel) { this.balances.set(tx.to + '|' + TREASURY, this.balance(tx.to, TREASURY) - amount); this.mint(tx.to, to, amount); }
    const gasUsed = cancel ? this.emptyGas : 50_000n;
    this.native.set(TREASURY, (this.native.get(TREASURY) ?? 0n) - gasUsed * price - this.l1Fee);
    const logs: ChainLog[] = ok && !cancel ? [{ address: tx.to, topics: [TRANSFER_TOPIC, addressTopic(TREASURY), addressTopic(to)], data: '0x' + word(amount),
      blockNumber: block, blockHash: this.blockHash(block), transactionHash: tx.hash, logIndex: 0, removed: false }] : [];
    this.receipts.set(tx.hash, { status: ok, blockNumber: block, blockHash: this.blockHash(block), transactionHash: tx.hash, from: TREASURY, to: tx.to,
      gasUsed, effectiveGasPrice: price, l1Fee: this.l1Fee || null, firstLogIndex: logs.length ? 0 : -1, logs });
    this.mined.push({ block, nonce: tx.nonce, hash: tx.hash, foreign: false });
    return tx.hash;
  }
  /**
   * A transaction of the casino wallet that is not ours takes the next nonce (a leaked key, or a payout the restored database forgot).
   * With `transfer` it moves tokens like a payout and its receipt carries the Transfer log.
   */
  mineForeign(transfer?: { token: string; to: string; raw: bigint }) {
    const block = ++this.head, nonce = this.nonceOf('latest');
    const hash = '0x' + 'f'.repeat(56) + nonce.toString(16).padStart(8, '0');
    this.pool.delete(String(nonce));
    this.mined.push({ block, nonce, hash, foreign: true });
    if (transfer) {
      this.balances.set(transfer.token + '|' + TREASURY, this.balance(transfer.token, TREASURY) - transfer.raw);
      this.mint(transfer.token, transfer.to, transfer.raw);
      const logs: ChainLog[] = [{ address: transfer.token, topics: [TRANSFER_TOPIC, addressTopic(TREASURY), addressTopic(transfer.to)], data: '0x' + word(transfer.raw),
        blockNumber: block, blockHash: this.blockHash(block), transactionHash: hash, logIndex: 0, removed: false }];
      this.receipts.set(hash, { status: true, blockNumber: block, blockHash: this.blockHash(block), transactionHash: hash, from: TREASURY, to: transfer.token,
        gasUsed: 50_000n, effectiveGasPrice: this.baseFee, l1Fee: null, firstLogIndex: 0, logs });
    }
    return hash;
  }
}

/** A provider of the fake chain; each method can be made to fail. */
class FakeRpc implements PayoutRpc {
  failing = new Set<string>(); refuse: ChainRpcError[] = []; calls: string[] = []; blacklistAnswer: string | null = null;
  constructor(private chain: FakeChain) {}
  private check(method: string) { this.calls.push(method); if (this.failing.has(method)) throw unreachable(method); }
  async chainId() { this.check('chainId'); return this.chain.chainId; }
  async finalized() { this.check('finalized'); return { number: this.chain.final, hash: this.chain.blockHash(this.chain.final) }; }
  async code(address: string) { this.check('code'); return address === FACTORY ? this.chain.factoryCode : '0x'; }
  async call(to: string, data: string) {
    this.check('call');
    const selector = data.slice(0, 10), subject = '0x' + data.slice(34, 74);
    if (selector === BALANCE_OF_SELECTOR) return '0x' + word(this.chain.balance(to, subject));
    if (to === GAS_PRICE_ORACLE && selector === L1_FEE_SELECTOR) return '0x' + word(this.chain.l1Fee);
    if (selector === USDT_BLACKLIST_SELECTOR || selector === CIRCLE_BLACKLIST_SELECTOR) {
      this.check('blacklist');
      // USDT answers isBlackListed only, USDC isBlacklisted only, like the real contracts.
      if ((to === USDT) !== (selector === USDT_BLACKLIST_SELECTOR)) throw new ChainRpcError('eth_call failed: execution reverted', 'invalid', 'reverted');
      return this.blacklistAnswer ?? '0x' + word(this.chain.listed.has(to + '|' + subject) ? 1n : 0n);
    }
    throw new Error('unexpected call ' + selector);
  }
  async fees(type: 'eip1559' | 'legacy'): Promise<SweepFees> {
    this.check('fees');
    return type === 'legacy' ? { nextBase: null, tip: null, gasPrice: this.chain.baseFee + this.chain.tip } : { nextBase: this.chain.baseFee, tip: this.chain.tip, gasPrice: null };
  }
  async nonce(address: string, tag: 'latest' | 'finalized') { this.check('nonce'); assert.equal(address, TREASURY); return this.chain.nonceOf(tag); }
  async balance(address: string) { this.check('balance'); return this.chain.native.get(address) ?? 0n; }
  async estimateGas(from: string, to: string, data: string) {
    this.check('estimateGas');
    assert.equal(from, TREASURY);
    if (data === '0x') { assert.equal(to, TREASURY); return this.chain.emptyGas; }
    const amount = BigInt('0x' + data.slice(74, 138));
    if (this.chain.paused.has(to) || this.chain.balance(to, TREASURY) < amount) throw new ChainRpcError('eth_estimateGas failed: execution reverted', 'invalid', 'reverted');
    return this.chain.gasEstimate;
  }
  async send(raw: string, hash: string) {
    this.check('send');
    assert.equal(transactionHash(raw), hash);
    const scripted = this.refuse.shift();
    if (scripted) throw scripted;
    this.chain.accept(raw, hash);
    return 'accepted' as const;
  }
  async transaction(hash: string) { this.check('transaction'); return [...this.chain.pool.values()].some(p => p.hash === hash) || this.chain.receipts.has(hash); }
  async blockNumber() { this.check('blockNumber'); return this.chain.head; }
  /** eth_getLogs over the Transfer logs of every receipt in the range, filtered like a node: contracts, then senders and recipients. */
  async transfers(filter: LogFilter) {
    // Without recipients it is the look at the casino wallet (WALLET_WATCH_MS), counted apart from the searches for a payout.
    this.check(filter.recipients.length ? 'transfers' : 'outgoing');
    assert.ok(filter.toBlock - filter.fromBlock < 500n, 'within maxBlockRange');
    const topic = (list: string[] | undefined, value: string) => !list?.length || list.map(addressTopic).includes(value);
    return [...this.chain.receipts.values()].filter(r => r.blockNumber >= filter.fromBlock && r.blockNumber <= filter.toBlock && r.blockNumber <= this.chain.head)
      .flatMap(r => r.logs).filter(l => filter.contracts.includes(l.address) && l.topics[0] === TRANSFER_TOPIC && topic(filter.senders, l.topics[1])
        && topic(filter.recipients, l.topics[2]));
  }
  async receipt(hash: string, contract: string, _maxLogs: number, topics?: string[]) {
    this.check('receipt');
    const receipt = this.chain.receipts.get(hash);
    if (!receipt || receipt.blockNumber > this.chain.head) return null;
    return { ...receipt, logs: receipt.logs.filter(l => l.address === contract && (!topics || topics.includes(l.topics[0]))) };
  }
}

const databases: PostgresDatabase[] = [];
afterEach(async () => { for (const db of databases.splice(0)) { await db.dropSchema().catch(() => {}); await db.close(); } });
const directory = mkdtempSync(join(tmpdir(), 'royal-payouts-'));
after(() => rmSync(directory, { recursive: true, force: true }));

interface Options { payout?: Partial<ChainPayoutSettings>; risk?: RiskScorer | null; sanctions?: string; official?: OfficialSanctions; signer?: PayoutSigner | null; chainId?: number; id?: string }
/** A hold on the player's wallet, as the removed providers left them: whoever writes the row, no payout goes out by itself. */
const hold = (f: { db: PostgresDatabase; now: number }, player: string) => f.db.prepare("INSERT INTO crypto_wallet_holds(account_id,operation_id,reason,created_at) VALUES (?,?,'telegram-stars-refund',?)").run(player, randomUUID(), f.now);
async function fixture(o: Options = {}) {
  const db = new PostgresDatabase(':memory:');
  databases.push(db);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  let clock = START, deposits = 0;
  const wallet = new CryptoStore(db, outbox.ready, () => clock,
    change => outbox.record(change), true);
  const network: ChainNetwork = { id: o.id ?? 'base-sepolia', name: 'Base Sepolia', chainId: o.chainId ?? 84532, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500,
    lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD', blacklist: 'circle' },
      { symbol: 'USDT', contract: USDT, decimals: 18, currency: 'USD', blacklist: 'usdt' }],
    primaryRpc: 'https://a.example/key', secondaryRpc: 'https://b.example/key', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
    depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 }, payout: { ...PAYOUT, ...o.payout } };
  // The automatic branch is opt-in. Tests of the default mode remove this fixture flag.
  const config: ChainGatewayConfig = { enabled: true, autoApproveEnabled: true, minDepositUnits: 1_000_000n, networks: [network], playerDailyWithdrawals: 1 };
  const refuse = new Proxy({}, { get: () => () => { throw new Error('payouts never read through the scanner'); } }) as ChainReader;
  const alerts: ChainAlertInput[] = [], lines: string[] = [];
  const store = new ChainDepositStore(wallet, config, () => ({ primary: refuse, secondary: refuse }), () => clock, () => {});
  const report = store.report.bind(store);
  store.report = (alert, message, gated) => { alerts.push(alert); report(alert, message, gated); };
  await store.ready;
  const chain = new FakeChain(), primary = new FakeRpc(chain), secondary = new FakeRpc(chain);
  chain.chainId = network.chainId;
  chain.mint(USDC, TREASURY, 10_000_000_000n); chain.mint(USDT, TREASURY, 10_000n * 10n ** 18n);
  const own = new SanctionsList(o.sanctions, () => clock), sanctions: SanctionsLookup = o.official ? new SanctionsScreen(own, o.official) : own;
  const f = {
    db, wallet, store, network, config, chain, primary, secondary, alerts, lines, sanctions,
    get now() { return clock; },
    advance(ms: number) { clock += ms; },
    make() { return new ChainPayouts(store, wallet, config, () => ({ primary, secondary }), o.signer === undefined ? SIGNER : o.signer,
      { sanctions, risk: o.risk ?? null }, () => clock, line => lines.push(line)); },
    payouts: undefined as unknown as ChainPayouts,
    restart() { f.payouts = f.make(); },
    /** A player with a credited deposit of `units`. */
    async player(units = 1_000_000_000n) {
      const id = randomUUID();
      await db.prepare('INSERT INTO accounts VALUES (?)').run(id);
      const key = `base-sepolia:0x${(++deposits).toString(16).padStart(64, '0')}:0`;
      await wallet.creditChainDeposit(id, randomUUID(), key, String(units), { currency: 'usdc' }, async () => {});
      return id;
    },
    request: (player: string, units: bigint | string, o: { id?: string; token?: 'USDC' | 'USDT'; address?: string } = {}) =>
      f.payouts.create(player, { id: o.id ?? randomUUID(), network: network.id, token: o.token ?? 'USDC', address: o.address ?? PLAYER_WALLET, amountUnits: String(units) }),
    step: () => f.payouts.step(),
    /** Steps two minutes apart, each followed by a block that becomes final at once. */
    async drive(rounds = 6) { for (let i = 0; i < rounds; i++) { f.advance(2 * MINUTE); await f.step(); f.chain.mine(); f.chain.finalize(); } },
    row: async (id: string) => (await db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!,
    operation: async (id: string) => (await db.prepare('SELECT * FROM crypto_operations WHERE id=?').get(id))!,
    balance: async (player: string) => {
      const row = (await db.prepare('SELECT balance_units,reserved_units FROM crypto_wallets WHERE account_id=?').get(player))!;
      return { available: BigInt(row.balance_units), reserved: BigInt(row.reserved_units) };
    },
    txs: (id: string) => db.prepare('SELECT * FROM chain_payout_txs WHERE payout_id=? ORDER BY attempt').all(id),
    codes: (code: string) => alerts.filter(a => a.code === code),
    async audit() { assert.deepEqual(await wallet.audit(), { ok: true, mismatches: 0 }); },
  };
  f.payouts = f.make();
  return f;
}
// Simulate older queues and exercise amount, nonce and recovery rules independently of the single-payment cap.
async function multiPayoutFixture(o: Options = {}) {
  const f = await fixture(o);
  f.config.playerDailyWithdrawals = 10;
  return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const rejects = async (run: Promise<unknown>, status: number, text?: RegExp) => {
  await assert.rejects(run, (error: Error & { status?: number }) => {
    assert.equal(error.status, status, error.message);
    if (text) assert.match(error.message, text);
    assert.ok(!error.message.includes('\u2014'), 'no long dash');
    return true;
  });
};
async function paid(f: Fixture, id: string) {
  await f.drive();
  assert.equal((await f.row(id)).state, 'paid');
}

test('a payout below the automatic limit: reserve, checks, automatic approval, signing, finality, then the reserve goes to the casino', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 40_000_000n);
  assert.equal(view.state, 'checking');
  assert.equal(view.cancellable, true);
  assert.deepEqual(await f.balance(player), { available: 260_000_000n, reserved: 40_000_000n });
  assert.equal((await f.operation(view.id)).state, 'checking');

  f.advance(MINUTE);
  await f.step();
  let row = await f.row(view.id);
  assert.equal(row.state, 'sending', 'clean checks are approved and signed in the same step');
  assert.equal(row.approval, 'auto');
  assert.deepEqual(JSON.parse(row.checks), { blacklist: 'clean', sanctions: 'skipped', risk: 'skipped', checkedAt: f.now });
  const [attempt] = await f.txs(view.id);
  assert.equal(f.chain.sent.length, 1);
  assert.equal(f.chain.sent[0], attempt.raw, 'only saved bytes are sent');
  const tx = decodeRaw(String(attempt.raw));
  assert.equal(tx.to, USDC);
  assert.equal(tx.data, TRANSFER_SELECTOR + word(PLAYER_WALLET) + word(40_000_000n));
  assert.equal((await f.payouts.player(player)).payouts[0].state, 'sending');
  assert.equal((await f.payouts.player(player)).payouts[0].cancellable, false);

  f.chain.mine();
  f.advance(MINUTE);
  await f.step();
  row = await f.row(view.id);
  assert.equal(row.state, 'sent');
  assert.equal(row.seen_hash, attempt.hash);
  assert.equal(JSON.parse(String((await f.operation(view.id)).detail)).txHash, attempt.hash, 'the wallet history shows the transaction hash');
  assert.deepEqual(await f.balance(player), { available: 260_000_000n, reserved: 40_000_000n }, 'nothing is final before finality on both');

  f.chain.finalize();
  f.advance(MINUTE);
  await f.step();
  row = await f.row(view.id);
  assert.equal(row.state, 'paid');
  assert.deepEqual(await f.balance(player), { available: 260_000_000n, reserved: 0n });
  assert.equal((await f.operation(view.id)).state, 'finished');
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 40_000_000n);
  const viewed = (await f.payouts.player(player)).payouts[0];
  assert.equal(viewed.state, 'done');
  assert.equal(viewed.txHash, attempt.hash);
  assert.equal(viewed.address, checksumAddress(PLAYER_WALLET));
  assert.equal((await f.db.prepare('SELECT next_nonce FROM chain_payout_networks').get())!.next_nonce, 1);
  await f.audit();
  for (const line of f.lines) assert.ok(!line.includes(String(attempt.raw)) && !line.includes('a.example'), 'console lines carry no bytes or providers');
});

test('an 18-decimal token pays the ledger amount 1:1 in coin units, and the same request id twice reserves once', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n), id = randomUUID();
  const first = await f.request(player, 12_345_678n, { id, token: 'USDT' });
  const again = await f.request(player, 12_345_678n, { id, token: 'USDT' });
  assert.deepEqual(again, first);
  assert.deepEqual(await f.balance(player), { available: 300_000_000n - 12_345_678n, reserved: 12_345_678n });
  assert.equal((await f.row(id)).raw_amount, '12345678000000000000');
  assert.equal(tokenUnits(12_345_678n, 18), 12_345_678n * 10n ** 12n);
  await rejects(f.request(player, 1_000_000n, { id, token: 'USDT' }), 409, /другого вывода/);
  await rejects(f.request(player, 12_345_678n, { id, token: 'USDC' }), 409);
  await paid(f, id);
  assert.equal(f.chain.balance(USDT, PLAYER_WALLET), 12_345_678n * 10n ** 12n);
  assert.equal(JSON.parse(String((await f.operation(id)).detail)).payAmount, '12.345678');
  // The request answers the same also after the payout ended.
  assert.equal((await f.request(player, 12_345_678n, { id, token: 'USDT' })).state, 'done');
  await f.audit();
});

test('above the automatic limit the payout waits for the owner, who approves it; a repeated command answers as done', async () => {
  const f = await fixture();
  const player = await f.player(500_000_000n);
  const view = await f.request(player, 150_000_000n);
  await f.step();
  const row = await f.row(view.id);
  assert.equal(row.state, 'approval');
  assert.deepEqual(JSON.parse(row.review), ['amount']);
  assert.equal(f.codes('payout-approval').length, 1);
  assert.equal(f.chain.sent.length, 0);
  assert.equal((await f.payouts.player(player)).payouts[0].state, 'approval');
  const status = (await f.payouts.decorate({ enabled: true, generatedAt: 0, day: '', resetAt: 0, networks: [], reviews: [], reviewTotal: 0, alerts: [], unsavedAlerts: 0 })).payouts!;
  assert.equal(status.approvals.length, 1);
  assert.equal(status.approvals[0].checks.blacklist, 'clean');
  assert.equal(status.networks[0].queue.approval, 1);
  assert.ok(chainAttention({ enabled: true, generatedAt: 0, day: '', resetAt: 0, networks: [], reviews: [], reviewTotal: 0, alerts: [], unsavedAlerts: 0, payouts: status }, f.now)
    .some(i => i.text.includes('ждут твоего решения')));

  const owner = randomUUID(), command = { commandId: randomUUID(), payoutId: view.id, playerId: player, reason: 'Игрок известен, сумма проверена' };
  await rejects(f.payouts.decide(owner, 'approve', { ...command, playerId: randomUUID() }), 404);
  const decided = await f.payouts.decide(owner, 'approve', command);
  assert.equal(decided.replayed, false);
  assert.equal(decided.payout.state, 'queued');
  assert.equal((await f.payouts.decide(owner, 'approve', command)).replayed, true);
  await rejects(f.payouts.decide(owner, 'approve', { ...command, reason: 'Другая причина решения' }), 409);
  await rejects(f.payouts.decide(owner, 'approve', { ...command, commandId: randomUUID() }), 409, /уже обработан/);
  await paid(f, view.id);
  assert.equal((await f.row(view.id)).approval, 'owner');
  await f.audit();
});

test('the owner rejects a payout before signing: the money returns; a signed payout cannot be rejected', async () => {
  const f = await fixture();
  const player = await f.player(500_000_000n);
  const big = await f.request(player, 150_000_000n);
  await f.step();
  const owner = randomUUID();
  const result = await f.payouts.decide(owner, 'reject', { commandId: randomUUID(), payoutId: big.id, playerId: player, reason: 'Адрес вызывает сомнения' });
  assert.equal(result.payout.state, 'rejected');
  assert.equal(result.payout.endReason, 'owner');
  assert.deepEqual(await f.balance(player), { available: 500_000_000n, reserved: 0n });
  assert.equal((await f.operation(big.id)).state, 'refunded');
  assert.equal((await f.payouts.player(player)).payouts[0].text, 'Вывод отклонён, деньги вернулись на баланс.');

  const small = await f.request(player, 10_000_000n);
  await f.step();
  assert.equal((await f.row(small.id)).state, 'sending');
  await rejects(f.payouts.decide(owner, 'reject', { commandId: randomUUID(), payoutId: small.id, playerId: player, reason: 'Слишком поздно отклонять' }), 409);
  await f.audit();
});

test('the player cancels while checking, waiting for the owner or queued, never once signing has started', async () => {
  const f = await fixture();
  const player = await f.player(900_000_000n);
  const checking = await f.request(player, 5_000_000n);
  const cancelled = await f.payouts.cancel(player, checking.id);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.text, 'Вывод отменён, деньги вернулись на баланс.');
  assert.deepEqual(await f.payouts.cancel(player, checking.id), cancelled, 'a repeated cancel answers the same');

  const waiting = await f.request(player, 200_000_000n);
  await f.step();
  assert.equal((await f.row(waiting.id)).state, 'approval');
  assert.equal((await f.payouts.cancel(player, waiting.id)).state, 'cancelled');

  // Queued: approved but the casino wallet lacks the tokens, so it waits unsigned.
  f.chain.balances.set(USDC + '|' + TREASURY, 1_000_000n);
  const queued = await f.request(player, 20_000_000n);
  f.advance(MINUTE);
  await f.step();
  assert.equal((await f.row(queued.id)).state, 'queued');
  assert.equal((await f.payouts.player(player)).payouts.find(p => p.id === queued.id)!.state, 'processing');
  assert.equal((await f.payouts.cancel(player, queued.id)).state, 'cancelled');

  f.chain.mint(USDC, TREASURY, 1_000_000_000n);
  const sending = await f.request(player, 20_000_000n);
  f.advance(10 * MINUTE);
  await f.step();
  assert.equal((await f.row(sending.id)).state, 'sending');
  await rejects(f.payouts.cancel(player, sending.id), 409, /отменить его нельзя/);
  await rejects(f.payouts.cancel(randomUUID(), sending.id), 404);
  assert.deepEqual(await f.balance(player), { available: 880_000_000n, reserved: 20_000_000n });
  await f.audit();
});

test('every limit: minimum, maximum, the player and the casino in 24 hours, the balance, open payouts and requests per day', async () => {
  const f = await multiPayoutFixture();
  const a = await f.player(2_000_000_000n), b = await f.player(2_000_000_000n);
  await rejects(f.request(a, 999_999n), 400, /Минимальная сумма вывода 1,00 USD/);
  await rejects(f.request(a, 500_000_001n), 400, /Максимальная сумма одного вывода 500,00 USD/);
  await f.request(a, 500_000_000n);
  await f.request(a, 400_000_000n);
  await rejects(f.request(a, 100_000_001n), 409, /суточный лимит вывода в этой сети. Сейчас можно вывести до 100,00 USD/);
  await f.request(a, 100_000_000n);
  await rejects(f.request(a, 1_000_000n), 409, /три незавершённых вывода/);
  await f.request(b, 500_000_000n);
  await rejects(f.request(b, 1_000_000n), 409, /лимит выводов в этой сети исчерпан/);
  // Money that came back does not count: a cancel frees the casino's room.
  const view = await f.payouts.player(b);
  assert.equal(view.networks[0].leftUnits, '0');
  const open = (await f.db.prepare('SELECT id FROM chain_payouts WHERE account_id=? ORDER BY created_at').all(a)).map(r => String(r.id));
  await f.payouts.cancel(a, open[2]);
  await f.request(b, 100_000_000n);
  // A rolling 24 hours: a day later the room is back.
  f.advance(24 * HOUR + 1);
  const c = await f.player(5_000_000n);
  await rejects(f.request(c, 6_000_000n), 409, /Недостаточно денег/);
  const d = await f.player(100_000_000n);
  for (let i = 0; i < 10; i++) { const p = await f.request(d, 1_000_000n); await f.payouts.cancel(d, p.id); }
  await rejects(f.request(d, 1_000_000n), 429, /Слишком много заявок/);
  await f.audit();
});

test('addresses: a wrong checksum, a bad format and the gateway\'s own addresses are refused before any money moves', async () => {
  const f = await fixture();
  const player = await f.player(100_000_000n);
  // The EIP-55 example address: one letter in the wrong case breaks the checksum.
  const mixed = checksumAddress(PLAYER_WALLET), broken = mixed.replace('E0F', 'e0F');
  assert.equal(mixed, '0x52908400098527886E0F7030069857D2E4169EE7');
  assert.deepEqual(payoutDestination(mixed), { address: PLAYER_WALLET });
  assert.deepEqual(payoutDestination(PLAYER_WALLET.toUpperCase().replace('0X', '0x')), { address: PLAYER_WALLET });
  assert.deepEqual(payoutDestination(broken), { fault: 'checksum' });
  await rejects(f.request(player, 2_000_000n, { address: broken }), 400, /контрольная сумма/);
  await rejects(f.request(player, 2_000_000n, { address: '0x1234' }), 400, /40 символов/);
  const deposit = depositAddressForAccount(FACTORY, player);
  await f.db.prepare('INSERT INTO chain_addresses(network,account_id,address,created_at) VALUES (?,?,?,?)').run('base-sepolia', player, deposit, f.now);
  for (const address of ['0x' + '0'.repeat(40), FACTORY, TREASURY, USDC, USDT, forwarderImplementation(FACTORY), deposit]) {
    await rejects(f.request(player, 2_000_000n, { address }), 400, /нельзя/);
  }
  assert.deepEqual(await f.balance(player), { available: 100_000_000n, reserved: 0n });
});

test('every deposit address of every version is refused: the requester\'s old, current and next one, and another player\'s old one', async () => {
  const f = await fixture();
  const player = await f.player(100_000_000n), other = await f.player(1_000_000n);
  const address = (account: string, version: number) => depositAddressForVersion(FACTORY, account, version);
  // As after a freeze: version 0 retired by it, version 1 current.
  const give = async (account: string) => {
    await f.db.prepare(`INSERT INTO chain_addresses(network,account_id,address,version,created_at,retired_at,retired_by) VALUES (?,?,?,0,?,?,?)`)
      .run('base-sepolia', account, address(account, 0), f.now, f.now, `base-sepolia:0x${'1'.repeat(64)}:0`);
    await f.db.prepare('INSERT INTO chain_addresses(network,account_id,address,version,created_at) VALUES (?,?,?,1,?)').run('base-sepolia', account, address(account, 1), f.now);
  };
  await give(player); await give(other);
  for (const target of [address(player, 0), address(player, 1), address(player, 2), address(other, 0), address(other, 1)]) {
    await rejects(f.request(player, 2_000_000n, { address: checksumAddress(target) }), 400, /нельзя/);
  }
  // Another player's version the gateway never gave out is an ordinary address.
  const view = await f.request(player, 2_000_000n, { address: checksumAddress(address(other, 2)) });
  assert.equal(view.units, '2000000');
  assert.deepEqual(await f.balance(player), { available: 98_000_000n, reserved: 2_000_000n });
  // Versions are numbered per account across networks: after freezes on another network the next version here follows the highest there.
  await f.db.prepare('INSERT INTO chain_addresses(network,account_id,address,version,created_at) VALUES (?,?,?,3,?)').run('polygon-amoy', player, address(player, 3), f.now);
  await rejects(f.request(player, 2_000_000n, { address: checksumAddress(address(player, 4)) }), 400, /нельзя/);
  assert.deepEqual(await f.balance(player), { available: 98_000_000n, reserved: 2_000_000n });
});

test('check 1: an address on the issuer blacklist is rejected and the money returns; a failed or split answer never passes', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  f.chain.listed.add(USDC + '|' + PLAYER_WALLET);
  const listed = await f.request(player, 10_000_000n);
  await f.step();
  const row = await f.row(listed.id);
  assert.equal(row.state, 'rejected');
  assert.equal(row.end_reason, 'check-blacklist');
  assert.equal(JSON.parse(row.checks).blacklist, 'listed');
  assert.deepEqual(await f.balance(player), { available: 300_000_000n, reserved: 0n });
  assert.equal(f.codes('payout-hit').length, 1);
  assert.equal(chainAlertText({ id: 1, day: '', network: 'base-sepolia', key: '', code: 'payout-hit', params: f.codes('payout-hit')[0].params!, firstAt: 0, lastAt: 0, repeats: 1 },
    'Base Sepolia', u => (Number(u) / 1e6).toFixed(2)).title, `Сеть Base Sepolia: вывод ${listed.id.slice(0, 8)} на 10.00 USDC отклонён, адрес в чёрном списке эмитента монеты.`);
  f.chain.listed.clear();

  // One provider unreachable: asked again later, never passed.
  f.secondary.failing.add('blacklist');
  const unsure = await f.request(player, 10_000_000n);
  for (let i = 0; i < 6; i++) { f.advance(31 * MINUTE); await f.step(); }
  assert.equal((await f.row(unsure.id)).state, 'checking');
  assert.equal(JSON.parse((await f.row(unsure.id)).checks).blacklist, 'failed');
  assert.equal(f.codes('payout-check').length, 1, 'the owner hears after five failures');
  f.secondary.failing.clear();
  // The providers disagree: also asked again.
  f.secondary.blacklistAnswer = '0x' + word(1n);
  f.advance(31 * MINUTE); await f.step();
  assert.equal((await f.row(unsure.id)).state, 'checking');
  f.secondary.blacklistAnswer = null;
  f.advance(31 * MINUTE); await f.step();
  assert.equal((await f.row(unsure.id)).state, 'sending');
  await f.audit();
});

test('check 2: an address on the sanctions list is rejected; a broken list makes payouts wait', async () => {
  const path = join(directory, 'sanctions-' + randomUUID());
  writeFileSync(path, '# OFAC SDN digital currency addresses\n\n' + PLAYER_WALLET + '  # listed\n0x' + 'ab'.repeat(20) + '\n');
  const f = await fixture({ sanctions: path });
  assert.deepEqual(f.sanctions.status(), { configured: true, count: 2, fileAt: f.sanctions.status().fileAt, loadedAt: f.now, error: null });
  const player = await f.player(300_000_000n);
  const hit = await f.request(player, 10_000_000n);
  await f.step();
  assert.equal((await f.row(hit.id)).state, 'rejected');
  assert.equal((await f.row(hit.id)).end_reason, 'check-sanctions');
  assert.equal(f.codes('payout-hit')[0].params!.check, 'sanctions');
  assert.equal(f.chain.sent.length, 0);

  writeFileSync(path, '0x' + 'ab'.repeat(20) + '\nnot an address\n');
  f.advance(2 * MINUTE);
  const status = f.sanctions.status();
  assert.equal(status.count, null);
  assert.match(status.error!, /line 2/);
  const waits = await f.request(player, 10_000_000n);
  await f.step();
  assert.equal((await f.row(waits.id)).state, 'checking');
  assert.equal(JSON.parse((await f.row(waits.id)).checks).sanctions, 'failed');
  writeFileSync(path, '0x' + 'ab'.repeat(20) + '\n');
  f.advance(2 * MINUTE);
  await f.step();
  assert.equal((await f.row(waits.id)).state, 'sending');
  await f.audit();
});

test('check 3: a high risk score and a risk service that keeps failing send the payout to the owner, never reject it', async () => {
  let score = 80, failing = false;
  const scorer: RiskScorer = { async score() { if (failing) throw new RiskError('ExceededRateLimit'); return { score, level: 'High' }; } };
  const f = await multiPayoutFixture({ payout: { risk: 'misttrack' }, risk: scorer });
  const player = await f.player(300_000_000n);
  const risky = await f.request(player, 10_000_000n);
  await f.step();
  let row = await f.row(risky.id);
  assert.equal(row.state, 'approval');
  assert.deepEqual(JSON.parse(row.review), ['risk']);
  assert.deepEqual(JSON.parse(row.checks).risk, { score: 80, level: 'High' });

  score = 10; failing = true;
  const unknown = await f.request(player, 10_000_000n);
  for (let i = 0; i < RISK_TRIES; i++) { f.advance(5 * MINUTE); await f.step(); }
  row = await f.row(unknown.id);
  assert.equal(row.state, 'approval');
  assert.deepEqual(JSON.parse(row.review), ['risk-failed']);
  assert.equal(JSON.parse(row.checks).riskError, 'ExceededRateLimit');
  assert.equal(f.codes('payout-risk').length, 1);
  failing = false;
  const clean = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(clean.id)).state, 'sending');
  await f.audit();
});

test('the MistTrack key travels only in the request URL and never in an error', async () => {
  const key = 'secret_KEY_123456';
  const urls: string[] = [];
  const network = { id: 'base-sepolia' } as ChainNetwork;
  const ok = new MistTrackScorer(key, (async (url: string) => { urls.push(url); return new Response(JSON.stringify({ success: true, msg: '', data: { score: 42, risk_level: 'Moderate' } })); }) as unknown as typeof fetch);
  assert.deepEqual(await ok.score(network, 'USDC', checksumAddress(PLAYER_WALLET)), { score: 42, level: 'Moderate' });
  assert.equal(urls[0], `https://openapi.misttrack.io/v3/risk_score?coin=USDC-Base&address=${checksumAddress(PLAYER_WALLET)}&api_key=${key}`);
  const cases: [typeof fetch, string][] = [
    [(async (url: string) => { throw new TypeError('fetch failed for ' + url); }) as unknown as typeof fetch, 'unreachable'],
    [(async () => new Response(JSON.stringify({ success: false, msg: 'InvalidApiKey' }))) as unknown as typeof fetch, 'InvalidApiKey'],
    [(async () => new Response(JSON.stringify({ success: false, msg: 'see ' + key }))) as unknown as typeof fetch, 'refused'],
    [(async () => new Response(JSON.stringify({ success: true, data: { score: 101 } }))) as unknown as typeof fetch, 'invalid'],
    [(async () => new Response('not json')) as unknown as typeof fetch, 'unreachable'],
  ];
  for (const [fetcher, code] of cases) {
    await assert.rejects(new MistTrackScorer(key, fetcher).score(network, 'USDT', PLAYER_WALLET), (error: Error) => {
      assert.ok(error instanceof RiskError && error.code === code, code);
      assert.ok(!(error.message + error.stack).includes(key), 'the key is not in the error');
      return true;
    });
  }
  assert.equal(JSON.stringify({ scorer: ok }), '{"scorer":"[misttrack]"}');
  // The key file: owner-only, one token; errors name the variable, never the key or the path.
  const file = (content: string, mode = 0o400) => {
    const path = join(directory, 'misttrack-' + randomUUID());
    writeFileSync(path, content, { mode: 0o600 }); chmodSync(path, mode);
    return path;
  };
  assert.equal(loadMistTrackKey(file(key + '\n')), key);
  for (const [content, mode, text] of [[key, 0o644, 'MISTTRACK_API_KEY_FILE must be readable by the service only'], ['short', 0o400, 'Invalid MISTTRACK_API_KEY_FILE'],
    [key + ' ' + key, 0o400, 'Invalid MISTTRACK_API_KEY_FILE']] as const) {
    assert.throws(() => loadMistTrackKey(file(content, mode)), (error: Error) => error.message === text && !(error.message + error.stack).includes(key));
  }
  assert.throws(() => loadMistTrackKey(join(directory, 'missing')), { message: 'MISTTRACK_API_KEY_FILE not found' });
});

test('the casino wallet short of tokens: the payout waits in processing and the owner hears; it goes once the wallet is topped up', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  f.chain.balances.set(USDC + '|' + TREASURY, 5_000_000n);
  const view = await f.request(player, 50_000_000n);
  for (let i = 0; i < 4; i++) { f.advance(10 * MINUTE); await f.step(); }
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.equal((await f.payouts.player(player)).payouts[0].state, 'processing');
  assert.equal(f.chain.sent.length, 0);
  assert.ok(f.codes('payout-tokens').length >= 1);
  assert.deepEqual(await f.balance(player), { available: 250_000_000n, reserved: 50_000_000n }, 'never refunded automatically');
  const status = (await f.payouts.decorate({ enabled: true, generatedAt: 0, day: '', resetAt: 0, networks: [], reviews: [], reviewTotal: 0, alerts: [], unsavedAlerts: 0 })).payouts!;
  assert.equal(status.networks[0].wait?.reason, 'tokens');
  assert.deepEqual(status.networks[0].balances.tokens.find(t => t.token === 'USDC'), { token: 'USDC', units: '5000000' });
  f.chain.mint(USDC, TREASURY, 100_000_000n);
  f.advance(10 * MINUTE);
  await paid(f, view.id);
  await f.audit();
});

test('too little gas: the payout waits for the coin, and a balance below the threshold warns once a day', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  f.chain.native.set(TREASURY, 1000n);
  const view = await f.request(player, 50_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.equal(f.codes('payout-gas-empty').length, 1);
  f.chain.native.set(TREASURY, 10n ** 14n);
  f.advance(10 * MINUTE);
  await paid(f, view.id);
  assert.equal(f.codes('payout-gas-low').length, 1);
});

test('a reverted transfer returns the money, uses up the nonce and the next payout takes the next one', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  f.chain.reverting.add(USDC);
  const view = await f.request(player, 50_000_000n);
  await f.drive();
  const row = await f.row(view.id);
  assert.equal(row.state, 'failed');
  assert.equal(row.end_reason, 'reverted');
  assert.deepEqual(await f.balance(player), { available: 300_000_000n, reserved: 0n });
  assert.equal((await f.operation(view.id)).state, 'refunded');
  assert.equal(f.codes('payout-reverted').length, 1);
  assert.equal((await f.payouts.player(player)).payouts[0].text, 'Перевод не прошёл, деньги вернулись на баланс.');
  f.chain.reverting.clear();
  const next = await f.request(player, 50_000_000n);
  await paid(f, next.id);
  assert.equal(Number((await f.row(next.id)).nonce), 1);
  await f.audit();
});

test('a restart between saving and sending: the saved bytes are sent after the restart, nothing is signed twice', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 50_000_000n);
  // The process dies right after the attempt was saved: the first send never reaches a provider.
  const send = FakeRpc.prototype.send;
  f.primary.send = f.secondary.send = async () => { throw new Error('process killed'); };
  f.advance(MINUTE);
  await f.step();
  const saved = await f.txs(view.id);
  assert.equal(saved.length, 1);
  assert.equal(f.chain.sent.length, 0);
  assert.equal((await f.row(view.id)).state, 'sending');
  f.primary.send = send.bind(f.primary); f.secondary.send = send.bind(f.secondary);
  f.restart();
  await paid(f, view.id);
  assert.equal((await f.txs(view.id)).length, 1, 'no new signature');
  assert.equal(f.chain.sent[0], saved[0].raw);
  await f.audit();
});

test('a hold on the player wallet sends the payout to the owner, also one approved automatically before the hold', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  await f.db.prepare("INSERT INTO crypto_wallet_holds(account_id,operation_id,reason,created_at) VALUES (?,?,'telegram-stars-refund',?)").run(player, randomUUID(), f.now);
  const held = await f.request(player, 10_000_000n);
  await f.step();
  assert.equal((await f.row(held.id)).state, 'approval');
  assert.deepEqual(JSON.parse((await f.row(held.id)).review), ['hold']);
  // The owner may approve it all the same.
  await f.payouts.decide(randomUUID(), 'approve', { commandId: randomUUID(), payoutId: held.id, playerId: player, reason: 'Сверка Stars закрыта' });
  await paid(f, held.id);

  const other = await f.player(300_000_000n);
  f.chain.balances.set(USDC + '|' + TREASURY, 0n);
  const queued = await f.request(other, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(queued.id)).state, 'queued');
  await f.db.prepare("INSERT INTO crypto_wallet_holds(account_id,operation_id,reason,created_at) VALUES (?,?,'telegram-stars-refund',?)").run(other, randomUUID(), f.now);
  f.chain.mint(USDC, TREASURY, 100_000_000n);
  f.advance(10 * MINUTE); await f.step();
  assert.equal((await f.row(queued.id)).state, 'approval');
  assert.deepEqual(JSON.parse((await f.row(queued.id)).review), ['hold']);
  await f.audit();
});

test('a transaction of the casino wallet that is not ours stops payouts on the network until the owner resumes them', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 50_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'sending');
  // Our transfer is dropped and someone else uses the nonce, in a final block.
  f.chain.mineForeign(); f.chain.finalize();
  for (let i = 0; i < FOREIGN_CHECKS + 2; i++) { f.advance(2 * MINUTE); await f.step(); }
  const row = await f.row(view.id);
  assert.equal(row.state, 'approval');
  assert.deepEqual(JSON.parse(row.review), ['foreign']);
  assert.equal(row.nonce, null);
  assert.equal(f.codes('payout-key').length, 1);
  assert.deepEqual(await f.balance(player), { available: 250_000_000n, reserved: 50_000_000n }, 'the money stays reserved');
  await rejects(f.request(player, 5_000_000n), 503, /недоступен/);
  const stop = (await f.db.prepare('SELECT stop_seq FROM chain_payout_networks').get())!;
  const owner = randomUUID(), command = { commandId: randomUUID(), network: 'base-sepolia', stopSeq: Number(stop.stop_seq), reason: 'Ключ перенесён на новый кошелёк' };
  await f.payouts.decide(owner, 'approve', { commandId: randomUUID(), payoutId: view.id, playerId: player, reason: 'Можно отправить снова' });
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'queued', 'nothing is signed while the network is stopped');
  assert.equal((await f.payouts.resume(owner, command)).replayed, false);
  assert.equal((await f.payouts.resume(owner, command)).replayed, true);
  await paid(f, view.id);
  assert.equal(Number((await f.row(view.id)).nonce), 1, 'signed again with the next free nonce');
  assert.equal(Number((await f.row(view.id)).round), 2);
  await f.audit();
});

test('a nonce used outside before signing also stops the network', async () => {
  const f = await multiPayoutFixture();
  const player = await f.player(300_000_000n);
  await paid(f, (await f.request(player, 10_000_000n)).id);
  f.chain.mineForeign();
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.equal(f.codes('payout-key').length, 1);
  assert.ok((await f.db.prepare('SELECT stopped_reason FROM chain_payout_networks').get())!.stopped_reason);
});

test('both providers refuse: the payout keeps its nonce and its reserve, cannot be cancelled, and is signed again at the same nonce after a pause', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  // Both providers refuse these bytes every time (as for a transaction type they do not take); a new signature is needed.
  let first: string | undefined;
  for (const rpc of [f.primary, f.secondary]) {
    const send = rpc.send.bind(rpc);
    rpc.send = async (raw: string, hash: string) => { first ??= hash; if (hash === first) throw refusal('rejected'); return send(raw, hash); };
  }
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  const row = await f.row(view.id);
  assert.equal(row.state, 'sending', 'a signed payout is never released: a refused attempt could still turn up later');
  assert.equal(Number(row.nonce), 0);
  assert.equal(f.codes('payout-rejected').length, 1);
  assert.equal((await f.txs(view.id))[0].refusal, 'rejected');
  await rejects(f.payouts.cancel(player, view.id), 409);
  await rejects(f.payouts.decide(randomUUID(), 'reject', { commandId: randomUUID(), payoutId: view.id, playerId: player, reason: 'Отклонить после отказа' }), 409);
  for (let i = 0; i < 5; i++) { f.advance(30 * MINUTE); await f.step(); }
  assert.equal((await f.txs(view.id)).length, 1, 'nothing new is signed during the pause');
  f.advance(PAYOUT_PAUSE_MS);
  await paid(f, view.id);
  const txs = await f.txs(view.id);
  assert.equal(txs.length, 2);
  assert.deepEqual(txs.map(t => [Number(t.round), Number(t.nonce)]), [[1, 0], [1, 0]], 'the same nonce: at most one of them can run');
  assert.ok(BigInt(txs[1].max_fee_wei) * 8n >= BigInt(txs[0].max_fee_wei) * 9n);
  assert.equal((await f.row(view.id)).final_hash, txs[1].hash);
  assert.deepEqual(await f.balance(player), { available: 290_000_000n, reserved: 0n });
  await f.audit();
});

test('an underpriced transfer is replaced at least 12.5% higher within the ceiling, and only the final attempt counts', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  // The market rises above the first price: the block skips it and a replacement is due after replaceAfter.
  f.chain.baseFee = 40_000_000n;
  for (let i = 0; i < 4; i++) { f.advance(2 * MINUTE); await f.step(); f.chain.mine(); f.chain.finalize(); }
  await f.drive();
  assert.equal((await f.row(view.id)).state, 'paid');
  const txs = await f.txs(view.id);
  assert.ok(txs.length >= 2);
  for (let i = 1; i < txs.length; i++) {
    assert.ok(BigInt(txs[i].max_fee_wei) * 8n >= BigInt(txs[i - 1].max_fee_wei) * 9n, 'at least 12.5% more');
    assert.ok(BigInt(txs[i].max_fee_wei) <= PAYOUT.maxFeeWei);
  }
  assert.equal((await f.row(view.id)).final_hash, f.chain.mined[0].hash);
  await f.audit();
});

test('above the price ceiling nothing is signed, and the owner hears after an hour', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  f.chain.baseFee = 2_000_000_000n;
  const view = await f.request(player, 10_000_000n);
  for (let i = 0; i < 14; i++) { f.advance(6 * MINUTE); await f.step(); }
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.equal(f.chain.sent.length, 0);
  assert.ok(f.codes('payout-fee').length >= 1);
});

test('the factory must carry the payout treasury; a key of another wallet keeps payouts off', async () => {
  const f = await fixture();
  f.chain.factoryCode = OTHER.code;
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 10_000_000n);
  await f.step();
  assert.equal((await f.row(view.id)).state, 'checking', 'nothing runs before the factory check passes');
  assert.equal(f.codes('payout-factory').length, 1);
  // The factory of the old build, with this casino wallet in it, is refused too, with a cause of its own: it has to be replaced.
  const old = await fixture();
  old.chain.factoryCode = OLD.code;
  await old.request(await old.player(300_000_000n), 10_000_000n);
  await old.step();
  assert.deepEqual(old.codes('payout-factory').map(a => a.params!.cause), ['legacy']);

  const other = createTreasurySigner(Uint8Array.from(Buffer.from('11'.repeat(32), 'hex')), '0x' + hex(privateToAddress(Uint8Array.from(Buffer.from('11'.repeat(32), 'hex')))));
  const g = await fixture({ signer: other });
  const someone = await g.player(300_000_000n);
  await rejects(g.request(someone, 10_000_000n), 503);
  await g.step();
  assert.equal(g.codes('payout-settings')[0].params!.cause, 'treasury');
  assert.equal((await g.payouts.player(someone)).enabled, false);
});

test('a factory found to be of the old build after an upgrade lets payouts already signed end, their price raised; new ones wait unsigned', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const sending = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(sending.id)).state, 'sending');
  // The payment service restarts and finds the old build, the transfer below the market; another player asks for a payout.
  f.chain.factoryCode = OLD.code;
  f.chain.baseFee = 40_000_000n;
  f.restart();
  const waiting = await f.request(await f.player(300_000_000n), 10_000_000n);
  for (let i = 0; i < 4; i++) { f.advance(2 * MINUTE); await f.step(); f.chain.mine(); f.chain.finalize(); }
  await f.drive();
  assert.deepEqual(f.codes('payout-factory').map(a => a.params!.cause).filter((c, i, all) => all.indexOf(c) === i), ['legacy']);
  assert.match(chainAlertText({ id: 1, day: '2026-12-17', network: 'base-sepolia', key: 'payout-factory', code: 'payout-factory', params: { cause: 'legacy' },
    firstAt: 0, lastAt: 0, repeats: 1 }, 'Base Sepolia', units => units).advice, /Уже отправленный вывод доводится до конца, новые заявки ждут в очереди\.$/);
  assert.equal((await f.row(sending.id)).state, 'paid', 'the signed payout is followed to its end');
  assert.ok((await f.txs(sending.id)).length >= 2, 'its price was raised');
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 10_000_000n);
  // The other payout is checked but never signed while the factory is of the old build.
  assert.equal((await f.txs(waiting.id)).length, 0);
  assert.notEqual((await f.row(waiting.id)).state, 'sending');
  for (let i = 0; i < 3; i++) { f.advance(PAYOUT_FACTORY_WAIT_MS); await f.step(); }
  assert.equal((await f.txs(waiting.id)).length, 0);
  // Once the factory is of the current build, it is signed at the next check.
  f.chain.factoryCode = REAL.code;
  f.advance(PAYOUT_FACTORY_WAIT_MS); await f.step();
  await paid(f, waiting.id);
  await f.audit();
});

test('payouts without a Safe, and the key-file signer, are refused on Base: by the settings, and again by the payouts', async () => {
  const file = join(directory, 'config-' + randomUUID() + '.json');
  const base = { enabled: true, minDepositUnits: '1000000', playerDailyWithdrawals: 1, mistTrackDailyRequests: 5000, networks: [{ id: 'base', name: 'Base', chainId: 8453, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500,
    lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, blacklist: 'circle' }], dailyRequestBudget: { primary: 1000, secondary: 1000 },
    depositRisk: { mode: 'misttrack', holdScore: 71 },
    payout: { enabled: true, treasury: TREASURY, minUnits: '1000000', maxUnits: '500000000', playerDailyUnits: '1000000000', casinoDailyUnits: '1500000000',
      autoApproveUnits: '100000000', riskReviewScore: 70, risk: 'misttrack', txType: 'eip1559', maxFeeGwei: '1', minTipGwei: '0.001', lowGasBalance: '0.001' } }] };
  writeFileSync(file, JSON.stringify(base));
  const env = { CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: file, CHAIN_GATEWAY_RPC_BASE_PRIMARY: 'https://a.example/k', CHAIN_GATEWAY_RPC_BASE_SECONDARY: 'https://b.example/k' };
  assert.deepEqual([chainGatewayConfig(env).networks[0].payout, chainGatewayConfig(env).networks[0].payoutError],
    [undefined, 'Invalid payout.safe for base: players are paid only from a Safe with the payout module here']);
  // A test chain with blacklist none and testnet-skip is accepted; the same on a production chain id is not.
  writeFileSync(file, JSON.stringify({ ...base, networks: [{ ...base.networks[0], id: 'base-sepolia', chainId: 84532,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, blacklist: 'none' }], payout: { ...base.networks[0].payout, risk: 'testnet-skip' } }] }));
  const accepted = chainGatewayConfig({ ...env, CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY: 'https://a.example/k', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY: 'https://b.example/k' });
  assert.equal(accepted.networks[0].payout?.minUnits, 1_000_000n);
  assert.equal(accepted.networks[0].payout?.maxFeeWei, 1_000_000_000n);
  assert.equal(accepted.playerDailyWithdrawals, 1);
  // A payout block with a missing key turns payouts off on that network only, and says why.
  writeFileSync(file, JSON.stringify({ ...base, networks: [{ ...base.networks[0], id: 'base-sepolia', chainId: 84532, payout: { ...base.networks[0].payout, autoApproveUnits: undefined } }] }));
  const refused = chainGatewayConfig({ ...env, CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY: 'https://a.example/k', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY: 'https://b.example/k' });
  assert.equal(refused.networks[0].payout, undefined);
  assert.equal(refused.networks[0].payoutError, 'Invalid payout settings for base-sepolia');
  // Each broken value turns payouts off on the network with a reason; deposits keep working.
  const testEnv = { ...env, CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY: 'https://a.example/k', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY: 'https://b.example/k' };
  const good = { ...base.networks[0].payout, risk: 'testnet-skip' };
  for (const [change, error] of [
    [{ maxUnits: '999999' }, 'Invalid payout.maxUnits for base-sepolia'],
    [{ minUnits: '9999' }, 'Invalid payout.minUnits for base-sepolia'],
    [{ playerDailyUnits: '400000000' }, 'Invalid payout.playerDailyUnits for base-sepolia'],
    [{ casinoDailyUnits: '900000000' }, 'Invalid payout.casinoDailyUnits for base-sepolia'],
    [{ autoApproveUnits: '600000000' }, 'Invalid payout.autoApproveUnits for base-sepolia'],
    [{ autoApproveUnits: 100 }, 'Invalid payout.autoApproveUnits for base-sepolia'],
    [{ treasury: FACTORY }, 'Invalid payout.treasury for base-sepolia'],
    [{ treasury: '0x' + '0'.repeat(40) }, 'Invalid payout.treasury for base-sepolia'],
    [{ riskReviewScore: 0 }, 'Invalid payout.riskReviewScore for base-sepolia'],
    [{ maxFeeGwei: '0' }, 'Invalid payout.maxFeeGwei for base-sepolia'],
  ] as const) {
    writeFileSync(file, JSON.stringify({ ...base, networks: [{ ...base.networks[0], id: 'base-sepolia', chainId: 84532, payout: { ...good, ...change } }] }));
    const parsed = chainGatewayConfig(testEnv).networks[0];
    assert.deepEqual([parsed.payout, parsed.payoutError], [undefined, error], JSON.stringify(change));
  }
  // A token without a blacklist check is never paid out; a network with none of them has payouts off.
  writeFileSync(file, JSON.stringify({ ...base, networks: [{ ...base.networks[0], id: 'base-sepolia', chainId: 84532,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6 }], payout: good }] }));
  assert.equal(chainGatewayConfig(testEnv).networks[0].payoutError, 'No token of base-sepolia has a blacklist check for payouts');
  writeFileSync(file, JSON.stringify({ ...base, networks: [{ ...base.networks[0], tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, blacklist: 'none' }] }] }));
  delete (base.networks[0] as Record<string, unknown>).payout;
  writeFileSync(file, JSON.stringify({ ...base, networks: [{ ...base.networks[0], tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, blacklist: 'none' }] }] }));
  assert.throws(() => chainGatewayConfig(env), /blacklist none for USDC on base is allowed only on test chain ids/);

  // A network object with a production chain id never reaches signing with the key-file signer.
  const f = await fixture({ chainId: 8453, payout: { risk: 'misttrack' } });
  const player = await f.player(300_000_000n);
  await rejects(f.request(player, 10_000_000n), 503);
  await f.step();
  assert.equal(f.codes('payout-settings')[0].params!.cause, 'kms');
  assert.equal(f.chain.sent.length, 0);
});

test('createChainPayouts reads keys from files only and refuses keys in the environment', async () => {
  const f = await fixture();
  assert.throws(() => createChainPayouts(f.store, f.wallet, { CHAIN_GATEWAY_TREASURY_KEY: 'x' }), /Use CHAIN_GATEWAY_TREASURY_KEY_FILE/);
  assert.throws(() => createChainPayouts(f.store, f.wallet, { MISTTRACK_API_KEY: 'x' }), /Use MISTTRACK_API_KEY_FILE/);
  const payouts = createChainPayouts(f.store, f.wallet, {}, () => { throw new Error('no key file, no read'); });
  assert.ok(payouts instanceof ChainPayouts);
  const player = await f.player(100_000_000n);
  await rejects(payouts!.create(player, { id: randomUUID(), network: 'base-sepolia', token: 'USDC', address: PLAYER_WALLET, amountUnits: '1000000' }), 503);
});

test('every payout alert has a level and Russian texts without placeholders or long dashes', () => {
  const codes = Object.keys(CHAIN_ALERT_LEVEL).filter(code => code.startsWith('payout-'));
  assert.equal(codes.length, 34);
  for (const code of codes) {
    const text = chainAlertText({ id: 1, day: '', network: 'base-sepolia', key: code, code: code as never, firstAt: 0, lastAt: 0, repeats: 1,
      params: { payout: randomUUID(), units: '1000000', token: 'USDC', reasons: 'amount,hold', check: 'sanctions', fails: 5, code: 'InvalidApiKey', needed: '1000',
        balance: '10', low: '1000000000000000', symbol: 'ETH', cap: '1', nonce: '7', seq: 1, reason: 'Проверено', cause: 'treasury', detail: 'Invalid payout.maxUnits for base-sepolia' } },
    'Base Sepolia', u => (Number(u) / 1e6).toFixed(2));
    for (const part of [text.title, text.advice]) {
      assert.ok(part.length > 10 && !part.includes('undefined') && !part.includes('\u2014') && !part.includes('событие шлюза'), code + ': ' + part);
    }
  }
});

// ---------------------------------------------------------------- the chain is the source of truth (a database restored from a backup)

const EMPTY_STATUS = { enabled: true, generatedAt: 0, day: '', resetAt: 0, networks: [], reviews: [], reviewTotal: 0, alerts: [], unsavedAlerts: 0 };
const money = (u: string) => (Number(u) / 1e6).toFixed(2);
const alertText = (alert: ChainAlertInput) => chainAlertText({ id: 1, day: '', network: alert.network, key: '', code: alert.code, params: alert.params!, firstAt: 0,
  lastAt: 0, repeats: 1 }, 'Base Sepolia', money);
const command = (payoutId: string, playerId: string, reason = 'Проверено в обозревателе блоков') => ({ commandId: randomUUID(), payoutId, playerId, reason });

test('a transfer of the payout the database does not know is found before signing: never sent again, never refunded by itself, the owner marks it paid', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 30_000_000n);
  // The database was restored from a backup taken before this payout was signed: the chain already has its transfer at nonce 0.
  const lost = f.chain.mineForeign({ token: USDC, to: PLAYER_WALLET, raw: 30_000_000n });
  f.chain.finalize();
  for (let i = 0; i < 3; i++) { f.advance(2 * MINUTE); await f.step(); }
  const row = await f.row(view.id);
  assert.equal(f.chain.sent.length, 0, 'nothing is signed or sent');
  assert.equal(row.state, 'approval');
  assert.deepEqual(JSON.parse(row.review), ['transfer']);
  assert.deepEqual(JSON.parse(row.evidence), { kind: 'transfer', txHash: lost, block: 1001 });
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 30_000_000n, 'paid once');
  assert.deepEqual(await f.balance(player), { available: 270_000_000n, reserved: 30_000_000n }, 'the money stays reserved');
  assert.equal(f.codes('payout-found').length, 1);
  assert.match(alertText(f.codes('payout-found')[0]).advice, /отметь вывод выплаченным/);
  const status = (await f.payouts.decorate(EMPTY_STATUS)).payouts!;
  assert.deepEqual(status.approvals[0].evidence, { kind: 'transfer', txHash: lost, block: 1001 });
  // Neither the player nor the owner can take the money back while the chain shows the transfer.
  assert.equal((await f.payouts.player(player)).payouts[0].cancellable, false);
  await rejects(f.payouts.cancel(player, view.id), 409, /решение примет администратор/);
  const owner = randomUUID();
  await rejects(f.payouts.decide(owner, 'reject', command(view.id, player, 'Вернуть деньги игроку')), 409, new RegExp(lost));
  // The owner marks it paid with the hash: both providers have it final with the exact transfer.
  const marked = await f.payouts.markPaid(owner, { ...command(view.id, player), txHash: lost.toUpperCase().replace('0X', '0x') });
  assert.equal(marked.payout.state, 'paid');
  assert.equal(marked.payout.txHash, lost);
  assert.deepEqual(await f.balance(player), { available: 270_000_000n, reserved: 0n });
  assert.equal((await f.operation(view.id)).state, 'finished');
  await f.audit();
});

test('marking a payout paid needs the exact final transfer on both providers, used by no other payout; a command repeats as done', async () => {
  const f = await multiPayoutFixture();
  const player = await f.player(500_000_000n);
  const first = await f.request(player, 10_000_000n);
  await paid(f, first.id);
  const firstHash = String((await f.row(first.id)).final_hash);
  const view = await f.request(player, 150_000_000n);
  await f.step();
  assert.equal((await f.row(view.id)).state, 'approval');
  const owner = randomUUID(), mark = (txHash: string, extra = {}) => f.payouts.markPaid(owner, { ...command(view.id, player), txHash, ...extra });
  await rejects(mark('0x1234'), 400);
  await rejects(mark('0x' + 'ab'.repeat(32)), 409, /Оба провайдера/);
  await rejects(mark(firstHash), 409, /другому выводу/);
  // Another amount from the casino wallet to the address: not this payout.
  const other = f.chain.mineForeign({ token: USDC, to: PLAYER_WALLET, raw: 149_000_000n });
  f.chain.finalize();
  await rejects(mark(other), 409, /ровно на сумму вывода/);
  const exact = f.chain.mineForeign({ token: USDC, to: PLAYER_WALLET, raw: 150_000_000n });
  await rejects(mark(exact), 409, /не окончательна/);
  f.chain.finalize();
  const value = { ...command(view.id, player), txHash: exact };
  assert.equal((await f.payouts.markPaid(owner, value)).payout.state, 'paid');
  assert.equal((await f.payouts.markPaid(owner, value)).replayed, true);
  await rejects(f.payouts.markPaid(owner, { ...value, reason: 'Другая причина отметки' }), 409, /другими параметрами/);
  const again = await f.request(player, 150_000_000n);
  await f.step();
  await rejects(f.payouts.markPaid(owner, { ...command(again.id, player), txHash: exact }), 409, /другому выводу/);
  assert.equal((await f.db.prepare("SELECT count(*) AS n FROM chain_payout_commands WHERE action='mark-paid'").get())!.n, 1);
  await f.audit();
});

test('the next nonce is fixed when a payout is signed, not when it ends', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'sending');
  assert.equal(Number((await f.db.prepare('SELECT next_nonce FROM chain_payout_networks').get())!.next_nonce), 1);
});

test('receipts missing on both providers never make our transfer foreign while a provider knows it: it is followed and paid once', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 50_000_000n);
  f.advance(MINUTE); await f.step();
  f.chain.mine(); f.chain.finalize();
  const receipt = { p: f.primary.receipt.bind(f.primary), s: f.secondary.receipt.bind(f.secondary) };
  // Both receipt indexes lag (or were pruned) for a while; the providers still know the transaction.
  f.primary.receipt = f.secondary.receipt = async () => null;
  for (let i = 0; i < FOREIGN_CHECKS + 3; i++) {
    f.advance(2 * MINUTE); await f.step();
    assert.equal(Number((await f.row(view.id)).misses), 0, 'no miss counts while a provider knows an attempt');
  }
  assert.equal((await f.row(view.id)).state, 'sending');
  assert.equal(f.codes('payout-key').length, 0);
  f.primary.receipt = receipt.p; f.secondary.receipt = receipt.s;
  await f.drive(3);
  const row = await f.row(view.id);
  assert.deepEqual([row.state, Number(row.round)], ['paid', 1]);
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 50_000_000n, 'paid once');
  assert.equal(f.chain.sent.length, 1);
  await f.audit();
});

test('a transfer of our attempt found by the chain search, with no provider knowing it, is paid and never counted foreign', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 50_000_000n);
  f.advance(MINUTE); await f.step();
  f.chain.mine(); f.chain.finalize();
  const saved = { receipt: [f.primary.receipt, f.secondary.receipt], transaction: [f.primary.transaction, f.secondary.transaction] };
  // Receipts and transaction lookups are gone (a pruned index); the log search still has the Transfer.
  for (const rpc of [f.primary, f.secondary]) { rpc.receipt = async () => null; rpc.transaction = async () => false; }
  for (let i = 0; i < FOREIGN_CHECKS + 3; i++) { f.advance(2 * MINUTE); await f.step(); }
  const row = await f.row(view.id);
  assert.notEqual(row.state, 'approval');
  assert.equal(f.codes('payout-key').length, 0, 'the network is not stopped');
  assert.equal(f.chain.sent.length, 1, 'nothing new is signed');
  [f.primary.receipt, f.secondary.receipt] = saved.receipt as [typeof f.primary.receipt, typeof f.primary.receipt];
  [f.primary.transaction, f.secondary.transaction] = saved.transaction as [typeof f.primary.transaction, typeof f.primary.transaction];
  await f.drive(4);
  assert.equal((await f.row(view.id)).state, 'paid');
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 50_000_000n);
  await f.audit();
});

test('a nonce taken outside with the exact transfer of the payout: it goes to the owner with that evidence, not back to the queue', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 50_000_000n);
  f.advance(MINUTE); await f.step();
  // Our attempt drops out; a transaction we have no record of (an older copy of the service) pays the same amount to the same address.
  const outside = f.chain.mineForeign({ token: USDC, to: PLAYER_WALLET, raw: 50_000_000n });
  f.chain.finalize();
  for (let i = 0; i < FOREIGN_CHECKS + 2; i++) { f.advance(2 * MINUTE); await f.step(); }
  const row = await f.row(view.id);
  assert.equal(row.state, 'approval');
  assert.deepEqual(JSON.parse(row.review), ['transfer']);
  assert.equal(JSON.parse(row.evidence).txHash, outside);
  assert.equal(f.codes('payout-key').length, 1, 'the network stops: the casino wallet sent a transaction this database does not know');
  assert.equal(f.codes('payout-found').length, 1);
  const owner = randomUUID();
  await rejects(f.payouts.decide(owner, 'reject', command(view.id, player)), 409, /отметь его выплаченным/);
  assert.equal((await f.payouts.markPaid(owner, { ...command(view.id, player), txHash: outside })).payout.state, 'paid');
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 50_000_000n);
  await f.audit();
});

test('a payout with a signed attempt is never cancelled by the player; the owner rejects it only after the chain shows no transfer', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 50_000_000n);
  f.advance(MINUTE); await f.step();
  f.chain.mineForeign(); f.chain.finalize();
  for (let i = 0; i < FOREIGN_CHECKS + 2; i++) { f.advance(2 * MINUTE); await f.step(); }
  const row = await f.row(view.id);
  assert.deepEqual([row.state, JSON.parse(row.review)[0], Number(row.round)], ['approval', 'foreign', 1]);
  const shown = (await f.payouts.player(player)).payouts[0];
  assert.equal(shown.cancellable, false);
  await rejects(f.payouts.cancel(player, view.id), 409, /уже отправлялся в сеть/);
  assert.equal((await f.payouts.decorate(EMPTY_STATUS)).payouts!.approvals[0].signed, true);
  // The provider answers nothing: no decision.
  f.primary.failing.add('transfers');
  await rejects(f.payouts.decide(randomUUID(), 'reject', command(view.id, player)), 503);
  f.primary.failing.clear();
  const rejected = await f.payouts.decide(randomUUID(), 'reject', command(view.id, player, 'Ключ проверен, перевода нет'));
  assert.equal(rejected.payout.state, 'rejected');
  assert.deepEqual(await f.balance(player), { available: 300_000_000n, reserved: 0n });
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 0n);
  await f.audit();
});

// ---------------------------------------------------------------- no payout stuck forever

test('both providers refuse for good: re-signed under the current settings without a last attempt; the owner cancels it with a zero transfer', async () => {
  const f = await fixture();
  // The providers refuse every transfer of the payout, but take other transactions of the casino wallet.
  for (const rpc of [f.primary, f.secondary]) {
    const send = rpc.send.bind(rpc);
    rpc.send = async (raw: string, hash: string) => { if (decodeRaw(raw).to === USDC) throw refusal('rejected'); return send(raw, hash); };
  }
  const player = await f.player(300_000_000n), other = await f.player(300_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  for (let i = 0; i < MAX_ATTEMPTS + 2; i++) { f.advance(PAYOUT_PAUSE_MS + MINUTE); await f.step(); }
  const attempts = (await f.txs(view.id)).length;
  assert.ok(attempts > MAX_ATTEMPTS, 'no last attempt: ' + attempts);
  // A change of the transaction type in the settings is taken by the next attempt.
  f.network.payout = { ...f.network.payout!, txType: 'legacy' };
  f.restart();
  f.advance(PAYOUT_PAUSE_MS + MINUTE); await f.step();
  const txs = await f.txs(view.id);
  assert.equal(txs.length, attempts + 1);
  assert.deepEqual([Number(txs[txs.length - 1].tx_type), Number(txs[txs.length - 1].nonce)], [0, 0], 'legacy, same nonce');
  for (let i = 1; i < txs.length; i++) assert.ok(BigInt(txs[i].max_fee_wei) * 8n >= BigInt(txs[i - 1].max_fee_wei) * 9n, 'always higher');
  // The owner cancels the stuck payout: the casino wallet sends nothing to itself at its nonce.
  const owner = randomUUID(), cancel = command(view.id, player, 'Вывод завис, вернуть деньги');
  await rejects(f.payouts.cancelStuck(owner, command(randomUUID(), player)), 404);
  const requested = await f.payouts.cancelStuck(owner, cancel);
  assert.equal(requested.payout.cancelRequestedAt, f.now);
  assert.equal((await f.payouts.cancelStuck(owner, cancel)).replayed, true);
  await rejects(f.payouts.cancelStuck(owner, command(view.id, player, 'Ещё одна отмена')), 409, /уже запрошена/);
  assert.equal((await f.payouts.player(player)).payouts[0].state, 'sending');
  f.advance(MINUTE); await f.step();
  const cancelTx = (await f.txs(view.id)).at(-1)!;
  assert.equal(cancelTx.kind, 'cancel');
  assert.deepEqual([decodeRaw(String(cancelTx.raw)).to, decodeRaw(String(cancelTx.raw)).data, Number(cancelTx.nonce)], [TREASURY, '0x', 0]);
  assert.ok(BigInt(cancelTx.max_fee_wei) * 8n >= BigInt(txs[txs.length - 1].max_fee_wei) * 9n, 'above the last attempt');
  f.chain.mine();
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'sent');
  assert.deepEqual(await f.balance(player), { available: 290_000_000n, reserved: 10_000_000n }, 'nothing returns before finality');
  f.chain.finalize();
  f.advance(2 * MINUTE); await f.step();
  const row = await f.row(view.id);
  assert.deepEqual([row.state, row.end_reason], ['cancelled', 'owner-cancel']);
  assert.deepEqual(await f.balance(player), { available: 300_000_000n, reserved: 0n });
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 0n);
  assert.equal(f.codes('payout-cancelled').length, 1);
  assert.equal((await f.payouts.player(player)).payouts[0].state, 'cancelled');
  // The network goes on with the next nonce.
  for (const rpc of [f.primary, f.secondary]) rpc.send = FakeRpc.prototype.send.bind(rpc);
  const next = await f.request(other, 10_000_000n);
  await paid(f, next.id);
  assert.equal(Number((await f.row(next.id)).nonce), 1);
  await f.audit();
});

test('on Arbitrum the cancel of a stuck payout pays for its L1 data too: its gas is estimated, anywhere else it stays 21 000', async () => {
  for (const [id, chainId, needs, limit] of [['arbitrum-sepolia', 421614, 21_478n, 27_922n], ['arbitrum-sepolia', 421614, 9_000_000n, 5_000_000n], ['base-sepolia', 84532, 21_000n, 21_000n]] as const) {
    const f = await fixture({ id, chainId }), player = await f.player(300_000_000n), view = await f.request(player, 10_000_000n);
    f.advance(MINUTE); await f.step();
    assert.equal((await f.row(view.id)).state, 'sending');
    f.chain.emptyGas = needs;
    f.advance(2 * HOUR);
    await f.payouts.cancelStuck(randomUUID(), command(view.id, player, 'Вывод завис, вернуть деньги'));
    const estimates = f.primary.calls.filter(call => call === 'estimateGas').length;
    f.advance(MINUTE); await f.step();
    const cancel = (await f.txs(view.id)).at(-1)!;
    assert.deepEqual([cancel.kind, BigInt(cancel.gas_limit)], ['cancel', limit], id);
    assert.equal(f.primary.calls.filter(call => call === 'estimateGas').length - estimates, id === 'base-sepolia' ? 0 : 1);
    // Data dearer than the ceiling: the providers refuse the cancel, and the payout keeps its reserve.
    if (needs > limit) { assert.equal(cancel.refusal, 'rejected'); continue; }
    await f.drive(4);
    assert.deepEqual([(await f.row(view.id)).state, (await f.row(view.id)).end_reason], ['cancelled', 'owner-cancel'], id);
    assert.deepEqual(await f.balance(player), { available: 300_000_000n, reserved: 0n });
    await f.audit();
  }
});

test('a stuck payout is cancelled only by the owner, after an hour, and its own transfer may still win the nonce', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  f.chain.baseFee = 30_000_000n;  // the market rises above its price: the transfer waits in the pool
  const owner = randomUUID();
  await rejects(f.payouts.cancelStuck(owner, command(view.id, player)), 409, /меньше часа/);
  f.advance(PAYOUT_STUCK_ALERT_MS);
  await f.payouts.cancelStuck(owner, command(view.id, player));
  // The transfer is mined before the cancel is signed: the payout is paid as usual.
  f.chain.baseFee = 10_000_000n;
  f.chain.mine(); f.chain.finalize();
  await f.drive(3);
  const row = await f.row(view.id);
  assert.equal(row.state, 'paid');
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 10_000_000n);
  assert.deepEqual(await f.balance(player), { available: 290_000_000n, reserved: 0n });
  await f.audit();
});

test('the owner\'s cancel at the nonce returns no money while the chain shows a transfer of the payout the database does not know', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  f.chain.baseFee = 30_000_000n;  // the transfer waits in the pool
  // A transfer of this payout from the casino wallet that the database forgot (signed before a restore from a backup).
  const block = ++f.chain.head, hash = '0x' + 'e'.repeat(64);
  f.chain.mint(USDC, PLAYER_WALLET, 10_000_000n);
  f.chain.receipts.set(hash, { status: true, blockNumber: block, blockHash: f.chain.blockHash(block), transactionHash: hash, from: TREASURY, to: USDC,
    gasUsed: 50_000n, effectiveGasPrice: 10_000_000n, l1Fee: null, firstLogIndex: 0, logs: [{ address: USDC,
      topics: [TRANSFER_TOPIC, addressTopic(TREASURY), addressTopic(PLAYER_WALLET)], data: '0x' + word(10_000_000n), blockNumber: block,
      blockHash: f.chain.blockHash(block), transactionHash: hash, logIndex: 0, removed: false }] });
  f.advance(PAYOUT_STUCK_ALERT_MS);
  await f.payouts.cancelStuck(randomUUID(), command(view.id, player, 'Вывод завис больше часа'));
  f.advance(MINUTE); await f.step();
  assert.equal((await f.txs(view.id)).at(-1)!.kind, 'cancel');
  f.chain.mine(); f.chain.finalize();
  await f.drive(3);
  const row = await f.row(view.id);
  assert.deepEqual([row.state, JSON.parse(String(row.review)), JSON.parse(String(row.evidence)).txHash], ['approval', ['transfer'], hash]);
  assert.deepEqual(await f.balance(player), { available: 290_000_000n, reserved: 10_000_000n }, 'the money stays reserved');
  assert.equal(f.codes('payout-cancelled').length, 0);
  assert.equal(f.codes('payout-found').length, 1);
  // The owner marks it paid with the transfer found.
  await f.payouts.markPaid(randomUUID(), { ...command(view.id, player, 'Перевод найден в сети'), txHash: hash });
  assert.deepEqual(await f.balance(player), { available: 290_000_000n, reserved: 0n });
  await f.audit();
});

test('a pool that wants a higher tip: underpriced attempts are re-signed at most once per replace interval, and a raised setting takes effect', async () => {
  const f = await fixture();
  f.chain.minTip = 2_000_000_000n;  // more than the price ceiling allows
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  for (let i = 0; i < 20; i++) { f.advance(15_000); await f.step(); }
  const early = (await f.txs(view.id)).length;
  assert.ok(early <= 6, 'five minutes: at most one attempt a minute, got ' + early);
  for (let i = 0; i < 40; i++) { f.advance(2 * MINUTE); await f.step(); }
  assert.equal((await f.row(view.id)).state, 'sending');
  // The owner raises the tip and the ceiling: after the pause the next attempt uses them.
  f.network.payout = { ...f.network.payout!, minTipWei: 2_500_000_000n, maxFeeWei: 10_000_000_000n };
  f.restart();
  f.advance(PAYOUT_PAUSE_MS);
  await f.drive(4);
  assert.equal((await f.row(view.id)).state, 'paid');
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 10_000_000n);
  await f.audit();
});

// ---------------------------------------------------------------- limits of money sent, the engine without a payout block, holds, receipts

test('the daily limits count money sent by the time of signing: an old backlog leaves at the pace of the limits', async () => {
  const f = await fixture();
  f.chain.balances.set(USDC + '|' + TREASURY, 0n);
  for (let i = 0; i < 15; i++) await f.request(await f.player(200_000_000n), 100_000_000n);
  await rejects(f.request(await f.player(200_000_000n), 100_000_000n), 409, /исчерпан/);
  for (let i = 0; i < 3; i++) { f.advance(MINUTE); await f.step(); }
  f.advance(24 * HOUR + 1);
  for (let i = 0; i < 15; i++) await f.request(await f.player(200_000_000n), 100_000_000n);
  for (let i = 0; i < 3; i++) { f.advance(MINUTE); await f.step(); }
  f.chain.mint(USDC, TREASURY, 10_000_000_000n);
  for (let i = 0; i < 150; i++) { f.advance(2 * MINUTE); await f.step(); f.chain.mine(); f.chain.finalize(); }
  const sent = await f.db.prepare("SELECT coalesce(sum(amount_units),0)::text AS units,count(*) AS n FROM chain_payouts WHERE state IN ('sending','sent','paid')").get();
  assert.equal(BigInt(String(sent!.units)), PAYOUT.casinoDailyUnits, 'exactly the casino limit within 24 hours');
  assert.equal((await f.db.prepare("SELECT count(*) AS n FROM chain_payouts WHERE state='queued'").get())!.n, 15);
  const status = (await f.payouts.decorate(EMPTY_STATUS)).payouts!.networks[0];
  assert.equal(status.wait?.reason, 'limit');
  assert.equal(status.limits?.casinoSentUnits, String(PAYOUT.casinoDailyUnits));
  assert.ok(chainAttention({ ...EMPTY_STATUS, payouts: (await f.payouts.decorate(EMPTY_STATUS)).payouts }, f.now).some(i => i.text.includes('суточный лимит')));
  assert.equal(f.codes('payout-limit').filter(a => a.params!.scope === 'casino').length, 1);
  // A day after the first signatures, the rest leaves.
  f.advance(24 * HOUR);
  for (let i = 0; i < 100; i++) { f.advance(2 * MINUTE); await f.step(); f.chain.mine(); f.chain.finalize(); }
  assert.equal((await f.db.prepare("SELECT count(*) AS n FROM chain_payouts WHERE state='paid'").get())!.n, 30);
  await f.audit();
});

test('the player limit at signing holds one player\'s backlog while the others go', async () => {
  const f = await multiPayoutFixture();
  f.chain.balances.set(USDC + '|' + TREASURY, 0n);
  const a = await f.player(2_000_000_000n), b = await f.player(200_000_000n);
  const early = [await f.request(a, 500_000_000n), await f.request(a, 500_000_000n)];
  for (let i = 0; i < 3; i++) { f.advance(MINUTE); await f.step(); }
  for (const p of early) await f.payouts.decide(randomUUID(), 'approve', command(p.id, a, 'Крупный вывод проверен'));
  f.advance(24 * HOUR + 1);
  const late = await f.request(a, 100_000_000n);
  const other = await f.request(b, 50_000_000n);
  for (let i = 0; i < 3; i++) { f.advance(MINUTE); await f.step(); }
  f.chain.mint(USDC, TREASURY, 10_000_000_000n);
  for (let i = 0; i < 30; i++) { f.advance(2 * MINUTE); await f.step(); f.chain.mine(); f.chain.finalize(); }
  assert.equal((await f.row(late.id)).state, 'queued', 'the player already got the daily limit');
  assert.equal((await f.row(other.id)).state, 'paid', 'another player is not held up');
  assert.equal(f.codes('payout-limit').filter(x => x.params!.scope === 'player' && x.params!.payout === late.id).length, 1);
  await f.audit();
});

/** The owner changes a limit in the cabinet from the number in force. */
async function setLimit(f: Fixture, name: 'payout-min' | 'player-day', units: bigint, reason = '') {
  const now = (await f.store.limits.status(() => undefined)).values.find(v => v.name === name)!;
  return f.payouts.setLimit(randomUUID(), { commandId: randomUUID(), name, network: f.network.id, fromUnits: now.units, units: String(units), reason });
}

test('a limit changed in the cabinet holds for the next request without a restart: the cashier shows it and refuses by it', async () => {
  const f = await fixture(), player = await f.player();
  await setLimit(f, 'payout-min', 20_000_000n);
  await setLimit(f, 'player-day', 700_000_000n, 'Крупные выигрыши');
  const told = (await f.payouts.player(player)).networks[0];
  assert.deepEqual([told.minUnits, told.maxUnits, told.dailyUnits, told.leftUnits], ['20000000', '700000000', '700000000', '700000000']);
  await rejects(f.request(player, 19_990_000n), 400, /Минимальная сумма вывода 20,00 USD/);
  await rejects(f.request(player, 700_010_000n), 400, /Максимальная сумма одного вывода 700,00 USD/);
  assert.equal((await f.request(player, 700_000_000n)).state, 'checking', 'more than the 500 of the settings file');
  // Lowered: the day already asked for counts against the new number.
  const other = await f.player();
  await f.request(other, 100_000_000n);
  await setLimit(f, 'player-day', 60_000_000n);
  f.config.playerDailyWithdrawals = 10;
  assert.equal((await f.payouts.player(other)).networks[0].leftUnits, '0');
  await rejects(f.request(other, 20_000_000n), 409, /Превышен суточный лимит.+до 0,00 USD/);
  const status = await f.payouts.decorate(EMPTY_STATUS), card = status.payouts!.networks[0];
  assert.deepEqual([card.limits?.minUnits, card.limits?.maxUnits, card.limits?.playerDailyUnits, card.limits?.casinoDailyUnits], ['20000000', '60000000', '60000000', '1500000000']);
  assert.deepEqual(status.limits?.changes.map(c => [c.name, c.beforeUnits, c.units, c.reason]), [['player-day', '700000000', '60000000', ''],
    ['player-day', '500000000', '700000000', 'Крупные выигрыши'], ['payout-min', '1000000', '20000000', '']]);
  await f.audit();
});

test('every change of a limit is told to the owner once, a replayed command is not told again', async () => {
  const f = await fixture(), actor = randomUUID();
  const body = { commandId: randomUUID(), name: 'payout-min', network: f.network.id, fromUnits: '1000000', units: '10000000', reason: 'Запуск' };
  assert.equal((await f.payouts.setLimit(actor, body)).replayed, false);
  assert.equal((await f.payouts.setLimit(actor, body)).replayed, true);
  await setLimit(f, 'payout-min', 5_000_000n);
  const told = f.codes('limit-changed');
  assert.deepEqual(told.map(a => [a.network, a.params]), [[f.network.id, { name: 'payout-min', before: '1000000', after: '10000000' }],
    [f.network.id, { name: 'payout-min', before: '10000000', after: '5000000' }]]);
  assert.equal(Number((await f.db.prepare("SELECT count(*) AS n FROM chain_alerts WHERE code='limit-changed'").get())!.n), 2, 'saved at once: a restart does not lose the message');
  const rows = (await f.payouts.decorate(await f.store.status())).alerts.filter(a => a.code === 'limit-changed');
  assert.equal(rows.length, 2, 'two changes of one day stay two alerts');
  const text = chainAlertText(rows.find(r => r.params.after === '5000000')!, 'Base Sepolia', u => (Number(u) / 1e6).toFixed(2));
  assert.equal(text.title, 'Лимит кассы изменён в сети Base Sepolia. Наименьший вывод: 10.00 → 5.00 USD.');
  assert.match(text.advice, /Если это сделал не ты, смени пароль/);
});

test('an accepted withdrawal above a limit lowered since is not held for ever: it leaves as the only one of its 24 hours', async () => {
  const f = await multiPayoutFixture();
  f.chain.balances.set(USDC + '|' + TREASURY, 0n);
  const a = await f.player(2_000_000_000n), big = await f.request(a, 400_000_000n), small = await f.request(a, 50_000_000n);
  for (let i = 0; i < 3; i++) { f.advance(MINUTE); await f.step(); }
  await f.payouts.decide(randomUUID(), 'approve', command(big.id, a, 'Крупный вывод проверен'));
  await setLimit(f, 'player-day', 100_000_000n);
  f.chain.mint(USDC, TREASURY, 10_000_000_000n);
  await f.drive(12);
  const states = async () => [(await f.row(big.id)).state, (await f.row(small.id)).state].sort();
  assert.deepEqual(await states(), ['paid', 'queued'], 'one of the two left, the other waits for the next day');
  f.advance(24 * HOUR);
  await f.drive(12);
  assert.deepEqual(await states(), ['paid', 'paid']);
  await f.audit();
});

test('a payout block removed from the settings closes the network to new requests only: open payouts are still followed and decided', async () => {
  const f = await multiPayoutFixture();
  const player = await f.player(500_000_000n);
  const sending = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  const waiting = await f.request(player, 150_000_000n);
  await f.step();
  assert.deepEqual([(await f.row(sending.id)).state, (await f.row(waiting.id)).state], ['sending', 'approval']);
  const { payout: _removed, ...bare } = f.network;
  const config: ChainGatewayConfig = { ...f.config, networks: [bare as ChainNetwork] };
  const made = createChainPayouts(Object.create(f.store, { config: { value: config } }) as ChainDepositStore, f.wallet, {});
  assert.ok(made instanceof ChainPayouts, 'made whenever the gateway database exists');
  assert.equal((await made.player(player)).payouts.length, 2);
  assert.equal((await made.player(player)).enabled, false);
  const engine = new ChainPayouts(f.store, f.wallet, config, () => ({ primary: f.primary, secondary: f.secondary }), SIGNER, { sanctions: f.sanctions, risk: null },
    () => f.now, () => {});
  await rejects(engine.create(player, { id: randomUUID(), network: 'base-sepolia', token: 'USDC', address: PLAYER_WALLET, amountUnits: '1000000' }), 503);
  for (let i = 0; i < 4; i++) { f.advance(2 * MINUTE); f.chain.mine(); f.chain.finalize(); await engine.step(); }
  assert.equal((await f.row(sending.id)).state, 'paid');
  assert.equal((await engine.cancel(player, waiting.id)).state, 'cancelled');
  assert.deepEqual(await f.balance(player), { available: 490_000_000n, reserved: 0n });
  await f.audit();
});

test('a hold that comes while the providers are asked stops an automatically approved payout in the signing write', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 10_000_000n);
  const nonce = f.primary.nonce.bind(f.primary);
  let injected = false;
  f.primary.nonce = async (address: string, tag: 'latest' | 'finalized') => {
    if (!injected && (await f.row(view.id)).state === 'queued') { injected = true; await hold(f, player); }
    return nonce(address, tag);
  };
  f.advance(MINUTE); await f.step();
  assert.ok(injected);
  const row = await f.row(view.id);
  assert.deepEqual([row.state, JSON.parse(row.review)], ['approval', ['hold']]);
  assert.equal(f.chain.sent.length, 0);
  assert.equal((await f.txs(view.id)).length, 0);
  assert.equal(f.codes('payout-approval').filter(a => a.params!.reasons === 'hold').length, 1);
  await f.audit();
});

test('a final transaction without the exact transfer keeps the money reserved and goes to the owner, who decides', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  const hash = f.chain.mine()!;
  // A token that answers false instead of reverting: status 1, no Transfer, nothing moved.
  const receipt = f.chain.receipts.get(hash)!;
  f.chain.receipts.set(hash, { ...receipt, logs: [], firstLogIndex: -1 });
  f.chain.balances.set(USDC + '|' + PLAYER_WALLET, 0n);
  f.chain.finalize();
  for (let i = 0; i < 4; i++) { f.advance(2 * MINUTE); await f.step(); }
  const row = await f.row(view.id);
  assert.deepEqual([row.state, JSON.parse(row.review)], ['approval', ['log']]);
  assert.deepEqual(JSON.parse(row.evidence), { kind: 'log', txHash: hash, block: Number(receipt.blockNumber) });
  assert.deepEqual(await f.balance(player), { available: 290_000_000n, reserved: 10_000_000n });
  assert.equal((await f.operation(view.id)).state, 'approval');
  assert.equal(f.codes('payout-log').length, 1);
  assert.match(alertText(f.codes('payout-log')[0]).advice, /остаются в резерве/);
  await rejects(f.payouts.cancel(player, view.id), 409);
  // The explorer shows nothing arrived: the owner rejects, the chain search agrees, the money returns.
  assert.equal((await f.payouts.decide(randomUUID(), 'reject', command(view.id, player, 'Монеты не дошли'))).payout.state, 'rejected');
  assert.deepEqual(await f.balance(player), { available: 300_000_000n, reserved: 0n });
  const next = await f.request(player, 10_000_000n);
  await paid(f, next.id);
  assert.equal(Number((await f.row(next.id)).nonce), 1);
  await f.audit();
});

test('a reverted transfer returns the money only after the chain search finds no other transfer of the payout', async () => {
  const f = await fixture();
  const player = await f.player(300_000_000n);
  f.chain.reverting.add(USDC);
  const view = await f.request(player, 50_000_000n);
  f.advance(MINUTE); await f.step();
  f.chain.mine(); f.chain.finalize();
  f.primary.failing.add('transfers');
  for (let i = 0; i < 3; i++) { f.advance(2 * MINUTE); await f.step(); }
  assert.equal((await f.row(view.id)).state, 'sent', 'no refund without the search');
  f.primary.failing.clear();
  f.advance(2 * MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'failed');
  assert.deepEqual(await f.balance(player), { available: 300_000_000n, reserved: 0n });
  await f.audit();
});

// ---------------------------------------------------------------- addresses, sanctions, amounts, L1 fee, gas ceiling

test('the requester\'s own deposit address is refused before the gateway gave it out; an address that became a deposit address stops approval and signing', async () => {
  const f = await multiPayoutFixture();
  const player = await f.player(500_000_000n), owner = randomUUID();
  await rejects(f.request(player, 2_000_000n, { address: checksumAddress(depositAddressForAccount(FACTORY, player)) }), 400, /нельзя/);
  const someone = async () => { const id = randomUUID(); await f.db.prepare('INSERT INTO accounts VALUES (?)').run(id); return id; };
  const give = (account: string, address: string) =>
    f.db.prepare('INSERT INTO chain_addresses(network,account_id,address,created_at) VALUES (?,?,?,?)').run('base-sepolia', account, address, f.now);
  const first = await someone(), later = depositAddressForAccount(FACTORY, first);
  const big = await f.request(player, 150_000_000n, { address: later });
  await f.step();
  assert.equal((await f.row(big.id)).state, 'approval');
  await give(first, later);
  await rejects(f.payouts.decide(owner, 'approve', command(big.id, player)), 409, /адрес пополнения/);
  const second = await someone(), soon = depositAddressForAccount(FACTORY, second);
  f.chain.balances.set(USDC + '|' + TREASURY, 0n);
  const small = await f.request(player, 10_000_000n, { address: soon });
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(small.id)).state, 'queued');
  await give(second, soon);
  f.chain.mint(USDC, TREASURY, 1_000_000_000n);
  f.advance(10 * MINUTE); await f.step();
  const row = await f.row(small.id);
  assert.deepEqual([row.state, row.end_reason], ['rejected', 'check-address']);
  assert.equal(f.chain.sent.length, 0);
  await f.audit();
});

const KMS: PayoutSigner = { address: SIGNER.address, kind: 'kms', sign: digest => SIGNER.sign(digest) };

/** The official lists as payouts see them (sanctions.test.ts covers the lists themselves). */
function officialLists(listed: string[] = []) {
  const lists = { usable: true, listed, check: (address: string) => lists.listed.includes(address) ? true : lists.usable ? false : 'failed' as const, status: () => [] };
  return { lists, official: { check: lists.check, usable: () => lists.usable, status: lists.status } as unknown as OfficialSanctions };
}

test('an address on an official list is refused also while the list is stale', async () => {
  const { lists, official } = officialLists([PLAYER_WALLET]);
  const f = await fixture({ official });
  lists.usable = false;
  const view = await f.request(await f.player(100_000_000n), 10_000_000n);
  await f.step();
  assert.deepEqual([(await f.row(view.id)).state, (await f.row(view.id)).end_reason], ['rejected', 'check-sanctions']);
  await f.audit();
});

test('a skipped risk check is refused on a production chain id by the payouts themselves too', async () => {
  const f = await fixture({ chainId: 8453, id: 'base', signer: KMS, official: officialLists().official });
  assert.equal(f.network.payout!.risk, 'testnet-skip');
  const player = await f.player(100_000_000n);
  await rejects(f.request(player, 10_000_000n), 503);
  await f.step();
  const alert = f.codes('payout-settings')[0];
  assert.equal(alert.params!.cause, 'settings');
  assert.match(String(alert.params!.detail), /payout\.risk/);
});

test('amounts in player messages are exact and written as the Russian cashier writes them: a minimum rounds up, a maximum and what is left round down', async () => {
  const f = await multiPayoutFixture({ payout: { minUnits: 1_000_001n, maxUnits: 500_009_999n, playerDailyUnits: 1_000_009_999n } });
  const player = await f.player(2_000_000_000n);
  await rejects(f.request(player, 1_000_000n), 400, /^Минимальная сумма вывода 1,01 USD\.$/);
  await rejects(f.request(player, 500_010_000n), 400, /^Максимальная сумма одного вывода 500,00 USD\.$/);
  await f.request(player, 500_000_000n);
  await f.request(player, 400_000_000n);
  await rejects(f.request(player, 100_010_000n), 409, /Сейчас можно вывести до 100,00 USD\.$/);
  // Thousands are split by a no-break space, as the browser's ru-RU numbers are.
  assert.deepEqual([payoutUsd(10n ** 20n + 1n, 'up'), payoutUsd(10n ** 20n + 9_999n, 'down'), payoutUsd(0n, 'up'), payoutUsd(1_234_560_000n, 'down')],
    ['100\u00a0000\u00a0000\u00a0000\u00a0000,01', '100\u00a0000\u00a0000\u00a0000\u00a0000,00', '0,00', '1\u00a0234,56']);
  assert.equal(payoutUsd(1_234_560_000n, 'down'), (1234).toLocaleString('ru-RU') + ',56');
});

test('«Не отправлять заявку»: a void id refuses the request later, a request that made a payout is answered with it, another player\'s id is refused', async () => {
  const f = await fixture();
  const player = await f.player(), other = await f.player();
  // Voided first: the request that arrives later is refused with a clear text and no money moves.
  const id = randomUUID();
  assert.deepEqual(await f.payouts.voidRequest(player, id), { voided: true, payout: null });
  assert.deepEqual(await f.payouts.voidRequest(player, id), { voided: true, payout: null }, 'the same void again answers the same');
  await rejects(f.request(player, 10_000_000n, { id }), 409, /^Эта заявка отменена, вывода по ней не будет\. Создай новую заявку\.$/);
  assert.equal(await f.db.prepare('SELECT 1 FROM chain_payouts WHERE id=?').get(id), undefined);
  assert.equal(await f.db.prepare('SELECT 1 FROM crypto_operations WHERE id=?').get(id), undefined);
  assert.deepEqual(await f.balance(player), { available: 1_000_000_000n, reserved: 0n });
  // The request reached the service first: the void answers with its payout, voids nothing, and the payout goes on.
  const made = await f.request(player, 20_000_000n);
  assert.deepEqual(await f.payouts.voidRequest(player, made.id), { voided: false, payout: made });
  assert.equal(await f.db.prepare('SELECT 1 FROM chain_payout_voids WHERE id=?').get(made.id), undefined);
  assert.deepEqual(await f.request(player, 20_000_000n, { id: made.id }), made, 'the request sent again still answers its payout');
  assert.deepEqual(await f.balance(player), { available: 980_000_000n, reserved: 20_000_000n });
  // Another player's id, with a payout or voided: nothing is shown, voided or reused.
  await rejects(f.payouts.voidRequest(other, made.id), 409, /^Номер заявки уже использован\.$/);
  await rejects(f.payouts.voidRequest(other, id), 409, /^Номер заявки уже использован\.$/);
  await rejects(f.request(other, 10_000_000n, { id }), 409, /^Номер заявки уже использован\.$/);
  assert.equal(await f.db.prepare('SELECT 1 FROM chain_payout_voids WHERE id=? AND account_id=?').get(made.id, other), undefined);
  assert.equal((await f.row(made.id)).state, 'checking');
  await rejects(f.payouts.voidRequest(player, 'not-a-request'), 400);
  // A void is never changed or removed.
  await assert.rejects(f.db.exec('DELETE FROM chain_payout_voids'), /immutable chain payout command/);
  await f.audit();
});

test('a void that meets a request still on its way: the request is refused inside the ledger lock, nothing is reserved', async () => {
  const f = await fixture();
  const player = await f.player(), id = randomUUID();
  // The request passed its first checks and waits for the finalized block when the player presses «Не отправлять заявку».
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), finalized = f.primary.finalized.bind(f.primary);
  f.primary.finalized = async () => { await gate; return finalized(); };
  const request = f.request(player, 10_000_000n, { id });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(await f.payouts.voidRequest(player, id), { voided: true, payout: null });
  release();
  await rejects(request, 409, /^Эта заявка отменена, вывода по ней не будет\. Создай новую заявку\.$/);
  assert.equal(await f.db.prepare('SELECT 1 FROM chain_payouts WHERE id=?').get(id), undefined);
  assert.deepEqual(await f.balance(player), { available: 1_000_000_000n, reserved: 0n });
  await f.audit();
});

test('on an OP Stack network the coin reserve includes the L1 data fee: short of it nothing is signed', async () => {
  const f = await fixture();
  f.chain.l1Fee = 5_000_000_000_000n;
  // Enough for the L2 gas of one payout (65 010 gas at 0.021 gwei), not with the L1 fee on top.
  f.chain.native.set(TREASURY, 2_000_000_000_000n);
  const player = await f.player(100_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.equal((await f.txs(view.id)).length, 0, 'nothing signed');
  const [alert] = f.codes('payout-gas-empty');
  assert.ok(BigInt(String(alert.params!.needed)) > 5_000_000_000_000n, 'the shortage shown includes the L1 fee');
  f.chain.native.set(TREASURY, 10n ** 16n);
  f.advance(10 * MINUTE);
  await paid(f, view.id);
  assert.equal(BigInt(String((await f.row(view.id)).fee_wei)), 50_000n * 11_000_000n + 5_000_000_000_000n, 'the fee recorded includes the L1 fee');
});

test('the gas ceiling of one payout is per network: Arbitrum takes a large estimate, elsewhere the payout waits with a truthful text', async () => {
  const f = await fixture();
  f.chain.gasEstimate = 310_000n;
  const player = await f.player(100_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'queued');
  const [alert] = f.codes('payout-estimate');
  assert.deepEqual([alert.params!.cause, alert.params!.gas, alert.params!.cap], ['gas', '403000', '400000']);
  const text = alertText(alert);
  assert.match(text.title, /требует 403000 газа, а на один вывод разрешено не больше 400000/);
  assert.ok(!/паузе|заморожен/.test(text.advice));
  assert.equal((await f.payouts.decorate(EMPTY_STATUS)).payouts!.networks[0].wait?.reason, 'gas-cap');

  // At the very limit there is no room for the units a repeated signature adds: it waits with the same text instead of failing.
  const edge = await fixture();
  edge.chain.gasEstimate = 307_690n;
  const last = await edge.request(await edge.player(100_000_000n), 10_000_000n);
  edge.advance(MINUTE); await edge.step();
  assert.deepEqual([(await edge.row(last.id)).state, edge.codes('payout-estimate').map(a => a.params!.gas)], ['queued', ['399997']]);

  // The first payout to a wallet without the coin: 240 641 with a plain coin, 23 500 more with the USDT of Polygon (27.12.2026).
  const first = await fixture();
  first.chain.gasEstimate = 264_200n;
  const newcomer = await first.request(await first.player(100_000_000n), 10_000_000n);
  first.advance(MINUTE); await first.step();
  assert.deepEqual([(await first.row(newcomer.id)).state, Number((await first.row(newcomer.id)).gas_limit)], ['sending', 343_460]);

  const g = await fixture({ id: 'arbitrum-sepolia', chainId: 421614 });
  g.chain.gasEstimate = 400_000n;
  const someone = await g.player(100_000_000n);
  const arbitrum = await g.request(someone, 10_000_000n);
  g.advance(MINUTE); await g.step();
  assert.equal((await g.row(arbitrum.id)).state, 'sending');
  assert.equal(Number((await g.row(arbitrum.id)).gas_limit), 520_000);
  await paid(g, arbitrum.id);
});

test('after restore a transfer missing from the database prevents every unsigned refund', async () => {
  for (const action of ['cancel', 'reject', 'blacklist'] as const) {
    const f = await fixture(), player = await f.player(100_000_000n);
    const view = await f.request(player, 30_000_000n);
    const lost = f.chain.mineForeign({ token: USDC, to: PLAYER_WALLET, raw: 30_000_000n });
    f.chain.finalize();
    if (action === 'cancel') await rejects(f.payouts.cancel(player, view.id), 409);
    if (action === 'reject') await rejects(f.payouts.decide(randomUUID(), 'reject', command(view.id, player)), 409);
    if (action === 'blacklist') { f.chain.listed.add(USDC + '|' + PLAYER_WALLET); await f.step(); }
    const row = await f.row(view.id);
    assert.equal(row.state, 'approval', action);
    assert.equal(JSON.parse(row.evidence).txHash, lost);
    assert.deepEqual(await f.balance(player), { available: 70_000_000n, reserved: 30_000_000n });
    assert.equal(f.chain.sent.length, 0);
    await f.audit();
  }
});

test('a provider outage cannot authorize an unsigned refund, a retry works once', async () => {
  const f = await fixture(), player = await f.player(100_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.secondary.failing.add('transfers');
  await rejects(f.payouts.cancel(player, view.id), 503);
  await rejects(f.payouts.decide(randomUUID(), 'reject', command(view.id, player)), 503);
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  f.secondary.failing.clear();
  assert.equal((await f.payouts.cancel(player, view.id)).state, 'cancelled');
  f.primary.failing.add('transfers');
  assert.equal((await f.payouts.cancel(player, view.id)).state, 'cancelled');
  assert.deepEqual(await f.balance(player), { available: 100_000_000n, reserved: 0n });
  await f.audit();
});

test('near the provider budget only the in-flight payout continues, queued work resumes after reset', async () => {
  const f = await multiPayoutFixture(), player = await f.player();
  let percent = 89;
  f.store.budgetUsedPercent = () => percent;
  const first = await f.request(player, 10_000_000n);
  await f.step();
  assert.equal((await f.row(first.id)).state, 'sending');
  const second = await f.request(player, 20_000_000n);
  percent = 90;
  await f.drive();
  assert.equal((await f.row(first.id)).state, 'paid');
  assert.equal((await f.row(second.id)).state, 'checking');
  assert.equal(f.chain.sent.length, 1);
  assert.equal((await f.payouts.decorate(EMPTY_STATUS)).payouts!.networks[0].wait?.reason, 'budget');
  f.primary.calls.length = f.secondary.calls.length = 0;
  f.advance(60 * MINUTE); await f.step();
  assert.equal(f.primary.calls.length + f.secondary.calls.length, 0);
  percent = 0;
  await paid(f, second.id);
  await f.audit();
});

test('shortage of USDC does not block USDT or reorder USDC', async () => {
  const f = await multiPayoutFixture(), player = await f.player();
  f.chain.balances.set(USDC + '|' + TREASURY, 5_000_000n);
  const first = await f.request(player, 20_000_000n);
  f.advance(10);
  const small = await f.request(player, 2_000_000n);
  f.advance(10);
  const other = await f.request(player, 10_000_000n, { token: 'USDT' });
  await f.drive(8);
  assert.equal((await f.row(other.id)).state, 'paid');
  assert.equal((await f.row(first.id)).state, 'queued');
  assert.equal((await f.row(small.id)).state, 'queued');
  assert.equal(f.chain.sent.length, 1);
  f.chain.mint(USDC, TREASURY, 100_000_000n);
  await f.drive(10);
  assert.equal((await f.row(first.id)).state, 'paid');
  assert.equal((await f.row(small.id)).state, 'paid');
  assert.ok(Number((await f.row(first.id)).nonce) < Number((await f.row(small.id)).nonce));
  await f.audit();
});

test('MistTrack diagnostics hide the key even when inspection bypasses custom formatting', async () => {
  const { inspect } = await import('node:util');
  const key = 'demo_private_marker';
  const scorer = new MistTrackScorer(key);
  assert.equal(inspect(scorer), '[misttrack]');
  assert.ok(!inspect(scorer, { showHidden: true, customInspect: false }).includes(key));
  assert.ok(!JSON.stringify(scorer).includes(key));
});

test('a concurrent signing at the last refund query wins against a stale cancel or rejection', async () => {
  for (const action of ['cancel', 'reject']) {
    const f = await fixture(), player = await f.player(100_000_000n);
    const view = await f.request(player, 20_000_000n);
    const transfers = f.secondary.transfers.bind(f.secondary);
    let injected = false;
    f.secondary.transfers = async filter => {
      const logs = await transfers(filter);
      if (!injected) { injected = true; await f.step(); }
      return logs;
    };
    if (action === 'cancel') await rejects(f.payouts.cancel(player, view.id), 409);
    else await rejects(f.payouts.decide(randomUUID(), 'reject', command(view.id, player)), 409);
    assert.equal(injected, true);
    assert.equal((await f.row(view.id)).state, 'sending');
    assert.deepEqual(await f.balance(player), { available: 80_000_000n, reserved: 20_000_000n });
    await paid(f, view.id);
    assert.deepEqual(await f.balance(player), { available: 80_000_000n, reserved: 0n });
    assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 20_000_000n);
    await f.audit();
  }
});

test('wrong chain and a provider behind the creation block cannot authorize a refund', async () => {
  const f = await fixture(), player = await f.player(100_000_000n);
  const view = await f.request(player, 20_000_000n);
  const chainId = f.secondary.chainId.bind(f.secondary);
  f.secondary.chainId = async () => 1;
  await rejects(f.payouts.cancel(player, view.id), 503);
  f.secondary.chainId = chainId;
  f.secondary.blockNumber = async () => 0n;
  await rejects(f.payouts.decide(randomUUID(), 'reject', command(view.id, player)), 503);
  assert.deepEqual(await f.balance(player), { available: 80_000_000n, reserved: 20_000_000n });
  await f.audit();
});

// ---------------------------------------------------------------- the chain search before money returns

const logQueries = (rpc: FakeRpc) => rpc.calls.filter(c => c === 'transfers').length;
const engineWith = (f: Fixture, config: ChainGatewayConfig) => new ChainPayouts(f.store, f.wallet, config, () => ({ primary: f.primary, secondary: f.secondary }),
  SIGNER, { sanctions: f.sanctions, risk: null }, () => f.now, () => {});

// Base Sepolia in the test settings makes a block every 0.2 s with maxBlockRange 200, and its final block lags tens of minutes: thousands of
// blocks. Here 6 000 blocks are 12 ranges of 500, more than a search of final blocks may spend while someone waits (INLINE_SCAN_QUERIES).
const LAG = 6_000n;
// A final block that stopped while the head goes on: 120 ranges after it, more than UNFINAL_SCAN_QUERIES.
const STALL = 60_000n;
const BAD = '0x00000000000000000000000000000000000000b1';
const lagged = (f: Fixture, lag: bigint) => { f.chain.lag = lag; f.chain.head = f.chain.final + lag; };
/** A step, then 300 new blocks of which as many become final as the lag allows. */
const tick = async (f: Fixture, ms = 2 * MINUTE) => { f.advance(ms); await f.step(); f.chain.head += 300n; f.chain.finalize(); };
const chainCalls = (f: Fixture, methods: string[]) => [f.primary, f.secondary].reduce((n, rpc) => n + rpc.calls.filter(c => methods.includes(c)).length, 0);

test('a cancel after a long wait costs a fixed number of requests: the background search covers the history once, in bounded steps', async () => {
  const f = await fixture(), player = await f.player(), other = await f.player();
  delete f.config.autoApproveEnabled;
  const old = await f.request(player, 10_000_000n);
  await f.drive(1);
  assert.equal((await f.row(old.id)).state, 'approval');
  // Ten days waiting for the owner on a 2-second chain: about 432 000 blocks, 865 eth_getLogs ranges of 500 per provider for a full search.
  f.chain.head += 432_000n; f.chain.finalize();
  f.network.dailyRequestBudget = { primary: 10_000, secondary: 10_000 };
  let before = logQueries(f.primary);
  for (let i = 0; i < 3; i++) await rejects(f.payouts.cancel(player, old.id), 503, /^Проверка перевода в сети ещё идёт\. Попробуй отменить через несколько минут/);
  assert.equal(logQueries(f.primary) - before, 0, 'a cancel that cannot finish within its share searches nothing');
  assert.deepEqual(await f.balance(player), { available: 990_000_000n, reserved: 10_000_000n });
  // The worker searches the history for every waiting payout at once, a bounded part per step, until it reaches the final block.
  let steps = 0;
  while (BigInt((await f.row(old.id)).scanned_block ?? -1) < f.chain.final && steps < 100) {
    before = logQueries(f.primary);
    f.advance(MINUTE); await f.step();
    steps++;
    assert.ok(logQueries(f.primary) - before <= ADVANCE_SCAN_QUERIES, 'one step searches at most its share');
  }
  assert.equal(BigInt((await f.row(old.id)).scanned_block), f.chain.final);
  assert.ok(steps > 1 && steps <= 50, String(steps));
  // A few new blocks later the cancel searches only those.
  f.chain.head += 1_200n; f.chain.finalize();
  before = logQueries(f.primary);
  assert.equal((await f.payouts.cancel(player, old.id)).state, 'cancelled');
  assert.ok(logQueries(f.primary) - before <= 3, String(logQueries(f.primary) - before));
  assert.deepEqual(await f.balance(player), { available: 1_000_000_000n, reserved: 0n });
  // One player's waiting payout cannot stop payouts for everyone.
  assert.ok(f.store.budgetUsedPercent(f.network) < 90, String(f.store.budgetUsedPercent(f.network)));
  await f.request(other, 1_000_000n);
  await f.audit();
});

test('a provider that refuses in the middle of the background search costs one range: the next step goes on from the last one both answered', async () => {
  const f = await fixture(), player = await f.player();
  delete f.config.autoApproveEnabled;
  const old = await f.request(player, 10_000_000n);
  await f.drive(1);
  const range = BigInt(f.network.maxBlockRange), scanned = async () => BigInt((await f.row(old.id)).scanned_block ?? -1);
  const start = await scanned();
  f.chain.head += range * 6n; f.chain.finalize();
  // The second provider refuses every third request of the search: a search of six ranges never gets through in one piece.
  const transfers = f.secondary.transfers.bind(f.secondary);
  let asked = 0;
  f.secondary.transfers = async filter => { if (++asked % 3 === 0) throw new ChainRpcError('eth_getLogs failed: HTTP 429', 'transport'); return transfers(filter); };
  f.advance(ADVANCE_SCAN_MS); await f.step();
  const first = await scanned();
  assert.ok(first > start && first < f.chain.final, `${start} ${first} ${f.chain.final}`);
  let steps = 1;
  for (; await scanned() < f.chain.final && steps < 10; steps++) { f.advance(PAYOUT_RETRY_MS); await f.step(); }
  assert.equal(await scanned(), f.chain.final);
  assert.ok(steps <= 4, String(steps));
  // The primary answered a range the second provider refused: nothing of it counts as proven.
  f.chain.head += range; f.chain.finalize();
  const before = await scanned();
  f.secondary.transfers = async () => { throw new ChainRpcError('eth_getLogs failed: HTTP 429', 'transport'); };
  f.advance(ADVANCE_SCAN_MS); await f.step();
  assert.equal(await scanned(), before);
});

test('an approved payout nobody sends is told to the owner after ten minutes, with the reason, and only while the network sends nothing', async () => {
  const f = await multiPayoutFixture(), player = await f.player();
  const first = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(first.id)).state, 'sending');
  const second = await f.request(player, 20_000_000n);
  // The second one waits for the first, however long that takes: it is its turn that has not come.
  for (let i = 0; i < 20; i++) { f.advance(MINUTE); await f.step(); }
  assert.deepEqual(f.codes('payout-slow'), []);
  f.chain.mine(); f.chain.finalize(); f.primary.failing.add('estimateGas');
  for (let i = 0; i < 4; i++) { f.advance(MINUTE); await f.step(); }
  assert.equal((await f.row(first.id)).state, 'paid');
  assert.equal((await f.row(second.id)).state, 'queued');
  const since = f.now;
  while (!f.codes('payout-slow').length && f.now - since < 3 * PAYOUT_SLOW_MS) { f.advance(MINUTE); await f.step(); }
  assert.ok(f.now - since > PAYOUT_SLOW_MS - 5 * MINUTE && f.now - since <= PAYOUT_SLOW_MS, String((f.now - since) / MINUTE));
  const [slow] = f.codes('payout-slow');
  assert.deepEqual({ ...slow.params }, { payout: second.id, units: '20000000', token: 'USDC', reason: 'retry', minutes: 10, waiting: 1 });
  const text = chainAlertText({ id: 1, day: '', network: 'base-sepolia', key: '', code: 'payout-slow', params: slow.params!, firstAt: 0, lastAt: 0, repeats: 1 }, 'Base Sepolia', u => (Number(u) / 1e6).toFixed(2));
  assert.equal(text.title, 'Сеть Base Sepolia: одобренный вывод на 20.00 USDC не уходит уже 10 мин.');
  assert.match(text.advice, /Не отправляй их вручную/);
  // It goes by itself once the provider answers, and the time starts anew for the next one.
  f.primary.failing.clear();
  await paid(f, second.id);
  f.alerts.length = 0;
  f.advance(PAYOUT_SLOW_MS); await f.step();
  assert.deepEqual(f.codes('payout-slow'), []);
  await f.audit();
});

test('a wait with an alert of its own is not told twice, and one for the finality of a deposit is told later', async () => {
  const short = await fixture(), player = await short.player();
  short.chain.balances.set(USDC + '|' + TREASURY, 5_000_000n);
  await short.request(player, 20_000_000n);
  for (let i = 0; i < 30; i++) { short.advance(MINUTE); await short.step(); }
  assert.ok(short.codes('payout-tokens').length > 0);
  assert.deepEqual(short.codes('payout-slow'), []);
  // A payout whose token left the settings: the owner hears which one, at once.
  const gone = await fixture(), view = await gone.request(await gone.player(), 20_000_000n);
  gone.primary.failing.add('estimateGas');
  for (let i = 0; i < 3; i++) { gone.advance(MINUTE); await gone.step(); }
  assert.equal((await gone.row(view.id)).state, 'queued');
  gone.network.tokens = gone.network.tokens.filter(t => t.symbol !== 'USDC');
  gone.advance(2 * MINUTE); await gone.step();
  assert.deepEqual(gone.codes('payout-estimate').map(a => a.params), [{ payout: view.id, cause: 'token', token: 'USDC' }]);
  // One a check refuses is not going to be sent, and the alert must not promise that.
  const held = await fixture(), hit = await held.request(await held.player(), 20_000_000n);
  held.primary.failing.add('estimateGas');
  for (let i = 0; i < 3; i++) { held.advance(MINUTE); await held.step(); }
  assert.equal((await held.row(hit.id)).state, 'queued');
  const waits = (held.payouts as unknown as { hitWaits: Map<string, object> }).hitWaits;
  waits.set(hit.id, { network: held.network.id, check: 'blacklist', cause: 'finality', since: held.now, retryAt: Infinity });
  for (let i = 0; i < 20; i++) { held.advance(MINUTE); await held.step(); }
  assert.ok(waits.has(hit.id));
  assert.deepEqual(held.codes('payout-slow'), []);
  assert.ok(PAYOUT_SLOW_DEPOSIT_MS >= 45 * MINUTE);
});

test('concurrent cancels of one payout share one search of the chain', async () => {
  const f = await fixture(), player = await f.player();
  delete f.config.autoApproveEnabled;
  const view = await f.request(player, 10_000_000n);
  await f.drive(1);
  // 3 001 blocks since the block already proven free of the payout: 7 ranges of 500, within a cancel's share.
  f.chain.head += 3_000n; f.chain.finalize();
  const before = logQueries(f.primary);
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => f.payouts.cancel(player, view.id)));
  assert.ok(results.every(r => r.status === 'fulfilled' && r.value.state === 'cancelled'), JSON.stringify(results));
  assert.equal(logQueries(f.primary) - before, 7, 'twelve cancels, one search');
  assert.deepEqual(await f.balance(player), { available: 1_000_000_000n, reserved: 0n });
  await f.audit();
});

test('a transfer after the proven block, as a newer database made before a restore, still stops a cancel and a rejection', async () => {
  for (const action of ['cancel', 'reject'] as const) {
    const f = await fixture(), player = await f.player(100_000_000n);
    delete f.config.autoApproveEnabled;
    const view = await f.request(player, 30_000_000n);
    await f.drive(3);
    f.advance(2 * MINUTE); await f.step();
    const proven = BigInt((await f.row(view.id)).scanned_block);
    assert.equal(proven, f.chain.final, 'the worker proved every final block');
    assert.ok(proven >= BigInt((await f.row(view.id)).created_block));
    // The payout as the newer database paid it, in the very next block, with this backup proving only up to `proven`; not final yet.
    const lost = f.chain.mineForeign({ token: USDC, to: PLAYER_WALLET, raw: 30_000_000n });
    assert.equal(f.chain.receipts.get(lost)!.blockNumber, proven + 1n);
    f.chain.head += 20n;
    // The worker proves only final blocks: the newer transfer stays after its proof and is searched by the cancel itself.
    f.advance(2 * MINUTE); await f.step();
    assert.equal(BigInt((await f.row(view.id)).scanned_block), proven);
    if (action === 'cancel') await rejects(f.payouts.cancel(player, view.id), 409, /^Похожий перевод уже есть в сети/);
    else await rejects(f.payouts.decide(randomUUID(), 'reject', command(view.id, player)), 409, /В сети есть перевод из кошелька казино/);
    const row = await f.row(view.id);
    assert.equal(row.state, 'approval', action);
    assert.equal(JSON.parse(row.evidence).txHash, lost);
    assert.deepEqual(await f.balance(player), { available: 70_000_000n, reserved: 30_000_000n });
    await f.audit();
  }
  // Once final, the worker finds such a transfer by itself as well.
  const g = await fixture(), someone = await g.player(100_000_000n);
  delete g.config.autoApproveEnabled;
  const waiting = await g.request(someone, 30_000_000n);
  await g.drive(2);
  const found = g.chain.mineForeign({ token: USDC, to: PLAYER_WALLET, raw: 30_000_000n });
  g.chain.finalize();
  g.advance(ADVANCE_SCAN_MS); await g.step();
  assert.equal(JSON.parse((await g.row(waiting.id)).evidence).txHash, found);
  assert.equal(g.codes('payout-found').length, 1);
  assert.deepEqual(await g.balance(someone), { available: 70_000_000n, reserved: 30_000_000n });
  await g.audit();
});

test('a cancel and a rejection at the end of the request budget answer in plain words and keep the reserve', async () => {
  const f = await fixture(), player = await f.player(100_000_000n);
  delete f.config.autoApproveEnabled;
  const view = await f.request(player, 10_000_000n);
  await f.drive(1);
  let percent = 100;
  f.store.budgetUsedPercent = () => percent;
  const before = f.primary.calls.length;
  await rejects(f.payouts.cancel(player, view.id), 503, /^Сеть сегодня перегружена, проверить перевод сейчас нельзя/);
  await rejects(f.payouts.decide(randomUUID(), 'reject', command(view.id, player)), 503, /^Суточный лимит запросов к провайдерам сети почти исчерпан/);
  assert.equal(f.primary.calls.length, before, 'no request at 100%');
  // Past 90% a short search is still made; a long one waits for the new day, as the background search does.
  percent = 95;
  f.chain.head += 20_000n; f.chain.finalize();
  await rejects(f.payouts.cancel(player, view.id), 503, /^Сеть сегодня перегружена/);
  f.chain.head = f.chain.final = BigInt((await f.row(view.id)).scanned_block) + 100n;
  assert.equal((await f.payouts.cancel(player, view.id)).state, 'cancelled');
  assert.deepEqual(await f.balance(player), { available: 100_000_000n, reserved: 0n });
  await f.audit();
});

test('a provider failure while a check hit searches the chain keeps that payout waiting and the step goes on with the next', async () => {
  const f = await fixture(), listed = await f.player(), clean = await f.player();
  const BAD = '0x00000000000000000000000000000000000000b1';
  f.chain.listed.add(USDC + '|' + BAD);
  const hit = await f.request(listed, 10_000_000n, { address: BAD });
  f.advance(1);
  const next = await f.request(clean, 10_000_000n);
  f.primary.failing.add('transfers');
  await f.step();
  const row = await f.row(hit.id);
  assert.equal(row.state, 'checking', 'the hit keeps its reserve while the chain cannot be searched');
  assert.equal(Number(row.check_fails), 1);
  assert.equal(Number(row.next_check_at), f.now + MINUTE);
  assert.deepEqual(await f.balance(listed), { available: 990_000_000n, reserved: 10_000_000n });
  assert.notEqual((await f.row(next.id)).state, 'checking', 'the clean payout behind it is checked in the same step');
  assert.equal(f.codes('payout-step').filter(a => a.params!.detail === 'internal error').length, 0);
  assert.deepEqual(f.codes('payout-provider').map(a => a.params), [{ payout: hit.id, check: 'blacklist', cause: 'no-answer', role: 'primary' }]);
  assert.equal(alertText(f.codes('payout-provider')[0]).title, `Сеть Base Sepolia: адрес вывода ${hit.id.slice(0, 8)} в чёрном списке эмитента монеты, `
    + 'но вернуть деньги игроку пока нельзя: нет ответа от основного провайдера.');
  assert.ok(!JSON.stringify(f.alerts).includes('example'), 'the provider is named by its role, never its address');
  // The next try doubles the wait; once the provider answers, the hit is rejected and the money returns.
  f.advance(MINUTE); await f.step();
  assert.equal(Number((await f.row(hit.id)).next_check_at), f.now + 2 * MINUTE);
  f.primary.failing.clear();
  f.advance(2 * MINUTE); await f.step();
  assert.equal((await f.row(hit.id)).state, 'rejected');
  assert.deepEqual(await f.balance(listed), { available: 1_000_000_000n, reserved: 0n });
  await f.audit();
});

test('without its network in the settings, or with the gateway off, a waiting payout is not offered for cancel and the owner hears what to fix', async () => {
  const f = await fixture(), player = await f.player(), other = await f.player();
  delete f.config.autoApproveEnabled;
  const mine = await f.request(player, 10_000_000n);
  const theirs = await f.request(other, 20_000_000n);
  await f.drive(1);
  assert.equal((await f.txs(mine.id)).length, 0, 'never signed');
  const gone = /^Сети этого вывода нет в настройках шлюза\. Без проверки сети деньги игроку не вернуть: верни сеть в настройки/;
  // CHAIN_GATEWAY_ENABLED=false gives networks: [].
  const cases: [ChainGatewayConfig, RegExp][] = [[{ ...f.config, networks: [] }, gone], [{ ...f.config, networks: [{ ...f.network, chainId: 11155111 }] }, gone],
    [{ ...f.config, enabled: false, networks: [] }, /^Шлюз выключен\. Чтобы проверить перевод в сети и вернуть деньги игроку, включи шлюз/]];
  for (const [config, owner] of cases) {
    const engine = engineWith(f, config);
    const view = (await engine.player(player)).payouts.find(p => p.id === mine.id)!;
    assert.equal(view.cancellable, false, 'the cashier does not offer «Отменить»');
    assert.equal(view.text, PLAYER_LOCKED);
    assert.equal(view.text, 'Отменить этот вывод сейчас нельзя. Деньги остаются в резерве, решение примет администратор.');
    await rejects(engine.cancel(player, mine.id), 409, /^Отменить этот вывод сейчас нельзя\. Деньги остаются в резерве/);
    await rejects(engine.decide(randomUUID(), 'reject', command(theirs.id, other)), 409, owner);
    await rejects(engine.markPaid(randomUUID(), { ...command(theirs.id, other), txHash: '0x' + '1'.repeat(64) }), 409, owner);
  }
  assert.deepEqual(await f.balance(player), { available: 990_000_000n, reserved: 10_000_000n });
  assert.deepEqual(await f.balance(other), { available: 980_000_000n, reserved: 20_000_000n });
  // With the network back both work again.
  assert.equal((await f.payouts.player(player)).payouts[0].cancellable, true);
  assert.equal((await f.payouts.cancel(player, mine.id)).state, 'cancelled');
  await f.payouts.decide(randomUUID(), 'reject', command(theirs.id, other));
  assert.deepEqual(await f.balance(other), { available: 1_000_000_000n, reserved: 0n });
  await f.audit();
});

test('every answer a player gets when a cancel cannot go ahead is plain Russian with an English translation, no technical words', async () => {
  const f = await fixture(), player = await f.player(100_000_000n);
  delete f.config.autoApproveEnabled;
  const view = await f.request(player, 10_000_000n);
  await f.drive(1);
  const said: string[] = [];
  const hear = async (run: Promise<unknown>, status: number) => {
    await assert.rejects(run, (error: Error & { status?: number }) => { assert.equal(error.status, status, error.message); said.push(error.message); return true; });
  };
  f.secondary.failing.add('transfers');
  f.chain.head += 5n; f.chain.finalize();
  await hear(f.payouts.cancel(player, view.id), 503);
  f.secondary.failing.clear();
  f.chain.head += 20_000n; f.chain.finalize();
  await hear(f.payouts.cancel(player, view.id), 503);
  const percent = f.store.budgetUsedPercent;
  f.store.budgetUsedPercent = () => 100;
  await hear(f.payouts.cancel(player, view.id), 503);
  f.store.budgetUsedPercent = percent;
  // The background search catches up; then the network stops making blocks final while its head goes on.
  for (let i = 0; i < 3; i++) { f.advance(MINUTE); await f.step(); }
  f.chain.head += STALL;
  await hear(f.payouts.cancel(player, view.id), 503);
  const off = engineWith(f, { ...f.config, networks: [] });
  await hear(off.cancel(player, view.id), 409);
  said.push((await off.player(player)).payouts[0].text);
  assert.equal(new Set(said).size, 5, said.join('\n'));
  for (const text of said) {
    assert.ok(cashierEnglish[text], 'English for ' + text);
    assert.doesNotMatch(text, /провайдер|настройк|шлюз|chainId|RPC|Safe|блок|\u2014/i, text);
  }
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  await f.audit();
});

// ---------------------------------------------------------------- finality far behind the head

test('with finality far behind the head, a cancel and an owner rejection work once the background search has proven the final blocks', async () => {
  assert.ok(LAG > BigInt(INLINE_SCAN_QUERIES) * 500n && LAG < BigInt(UNFINAL_SCAN_QUERIES) * 500n);
  const f = await fixture(), player = await f.player(100_000_000n), other = await f.player(100_000_000n);
  delete f.config.autoApproveEnabled;
  lagged(f, LAG);
  const mine = await f.request(player, 10_000_000n), theirs = await f.request(other, 20_000_000n);
  for (let i = 0; i < 8; i++) await tick(f);
  f.advance(ADVANCE_SCAN_MS); await f.step();
  for (const id of [mine.id, theirs.id]) assert.equal(BigInt((await f.row(id)).scanned_block), f.chain.final, 'every final block is proven');
  assert.equal(f.chain.head - f.chain.final, LAG);
  // The blocks after the final one are never proven: the cancel searches them itself, 12 ranges of 500 at each provider.
  const before = logQueries(f.primary);
  assert.equal((await f.payouts.cancel(player, mine.id)).state, 'cancelled');
  assert.equal(logQueries(f.primary) - before, 12);
  await f.payouts.decide(randomUUID(), 'reject', command(theirs.id, other));
  assert.equal((await f.row(theirs.id)).state, 'rejected');
  assert.deepEqual(await f.balance(player), { available: 100_000_000n, reserved: 0n });
  assert.deepEqual(await f.balance(other), { available: 100_000_000n, reserved: 0n });
  await f.audit();
});

test('a check hit with finality far behind the head is rejected at once and the money returns', async () => {
  const f = await fixture(), player = await f.player(100_000_000n);
  f.chain.listed.add(USDC + '|' + BAD);
  lagged(f, LAG);
  const view = await f.request(player, 10_000_000n, { address: BAD });
  await tick(f);
  const row = await f.row(view.id);
  assert.deepEqual([row.state, row.end_reason], ['rejected', 'check-blacklist']);
  assert.deepEqual(f.codes('payout-hit').map(a => a.params!.payout), [view.id]);
  assert.deepEqual(await f.balance(player), { available: 100_000_000n, reserved: 0n });
  await f.audit();
});

test('a queued payout whose address became listed, with finality far behind the head, is rejected and the next payout of the network goes', async () => {
  const f = await fixture(), listed = await f.player(100_000_000n), clean = await f.player(100_000_000n);
  delete f.config.autoApproveEnabled;
  lagged(f, LAG);
  const a = await f.request(listed, 10_000_000n, { address: BAD });
  f.advance(1);
  const b = await f.request(clean, 10_000_000n);
  for (let i = 0; i < 3; i++) await tick(f);
  assert.deepEqual([(await f.row(a.id)).state, (await f.row(b.id)).state], ['approval', 'approval']);
  f.chain.listed.add(USDC + '|' + BAD);
  f.advance(RECHECK_MS + MINUTE);
  await f.payouts.decide(randomUUID(), 'approve', command(a.id, listed));
  await f.payouts.decide(randomUUID(), 'approve', command(b.id, clean));
  await tick(f);
  assert.deepEqual([(await f.row(a.id)).state, (await f.row(a.id)).end_reason], ['rejected', 'check-blacklist']);
  assert.deepEqual(await f.balance(listed), { available: 100_000_000n, reserved: 0n });
  await tick(f, MINUTE);
  assert.equal((await f.row(b.id)).state, 'sending');
  f.chain.mine();
  for (let i = 0; i < 40 && (await f.row(b.id)).state !== 'paid'; i++) await tick(f, MINUTE);
  assert.equal((await f.row(b.id)).state, 'paid');
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 10_000_000n);
  await f.audit();
});

test('a refused queued payout whose refund search is put off keeps its reserve and waits while the payouts behind it go', async () => {
  const f = await fixture(), listed = await f.player(100_000_000n), clean = await f.player(100_000_000n);
  delete f.config.autoApproveEnabled;
  const a = await f.request(listed, 10_000_000n, { address: BAD });
  f.advance(1);
  const b = await f.request(clean, 10_000_000n);
  await f.drive(2);
  f.chain.listed.add(USDC + '|' + BAD);
  f.advance(RECHECK_MS + MINUTE);
  await f.payouts.decide(randomUUID(), 'approve', command(a.id, listed));
  await f.payouts.decide(randomUUID(), 'approve', command(b.id, clean));
  // Finality stalls: the search before a's refund cannot be made (finality); a stays queued with its reserve, b is signed behind it.
  f.chain.head += STALL;
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(a.id)).state, 'queued');
  assert.deepEqual(await f.balance(listed), { available: 90_000_000n, reserved: 10_000_000n });
  assert.equal((await f.row(b.id)).state, 'sending');
  assert.equal(f.codes('payout-hit').length, 0);
  f.chain.mine();
  // After half an hour of waiting the owner hears why a's money does not return, also while b is in flight.
  for (let i = 0; i < 14; i++) { f.advance(2 * MINUTE); await f.step(); f.chain.head += 300n; }
  assert.equal(f.codes('payout-hit-wait').length, 0);
  f.advance(3 * MINUTE); await f.step();
  assert.deepEqual(f.codes('payout-hit-wait').map(x => x.params), [{ payout: a.id, check: 'blacklist', cause: 'finality' }]);
  assert.match(alertText(f.codes('payout-hit-wait')[0]).title, /в чёрном списке эмитента монеты, но вернуть деньги игроку пока нельзя: сеть давно не делает блоки окончательными\.$/);
  assert.deepEqual([(await f.row(a.id)).state, (await f.row(b.id)).state], ['queued', 'sent']);
  // Blocks become final again: b is paid, the background search proves the new final blocks, and a is rejected with its money back.
  f.chain.finalize();
  for (let i = 0; i < 30 && (await f.row(a.id)).state === 'queued'; i++) { f.advance(MINUTE); await f.step(); f.chain.head += 30n; f.chain.finalize(); }
  assert.deepEqual([(await f.row(a.id)).state, (await f.row(a.id)).end_reason, (await f.row(b.id)).state], ['rejected', 'check-blacklist', 'paid']);
  assert.deepEqual(await f.balance(listed), { available: 100_000_000n, reserved: 0n });
  assert.equal((await f.txs(a.id)).length, 0, 'never signed');
  await f.audit();
});

test('finality stalled: a cancel and a rejection say the network is not confirming, a check hit waits with its reserve and the owner hears after half an hour', async () => {
  const f = await fixture(), player = await f.player(100_000_000n), other = await f.player(100_000_000n), listed = await f.player(100_000_000n);
  delete f.config.autoApproveEnabled;
  const mine = await f.request(player, 10_000_000n), theirs = await f.request(other, 20_000_000n);
  await f.drive(2);
  f.chain.head += STALL;
  await rejects(f.payouts.cancel(player, mine.id), 503,
    /^Сеть сейчас не подтверждает переводы, проверить вывод нельзя\. Попробуй отменить позже\. Деньги остаются в резерве\.$/);
  await rejects(f.payouts.decide(randomUUID(), 'reject', command(theirs.id, other)), 503,
    /^Сеть давно не делает блоки окончательными: .+ Проверь состояние сети и её провайдеров .+ Деньги остаются в резерве\.$/);
  f.chain.listed.add(USDC + '|' + BAD);
  const hit = await f.request(listed, 10_000_000n, { address: BAD });
  // The first step puts the hit's search off; it is tried again after 1, 2, 4, 8 and 16 minutes.
  for (let i = 0; i < 14; i++) { f.advance(2 * MINUTE); await f.step(); f.chain.head += 300n; }
  assert.equal((await f.row(hit.id)).state, 'checking');
  assert.equal(Number((await f.row(hit.id)).check_fails), 5);
  assert.deepEqual(await f.balance(listed), { available: 90_000_000n, reserved: 10_000_000n });
  assert.equal(f.codes('payout-hit-wait').length, 0, 'not before half an hour');
  f.advance(4 * MINUTE); await f.step();
  assert.deepEqual(f.codes('payout-hit-wait').map(x => x.params), [{ payout: hit.id, check: 'blacklist', cause: 'finality' }]);
  assert.match(alertText(f.codes('payout-hit-wait')[0]).advice, /Деньги остаются в резерве/);
  // Gated like the provider alerts: the journal keeps one per ten minutes while it waits.
  f.advance(5 * MINUTE); await f.step();
  f.advance(6 * MINUTE); await f.step();
  await f.store.flush();
  assert.equal(Number((await f.db.prepare("SELECT repeats FROM chain_alerts WHERE code='payout-hit-wait'").get())!.repeats), 2);
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  assert.deepEqual(await f.balance(other), { available: 80_000_000n, reserved: 20_000_000n });
  // Finality returns: the hit is rejected after its next try, the cancel and the rejection go through.
  f.chain.finalize();
  for (let i = 0; i < 40 && (await f.row(hit.id)).state === 'checking'; i++) { f.advance(MINUTE); await f.step(); }
  assert.equal((await f.row(hit.id)).state, 'rejected');
  assert.equal((await f.payouts.cancel(player, mine.id)).state, 'cancelled');
  await f.payouts.decide(randomUUID(), 'reject', command(theirs.id, other));
  for (const p of [player, other, listed]) assert.deepEqual(await f.balance(p), { available: 100_000_000n, reserved: 0n });
  // Nothing more once the hit is settled.
  const alerts = f.codes('payout-hit-wait').length;
  f.advance(HOUR); await f.step();
  assert.equal(f.codes('payout-hit-wait').length, alerts);
  await f.audit();
});

test('a cancel or a rejection put off while the network is halted or fails its factory check says so instead of a few minutes', async () => {
  const f = await fixture(), player = await f.player(100_000_000n), other = await f.player(100_000_000n);
  delete f.config.autoApproveEnabled;
  const mine = await f.request(player, 10_000_000n), theirs = await f.request(other, 20_000_000n);
  await f.drive(2);
  const locked = /^Отменить этот вывод сейчас нельзя\. Деньги остаются в резерве, решение примет администратор\.$/;
  // The scanner halts the network: no step searches it, so the 40 new ranges of final blocks are never proven by themselves.
  await f.db.prepare(`INSERT INTO chain_networks(network,halted_reason,halted_at,halt_seq,updated_at) VALUES ('base-sepolia','provider chain id mismatch',?,1,?)
    ON CONFLICT (network) DO UPDATE SET halted_reason=excluded.halted_reason,halted_at=excluded.halted_at,halt_seq=1`).run(f.now, f.now);
  f.chain.head += 20_000n; f.chain.finalize();
  for (let i = 0; i < 3; i++) { f.advance(ADVANCE_SCAN_MS); await f.step(); }
  await rejects(f.payouts.cancel(player, mine.id), 409, locked);
  await rejects(f.payouts.decide(randomUUID(), 'reject', command(theirs.id, other)), 409,
    /^Сеть этого вывода остановлена, поиск переводов в ней не идёт\. Разберись с причиной остановки в карточке сети, возобнови сеть/);
  // Resumed, but the factory carries another casino wallet: the check fails and waits an hour, the background search does not run.
  await f.db.prepare("UPDATE chain_networks SET halted_reason=NULL,halted_at=NULL WHERE network='base-sepolia'").run();
  f.chain.factoryCode = OTHER.code;
  f.advance(MINUTE); await f.step();
  assert.equal(f.codes('payout-factory').length, 1);
  await rejects(f.payouts.cancel(player, mine.id), 409, locked);
  await rejects(f.payouts.decide(randomUUID(), 'reject', command(theirs.id, other)), 409,
    /^Проверка номера сети, фабрики и кошелька казино у провайдеров не пройдена, поиск переводов в сети не идёт\. Сверь адрес фабрики/);
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  assert.deepEqual(await f.balance(other), { available: 80_000_000n, reserved: 20_000_000n });
  // Once the check passes, the answer is the usual short wait until the background search has caught up; then both go through.
  f.chain.factoryCode = REAL.code;
  f.advance(HOUR); await f.step();
  await rejects(f.payouts.cancel(player, mine.id), 503, /^Проверка перевода в сети ещё идёт/);
  for (let i = 0; i < 3; i++) { f.advance(5_000); await f.step(); }
  assert.equal((await f.payouts.cancel(player, mine.id)).state, 'cancelled');
  await f.payouts.decide(randomUUID(), 'reject', command(theirs.id, other));
  assert.deepEqual(await f.balance(player), { available: 100_000_000n, reserved: 0n });
  assert.deepEqual(await f.balance(other), { available: 100_000_000n, reserved: 0n });
  await f.audit();
});

test('the background search of a network whose waiting payouts are proven up to the final block runs every five minutes, one behind every step', async () => {
  const f = await fixture(), player = await f.player();
  delete f.config.autoApproveEnabled;
  await f.request(player, 10_000_000n);
  await f.drive(3);
  const searching = () => chainCalls(f, ['chainId', 'finalized', 'blockNumber', 'transfers']);
  f.advance(ADVANCE_SCAN_MS); await f.step();
  // New blocks become final every minute, yet nothing is asked for four minutes after a search that caught up.
  let before = searching();
  for (let i = 0; i < 4; i++) { f.chain.head += 30n; f.chain.finalize(); f.advance(MINUTE); await f.step(); }
  assert.equal(searching() - before, 0);
  f.chain.head += 30n; f.chain.finalize(); f.advance(MINUTE); await f.step();
  // chainId, finalized and blockNumber at each provider, and one eth_getLogs range of the new final blocks; finalized and blockNumber once
  // more at the primary one for the look at the casino wallet.
  assert.equal(searching() - before, 10);
  // Behind (101 ranges of new final blocks at once): from its next run on, every step searches, up to ADVANCE_SCAN_QUERIES ranges, until
  // it has caught up.
  f.chain.head += 50_200n; f.chain.finalize();
  for (let i = 0; i < 5; i++) {
    before = logQueries(f.primary);
    f.advance(i ? 5_000 : ADVANCE_SCAN_MS); await f.step();
    assert.equal(logQueries(f.primary) - before, ADVANCE_SCAN_QUERIES, String(i));
  }
  before = searching();
  f.advance(5_000); await f.step();
  assert.ok(searching() - before > 0, 'the last part of the history');
  // The look at the casino wallet has the same blocks to read, ten ranges a step.
  for (let i = 0; i < 5; i++) { f.advance(5_000); await f.step(); }
  before = searching();
  f.advance(MINUTE); await f.step();
  assert.equal(searching() - before, 0, 'caught up again');
});

test('the look at the casino wallet after a long stop goes on with every step, keeps what it read when a node refuses, and holds up no payout', async () => {
  const f = await fixture(), player = await f.player(), range = BigInt(f.network.maxBlockRange);
  const saved = async () => BigInt((await f.db.prepare('SELECT block FROM chain_wallet_watch').get())!.block as number);
  await f.step();
  const start = await saved(), transfers = f.primary.transfers.bind(f.primary);
  let looks = 0, refuse = 4;
  f.primary.transfers = async filter => {
    if (!filter.recipients.length && ++looks === refuse) throw new ChainRpcError('eth_getLogs failed: HTTP 429', 'transport');
    return transfers(filter);
  };
  f.chain.head = start + range * 25n; f.chain.final = f.chain.head;
  f.advance(WALLET_WATCH_MS); await f.step();
  assert.deepEqual([looks, await saved()], [4, start + range * 3n], 'three ranges are read for good');
  // The refused look comes again in its time; the payouts go on as if nothing was.
  const view = await f.request(player, 10_000_000n);
  f.advance(5_000); await f.step();
  assert.equal(looks, 4);
  assert.notEqual((await f.row(view.id)).state, 'queued');
  looks = 0; refuse = 0;
  f.advance(WALLET_WATCH_MS); await f.step();
  assert.equal(looks, WALLET_WATCH_QUERIES);
  assert.equal(await saved(), start + range * 13n);
  for (const at of [23n, 25n]) { f.advance(5_000); await f.step(); assert.equal(await saved(), start + range * at); }
  looks = 0;
  f.advance(5_000); await f.step();
  assert.equal(looks, 0, 'caught up');
});

test('a check hit whose search meets a provider of another chain or one behind tells the owner which provider, what went wrong and which check', async () => {
  const f = await fixture(), player = await f.player(100_000_000n);
  f.chain.listed.add(USDC + '|' + BAD);
  await f.step();
  const view = await f.request(player, 10_000_000n, { address: BAD });
  const chainId = f.secondary.chainId.bind(f.secondary), blockNumber = f.secondary.blockNumber.bind(f.secondary);
  f.secondary.chainId = async () => 1;
  f.advance(MINUTE); await f.step();
  assert.deepEqual(f.codes('payout-provider').map(a => a.params), [{ payout: view.id, check: 'blacklist', cause: 'wrong-chain', role: 'secondary' }]);
  let text = alertText(f.codes('payout-provider')[0]);
  assert.equal(text.title, `Сеть Base Sepolia: адрес вывода ${view.id.slice(0, 8)} в чёрном списке эмитента монеты, но вернуть деньги игроку пока нельзя: `
    + 'второй провайдер отвечает данными другой сети.');
  assert.match(text.advice, /Проверь адрес этого провайдера в настройках сети/);
  f.secondary.chainId = chainId;
  f.secondary.blockNumber = async () => 1n;
  f.advance(10 * MINUTE); await f.step();
  assert.deepEqual(f.codes('payout-provider').map(a => a.params!.cause), ['wrong-chain', 'behind']);
  text = alertText(f.codes('payout-provider')[1]);
  assert.match(text.title, /: второй провайдер отстаёт от сети\.$/);
  assert.ok(!JSON.stringify(f.alerts).includes('example'), 'never a provider address');
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  f.secondary.blockNumber = blockNumber;
  f.advance(10 * MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'rejected');
  assert.deepEqual(await f.balance(player), { available: 100_000_000n, reserved: 0n });
  await f.audit();
});

test('the real secondary request counter gates new withdrawals without hiding an accepted id', async () => {
  const f = await fixture(), player = await f.player(100_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.network.dailyRequestBudget.secondary = 10;
  for (let i = 0; i < 9; i++) await f.store.meter(f.network, 'secondary', async () => undefined, 'payout');
  assert.equal(f.store.budgetUsedPercent(f.network), 90);
  assert.equal((await f.payouts.player(player)).enabled, false);
  await rejects(f.request(player, 10_000_000n), 503);
  assert.deepEqual(await f.request(player, 10_000_000n, { id: view.id }), view);
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  f.advance(24 * 60 * MINUTE);
  assert.equal((await f.payouts.player(player)).enabled, true);
  await f.audit();
});

test('a remote score cannot put an alphabetic API key in an error or the owner report', async () => {
  const key = 'demoPrivateMarker';
  const network = { id: 'base-sepolia' } as ChainNetwork;
  const refused = new MistTrackScorer(key, async () => Response.json({ success: false, msg: key }));
  await assert.rejects(refused.score(network, 'USDC', PLAYER_WALLET), e => e instanceof RiskError && e.code === 'refused');
  const ok = new MistTrackScorer(key, async () => Response.json({ success: true, data: { score: 44, risk_level: key } }));
  assert.deepEqual(await ok.score(network, 'USDC', PLAYER_WALLET), { score: 44, level: '' });
});

test('a part of the MistTrack key echoed in an error code or a risk level is never kept', async () => {
  const key = 'demoPrivateMarker';
  const network = { id: 'base-sepolia' } as ChainNetwork;
  const code = async (msg: string) => {
    const scorer = new MistTrackScorer(key, async () => Response.json({ success: false, msg }));
    let saved = '';
    await assert.rejects(scorer.score(network, 'USDC', PLAYER_WALLET), e => { saved = (e as RiskError).code; return e instanceof RiskError; });
    return saved;
  };
  // Six characters of the key in a row, in any case and anywhere in the code, replace the code; five do not.
  for (const echo of ['demoPrivate', 'PRIVATEMARKER', 'vateMa', 'xxMARKERxx', 'InvalidKeyDemoPr']) assert.equal(await code(echo), 'refused', echo);
  for (const plain of ['InvalidApiKey', 'ExceededRateLimit', 'demoPx', 'Marke']) assert.equal(await code(plain), plain, plain);
  // A risk level is one of MistTrack's own levels in its own spelling, or nothing.
  const level = async (risk_level: unknown) => (await new MistTrackScorer(key, async () => Response.json({ success: true, data: { score: 10, risk_level } }))
    .score(network, 'USDC', PLAYER_WALLET)).level;
  for (const [given, kept] of [['low', 'Low'], ['MODERATE', 'Moderate'], ['High', 'High'], ['severe', 'Severe']]) assert.equal(await level(given), kept);
  for (const other of ['Private', 'demoPrivateMarker'.slice(0, 7), 'Critical', 'Low ', 'Highest', 42, null]) assert.equal(await level(other), '', String(other));
});

test('a key broken up by digits, dashes or underscores is still found in a letters-only error code', async () => {
  const network = { id: 'base-sepolia' } as ChainNetwork;
  const code = async (key: string, msg: string) => {
    let saved = '';
    await assert.rejects(new MistTrackScorer(key, async () => Response.json({ success: false, msg })).score(network, 'USDC', PLAYER_WALLET),
      e => { saved = (e as RiskError).code; return e instanceof RiskError; });
    return saved;
  };
  // No six characters of these keys stand in a row, yet the code is the key with its digits left out.
  assert.equal(await code('Ab3Kx9QwErT5Zz', 'AbKxQwErTZz'), 'refused');
  assert.equal(await code('ab12cd34ef56gh78ij90', 'abcdefghij'), 'refused');
  assert.equal(await code('ab-cd_ef-gh_ij-kl', 'ABCDEFGHIJKL'), 'refused');
  // A real error code that shares nothing with the key survives, with such keys too.
  for (const key of ['Ab3Kx9QwErT5Zz', 'ab12cd34ef56gh78ij90', 'demoPrivateMarker']) {
    for (const plain of ['InvalidAddress', 'ExceededRateLimit']) assert.equal(await code(key, plain), plain, key + ' ' + plain);
  }
});

test('a late payout signature from a parallel network is discarded after the signer stopped', { timeout: 10_000 }, async () => {
  const f = await multiPayoutFixture(), player = await f.player(100_000_000n);
  const other = new FakeChain();
  other.chainId = 11155111;
  other.mint(USDC, TREASURY, 1_000_000_000n);
  const network = { ...f.network, id: 'ethereum-sepolia', chainId: other.chainId };
  f.config.networks.push(network);
  let calls = 0, release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const signer: PayoutSigner = {
    address: TREASURY, kind: 'kms',
    async sign(digest) {
      if (++calls === 1) {
        await waiting;
        return SIGNER.sign(digest);
      }
      setImmediate(release);
      throw new Error('simulated signing fault');
    },
  };
  f.payouts = new ChainPayouts(f.store, f.wallet, f.config, n => n.id === network.id
    ? { primary: new FakeRpc(other), secondary: new FakeRpc(other) } : f, signer,
    { sanctions: f.sanctions, risk: null }, () => f.now, line => f.lines.push(line));
  const first = await f.request(player, 10_000_000n);
  const second = await f.payouts.create(player, { id: randomUUID(), network: network.id, token: 'USDC',
    address: PLAYER_WALLET, amountUnits: '20000000' });
  await f.drive(2);
  assert.equal(calls, 2);
  assert.equal(f.codes('payout-signer').length, 1);
  for (const { id } of [first, second]) {
    assert.equal((await f.row(id)).state, 'queued');
    assert.equal((await f.txs(id)).length, 0);
  }
  assert.deepEqual(await f.balance(player), { available: 70_000_000n, reserved: 30_000_000n });
  await f.audit();
});

test('stopping the worker during an asynchronous signature keeps the payout unsigned and recoverable', async () => {
  const signer: PayoutSigner = { address: TREASURY, kind: 'kms', async sign(digest) {
    f.payouts.stop();
    return SIGNER.sign(digest);
  } };
  const f = await fixture({ signer }), player = await f.player(100_000_000n);
  const view = await f.request(player, 10_000_000n);
  await f.step();
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.equal((await f.txs(view.id)).length, 0);
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  assert.equal(f.codes('payout-signer').length, 0);
  signer.sign = SIGNER.sign;
  f.restart();
  await paid(f, view.id);
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 0n });
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 10_000_000n);
  await f.audit();
});

test('the automatic approval switch requires explicit opt-in even with a legacy positive limit', () => {
  const env = { CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/test',
    CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY: 'https://one.example/rpc', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY: 'https://two.example/rpc' };
  const read = () => JSON.stringify({ playerDailyWithdrawals: 1, networks: [{ id: 'base-sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2,
    maxBlockRange: 500, lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, blacklist: 'circle' }],
    dailyRequestBudget: { primary: 1000, secondary: 1000 }, depositRisk: { mode: 'testnet-skip', holdScore: 71 }, payout: {
      enabled: true, treasury: TREASURY, minUnits: '1000000', maxUnits: '500000000', playerDailyUnits: '1000000000',
      casinoDailyUnits: '5000000000', autoApproveUnits: '50000000', riskReviewScore: 70, risk: 'testnet-skip',
      txType: 'eip1559', maxFeeGwei: '1', minTipGwei: '0.001', lowGasBalance: '0.0005',
    } }] });
  for (const setting of [undefined, 'false', 'true']) {
    const config = chainGatewayConfig({ ...env, CHAIN_GATEWAY_AUTO_APPROVE_ENABLED: setting }, read);
    assert.equal(config.autoApproveEnabled, setting === 'true');
    assert.equal(config.networks[0].payout?.enabled, true);
    assert.equal(config.networks[0].payout?.autoApproveUnits, 50_000_000n);
  }
  assert.throws(() => chainGatewayConfig({ ...env, CHAIN_GATEWAY_AUTO_APPROVE_ENABLED: 'yes' }, read), /Invalid CHAIN_GATEWAY_AUTO_APPROVE_ENABLED/);
  // The automatic write-off of lost deposits is on unless switched off by name (owner decision of 20.12.2026).
  for (const [setting, on] of [[undefined, true], ['true', true], ['false', false]] as const) {
    assert.equal(chainGatewayConfig({ ...env, CHAIN_GATEWAY_AUTO_WRITE_OFF_ENABLED: setting }, read).autoWriteOff, on, String(setting));
  }
  for (const odd of ['yes', '0', 'False', '']) {
    assert.throws(() => chainGatewayConfig({ ...env, CHAIN_GATEWAY_AUTO_WRITE_OFF_ENABLED: odd }, read), /Invalid CHAIN_GATEWAY_AUTO_WRITE_OFF_ENABLED/, odd);
  }
});

test('the number of payouts per player in 24 hours comes from the settings file only', async () => {
  const env = { CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/test',
    CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY: 'https://one.example/rpc', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY: 'https://two.example/rpc' };
  const network = { id: 'base-sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, blacklist: 'circle' }], dailyRequestBudget: { primary: 1000, secondary: 1000 },
    depositRisk: { mode: 'testnet-skip', holdScore: 71 } };
  const payout = { enabled: true, treasury: TREASURY, minUnits: '1000000', maxUnits: '500000000', playerDailyUnits: '1000000000',
    casinoDailyUnits: '5000000000', autoApproveUnits: '0', riskReviewScore: 70, risk: 'testnet-skip', txType: 'eip1559', maxFeeGwei: '1',
    minTipGwei: '0.001', lowGasBalance: '0.0005' };
  const parse = (file: object) => chainGatewayConfig(env, () => JSON.stringify(file));
  assert.equal(parse({ playerDailyWithdrawals: 3, networks: [{ ...network, payout }] }).playerDailyWithdrawals, 3);
  // No value is built in: a payout block without it refuses to start, like gasPayer for sweeps; a disabled payout block too.
  assert.throws(() => parse({ networks: [{ ...network, payout }] }), /playerDailyWithdrawals is required when a network has payout settings/);
  assert.throws(() => parse({ networks: [{ ...network, payout: { ...payout, enabled: false } }] }), /playerDailyWithdrawals is required/);
  for (const bad of [0, -1, 1.5, '1', null, 2 ** 53]) {
    assert.throws(() => parse({ playerDailyWithdrawals: bad, networks: [{ ...network, payout }] }), /Invalid playerDailyWithdrawals/, String(bad));
  }
  // Deposits alone need no payout count.
  assert.equal(parse({ networks: [network] }).playerDailyWithdrawals, undefined);
  // A payout block on a production chain id nobody approved is still refused for that, before the missing count.
  assert.throws(() => chainGatewayConfig({ ...env, CHAIN_GATEWAY_RPC_BASE_PRIMARY: 'https://one.example/rpc', CHAIN_GATEWAY_RPC_BASE_SECONDARY: 'https://two.example/rpc' },
    () => JSON.stringify({ networks: [{ ...network, id: 'base', chainId: 10, payout }] })), /Payouts on base \(chain id 10\) are not approved/);
  // An in-memory configuration without the count keeps payouts off and says why; nothing falls back to a value of its own.
  const f = await fixture(), player = await f.player();
  delete f.config.playerDailyWithdrawals;
  f.restart();
  await rejects(f.request(player, 1_000_000n), 503);
  assert.equal((await f.payouts.player(player)).enabled, false);
  await f.step();
  // Its own cause and words: the settings file lacks the count; the payout block itself is fine.
  assert.deepEqual(f.codes('payout-settings').map(a => a.params), [{ cause: 'withdrawals' }]);
  const off = alertText(f.codes('payout-settings')[0]);
  assert.equal(off.advice, 'В файле сетей нет числа выводов за 24 часа (playerDailyWithdrawals). Добавь его и перезапусти платёжный сервис.');
  assert.doesNotMatch(off.advice, /Блок payout|не принят|Подробности/);
  const card = (await f.payouts.decorate(EMPTY_STATUS)).payouts!.networks[0];
  assert.deepEqual([card.block, card.blockDetail], ['withdrawals', null]);
  f.config.playerDailyWithdrawals = 2;
  f.restart();
  await f.request(player, 1_000_000n);
  await f.request(player, 1_000_000n);
  await rejects(f.request(player, 1_000_000n), 409, /количество выводов/);
});

test('manual mode keeps the checks, all amounts and the reserve pending until an owner acts', async () => {
  const f = await multiPayoutFixture(), player = await f.player();
  delete f.config.autoApproveEnabled;
  const small = await f.request(player, PAYOUT.minUnits);
  const large = await f.request(player, PAYOUT.maxUnits);
  await f.drive(2);
  for (const { id } of [small, large]) {
    const row = await f.row(id);
    assert.equal(row.state, 'approval');
    assert.equal(row.approval, null);
    assert.deepEqual(JSON.parse(row.review), ['manual']);
    assert.equal(JSON.parse(row.checks).blacklist, 'clean');
    assert.equal((await f.operation(id)).state, 'approval');
    assert.equal((await f.txs(id)).length, 0);
  }
  const status = (await f.payouts.decorate(EMPTY_STATUS)).payouts!;
  assert.equal(status.networks[0].limits!.autoApproveUnits, '0');
  assert.equal(status.approvalTotal, 2);
  assert.equal(f.codes('payout-approval').length, 2);
  assert.equal(f.chain.sent.length, 0);
  assert.equal((await f.balance(player)).reserved, PAYOUT.minUnits + PAYOUT.maxUnits);
  await f.payouts.decide(randomUUID(), 'reject', command(small.id, player));
  await f.payouts.cancel(player, large.id);
  assert.deepEqual(await f.balance(player), { available: 1_000_000_000n, reserved: 0n });
  await f.audit();
});

test('manual mode after restart recalls unsigned automatic approvals and leaves signed transfers alone', async () => {
  const f = await multiPayoutFixture(), player = await f.player(100_000_000n);
  const first = await f.request(player, 10_000_000n);
  await f.step();
  const next = await f.request(player, 20_000_000n);
  await f.step();
  assert.equal((await f.row(first.id)).state, 'sending');
  assert.equal((await f.row(next.id)).state, 'queued');
  assert.equal((await f.row(next.id)).approval, 'auto');
  f.config.autoApproveEnabled = false;
  f.restart();
  await f.drive();
  assert.equal((await f.row(first.id)).state, 'paid');
  assert.equal((await f.row(next.id)).state, 'approval');
  assert.deepEqual(JSON.parse((await f.row(next.id)).review), ['manual']);
  assert.equal((await f.operation(next.id)).state, 'approval');
  assert.equal((await f.txs(next.id)).length, 0);
  assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 10_000_000n);
  assert.deepEqual(await f.balance(player), { available: 70_000_000n, reserved: 20_000_000n });
  f.config.autoApproveEnabled = true;
  f.restart();
  await f.step();
  assert.equal((await f.row(next.id)).state, 'approval', 'enabling the switch cannot clear an existing review');
  await f.audit();
});

test('manual mode discards an automatic signature that returns after the switch closes', async () => {
  const signer: PayoutSigner = { address: TREASURY, kind: 'kms', async sign(digest) {
    f.config.autoApproveEnabled = false;
    return SIGNER.sign(digest);
  } };
  const f = await fixture({ signer }), player = await f.player();
  const view = await f.request(player, 10_000_000n);
  await f.drive(2);
  assert.equal((await f.row(view.id)).state, 'approval');
  assert.equal((await f.txs(view.id)).length, 0);
  assert.equal(f.chain.sent.length, 0);
  assert.equal((await f.balance(player)).reserved, 10_000_000n);
  await f.audit();
});

test('a recalled automatic approval keeps a new wallet hold visible to the owner', async () => {
  const f = await fixture(), player = await f.player();
  f.chain.balances.set(USDC + '|' + TREASURY, 0n);
  const view = await f.request(player, 10_000_000n);
  await f.step();
  assert.equal((await f.row(view.id)).approval, 'auto');
  await hold(f, player);
  f.config.autoApproveEnabled = false;
  f.restart();
  await f.step();
  const row = await f.row(view.id);
  assert.equal(row.state, 'approval');
  assert.deepEqual(JSON.parse(row.review), ['manual', 'hold']);
  assert.equal((await f.txs(view.id)).length, 0);
  await f.audit();
});

test('a zero network limit blocks the entire old queue even beyond the first batch and with the global opt-in', async () => {
  const f = await fixture();
  f.chain.balances.set(USDC + '|' + TREASURY, 0n);
  const ids = [];
  for (let i = 0; i <= CHECKS_PER_STEP; i++) {
    const view = await f.request(await f.player(), 10_000_000n);
    ids.push(view.id);
    await f.step();
    assert.equal((await f.row(view.id)).approval, 'auto');
  }
  f.chain.mint(USDC, TREASURY, 100_000_000n);
  f.network.payout!.autoApproveUnits = 0n;
  f.restart();
  await f.step();
  assert.equal((await f.payouts.decorate(EMPTY_STATUS)).payouts!.approvalTotal, CHECKS_PER_STEP);
  assert.equal(f.chain.sent.length, 0);
  await f.step();
  for (const id of ids) {
    assert.equal((await f.row(id)).state, 'approval');
    assert.equal((await f.txs(id)).length, 0);
  }
  await f.audit();
});

test('one withdrawal per player across gateway tokens and networks, rolling from payment completion', async () => {
  const f = await fixture(), player = await f.player(), other = await f.player();
  const view = async () => (await f.payouts.player(player)).networks[0];
  const usd = 1_000_000n;
  assert.equal((await view()).withdrawalsLeft, 1);
  await rejects(f.request(player, usd - 1n), 400, /Минимальная/);
  const id = randomUUID();
  await Promise.all([f.request(player, usd, { id }), f.request(player, usd, { id })]);
  assert.equal((await view()).withdrawalsLeft, 0);
  await rejects(f.request(player, usd, { token: 'USDT' }), 409, /количество выводов/);
  await f.payouts.cancel(player, id);
  const attempts = await Promise.allSettled([f.request(player, usd), f.request(player, usd)]);
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  const accepted = attempts.find(result => result.status === 'fulfilled')!;
  assert.ok(accepted.status === 'fulfilled');
  await f.drive();
  const done = await f.row(accepted.value.id);
  assert.equal(done.state, 'paid');
  f.restart();
  assert.equal((await view()).leftUnits, '0');
  assert.equal((await f.request(player, usd, { id: accepted.value.id })).state, 'done');
  await f.request(other, usd);
  f.config.networks.push({ ...f.network, id: 'alternate', chainId: 11155111 });
  await rejects(f.payouts.create(player, { id: randomUUID(), network: 'alternate', token: 'USDT',
    address: PLAYER_WALLET, amountUnits: String(usd) }), 409, /количество выводов/);
  f.advance(Number(done.ended_at) + 86_400_000 - f.now - 1);
  await rejects(f.request(player, usd), 409, /количество выводов/);
  f.advance(1);
  assert.equal((await view()).withdrawalsLeft, 1);
  await f.request(player, usd);
  await f.audit();
});

test('what a player can really receive in 24 hours: the daily amount or the withdrawals at their maximum, whole cents, nothing when unknown or closed', async () => {
  const f = await fixture(), player = await f.player();
  const view = async () => (await f.payouts.player(player)).networks[0];
  // One withdrawal of at most 500 although the daily amount is 1 000: the player can take 500, also while today's slot is taken.
  assert.deepEqual([(await view()).dailyWithdrawals, (await view()).dailyUnits], [1, '1000000000']);
  assert.equal(payoutDayUnits(await view()), 500_000_000n);
  await f.request(player, 1_000_000n);
  assert.deepEqual([(await view()).dailyWithdrawals, (await view()).withdrawalsLeft], [1, 0]);
  assert.equal(payoutDayUnits(await view()), 500_000_000n);
  f.config.playerDailyWithdrawals = 3;
  assert.equal((await view()).dailyWithdrawals, 3);
  const now = await view();
  assert.equal(payoutDayUnits(now), 1_000_000_000n, 'three of 500 are over the daily amount');
  assert.equal(payoutDayUnits({ ...now, dailyWithdrawals: 2, maxUnits: '95129999', dailyUnits: '190259998' }), 190_250_000n, 'whole cents, down');
  assert.equal(payoutDayUnits({ ...now, dailyWithdrawals: undefined }), null, 'an older payment service');
  assert.equal(payoutDayUnits({ ...now, minUnits: '2000000', maxUnits: '1999999' }), null, 'the network pays nothing now');
  assert.equal(payoutDayUnits({ ...now, minUnits: '1', maxUnits: '9999', dailyWithdrawals: 1 }), null, 'less than a cent');
});

test('a legacy second approval waits a full day without blocking another player', async () => {
  const f = await multiPayoutFixture(), player = await f.player(), other = await f.player();
  const first = await f.request(player, 1_000_000n);
  f.advance(1);
  const second = await f.request(player, 2_000_000n);
  f.config.playerDailyWithdrawals = 1;
  f.restart();
  const independent = await f.request(other, 3_000_000n);
  await f.drive(10);
  assert.equal((await f.row(first.id)).state, 'paid');
  assert.equal((await f.row(second.id)).state, 'queued');
  assert.equal((await f.txs(second.id)).length, 0);
  assert.equal((await f.row(independent.id)).state, 'paid');
  f.advance(24 * HOUR);
  await paid(f, second.id);
  await f.audit();
});

test('two legacy approvals signing in parallel on separate networks can save and send only one payment', { timeout: 10_000 }, async () => {
  const f = await multiPayoutFixture(), player = await f.player();
  const other = new FakeChain();
  other.chainId = 11155111;
  other.mint(USDC, TREASURY, 1_000_000_000n);
  const network = { ...f.network, id: 'ethereum-sepolia', chainId: other.chainId };
  f.config.networks.push(network);
  let ready = 0, release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const signer: PayoutSigner = {
    address: TREASURY, kind: 'kms',
    async sign(digest) {
      if (++ready === 2) release();
      await barrier;
      return SIGNER.sign(digest);
    },
  };
  f.payouts = new ChainPayouts(f.store, f.wallet, f.config, n => n.id === network.id
    ? { primary: new FakeRpc(other), secondary: new FakeRpc(other) } : f, signer,
    { sanctions: f.sanctions, risk: null }, () => f.now, line => f.lines.push(line));
  const first = await f.request(player, 1_000_000n);
  const second = await f.payouts.create(player, { id: randomUUID(), network: network.id, token: 'USDC',
    address: PLAYER_WALLET, amountUnits: '1000000' });
  f.config.playerDailyWithdrawals = 1;
  await f.step();
  assert.equal(ready, 2);
  assert.equal((await f.txs(first.id)).length + (await f.txs(second.id)).length, 1);
  assert.equal(f.chain.sent.length + other.sent.length, 1);
  assert.deepEqual([(await f.row(first.id)).state, (await f.row(second.id)).state].sort(), ['queued', 'sending']);
  await f.audit();
});

/**
 * Money of a deposit credited at the safe block (owner decision of 17.12.2026), credited to the player as the scanner does: the record and
 * its finality row, provisional unless another state is given, on base-sepolia unless another network is given.
 */
async function unfinalDeposit(f: Fixture, player: string, units: bigint, state: 'provisional' | 'rolled_back' = 'provisional', network = 'base-sepolia') {
  const tx = '0x' + randomUUID().replaceAll('-', '').padEnd(64, '7'), key = `${network}:${tx}:0`, address = depositAddressForAccount(FACTORY, player);
  await f.wallet.creditChainDeposit(player, randomUUID(), key, String(units), { currency: 'usdc' }, async () => {});
  await f.db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,created_at)
    VALUES (?,?,?,?,'USDC',?,?,0,1000,?,?,?,'credited',?)`).run(key, network, player, address, USDC, tx, '0x' + 'b1'.repeat(32), String(units), units, f.now);
  await f.db.prepare(`INSERT INTO chain_deposit_finality(id,network,account_id,token,contract,address,tx_hash,raw_amount,units,block_number,block_hash,log_index,state,
    next_try_at,created_at,updated_at,rolled_back_at) VALUES (?,?,?,'USDC',?,?,?,?,?,1000,?,0,?,?,?,?,?)`).run(key, network, player, USDC, address, tx, String(units), units,
    '0x' + 'b1'.repeat(32), state, f.now, f.now, f.now, state === 'rolled_back' ? f.now : null);
  return key;
}

test('the form offers a wallet only while every deposit came from it, and the owner sees what came from the address of a payout', async () => {
  const f = await fixture(), stranger = '0x' + '66'.repeat(20), home = '0x' + '5e'.repeat(20);
  const offered = async (player: string) => (await f.payouts.player(player)).networks[0].depositSender;
  const from = async (player: string, sender: string | null, units: bigint, end?: 'rolled_back' | 'written-off' | 'returned' | 'closed', network = 'base-sepolia') => {
    const key = await unfinalDeposit(f, player, units, 'provisional', network);
    await f.db.prepare('UPDATE chain_deposits SET sender=? WHERE id=?').run(sender, key);
    if (!end) await f.db.prepare("UPDATE chain_deposit_finality SET state='final',final_at=? WHERE id=?").run(f.now, key);
    else {
      await f.db.prepare("UPDATE chain_deposit_finality SET state='rolled_back',rolled_back_at=? WHERE id=?").run(f.now, key);
      if (end !== 'rolled_back') await f.db.prepare(`UPDATE chain_deposit_finality SET state='resolved',resolve_id=?,resolved_by='owner',resolved_at=?,resolve_reason='x',
        taken_units=?,return_id=?,returned_at=? WHERE id=?`).run(randomUUID(), f.now, end === 'closed' ? null : 1000000, end === 'returned' ? randomUUID() : null,
        end === 'returned' ? f.now : null, key);
    }
    return key;
  };
  const player = await f.player();
  assert.equal(await offered(player), undefined);
  await from(player, home, 10_000_000n); await from(player, home, 30_000_000n);
  assert.equal(await offered(player), checksumAddress(home));
  // Deposits the network or the owner took back, and those of other players, say nothing about the wallet.
  await from(player, stranger, 500_000_000n, 'rolled_back'); await from(player, stranger, 500_000_000n, 'written-off');
  await from(await f.player(), stranger, 500_000_000n);
  assert.equal(await offered(player), checksumAddress(home));

  // The offer spares typing, not the code from a letter: whoever holds a stolen session could pay from their own wallet first.
  assert.deepEqual(await f.payouts.addressKnown(player, { id: randomUUID(), network: 'base-sepolia', address: home }), { known: false });
  // The deposit address is public: whatever a stranger sends to it, more or less, on any network, never offers the stranger's wallet.
  for (const [units, network, end] of [[1_000_000n, 'base-sepolia'], [900_000_000n, 'base-sepolia'], [1_000_000n, 'base'], [50_000_000n, 'base-sepolia', 'returned'],
    [50_000_000n, 'base-sepolia', 'closed']] as const) {
    const victim = await f.player();
    await from(victim, home, 10_000_000n);
    await from(victim, stranger, units, end, network);
    assert.equal(await offered(victim), undefined);
  }
  const elsewhere = await f.player();
  await from(elsewhere, home, 10_000_000n, undefined, 'base');
  assert.equal(await offered(elsewhere), undefined, 'a wallet that never paid on this network may not exist there');
  await from(elsewhere, stranger, 1_000_000n);
  assert.equal(await offered(elsewhere), undefined);
  const old = await f.player();
  await from(old, null, 10_000_000n); await from(old, stranger, 1_000_000n);
  assert.equal(await offered(old), undefined, 'a deposit without a known sender');

  const view = await f.request(player, 150_000_000n);
  const waiting = async (address: string) => {
    await f.db.prepare("UPDATE chain_payouts SET address=?,state='approval' WHERE id=?").run(address, view.id);
    return (await f.payouts.decorate(EMPTY_STATUS)).payouts!.approvals.map(r => r.deposited);
  };
  assert.deepEqual(await waiting(home), [{ from: '40000000', total: '40000000', unknown: '0' }]);
  assert.deepEqual(await waiting(stranger), [{ from: '0', total: '40000000', unknown: '0' }]);
  await from(player, stranger, 2_000_000n, undefined, 'base'); await from(player, null, 3_000_000n);
  assert.deepEqual(await waiting(stranger), [{ from: '2000000', total: '45000000', unknown: '3000000' }]);
  await f.db.prepare('DELETE FROM chain_deposits WHERE account_id=?').run(player);
  assert.deepEqual(await waiting(home), [{ from: '0', total: '0', unknown: '0' }]);
});

test('a payout that needs money of a deposit not final yet waits and goes on by itself once it is final; one the rest covers goes at once', async () => {
  const f = await fixture();
  // 60 final and 50 credited at the safe block: a payout of 80 would leave 30 on the balance, less than the 50 not final yet.
  const player = await f.player(60_000_000n);
  const deposit = await unfinalDeposit(f, player, 50_000_000n);
  assert.equal(await f.store.provisionalUnits(player), 50_000_000n);
  const view = await f.request(player, 80_000_000n);
  for (let i = 0; i < 3; i++) { f.advance(MINUTE); await f.step(); }
  let row = await f.row(view.id);
  assert.deepEqual([row.state, row.approval, Number(row.round)], ['queued', 'auto', 0], 'approved, but never signed while the money is not final');
  assert.equal(f.chain.sent.length, 0);
  assert.equal((await f.txs(view.id)).length, 0);
  assert.deepEqual(await f.balance(player), { available: 30_000_000n, reserved: 80_000_000n }, 'the reserve stays, the player can play the rest');
  const seen = (await f.payouts.player(player)).payouts[0];
  assert.deepEqual([seen.state, seen.text, seen.cancellable], ['processing', CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT, true]);
  assert.ok(cashierEnglish[CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT] && !/[а-яё\u2014]/i.test(cashierEnglish[CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT]));
  let status = (await f.payouts.decorate(EMPTY_STATUS)).payouts!;
  assert.equal(status.networks[0].wait?.reason, 'deposit');
  assert.equal(status.networks[0].queue.depositWait, 1);
  assert.equal(status.recent.find(r => r.id === view.id)!.depositWait, true);
  // The deposit becomes final: the payout goes on by itself, nobody acts.
  await f.db.prepare("UPDATE chain_deposit_finality SET state='final',final_at=? WHERE id=?").run(f.now, deposit);
  f.advance(MINUTE); await f.step();
  row = await f.row(view.id);
  assert.equal(row.state, 'sending');
  assert.equal(f.chain.sent.length, 1);
  status = (await f.payouts.decorate(EMPTY_STATUS)).payouts!;
  assert.equal(status.networks[0].queue.depositWait, 0);
  await paid(f, view.id);

  // The balance left after the payout covers the money not final yet: it goes at once.
  const other = await f.player(60_000_000n);
  await unfinalDeposit(f, other, 50_000_000n);
  const quick = await f.request(other, 60_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(quick.id)).state, 'sending', 'available 50 covers the 50 not final yet');
  assert.equal((await f.payouts.player(other)).payouts[0].text, 'Отправляем перевод.');
  await paid(f, quick.id);
  await f.audit();
});

test('a rolled back deposit keeps the payouts of its player waiting until the owner closes it; the next player in the queue is not held up', async () => {
  const f = await multiPayoutFixture();
  // 30 final and 50 credited that rolled back: a payout of 60 would leave 20, less than the 50 the owner has not closed yet.
  const player = await f.player(30_000_000n), next = await f.player(100_000_000n);
  const deposit = await unfinalDeposit(f, player, 50_000_000n, 'rolled_back');
  const view = await f.request(player, 60_000_000n);
  f.advance(MINUTE);
  const behind = await f.request(next, 10_000_000n);
  for (let i = 0; i < 2; i++) { f.advance(MINUTE); await f.step(); }
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.equal((await f.row(behind.id)).state, 'sending', 'the payout behind it in the queue goes');
  await paid(f, behind.id);
  for (let i = 0; i < 3; i++) { f.advance(10 * MINUTE); await f.step(); }
  assert.equal((await f.row(view.id)).state, 'queued', 'a rollback never closes by itself');
  // The player is never promised that the payout goes by itself: it waits for the owner, and the player hears why.
  const seen = (await f.payouts.player(player)).payouts.find(p => p.id === view.id)!;
  assert.deepEqual([seen.state, seen.text], ['processing', CHAIN_PAYOUT_DEPOSIT_LOST_TEXT]);
  for (const text of [CHAIN_PAYOUT_DEPOSIT_LOST_TEXT, CHAIN_PAYOUT_DEPOSIT_CANCELLED_TEXT, CHAIN_PAYOUT_DEPOSIT_REVIEW_TEXT]) {
    assert.ok(!/уйд[её]т сам|минут|\u2014/.test(text) && text.length <= 200);
    assert.ok(cashierEnglish[text] && !/[а-яё\u2014]/i.test(cashierEnglish[text]));
  }
  const owner = randomUUID();
  await f.db.prepare('INSERT INTO accounts VALUES (?)').run(owner);
  await f.store.resolveRollback(owner, { commandId: randomUUID(), depositId: deposit, playerId: player, reason: 'Списано корректировкой после проверки' });
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'sending');
  await paid(f, view.id);
  await f.audit();
});

test('payouts of one player wait in their order: a later request never holds up an earlier one the money left covers', async () => {
  const f = await multiPayoutFixture();
  // 90 final and 90 credited at the safe block, A and B of 90 each: once A is signed, B's reserve still keeps the 90 not final in the casino.
  const player = await f.player(90_000_000n);
  const deposit = await unfinalDeposit(f, player, 90_000_000n);
  const a = await f.request(player, 90_000_000n);
  f.advance(1000);
  const b = await f.request(player, 90_000_000n);
  for (let i = 0; i < 2; i++) { f.advance(MINUTE); await f.step(); }
  assert.equal((await f.row(a.id)).state, 'sending', 'the earlier payout goes');
  assert.equal((await f.row(b.id)).state, 'queued');
  const views = (await f.payouts.player(player)).payouts;
  assert.equal(views.find(p => p.id === a.id)!.text, 'Отправляем перевод.');
  assert.equal(views.find(p => p.id === b.id)!.text, CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT);
  const status = (await f.payouts.decorate(EMPTY_STATUS)).payouts!;
  assert.equal(status.networks[0].queue.depositWait, 1);
  assert.deepEqual(status.recent.filter(r => r.depositWait).map(r => r.id), [b.id]);
  await paid(f, a.id);
  assert.equal((await f.row(b.id)).state, 'queued', 'the later one would carry the money not final');
  await f.db.prepare("UPDATE chain_deposit_finality SET state='final',final_at=? WHERE id=?").run(f.now, deposit);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(b.id)).state, 'sending');
  await paid(f, b.id);
  await f.audit();
});

test('a deposit wait that is over never stays on the owner screen: a later one starts at its own time', async () => {
  const f = await multiPayoutFixture();
  const player = await f.player(60_000_000n), other = await f.player(60_000_000n);
  const deposit = await unfinalDeposit(f, player, 50_000_000n);
  const view = await f.request(player, 80_000_000n);
  f.advance(MINUTE); await f.step();
  const first = f.now;
  assert.deepEqual((await f.payouts.decorate(EMPTY_STATUS)).payouts!.networks[0].wait, { reason: 'deposit', since: first });
  // The deposit becomes final, but a hold sends the payout to the owner before it is signed.
  await f.db.prepare("UPDATE chain_deposit_finality SET state='final',final_at=? WHERE id=?").run(f.now, deposit);
  await f.db.prepare("INSERT INTO crypto_wallet_holds(account_id,operation_id,reason,created_at) VALUES (?,?,'telegram-stars-refund',?)").run(player, randomUUID(), f.now);
  f.advance(10 * MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'approval');
  assert.equal((await f.payouts.decorate(EMPTY_STATUS)).payouts!.networks[0].wait, null);
  // Later another player's payout waits for a deposit: since its own time, not since the first wait.
  await unfinalDeposit(f, other, 50_000_000n);
  const later = await f.request(other, 80_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(later.id)).state, 'queued');
  assert.deepEqual((await f.payouts.decorate(EMPTY_STATUS)).payouts!.networks[0].wait, { reason: 'deposit', since: f.now });
});

test('a deposit still provisional on a network no longer in the settings holds payouts until the owner closes it; the player hears it is under review', async () => {
  const f = await multiPayoutFixture();
  // 30 final and 50 credited at the safe block on base, a network the settings no longer list: nobody checks its finality any more.
  const player = await f.player(30_000_000n), other = await f.player(30_000_000n);
  const deposit = await unfinalDeposit(f, player, 50_000_000n, 'provisional', 'base');
  const view = await f.request(player, 60_000_000n);
  for (let i = 0; i < 3; i++) { f.advance(10 * MINUTE); await f.step(); }
  assert.equal((await f.row(view.id)).state, 'queued', 'it never becomes final by itself');
  const seen = (await f.payouts.player(player)).payouts[0];
  assert.deepEqual([seen.state, seen.text], ['processing', CHAIN_PAYOUT_DEPOSIT_REVIEW_TEXT]);
  // The owner sees it among the deposits to review, with the reason.
  const status = await f.store.status();
  assert.equal(status.outsideTotal, 1);
  const listed = status.rollbacks!.find(r => r.id === deposit)!;
  assert.deepEqual([listed.state, listed.cause, listed.deposit, listed.rolledBackAt], ['provisional', 'settings', 'credited', null]);
  assert.match(chainRollbackText(listed), /^Сети этого пополнения больше нет в настройках шлюза/);
  assert.ok(chainAttention(status, f.now).some(i => /не станут окончательными сами: 1\. Выводы этих игроков ждут твоего разбора\.$/.test(i.text)));
  // A provisional deposit of a network in the settings closes by itself: the owner cannot close it.
  const own = await unfinalDeposit(f, other, 10_000_000n);
  const owner = randomUUID();
  await f.db.prepare('INSERT INTO accounts VALUES (?)').run(owner);
  await rejects(f.store.resolveRollback(owner, { commandId: randomUUID(), depositId: own, playerId: other, reason: 'Проверено в обозревателе блоков' }), 409,
    /ещё ждёт окончательного подтверждения сети и закроется само/);
  const command = { commandId: randomUUID(), depositId: deposit, playerId: player, reason: 'Перевод в окончательном блоке, проверено в обозревателе' };
  assert.deepEqual(await f.store.resolveRollback(owner, command), { id: deposit, state: 'resolved', replayed: false });
  assert.deepEqual(await f.store.resolveRollback(owner, command), { id: deposit, state: 'resolved', replayed: true });
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'sending');
  await paid(f, view.id);
  await f.audit();
});

// ---------------------------------------------------------------- the Turnkey signer

/**
 * A stand-in for the Turnkey signer: signs with the treasury key and passes its checks unless a test makes it fail. `gate` holds every
 * probe until it resolves (a slow Turnkey); `refuseOn` refuses the probe on those chain ids (a policy without them), `failOn` lets them
 * time out. `probes` are the checks by chain id, `spent` the probe signatures asked for: one a chain id, unless the round has it already.
 */
function remoteSigner() {
  const s = { fail: null as Error | null, probeFail: null as Error | null, signs: 0, probes: [] as number[], gate: null as Promise<void> | null,
    refuseOn: new Set<number>(), failOn: new Set<number>(), spent: [] as number[] };
  const signer: TransactionPayoutSigner = { address: TREASURY, kind: 'turnkey', organizationId: ORG,
    async signTransaction(fields) {
      s.signs++;
      if (s.fail) throw s.fail;
      return SIGNER.sign(signingDigest(fields));
    },
    async probe(chainId, _modules, proven) {
      s.probes.push(chainId);
      if (s.gate) await s.gate;
      if (!proven?.has(String(chainId))) {
        s.spent.push(chainId);
        if (s.probeFail) throw s.probeFail;
        if (s.failOn.has(chainId)) throw new SignerUnavailable('timeout');
        if (s.refuseOn.has(chainId)) throw refusedBy('permission');
        await SIGNER.sign(signingDigest(probeTransaction(chainId, TREASURY)));
        proven?.add(String(chainId));
      }
      return { organizationName: 'Royal test', userName: 'payments' };
    } };
  return { signer, s };
}
const payoutStatus = async (f: Fixture) => (await f.payouts.decorate(chainStatusDisabled(f.now))).payouts!;
const refusedBy = (cause: 'permission' | 'credentials') => new SignerFault('Turnkey refused: ' + cause, cause);
/** A second payout network, Ethereum Sepolia on its own fake chain with the same casino wallet; the payouts are made again with it. */
function secondNetwork(f: Fixture, signer: PayoutSigner, payout: Partial<ChainPayoutSettings> = {}) {
  const other = new FakeChain();
  other.chainId = 11155111;
  other.mint(USDC, TREASURY, 1_000_000_000n);
  const second: ChainNetwork = { ...f.network, id: 'ethereum-sepolia', name: 'Ethereum Sepolia', chainId: other.chainId, payout: { ...f.network.payout!, ...payout } };
  f.config.networks.push(second);
  f.make = () => new ChainPayouts(f.store, f.wallet, f.config, n => n.id === second.id ? { primary: new FakeRpc(other), secondary: new FakeRpc(other) } : f,
    signer, { sanctions: f.sanctions, risk: null }, () => f.now, line => f.lines.push(line));
  f.restart();
  return { other, second };
}
const stopRows = async (f: Fixture) => (await f.db.prepare('SELECT network,stopped_reason FROM chain_payout_networks WHERE stopped_reason IS NOT NULL ORDER BY network').all())
  .map(r => [String(r.network), String(r.stopped_reason)]);
/** The next `count` writes of a stop fail, as with a database that does not answer for a moment. */
function failStopWrites(f: Fixture, count: number) {
  const prepare = f.db.prepare.bind(f.db), left = { count };
  f.db.prepare = ((sql: string) => {
    if (left.count > 0 && sql.includes('SET stopped_reason=?')) { left.count--; throw new Error('database unavailable'); }
    return prepare(sql);
  }) as typeof f.db.prepare;
  return left;
}

test('Turnkey: the owner hears at once that the signatures of the plan are used up, also after a short outage; payouts wait and go by themselves later', async () => {
  const { signer, s } = remoteSigner();
  s.probeFail = new SignerUnavailable('busy');
  const f = await fixture({ signer }), player = await f.player(100_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal(f.codes('payout-signer-wait').length, 0, 'a limit of requests is quiet for 15 minutes');
  assert.ok(!chainAttention({ ...EMPTY_STATUS, payouts: await payoutStatus(f) }, f.now).some(i => /тариф/.test(i.text)));
  const since = f.now;
  s.probeFail = new SignerUnavailable('quota');
  f.advance(MINUTE); await f.step();
  assert.deepEqual(f.codes('payout-signer-wait').map(a => a.params), [{ cause: 'quota', since }]);
  const p = await payoutStatus(f);
  assert.equal(p.signer?.outage?.cause, 'quota');
  assert.ok(chainAttention({ ...EMPTY_STATUS, payouts: p }, f.now).some(i => i.level === 'critical' && /^Закончились подписи Turnkey по тарифу, выводы ждут\. .+запасной сервер подписи/.test(i.text)));
  assert.equal(f.codes('payout-signer').length, 0, 'not a refusal: nothing for the owner to resume');
  // Half an hour later it is still one line for the owner, not a second one about a Turnkey that does not answer.
  assert.deepEqual(chainAttention({ ...EMPTY_STATUS, payouts: p }, f.now + 30 * MINUTE).filter(i => /Turnkey/.test(i.text)).map(i => i.level), ['critical']);
  assert.deepEqual(await stopRows(f), []);
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  s.probeFail = null;
  f.advance(15 * MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'sending');
  const after = await payoutStatus(f);
  assert.equal(after.signer?.outage, null);
  assert.deepEqual(chainAttention({ ...EMPTY_STATUS, payouts: after }, f.now).filter(i => /Turnkey/.test(i.text)), [], 'the line goes away by itself');
});

test('Turnkey: the signatures of the plan run out on a payout after a passed check: the owner hears at once, the payout stays queued and leaves later', async () => {
  const { signer, s } = remoteSigner();
  const f = await fixture({ signer }), player = await f.player(100_000_000n);
  const view = await f.request(player, 10_000_000n);
  s.fail = new SignerUnavailable('quota');
  f.advance(MINUTE); await f.step();
  assert.equal(s.signs, 1, 'the check passed and the payout itself met the quota');
  assert.deepEqual(f.codes('payout-signer-wait').map(a => a.params), [{ cause: 'quota', since: f.now }]);
  assert.deepEqual(await stopRows(f), []);
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  s.fail = null;
  f.advance(15 * MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'sending');
});

test('Turnkey: nothing is signed before its check passes; while it does not answer, checks wait 1, 2, 4, 8, 15 minutes, the reserve stays, a warning comes after 15 minutes', async () => {
  const { signer, s } = remoteSigner();
  s.probeFail = new SignerUnavailable('timeout');
  const f = await fixture({ signer }), player = await f.player(100_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.deepEqual(s.probes, [84532]);
  assert.equal(s.signs, 0, 'no payout is signed before a check passed');
  let p = await payoutStatus(f);
  assert.deepEqual(p.networks[0].wait, { reason: 'signer', since: f.now });
  assert.equal(p.networks[0].block, null, 'new requests are still taken');
  assert.equal(p.networks[0].signer, 'turnkey');
  assert.deepEqual(p.signer, { kind: 'turnkey', organizationId: ORG, refused: null,
    probe: { at: f.now, ok: false, chainId: 84532, organizationName: null, cause: 'timeout' },
    outage: { cause: 'timeout', since: f.now, retryAt: f.now + MINUTE }, chains: [{ chainId: 84532, at: null }] });
  for (const minutes of [1, 2, 4, 8, 15, 15]) {
    const probes = s.probes.length;
    f.advance(minutes * MINUTE - 1000); await f.step();
    assert.equal(s.probes.length, probes, `no check before ${minutes} minutes`);
    f.advance(1000); await f.step();
    assert.equal(s.probes.length, probes + 1, `a check after ${minutes} minutes`);
    // Failures at 1, 3 and 7 minutes are quiet; the one at 15 minutes warns.
    if (minutes <= 4) assert.equal(f.codes('payout-signer-wait').length, 0, `${minutes}`);
  }
  assert.ok(f.codes('payout-signer-wait').length >= 1);
  assert.deepEqual(f.codes('payout-slow'), [], 'one alert for one cause');
  assert.deepEqual(f.codes('payout-signer-wait')[0].params, { cause: 'timeout', since: START + MINUTE });
  assert.equal(f.codes('payout-signer-wait')[0].network, '');
  assert.equal(s.signs, 0);
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.equal((await f.txs(view.id)).length, 0);
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n }, 'the reserve stays');
  assert.equal(f.codes('payout-signer').length, 0, 'an outage is not a refusal');
  p = await payoutStatus(f);
  assert.equal(p.networks[0].wait?.reason, 'signer');
  assert.ok(chainAttention({ ...EMPTY_STATUS, payouts: p }, f.now).some(i => i.text === 'Сеть Base Sepolia: выводы ждут Turnkey дольше 15 минут.'));
  // Turnkey answers again: the next check passes and the payout goes by itself.
  s.probeFail = null;
  f.advance(15 * MINUTE); await f.step();
  assert.equal(s.signs, 1);
  assert.equal((await f.row(view.id)).state, 'sending');
  p = await payoutStatus(f);
  assert.equal(p.signer?.outage, null);
  assert.equal(p.signer?.probe?.ok, true);
  assert.equal(p.signer?.probe?.organizationName, 'Royal test');
  await paid(f, view.id);
  assert.equal(f.codes('payout-signer').length, 0);
  await f.audit();
});

test('Turnkey: an outage while signing keeps the payout queued with its reserve; after the pause a new check, then it is signed', async () => {
  const { signer, s } = remoteSigner();
  const f = await fixture({ signer }), player = await f.player(100_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal(s.probes.length, 1);
  s.fail = new SignerUnavailable('server');
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal(s.signs, 1);
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.equal((await f.txs(view.id)).length, 0);
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  assert.equal((await payoutStatus(f)).networks[0].wait?.reason, 'signer');
  s.fail = null;
  f.advance(30_000); await f.step();
  assert.deepEqual([s.signs, s.probes.length], [1, 1], 'nothing is asked during the pause');
  f.advance(30_000); await f.step();
  assert.deepEqual([s.signs, s.probes.length], [2, 2], 'a check first, then the signature');
  await paid(f, view.id);
  assert.equal(f.codes('payout-signer').length, 0);
  await f.audit();
});

test('Turnkey: a check after an outage signs only the probes its round still lacks; the next round begins 7 days after this one', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer });
  secondNetwork(f, signer);
  s.failOn.add(11155111);
  f.advance(MINUTE); await f.step();
  const began = f.now;
  f.advance(MINUTE); await f.step();
  f.advance(2 * MINUTE); await f.step();
  assert.deepEqual(s.spent, [84532, 11155111, 11155111, 11155111], 'the first chain id is proven once');
  assert.deepEqual((await payoutStatus(f)).signer?.chains, [{ chainId: 84532, at: began }, { chainId: 11155111, at: null }]);
  s.failOn.clear();
  f.advance(4 * MINUTE); await f.step();
  const done = f.now;
  assert.deepEqual(s.spent.slice(4), [11155111]);
  assert.deepEqual((await payoutStatus(f)).signer?.chains, [{ chainId: 84532, at: began }, { chainId: 11155111, at: done }]);
  // A payout's signature fails three days later: the check after it asks for the identity alone and does not put off the weekly round.
  f.advance(3 * 24 * 60 * MINUTE); await f.step();
  s.fail = new SignerUnavailable('timeout');
  const player = await f.player(100_000_000n), view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal(s.signs, 1);
  s.fail = null;
  const asked = s.probes.length;
  f.advance(MINUTE); await f.step();
  assert.deepEqual([s.probes.length - asked, s.spent.length, s.signs], [2, 5, 2], 'the identity, no probe signature, then the payout');
  assert.equal((await f.row(view.id)).state, 'sending');
  await paid(f, view.id);
  f.advance(began + TURNKEY_PROBE_MS - f.now - 1); await f.step();
  assert.equal(s.spent.length, 5);
  f.advance(1); await f.step();
  assert.deepEqual(s.spent.slice(5), [84532, 11155111], 'the whole round again');
  await f.audit();
});

test('Turnkey: payout signatures that keep failing spend no more than eight of the plan in two hours, over passed checks too, and the owner hears after 15 minutes', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer }), player = await f.player(100_000_000n);
  f.advance(MINUTE); await f.step();
  assert.deepEqual(s.spent, [84532]);
  const view = await f.request(player, 10_000_000n);
  s.fail = new SignerUnavailable('timeout');
  f.advance(MINUTE); await f.step();
  const since = f.now;
  assert.equal(s.signs, 1);
  const tries: number[] = [];
  for (let minute = 1; minute <= 243; minute++) {
    const signs = s.signs;
    f.advance(MINUTE); await f.step();
    if (s.signs > signs) tries.push(minute);
    if (minute === 120) assert.ok(s.signs <= 8, String(s.signs));
  }
  assert.deepEqual(tries, [1, 3, 7, 15, 31, 63, 123, 183, 243], 'pauses of 1, 2, 4, 8, 16, 32, 60, 60 and 60 minutes');
  assert.deepEqual(s.spent, [84532], 'no probe signature is spent on the outage');
  const warnings = f.codes('payout-signer-wait').map(a => a.params);
  assert.equal(warnings.length, 6);
  assert.ok(warnings.every(w => w!.cause === 'timeout' && w!.since === since), 'one outage since its first fault');
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  // A payout is signed: the outage is over, and a later one starts its pauses and its time anew.
  s.fail = null;
  f.advance(60 * MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'sending');
  await paid(f, view.id);
  s.fail = new SignerUnavailable('timeout');
  await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.deepEqual((await payoutStatus(f)).signer?.outage, { cause: 'timeout', since: f.now, retryAt: f.now + MINUTE });
  await f.audit();
});

test('Turnkey: one payout signature that fails after a long outage of the checks waits a minute; an outage nobody met for an hour is over', async () => {
  const { signer, s } = remoteSigner();
  s.failOn.add(84532);
  const f = await multiPayoutFixture({ signer }), player = await f.player(100_000_000n);
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  const since = f.now;
  for (const minutes of [1, 2, 4, 8, 15]) { f.advance(minutes * MINUTE); await f.step(); }
  s.failOn.clear(); s.fail = new SignerUnavailable('timeout');
  f.advance(15 * MINUTE); await f.step();
  assert.equal(s.signs, 1);
  assert.deepEqual((await payoutStatus(f)).signer?.outage, { cause: 'timeout', since, retryAt: f.now + MINUTE }, 'the same outage, the first failed signature');
  // The player takes the payout back: nothing is signed for two hours, and the next fault is an outage of its own.
  await f.payouts.cancel(player, view.id);
  f.advance(2 * 60 * MINUTE); await f.step();
  assert.equal((await payoutStatus(f)).signer?.outage, null);
  await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal(s.signs, 2);
  assert.deepEqual((await payoutStatus(f)).signer?.outage, { cause: 'timeout', since: f.now, retryAt: f.now + MINUTE });
  await f.audit();
});

test('Turnkey: after a used up plan one probe signature shows it has some again, and only then the payout is signed', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer });
  secondNetwork(f, signer);
  f.advance(MINUTE); await f.step();
  const player = await f.player(100_000_000n), view = await f.request(player, 10_000_000n);
  s.fail = s.probeFail = new SignerUnavailable('quota');
  f.advance(MINUTE); await f.step();
  assert.deepEqual([s.signs, s.spent.length], [1, 2]);
  for (const minutes of [1, 2, 4, 8, 15, 15]) {
    f.advance(minutes * MINUTE); await f.step();
    assert.equal((await payoutStatus(f)).signer?.outage?.cause, 'quota', 'the identity alone does not end it');
  }
  assert.deepEqual([s.signs, s.spent.length], [1, 8], 'one refused probe a check, no payout');
  s.fail = s.probeFail = null;
  f.advance(15 * MINUTE); await f.step();
  assert.deepEqual([s.signs, s.spent.length], [2, 9], 'one probe signature, not the whole round');
  assert.equal((await f.row(view.id)).state, 'sending');
  await paid(f, view.id);
  await f.audit();
});

test('Turnkey: a refusal stops every payout network at once and calls the owner; signed transfers are followed to their end; resume needs a new check', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer }), player = await f.player(200_000_000n);
  const other = new FakeChain();
  other.chainId = 11155111;
  other.mint(USDC, TREASURY, 1_000_000_000n);
  const second = { ...f.network, id: 'ethereum-sepolia', name: 'Ethereum Sepolia', chainId: other.chainId };
  f.config.networks.push(second);
  f.payouts = new ChainPayouts(f.store, f.wallet, f.config, n => n.id === second.id ? { primary: new FakeRpc(other), secondary: new FakeRpc(other) } : f, signer,
    { sanctions: f.sanctions, risk: null }, () => f.now, line => f.lines.push(line));
  const drive = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) { f.advance(2 * MINUTE); await f.step(); for (const c of [f.chain, other]) { c.mine(); c.finalize(); } }
  };
  const a = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(a.id)).state, 'sending');
  assert.deepEqual(s.probes, [84532, 11155111], 'the check covers both chain ids');
  // Turnkey's policy no longer allows the signature: the payout of the other network is refused.
  s.fail = refusedBy('permission');
  const c = await f.payouts.create(player, { id: randomUUID(), network: second.id, token: 'USDC', address: PLAYER_WALLET, amountUnits: '20000000' });
  await drive();
  assert.equal(f.codes('payout-signer').length, 1);
  assert.deepEqual(f.codes('payout-signer')[0].params, { kind: 'turnkey', cause: 'permission', during: 'sign' });
  assert.equal(f.codes('payout-signer')[0].network, '');
  assert.match(alertText(f.codes('payout-signer')[0]).advice, /^Вывод во всех сетях остановлен: .+sign_transaction/);
  const stops = await f.db.prepare('SELECT network,stopped_reason,stop_seq FROM chain_payout_networks ORDER BY network').all();
  assert.deepEqual(stops.map(r => [r.network, r.stopped_reason, Number(r.stop_seq)]),
    [['base-sepolia', 'turnkey refused: permission', 1], ['ethereum-sepolia', 'turnkey refused: permission', 1]]);
  assert.equal((await f.row(a.id)).state, 'paid', 'a transfer already signed is followed to its end');
  assert.equal((await f.row(c.id)).state, 'queued');
  assert.equal((await f.txs(c.id)).length, 0);
  assert.deepEqual(await f.balance(player), { available: 170_000_000n, reserved: 20_000_000n });
  await rejects(f.request(player, 5_000_000n), 503, /недоступен/);
  let p = await payoutStatus(f);
  for (const n of p.networks) {
    assert.equal(n.block, 'stopped');
    assert.deepEqual(n.stop?.signer, 'permission');
  }
  assert.equal(p.signer?.refused?.cause, 'permission');
  assert.deepEqual(chainAttention({ ...EMPTY_STATUS, payouts: p }, f.now).filter(i => i.level === 'critical').map(i => i.text),
    ['Сеть Base Sepolia: вывод остановлен, Turnkey отказал в подписи.', 'Сеть Ethereum Sepolia: вывод остановлен, Turnkey отказал в подписи.']);
  // No check runs while the refusal stands, not even the weekly one; no cancel can be signed.
  const signs = s.signs;
  f.advance(TURNKEY_PROBE_MS); await f.step();
  assert.deepEqual([s.probes.length, s.signs], [2, signs]);
  // The owner resumes one network before fixing the policy: the check refuses again and stops it again.
  const owner = randomUUID();
  const seq = async (id: string) => Number((await f.db.prepare('SELECT stop_seq FROM chain_payout_networks WHERE network=?').get(id))!.stop_seq);
  s.probeFail = refusedBy('permission');
  await f.payouts.resume(owner, { commandId: randomUUID(), network: second.id, stopSeq: await seq(second.id), reason: 'Проверяю политику Turnkey' });
  assert.equal((await payoutStatus(f)).signer?.refused, null);
  f.advance(MINUTE); await f.step();
  assert.equal(s.probes.length, 3);
  assert.equal(f.codes('payout-signer').length, 2);
  assert.equal(f.codes('payout-signer')[1].params!.during, 'probe');
  assert.deepEqual([await seq(f.network.id), await seq(second.id)], [1, 2]);
  assert.equal(s.signs, signs, 'nothing signed');
  // The policy is back: after the resume a check passes first, then the queued payout is signed. The other network stays stopped until resumed.
  s.probeFail = null; s.fail = null;
  await f.payouts.resume(owner, { commandId: randomUUID(), network: second.id, stopSeq: await seq(second.id), reason: 'Политика Turnkey возвращена' });
  await drive();
  assert.equal(s.probes.length, 5);
  assert.equal((await f.row(c.id)).state, 'paid');
  assert.equal(other.balance(USDC, PLAYER_WALLET), 20_000_000n);
  p = await payoutStatus(f);
  assert.equal(p.networks.find(n => n.id === f.network.id)?.stop?.signer, 'permission');
  assert.equal(p.networks.find(n => n.id === second.id)?.stop, null);
  assert.deepEqual(await f.balance(player), { available: 170_000_000n, reserved: 0n });
  await f.audit();
});

test('Turnkey: the check runs at start and every 7 days on a payout network; a fault of any other kind is a refusal; key-file signers are not checked', async () => {
  const { signer, s } = remoteSigner();
  const f = await fixture({ signer });
  f.advance(MINUTE); await f.step();
  assert.deepEqual(s.probes, [84532]);
  assert.deepEqual((await payoutStatus(f)).signer, { kind: 'turnkey', organizationId: ORG, outage: null, refused: null,
    probe: { at: f.now, ok: true, chainId: null, organizationName: 'Royal test', cause: null }, chains: [{ chainId: 84532, at: f.now }] });
  f.advance(TURNKEY_PROBE_MS - MINUTE); await f.step();
  assert.equal(s.probes.length, 1);
  f.advance(MINUTE); await f.step();
  assert.equal(s.probes.length, 2);
  // An error that is neither an outage nor a refusal (an unexpected answer) stops payouts like a refusal.
  s.probeFail = new Error('unexpected');
  f.advance(TURNKEY_PROBE_MS); await f.step();
  assert.deepEqual(f.codes('payout-signer').map(a => a.params), [{ kind: 'turnkey', cause: 'answer', during: 'probe' }]);
  assert.equal((await payoutStatus(f)).networks[0].stop?.signer, 'answer');
  // The key-file signer has no check and no Turnkey facts.
  const plain = await fixture();
  plain.advance(MINUTE); await plain.step();
  assert.deepEqual((await payoutStatus(plain)).signer, { kind: 'key-file', organizationId: null, probe: null, outage: null, refused: null });
});

test('Turnkey: a slow check never holds up a payout already signed: its receipt is read while Turnkey is asked; nothing new is signed before the check passed', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer }), player = await f.player(100_000_000n);
  const a = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(a.id)).state, 'sending');
  const b = await f.request(player, 20_000_000n);
  f.chain.mine(); f.chain.finalize();
  // A restart: the check at start answers only when released.
  let release!: () => void;
  s.gate = new Promise<void>(resolve => { release = resolve; });
  f.restart();
  f.advance(2 * MINUTE);
  const stepping = f.step();
  try {
    for (let i = 0; i < 400 && (await f.row(a.id)).state === 'sending'; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal((await f.row(a.id)).state, 'sent', 'the receipt of the signed payout is read while the check is pending');
    assert.equal(s.probes.length, 2, 'the check is still pending');
    assert.equal(s.signs, 1, 'nothing new is signed before the check passed');
    assert.ok(['checking', 'queued'].includes(String((await f.row(b.id)).state)));
    assert.equal((await f.txs(b.id)).length, 0);
  } finally {
    release();
    await stepping;
  }
  s.gate = null;
  assert.equal(s.probes.length, 2);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(a.id)).state, 'paid');
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(b.id)).state, 'sending', 'after the check passed the next payout is signed');
  assert.deepEqual([s.signs, s.probes.length], [2, 2]);
  await paid(f, b.id);
  await f.audit();
});

test('Turnkey: the check probes every chain id payouts are signed on; a policy that refuses the second one is noticed before any payout is signed', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer });
  secondNetwork(f, signer);
  s.refuseOn.add(11155111);
  const player = await f.player(100_000_000n), a = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.deepEqual(s.probes, [84532, 11155111]);
  assert.equal(s.signs, 0, 'nothing is signed: the round did not pass');
  assert.deepEqual(f.codes('payout-signer').map(x => x.params), [{ kind: 'turnkey', cause: 'permission', during: 'probe' }]);
  assert.deepEqual(await stopRows(f), [['base-sepolia', 'turnkey refused: permission'], ['ethereum-sepolia', 'turnkey refused: permission']]);
  let p = await payoutStatus(f);
  assert.deepEqual(p.signer?.probe, { at: f.now, ok: false, chainId: 11155111, organizationName: 'Royal test', cause: 'permission' });
  assert.deepEqual(p.signer?.chains, [{ chainId: 84532, at: f.now }, { chainId: 11155111, at: null }]);
  // The policy allows the second chain id again: after the resume both are probed, then the payout goes.
  s.refuseOn.clear();
  const owner = randomUUID(), seq = Number((await f.db.prepare("SELECT stop_seq FROM chain_payout_networks WHERE network='base-sepolia'").get())!.stop_seq);
  f.advance(MINUTE);
  await f.payouts.resume(owner, { commandId: randomUUID(), network: 'base-sepolia', stopSeq: seq, reason: 'Политика Turnkey дополнена' });
  f.advance(MINUTE); await f.step();
  assert.deepEqual(s.probes, [84532, 11155111, 84532, 11155111]);
  assert.equal((await f.row(a.id)).state, 'sending');
  p = await payoutStatus(f);
  assert.deepEqual([p.signer?.probe?.ok, p.signer?.chains], [true, [{ chainId: 84532, at: f.now }, { chainId: 11155111, at: f.now }]]);
  // The weekly check covers both again.
  f.advance(TURNKEY_PROBE_MS); await f.step();
  assert.deepEqual(s.probes.slice(4), [84532, 11155111]);
  await paid(f, a.id);
  await f.audit();
});

test('Turnkey: a refusal stops only the enabled payout networks; one with payouts off is neither probed nor stopped', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer });
  const { second } = secondNetwork(f, signer, { enabled: false });
  f.advance(MINUTE); await f.step();
  assert.deepEqual(s.probes, [84532]);
  s.probeFail = refusedBy('permission');
  f.advance(TURNKEY_PROBE_MS); await f.step();
  assert.equal(f.codes('payout-signer').length, 1);
  assert.deepEqual(await stopRows(f), [['base-sepolia', 'turnkey refused: permission']]);
  const p = await payoutStatus(f);
  assert.deepEqual([p.networks.find(n => n.id === second.id)?.stop, p.networks.find(n => n.id === second.id)?.block], [null, 'off']);
  // Later steps do not stop it either.
  f.advance(MINUTE); await f.step();
  assert.deepEqual(await stopRows(f), [['base-sepolia', 'turnkey refused: permission']]);
});

test('Turnkey: a stop that could not be saved after a refusal is saved at a later step; the refusal in memory keeps the network closed meanwhile', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer });
  secondNetwork(f, signer);
  f.advance(MINUTE); await f.step();
  const failing = failStopWrites(f, 1);
  s.probeFail = refusedBy('permission');
  f.advance(TURNKEY_PROBE_MS); await f.step();
  assert.equal(failing.count, 0, 'the first stop write failed');
  assert.deepEqual(await stopRows(f), [['ethereum-sepolia', 'turnkey refused: permission']]);
  assert.ok(f.lines.some(l => l === "Chain gateway payouts on base-sepolia: the stop after Turnkey's refusal was not saved; it is tried again at the next step"));
  assert.equal((await payoutStatus(f)).networks.find(n => n.id === 'base-sepolia')?.block, 'signer');
  f.advance(MINUTE); await f.step();
  assert.deepEqual(await stopRows(f), [['base-sepolia', 'turnkey refused: permission'], ['ethereum-sepolia', 'turnkey refused: permission']]);
  assert.equal(s.probes.length, 3, 'no check while the refusal stands');
});

test('Turnkey: a stop is not saved again for a refusal the owner already lifted: a resume saved after the refusal wins over a late retry', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer });
  secondNetwork(f, signer);
  f.advance(MINUTE); await f.step();
  failStopWrites(f, 1);
  s.probeFail = refusedBy('permission');
  f.advance(TURNKEY_PROBE_MS); await f.step();
  assert.deepEqual(await stopRows(f), [['ethereum-sepolia', 'turnkey refused: permission']]);
  // The owner's resume is saved, and the next retry runs before the resume reaches memory (the window between its write and its
  // continuation): the saved resume decides, nothing is stopped again.
  const seq = Number((await f.db.prepare("SELECT stop_seq FROM chain_payout_networks WHERE network='ethereum-sepolia'").get())!.stop_seq);
  f.advance(MINUTE);
  await f.db.prepare("UPDATE chain_payout_networks SET stopped_reason=NULL,stopped_at=NULL WHERE network='ethereum-sepolia'").run();
  await f.db.prepare('INSERT INTO chain_payout_resumes(command_id,network,stop_seq,stopped_reason,actor_id,reason,created_at) VALUES (?,?,?,?,?,?,?)')
    .run(randomUUID(), 'ethereum-sepolia', seq, 'turnkey refused: permission', randomUUID(), 'Политика Turnkey возвращена', f.now);
  f.advance(MINUTE); await f.step();
  assert.deepEqual(await stopRows(f), [], 'neither network is stopped again');
});

test('Turnkey: after a restart a refusal saved as a stop holds signing on every network, also one whose stop was not saved, until the owner resumes', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer });
  secondNetwork(f, signer);
  const player = await f.player(100_000_000n);
  f.advance(MINUTE); await f.step();
  failStopWrites(f, 1);
  s.probeFail = refusedBy('permission');
  f.advance(TURNKEY_PROBE_MS); await f.step();
  assert.deepEqual(await stopRows(f), [['ethereum-sepolia', 'turnkey refused: permission']], 'base-sepolia has no saved stop');
  // The service restarts at once; Turnkey is healthy again.
  s.probeFail = null;
  f.restart();
  const probes = s.probes.length, view = await f.request(player, 10_000_000n);
  for (let i = 0; i < 3; i++) { f.advance(MINUTE); await f.step(); }
  assert.equal(s.signs, 0, 'nothing is signed before the owner resumes');
  assert.equal(s.probes.length, probes, 'no check while the saved refusal stands');
  assert.equal((await f.row(view.id)).state, 'queued');
  let p = await payoutStatus(f);
  assert.equal(p.signer?.refused?.cause, 'permission');
  assert.deepEqual(await stopRows(f), [['base-sepolia', 'turnkey refused: permission'], ['ethereum-sepolia', 'turnkey refused: permission']],
    'the missing stop is saved after the restart');
  await rejects(f.request(player, 5_000_000n), 503);
  // The owner resumes the network: a check passes first, then the payout is signed; the other network stays stopped.
  const seq = Number((await f.db.prepare("SELECT stop_seq FROM chain_payout_networks WHERE network='base-sepolia'").get())!.stop_seq);
  await f.payouts.resume(randomUUID(), { commandId: randomUUID(), network: 'base-sepolia', stopSeq: seq, reason: 'Политика Turnkey возвращена' });
  f.advance(MINUTE); await f.step();
  assert.equal(s.probes.length, probes + 2);
  assert.equal((await f.row(view.id)).state, 'sending');
  p = await payoutStatus(f);
  assert.deepEqual([p.signer?.refused, p.networks.find(n => n.id === 'ethereum-sepolia')?.stop?.signer], [null, 'permission']);
  // Once resumed, another restart does not hold signing again: the resume came after the saved refusal.
  f.restart();
  const next = await f.request(player, 20_000_000n);
  await paid(f, view.id);
  assert.equal((await f.row(next.id)).state, 'paid');
  assert.equal(f.lines.filter(l => l.includes('saved before the restart stands')).length, 1, 'held once, before the resume only');
  await f.audit();
});

test('Turnkey: an owner resume that lands while a restart reads the saved refusal is not undone by that read', async () => {
  const { signer, s } = remoteSigner();
  const f = await multiPayoutFixture({ signer });
  secondNetwork(f, signer);
  const player = await f.player(100_000_000n);
  f.advance(MINUTE); await f.step();
  s.probeFail = refusedBy('permission');
  f.advance(TURNKEY_PROBE_MS); await f.step();
  assert.deepEqual(await stopRows(f), [['base-sepolia', 'turnkey refused: permission'], ['ethereum-sepolia', 'turnkey refused: permission']]);
  s.probeFail = null;
  f.restart();
  f.advance(MINUTE);
  const seq = Number((await f.db.prepare("SELECT stop_seq FROM chain_payout_networks WHERE network='base-sepolia'").get())!.stop_seq);
  // The owner's resume is saved right after the restart read the resumes, before it took the saved refusal.
  const prepare = f.db.prepare.bind(f.db);
  let landed = false;
  f.db.prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (landed || !sql.includes('FROM chain_payout_resumes WHERE created_at>?')) return statement;
    landed = true;
    return Object.assign(Object.create(statement), { get: async (...args: unknown[]) => {
      const row = await statement.get(...args as never[]);
      await f.payouts.resume(randomUUID(), { commandId: randomUUID(), network: 'base-sepolia', stopSeq: seq, reason: 'Политика Turnkey возвращена' });
      return row;
    } });
  }) as typeof f.db.prepare;
  await f.step();
  assert.ok(landed);
  assert.equal((await payoutStatus(f)).signer?.refused, null, 'the resume stands');
  const view = await f.request(player, 10_000_000n);
  f.advance(MINUTE); await f.step();
  assert.equal((await f.row(view.id)).state, 'sending');
  assert.deepEqual(await stopRows(f), [['ethereum-sepolia', 'turnkey refused: permission']]);
});

test('Turnkey signs without a Safe on test chain ids only, as the casino wallet, EIP-1559 only; the owner hears why payouts are off', async () => {
  const { signer, s } = remoteSigner();
  for (const [o, block] of [[{ chainId: 8453, id: 'base', payout: { risk: 'misttrack' as const } }, 'kms'], [{ payout: { txType: 'legacy' as const } }, 'settings'],
    [{ signer: { ...signer, address: '0x7ea5000000000000000000000000000000000008' } }, 'treasury']] as const) {
    const f = await fixture({ signer, ...o }), player = await f.player(100_000_000n);
    f.advance(MINUTE); await f.step();
    assert.equal((await payoutStatus(f)).networks[0].block, block);
    assert.equal(f.codes('payout-settings')[0].params!.cause, block);
    await rejects(f.request(player, 10_000_000n), 503);
  }
  assert.equal(s.signs, 0);
  // The local Safe harness is told apart by its own marker, never by having signTransaction.
  const f = await fixture({ signer });
  assert.ok(f.payouts instanceof ChainPayouts);
});

test('Turnkey end to end against a local fake of its API: whoami and the probe, a payout signed and paid, then a 403 stops payouts', async () => {
  const api = apiKeyPair();
  const file = writeKeyFile(join(directory, 'turnkey-' + randomUUID() + '.json'), keyFileOf(api));
  const fake = await new FakeTurnkey(api.publicKey, KEY).start();
  try {
    const signer = loadTurnkeyPayoutSigner(file, { organizationId: ORG, userId: USER, apiPublicKey: api.publicKey, signWith: TREASURY },
      { baseUrl: fake.url, pollMs: 5 });
    const f = await multiPayoutFixture({ signer }), player = await f.player(100_000_000n);
    const view = await f.request(player, 10_000_000n);
    f.advance(MINUTE); await f.step();
    assert.deepEqual(fake.calls.map(c => c.path), ['/public/v1/query/whoami', '/public/v1/submit/sign_transaction', '/public/v1/submit/sign_transaction']);
    await paid(f, view.id);
    assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 10_000_000n);
    fake.answers.sign = () => ({ status: 403, body: { message: "You don't have sufficient permissions to take this action." } });
    const next = await f.request(player, 20_000_000n);
    f.advance(MINUTE); await f.step();
    assert.deepEqual(f.codes('payout-signer').map(a => a.params), [{ kind: 'turnkey', cause: 'permission', during: 'sign' }]);
    assert.equal((await f.row(next.id)).state, 'queued');
    assert.deepEqual(await f.balance(player), { available: 70_000_000n, reserved: 20_000_000n });
    assert.deepEqual(fake.faults, []);
    assert.ok(!f.lines.join('\n').includes(api.privateKey));
    await f.audit();
  } finally {
    await fake.close();
  }
});

test('a slow Turnkey, whose every signature comes later than the service waits, signs the probe and the payout once each', async () => {
  const api = apiKeyPair();
  const file = writeKeyFile(join(directory, 'turnkey-' + randomUUID() + '.json'), keyFileOf(api));
  const fake = await new FakeTurnkey(api.publicKey, KEY).start();
  try {
    const clock = { f: null as Fixture | null };
    const signer = loadTurnkeyPayoutSigner(file, { organizationId: ORG, userId: USER, apiPublicKey: api.publicKey, signWith: TREASURY },
      { baseUrl: fake.url, pollMs: 5, timeoutMs: 100, now: () => clock.f?.now ?? Date.now() });
    const f = await multiPayoutFixture({ signer }), player = await f.player(100_000_000n);
    clock.f = f;
    // Every new body is a signature of the plan; its answer comes to the next request with the same body.
    const signed = new Map<string, string>();
    fake.answers.sign = call => {
      const body = JSON.stringify(call.body), done = signed.get(body);
      if (done) return { status: 200, body: activity('ACTIVITY_STATUS_COMPLETED', done) };
      signed.set(body, fake.sign(String((call.body.parameters as Record<string, unknown>).unsignedTransaction)));
      return { status: 200, hang: true };
    };
    const view = await f.request(player, 10_000_000n);
    for (let i = 0; i < 4 && (await f.row(view.id)).state !== 'sending'; i++) { f.advance(MINUTE * 2 ** i); await f.step(); }
    assert.equal((await f.row(view.id)).state, 'sending');
    assert.equal(signed.size, 2);
    await paid(f, view.id);
    assert.equal(f.chain.balance(USDC, PLAYER_WALLET), 10_000_000n);
    await f.audit();
  } finally {
    await fake.close();
  }
});

test('createChainPayouts takes one payout signer: the turnkey settings with TURNKEY_API_KEY_FILE, or a key file, never both and never a key in the environment', async () => {
  const f = await fixture(), { signer } = remoteSigner();
  const turnkey = { organizationId: ORG, userId: USER, apiPublicKey: '02' + 'a'.repeat(64), signWith: TREASURY };
  const store = (config: ChainGatewayConfig) => Object.create(f.store, { config: { value: config } }) as ChainDepositStore;
  const withTurnkey = store({ ...f.config, turnkey });
  const noRead = () => { throw new Error('no key file read'); };
  let loaded: unknown[] = [];
  const load = (path: string, settings: unknown) => { loaded = [path, settings]; return signer; };
  assert.throws(() => createChainPayouts(f.store, f.wallet, { TURNKEY_API_KEY: 'x' }), /Use TURNKEY_API_KEY_FILE/);
  assert.throws(() => createChainPayouts(withTurnkey, f.wallet, { CHAIN_GATEWAY_TREASURY_KEY_FILE: '/key', TURNKEY_API_KEY_FILE: '/api' }, noRead, noRead, null, load),
    /Choose one payout signer/);
  assert.throws(() => createChainPayouts(withTurnkey, f.wallet, {}, noRead, noRead, null, load), /TURNKEY_API_KEY_FILE is required with the turnkey settings/);
  assert.throws(() => createChainPayouts(f.store, f.wallet, { TURNKEY_API_KEY_FILE: '/api' }, noRead, noRead, null, load), /needs the turnkey settings/);
  assert.equal(loaded.length, 0);
  const made = createChainPayouts(withTurnkey, f.wallet, { TURNKEY_API_KEY_FILE: '/api' }, noRead, noRead, null, load);
  assert.ok(made instanceof ChainPayouts);
  assert.deepEqual(loaded, ['/api', turnkey]);
  // A missing or refused key file stops the start with the reader's fixed text.
  assert.throws(() => createChainPayouts(withTurnkey, f.wallet, { TURNKEY_API_KEY_FILE: join(directory, 'missing-api-key.json') }, noRead, noRead, null),
    /^Error: TURNKEY_API_KEY_FILE not found$/);
});

test('createChainPayouts with the own signing server: payoutSigner picks the one that signs, the other is the reserve; the key of the server is refused here', async () => {
  const f = await fixture(), turnkey = { organizationId: ORG, userId: USER, apiPublicKey: '02' + 'a'.repeat(64), signWith: TREASURY };
  const signingServer = { url: 'http://payout-signer:2590', address: '0x' + '7'.repeat(40) };
  const noRead = () => { throw new Error('no key file read'); };
  let turnkeyLoads: unknown[][] = [], serverLoads: unknown[][] = [];
  const loadTurnkey = (path: string, settings: unknown, options: { ceilings: ReadonlyMap<number, bigint> }) => { turnkeyLoads.push([path, settings, [...options.ceilings]]); return remoteSigner().signer; };
  const loadServer = (path: string, settings: { address: string }, options?: { ceilings?: ReadonlyMap<number, bigint> }) => {
    serverLoads.push([path, settings, [...options!.ceilings!]]);
    return { ...remoteSigner().signer, kind: 'server' as const, organizationId: null, address: settings.address };
  };
  const make = (config: Partial<ChainGatewayConfig>, env: NodeJS.ProcessEnv) => {
    turnkeyLoads = []; serverLoads = [];
    return createChainPayouts(Object.create(f.store, { config: { value: { ...f.config, ...config } } }) as ChainDepositStore, f.wallet, env, noRead, noRead, null, loadTurnkey, undefined, loadServer);
  };
  const both = { TURNKEY_API_KEY_FILE: '/api', PAYOUT_SIGNER_SECRET_FILE: '/secret' }, ceilings = [[84532, f.network.payout!.maxFeeWei]];
  const signer = async (payouts: ChainPayouts) => (await payouts.decorate(chainStatusDisabled(f.now))).payouts!.signer!;
  // Turnkey signs, the server is the reserve.
  let status = await signer(make({ turnkey, signingServer, payoutSigner: 'turnkey' }, both));
  assert.deepEqual([status.kind, status.standby?.kind, status.standby?.address], ['turnkey', 'server', checksumAddress(signingServer.address)]);
  assert.deepEqual([turnkeyLoads, serverLoads], [[['/api', turnkey, ceilings]], [['/secret', signingServer, ceilings]]]);
  // The server signs: Turnkey's key file is not read and may be gone; its settings may stay.
  for (const [config, env] of [[{ turnkey, signingServer, payoutSigner: 'server' }, both], [{ signingServer, payoutSigner: 'server' }, { PAYOUT_SIGNER_SECRET_FILE: '/secret' }]] as [Partial<ChainGatewayConfig>, NodeJS.ProcessEnv][]) {
    status = await signer(make(config, env));
    assert.deepEqual([status.kind, status.standby, turnkeyLoads.length, serverLoads.length], ['server', undefined, 0, 1]);
  }
  for (const [config, env, error] of [
    [{ turnkey, signingServer, payoutSigner: 'turnkey' }, { TURNKEY_API_KEY_FILE: '/api' }, /PAYOUT_SIGNER_SECRET_FILE is required with the signingServer settings/],
    [{ turnkey, signingServer, payoutSigner: 'turnkey' }, { PAYOUT_SIGNER_SECRET_FILE: '/secret' }, /TURNKEY_API_KEY_FILE is required/],
    [{ turnkey }, both, /PAYOUT_SIGNER_SECRET_FILE needs the signingServer settings/],
    [{ signingServer, payoutSigner: 'server' }, { PAYOUT_SIGNER_SECRET_FILE: '/secret', CHAIN_GATEWAY_TREASURY_KEY_FILE: '/key' }, /Choose one payout signer: CHAIN_GATEWAY_TREASURY_KEY_FILE or the signingServer settings/],
    [{}, { PAYOUT_SIGNER_SECRET: 'x' }, /Use PAYOUT_SIGNER_SECRET_FILE/], [{}, { PAYOUT_SIGNER_KEY: 'x' }, /belongs to the signing server only/],
    [{ signingServer, payoutSigner: 'server' }, { PAYOUT_SIGNER_SECRET_FILE: '/secret', PAYOUT_SIGNER_KEY_FILE: '/key' }, /belongs to the signing server only/],
  ] as [Partial<ChainGatewayConfig>, NodeJS.ProcessEnv, RegExp][]) {
    assert.throws(() => make(config, env), error);
    assert.deepEqual([turnkeyLoads.length, serverLoads.length], [0, 0], String(error));
  }
});

test('the turnkey block is read from the gateway file and refused when malformed', () => {
  const env = { CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/test',
    CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY: 'https://one.example/rpc', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY: 'https://two.example/rpc' };
  const network = { id: 'base-sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, blacklist: 'circle' }], dailyRequestBudget: { primary: 1000, secondary: 1000 },
    depositRisk: { mode: 'testnet-skip', holdScore: 71 } };
  const turnkey = { organizationId: ORG, userId: USER, apiPublicKey: '03' + 'b'.repeat(64), signWith: checksumAddress(TREASURY) };
  const read = (extra: Record<string, unknown>) => () => JSON.stringify({ networks: [network], ...extra });
  assert.deepEqual(chainGatewayConfig(env, read({ turnkey })).turnkey, { ...turnkey, signWith: TREASURY });
  assert.equal(chainGatewayConfig(env, read({})).turnkey, undefined);
  assert.throws(() => chainGatewayConfig(env, read({ turnkey: { ...turnkey, apiKey: 'secret' } })), /Invalid turnkey settings: expected exactly/);
  assert.throws(() => chainGatewayConfig(env, read({ turnkey: { ...turnkey, userId: 'x' } })), /Invalid turnkey\.userId/);
});

/** The fixture with a second network of its own chain beside Base Sepolia; silent: the networks whose providers do not answer. */
async function twoNetworks() {
  const f = await fixture(), silent = new Set<string>(), hanging = new Set<string>(), other = new FakeRpc(Object.assign(new FakeChain(), { chainId: 80002 }));
  const second: ChainNetwork = { ...f.network, id: 'polygon-amoy', name: 'Polygon Amoy', chainId: 80002 };
  f.config.networks.push(second);
  f.payouts = new ChainPayouts(f.store, f.wallet, f.config, network => network.id === second.id ? { primary: other, secondary: other } : { primary: f.primary, secondary: f.secondary }, SIGNER,
    { sanctions: f.sanctions, risk: null }, () => f.now, line => f.lines.push(line));
  // A Safe quote is the only thing the form asks the chain for: a direct network is made silent where that is read.
  const inner = f.payouts as unknown as { safeSnapshot(network: ChainNetwork): Promise<null> };
  inner.safeSnapshot = async network => {
    if (hanging.has(network.id)) return new Promise(() => {});
    if (silent.has(network.id)) throw new CryptoError(503, 'silent');
    return null;
  };
  return { ...f, second, silent, hanging,
    offer: async (player: string) => (await f.payouts.player(player)).networks.map(n => n.offered === false ? '-' + n.id : n.id),
    ask: (player: string, network: string, units = 10_000_000n) => f.payouts.create(player, { id: randomUUID(), network, token: 'USDC', address: PLAYER_WALLET, amountUnits: String(units) }) };
}

test('money goes out by the network it came in by while its casino wallet pays in full; otherwise the player chooses', async () => {
  const f = await twoNetworks(), refused = /^Выбери сеть, из которой пришло пополнение: Polygon Amoy\.$/;
  // Nothing says where the money came from (a credit of the owner): every network is open.
  const credited = await f.player();
  assert.deepEqual(await f.offer(credited), ['base-sepolia', 'polygon-amoy']);
  assert.equal((await f.ask(credited, 'polygon-amoy')).network, 'polygon-amoy');

  const player = await f.player();
  await unfinalDeposit(f as unknown as Fixture, player, 20_000_000n, 'provisional', 'polygon-amoy');
  assert.deepEqual(await f.offer(player), ['polygon-amoy', '-base-sepolia']);
  await rejects(f.ask(player, 'base-sepolia'), 409, refused);
  assert.equal(cashierEnglish['Выбери сеть, из которой пришло пополнение: {0}.'], 'Choose the network your deposit came by: {0}.');
  // A deposit the network took back says nothing about the player's network.
  const lost = await f.player();
  await unfinalDeposit(f as unknown as Fixture, lost, 20_000_000n, 'rolled_back', 'polygon-amoy');
  assert.deepEqual(await f.offer(lost), ['base-sepolia', 'polygon-amoy']);
  // Money that came by both goes out by either.
  const both = await f.player();
  for (const id of ['polygon-amoy', 'base-sepolia']) await unfinalDeposit(f as unknown as Fixture, both, 20_000_000n, 'provisional', id);
  assert.deepEqual(await f.offer(both), ['base-sepolia', 'polygon-amoy']);

  // The network of the deposit cannot pay the largest withdrawal today: it stays the first choice, and the others open.
  f.second.payout = { ...f.second.payout!, casinoDailyUnits: 400_000_000n };
  assert.deepEqual(await f.offer(player), ['polygon-amoy', 'base-sepolia']);
  f.second.payout = { ...f.second.payout!, casinoDailyUnits: PAYOUT.casinoDailyUnits };
  assert.deepEqual(await f.offer(player), ['polygon-amoy', '-base-sepolia']);
  // Without the coin for the fees nothing goes out there either.
  const gas = (wei: bigint) => f.db.prepare(`INSERT INTO chain_payout_networks(network,treasury,gas_wei,updated_at) VALUES ('polygon-amoy',?,?,0)
    ON CONFLICT(network) DO UPDATE SET gas_wei=excluded.gas_wei`).run(f.second.payout!.treasury, String(wei));
  await gas(f.second.payout!.lowGasWei - 1n);
  assert.deepEqual(await f.offer(player), ['polygon-amoy', 'base-sepolia']);
  await gas(f.second.payout!.lowGasWei);
  assert.deepEqual(await f.offer(player), ['polygon-amoy', '-base-sepolia']);
  // With nothing left there the form opens on a network that pays.
  f.second.payout = { ...f.second.payout!, casinoDailyUnits: 10_000_000n };
  assert.deepEqual(await f.offer(player), ['base-sepolia', 'polygon-amoy']);
  assert.equal((await f.ask(player, 'base-sepolia')).state, 'checking');
});

test('a sum the network of the deposit does not pay goes out by another one, or a small balance would never leave', async () => {
  const f = await twoNetworks(), player = await f.player(40_000_000n), refused = /^Выбери сеть, из которой пришло пополнение: Polygon Amoy\.$/;
  await unfinalDeposit(f as unknown as Fixture, player, 20_000_000n, 'provisional', 'polygon-amoy');
  await rejects(f.ask(player, 'base-sepolia', 20_000_000n), 409, refused);
  f.second.payout = { ...f.second.payout!, minUnits: 50_000_000n };
  // The form still names the network of the deposit; it knows the balance and opens the others itself.
  assert.deepEqual(await f.offer(player), ['polygon-amoy', '-base-sepolia']);
  await rejects(f.ask(player, 'polygon-amoy', 40_000_000n), 400, /^Минимальная сумма вывода 50,00 USD\.$/);
  // Silent or not, it does not pay this sum.
  f.silent.add('polygon-amoy');
  assert.equal((await f.ask(player, 'base-sepolia', 20_000_000n)).network, 'base-sepolia');
  f.silent.clear();
  const rich = await f.player(400_000_000n);
  await unfinalDeposit(f as unknown as Fixture, rich, 20_000_000n, 'provisional', 'polygon-amoy');
  await rejects(f.ask(rich, 'base-sepolia', 50_000_000n), 409, refused);
  assert.equal((await f.ask(rich, 'base-sepolia', 49_999_999n)).network, 'base-sepolia');
});

test('a network whose providers are silent closes no other one, and is not replaced by another for the money that came by it', async () => {
  const f = await twoNetworks(), player = await f.player(), credited = await f.player();
  await unfinalDeposit(f as unknown as Fixture, player, 20_000_000n, 'provisional', 'polygon-amoy');
  const asked = await f.ask(player, 'polygon-amoy');
  f.silent.add('base-sepolia');
  assert.deepEqual([await f.offer(player), await f.offer(credited)], [['polygon-amoy'], ['polygon-amoy']]);
  f.silent.clear(); f.silent.add('polygon-amoy');
  assert.deepEqual(await f.offer(credited), ['base-sepolia']);
  // It answers again in a minute, so the player is asked to wait, not sent elsewhere, and still sees the withdrawals under way.
  assert.deepEqual(await f.offer(player), ['-base-sepolia']);
  const under = await f.payouts.player(player);
  assert.deepEqual([under.enabled, under.payouts.map(p => p.id)], [true, [asked.id]]);
  await rejects(f.ask(player, 'base-sepolia'), 409, /Polygon Amoy/);
  f.silent.add('base-sepolia');
  await rejects(f.payouts.player(credited), 503);
  // A provider that hangs is silent after a while and does not hold back the answer about the others.
  f.silent.clear(); f.payouts.answerMs = 50; f.hanging.add('polygon-amoy');
  assert.deepEqual([await f.offer(credited), await f.offer(player)], [['base-sepolia'], ['-base-sepolia']]);
  f.hanging.clear();
  await f.payouts.cancel(player, asked.id);
  // The owner closed the network: the money may go out by another one.
  f.silent.clear(); f.second.payout = { ...f.second.payout!, enabled: false };
  assert.deepEqual(await f.offer(player), ['base-sepolia']);
  assert.equal((await f.ask(player, 'base-sepolia')).network, 'base-sepolia');
});
