import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import { depositAddressForAccount } from '../../server/chain-gateway/address';
import { chainGatewayConfig, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore, QUERIES_PER_STEP, RECEIPTS_PER_STEP, SAFETY_SHARE, SPLIT_EXTRA, depositOperationId, ledgerUnits } from '../../server/chain-gateway/deposits';
import { addressTopic, ChainRpcError, TRANSFER_TOPIC, type ChainLog, type ChainReader, type LogFilter } from '../../server/chain-gateway/rpc';

const FACTORY = '0xfac7000000000000000000000000000000000001';
const USDC = '0x0000000000000000000000000000000000c0ffee';
const EURC = '0x00000000000000000000000000000000000e0e0e';
const BUSD18 = '0x0000000000000000000000000000000000000018';
const SENDER = '0x5e00000000000000000000000000000000000005';
const hash = (n: number) => '0x' + n.toString(16).padStart(64, '0');

/** In-memory finalized chain shared by both fake providers. */
class FakeChain {
  finalized = 1000n; logs: ChainLog[] = []; private tx = 0;
  send(contract: string, to: string, raw: bigint, block = this.finalized) {
    const log: ChainLog = { address: contract, topics: [TRANSFER_TOPIC, addressTopic(SENDER), addressTopic(to)], data: '0x' + raw.toString(16).padStart(64, '0'),
      blockNumber: block, blockHash: hash(Number(block) + 0xb000), transactionHash: hash(++this.tx), logIndex: 3, removed: false };
    this.logs.push(log);
    return log;
  }
}
class FakeReader implements ChainReader {
  calls: string[] = []; tamper?: (log: ChainLog) => ChainLog; chain = 84532; lag = 0n; missingReceipts = 0; failTransfers = 0;
  /** Provider limit on logs per answer; more is refused like a real provider does. */
  maxLogs = Infinity;
  /** Answers with more logs than this time out instead. */
  timeoutAbove = Infinity;
  /** Transfers this provider's log search silently omits. */
  hidden = new Set<string>();
  /** Transactions this provider has no receipt for. */
  noReceipt = new Set<string>();
  /** The provider does not answer receipt requests. */
  silentReceipts = false;
  constructor(private source: FakeChain) {}
  async chainId() { this.calls.push('chainId'); return this.chain; }
  async finalized() { this.calls.push('finalized'); const n = this.source.finalized - this.lag; return { number: n, hash: hash(Number(n) + 0xb000) }; }
  async transfers(f: LogFilter) {
    this.calls.push('transfers');
    if (this.failTransfers > 0) { this.failTransfers--; throw new Error('provider timeout'); }
    const topics = f.recipients.map(addressTopic);
    const found = this.source.logs.filter(l => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock && f.contracts.includes(l.address)
      && topics.includes(l.topics[2]) && !this.hidden.has(l.transactionHash)).map(l => ({ ...l, topics: [...l.topics] }));
    if (found.length > this.maxLogs) throw new ChainRpcError('eth_getLogs failed: provider error -32005', 'limit');
    if (found.length > this.timeoutAbove) throw new ChainRpcError('eth_getLogs failed: provider unreachable', 'transport');
    return found;
  }
  async receipt(txHash: string, logIndex: number) {
    this.calls.push('receipt');
    if (this.missingReceipts > 0) { this.missingReceipts--; return null; }
    if (this.noReceipt.has(txHash)) return null;
    if (this.silentReceipts) throw new ChainRpcError('eth_getTransactionReceipt failed: provider unreachable', 'transport');
    const logs = this.source.logs.filter(l => l.transactionHash === txHash).map(l => this.tamper ? this.tamper({ ...l }) : { ...l });
    return logs.length ? { status: true, blockNumber: logs[0].blockNumber, blockHash: logs[0].blockHash, log: logs.find(l => l.logIndex === logIndex) ?? null } : null;
  }
}

function network(overrides: Partial<ChainNetwork> = {}): ChainNetwork {
  return { id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD' }, { symbol: 'EURC', contract: EURC, decimals: 6, currency: 'EUR' },
      { symbol: 'USDT', contract: BUSD18, decimals: 18, currency: 'USD' }],
    primaryRpc: 'https://a.example', secondaryRpc: 'https://b.example', ...overrides };
}

