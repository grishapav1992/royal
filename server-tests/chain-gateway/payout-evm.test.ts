import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateToAddress } from '@ethereumjs/util';
import { EvmNode, NodeError, hex, pad, selector } from './evm-node';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import type { ChainGatewayConfig, ChainNetwork, ChainPayoutSettings } from '../../server/chain-gateway/config';
import { ChainDepositStore, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import type { ChainReader } from '../../server/chain-gateway/rpc';
import { KEY_ARN, mockKms } from './kms-fixture';
import { createKmsTreasurySigner, createTreasurySigner, type PayoutSigner } from '../../server/chain-gateway/signer';
import { JsonRpcSweepClient } from '../../server/chain-gateway/sweep-rpc';
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';

// Payouts end to end on a real EVM: the factory deployed with the casino wallet as its treasury, test tokens with the issuers'
// blacklist views, signatures from a test key file or an in-memory KMS client, and the real JSON-RPC clients talking to a node that checks
// every transaction on its own. The ledger and the payout rows are real (PostgreSQL).

const MINUTE = 60_000, START = Date.UTC(2026, 11, 14, 12);
const KEY = Uint8Array.from(Buffer.from('4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318', 'hex'));
const SIGNER = createTreasurySigner(KEY, '0x' + hex(privateToAddress(KEY))), TREASURY = SIGNER.address;
const DESTINATION = '0x52908400098527886e0f7030069857d2e4169ee7', OTHER = '0x8617e340b3d01fa5f11f306f4090fd50e238070d';
/** The gas payer of sweeps the factory accepts; payouts never use it. */
const SWEEPER = '0x5eeb000000000000000000000000000000000005';
const PAYOUT: ChainPayoutSettings = { enabled: true, treasury: TREASURY, minUnits: 1_000_000n, maxUnits: 500_000_000n, playerDailyUnits: 1_000_000_000n,
  casinoDailyUnits: 2_000_000_000n, autoApproveUnits: 100_000_000n, riskReviewScore: 70, risk: 'testnet-skip', txType: 'eip1559',
  maxFeeWei: 1_000_000_000n, minTipWei: 1_000_000n, lowGasWei: 10n ** 15n, symbol: 'ETH' };

/** The L1 data fee of every transaction on the Base Sepolia node (an OP Stack chain). */
const L1_FEE = 2_000_000_000_000n;
const databases: PostgresDatabase[] = [];
afterEach(async () => { for (const db of databases.splice(0)) { await db.dropSchema().catch(() => {}); await db.close(); } });
const directory = mkdtempSync(join(tmpdir(), 'royal-payout-evm-'));
after(() => rmSync(directory, { recursive: true, force: true }));

/**
 * A payment service on a node. With `node` and `db` it starts again on an existing chain and database (a restart, or a database
 * restored from a backup), its clock at `start`.
 */
async function setup(o: { chainId?: number; id?: string; txType?: 'eip1559' | 'legacy'; symbol?: string; native?: bigint; node?: EvmNode; db?: PostgresDatabase;
  start?: number; signer?: PayoutSigner; playerDailyWithdrawals?: number; payout?: Partial<ChainPayoutSettings> } = {}) {
  const id = o.id ?? 'base-sepolia';
  const node = o.node ?? await EvmNode.create(o.chainId ?? 84532, { senders: [[TREASURY, o.native ?? 10n ** 18n]], treasury: TREASURY,
    sweeper: SWEEPER, ...(id === 'base-sepolia' ? { l1Fee: L1_FEE } : {}) });
  const db = o.db ?? new PostgresDatabase(':memory:');
  if (!o.db) {
    databases.push(db);
    await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  }
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  const nowpayments = new Proxy({}, { get() { return () => { throw new Error('must not call NOWPayments'); }; } }) as CryptoProvider;
  let clock = o.start ?? START, deposits = 0;
  const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, nowpayments, outbox.ready, () => clock, undefined,
    change => outbox.record(change), true);
  const network: ChainNetwork = { id, name: 'Test', chainId: node.chainId, factory: node.factory, blockSeconds: 2, maxBlockRange: 500,
    lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: node.usdc, decimals: 6, currency: 'USD', blacklist: 'circle' },
      { symbol: 'USDT', contract: node.usdt, decimals: 18, currency: 'USD', blacklist: 'usdt' }],
    primaryRpc: 'https://a.example/key', secondaryRpc: 'https://b.example/key', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
    depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 }, payout: { ...PAYOUT, txType: o.txType ?? 'eip1559', symbol: (o.symbol ?? 'ETH') as ChainPayoutSettings['symbol'], ...o.payout } };
  const config: ChainGatewayConfig = { enabled: true, autoApproveEnabled: true, minDepositUnits: 1_000_000n,
    networks: [network], playerDailyWithdrawals: o.playerDailyWithdrawals ?? 1 };
  const refuse = new Proxy({}, { get: () => () => { throw new Error('payouts never read through the scanner'); } }) as ChainReader;
  const alerts: ChainAlertInput[] = [], lines: string[] = [];
  const store = new ChainDepositStore(wallet, config, () => ({ primary: refuse, secondary: refuse }), () => clock, () => {});
  const report = store.report.bind(store);
  store.report = (alert, message, gated) => { alerts.push(alert); report(alert, message, gated); };
  await store.ready;
  const lose = { primary: 0, secondary: 0 };
  const client = (role: 'primary' | 'secondary') => new JsonRpcSweepClient(network[role === 'primary' ? 'primaryRpc' : 'secondaryRpc'],
    node.fetcher(() => 0n, () => lose[role] > 0 && lose[role]-- > 0));
  const f = {
    node, db, wallet, network, alerts, lines, lose,
    clients: { primary: client('primary'), secondary: client('secondary') },
    get now() { return clock; },
    advance(ms: number) { clock += ms; },
    make(signer: PayoutSigner = o.signer ?? SIGNER) { return new ChainPayouts(store, wallet, config, () => f.clients, signer, { sanctions: new SanctionsList(undefined, () => clock), risk: null }, () => clock,
      line => lines.push(line)); },
    payouts: undefined as unknown as ChainPayouts,
    restart(signer?: PayoutSigner) { f.clients = { primary: client('primary'), secondary: client('secondary') }; f.payouts = f.make(signer); },
    async player(units: bigint) {
      const id = randomUUID();
      await db.prepare('INSERT INTO accounts VALUES (?)').run(id);
      await wallet.creditChainDeposit(id, randomUUID(), `${network.id}:0x${(++deposits).toString(16).padStart(64, '0')}:0`, String(units), { currency: 'usdc' }, async () => {});
      return id;
    },
    /** The casino wallet receives tokens (as sweeps would bring them). */
    fund: (token: string, raw: bigint) => node.mine([{ to: token, data: selector('mint(address,uint256)') + pad(TREASURY) + pad(raw) }]),
    request: (player: string, units: bigint, token: 'USDC' | 'USDT' = 'USDC', address = DESTINATION) =>
      f.payouts.create(player, { id: randomUUID(), network: network.id, token, address, amountUnits: String(units) }),
    async drive(iterations = 6) { for (let i = 0; i < iterations; i++) { f.advance(2 * MINUTE); await f.payouts.step(); await node.mine(); node.finalize(); } },
    row: async (id: string) => (await db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!,
    balance: async (player: string) => {
      const row = (await db.prepare('SELECT balance_units,reserved_units FROM crypto_wallets WHERE account_id=?').get(player))!;
      return { available: BigInt(row.balance_units), reserved: BigInt(row.reserved_units) };
    },
    codes: (code: string) => alerts.filter(a => a.code === code),
    ours: () => node.mined.filter(m => m.from === TREASURY),
    txs: (payout: string) => db.prepare('SELECT * FROM chain_payout_txs WHERE payout_id=? ORDER BY attempt').all(payout),
  };
  f.payouts = f.make();
  return f;
}

