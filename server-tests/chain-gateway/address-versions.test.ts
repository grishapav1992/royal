import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import {
  checksumAddress, depositAddressForAccount, depositAddressForSalt, depositAddressForVersion, depositSalt, versionSalt,
} from '../../server/chain-gateway/address';
import type { ChainGatewayConfig, ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore } from '../../server/chain-gateway/deposits';
import { RiskError, type RiskScorer } from '../../server/chain-gateway/payout-checks';
import { addressTopic, TRANSFER_TOPIC, type ChainLog, type ChainReader, type LogFilter } from '../../server/chain-gateway/rpc';

// Address versions (owner decision of 16.12: a player whose deposit the owner froze gets a new deposit address). Version 0 is the address
// every account had before versions existed; a freeze on the current address moves the player to the next version in the same
// transaction; old addresses keep working for safety: transfers to them are found by a search and by the daily pass and credited when clean.

const FACTORY = '0xfac7000000000000000000000000000000000001';
const USDC = '0x0000000000000000000000000000000000c0ffee';
const CLEAN = '0x5e00000000000000000000000000000000000005';
const RISKY = '0x5e00000000000000000000000000000000000071';
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const hash = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const REASON = 'Отправитель связан с санкционным адресом';

/** Version 0 addresses computed by the code before address versions existed (commit 5cb532a1): they must never change. */
const PINNED: [factory: string, account: string, salt: string, address: string][] = [
  ['0xfac7000000000000000000000000000000000001', '00000000-0000-4000-8000-000000000001', '0xf6d775d9b1504d23c070eee686a28bd6b23f695eb7d5b49f9ebeb9897cf66808', '0x91f2e62150e821a712188FcEed6C023fdaBdCE1b'],
  ['0xfac7000000000000000000000000000000000001', '3f2b8c1e-9d4a-4f6b-8e2c-7a1d5b9c0e34', '0xd0fd64bc5a459e5ba6b68e5bb35420fbdad84cb65b7092098576571cb5163f7d', '0x0cc8a2650716e8424c7C6C89Dd6992dAD2019e2d'],
  ['0xfac7000000000000000000000000000000000001', 'b7e4a2d9-1c3f-4e8a-9b6d-2f5c8a1e7d40', '0xdf83982e7e6c0a156d4fecaa9f02708a790baab28dfe451e0ba8780efde9b609', '0x12D1D04A0Fe0da79074d0E9f68208ddd34ba8d64'],
  ['0xfac7000000000000000000000000000000000001', 'ffffffff-ffff-4fff-bfff-ffffffffffff', '0x4f9e9f7e0e65dd5fb95d115a410b23d3380dec5fd30cff998bb948cbeca0549d', '0x875c811334C1D1e9Ae928a588516D2FA418a6Deb'],
  // The factory of the Base Sepolia run (docs/crypto-gateway-base-sepolia.md).
  ['0x569177eee697727841e4e0ae7d0430d0352a6ae8', '00000000-0000-4000-8000-000000000001', '0xf6d775d9b1504d23c070eee686a28bd6b23f695eb7d5b49f9ebeb9897cf66808', '0xF36FA4C9A99A87A9A41e96409927Dd413F76F62F'],
  ['0x569177eee697727841e4e0ae7d0430d0352a6ae8', '3f2b8c1e-9d4a-4f6b-8e2c-7a1d5b9c0e34', '0xd0fd64bc5a459e5ba6b68e5bb35420fbdad84cb65b7092098576571cb5163f7d', '0x85eD1D9131f82e4A9418F2f1534a5f2Cf544500c'],
  ['0x569177eee697727841e4e0ae7d0430d0352a6ae8', 'b7e4a2d9-1c3f-4e8a-9b6d-2f5c8a1e7d40', '0xdf83982e7e6c0a156d4fecaa9f02708a790baab28dfe451e0ba8780efde9b609', '0xCb3dF4Be72E1e1c31fF29DdAA81444CD00B83a79'],
  ['0x569177eee697727841e4e0ae7d0430d0352a6ae8', 'ffffffff-ffff-4fff-bfff-ffffffffffff', '0x4f9e9f7e0e65dd5fb95d115a410b23d3380dec5fd30cff998bb948cbeca0549d', '0x325A0a3cF26eBb3d67BC6CBA549A103848397b27'],
];
const keccakHex = (text: string) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(text))).toString('hex');