async function fixture(config: Partial<ChainGatewayConfig> = {}) {
  const db = new PostgresDatabase(':memory:');
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const player = randomUUID(), other = randomUUID();
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  const nowpayments = new Proxy({}, { get() { return () => { throw new Error('must not call NOWPayments'); }; } }) as CryptoProvider;
  let clock = Date.UTC(2026, 11, 13, 12);
  const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, nowpayments, outbox.ready, () => clock, undefined,
    change => outbox.record(change), true);
  const chain = new FakeChain(), primary = new FakeReader(chain), secondary = new FakeReader(chain), alerts: string[] = [];
  const store = new ChainDepositStore(wallet, { enabled: true, minDepositUnits: 1_000_000n, networks: [network()], ...config },
    () => ({ primary, secondary }), () => clock, message => alerts.push(message));
  await store.ready;
  const balance = async (id: string) => String((await db.prepare('SELECT balance_units FROM crypto_wallets WHERE account_id=?').get(id))?.balance_units ?? '0');
  const address = (id: string) => depositAddressForAccount(FACTORY, id);
  return { db, store, chain, primary, secondary, alerts, player, other, balance, address,
    advance(ms: number) { clock += ms; }, get now() { return clock; } };
}

test('nothing is read from the chain until a player asks, except the daily safety pass', async () => {
  const f = await fixture();
  await f.store.poll();
  const afterSafety = f.primary.calls.length;
  for (let i = 0; i < 10; i++) { f.advance(30_000); await f.store.poll(); }
  assert.equal(f.primary.calls.length, afterSafety, 'idle gateway makes no provider calls');
});

test('a press finds a transfer sent before it, credits once and shortens the search', async () => {
  const f = await fixture();
  await f.store.snapshot(f.player);
  const sent = f.chain.send(USDC, f.address(f.player), 25_000_000n, 900n);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '25000000');
  const op = await f.db.prepare('SELECT * FROM crypto_operations WHERE id=?').get(depositOperationId(`base-sepolia:${sent.transactionHash}:3`));
  assert.equal(op?.state, 'finished');
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM payment_outbox').get())?.n), 1, 'one balance event for the game');

  f.advance(60_000); await f.store.poll();
  f.advance(24 * 3600_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '25000000', 'never credited twice, also not by the safety pass');
  const snap = await f.store.snapshot(f.player);
  assert.equal(snap.deposits.length, 1);
  assert.equal(snap.deposits[0].state, 'credited');
  assert.deepEqual(snap.searches.map(s => [s.found, s.active]), [[true, false]], 'search ended after the transfer was found');
});

test('only finalized blocks on both providers count', async () => {
  const f = await fixture();
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 1010n);
  f.secondary.lag = 5n;
  await f.store.poll();
  assert.equal(await f.balance(f.player), '0');
  f.chain.finalized = 1020n;
  f.advance(30_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '5000000');
});

test('each transfer goes to its own player; unknown tokens and older transfers wait for the safety pass', async () => {
  const f = await fixture();
  await f.store.poll(); // first daily safety pass, no addresses yet
  f.chain.finalized = 5000n;
  await f.store.snapshot(f.other);
  f.chain.send(USDC, f.address(f.other), 8_000_000n, 4990n);
  f.chain.send('0x00000000000000000000000000000000000bad00', f.address(f.player), 9_000_000n, 4990n);
  f.chain.send(USDC, f.address(f.player), 6_000_000n, 1500n); // after the last safety pass, older than the one-hour lookback
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '0', 'press search covers only the last hour; foreign token ignored');
  assert.equal(await f.balance(f.other), '0', 'the other player did not ask');
  f.advance(24 * 3600_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '6000000', 'the safety pass finds the older transfer');
  assert.equal(await f.balance(f.other), '8000000');
});

test('a disagreeing second provider halts the network without crediting', async () => {
  const f = await fixture();
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 7_000_000n, 990n);
  f.secondary.tamper = log => ({ ...log, data: '0x' + (1n).toString(16).padStart(64, '0') });
  await f.store.poll();
  assert.equal(await f.balance(f.player), '0');
  assert.match(f.alerts.join('\n'), /halted on base-sepolia/);
  assert.equal((await f.store.snapshot(f.player)).networks[0].paused, true);
  const calls = f.primary.calls.length;
  f.advance(30_000); await f.store.poll();
  assert.equal(f.primary.calls.length, calls, 'a halted network is not polled');

  f.secondary.tamper = undefined;
  await f.store.resume('base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '7000000', 'credited after the owner resumes');
});

test('a provider on the wrong chain halts before reading transfers', async () => {
  const f = await fixture();
  f.secondary.chain = 1;
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.ok(!f.primary.calls.includes('transfers'));
  assert.match(f.alerts.join('\n'), /chain id mismatch/);
});