test('two payouts on a real EVM: checks, automatic approval, signing, sending, finality; tokens and fees match to the unit', async () => {
  const f = await setup({ playerDailyWithdrawals: 2 });
  await f.fund(f.node.usdc, 1_000_000_000n);
  await f.fund(f.node.usdt, 1_000n * 10n ** 18n);
  const player = await f.player(300_000_000n);
  const gasBefore = await f.node.balance(TREASURY);
  const usdc = await f.request(player, 75_500_000n);
  const usdt = await f.request(player, 20_000_001n, 'USDT', OTHER);
  assert.deepEqual(await f.balance(player), { available: 300_000_000n - 95_500_001n, reserved: 95_500_001n });
  await f.drive(10);
  const rows = [await f.row(usdc.id), await f.row(usdt.id)];
  // Both were accepted at the same moment: either may take nonce 0, one after the other.
  assert.deepEqual(rows.map(r => [r.state, r.approval]), [['paid', 'auto'], ['paid', 'auto']]);
  assert.deepEqual(rows.map(r => Number(r.nonce)).sort(), [0, 1]);
  assert.deepEqual(JSON.parse(rows[0].checks).blacklist, 'clean', 'the issuer view answered on both providers');
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 75_500_000n);
  assert.equal(await f.node.tokenBalance(f.node.usdt, OTHER), 20_000_001n * 10n ** 12n, '1:1 in an 18-decimal token');
  assert.equal(await f.node.tokenBalance(f.node.usdc, TREASURY), 1_000_000_000n - 75_500_000n);
  assert.deepEqual(await f.balance(player), { available: 300_000_000n - 95_500_001n, reserved: 0n });
  assert.equal(gasBefore - await f.node.balance(TREASURY), rows.reduce((sum, r) => sum + BigInt(r.fee_wei), 0n), 'the fee recorded is what the wallet paid');
  assert.ok(rows.every(r => BigInt(r.fee_wei) > L1_FEE), 'the L1 data fee of Base Sepolia is part of it');
  assert.deepEqual(f.ours().map(m => m.nonce), [0n, 1n]);
  assert.deepEqual(rows.map(r => r.final_hash), rows.map(r => f.ours()[Number(r.nonce)].hash));
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
  const operations = await f.db.prepare("SELECT state,detail FROM crypto_operations WHERE kind='withdrawal' ORDER BY created_at,id").all();
  assert.deepEqual(operations.map(o => o.state), ['finished', 'finished']);
  assert.equal(f.codes('payout-log').length, 0, 'the Transfer log matched');
});

