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
import { ChainDepositStore, depositOperationId, ledgerUnits } from '../../server/chain-gateway/deposits';
import { addressTopic, TRANSFER_TOPIC, type ChainLog, type ChainReader, type LogFilter } from '../../server/chain-gateway/rpc';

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
  calls: string[] = []; tamper?: (log: ChainLog) => ChainLog; chain = 84532; lag = 0n;
  constructor(private source: FakeChain) {}
  async chainId() { this.calls.push('chainId'); return this.chain; }
  async finalized() { this.calls.push('finalized'); const n = this.source.finalized - this.lag; return { number: n, hash: hash(Number(n) + 0xb000) }; }
  async transfers(f: LogFilter) {
    this.calls.push('transfers');
    const topics = f.recipients.map(addressTopic);
    return this.source.logs.filter(l => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock && f.contracts.includes(l.address) && topics.includes(l.topics[2]))
      .map(l => ({ ...l, topics: [...l.topics] }));
  }
  async receipt(txHash: string) {
    this.calls.push('receipt');
    const logs = this.source.logs.filter(l => l.transactionHash === txHash).map(l => this.tamper ? this.tamper({ ...l }) : { ...l });
    return logs.length ? { status: true, blockNumber: logs[0].blockNumber, blockHash: logs[0].blockHash, logs } : null;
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
  assert.equal(snap.searches.length, 0, 'search ended after the transfer was found');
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

test('small, euro and 18-decimal transfers', async () => {
  const f = await fixture();
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 999_999n, 990n);
  f.chain.send(EURC, f.address(f.player), 50_000_000n, 991n);
  f.chain.send(BUSD18, f.address(f.player), 2_500_000_000_000_000_123n, 992n);
  await f.store.poll();
  assert.equal(await f.balance(f.player), '2500000', '18 decimals become 6, the tail is dropped');
  const states = (await f.store.snapshot(f.player)).deposits.map(d => d.token + ':' + d.state).sort();
  assert.deepEqual(states, ['EURC:awaiting_rate', 'USDC:below_minimum', 'USDT:credited']);
  assert.match(f.alerts.join('\n'), /awaiting_rate/);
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
  assert.equal((await f.store.snapshot(f.player)).searches.length, 0);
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
  files['/cfg.json'] = net([{ symbol: 'EURC', contract: EURC, decimals: 6 }]);
  assert.throws(() => chainGatewayConfig(env, read), /cannot be screened/);
  files['/cfg.json'] = net([{ symbol: 'USDC', contract: USDC, decimals: 6 }]);
  assert.throws(() => chainGatewayConfig({ ...env, CHAIN_GATEWAY_RPC_ARBITRUM_SECONDARY: 'https://one.example/other' }, read), /must differ/);
  assert.throws(() => chainGatewayConfig({ ...env, CHAIN_GATEWAY_RPC_ARBITRUM_PRIMARY: 'http://one.example/k' }, read), /https/);
  assert.throws(() => chainGatewayConfig({ ...env, CHAIN_GATEWAY_ENABLED: 'yes' }, read), /Invalid CHAIN_GATEWAY_ENABLED/);
});