/** In-memory finalized chain read by both fake providers. */
class FakeChain {
  finalized = 1000n; logs: ChainLog[] = []; private tx = 0;
  send(contract: string, to: string, raw: bigint, from: string) {
    this.finalized++;
    const log: ChainLog = { address: contract, topics: [TRANSFER_TOPIC, addressTopic(from), addressTopic(to)], data: '0x' + raw.toString(16).padStart(64, '0'),
      blockNumber: this.finalized, blockHash: hash(Number(this.finalized) + 0xb000), transactionHash: hash(++this.tx), logIndex: 3, removed: false };
    this.logs.push(log);
    return log;
  }
}
class FakeReader implements ChainReader {
  /** Recipients of every log query, to see what a search and the daily pass covered. */
  queried: string[][] = [];
  constructor(private source: FakeChain) {}
  async chainId() { return 84532; }
  async finalized() { return { number: this.source.finalized, hash: hash(Number(this.source.finalized) + 0xb000) }; }
  async transfers(f: LogFilter) {
    this.queried.push([...f.recipients]);
    const topics = f.recipients.map(addressTopic), contracts = f.contracts.map(c => c.toLowerCase());
    return this.source.logs.filter(l => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock && contracts.includes(l.address.toLowerCase())
      && topics.includes(l.topics[2])).map(l => ({ ...l, topics: [...l.topics] }));
  }
  async receipt(txHash: string, logIndex: number) {
    const logs = this.source.logs.filter(l => l.transactionHash === txHash).map(l => ({ ...l }));
    return logs.length ? { status: true, blockNumber: logs[0].blockNumber, blockHash: logs[0].blockHash, log: logs.find(l => l.logIndex === logIndex) ?? null } : null;
  }
}
/** MistTrack in memory: RISKY scores 71 (held for the owner at holdScore 71), every other sender 10. */
class FakeScorer implements RiskScorer {
  calls: string[] = []; fail?: string;
  async score(_network: ChainNetwork, _symbol: 'USDC' | 'USDT', address: string) {
    this.calls.push(address.toLowerCase());
    if (this.fail) throw new RiskError(this.fail);
    const score = address.toLowerCase() === RISKY ? 71 : 10;
    return { score, level: score >= 71 ? 'High' : 'Low' };
  }
}

function network(overrides: Partial<ChainNetwork> = {}): ChainNetwork {
  return { id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD' }],
    primaryRpc: 'https://a.example', secondaryRpc: 'https://b.example', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
    depositRisk: { mode: 'misttrack', holdScore: 71 }, ...overrides };
}

const databases: PostgresDatabase[] = [];
afterEach(async () => { for (const db of databases.splice(0)) { await db.dropSchema().catch(() => {}); await db.close(); } });