test('a legacy network signs EIP-155 payouts the node accepts', async () => {
  const f = await setup({ chainId: 97, id: 'bnb-testnet', txType: 'legacy', symbol: 'BNB' });
  await f.fund(f.node.usdt, 1_000n * 10n ** 18n);
  const player = await f.player(100_000_000n);
  const view = await f.request(player, 50_000_000n, 'USDT');
  await f.drive();
  const row = await f.row(view.id);
  assert.deepEqual([row.state, row.tx_type], ['paid', 0]);
  assert.equal(await f.node.tokenBalance(f.node.usdt, DESTINATION), 50_000_000n * 10n ** 12n);
  assert.equal(f.ours()[0].type, 0);
});

test('the issuer blacklist on a real token: the payout is rejected and the money returns, nothing is signed', async () => {
  const f = await setup({ playerDailyWithdrawals: 2 });
  await f.fund(f.node.usdc, 1_000_000_000n);
  await f.node.mine([{ to: f.node.usdc, data: selector('setBlacklisted(address,bool)') + pad(DESTINATION) + pad(1n) }]);
  await f.node.mine([{ to: f.node.usdt, data: selector('addBlackList(address)') + pad(OTHER) }]);
  const player = await f.player(100_000_000n);
  const circle = await f.request(player, 10_000_000n);
  const tether = await f.request(player, 10_000_000n, 'USDT', OTHER);
  await f.drive(2);
  for (const id of [circle.id, tether.id]) {
    const row = await f.row(id);
    assert.deepEqual([row.state, row.end_reason, JSON.parse(row.checks).blacklist], ['rejected', 'check-blacklist', 'listed']);
  }
  assert.deepEqual(await f.balance(player), { available: 100_000_000n, reserved: 0n });
  assert.equal(f.ours().length, 0);
  assert.equal(f.codes('payout-hit').length, 2);
});

test('lost answers and a restart between saving and sending: the node gets the saved bytes and the payout ends once', async () => {
  const f = await setup();
  await f.fund(f.node.usdc, 1_000_000_000n);
  const player = await f.player(100_000_000n);
  const view = await f.request(player, 30_000_000n);
  // Both providers take the transaction but their answers are lost; the service restarts before it hears anything.
  f.lose.primary = 1; f.lose.secondary = 1;
  f.advance(MINUTE);
  await f.payouts.step();
  assert.equal((await f.row(view.id)).state, 'sending');
  f.restart();
  await f.drive();
  const row = await f.row(view.id);
  assert.equal(row.state, 'paid');
  const attempts = await f.db.prepare('SELECT hash FROM chain_payout_txs WHERE payout_id=?').all(view.id);
  assert.equal(attempts.length, 1, 'no second signature');
  assert.deepEqual(f.ours().map(m => m.hash), [attempts[0].hash]);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 30_000_000n);
  assert.deepEqual(await f.balance(player), { available: 70_000_000n, reserved: 0n });
});