test('small transfers are pooled and join the next credit, dust is ignored, euro goes to review, 18 decimals convert', async () => {
  const f = await fixture();
  await f.store.poll(); // daily safety pass out of the way
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 600_000n, 990n);
  f.chain.send(EURC, f.address(f.player), 50_000_000n, 991n);
  await f.store.poll();
  assert.equal(await f.balance(f.player), '0', '0.6 waits in the pool');
  let states = (await f.store.snapshot(f.player)).deposits.map(d => d.token + ':' + d.state).sort();
  assert.deepEqual(states, ['EURC:review', 'USDC:below_minimum']);
  assert.match(f.alerts.join('\n'), /needs review/);

  f.chain.finalized = 1010n;
  f.chain.send(USDC, f.address(f.player), 500_000n, 1005n);
  f.advance(30_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '1100000', 'the pool 0.6 + 0.5 is credited together');
  const ops = await f.db.prepare("SELECT count(DISTINCT operation_id) AS n FROM chain_deposits WHERE token='USDC'").get();
  assert.equal(Number(ops?.n), 1, 'both small transfers belong to one ledger operation');

  f.chain.finalized = 1020n;
  f.chain.send(USDC, f.address(f.player), 300_000n, 1012n);
  f.chain.send(BUSD18, f.address(f.player), 2_500_000_000_000_000_123n, 1014n);
  f.advance(30_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '3900000', 'a larger transfer takes the pooled 0.3 along; 18 decimals become 6');

  const receipts = f.secondary.calls.filter(c => c === 'receipt').length;
  f.chain.finalized = 1030n;
  f.chain.send(USDC, f.address(f.player), 9_999n, 1025n);
  f.chain.send(BUSD18, f.address(f.player), 9_999_000_000_000_000n, 1026n);
  f.advance(30_000); await f.store.poll();
  assert.equal(f.secondary.calls.filter(c => c === 'receipt').length, receipts, 'less than one cent costs no confirmation');
  states = (await f.store.snapshot(f.player)).deposits.map(d => d.token + ':' + d.state).sort();
  assert.deepEqual(states, ['EURC:review', 'USDC:credited', 'USDC:credited', 'USDC:credited', 'USDT:credited']);
  assert.equal(ledgerUnits(1_000_000_000_000_000_000n, 18), 1_000_000n);
  assert.equal(ledgerUnits(1n, 2), 10_000n);
});

test('the daily safety pass credits a transfer nobody pressed the button for', async () => {
  const f = await fixture();
  await f.store.snapshot(f.player);
  await f.store.poll();
  f.chain.finalized = 1500n;
  f.chain.send(USDC, f.address(f.player), 3_000_000n, 1400n);
  f.advance(23 * 3600_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '0');
  f.advance(3600_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '3000000');
});

test('search requests: trial gate, one active search, daily cap', async () => {
  const f = await fixture({ trialAccountIds: [] });
  await assert.rejects(f.store.requestSearch(f.player, 'base-sepolia'), /не подключено/);
  const g = await fixture();
  await assert.rejects(g.store.requestSearch(g.player, 'mainnet-x'), /Неизвестная сеть/);
  const first = await g.store.requestSearch(g.player, 'base-sepolia');
  const again = await g.store.requestSearch(g.player, 'base-sepolia');
  assert.equal(again.startedAt, first.startedAt);
  assert.equal(Number((await g.db.prepare('SELECT count(*) AS n FROM chain_watches').get())?.n), 1);
});

test('the search runs fast for 30 minutes, then slowly, and stops after 24 hours', async () => {
  const f = await fixture();
  await f.store.poll(); // safety pass
  await f.store.requestSearch(f.player, 'base-sepolia');
  const transfers = () => f.primary.calls.filter(c => c === 'transfers').length;
  let before = transfers();
  for (let i = 0; i < 60; i++) { f.advance(30_000); f.chain.finalized += 15n; await f.store.poll(); }
  assert.ok(transfers() - before >= 55, 'about one query every 30 seconds in the first half hour');
  before = transfers();
  for (let i = 0; i < 60; i++) { f.advance(30_000); f.chain.finalized += 15n; await f.store.poll(); }
  assert.ok(transfers() - before <= 7, 'about one query every five minutes afterwards');
  f.advance(24 * 3600_000); await f.store.poll(); f.advance(5 * 60_000); await f.store.poll();
  const ended = (await f.store.snapshot(f.player)).searches;
  assert.deepEqual(ended.map(s => [s.found, s.active]), [[false, false]], 'the cashier can say the search found nothing');
  const calls = transfers();
  for (let i = 0; i < 4; i++) { f.advance(30 * 60_000); f.chain.finalized += 900n; await f.store.poll(); }
  assert.equal(transfers(), calls, 'an ended search reads nothing more');
  f.advance(24 * 3600_000);
  assert.deepEqual((await f.store.snapshot(f.player)).searches, [], 'an ended search is listed for a day only');
});