async function fixture() {
  const db = new PostgresDatabase(':memory:');
  databases.push(db);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  const nowpayments = new Proxy({}, { get() { return () => { throw new Error('must not call NOWPayments'); }; } }) as CryptoProvider;
  let clock = Date.UTC(2026, 11, 16, 12);
  const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, nowpayments, outbox.ready, () => clock, undefined,
    change => outbox.record(change), true);
  const chain = new FakeChain(), primary = new FakeReader(chain), secondary = new FakeReader(chain), scorer = new FakeScorer();
  const config: ChainGatewayConfig = { enabled: true, minDepositUnits: 1_000_000n, networks: [network()], mistTrackDailyRequests: 1_000_000 };
  const open = async (settings = config) => {
    const opened = new ChainDepositStore(wallet, settings, () => ({ primary, secondary }), () => clock, () => {});
    opened.useRiskScorer(scorer);
    await opened.ready;
    return opened;
  };
  const owner = randomUUID(), net = 'base-sepolia';
  const f = {
    db, wallet, chain, primary, secondary, scorer, config, owner, net, open, store: await open(),
    get now() { return clock; },
    advance(ms: number) { clock += ms; },
    /** A player who opened the cashier once: the first address (version 0) is written. */
    async player() { const id = randomUUID(); await f.store.snapshot(id); return id; },
    /** The player's addresses on the network, oldest first. */
    addresses: (id: string) => db.prepare('SELECT address,version,retired_at,retired_by FROM chain_addresses WHERE network=? AND account_id=? ORDER BY version').all(net, id),
    async current(id: string) { return String((await f.addresses(id)).find(r => r.retired_at === null)!.address); },
    /** A transfer to an address of the player; with press, the player presses «Я отправил перевод» a minute later and one step runs. */
    async send(to: string, raw: bigint, from: string, player?: string) {
      const log = chain.send(USDC, to, raw, from);
      clock += MINUTE + 1000;
      if (player) { await f.store.requestSearch(player, net); await f.store.poll(); }
      return `${net}:${log.transactionHash}:${log.logIndex}`;
    },
    check: (key: string) => db.prepare('SELECT * FROM chain_deposit_checks WHERE id=?').get(key),
    deposit: (key: string) => db.prepare('SELECT * FROM chain_deposits WHERE id=?').get(key),
    async balance(id: string) { return String((await db.prepare('SELECT balance_units FROM crypto_wallets WHERE account_id=?').get(id))?.balance_units ?? '0'); },
    decide: (action: 'credit' | 'freeze', key: string, playerId: string, commandId = randomUUID(), reason = REASON) =>
      f.store.decideDeposit(owner, action, { commandId, depositId: key, playerId, reason }),
    /** A deposit to the address, held for the owner by a risky sender (found by the player's search). */
    async held(player: string, to: string, raw: bigint) {
      const key = await f.send(to, raw, RISKY, player);
      assert.equal((await f.check(key))?.state, 'review', 'held for the owner');
      return key;
    },
  };
  return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function rejects(promise: Promise<unknown>, status: number, message?: RegExp) {
  await assert.rejects(promise, (error: Error & { status?: number }) => {
    assert.equal(error.status, status, error.message);
    if (message) assert.match(error.message, message);
    return true;
  });
}

test('version 0 is exactly the address every account had: pinned addresses, an independent hash for random accounts; later versions are new', () => {
  for (const [factory, account, salt, address] of PINNED) {
    assert.equal(depositSalt(account), salt);
    assert.equal(versionSalt(account, 0), salt);
    assert.equal(checksumAddress(depositAddressForVersion(factory, account, 0)), address);
    assert.equal(checksumAddress(depositAddressForAccount(factory, account)), address);
  }
  const seen = new Set<string>();
  for (let i = 0; i < 300; i++) {
    const account = randomUUID();
    // The first salt is the hash of the same text as before versions; a later one hashes another domain with the version.
    assert.equal(versionSalt(account, 0), keccakHex('royal-deposit:v1:' + account));
    assert.equal(depositAddressForVersion(FACTORY, account, 0), depositAddressForSalt(FACTORY, keccakHex('royal-deposit:v1:' + account)));
    for (const version of [1, 2, 7]) {
      const salt = versionSalt(account, version);
      assert.equal(salt, keccakHex(`royal-deposit:v2:${account}:${version}`));
      assert.ok(!salt.includes(account.replace(/-/g, '')), 'the salt does not show the account id');
      seen.add(depositAddressForVersion(FACTORY, account, version));
    }
    seen.add(depositAddressForVersion(FACTORY, account, 0));
  }
  assert.equal(seen.size, 300 * 4, 'every account and version has an address of its own');
  for (const bad of [-1, 1.5, 1_000_001, Number.NaN]) assert.throws(() => versionSalt(randomUUID(), bad), /Invalid address version/);
  assert.throws(() => versionSalt('not-an-account', 1), /Invalid account id/);
});