test('KMS payout on Base Sepolia EVM: a lost answer and restart reuse the only signed transaction', async () => {
  const { client, calls } = mockKms(KEY);
  const signer = await createKmsTreasurySigner(client, KEY_ARN, TREASURY);
  const f = await setup({ signer });
  const units = 25_000_000n;
  await f.fund(f.node.usdc, units);
  const player = await f.player(100_000_000n);
  const view = await f.request(player, units);
  f.lose.primary = 1; f.lose.secondary = 1;
  f.advance(MINUTE);
  await f.payouts.step();
  assert.equal((await f.row(view.id)).state, 'sending');
  assert.deepEqual(await f.balance(player), { available: 75_000_000n, reserved: units });
  assert.equal(calls.length, 1);
  f.restart();
  await f.drive();
  const row = await f.row(view.id);
  assert.deepEqual([row.state, row.approval, row.tx_type], ['paid', 'auto', 2]);
  assert.equal(calls.length, 1);
  assert.deepEqual(f.ours().map(m => m.hash), [row.final_hash]);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), units);
  assert.deepEqual(await f.balance(player), { available: 75_000_000n, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('KMS key change stops signing, releases no reserve and sends nothing until a verified restart', async () => {
  const { client, calls } = mockKms(KEY);
  const sign = client.sign;
  const signer = await createKmsTreasurySigner(client, KEY_ARN, TREASURY);
  client.sign = async (...args) => ({ ...await sign(...args), KeyId: 'private-canary' });
  const f = await setup({ signer });
  await f.fund(f.node.usdc, 25_000_000n);
  const player = await f.player(100_000_000n);
  const view = await f.request(player, 25_000_000n);
  await f.drive(3);
  assert.equal(calls.length, 1);
  assert.equal(f.codes('payout-signer').length, 1);
  assert.doesNotMatch(JSON.stringify([f.alerts, f.lines]), /private-canary|arn:aws/);
  assert.deepEqual(await f.txs(view.id), []);
  assert.equal(f.ours().length, 0);
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.deepEqual(await f.balance(player), { available: 75_000_000n, reserved: 25_000_000n });
  client.sign = sign;
  await f.drive(2);
  assert.equal(calls.length, 1, 'a successful client alone cannot restart signing');
  f.restart(await createKmsTreasurySigner(client, KEY_ARN, TREASURY));
  await f.drive();
  assert.equal((await f.row(view.id)).state, 'paid');
  assert.equal(calls.length, 2);
  assert.equal(f.ours().length, 1);
  assert.deepEqual(await f.balance(player), { available: 75_000_000n, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('the casino wallet without the tokens waits: nothing is sent, the reserve stays; topped up, the payout goes', async () => {
  const f = await setup();
  const player = await f.player(100_000_000n);
  const view = await f.request(player, 30_000_000n);
  await f.drive(3);
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.ok(f.codes('payout-tokens').length >= 1);
  assert.equal(f.ours().length, 0);
  await f.fund(f.node.usdc, 30_000_000n);
  f.advance(10 * MINUTE);
  await f.drive();
  assert.equal((await f.row(view.id)).state, 'paid');
  assert.equal(await f.node.tokenBalance(f.node.usdc, TREASURY), 0n);
});

const ownerCommand = (payoutId: string, playerId: string, reason = 'Проверено в обозревателе блоков') => ({ commandId: randomUUID(), payoutId, playerId, reason });

test('a database restored from a backup taken before the payout was signed: the chain search finds its transfer, nothing is paid twice', async () => {
  const f = await setup();
  await f.fund(f.node.usdc, 1_000_000_000n);
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 30_000_000n);
  const file = join(directory, 'backup-' + randomUUID() + '.json');
  await f.db.snapshot(file);  // the nightly backup, taken while the payout is being checked
  await f.drive(8);
  assert.equal((await f.row(view.id)).state, 'paid');
  // The payment database is restored from that backup; the service starts on it.
  const restored = await PostgresDatabase.restore(file);
  databases.push(restored);
  const g = await setup({ node: f.node, db: restored, start: f.now });
  await g.drive(8);
  const row = await g.row(view.id);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 30_000_000n, 'paid once');
  assert.equal(f.ours().length, 1);
  assert.deepEqual([row.state, JSON.parse(row.review)], ['approval', ['transfer']]);
  assert.equal(JSON.parse(row.evidence).txHash, f.ours()[0].hash);
  assert.equal(g.codes('payout-found').length, 1);
  assert.deepEqual(await g.balance(player), { available: 270_000_000n, reserved: 30_000_000n });
  // The owner marks it paid with the hash: both providers have the exact transfer final.
  const marked = await g.payouts.markPaid(randomUUID(), { ...ownerCommand(view.id, player), txHash: f.ours()[0].hash });
  assert.equal(marked.payout.state, 'paid');
  assert.deepEqual(await g.balance(player), { available: 270_000_000n, reserved: 0n });
  assert.deepEqual(await g.wallet.audit(), { ok: true, mismatches: 0 });
});

test('a restored database with a saved nonce: the transfer is found before signing, never sent again; the network stops at the next signing until the owner resumes it', async () => {
  const f = await setup({ playerDailyWithdrawals: 2 });
  await f.fund(f.node.usdc, 1_000_000_000n);
  const player = await f.player(300_000_000n);
  const first = await f.request(player, 10_000_000n);
  await f.drive(8);
  assert.equal((await f.row(first.id)).state, 'paid');
  const view = await f.request(player, 30_000_000n);
  const file = join(directory, 'backup-' + randomUUID() + '.json');
  await f.db.snapshot(file);
  await f.drive(8);
  assert.equal((await f.row(view.id)).state, 'paid');
  const restored = await PostgresDatabase.restore(file);
  databases.push(restored);
  const g = await setup({ node: f.node, db: restored, start: f.now, playerDailyWithdrawals: 2 });
  await g.drive(3);
  // The background chain search finds the transfer the newer database made before the payout is signed again: it goes to the owner.
  let row = await g.row(view.id);
  assert.deepEqual([row.state, JSON.parse(row.review)], ['approval', ['transfer']]);
  assert.equal(g.codes('payout-found').length, 1);
  assert.equal(f.ours().length, 2);
  // The next payout to be signed meets the nonce the newer database used: the network stops before signing anything.
  // Another player, credited under a deposit key the restored database has not seen (g counts its deposits from one again).
  const other = randomUUID();
  await restored.prepare('INSERT INTO accounts VALUES (?)').run(other);
  await g.wallet.creditChainDeposit(other, randomUUID(), 'base-sepolia:0x' + 'e'.repeat(64) + ':0', String(100_000_000n), { currency: 'usdc' }, async () => {});
  const next = await g.request(other, 5_000_000n);
  await g.drive(3);
  const stop = (await restored.prepare('SELECT stopped_reason,stop_seq FROM chain_payout_networks').get())!;
  assert.ok(stop.stopped_reason);
  assert.equal(g.codes('payout-key').length, 1);
  assert.equal((await g.txs(next.id)).length, 0);
  assert.equal(f.ours().length, 2);
  await g.payouts.resume(randomUUID(), { commandId: randomUUID(), network: 'base-sepolia', stopSeq: Number(stop.stop_seq), reason: 'База восстановлена из копии' });
  await g.drive(8);
  row = await g.row(view.id);
  assert.deepEqual([row.state, JSON.parse(row.review)], ['approval', ['transfer']]);
  assert.equal((await g.row(next.id)).state, 'paid');
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 45_000_000n, 'each payout once');
  assert.equal(f.ours().length, 3);
});

test('a pool that wants a higher tip than the ceiling: no attempt is the last one, and raised settings let the payout through', async () => {
  const f = await setup();
  await f.fund(f.node.usdc, 1_000_000_000n);
  // The pools demand a tip of at least 25 gwei (as Polygon pools do) and refuse in geth words.
  const MIN_TIP = 25_000_000_000n, accept = f.node.accept.bind(f.node);
  f.node.accept = async (raw: string) => {
    const hash = await accept(raw);
    const entry = [...f.node.pool.values()].find(t => t.hash === hash);
    if (entry && entry.tip < MIN_TIP) {
      f.node.pool.delete(entry.from + '|' + entry.nonce); f.node.seen.delete(hash); f.node.sent.pop();
      throw new NodeError(-32000, `transaction underpriced: gas tip cap ${entry.tip}, minimum needed ${MIN_TIP}`);
    }
    return hash;
  };
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 30_000_000n);
  await f.drive(15);
  assert.equal((await f.row(view.id)).state, 'sending');
  assert.ok((await f.txs(view.id)).length <= 15, 'at most one attempt per replace interval');
  // The owner raises the tip and the ceiling and restarts the service: after the pause the next attempt passes.
  const g = await setup({ node: f.node, db: f.db, start: f.now, payout: { minTipWei: 30_000_000_000n, maxFeeWei: 100_000_000_000n } });
  g.advance(6 * 3_600_000);
  await g.drive(4);
  assert.equal((await g.row(view.id)).state, 'paid');
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 30_000_000n);
  assert.equal(f.ours().length, 1);
});

test('a reorganisation drops the mined transfer before finality: it is followed again and paid once', async () => {
  const f = await setup();
  await f.fund(f.node.usdc, 1_000_000_000n);
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 30_000_000n);
  f.advance(2 * MINUTE); await f.payouts.step();
  await f.node.mine();
  f.advance(2 * MINUTE); await f.payouts.step();
  assert.equal((await f.row(view.id)).state, 'sent');
  await f.node.reorg();
  await f.drive(12);
  assert.equal((await f.row(view.id)).state, 'paid');
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 30_000_000n);
});