test('a press after a credit starts a new 24-hour search, so a later transfer is found quickly', async () => {
  const f = await fixture();
  await f.store.snapshot(f.player);
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 900n);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '5000000');
  assert.deepEqual((await f.store.snapshot(f.player)).searches.map(s => [s.found, s.active]), [[true, true]]);
  f.advance(10 * 60_000);
  const again = await f.store.requestSearch(f.player, 'base-sepolia');
  assert.deepEqual([again.found, again.active, again.startedAt, again.expiresAt - again.startedAt], [false, true, f.now, 24 * 3600_000]);
  assert.deepEqual((await f.store.snapshot(f.player)).searches.map(s => [s.found, s.active]), [[false, true]]);
  // The second transfer is final 40 minutes later, after the first search would have ended.
  f.advance(40 * 60_000); f.chain.finalized += 1200n;
  f.chain.send(USDC, f.address(f.player), 3_000_000n, f.chain.finalized);
  await f.store.poll();
  assert.equal(await f.balance(f.player), '8000000');
  assert.equal(Number((await f.db.prepare("SELECT count(*) AS n FROM chain_watches WHERE state='active'").get())?.n), 1, 'one running search per network');
});

test('a press that replaces a lagging search continues where it stopped, so nothing waits for the daily pass', async () => {
  const f = await fixture();
  await f.store.snapshot(f.player);
  await f.store.poll(); // daily pass
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 990n);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '5000000');
  // The first provider's log search fails for two hours; the credited search falls behind and outlives its time.
  f.primary.failTransfers = 1_000_000;
  for (let i = 0; i < 24; i++) { f.advance(5 * 60_000); f.chain.finalized += 150n; await f.store.poll(); }
  f.chain.send(USDC, f.address(f.player), 3_000_000n, 1300n); // sent ten minutes after the first credit
  f.chain.send(USDC, f.address(f.player), 2_000_000n, f.chain.finalized);
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.primary.failTransfers = 0;
  for (let i = 0; i < 10; i++) { f.advance(60_000); await f.store.poll(); }
  assert.equal(await f.balance(f.player), '10000000', 'the transfer from the outage is found by the new search, not a day later');
});

test('a transfer the replaced search found, credited after the press, does not end the new search', async () => {
  const f = await fixture();
  await f.store.snapshot(f.player);
  await f.store.poll(); // daily pass
  f.advance(60_000);
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 990n);
  const late = f.chain.send(USDC, f.address(f.player), 3_000_000n, 995n);
  f.secondary.noReceipt.add(late.transactionHash); // its confirmation comes later
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '5000000');
  f.advance(2 * 60_000);
  const second = await f.store.requestSearch(f.player, 'base-sepolia'); // «Я отправил ещё перевод»
  f.secondary.noReceipt.clear();
  for (let i = 0; i < 4; i++) { f.advance(60_000); f.chain.finalized += 30n; await f.store.poll(); }
  assert.equal(await f.balance(f.player), '8000000');
  assert.deepEqual((await f.store.snapshot(f.player)).searches.map(s => [s.startedAt, s.found, s.active, s.expiresAt]),
    [[second.startedAt, false, true, second.expiresAt]], 'the new search keeps its 24 hours');
  // The next transfer becomes final 40 minutes after the press.
  for (let i = 0; i < 8; i++) { f.advance(5 * 60_000); f.chain.finalized += 150n; await f.store.poll(); }
  f.chain.send(USDC, f.address(f.player), 2_000_000n, f.chain.finalized + 1n);
  for (let i = 0; i < 4; i++) { f.advance(5 * 60_000); f.chain.finalized += 150n; await f.store.poll(); }
  assert.equal(await f.balance(f.player), '10000000');
});

test('a press that replaces a search which never ran keeps that search start', async () => {
  const f = await fixture();
  f.secondary.chain = 1; // halts the network before anything is read
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal((await f.store.snapshot(f.player)).networks[0].paused, true);
  f.chain.finalized += 1000n;
  f.chain.send(USDC, f.address(f.player), 4_000_000n); // about half an hour after the first press
  f.advance(25 * 3600_000); f.chain.finalized = 1000n + 45_000n;
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.secondary.chain = 84532;
  await f.store.resume('base-sepolia');
  for (let i = 0; i < 40; i++) { f.advance(30_000); await f.store.poll(); }
  assert.equal(await f.balance(f.player), '4000000', 'the new search starts an hour before the first press, as that search would have');
});