test('stored addresses survive the upgrade: migration v10 makes each one version 0 and current, the cashier shows the same address', async () => {
  const f = await fixture();
  // The database as it was before v10: one address per account and network, no version.
  await f.db.exec(`DROP INDEX chain_addresses_current;
    ALTER TABLE chain_addresses DROP CONSTRAINT chain_addresses_pkey,ADD CONSTRAINT chain_addresses_pkey PRIMARY KEY(network,account_id);
    ALTER TABLE chain_addresses DROP CONSTRAINT chain_addresses_retired,DROP COLUMN version,DROP COLUMN retired_at,DROP COLUMN retired_by;
    DELETE FROM _royal_migrations WHERE id='chain-gateway-addresses-v10'`);
  const accounts = PINNED.filter(([factory]) => factory === FACTORY).map(([, account]) => account);
  for (const account of accounts) {
    await f.db.prepare('INSERT INTO accounts(id) VALUES (?)').run(account);
    await f.db.prepare('INSERT INTO chain_addresses(network,account_id,address,created_at) VALUES (?,?,?,?)')
      .run(f.net, account, depositAddressForAccount(FACTORY, account), f.now - DAY);
  }
  f.store = await f.open();
  for (const [factory, account, , address] of PINNED) {
    if (factory !== FACTORY) continue;
    const snapshot = await f.store.snapshot(account);
    assert.deepEqual(snapshot.networks.map(n => [n.address, n.addressChangedAt]), [[address, null]]);
    assert.deepEqual((await f.addresses(account)).map(r => [checksumAddress(String(r.address)), Number(r.version), r.retired_at, r.retired_by]),
      [[address, 0, null, null]]);
  }
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_addresses').get())?.n), accounts.length, 'no address was added');
  const columns = (await f.db.prepare(`SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='chain_addresses'
    ORDER BY ordinal_position`).all()).map(r => String(r.column_name));
  assert.deepEqual(columns, ['network', 'account_id', 'address', 'created_at', 'version', 'retired_at', 'retired_by']);
});

test('a freeze on the current address gives the player a new one with the decision, once: a replay, two freezes at once, an old address and a credit rotate nothing more', async () => {
  const f = await fixture();
  const player = await f.player(), first = await f.current(player);
  assert.equal(first, depositAddressForAccount(FACTORY, player));
  const a = await f.held(player, first, 30_000_000n), b = await f.held(player, first, 20_000_000n);

  const command = randomUUID(), at = f.now;
  const [one, two] = await Promise.all([f.decide('freeze', a, player, command), f.decide('freeze', a, player, command)]);
  assert.deepEqual([one.state, two.state, [one.replayed, two.replayed].sort()], ['frozen', 'frozen', [false, true]], 'the same command twice at once: one freeze');
  const second = depositAddressForVersion(FACTORY, player, 1);
  assert.deepEqual((await f.addresses(player)).map(r => [r.address, Number(r.version), r.retired_at === null ? null : Number(r.retired_at), r.retired_by]),
    [[first, 0, at, a], [second, 1, null, null]], 'the first address is retired by this freeze, version 1 is current');
  assert.equal((await f.decide('freeze', a, player, command)).replayed, true);
  assert.equal((await f.addresses(player)).length, 2, 'a replayed command rotates nothing');

  // Freezing another deposit of the old address: no second rotation.
  await f.decide('freeze', b, player);
  assert.deepEqual((await f.addresses(player)).map(r => Number(r.version)), [0, 1]);
  assert.equal(await f.current(player), second);

  // A credit never rotates.
  const c = await f.held(player, second, 5_000_000n);
  await f.decide('credit', c, player);
  assert.equal(await f.balance(player), '5000000');
  assert.deepEqual((await f.addresses(player)).map(r => Number(r.version)), [0, 1]);

  // Two different freezes of deposits on the current address at the same moment: one rotation.
  const d = await f.held(player, second, 6_000_000n), e = await f.held(player, second, 7_000_000n);
  const results = await Promise.all([f.decide('freeze', d, player), f.decide('freeze', e, player)]);
  assert.deepEqual(results.map(r => [r.state, r.replayed]), [['frozen', false], ['frozen', false]]);
  const rows = await f.addresses(player);
  assert.deepEqual(rows.map(r => [Number(r.version), r.retired_at === null]), [[0, false], [1, false], [2, true]]);
  assert.ok([d, e].includes(String(rows[1].retired_by)), 'one of the two freezes retired the address');
  assert.equal(await f.current(player), depositAddressForVersion(FACTORY, player, 2));

  // The cashier shows only the current address and when it changed; the history keeps every deposit.
  const snapshot = await f.store.snapshot(player);
  assert.deepEqual(snapshot.networks.map(n => [n.address, n.addressChangedAt]), [[checksumAddress(depositAddressForVersion(FACTORY, player, 2)), Number(rows[1].retired_at)]]);
  assert.deepEqual(snapshot.deposits.map(r => [r.units, r.state]).sort(),
    [['20000000', 'frozen'], ['30000000', 'frozen'], ['5000000', 'credited'], ['6000000', 'frozen'], ['7000000', 'frozen']]);
});