test('the owner cancels a stuck payout: the node takes the zero transfer of the casino wallet to itself, and the money returns once it is final', async () => {
  const f = await setup();
  await f.fund(f.node.usdc, 1_000_000_000n);
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 30_000_000n);
  f.advance(MINUTE); await f.payouts.step();
  f.node.baseFee = 30_000_000n;  // the market rises above the transfer's price
  await f.node.mine();
  f.advance(3_600_000);
  await f.payouts.cancelStuck(randomUUID(), ownerCommand(view.id, player, 'Вывод завис больше часа'));
  await f.drive(4);
  const row = await f.row(view.id);
  assert.deepEqual([row.state, row.end_reason], ['cancelled', 'owner-cancel']);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 0n);
  assert.deepEqual(await f.balance(player), { available: 300_000_000n, reserved: 0n });
  assert.equal(f.ours().length, 1, 'only the cancel was mined');
  const cancel = (await f.txs(view.id)).at(-1)!;
  assert.deepEqual([cancel.kind, f.ours()[0].hash], ['cancel', cancel.hash]);
  const next = await f.request(player, 10_000_000n);
  await f.drive(4);
  assert.deepEqual([(await f.row(next.id)).state, Number((await f.row(next.id)).nonce)], ['paid', 1]);
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('Base Sepolia adds the L1 data fee: a casino wallet that covers the gas but not the L1 fee signs nothing', async () => {
  const f = await setup({ native: 100_000_000_000_000n });
  f.node.l1Fee = 1_000_000_000_000_000n;
  await f.fund(f.node.usdc, 1_000_000_000n);
  const player = await f.player(300_000_000n);
  const view = await f.request(player, 30_000_000n);
  await f.drive(3);
  assert.equal((await f.row(view.id)).state, 'queued');
  assert.equal((await f.txs(view.id)).length, 0);
  assert.ok(f.codes('payout-gas-empty').length >= 1);
  assert.equal(f.ours().length, 0);
});