test('a press on a search that outlived its time while the network was halted starts a new one', async () => {
  const f = await fixture();
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 7_000_000n, 990n);
  f.secondary.tamper = log => ({ ...log, data: '0x' + (1n).toString(16).padStart(64, '0') });
  await f.store.poll();
  assert.equal((await f.store.snapshot(f.player)).networks[0].paused, true);
  f.advance(25 * 3600_000);
  assert.deepEqual((await f.store.snapshot(f.player)).searches.map(s => s.active), [false], 'past its time, whatever the scanner managed');
  const again = await f.store.requestSearch(f.player, 'base-sepolia');
  assert.deepEqual([again.startedAt, again.active], [f.now, true]);
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_watches').get())?.n), 2);
  f.secondary.tamper = undefined;
  await f.store.resume('base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '7000000');
});

test('an address the configured factory no longer derives is not shown and no search starts', async () => {
  const f = await fixture();
  await f.db.prepare('INSERT INTO accounts(id) VALUES (?)').run(f.player);
  await f.db.prepare('INSERT INTO chain_addresses(network,account_id,address,created_at) VALUES (?,?,?,?)')
    .run('base-sepolia', f.player, depositAddressForAccount('0xfac7000000000000000000000000000000000002', f.player), f.now);
  const snap = await f.store.snapshot(f.player);
  assert.equal(snap.enabled, true);
  assert.deepEqual(snap.networks, [], 'the player is never shown an address the scanner does not credit');
  assert.match(f.alerts.join('\n'), /no longer derives/);
  await assert.rejects(f.store.requestSearch(f.player, 'base-sepolia'), /временно недоступен/);
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_watches').get())?.n), 0);
  // Another player, whose address is derived now, still gets it.
  assert.equal((await f.store.snapshot(f.other)).networks.length, 1);
});

test('configuration: off by default, refuses unscreened pairs, shared providers and plain http', () => {
  assert.equal(chainGatewayConfig({}).enabled, false);
  const files: Record<string, string> = {};
  const read = (path: string) => files[path];
  const env = { CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/cfg.json',
    CHAIN_GATEWAY_RPC_ARBITRUM_PRIMARY: 'https://one.example/k', CHAIN_GATEWAY_RPC_ARBITRUM_SECONDARY: 'https://two.example/k' };
  const net = (tokens: unknown[]) => JSON.stringify({ networks: [{ id: 'arbitrum', chainId: 42161, factory: FACTORY, blockSeconds: 1,
    maxBlockRange: 2000, lookbackSeconds: 3600, tokens }] });
  files['/cfg.json'] = net([{ symbol: 'USDC', contract: USDC, decimals: 6 }]);
  assert.equal(chainGatewayConfig(env, read).networks[0].tokens[0].currency, 'USD');
  assert.equal(chainGatewayConfig(env, read).networks[0].name, 'arbitrum', 'a missing name falls back to the id');
  const tuned = (extra: Record<string, unknown>) => JSON.stringify({ networks: [{ ...JSON.parse(files['/cfg.json']).networks[0], ...extra }] });
  const usdc = files['/cfg.json'];
  files['/cfg.json'] = tuned({ name: '   ', blockSeconds: 0.25 });
  assert.deepEqual([chainGatewayConfig(env, read).networks[0].name, chainGatewayConfig(env, read).networks[0].blockSeconds], ['arbitrum', 0.25],
    'a blank name falls back to the id; Arbitrum blocks are a quarter second');
  for (const blockSeconds of [0, 0.05, 61, '2']) {
    files['/cfg.json'] = tuned({ blockSeconds });
    assert.throws(() => chainGatewayConfig(env, read), /Invalid blockSeconds/, String(blockSeconds));
  }
  files['/cfg.json'] = usdc;
  files['/cfg.json'] = net([{ symbol: 'EURC', contract: EURC, decimals: 6 }]);
  assert.throws(() => chainGatewayConfig(env, read), /EURC is disabled/);
  files['/cfg.json'] = net([{ symbol: 'USDC', contract: USDC, decimals: 6 }]);
  assert.throws(() => chainGatewayConfig({ ...env, CHAIN_GATEWAY_RPC_ARBITRUM_SECONDARY: 'https://one.example/other' }, read), /must differ/);
  assert.throws(() => chainGatewayConfig({ ...env, CHAIN_GATEWAY_RPC_ARBITRUM_PRIMARY: 'http://one.example/k' }, read), /https/);
  assert.throws(() => chainGatewayConfig({ ...env, CHAIN_GATEWAY_ENABLED: 'yes' }, read), /Invalid CHAIN_GATEWAY_ENABLED/);
});