test('the new address is written in the freeze transaction: when it cannot be written the freeze is rolled back too', async () => {
  const f = await fixture();
  const player = await f.player(), first = await f.current(player);
  const key = await f.held(player, first, 30_000_000n);
  await f.db.exec(`CREATE FUNCTION refuse_address() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no new address'; END $$;
    CREATE TRIGGER refuse_address BEFORE INSERT ON chain_addresses FOR EACH ROW EXECUTE FUNCTION refuse_address()`);
  await assert.rejects(f.decide('freeze', key, player), /no new address/);
  assert.deepEqual([(await f.check(key))?.state, (await f.check(key))?.decision], ['review', null], 'no freeze without the new address');
  assert.deepEqual((await f.addresses(player)).map(r => [Number(r.version), r.retired_at]), [[0, null]], 'the address is not retired either');
  await f.db.exec('DROP TRIGGER refuse_address ON chain_addresses');
  assert.equal((await f.decide('freeze', key, player)).state, 'frozen');
  assert.deepEqual((await f.addresses(player)).map(r => [Number(r.version), r.retired_at === null]), [[0, false], [1, true]]);
});

test('transfers to an old address are found by the player\'s search and by the daily pass, checked and credited when clean', async () => {
  const f = await fixture();
  const player = await f.player(), first = await f.current(player);
  const frozen = await f.held(player, first, 30_000_000n);
  await f.decide('freeze', frozen, player);
  const second = await f.current(player);
  assert.notEqual(second, first);

  // The search the player started before the freeze now covers the new address too.
  const toNew = await f.send(second, 4_000_000n, CLEAN, player);
  assert.equal((await f.deposit(toNew))?.state, 'credited');
  assert.equal(await f.balance(player), '4000000');

  // A new search keeps the current address, and still finds a clean transfer to the old one: it is checked and credited as usual.
  f.primary.queried = [];
  const toOld = await f.send(first, 7_000_000n, CLEAN, player);
  const watch = (await f.db.prepare("SELECT address FROM chain_watches WHERE account_id=? AND state='active'").get(player))!;
  assert.equal(watch.address, second, 'the search is for the address the cashier shows');
  assert.ok(f.primary.queried.some(list => list.includes(first) && list.includes(second)), 'one query covers both addresses of the player');
  assert.deepEqual([(await f.check(toOld))?.state, (await f.deposit(toOld))?.state, (await f.deposit(toOld))?.address], ['released', 'credited', first]);
  assert.equal(await f.balance(player), '11000000');

  // A risky transfer to the old address waits for the owner as any other.
  const risky = await f.held(player, first, 2_000_000n);
  assert.equal((await f.check(risky))?.address, first);

  // Without a press: the daily pass reads every address of every version. The player's searches are over.
  await f.db.prepare("UPDATE chain_watches SET state='done' WHERE account_id=?").run(player);
  const quiet = await f.send(first, 9_000_000n, CLEAN);
  const later = await f.send(second, 1_500_000n, CLEAN);
  await f.store.poll();
  assert.equal(await f.deposit(quiet), undefined, 'not found before the daily pass');
  f.advance(DAY);
  f.secondary.queried = [];
  await f.store.poll();
  assert.ok(f.secondary.queried.some(list => list.includes(first) && list.includes(second)));
  assert.deepEqual([(await f.deposit(quiet))?.state, (await f.deposit(later))?.state], ['credited', 'credited']);
  assert.equal(await f.balance(player), '21500000');

  // The history keeps the deposits of both addresses.
  const history = (await f.store.snapshot(player)).deposits.map(d => [d.units, d.state]).sort();
  assert.deepEqual(history, [['1500000', 'credited'], ['2000000', 'held'], ['30000000', 'frozen'], ['4000000', 'credited'], ['7000000', 'credited'], ['9000000', 'credited']]);
});

test('a freeze while the network is out of the settings retires the address; the cashier writes the next one when the network is back', async () => {
  const f = await fixture();
  const player = await f.player(), first = await f.current(player);
  const held = await f.held(player, first, 30_000_000n);
  // Another network only: the held deposit's network is gone from the settings, the owner can still freeze.
  const other = network({ id: 'polygon-amoy', name: 'Polygon Amoy', chainId: 80002 });
  f.store = await f.open({ ...f.config, networks: [other] });
  assert.equal((await f.decide('freeze', held, player)).state, 'frozen');
  assert.deepEqual((await f.addresses(player)).map(r => [Number(r.version), r.retired_by]), [[0, held]], 'retired, the next one is not derived without the factory');
  f.store = await f.open();
  const snapshot = await f.store.snapshot(player);
  const second = depositAddressForVersion(FACTORY, player, 1);
  assert.deepEqual(snapshot.networks.map(n => n.address), [checksumAddress(second)]);
  assert.deepEqual((await f.addresses(player)).map(r => [Number(r.version), r.retired_at === null]), [[0, false], [1, true]]);
  // The search running since the held deposit covers the new address too.
  const key = await f.send(second, 3_000_000n, CLEAN, player);
  assert.deepEqual([(await f.deposit(key))?.address, (await f.deposit(key))?.state], [second, 'credited']);
});