test('manual approval on the local EVM: 10 USDC wait across restarts and are paid only once after the owner confirms', async () => {
  const f = await setup();
  delete f.payouts.config.autoApproveEnabled;
  await f.fund(f.node.usdc, 100_000_000n);
  const player = await f.player(100_000_000n);
  const { id } = await f.request(player, 10_000_000n);
  await f.drive(2);
  f.restart();
  await f.drive(2);
  assert.equal((await f.row(id)).state, 'approval');
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 10_000_000n });
  assert.equal((await f.txs(id)).length, 0);
  assert.equal(f.ours().length, 0);
  const owner = randomUUID(), decision = { commandId: randomUUID(), payoutId: id, playerId: player, reason: 'Проверил сумму и адрес' };
  await f.payouts.decide(owner, 'approve', decision);
  f.restart();
  assert.equal((await f.payouts.decide(owner, 'approve', decision)).replayed, true);
  await f.drive();
  const row = await f.row(id);
  assert.deepEqual([row.state, row.approval, row.decided_by], ['paid', 'owner', owner]);
  assert.equal(f.ours().length, 1);
  assert.equal(await f.node.tokenBalance(f.node.usdc, DESTINATION), 10_000_000n);
  assert.deepEqual(await f.balance(player), { available: 90_000_000n, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});