test('a ledger refusal sends one transfer to review and the network keeps crediting others', async () => {
  const f = await fixture();
  await f.store.snapshot(f.other);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.requestSearch(f.other, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 999_999_000_000n, 980n);
  f.chain.send(USDC, f.address(f.player), 2_000_000n, 985n); // would exceed the wallet cap
  f.chain.send(USDC, f.address(f.other), 4_000_000n, 990n);
  await f.store.poll();
  assert.equal(await f.balance(f.player), '999999000000');
  assert.equal(await f.balance(f.other), '4000000', 'later deposits of the network are not blocked');
  assert.match(f.alerts.join('\n'), /ledger refused/);
  const states = (await f.store.snapshot(f.player)).deposits.map(d => d.state).sort();
  assert.deepEqual(states, ['credited', 'review']);
});

test('a missing receipt at the second provider is retried, not halted', async () => {
  const f = await fixture();
  await f.store.poll(); // daily safety pass out of the way
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 990n);
  f.secondary.missingReceipts = 1;
  await f.store.poll();
  assert.equal(await f.balance(f.player), '0');
  assert.equal((await f.store.snapshot(f.player)).networks[0].paused, false);
  f.advance(30_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '0', 'backs off for a minute');
  f.advance(31_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '5000000');
});

test('a failing provider is retried after a pause and reported once', async () => {
  const f = await fixture();
  await f.store.poll(); // safety pass
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.primary.failTransfers = 100;
  await f.store.poll();
  const calls = f.primary.calls.filter(c => c === 'transfers').length;
  for (let i = 0; i < 13; i++) { f.advance(5_000); await f.store.poll(); }
  assert.equal(f.primary.calls.filter(c => c === 'transfers').length, calls + 1, 'one retry after a minute, not every step');
  assert.equal(f.alerts.filter(a => a.includes('search failed')).length, 1);
});

test('work per step is bounded and resumes from saved cursors', async () => {
  const f = await fixture({ networks: [network({ maxBlockRange: 10, lookbackSeconds: 3600 })] });
  await f.store.poll(); // safety pass: no addresses yet
  f.chain.finalized = 3000n;
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 8_000_000n, 2500n); // the press looks back 1800 blocks: from 1200
  const before = f.primary.calls.filter(c => c === 'transfers').length;
  await f.store.poll();
  assert.equal(f.primary.calls.filter(c => c === 'transfers').length - before, 40, 'one step makes at most 40 log queries');
  assert.equal(await f.balance(f.player), '0', 'not reached yet');
  const cursor = Number((await f.db.prepare('SELECT cursor_block FROM chain_watches').get())?.cursor_block);
  assert.equal(cursor, 1599, 'progress saved after each range');
  for (let i = 0; i < 3; i++) await f.store.poll();
  assert.equal(await f.balance(f.player), '8000000', 'found after a few steps, without starting over');
});

test('the first search counts back from the press, even when it runs late', async () => {
  const f = await fixture();
  await f.store.poll(); // safety pass
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  // The provider is down for three hours right after a second press on a fresh search.
  await f.db.exec("UPDATE chain_watches SET state='done'");
  const pressBlock = 1000n + 100n;
  f.chain.finalized = pressBlock;
  f.chain.send(USDC, f.address(f.player), 6_000_000n, pressBlock - 900n); // 30 minutes before the press
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.primary.failTransfers = 1;
  await f.store.poll();
  f.advance(3 * 3600_000); f.chain.finalized = pressBlock + 5400n;
  await f.store.poll();
  assert.equal(await f.balance(f.player), '6000000');
});