test('every stored version must be one the factory derives: an address it does not derive hides the network and stops searches', async () => {
  const f = await fixture();
  const player = await f.player();
  await f.db.prepare("UPDATE chain_addresses SET retired_at=?,retired_by=? WHERE account_id=?").run(f.now, `${f.net}:${hash(1)}:0`, player);
  // A later version written under another factory.
  await f.db.prepare('INSERT INTO chain_addresses(network,account_id,address,version,created_at) VALUES (?,?,?,1,?)')
    .run(f.net, player, depositAddressForVersion('0xfac7000000000000000000000000000000000002', player, 1), f.now);
  assert.deepEqual((await f.store.snapshot(player)).networks, []);
  await rejects(f.store.requestSearch(player, f.net), 503, /временно недоступен/);
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_addresses WHERE account_id=?').get(player))?.n), 2, 'nothing new is written');
});

test('the owner report: money credited on a frozen address is counted as never swept, a freeze tells if a sweep already moved it and when the address changed', async () => {
  const f = await fixture();
  const player = await f.player(), first = await f.current(player);
  const early = await f.send(first, 25_000_000n, CLEAN, player);
  const frozen = await f.held(player, first, 30_000_000n);
  const at = f.now;
  await f.decide('freeze', frozen, player);
  const late = await f.send(first, 12_000_000n, CLEAN, player);
  const pooled = await f.send(first, 400_000n, CLEAN, player);
  const old = await f.held(player, first, 3_000_000n);
  assert.deepEqual([(await f.deposit(early))?.state, (await f.deposit(late))?.state, (await f.deposit(pooled))?.state], ['credited', 'credited', 'below_minimum']);
  const risk = async () => (await f.store.status()).networks[0].risk!;
  const rows = async () => new Map((await f.store.status()).depositChecks!.map(r => [r.id, r]));
  assert.deepEqual((await risk()).stranded, { units: '37400000', addresses: 1 }, 'credited and pooled money on the frozen address');
  let checks = await rows();
  assert.deepEqual([checks.get(frozen)!.swept, checks.get(frozen)!.addressReplacedAt, checks.get(frozen)!.addressReplacedByThis], [false, at, true]);
  assert.deepEqual([checks.get(old)!.state, checks.get(old)!.addressReplacedAt, checks.get(old)!.addressReplacedByThis], ['review', at, false]);

  // A sweep had moved the first deposit before the freeze: it is in the casino wallet and no longer counts.
  const mark = async (key: string) => {
    const row = (await f.db.prepare('SELECT block_number,log_index FROM chain_deposit_checks WHERE id=? UNION ALL SELECT block_number,log_index FROM chain_deposits WHERE id=?').get(key, key))!;
    await f.db.prepare(`INSERT INTO chain_sweep_marks(network,token,address,account_id,swept_block,swept_log,updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT (network,token,address) DO UPDATE SET swept_block=excluded.swept_block,swept_log=excluded.swept_log`)
      .run(f.net, USDC, first, player, row.block_number, row.log_index, f.now);
  };
  await mark(early);
  assert.deepEqual((await risk()).stranded, { units: '12400000', addresses: 1 });
  // A sweep moved the frozen deposit itself before it was found: the freeze keeps nothing on the address, nothing is stranded.
  await mark(frozen);
  checks = await rows();
  assert.equal(checks.get(frozen)!.swept, true);
  assert.deepEqual((await risk()).stranded, { units: '0', addresses: 0 });
  // Credited money on an address with no frozen deposit is never counted.
  const other = await f.player();
  await f.send(await f.current(other), 8_000_000n, CLEAN, other);
  assert.deepEqual((await risk()).stranded, { units: '0', addresses: 0 });
});
