import { DEPOSIT_SENDER_MIGRATION } from '../../server/chain-gateway/sender-schema';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import { depositAddressForAccount } from '../../server/chain-gateway/address';
import { chainGatewayConfig, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import {
  ChainDepositStore, LIMITED_QUERIES, QUERIES_PER_STEP, RECEIPTS_PER_STEP, SAFETY_SHARE, SPLIT_EXTRA, depositOperationId, ledgerUnits, startChainGatewayWorker,
} from '../../server/chain-gateway/deposits';
import { addressTopic, ChainRpcError, JsonRpcReader, TRANSFER_TOPIC, type ChainLog, type ChainReader, type LogFilter } from '../../server/chain-gateway/rpc';
import { chainAlertText } from '../../src/shared/chainGatewayAdmin';
import { ChainProviders } from '../../server/chain-gateway/providers';

const FACTORY = '0xfac7000000000000000000000000000000000001';
const USDC = '0x0000000000000000000000000000000000c0ffee';
const EURC = '0x00000000000000000000000000000000000e0e0e';
const BUSD18 = '0x0000000000000000000000000000000000000018';
const SENDER = '0x5e00000000000000000000000000000000000005';
const hash = (n: number) => '0x' + n.toString(16).padStart(64, '0');

/** In-memory finalized chain shared by both fake providers. */
class FakeChain {
  finalized = 1000n; logs: ChainLog[] = []; private tx = 0;
  send(contract: string, to: string, raw: bigint, block = this.finalized, from = SENDER) {
    const log: ChainLog = { address: contract, topics: [TRANSFER_TOPIC, addressTopic(from), addressTopic(to)], data: '0x' + raw.toString(16).padStart(64, '0'),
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
  /** What this provider's log search makes of a transfer; its receipts tell the truth. */
  twist?: (log: ChainLog) => ChainLog;
  /** Transfers this provider's log search silently omits. */
  hidden = new Set<string>();
  /** Transactions this provider has no receipt for. */
  noReceipt = new Set<string>();
  /** The provider does not answer receipt requests. */
  silentReceipts = false;
  /** Block height requests that fail before the provider answers again. */
  failFinalized = 0;
  constructor(private source: FakeChain) {}
  async chainId() { this.calls.push('chainId'); return this.chain; }
  async finalized() {
    this.calls.push('finalized');
    if (this.failFinalized > 0) { this.failFinalized--; throw new ChainRpcError('eth_getBlockByNumber failed: provider unreachable', 'transport'); }
    const n = this.source.finalized - this.lag; return { number: n, hash: hash(Number(n) + 0xb000) };
  }
  async transfers(f: LogFilter) {
    this.calls.push('transfers');
    if (this.failTransfers > 0) { this.failTransfers--; throw new Error('provider timeout'); }
    const topics = f.recipients.map(addressTopic);
    const found = this.source.logs.filter(l => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock && f.contracts.includes(l.address)
      && topics.includes(l.topics[2]) && !this.hidden.has(l.transactionHash)).map(l => ({ ...l, topics: [...l.topics] }));
    if (found.length > this.maxLogs) throw new ChainRpcError('eth_getLogs failed: provider error -32005', 'limit');
    if (found.length > this.timeoutAbove) throw new ChainRpcError('eth_getLogs failed: provider unreachable', 'transport');
    return this.twist ? found.map(this.twist) : found;
  }
  async transferReceipt(txHash: string, contract: string, recipient: string) {
    const known = await this.receipt(txHash, -1);
    return known && { status: known.status, blockNumber: known.blockNumber, blockHash: known.blockHash,
      logs: this.source.logs.filter(l => l.transactionHash === txHash && l.address === contract && l.topics[2] === addressTopic(recipient)) };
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
    primaryRpc: 'https://a.example', secondaryRpc: 'https://b.example', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
    depositRisk: { mode: 'testnet-skip', holdScore: 71 }, ...overrides };
}

async function fixture(config: Partial<ChainGatewayConfig> = {}) {
  const db = new PostgresDatabase(':memory:');
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const player = randomUUID(), other = randomUUID();
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  let clock = Date.UTC(2026, 11, 13, 12);
  const wallet = new CryptoStore(db, outbox.ready, () => clock,
    change => outbox.record(change), true);
  const chain = new FakeChain(), primary = new FakeReader(chain), secondary = new FakeReader(chain), alerts: string[] = [];
  const settings: ChainGatewayConfig = { enabled: true, minDepositUnits: 1_000_000n, networks: [network()], ...config };
  const open = async (c: ChainGatewayConfig) => {
    const opened = new ChainDepositStore(wallet, c, () => ({ primary, secondary }), () => clock, message => alerts.push(message));
    await opened.ready;
    return opened;
  };
  const store = await open(settings);
  const balance = async (id: string) => String((await db.prepare('SELECT balance_units FROM crypto_wallets WHERE account_id=?').get(id))?.balance_units ?? '0');
  const address = (id: string) => depositAddressForAccount(FACTORY, id);
  return { db, store, chain, primary, secondary, alerts, player, other, balance, address, settings, open,
    advance(ms: number) { clock += ms; }, get now() { return clock; } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** A graceful restart of the payment service: the old store saves its counts, a new one opens on the same database, readers and clock. */
async function restart(f: Fixture, config: Partial<ChainGatewayConfig> = {}) {
  await f.store.flush();
  f.store = await f.open({ ...f.settings, ...config });
}

/** The owner resumes the current halt of a network. */
async function resumeNetwork(store: ChainDepositStore, db: PostgresDatabase, owner = randomUUID(), network = 'base-sepolia') {
  const seq = Number((await db.prepare('SELECT halt_seq FROM chain_networks WHERE network=?').get(network))?.halt_seq);
  return store.resumeHalt(owner, { commandId: randomUUID(), network, haltSeq: seq, reason: 'Проверил провайдеров' });
}

const calls = (reader: FakeReader, name: string) => reader.calls.filter(c => c === name).length;
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** Sets the saved requests of a provider for a UTC day to `total`, as if the service had made them. */
async function fill(f: Fixture, role: 'primary' | 'secondary', total: number, day = utcDay(f.now)) {
  await f.store.flush();
  const current = Number((await f.db.prepare('SELECT coalesce(sum(requests),0) AS n FROM chain_usage WHERE day=? AND network=? AND role=?')
    .get(day, 'base-sepolia', role))?.n);
  await f.db.prepare(`INSERT INTO chain_usage(day,network,role,kind,requests,failed,updated_at) VALUES (?,?,?,'search',?,0,?)
    ON CONFLICT (day,network,role,kind) DO UPDATE SET requests=chain_usage.requests+excluded.requests`).run(day, 'base-sepolia', role, total - current, f.now);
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

test('a deposit keeps the wallet it came from; coins issued on the network and a broken sender have none', async () => {
  const f = await fixture(), wallet = '0x' + '5e'.repeat(20), zero = '0x' + '0'.repeat(40);
  await f.store.snapshot(f.player);
  const sent = [f.chain.send(USDC, f.address(f.player), 25_000_000n, 900n, wallet), f.chain.send(USDC, f.address(f.player), 500_000n, 900n, wallet),
    f.chain.send(USDC, f.address(f.player), 7_000_000n, 900n, zero)];
  sent.push(f.chain.send(USDC, f.address(f.player), 8_000_000n, 900n));
  sent[3].topics[1] = '0x' + 'ff'.repeat(32);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  const sender = async (log: ChainLog) => (await f.db.prepare('SELECT sender FROM chain_deposits WHERE tx_hash=?').get(log.transactionHash))?.sender;
  assert.deepEqual(await Promise.all(sent.map(sender)), [wallet, wallet, null, null]);
  // Deposits from before the column take the sender the risk check kept, never the zero address.
  const old = hash(777), key = `base-sepolia:${old}:3`;
  const add = (id: string, tx: string) => f.db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,
    raw_amount,units,state,created_at) VALUES (?,'base-sepolia',?,?,'USDC',?,?,3,900,?,'1000000',1000000,'credited',?)`).run(id, f.player, f.address(f.player), USDC, tx, hash(1), f.now);
  const checked = (id: string, tx: string, from: string) => f.db.prepare(`INSERT INTO chain_deposit_checks(id,network,account_id,address,token,contract,sender,tx_hash,log_index,
    block_number,block_hash,raw_amount,units,log_json,state,next_try_at,found_at,created_at,updated_at,released_at)
    VALUES (?,'base-sepolia',?,?,'USDC',?,?,?,3,900,?,'1000000',1000000,'{}','released',?,?,?,?,?)`)
    .run(id, f.player, f.address(f.player), USDC, from, tx, hash(1), f.now, f.now, f.now, f.now, f.now);
  await add(key, old); await checked(key, old, wallet);
  await add(key + '0', hash(778)); await checked(key + '0', hash(778), zero);
  await f.db.exec(DEPOSIT_SENDER_MIGRATION.statements[1]);
  assert.deepEqual((await f.db.prepare('SELECT sender FROM chain_deposits WHERE tx_hash IN (?,?) ORDER BY tx_hash').all(old, hash(778))).map(r => r.sender), [wallet, null]);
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
  await resumeNetwork(f.store, f.db);
  await f.store.poll();
  assert.equal(await f.balance(f.player), '7000000', 'credited after the owner resumes');
});

test('a transfer the finding provider told wrongly halts the network once: after the owner resumes, what both providers tell is credited', async () => {
  const f = await fixture(), sum = (log: ChainLog) => ({ ...log, data: '0x' + (900_000_000n).toString(16).padStart(64, '0') });
  const lies: [string, (log: ChainLog) => ChainLog][] = [['sum', sum], ['player', log => ({ ...log, topics: [...log.topics.slice(0, 2), addressTopic(f.address(f.other))] })],
    ['place in the transaction', log => ({ ...log, logIndex: 0 })]];
  await f.store.requestSearch(f.player, 'base-sepolia'); await f.store.requestSearch(f.other, 'base-sepolia');
  for (const [i, [what, lie]] of lies.entries()) {
    f.primary.twist = lie;
    f.chain.finalized += 10n; f.chain.send(USDC, f.address(f.player), 7_000_000n);
    f.advance(10 * 60_000); await f.store.poll();
    const paused = async () => (await f.store.snapshot(f.player)).networks[0].paused;
    assert.deepEqual([await f.balance(f.player), await f.balance(f.other), await paused()], [String(7_000_000 * i), '0', true], what);
    // The provider still contradicts the other one in its receipts too: the resume helps nobody.
    f.primary.tamper = lie;
    await resumeNetwork(f.store, f.db); await f.store.poll();
    assert.deepEqual([await f.balance(f.player), await f.balance(f.other), await paused()], [String(7_000_000 * i), '0', true], what + ', still told');
    f.primary.twist = f.primary.tamper = undefined;
    await resumeNetwork(f.store, f.db);
    for (let step = 0; step < 3; step++) { f.advance(60_000); await f.store.poll(); }
    assert.deepEqual([await f.balance(f.player), await f.balance(f.other), await paused()], [String(7_000_000 * (i + 1)), '0', false], what + ', corrected');
    assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_pending').get())!.n), 0);
  }
});

test('after the resume a finding provider without a receipt makes the transfer wait, and a record both providers deny leaves the queue with a word to the owner', async () => {
  const f = await fixture(), paused = async () => (await f.store.snapshot(f.player)).networks[0].paused;
  const queued = async () => Number((await f.db.prepare('SELECT count(*) AS n FROM chain_pending').get())!.n);
  const told = async () => (await f.store.status()).alerts.filter(a => a.code === 'confirm-slow').map(a => a.params?.deposit);
  await f.store.requestSearch(f.player, 'base-sepolia'); await f.store.requestSearch(f.other, 'base-sepolia');
  f.primary.twist = log => ({ ...log, data: '0x' + (900_000_000n).toString(16).padStart(64, '0') });
  f.chain.finalized += 10n; f.chain.send(USDC, f.address(f.player), 7_000_000n);
  f.advance(10 * 60_000); await f.store.poll();
  assert.equal(await paused(), true);
  f.primary.twist = undefined; f.primary.missingReceipts = 1;
  await resumeNetwork(f.store, f.db); await f.store.poll();
  assert.deepEqual([await f.balance(f.player), await paused(), await queued()], ['0', false, 1], 'no receipt yet: it waits');
  for (let step = 0; step < 4; step++) { f.advance(2 * 60_000); await f.store.poll(); }
  assert.deepEqual([await f.balance(f.player), await paused(), await queued()], ['7000000', false, 0], 'the receipt came');

  // Told wrongly are the player and the place together: nothing the confirming provider shows leads back to the transfer.
  f.primary.twist = log => ({ ...log, logIndex: 0, topics: [...log.topics.slice(0, 2), addressTopic(f.address(f.other))] });
  f.chain.finalized += 10n; const lost = f.chain.send(USDC, f.address(f.player), 3_000_000n);
  f.advance(10 * 60_000); await f.store.poll();
  assert.equal(await paused(), true);
  f.primary.twist = undefined;
  assert.deepEqual(await told(), []);
  await resumeNetwork(f.store, f.db); await f.store.poll();
  assert.deepEqual([await f.balance(f.player), await f.balance(f.other), await paused(), await queued()], ['7000000', '0', false, 0]);
  assert.deepEqual(await told(), [`base-sepolia:${lost.transactionHash}:0`]);
});

test('a provider on the wrong chain halts before reading transfers', async () => {
  const f = await fixture();
  f.secondary.chain = 1;
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.ok(!f.primary.calls.includes('transfers'));
  assert.match(f.alerts.join('\n'), /chain id mismatch/);
});

test('a transfer from an address of the casino to a deposit address is never credited by itself: it waits for the owner', async () => {
  // A payout sent to a deposit address, or any other transfer of the casino's own wallets, must not come back as a deposit.
  const TREASURY = '0x7ea5000000000000000000000000000000000007', PAYER = '0x9a7e000000000000000000000000000000000009';
  const casino = network({ sweep: { treasury: TREASURY } as ChainNetwork['sweep'], payout: { treasury: TREASURY } as ChainNetwork['payout'] });
  const f = await fixture({ gasPayer: PAYER, networks: [casino] });
  await f.store.poll();
  await f.store.requestSearch(f.player, 'base-sepolia');
  for (const [i, from] of [TREASURY, PAYER, FACTORY].entries()) f.chain.send(USDC, f.address(f.player), 5_000_000n, 990n + BigInt(i), from);
  f.chain.send(USDC, f.address(f.player), 2_000_000n, 995n);
  await f.store.poll();
  assert.equal(await f.balance(f.player), '2000000', 'only the transfer from outside is credited');
  const rows = await f.db.prepare("SELECT state,units FROM chain_deposits WHERE account_id=? ORDER BY block_number").all(f.player);
  assert.deepEqual(rows.map(r => r.state + ':' + r.units), ['review:5000000', 'review:5000000', 'review:5000000', 'credited:2000000']);
  const status = await f.store.status();
  assert.equal(status.reviews.length, 3);
  const causes = status.alerts.filter(a => a.code === 'review').map(a => a.params?.cause);
  assert.deepEqual(causes, ['casino', 'casino', 'casino']);
  assert.match(chainAlertText(status.alerts.find(a => a.code === 'review')!, 'Base Sepolia', u => (Number(u) / 1e6).toFixed(2)).advice, /с адреса казино/);
  // On TRON the network names its vault itself, also while sweeps and payouts are off.
  const VAULT = '0x7ea5000000000000000000000000000000000008', g = await fixture({ networks: [network({ treasury: VAULT })] });
  await g.store.poll();
  await g.store.requestSearch(g.player, 'base-sepolia');
  g.chain.send(USDC, g.address(g.player), 5_000_000n, 990n, VAULT);
  await g.store.poll();
  assert.deepEqual((await g.db.prepare('SELECT state FROM chain_deposits').all()).map(r => r.state), ['review']);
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

/** The owner changes the smallest deposit in the cabinet from the number in force. */
const setDepositMin = async (f: Fixture, units: bigint) => {
  const change = await f.store.limits.set(randomUUID(), { commandId: randomUUID(), name: 'deposit-min', network: '', fromUnits: String(await f.store.limits.depositMin()),
    units: String(units), reason: '' }, () => undefined);
  f.store.poolsDue();
  return change;
};
/** A transfer of `raw` found and processed by the player's search. */
async function transfer(f: Fixture, player: string, raw: bigint) {
  f.chain.finalized += 10n;
  f.chain.send(USDC, f.address(player), raw, f.chain.finalized - 5n);
  f.advance(60_000); await f.store.requestSearch(player, 'base-sepolia'); await f.store.poll();
}

test('the smallest deposit of the cabinet holds at once: pooled below it, credited from it, and the cashier names it', async () => {
  const f = await fixture();
  await f.store.poll();
  await setDepositMin(f, 5_000_000n);
  f.advance(24 * 3600_000 + 1);
  assert.equal((await f.store.snapshot(f.player)).minDepositUnits, '5000000');
  await transfer(f, f.player, 3_000_000n);
  assert.deepEqual([await f.balance(f.player), (await f.store.snapshot(f.player)).pooledUnits], ['0', '3000000'], 'credited before by the 1 USD of the settings');
  await transfer(f, f.player, 2_000_000n);
  assert.equal(await f.balance(f.player), '5000000');
});

test('a raised smallest deposit does not catch a transfer on its way: for 24 hours the old number still credits', async () => {
  const f = await fixture();
  await f.store.poll();
  await setDepositMin(f, 20_000_000n);
  assert.equal((await f.store.snapshot(f.player)).minDepositUnits, '20000000', 'the cashier names the new number at once');
  await transfer(f, f.player, 3_000_000n);
  assert.equal(await f.balance(f.player), '3000000');
  f.advance(24 * 3600_000);
  await transfer(f, f.player, 3_000_000n);
  assert.equal(await f.balance(f.player), '3000000', 'a day later the new number holds');
});

test('a lowered smallest deposit credits the pools that reach it by themselves, once and with one operation, and leaves the smaller ones', async () => {
  const f = await fixture({ minDepositUnits: 10_000_000n });
  await f.store.poll();
  await transfer(f, f.player, 2_000_000n);
  await transfer(f, f.player, 4_000_000n);
  await transfer(f, f.other, 3_000_000n);
  await f.store.poll();
  assert.deepEqual([await f.balance(f.player), await f.balance(f.other)], ['0', '0']);
  await setDepositMin(f, 5_000_000n);
  await Promise.all([f.store.checkStep(), f.store.checkStep()]);
  f.advance(60_000); await f.store.checkStep();
  assert.deepEqual([await f.balance(f.player), await f.balance(f.other)], ['6000000', '0']);
  const rows = await f.db.prepare('SELECT id,state,operation_id FROM chain_deposits WHERE account_id=? ORDER BY created_at').all(f.player);
  assert.deepEqual(rows.map(r => [r.state, r.operation_id]), Array(2).fill(['credited', depositOperationId(String(rows[1].id))]), 'the newest transfer carries the credit');
  const operation = await f.db.prepare('SELECT detail,state FROM crypto_operations WHERE id=?').get(String(rows[0].operation_id));
  assert.equal(JSON.parse(String(operation!.detail)).pooledTransfers, '1');
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM payment_outbox').get())?.n), 1, 'one balance event for the game');
  assert.equal((await f.store.snapshot(f.player)).pooledUnits, '0');
  assert.equal((await f.store.snapshot(f.other)).pooledUnits, '3000000');
  await transfer(f, f.other, 2_000_000n);
  assert.equal(await f.balance(f.other), '5000000');
});

test('a transfer that arrives while its pool is being credited is credited with it once, never the pool twice', async () => {
  const f = await fixture({ minDepositUnits: 10_000_000n });
  await f.store.poll();
  await transfer(f, f.player, 6_000_000n);
  await setDepositMin(f, 5_000_000n);
  const wallet = (f.store as any).wallet, credit = wallet.creditChainDeposit;
  let met = false;
  wallet.creditChainDeposit = async function (...args: unknown[]) {
    // The worker has counted the pool of 6 and is about to credit it: the search credits 6 and the new 1 first.
    if (!met) { met = true; await transfer(f, f.player, 1_000_000n); }
    return credit.apply(this, args);
  };
  await f.store.checkStep();
  assert.ok(met);
  assert.equal(await f.balance(f.player), '7000000');
  f.advance(60_000); await f.store.checkStep();
  assert.equal(await f.balance(f.player), '7000000');
  assert.equal((await f.store.snapshot(f.player)).pooledUnits, '0');
  assert.deepEqual(f.alerts.filter(text => text.includes('could not credit')), [], 'the owner is not told of a race that ended well');
});

test('a pool with a transfer of a halted network waits for its resume; another player\'s pool does not', async () => {
  const f = await fixture({ minDepositUnits: 10_000_000n });
  await f.store.poll();
  await transfer(f, f.player, 6_000_000n);
  await setDepositMin(f, 5_000_000n);
  await f.db.prepare("UPDATE chain_networks SET halted_reason='log range',halted_at=?,halt_seq=halt_seq+1 WHERE network='base-sepolia'").run(f.now);
  await f.store.checkStep();
  assert.equal(await f.balance(f.player), '0');
  await resumeNetwork(f.store, f.db);
  f.advance(60_000); await f.store.checkStep();
  assert.equal(await f.balance(f.player), '6000000');
});

test('one pool that cannot be credited is told to the owner and does not hold up the others', async () => {
  const f = await fixture({ minDepositUnits: 10_000_000n });
  await f.store.poll();
  await transfer(f, f.player, 6_000_000n);
  await transfer(f, f.other, 7_000_000n);
  await setDepositMin(f, 5_000_000n);
  const credit = (f.store as any).wallet.creditChainDeposit;
  (f.store as any).wallet.creditChainDeposit = function (account: string, ...rest: unknown[]) {
    if (account === f.player) throw new Error('ledger refused');
    return credit.call(this, account, ...rest);
  };
  await f.store.checkStep();
  assert.deepEqual([await f.balance(f.player), await f.balance(f.other)], ['0', '7000000']);
  assert.match(f.alerts.join('\n'), /could not credit the pooled transfers of base-sepolia:.*ledger refused/);
  (f.store as any).wallet.creditChainDeposit = credit;
  f.advance(60_000); await f.store.checkStep();
  assert.equal(await f.balance(f.player), '6000000');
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
  await resumeNetwork(f.store, f.db);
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
  await resumeNetwork(f.store, f.db);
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
  const net = (tokens: unknown[]) => JSON.stringify({ mistTrackDailyRequests: 5000, networks: [{ id: 'arbitrum', chainId: 42161, factory: FACTORY, blockSeconds: 1,
    maxBlockRange: 2000, lookbackSeconds: 3600, tokens, dailyRequestBudget: { primary: 100000, secondary: 100000 }, depositRisk: { mode: 'misttrack', holdScore: 71 } }] });
  files['/cfg.json'] = net([{ symbol: 'USDC', contract: USDC, decimals: 6 }]);
  assert.equal(chainGatewayConfig(env, read).networks[0].tokens[0].currency, 'USD');
  assert.equal(chainGatewayConfig(env, read).networks[0].name, 'arbitrum', 'a missing name falls back to the id');
  const tuned = (extra: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(files['/cfg.json']), networks: [{ ...JSON.parse(files['/cfg.json']).networks[0], ...extra }] });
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
  // Each provider may have a spare, on a host nobody else of the network uses; without the settings there is none.
  const spare = (values: Record<string, string>) => chainGatewayConfig({ ...env, ...values }, read)!.networks[0];
  assert.deepEqual(['primarySpareRpc' in spare({}), 'secondarySpareRpc' in spare({})], [false, false]);
  assert.equal(spare({ CHAIN_GATEWAY_RPC_ARBITRUM_SECONDARY_SPARE: 'https://three.example/k' }).secondarySpareRpc, 'https://three.example/k');
  assert.equal(spare({ CHAIN_GATEWAY_RPC_ARBITRUM_SECONDARY_SPARE: 'https://three.example/k' }).primarySpareRpc, undefined);
  for (const taken of [env.CHAIN_GATEWAY_RPC_ARBITRUM_PRIMARY, env.CHAIN_GATEWAY_RPC_ARBITRUM_SECONDARY]) for (const role of ['PRIMARY', 'SECONDARY']) {
    assert.throws(() => spare({ [`CHAIN_GATEWAY_RPC_ARBITRUM_${role}_SPARE`]: String(taken) }), /Every spare provider for arbitrum must differ/, role);
  }
  assert.throws(() => spare({ CHAIN_GATEWAY_RPC_ARBITRUM_PRIMARY_SPARE: 'https://three.example/a', CHAIN_GATEWAY_RPC_ARBITRUM_SECONDARY_SPARE: 'https://three.example/b' }),
    /Every spare provider for arbitrum must differ/, 'one company is never the spare of both');
  assert.throws(() => spare({ CHAIN_GATEWAY_RPC_ARBITRUM_PRIMARY_SPARE: 'http://three.example/k' }), /https/);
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

test('provider requests are counted per provider, purpose and UTC day and saved only by flush', async () => {
  const f = await fixture();
  await f.store.snapshot(f.player);
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 990n);
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.primary.failTransfers = 1;
  await f.store.poll(); // the search fails once; the daily pass finds the transfer and the first provider confirms it
  assert.equal(await f.balance(f.player), '5000000');
  f.advance(61_000); await f.store.poll(); // the search runs again after its pause
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_usage').get())?.n), 0, 'nothing is written per request');
  await f.store.flush();
  const rows = await f.db.prepare("SELECT role,kind,requests,failed FROM chain_usage WHERE day='2026-12-13' AND network='base-sepolia'").all();
  for (const [role, reader] of [['primary', f.primary], ['secondary', f.secondary]] as const) {
    const n = (kind: string) => Number(rows.find(r => r.role === role && r.kind === kind)?.requests ?? 0);
    assert.equal(n('chain'), calls(reader, 'chainId'), role + ' chain id');
    assert.equal(n('head'), calls(reader, 'finalized'), role + ' block height');
    assert.equal(n('receipt'), calls(reader, 'receipt'), role + ' receipts');
    assert.equal(n('search') + n('safety') + n('retry'), calls(reader, 'transfers'), role + ' log queries');
  }
  assert.ok(rows.some(r => r.role === 'primary' && r.kind === 'search' && Number(r.requests) >= 2), 'the player search reads the first provider');
  assert.ok(rows.some(r => r.role === 'secondary' && r.kind === 'safety' && Number(r.requests) > 0), 'the daily pass reads the second one');
  assert.deepEqual(rows.filter(r => Number(r.failed) > 0).map(r => [r.role, r.kind, Number(r.failed)]), [['primary', 'search', 1]]);

  f.advance(31 * 60_000); await f.store.poll(); // the credited search ends
  await f.store.flush();
  const saved = async () => (await f.db.prepare('SELECT count(*) AS n,sum(requests) AS requests FROM chain_usage').get()) as { n: number; requests: number };
  const before = await saved();
  for (let i = 0; i < 10; i++) { f.advance(30_000); await f.store.poll(); }
  await f.store.flush();
  assert.deepEqual(await saved(), before, 'an idle gateway adds no requests and no rows');
});

test('counts survive a restart and the UTC day change', async () => {
  const f = await fixture({ networks: [network({ dailyRequestBudget: { primary: 1000, secondary: 1000 } })] });
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  const made = { primary: f.primary.calls.length, secondary: f.secondary.calls.length };
  await restart(f);
  let status = await f.store.status();
  assert.deepEqual([status.networks[0].usage.primary.requests, status.networks[0].usage.secondary.requests], [made.primary, made.secondary]);
  await fill(f, 'primary', 1000); await restart(f);
  assert.equal((await f.store.status()).networks[0].limited, true, 'a restart keeps the day over its budget');

  f.advance(Date.UTC(2026, 11, 13, 23, 59, 59) - f.now);
  await f.db.exec('UPDATE chain_watches SET next_check_at=0');
  f.chain.finalized += 15n; await f.store.poll();
  f.advance(2_000);
  await f.db.exec('UPDATE chain_watches SET next_check_at=0');
  const late = f.primary.calls.length;
  f.chain.finalized += 15n; await f.store.poll();
  await f.store.flush();
  const days = (await f.db.prepare('SELECT DISTINCT day FROM chain_usage ORDER BY day').all()).map(r => r.day);
  assert.deepEqual(days, ['2026-12-13', '2026-12-14'], 'a step after midnight UTC counts on the new day');
  status = await f.store.status();
  assert.deepEqual([status.day, status.resetAt, status.networks[0].limited], ['2026-12-14', Date.UTC(2026, 11, 15), false], 'the new day lifts the slow-down');
  assert.equal(status.networks[0].usage.primary.requests, f.primary.calls.length - late);
});

test('over the daily budget the search runs one round per 15 minutes with at most 10 log queries and loses nothing', async () => {
  const f = await fixture({ networks: [network({ dailyRequestBudget: { primary: 1000, secondary: 1000 } })] });
  await f.store.poll(); // the daily pass, no addresses yet
  await f.store.snapshot(f.player); await f.store.snapshot(f.other);
  await fill(f, 'primary', 1000); await restart(f);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.requestSearch(f.other, 'base-sepolia');
  const transfers = () => calls(f.primary, 'transfers'), heads = () => calls(f.primary, 'finalized');
  let before = transfers();
  await f.store.poll();
  assert.ok(transfers() > before, 'the first step makes a round');
  assert.ok(transfers() - before <= LIMITED_QUERIES + SPLIT_EXTRA);
  // The other search runs out of time while it waits for the next round.
  await f.db.prepare('UPDATE chain_watches SET expires_at=? WHERE account_id=?').run(f.now + 5 * 60_000, f.other);
  const round = [transfers(), heads()];
  for (let i = 1; i < 30; i++) {
    f.advance(30_000); f.chain.finalized += 15n;
    if (i === 4) await f.store.requestSearch(f.player, 'base-sepolia'); // a repeated press on the second minute
    if (i === 10) { f.chain.send(USDC, f.address(f.player), 5_000_000n); f.chain.send(USDC, f.address(f.other), 3_000_000n); } // on the fifth minute
    await f.store.poll();
  }
  assert.deepEqual([transfers(), heads()], round, 'between rounds the first provider gets neither log queries nor block height requests');
  assert.equal(await f.balance(f.player), '0');
  f.advance(30_000); f.chain.finalized += 15n;
  before = transfers();
  await f.store.poll(); // fifteen minutes after the first round
  assert.ok(transfers() > before && transfers() - before <= LIMITED_QUERIES + SPLIT_EXTRA);
  assert.equal(await f.balance(f.player), '5000000', 'the transfer sent on the fifth minute is found and credited');
  assert.equal(await f.balance(f.other), '3000000', 'a search past its time still reads up to the tip');
  assert.equal((await f.db.prepare('SELECT state FROM chain_watches WHERE account_id=?').get(f.other))?.state, 'done');

  f.advance(Date.UTC(2026, 11, 14, 0, 0, 5) - f.now);
  await f.store.requestSearch(f.player, 'base-sepolia'); // the next transfer, on a new UTC day
  before = transfers();
  for (let i = 0; i < 3; i++) { f.chain.finalized += 15n; await f.store.poll(); f.advance(30_000); }
  assert.equal(transfers() - before, 3, 'a new UTC day: a search step every 30 seconds again');

  // A round over the budget makes at most ten log queries, however far it has to read.
  const g = await fixture({ networks: [network({ maxBlockRange: 10, dailyRequestBudget: { primary: 1000, secondary: 1000 } })] });
  await g.store.poll();
  await fill(g, 'primary', 1000); await restart(g);
  await g.store.requestSearch(g.player, 'base-sepolia');
  const start = calls(g.primary, 'transfers');
  await g.store.poll();
  assert.equal(calls(g.primary, 'transfers') - start, LIMITED_QUERIES);
});

test('confirmations, the daily pass, set-aside retries and crediting are never slowed', async () => {
  const run = async (limited: boolean) => {
    const f = await fixture({ networks: [network({ maxBlockRange: 10, dailyRequestBudget: { primary: 1000, secondary: 1000 } })] });
    await f.store.poll(); // first pass with no addresses
    if (limited) { await fill(f, 'primary', 1000); await restart(f); }
    await f.store.snapshot(f.player);
    f.chain.finalized = 3000n;
    f.chain.send(USDC, f.address(f.player), 2_000_000n, 2990n);
    f.chain.send(USDC, f.address(f.other), 4_000_000n, 950n);
    await f.db.prepare('UPDATE chain_networks SET safety_cursor=2500,safety_next_at=0').run();
    await f.db.prepare(`INSERT INTO accounts(id) VALUES (?)`).run(f.other);
    await f.db.prepare('INSERT INTO chain_addresses(network,account_id,address,created_at) VALUES (?,?,?,?)').run('base-sepolia', f.other, f.address(f.other), 0);
    await f.db.prepare(`INSERT INTO chain_skipped(network,reader,block_number,address,attempts,next_try_at,state,created_at)
      VALUES ('base-sepolia','primary',950,?,0,0,'open',0)`).run(f.address(f.other));
    const safety = calls(f.secondary, 'transfers');
    let steps = 0;
    while (await f.balance(f.player) === '0' && steps < 10) { await f.store.poll(); f.advance(5_000); steps++; }
    return { steps, safety: calls(f.secondary, 'transfers') - safety, other: await f.balance(f.other),
      skipped: (await f.db.prepare('SELECT state FROM chain_skipped').get())?.state, limited: (await f.store.status()).networks[0].limited };
  };
  const slow = await run(true), control = await run(false);
  assert.deepEqual([slow.limited, control.limited], [true, false]);
  assert.deepEqual({ ...slow, limited: 0 }, { ...control, limited: 0 }, 'same steps to the credit, same daily pass share, the set-aside block is read');
  assert.equal(slow.other, '4000000');
  assert.equal(slow.skipped, 'resolved');

  // A step with only a confirmation to make does not ask for the block height.
  const f = await fixture({ networks: [network({ dailyRequestBudget: { primary: 1000, secondary: 1000 } })] });
  await f.store.poll();
  await fill(f, 'primary', 1000); await restart(f);
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 5_000_000n, 990n);
  f.secondary.missingReceipts = 1;
  await f.store.poll();
  await f.db.exec("UPDATE chain_watches SET state='done'");
  const heights = calls(f.primary, 'finalized') + calls(f.secondary, 'finalized');
  f.advance(60_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '5000000');
  assert.equal(calls(f.primary, 'finalized') + calls(f.secondary, 'finalized'), heights);
});

test('a step that read its time before midnight does not reset the request totals of the new day', async () => {
  const f = await fixture();
  const DAY = 24 * 3600_000, midnight = Math.ceil(f.now / DAY) * DAY, store = f.store as any, net = f.settings.networks[0];
  f.advance(midnight - f.now + 100);
  for (let i = 0; i < 5; i++) store.count(net, 'primary', 'chain');
  assert.equal(store.limited(net, midnight - 100), false); // another network's step, with its time read at 23:59:59.900
  store.count(net, 'primary', 'chain');
  assert.equal(store.usageDay, utcDay(midnight));
  assert.equal(store.usageTotals.get('base-sepolia|primary'), 6);
  assert.equal(store.usageDelta.get(utcDay(midnight) + '|base-sepolia|primary|chain').requests, 6);
});

test('budget notices: one at 80% and one at 100% per provider and UTC day', async () => {
  const f = await fixture({ networks: [network({ dailyRequestBudget: { primary: 1000, secondary: 1000 } })] });
  await f.store.poll();
  await f.store.requestSearch(f.player, 'base-sepolia');
  const lines = (pattern: RegExp) => f.alerts.filter(a => pattern.test(a)).length;
  const warned = /^Chain gateway on base-sepolia used \d+ of 1000 daily requests of its primary provider$/;
  const reached = /^Chain gateway on base-sepolia reached the daily request budget of its primary provider \(1000\); player searches run every 15 minutes until 00:00 UTC$/;
  const steps = async (n: number) => { for (let i = 0; i < n; i++) { f.advance(30_000); f.chain.finalized += 15n; await f.store.poll(); } };
  await fill(f, 'primary', 799); await restart(f);
  await steps(20);
  assert.equal(lines(warned), 1);
  await f.store.flush();
  const row = await f.db.prepare("SELECT * FROM chain_alerts WHERE network='base-sepolia' AND alert_key='budget-80:primary'").get();
  assert.deepEqual([row?.day, row?.code, row?.repeats, JSON.parse(String(row?.params))], ['2026-12-13', 'budget-80', 1, { role: 'primary', used: 800, budget: 1000 }]);
  await fill(f, 'primary', 998); await restart(f);
  await steps(5);
  assert.equal(lines(reached), 1);
  await restart(f);
  await steps(5);
  assert.deepEqual([lines(warned), lines(reached)], [1, 1], 'a restart does not repeat them');
  assert.equal(lines(/secondary provider/), 0);

  f.advance(Date.UTC(2026, 11, 14, 0, 0, 5) - f.now);
  await fill(f, 'primary', 799); await restart(f);
  await steps(1);
  assert.equal(lines(warned), 2, 'a new UTC day gives new notices');
  await f.store.flush();
  const saved = await f.db.prepare("SELECT day,alert_key,repeats FROM chain_alerts WHERE code IN ('budget-80','budget-100') ORDER BY day,alert_key").all();
  assert.deepEqual(saved.map(r => [r.day, r.alert_key, r.repeats]),
    [['2026-12-13', 'budget-100:primary', 1], ['2026-12-13', 'budget-80:primary', 1], ['2026-12-14', 'budget-80:primary', 1]]);
});

test('alerts are saved with code and parameters, merge per day, and a failing journal never blocks crediting', async () => {
  const saved = async (f: Fixture, code: string) => {
    await f.store.flush();
    return (await f.db.prepare('SELECT * FROM chain_alerts WHERE code=? ORDER BY id').all(code))
      .map(r => ({ network: r.network, key: r.alert_key, repeats: r.repeats, params: JSON.parse(String(r.params)) }));
  };
  // A search failing for 25 minutes is reported once per ten minutes; the reports of the day merge into one row.
  const f = await fixture();
  await f.store.poll();
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.primary.failTransfers = 1_000_000;
  for (let i = 0; i < 26; i++) { await f.store.poll(); f.advance(60_000); }
  assert.equal(f.alerts.filter(a => a.includes('search failed')).length, 3);
  assert.deepEqual(await saved(f, 'search'), [{ network: 'base-sepolia', key: 'search', repeats: 3, params: { detail: 'provider timeout' } }]);

  // Halt, review, a slow confirmation and hidden addresses, each with its parameters.
  const g = await fixture();
  await g.store.poll();
  await g.db.prepare('INSERT INTO accounts(id) VALUES (?)').run(g.player);
  await g.db.prepare('INSERT INTO chain_addresses(network,account_id,address,created_at) VALUES (?,?,?,?)')
    .run('base-sepolia', g.player, depositAddressForAccount('0xfac7000000000000000000000000000000000002', g.player), g.now);
  await g.store.snapshot(g.player);
  assert.deepEqual(await saved(g, 'address'), [{ network: 'base-sepolia', key: 'address', repeats: 1, params: {} }]);
  await g.store.requestSearch(g.other, 'base-sepolia');
  const euro = g.chain.send(EURC, g.address(g.other), 50_000_000n, 990n);
  const slow = g.chain.send(USDC, g.address(g.other), 3_000_000n, 991n);
  g.secondary.noReceipt.add(slow.transactionHash);
  await g.store.poll();
  const euroKey = `base-sepolia:${euro.transactionHash}:3`, slowKey = `base-sepolia:${slow.transactionHash}:3`;
  assert.deepEqual(await saved(g, 'review'), [{ network: 'base-sepolia', key: 'review:' + euroKey, repeats: 1,
    params: { deposit: euroKey, units: '50000000', token: 'EURC', cause: 'currency' } }]);
  await g.db.prepare('UPDATE chain_pending SET attempts=9,next_try_at=0 WHERE id=?').run(slowKey);
  await g.store.poll();
  assert.deepEqual(await saved(g, 'confirm-slow'), [{ network: 'base-sepolia', key: 'confirm-slow:' + slowKey, repeats: 1,
    params: { deposit: slowKey, attempts: 10 } }]);
  g.secondary.noReceipt.clear();
  g.secondary.tamper = log => ({ ...log, data: '0x' + (1n).toString(16).padStart(64, '0') });
  await g.db.prepare('UPDATE chain_pending SET next_try_at=0').run();
  await g.store.poll();
  assert.deepEqual(await saved(g, 'halt'), [{ network: 'base-sepolia', key: 'halt:1', repeats: 1,
    params: { seq: 1, kind: 'receipt-mismatch', reason: 'providers disagree on transfer ' + slowKey } }]);

  // A block set aside.
  const h = await fixture();
  await h.store.poll();
  await h.store.requestSearch(h.player, 'base-sepolia');
  h.chain.send(USDC, h.address(h.player), 5_000_000n, 990n);
  h.primary.maxLogs = 0;
  for (let i = 0; i < 10 && !(await h.db.prepare('SELECT 1 FROM chain_skipped').get()); i++) { await h.store.poll(); h.advance(30_000); }
  assert.deepEqual(await saved(h, 'set-aside'), [{ network: 'base-sepolia', key: 'set-aside', repeats: 1, params: { block: '990', address: h.address(h.player) } }]);

  // The journal refuses writes: crediting, the pool and review go on; everything is written once it accepts them again.
  const j = await fixture();
  await j.store.poll();
  await j.db.exec('ALTER TABLE chain_alerts ADD CONSTRAINT refuse_all CHECK(false) NOT VALID');
  await j.store.requestSearch(j.player, 'base-sepolia');
  j.chain.send(USDC, j.address(j.player), 600_000n, 990n);
  j.chain.send(EURC, j.address(j.player), 50_000_000n, 991n);
  j.chain.send(USDC, j.address(j.player), 500_000n, 992n);
  await j.store.poll();
  await assert.rejects(j.store.flush());
  assert.equal(await j.balance(j.player), '1100000', 'the pool 0.6 and 0.5 are credited together');
  assert.deepEqual((await j.store.snapshot(j.player)).deposits.map(d => d.token + ':' + d.state).sort(), ['EURC:review', 'USDC:credited', 'USDC:credited']);
  const offline = await j.store.status();
  assert.equal(offline.unsavedAlerts, 1);
  assert.equal(offline.networks[0].review.count, 1);
  assert.equal(Number((await j.db.prepare('SELECT count(*) AS n FROM chain_usage').get())?.n), 0, 'nothing was written');
  await j.db.exec('ALTER TABLE chain_alerts DROP CONSTRAINT refuse_all');
  await j.store.flush();
  assert.equal((await saved(j, 'review')).length, 1);
  const total = Number((await j.db.prepare('SELECT sum(requests) AS n FROM chain_usage').get())?.n);
  assert.equal(total, j.primary.calls.length + j.secondary.calls.length, 'every request is counted once');
  assert.equal((await j.store.status()).unsavedAlerts, 0);

  // More than 200 different alerts before a write: the rest is counted in one 'dropped' row.
  const k = await fixture();
  await k.store.poll();
  await k.store.requestSearch(k.player, 'base-sepolia');
  for (let i = 0; i < 201; i++) k.chain.send(EURC, k.address(k.player), 1_000_000n, 990n);
  for (let i = 0; i < 6; i++) { await k.store.poll(); k.advance(30_000); }
  assert.equal(Number((await k.db.prepare("SELECT count(*) AS n FROM chain_deposits WHERE state='review'").get())?.n), 201);
  assert.equal((await saved(k, 'review')).length, 200);
  assert.deepEqual(await saved(k, 'dropped'), [{ network: '', key: 'dropped', repeats: 1, params: {} }]);
});

test('a halt records its number; resume needs it, is idempotent per command and re-checks the chain id', async () => {
  const f = await fixture();
  const owner = randomUUID(), net = 'base-sepolia';
  await f.store.requestSearch(f.player, net);
  f.chain.send(USDC, f.address(f.player), 7_000_000n, 990n);
  f.secondary.tamper = log => ({ ...log, data: '0x' + (1n).toString(16).padStart(64, '0') });
  await f.store.poll();
  let status = await f.store.status();
  assert.deepEqual({ ...status.networks[0].halt, at: 0, reason: '' }, { seq: 1, kind: 'receipt-mismatch', at: 0, reason: '' });
  assert.equal(status.networks[0].halt?.at, f.now);
  const status409 = (message: RegExp) => (error: any) => error.status === 409 && message.test(error.message);
  const resume = (commandId: string, haltSeq: number, reason = 'Сверил перевод в обозревателе', actor = owner) =>
    f.store.resumeHalt(actor, { commandId, network: net, haltSeq, reason });

  for (const value of [undefined, [], { commandId: randomUUID(), network: net, haltSeq: 1 }, { commandId: 'x', network: net, haltSeq: 1, reason: 'Проверено' },
    { commandId: randomUUID(), network: net, haltSeq: 0, reason: 'Проверено' }, { commandId: randomUUID(), network: net, haltSeq: 1.5, reason: 'Проверено' },
    { commandId: randomUUID(), network: net, haltSeq: 1, reason: ' abc ' }, { commandId: randomUUID(), network: net, haltSeq: 1, reason: 'a'.repeat(501) },
    { commandId: randomUUID(), network: net, haltSeq: 1, reason: 'Проверено\nвсё' }, { commandId: randomUUID(), network: net, haltSeq: 1, reason: 'Проверено', extra: 1 }]) {
    await assert.rejects(f.store.resumeHalt(owner, value), (error: any) => error.status === 400, JSON.stringify(value));
  }
  await assert.rejects(f.store.resumeHalt('owner', { commandId: randomUUID(), network: net, haltSeq: 1, reason: 'Проверено' }), (error: any) => error.status === 400);
  await assert.rejects(f.store.resumeHalt(owner, { commandId: randomUUID(), network: 'arbitrum', haltSeq: 1, reason: 'Проверено' }), /Неизвестная сеть/);
  await assert.rejects(resume(randomUUID(), 2), status409(/остановлена заново/));

  const first = randomUUID(), chainIds = calls(f.primary, 'chainId');
  assert.deepEqual(await resume(first, 1), { network: net, haltSeq: 1, resumed: true, replayed: false });
  assert.match(f.alerts.at(-1)!, new RegExp(`^Chain gateway on base-sepolia resumed by the owner \\(command ${first}, halt 1\\)$`));
  const row = await f.db.prepare('SELECT * FROM chain_resumes').get();
  assert.deepEqual([row?.command_id, row?.network, row?.halt_seq, row?.actor_id, row?.reason, row?.halted_reason],
    [first, net, 1, owner, 'Сверил перевод в обозревателе', status.networks[0].halt?.reason]);
  await f.store.poll(); // the provider was not fixed: the same transfer halts the network again
  assert.equal(calls(f.primary, 'chainId'), chainIds + 1, 'both providers prove the chain id again');
  status = await f.store.status();
  assert.equal(status.networks[0].halt?.seq, 2);
  assert.deepEqual((await f.db.prepare("SELECT alert_key FROM chain_alerts WHERE code IN ('halt','resume') ORDER BY id").all()).map(r => r.alert_key),
    ['halt:1', 'resume:' + first, 'halt:2']);

  assert.deepEqual(await resume(first, 1), { network: net, haltSeq: 1, resumed: true, replayed: true }, 'the same command is answered as done');
  assert.equal((await f.store.status()).networks[0].halt?.seq, 2, 'and does not lift the newer halt');
  await assert.rejects(resume(first, 1, 'Другая причина возобновления'), status409(/другими параметрами/));
  await assert.rejects(resume(first, 1, 'Сверил перевод в обозревателе', randomUUID()), status409(/другими параметрами/));
  await assert.rejects(resume(randomUUID(), 1), status409(/остановлена заново/));
  // A lost answer is retried after the gateway was switched off: the recorded command still answers as done, a new one is refused.
  const off = await f.open({ ...f.settings, enabled: false, networks: [] });
  assert.deepEqual(await off.resumeHalt(owner, { commandId: first, network: net, haltSeq: 1, reason: 'Сверил перевод в обозревателе' }),
    { network: net, haltSeq: 1, resumed: true, replayed: true });
  await assert.rejects(off.resumeHalt(owner, { commandId: randomUUID(), network: net, haltSeq: 2, reason: 'Проверено' }), /Неизвестная сеть/);

  f.secondary.tamper = undefined;
  const second = randomUUID();
  const both = await Promise.all([resume(second, 2), resume(second, 2)]);
  assert.deepEqual(both.map(r => r.replayed).sort(), [false, true], 'two requests of one command resume once');
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_resumes WHERE halt_seq=2').get())?.n), 1);
  await assert.rejects(resume(randomUUID(), 2), status409(/уже работает/));
  await assert.rejects(f.db.exec("UPDATE chain_resumes SET reason='x'"), /immutable chain resume/);
  await assert.rejects(f.db.exec('DELETE FROM chain_resumes'), /immutable chain resume/);
  await f.store.poll();
  assert.equal(await f.balance(f.player), '7000000');
  assert.equal((await f.store.status()).networks[0].halt, null);
});

test('owner status reports networks, usage against budget, queues, set-aside blocks, reviews, searches and alerts', async () => {
  const f = await fixture({ networks: [network({ dailyRequestBudget: { primary: 1000, secondary: 2000 } })] });
  const DAY = 24 * 3600_000, first = f.now;
  await f.store.poll(); // the daily pass with no addresses
  await f.store.snapshot(f.other);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.requestSearch(f.other, 'base-sepolia');
  const stuck = f.chain.send(USDC, f.address(f.player), 5_000_000n, 990n);
  f.secondary.noReceipt.add(stuck.transactionHash);
  const euro = f.chain.send(EURC, f.address(f.other), 2_000_000n, 991n);
  f.advance(1000);
  await f.store.poll();
  await f.db.prepare('UPDATE chain_pending SET attempts=10').run();
  await f.db.prepare('UPDATE chain_watches SET next_check_at=0 WHERE account_id=?').run(f.player);
  for (const [block, attempts, state, created] of [[950, 0, 'open', 5000], [951, 5, 'open', 4000], [952, 9, 'resolved', 1000]] as const) {
    await f.db.prepare(`INSERT INTO chain_skipped(network,reader,block_number,address,attempts,next_try_at,state,created_at) VALUES ('base-sepolia','primary',?,?,?,?,?,?)`)
      .run(block, f.address(f.other), attempts, f.now + DAY, state, created);
  }
  for (let i = 1; i <= 54; i++) {
    await f.db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,created_at)
      VALUES (?,'base-sepolia',?,?,'USDC',?,?,0,1,?,'1000000',1000000,'review',?)`).run(`base-sepolia:${hash(5000 + i)}:0`, f.other, f.address(f.other), USDC,
      hash(5000 + i), hash(1), f.now - i * DAY / 2);
  }
  for (let i = 0; i < 60; i++) {
    await f.db.prepare(`INSERT INTO chain_alerts(day,network,alert_key,code,params,first_at,last_at,repeats) VALUES ('2026-12-01','base-sepolia',?,'poll','{}',?,?,1)`)
      .run('poll:' + i, i, i);
  }
  await f.db.prepare('UPDATE chain_networks SET pass_to=5,pass_started_at=? ').run(f.now - 1000);
  const status = await f.store.status();
  const n = status.networks[0];
  assert.deepEqual(Object.keys(n).sort(), ['halt', 'id', 'limited', 'name', 'pending', 'review', 'risk', 'safety', 'searches', 'skipped', 'test', 'usage']);
  assert.equal(n.test, true, 'the cabinet marks a test network');
  assert.deepEqual(n.risk, { mode: 'testnet-skip', holdScore: 71, checking: 0, small: 0, tomorrow: 0, review: 0, crediting: 0, frozen: 0, units: '0', addresses: 0,
    stranded: { units: '0', addresses: 0 } });
  assert.deepEqual([n.id, n.name, n.halt, n.limited], ['base-sepolia', 'Base Sepolia', null, false]);
  assert.deepEqual(n.searches, { active: 2, due: 1 });
  const pendingRow = await f.db.prepare('SELECT created_at FROM chain_pending').get();
  assert.deepEqual(n.pending, { count: 1, stuck: 1, oldestAt: Number(pendingRow?.created_at) });
  assert.deepEqual(n.skipped, { open: 2, stuck: 1, oldestAt: 4000 });
  assert.deepEqual(n.review, { count: 55, units: '56000000', recent: 14 });
  assert.deepEqual(n.safety, { running: true, startedAt: f.now - 1000, nextAt: first + DAY });
  for (const [role, reader, budget] of [['primary', f.primary, 1000], ['secondary', f.secondary, 2000]] as const) {
    const used = n.usage[role];
    assert.deepEqual([used.budget, used.requests, used.failed], [budget, reader.calls.length, 0], role);
    assert.deepEqual([used.byKind.chain, used.byKind.head, used.byKind.receipt, used.byKind.search + used.byKind.safety + used.byKind.retry],
      [calls(reader, 'chainId'), calls(reader, 'finalized'), calls(reader, 'receipt'), calls(reader, 'transfers')], role);
  }
  assert.equal(status.reviewTotal, 55);
  assert.equal(status.reviews.length, 50);
  assert.deepEqual({ ...status.reviews[0] }, { id: `base-sepolia:${euro.transactionHash}:3`, network: 'base-sepolia', playerId: f.other, token: 'EURC',
    units: '2000000', txHash: euro.transactionHash, createdAt: f.now });
  assert.equal(status.alerts.length, 50);
  assert.deepEqual({ ...status.alerts[0], id: 0 }, { id: 0, day: '2026-12-13', network: 'base-sepolia', key: `review:base-sepolia:${euro.transactionHash}:3`,
    code: 'review', params: { deposit: `base-sepolia:${euro.transactionHash}:3`, units: '2000000', token: 'EURC', cause: 'currency' }, firstAt: f.now, lastAt: f.now, repeats: 1 });
  assert.deepEqual([status.enabled, status.generatedAt, status.day, status.resetAt, status.unsavedAlerts], [true, f.now, '2026-12-13', Date.UTC(2026, 11, 14), 0]);
  const text = JSON.stringify(status);
  assert.ok(!text.includes('https://') && !text.includes('a.example') && !text.includes('b.example'), 'provider addresses never leave the service');

  await fill(f, 'secondary', 2000); await restart(f);
  assert.equal((await f.store.status()).networks[0].limited, true, 'over the budget of either provider');
  await restart(f, { enabled: false });
  const off = await f.store.status();
  assert.deepEqual([off.enabled, off.networks, off.reviews.length, off.reviewTotal, off.alerts.length], [false, [], 50, 55, 50], 'history stays visible');
});

test('schema v1..v3 are unchanged', async () => {
  const f = await fixture();
  const rows = await f.db.prepare("SELECT id,checksum FROM _royal_migrations WHERE id LIKE 'chain-gateway-deposits-%' ORDER BY id").all();
  assert.deepEqual(rows.map(r => [r.id, r.checksum]), [
    ['chain-gateway-deposits-v1', 'a959b0672596870f86bda51214f18fb8a14bd158cd33e30be56301f6c98d7ee4'],
    ['chain-gateway-deposits-v2', '675f11a409638943f857227c88fd904e33f8acd820b389e7b01989f70e6e2b53'],
    ['chain-gateway-deposits-v3', 'e0f58c3933a4f4551c3b35e370734c60bf8382f184465ebfa22bfc785290170c'],
    // The sweeper's tables (server/chain-gateway/sweep-schema.ts), applied after them.
    ['chain-gateway-deposits-v4', rows[3]?.checksum],
  ]);
});

test('configuration requires dailyRequestBudget for both providers', () => {
  const files: Record<string, string> = {}, read = (path: string) => files[path];
  const env = { CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/cfg.json',
    CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY: 'https://one.example/k', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY: 'https://two.example/k' };
  const net = (budget?: unknown) => JSON.stringify({ networks: [{ id: 'base-sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500,
    lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6 }], depositRisk: { mode: 'testnet-skip', holdScore: 71 },
    ...(budget === undefined ? {} : { dailyRequestBudget: budget }) }] });
  for (const budget of [undefined, null, [1000, 1000], { primary: 1000 }, { primary: 1000, secondary: 1000, extra: 1 }, { primary: 999, secondary: 1000 },
    { primary: 1000, secondary: 1.5 }, { primary: '1000', secondary: 1000 }, { primary: 1000, secondary: 100_000_001 }]) {
    files['/cfg.json'] = net(budget);
    assert.throws(() => chainGatewayConfig(env, read), /Invalid dailyRequestBudget for base-sepolia/, JSON.stringify(budget));
  }
  files['/cfg.json'] = net({ secondary: 100_000_000, primary: 1000 });
  assert.deepEqual(chainGatewayConfig(env, read).networks[0].dailyRequestBudget, { primary: 1000, secondary: 100_000_000 });
});

test('the worker saves counts and alerts on its own timer and on stop', async () => {
  const events: string[] = [];
  let release!: () => void, stopped = false;
  const step = new Promise<void>(resolve => { release = resolve; });
  const store = { config: { enabled: true, minDepositUnits: 1n, networks: [] },
    scan: async () => { events.push('poll'); await step; events.push('poll done'); }, checkStep: async () => {},
    flush: async () => { events.push('flush'); } };
  const stop = startChainGatewayWorker(store, 10, 20);
  while (events.filter(e => e === 'flush').length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(events.filter(e => e.startsWith('poll')), ['poll'], 'the step still runs and no second one starts');
  const stopping = stop().then(() => { stopped = true; });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(stopped, false, 'stop waits for the step');
  const flushes = events.filter(e => e === 'flush').length;
  release(); await stopping;
  assert.equal(events.at(-1), 'flush', 'the last write comes after the step');
  assert.ok(events.lastIndexOf('flush') > events.indexOf('poll done'));
  assert.equal(events.filter(e => e === 'flush').length, flushes + 1, 'the timer stopped with stop()');
});

test('the sweeper runs beside the scanner: neither waits for the other, and stop waits for both before the last save', async () => {
  const events: string[] = [];
  let releasePoll!: () => void, releaseSweep!: () => void, stopped = false;
  const pollGate = new Promise<void>(resolve => { releasePoll = resolve; }), sweepGate = new Promise<void>(resolve => { releaseSweep = resolve; });
  const store = { config: { enabled: true, minDepositUnits: 1n, networks: [] },
    scan: async () => { events.push('poll'); await pollGate; events.push('poll done'); }, checkStep: async () => {},
    flush: async () => { events.push('flush'); } };
  let sweeps = 0;
  const sweeper = {
    step: async () => { sweeps++; events.push('sweep'); if (sweeps === 1) await sweepGate; else events.push('sweep done'); },
    stop: () => { events.push('sweep stop'); },
  };
  const stop = startChainGatewayWorker(store, 10, 20, sweeper);
  while (events.filter(e => e === 'flush').length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([events.filter(e => e === 'poll').length, sweeps], [1, 1], 'a slow step of either starts no second one of the same kind');
  releasePoll();
  while (events.filter(e => e === 'poll').length < 2) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(sweeps, 1, 'the scanner keeps polling while the sweep step still runs');
  const stopping = stop().then(() => { stopped = true; });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(stopped, false, 'stop waits for the sweep step');
  assert.ok(events.includes('sweep stop'), 'the sweeper is told to stop');
  releaseSweep(); await stopping;
  assert.equal(events.at(-1), 'flush', 'the last write comes after both steps');

  // A failing sweep step is logged and retried; it never stops the scanner.
  const failing = { step: async () => { throw new Error('boom'); }, stop: () => {} };
  const errors: unknown[] = [], original = console.error;
  console.error = (...line: unknown[]) => { errors.push(line.join(' ')); };
  try {
    const polls = events.filter(e => e === 'poll').length;
    const halt = startChainGatewayWorker({ ...store, scan: async () => { events.push('poll'); } }, 5, 1000, failing);
    while (events.filter(e => e === 'poll').length < polls + 3) await new Promise(resolve => setTimeout(resolve, 5));
    await halt();
  } finally { console.error = original; }
  assert.ok(errors.length >= 2 && errors.every(line => line === 'Chain gateway sweep step failed; it will be retried.'), String(errors));
});

test('a failing chain id or block height request pauses the network for a minute', async () => {
  const f = await fixture();
  await f.store.poll(); // daily pass
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.secondary.failFinalized = 1;
  await f.store.poll();
  assert.match(f.alerts.join('\n'), /Chain gateway poll failed on base-sepolia: eth_getBlockByNumber failed/);
  const made = () => f.primary.calls.length + f.secondary.calls.length, before = made();
  for (let i = 0; i < 11; i++) { f.advance(5_000); await f.store.poll(); }
  assert.equal(made(), before, 'no provider request within the minute');
  f.advance(5_000); await f.store.poll();
  assert.ok(made() > before, 'the step after the minute asks again');
  assert.equal(f.alerts.filter(a => a.includes('poll failed')).length, 1);

  const g = await fixture();
  g.primary.chainId = async () => { g.primary.calls.push('chainId'); throw new ChainRpcError('eth_chainId failed: provider unreachable', 'transport'); };
  await g.store.requestSearch(g.player, 'base-sepolia');
  await g.store.poll();
  const tries = calls(g.primary, 'chainId');
  for (let i = 0; i < 11; i++) { g.advance(5_000); await g.store.poll(); }
  assert.equal(calls(g.primary, 'chainId'), tries);
  assert.equal((await g.store.status()).networks[0].halt, null, 'a failing provider is not a halt');
});

const baseUSDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const baseSettings = () => network({ id: 'base', name: 'Base', chainId: 8453,
  tokens: [{ symbol: 'USDC', contract: baseUSDC, decimals: 6, currency: 'USD' }], depositRisk: { mode: 'misttrack', holdScore: 71 } });

test('a test transfer below the minimum cannot join a Base deposit after switching the same database to mainnet', async () => {
  const f = await fixture();
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.chain.send(USDC, f.address(f.player), 600_000n, 990n);
  await f.store.poll();
  assert.equal((await f.store.snapshot(f.player)).pooledUnits, '600000');
  await assert.rejects(restart(f, { networks: [baseSettings()] }), /separate payment databases/);
  assert.equal(await f.balance(f.player), '0');
  await restart(f);
  assert.equal((await f.store.snapshot(f.player)).pooledUnits, '600000');
  f.advance(31_000);
  f.chain.finalized = 1001n;
  f.chain.send(USDC, f.address(f.player), 500_000n);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '1100000', 'the original test ledger can still settle the pool once');
});

test('one ledger never changes environment, including across disabled starts or concurrent first launches', async () => {
  const f = await fixture({ enabled: false, networks: [] });
  const test = { ...f.settings, enabled: true, networks: [network()] };
  const main = { ...test, networks: [baseSettings()] };
  const results = await Promise.allSettled([f.open(test), f.open(main)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const [winner, loser] = results[0].status === 'fulfilled' ? [test, main] : [main, test];
  const rejected = results.find(r => r.status === 'rejected')!;
  assert.match(rejected.reason.message, /separate payment databases/);
  await f.open(f.settings);
  await f.open(winner);
  await assert.rejects(f.db.exec('UPDATE chain_ledger_environment SET environment=environment'), /immutable chain environment/);
  await assert.rejects(f.db.exec('DELETE FROM chain_ledger_environment'), /immutable chain environment/);
  await assert.rejects(f.open(loser), /separate payment databases/);
  await assert.rejects(f.open({ ...test, networks: [network(), baseSettings()] }), /separate payment databases/);
});

async function seedUnboundDeposit(f: Fixture, id: string, contract: string) {
  await f.db.prepare('INSERT INTO accounts(id) VALUES (?)').run(f.player);
  await f.db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,
    block_hash,raw_amount,units,state,operation_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('old', id, f.player, f.address(f.player), 'USDC', contract, hash(5), 1, 150, hash(150), '600000', 600000, 'below_minimum', null, f.now);
}

test('when upgrading, the first enabled startup checks old deposits and rolls back a conflicting choice', async () => {
  const f = await fixture({ enabled: false, networks: [] });
  await seedUnboundDeposit(f, 'base-sepolia', USDC);
  await assert.rejects(f.open({ ...f.settings, enabled: true, networks: [baseSettings()] }), /separate payment databases/);
  const restored = await f.open({ ...f.settings, enabled: true, networks: [network()] });
  assert.equal((await restored.snapshot(f.player)).pooledUnits, '600000');
});

test('a provider change is one alert of the network, its repeats count against the daily budget, and the cabinet sees the spare', async () => {
  const main = 'https://main.example/KEY', spare = 'https://spare.example/KEY', other = 'https://other.example/KEY';
  const f = await fixture({ networks: [network({ primaryRpc: other, secondaryRpc: main, secondarySpareRpc: spare })] }), [net] = f.settings.networks;
  const status = async () => (await f.store.status()).networks[0].usage.secondary;
  assert.equal('spare' in await status(), false, 'a store without places says nothing about spares');
  const fetcher = (async (url: unknown, init: RequestInit) => {
    if (String(url) === main) return new Response('', { status: 429 });
    const { method } = JSON.parse(String(init.body)) as { method: string };
    return new Response(JSON.stringify({ result: method === 'eth_chainId' ? '0x' + net.chainId.toString(16) : method === 'eth_getLogs' ? []
      : method === 'eth_blockNumber' ? '0x10' : { number: '0x10', hash: hash(16), timestamp: '0x' + Math.floor(f.now / 1000).toString(16) } }));
  }) as typeof fetch;
  const providers = new ChainProviders(f.settings, { now: () => f.now, sleep: async ms => { f.advance(ms); }, fetcher });
  f.store.useProviders(providers);
  assert.deepEqual((await status()).spare, { state: 'ready', since: null, failingSince: null });
  const reader = new JsonRpcReader(providers.place(net, 'secondary'));
  assert.equal((await f.store.meter(net, 'secondary', () => reader.finalized(), 'payout')).number, 16n);
  await f.store.flush();
  const usage = await status();
  assert.equal(usage.spare?.state, 'works');
  assert.equal(usage.byKind.payout, 1);
  assert.ok(usage.byKind.again >= 5, String(usage.byKind.again));
  assert.equal(usage.failed, 3);
  assert.equal((await f.store.status()).networks[0].usage.primary.byKind.again, 0);
  const saved = (await f.store.status()).alerts.filter(a => a.code === 'provider-spare');
  assert.deepEqual(saved.map(a => [a.network, a.params?.role, a.repeats]), [[net.id, 'secondary', 1]]);
  assert.ok(!JSON.stringify(await f.store.status()).includes('example'), 'the cabinet never gets a provider address');
  assert.ok(!f.alerts.join().includes('example'));
  // The check of the spares runs beside a scan.
  await f.store.poll(); await providers.checkSpares();
  assert.equal((await status()).spare?.state, 'works');
});

test('a mainnet ledger cannot accept a test configuration even for a local node after a restart', async () => {
  const f = await fixture({ networks: [baseSettings()] });
  const local = network({ id: 'local', chainId: 31337 });
  await assert.rejects(restart(f, { networks: [local] }), /separate payment databases/);
  await restart(f);
  const [shown] = (await f.store.snapshot(f.player)).networks;
  assert.deepEqual([shown.id, 'test' in shown, 'test' in (await f.store.status()).networks[0]], ['base', false, false], 'only a test network is marked');
});

test('when upgrading a Base ledger, a stored USDC name alone cannot authorize an unknown token', async () => {
  for (const contract of [USDC, baseUSDC]) {
    const f = await fixture({ enabled: false, networks: [] });
    await seedUnboundDeposit(f, 'base', contract);
    const main = { ...f.settings, enabled: true, networks: [baseSettings()] };
    if (contract === baseUSDC) {
      const restored = await f.open(main);
      assert.equal((await restored.snapshot(f.player)).pooledUnits, '600000');
    } else {
      await assert.rejects(f.open(main), /separate payment databases/);
      assert.equal(await f.db.prepare('SELECT environment FROM chain_ledger_environment').get(), undefined);
    }
    await assert.rejects(f.open({ ...main, networks: [network()] }), /separate payment databases/);
  }
});