test('an overloaded block is narrowed down to one address and set aside; everyone else is still credited', async () => {
  const f = await fixture();
  await f.store.poll(); // daily safety pass out of the way
  f.primary.maxLogs = 5; f.secondary.maxLogs = 5;
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.requestSearch(f.other, 'base-sepolia');
  for (let i = 0; i < 8; i++) f.chain.send(USDC, f.address(f.other), 1_000n, 950n); // a flood of dust in one block
  f.chain.send(USDC, f.address(f.other), 2_000_000n, 950n);
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 950n);
  f.chain.send(USDC, f.address(f.player), 3_000_000n, 700n);
  f.chain.send(USDC, f.address(f.player), 4_000_000n, 990n);
  const queries = () => f.primary.calls.filter(c => c === 'transfers').length;
  for (let i = 0; i < 3; i++) {
    const before = queries();
    await f.store.poll(); f.advance(30_000);
    assert.ok(queries() - before <= QUERIES_PER_STEP + SPLIT_EXTRA, 'a split may finish a little over the step budget, never more');
  }
  assert.equal(await f.balance(f.player), '12000000', 'the same block, but a different address, is read');
  assert.equal(await f.balance(f.other), '0');
  const aside = await f.db.prepare('SELECT * FROM chain_skipped').all();
  assert.deepEqual(aside.map(r => [Number(r.block_number), r.address, r.state]), [[950, f.address(f.other), 'open']]);
  assert.match(f.alerts.join('\n'), /set aside block 950/);

  for (let i = 0; i < 6; i++) { f.advance(24 * 3600_000); await f.store.poll(); }
  assert.match(f.alerts.join('\n'), /still cannot read set-aside block 950/);

  f.primary.maxLogs = Infinity;
  f.advance(24 * 3600_000); await f.store.poll();
  assert.equal(await f.balance(f.other), '2000000', 'read on retry once the provider allows it');
  assert.equal((await f.db.prepare('SELECT state FROM chain_skipped').get())?.state, 'resolved');

  f.primary.maxLogs = 5;
  await f.db.exec("UPDATE chain_watches SET state='done'");
  await f.store.requestSearch(f.other, 'base-sepolia');
  await f.store.poll();
  assert.equal((await f.db.prepare('SELECT state FROM chain_skipped').get())?.state, 'open', 'refused again: opened again');
});

test('a block the provider keeps timing out on is narrowed down and set aside, not retried forever', async () => {
  const f = await fixture();
  await f.store.poll();
  f.primary.timeoutAbove = 5;
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.requestSearch(f.other, 'base-sepolia');
  for (let i = 0; i < 9; i++) f.chain.send(USDC, f.address(f.other), 1_000n, 950n);
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 960n);
  for (let i = 0; i < 20 && await f.balance(f.player) === '0'; i++) { await f.store.poll(); f.advance(61_000); }
  assert.equal(await f.balance(f.player), '5000000');
  const aside = await f.db.prepare('SELECT block_number, address FROM chain_skipped').all();
  assert.deepEqual(aside.map(r => [Number(r.block_number), r.address]), [[950, f.address(f.other)]]);
});

test('a provider that refuses everything is backed off, not used to set blocks aside', async () => {
  const f = await fixture();
  await f.store.poll();
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 990n);
  f.primary.maxLogs = -1;
  await f.store.poll();
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_skipped').get())?.n), 0);
  assert.match(f.alerts.join('\n'), /refuses even a small request/);
  f.primary.maxLogs = Infinity;
  f.advance(61_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '5000000');
});

test('two networks cannot both pool parts of one player that together reach the minimum', async () => {
  const USDC2 = '0x0000000000000000000000000000000000c0ffe2'; // the second network sees only its own token contract
  const second = network({ id: 'base-sepolia-2', name: 'Second', tokens: [{ symbol: 'USDC', contract: USDC2, decimals: 6, currency: 'USD' }] });
  const f = await fixture({ networks: [network(), second] });
  await f.store.poll();
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.requestSearch(f.player, 'base-sepolia-2');
  f.chain.send(USDC, f.address(f.player), 600_000n, 990n);
  f.chain.send(USDC2, f.address(f.player), 500_000n, 991n);
  await f.store.poll();
  assert.equal(await f.balance(f.player), '1100000', 'whichever network is second credits the whole sum');
  const states = (await f.store.snapshot(f.player)).deposits.map(d => d.network + ':' + d.state).sort();
  assert.deepEqual(states, ['base-sepolia-2:credited', 'base-sepolia:credited']);
});

test('a confirming provider that does not answer is asked once per step', async () => {
  const f = await fixture();
  await f.store.poll();
  for (const id of [f.player, f.other]) await f.store.requestSearch(id, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 990n);
  f.chain.send(USDC, f.address(f.other), 6_000_000n, 991n);
  f.secondary.silentReceipts = true;
  await f.store.poll();
  assert.equal(f.secondary.calls.filter(c => c === 'receipt').length, 1);
  f.secondary.silentReceipts = false;
  f.advance(61_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '5000000');
  assert.equal(await f.balance(f.other), '6000000');
});

test('a small transfer does not end the search early', async () => {
  const f = await fixture();
  await f.store.poll();
  const search = await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 500_000n, 990n); // below the minimum, for example from a stranger
  await f.store.poll();
  const snap = await f.store.snapshot(f.player);
  assert.equal(snap.searches[0].expiresAt, search.expiresAt);
  assert.equal(snap.searches[0].found, false);
});

test('one unconfirmed transfer waits in its queue without slowing other players', async () => {
  const f = await fixture();
  await f.store.poll();
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.requestSearch(f.other, 'base-sepolia');
  const stuck = f.chain.send(USDC, f.address(f.player), 5_000_000n, 990n);
  f.chain.send(USDC, f.address(f.other), 6_000_000n, 991n);
  f.secondary.noReceipt.add(stuck.transactionHash);
  await f.store.poll();
  assert.equal(await f.balance(f.other), '6000000');
  assert.equal(await f.balance(f.player), '0');
  const searches = f.primary.calls.filter(c => c === 'transfers').length;
  f.advance(30_000); f.chain.finalized += 15n; await f.store.poll();
  assert.equal(f.primary.calls.filter(c => c === 'transfers').length, searches + 1, 'searches keep their normal pace');
  for (let i = 0; i < 10; i++) { f.advance(3600_000); await f.store.poll(); }
  assert.match(f.alerts.join('\n'), /still not confirmed by the other provider after 10 attempts/);
  f.secondary.noReceipt.clear();
  f.advance(3600_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '5000000');
});

test('the daily pass reads the second provider, so a transfer the first one omits is still found', async () => {
  const f = await fixture();
  await f.store.snapshot(f.player);
  const sent = f.chain.send(USDC, f.address(f.player), 4_000_000n, 990n);
  f.primary.hidden.add(sent.transactionHash);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '4000000');
  assert.ok(f.primary.calls.includes('receipt'), 'confirmed by the first provider');
});

test('receipt checks per step are bounded and players take turns', async () => {
  const f = await fixture();
  await f.store.poll();
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.requestSearch(f.other, 'base-sepolia');
  for (let i = 0; i < 150; i++) f.chain.send(USDC, f.address(f.player), 10_000n, 900n); // 150 one-cent transfers
  f.chain.send(USDC, f.address(f.other), 7_000_000n, 950n);
  await f.store.poll();
  assert.equal(f.secondary.calls.filter(c => c === 'receipt').length, RECEIPTS_PER_STEP);
  assert.equal(await f.balance(f.other), '7000000', 'the other player is not queued behind the flood');
  for (let i = 0; i < 3; i++) { f.advance(30_000); await f.store.poll(); }
  assert.equal(await f.balance(f.player), '1000000', '100 cents reach the minimum and are credited as one sum');
  const pool = await f.db.prepare("SELECT count(*) AS n, sum(units) AS units FROM chain_deposits WHERE account_id=? AND state='below_minimum'").get(f.player);
  assert.deepEqual([Number(pool?.n), Number(pool?.units)], [50, 500_000]);
});

test('the daily pass keeps its share of queries while many searches are busy', async () => {
  const f = await fixture({ networks: [network({ maxBlockRange: 10 })] });
  await f.store.poll(); // first pass with no addresses
  f.chain.finalized = 3000n;
  await f.store.snapshot(f.other);
  f.chain.send(USDC, f.address(f.other), 2_000_000n, 2990n);
  await f.db.prepare('UPDATE chain_networks SET safety_cursor=2900,safety_next_at=0').run();
  await f.store.requestSearch(f.player, 'base-sepolia'); // 1800 blocks to search: many steps
  await f.store.poll();
  assert.equal(f.primary.calls.filter(c => c === 'transfers').length, QUERIES_PER_STEP - SAFETY_SHARE);
  assert.equal(f.secondary.calls.filter(c => c === 'transfers').length, SAFETY_SHARE);
  assert.equal(await f.balance(f.other), '2000000');
  assert.equal(Number((await f.db.prepare('SELECT safety_cursor FROM chain_networks').get())?.safety_cursor), 3000);
});

test('the daily pass resumes address group by group and block range by block range', async () => {
  const f = await fixture({ networks: [network({ maxBlockRange: 100 })] });
  await f.store.poll();
  const players = Array.from({ length: 150 }, () => randomUUID());
  for (const id of players) await f.store.snapshot(id);
  f.chain.finalized = 5000n;
  f.chain.send(USDC, f.address(players[149]), 3_000_000n, 4999n);
  f.chain.send(USDC, f.address(players[0]), 2_000_000n, 1001n);
  f.advance(24 * 3600_000);
  let steps = 0;
  while (Number((await f.db.prepare('SELECT safety_next_at FROM chain_networks').get())?.safety_next_at) <= f.now && steps < 20) {
    await f.store.poll(); steps++;
  }
  assert.equal(steps, 2, 'forty queries per step: two steps, resumed where the first stopped');
  const queries = f.secondary.calls.filter(c => c === 'transfers').length;
  assert.equal(queries, 2 * 40, 'two address groups, forty ranges each, nothing read twice');
  assert.equal(await f.balance(players[149]), '3000000');
  assert.equal(await f.balance(players[0]), '2000000');
});
