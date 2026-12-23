import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import { depositAddressForAccount } from '../../server/chain-gateway/address';
import { chainGatewayConfig, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore, FINALITY_ALERT_ATTEMPTS } from '../../server/chain-gateway/deposits';
import { addressTopic, ChainRpcError, TRANSFER_TOPIC, type ChainLog, type ChainReader, type LogFilter } from '../../server/chain-gateway/rpc';
import { chainAlertText, chainAttention, chainRollbackText } from '../../src/shared/chainGatewayAdmin';
import { EvmNode } from '../../scripts/crypto-gateway/evm-node';
import { paymentMethodsEnglish } from '../../src/i18n/paymentMethodsEn';
import { cashierEnglish } from '../../src/i18n/cashierEn';
import { chainCreditRules } from '../../src/shared/chainPayouts';

// Deposits credited at the safe block (owner decision of 17.12.2026): a fake chain with a safe and a final block, where a transaction can
// move to another block or leave the chain, read by two fake providers that can fail or lag behind. The ledger and the tables are real.

const FACTORY = '0xfac7000000000000000000000000000000000001';
const USDC = '0x0000000000000000000000000000000000c0ffee';
const SENDER = '0x5e00000000000000000000000000000000000005';
const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const hash = (n: number) => '0x' + n.toString(16).padStart(64, '0');

class FakeChain {
  final = 1000n; safe = 1100n; logs: ChainLog[] = []; private tx = 0; private forks = 0; private hashes = new Map<bigint, string>();
  blockHash(n: bigint) { return this.hashes.get(n) ?? hash(Number(n) + 0xb000); }
  send(contract: string, to: string, raw: bigint, block = this.safe) {
    const log: ChainLog = { address: contract, topics: [TRANSFER_TOPIC, addressTopic(SENDER), addressTopic(to)], data: '0x' + raw.toString(16).padStart(64, '0'),
      blockNumber: block, blockHash: this.blockHash(block), transactionHash: hash(++this.tx), logIndex: 3, removed: false };
    this.logs.push(log);
    return log;
  }
  /** A reorganisation: the transaction is included again in a new block `block`, its logs from `logIndex` on. */
  move(txHash: string, block: bigint, logIndex: number) {
    const fresh = hash(0xf00000 + ++this.forks);
    this.hashes.set(block, fresh);
    for (const l of this.logs) if (l.blockNumber === block) l.blockHash = fresh;
    let index = logIndex;
    for (const l of this.logs.filter(l => l.transactionHash === txHash).sort((a, b) => a.logIndex - b.logIndex)) {
      l.blockNumber = block; l.blockHash = fresh; l.logIndex = index++;
    }
  }
  /** A reorganisation dropped the transaction and it did not come back. */
  drop(txHash: string) { this.logs = this.logs.filter(l => l.transactionHash !== txHash); }
}

class FakeReader implements ChainReader {
  calls: string[] = []; safeLag = 0n; failFinalized = 0; failTransferReceipts = 0;
  /** Transactions this provider still shows where they were before a reorganisation. */
  stale = new Map<string, ChainLog[]>();
  constructor(private source: FakeChain) {}
  private view() { return [...this.source.logs.filter(l => !this.stale.has(l.transactionHash)), ...[...this.stale.values()].flat()]; }
  /** Keeps what the provider shows of the transaction now, whatever happens to it on the chain afterwards. */
  freeze(txHash: string) { this.stale.set(txHash, this.source.logs.filter(l => l.transactionHash === txHash).map(l => ({ ...l, topics: [...l.topics] }))); }
  async chainId() { this.calls.push('chainId'); return 84532; }
  async finalized() {
    this.calls.push('finalized');
    if (this.failFinalized > 0) { this.failFinalized--; throw new ChainRpcError('eth_getBlockByNumber failed: provider unreachable', 'transport'); }
    return { number: this.source.final, hash: this.source.blockHash(this.source.final) };
  }
  async safe() {
    this.calls.push('safe');
    const n = this.source.safe - this.safeLag;
    return { number: n, hash: this.source.blockHash(n) };
  }
  async transfers(f: LogFilter) {
    this.calls.push('transfers');
    const topics = f.recipients.map(addressTopic);
    return this.view().filter(l => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock && f.contracts.includes(l.address) && topics.includes(l.topics[2]))
      .map(l => ({ ...l, topics: [...l.topics] }));
  }
  async receipt(txHash: string, logIndex: number) {
    this.calls.push('receipt');
    const logs = this.view().filter(l => l.transactionHash === txHash).map(l => ({ ...l, topics: [...l.topics] }));
    return logs.length ? { status: true, blockNumber: logs[0].blockNumber, blockHash: logs[0].blockHash, log: logs.find(l => l.logIndex === logIndex) ?? null } : null;
  }
  async transferReceipt(txHash: string, contract: string, recipient: string) {
    this.calls.push('transferReceipt');
    if (this.failTransferReceipts > 0) {
      this.failTransferReceipts--;
      throw new ChainRpcError('eth_getTransactionReceipt failed: provider unreachable', 'transport');
    }
    const logs = this.view().filter(l => l.transactionHash === txHash);
    if (!logs.length) return null;
    return { status: true, blockNumber: logs[0].blockNumber, blockHash: logs[0].blockHash,
      logs: logs.filter(l => l.address === contract && l.topics[2] === addressTopic(recipient)).map(l => ({ ...l, topics: [...l.topics] })) };
  }
}

const network = (creditAt: 'safe' | 'finalized' | null): ChainNetwork => ({ id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: FACTORY,
  blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD' }],
  primaryRpc: 'https://a.example', secondaryRpc: 'https://b.example', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
  depositRisk: { mode: 'testnet-skip', holdScore: 71 }, ...(creditAt ? { creditAt } : {}) });

const databases: PostgresDatabase[] = [];
afterEach(async () => { for (const db of databases.splice(0)) { await db.dropSchema().catch(() => {}); await db.close(); } });

async function fixture(creditAt: 'safe' | 'finalized' | null = 'safe') {
  const db = new PostgresDatabase(':memory:');
  databases.push(db);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const player = randomUUID(), owner = randomUUID();
  await db.prepare('INSERT INTO accounts(id) VALUES (?),(?)').run(player, owner);
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  const nowpayments = new Proxy({}, { get() { return () => { throw new Error('must not call NOWPayments'); }; } }) as CryptoProvider;
  let clock = Date.UTC(2026, 11, 17, 12);
  const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, nowpayments, outbox.ready, () => clock, undefined,
    change => outbox.record(change), true);
  const chain = new FakeChain(), primary = new FakeReader(chain), secondary = new FakeReader(chain), messages: string[] = [];
  const open = async (c: ChainGatewayConfig) => {
    const opened = new ChainDepositStore(wallet, c, () => ({ primary, secondary }), () => clock, message => messages.push(message));
    await opened.ready;
    return opened;
  };
  const config = (credit: 'safe' | 'finalized' | null): ChainGatewayConfig => ({ enabled: true, minDepositUnits: 1_000_000n, networks: [network(credit)] });
  const f = {
    db, chain, primary, secondary, messages, player, owner, open, config,
    store: await open(config(creditAt)),
    advance(ms: number) { clock += ms; },
    get now() { return clock; },
    address: (id: string) => depositAddressForAccount(FACTORY, id),
    balance: async (id: string) => String((await db.prepare('SELECT balance_units FROM crypto_wallets WHERE account_id=?').get(id))?.balance_units ?? '0'),
    finality: (id: string) => db.prepare('SELECT * FROM chain_deposit_finality WHERE id=?').get(id),
    deposit: (id: string) => db.prepare('SELECT * FROM chain_deposits WHERE id=?').get(id),
    count: async (table: string) => Number((await db.prepare(`SELECT count(*) AS n FROM ${table}`).get())!.n),
    key: (log: ChainLog) => `base-sepolia:${log.transactionHash}:${log.logIndex}`,
    /** Alerts the store saved in its journal, with their parameters. */
    async alerts(code: string) {
      await f.store.flush();
      return (await db.prepare('SELECT * FROM chain_alerts WHERE code=? ORDER BY id').all(code)).map(r => JSON.parse(String(r.params)) as Record<string, string | number>);
    },
    /** Steps `ms` apart, `times` times. */
    async steps(times: number, ms = MINUTE) { for (let i = 0; i < times; i++) { f.advance(ms); await f.store.poll(); } },
  };
  return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const calls = (reader: FakeReader, name: string) => reader.calls.filter(c => c === name).length;

/** A transfer of `units` to the player in `block`, found by a press and credited at the safe block. */
async function credited(f: Fixture, units: bigint, block = 1050n) {
  const log = f.chain.send(USDC, f.address(f.player), units, block);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  return log;
}

test('a deposit is credited at the safe block of both providers, provisional until its block is final at both, and never twice', async () => {
  const f = await fixture();
  await f.store.poll(); // the first daily pass, before the player has an address
  const early = f.chain.send(USDC, f.address(f.player), 25_000_000n, 1050n);
  const later = f.chain.send(USDC, f.address(f.player), 5_000_000n, 1150n);
  f.secondary.safeLag = 60n;
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '0', 'the search reads up to the lower safe block of both providers (1040)');
  f.secondary.safeLag = 0n;
  f.advance(30_000); await f.store.poll();
  assert.equal(await f.balance(f.player), '25000000', 'credited at the safe block, before block 1050 is final (1000)');
  assert.ok(calls(f.primary, 'safe') > 0 && calls(f.secondary, 'safe') > 0, 'the search asks both providers for the safe block');
  let row = (await f.finality(f.key(early)))!;
  assert.deepEqual([row.state, Number(row.block_number), row.block_hash, Number(row.log_index), Number(row.units), row.account_id],
    ['provisional', 1050, early.blockHash, 3, 25_000_000, f.player]);
  assert.equal(await f.store.provisionalUnits(f.player), 25_000_000n);
  assert.equal((await f.store.snapshot(f.player)).deposits[0].state, 'credited', 'the player sees the deposit credited and can play at once');
  const view = (await f.store.status()).networks[0].finality!;
  assert.deepEqual([view.creditAt, view.provisional, view.units, view.rolledBack], ['safe', 1, '25000000', 0]);

  // The final block (1000) has not reached block 1050: nothing is asked about the transaction, the check waits about the time it needs.
  f.advance(30_000); await f.store.poll();
  assert.equal(calls(f.primary, 'transferReceipt') + calls(f.secondary, 'transferReceipt'), 0);
  row = (await f.finality(f.key(early)))!;
  assert.equal(Number(row.next_try_at), f.now + 100_000, '50 blocks of 2 seconds');

  f.chain.final = 1050n; f.chain.safe = 1160n;
  f.advance(100_000); await f.store.poll();
  row = (await f.finality(f.key(early)))!;
  assert.deepEqual([row.state, Number(row.final_at), Number(row.moves)], ['final', f.now, 0], 'both providers show it in a final block');
  assert.equal(await f.balance(f.player), '30000000', 'the later transfer reached the safe block and is credited, still provisional');
  assert.equal((await f.finality(f.key(later)))!.state, 'provisional');
  assert.equal(await f.store.provisionalUnits(f.player), 5_000_000n);

  // The daily pass reads only final blocks; it finds both transfers again and credits neither a second time.
  f.chain.final = 1200n;
  await f.steps(1, DAY);
  await f.steps(3);
  assert.equal(await f.balance(f.player), '30000000');
  assert.equal(await f.count('chain_deposits'), 2);
  assert.equal(await f.count('chain_pending'), 0);
  assert.equal((await f.finality(f.key(later)))!.state, 'final');
  assert.equal(await f.store.provisionalUnits(f.player), 0n);
  const audit = await f.db.prepare("SELECT count(*) AS n FROM crypto_operations WHERE account_id=? AND state='finished'").get(f.player);
  assert.equal(Number(audit!.n), 2, 'one ledger operation per deposit');
});

test('a transaction included again in another block is the same deposit: final at its new place, never credited twice', async () => {
  const f = await fixture();
  await f.store.poll();
  const sent = await credited(f, 25_000_000n);
  const id = f.key(sent);
  assert.equal(await f.balance(f.player), '25000000');
  f.chain.move(sent.transactionHash, 1070n, 5);
  const moved = f.chain.logs.find(l => l.transactionHash === sent.transactionHash)!;
  // The daily pass finds the transfer at its new place before the finality check has moved the record: the same deposit, not a new one.
  f.chain.final = 1080n; f.chain.safe = 1180n;
  const confirmations = calls(f.primary, 'receipt');
  await f.steps(1, DAY);
  assert.equal(calls(f.primary, 'receipt'), confirmations + 1, 'the daily pass found the transfer at its new place and the primary confirmed it');
  assert.equal(await f.balance(f.player), '25000000');
  assert.equal(await f.count('chain_deposits'), 1);
  assert.equal(await f.count('chain_pending'), 0);
  const row = (await f.finality(id))!;
  assert.deepEqual([row.state, Number(row.block_number), row.block_hash, Number(row.log_index), Number(row.moves)], ['final', 1070, moved.blockHash, 5, 1]);
  const deposit = (await f.deposit(id))!;
  assert.deepEqual([deposit.id, Number(deposit.block_number), deposit.block_hash, Number(deposit.log_index), deposit.state],
    [id, 1070, moved.blockHash, 5, 'credited'], 'the record keeps its id and follows the transfer');
  // Found once more at the new place, by a search and by the next daily pass: known by its current place.
  await f.steps(1, DAY);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.steps(2);
  assert.equal(await f.balance(f.player), '25000000');
  assert.equal(await f.count('chain_deposits'), 1);
});

test('a transfer the other provider has in another block waits at the new place and is credited once, there', async () => {
  const f = await fixture();
  await f.store.poll();
  const sent = f.chain.send(USDC, f.address(f.player), 25_000_000n, 1050n);
  f.primary.freeze(sent.transactionHash);
  f.chain.move(sent.transactionHash, 1060n, 4);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '0', 'the providers disagree on the block');
  const queued = await f.db.prepare('SELECT id,confirm_with,attempts FROM chain_pending').all();
  assert.deepEqual(queued.map(r => [r.id, r.confirm_with, Number(r.attempts)]), [[`base-sepolia:${sent.transactionHash}:4`, 'primary', 1]],
    'it waits where the confirming provider has it, for the provider that found it');
  assert.equal((await f.db.prepare('SELECT halted_reason FROM chain_networks').get())!.halted_reason, null, 'a moved transaction does not halt the network');
  f.primary.stale.clear();
  await f.steps(2, 2 * MINUTE);
  assert.equal(await f.balance(f.player), '25000000');
  const deposits = await f.db.prepare('SELECT id FROM chain_deposits').all();
  assert.deepEqual(deposits.map(r => r.id), [`base-sepolia:${sent.transactionHash}:4`]);
  assert.equal((await f.finality(`base-sepolia:${sent.transactionHash}:4`))!.state, 'provisional');
});

test('with the automatic write-off switched off the alert of a rollback says that only the owner writes it off', async () => {
  const f = await fixture(); f.store.config.autoWriteOff = false;
  await f.store.poll();
  const big = await credited(f, 25_000_000n);
  f.chain.drop(big.transactionHash); f.chain.final = 1500n; f.chain.safe = 1600n;
  await f.steps(3);
  assert.equal((await f.finality(f.key(big)))!.state, 'rolled_back');
  const [alert] = await f.alerts('deposit-rollback'); assert.deepEqual([alert.credited, alert.auto], [1, undefined]);
  const text = chainAlertText({ id: 1, day: '2026-12-17', network: 'base-sepolia', key: 'k', code: 'deposit-rollback', params: alert, firstAt: 0, lastAt: 0, repeats: 1 },
    'Base Sepolia', units => (Number(units) / 1e6).toFixed(2));
  assert.match(text.advice, /Сервис ничего не списывает сам.+«Списать и закрыть»/);
  const status = await f.store.status(); assert.deepEqual([status.autoWriteOff, status.rollbacks![0].autoAt], [false, undefined]);
});

test('a credited deposit that leaves the chain is rolled back for the owner: an alert and a review, never a debit', async () => {
  const f = await fixture();
  await f.store.poll();
  const big = await credited(f, 25_000_000n);
  // A small transfer after it waits in the pool for the next one.
  f.chain.safe = 1110n;
  const small = f.chain.send(USDC, f.address(f.player), 500_000n, 1105n);
  f.advance(MINUTE);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '25000000');
  assert.equal((await f.deposit(f.key(small)))!.state, 'below_minimum', 'the small transfer is pooled');
  f.chain.drop(big.transactionHash); f.chain.drop(small.transactionHash);
  // Both providers no longer show the transfers, but the final block has not passed them by ten minutes of blocks (300): they may come back.
  f.chain.final = 1100n;
  await f.steps(3, 2 * MINUTE);
  let row = (await f.finality(f.key(big)))!;
  assert.deepEqual([row.state, Number(row.misses)], ['provisional', 0]);
  f.chain.final = 1500n; f.chain.safe = 1600n;
  await f.steps(2);
  row = (await f.finality(f.key(big)))!;
  assert.deepEqual([row.state, Number(row.misses)], ['provisional', 2], 'two checks in a row without the transfer');
  await f.steps(1);
  row = (await f.finality(f.key(big)))!;
  assert.deepEqual([row.state, Number(row.rolled_back_at)], ['rolled_back', f.now]);
  assert.equal((await f.finality(f.key(small)))!.state, 'rolled_back');
  assert.equal((await f.deposit(f.key(big)))!.state, 'credited', 'the credited record stays');
  assert.equal((await f.deposit(f.key(small)))!.state, 'review', 'the pooled transfer leaves the pool for the owner');
  assert.equal(await f.balance(f.player), '25000000', 'nothing is debited');
  assert.equal(await f.store.provisionalUnits(f.player), 25_000_000n, 'the credited money keeps payouts waiting');
  const alerts = await f.alerts('deposit-rollback');
  // The credited one is written off by itself later (src/shared/chainWriteOff.ts), the other one has nothing to write off.
  assert.deepEqual(alerts.map(a => [a.deposit, a.credited, a.units, a.block, a.auto]).sort(),
    [[f.key(big), 1, '25000000', '1050', 1], [f.key(small), 0, '500000', '1105', undefined]].sort());
  const text = chainAlertText({ id: 1, day: '2026-12-17', network: 'base-sepolia', key: 'k', code: 'deposit-rollback', params: alerts.find(a => a.credited === 1)!,
    firstAt: 0, lastAt: 0, repeats: 1 }, 'Base Sepolia', units => (Number(units) / 1e6).toFixed(2));
  assert.match(text.advice, /Через 30 минут сервис спишет пополнение и выигрыш на нём сам/); assert.doesNotMatch(text.advice, /ничего не списывает сам/);
  const status = await f.store.status();
  assert.equal(status.rollbackTotal, 2);
  assert.deepEqual(status.rollbacks!.map(r => [r.id, r.state, r.deposit, r.units, r.block]).sort(),
    [[f.key(big), 'rolled_back', 'credited', '25000000', 1050], [f.key(small), 'rolled_back', 'review', '500000', 1105]].sort());
  assert.equal(status.networks[0].finality!.rolledBack, 2);
  assert.ok(chainAttention(status, f.now).some(i => i.level === 'critical' && /пропали из сети после отката блока: 2/.test(i.text)));
  // A later transfer is credited alone: the rolled back one is no longer in the pool.
  await f.steps(1, 31 * MINUTE);
  f.chain.safe = 1700n;
  f.chain.send(USDC, f.address(f.player), 2_000_000n, 1650n);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.steps(1);
  assert.equal(await f.balance(f.player), '27000000');

  // The owner checks the transaction in a block explorer and closes the rollback; it moves no money and repeats as done.
  const command = { commandId: randomUUID(), depositId: f.key(big), playerId: f.player, reason: 'Транзакции нет в обозревателе, списано корректировкой' };
  await assert.rejects(f.store.resolveRollback(f.owner, { ...command, reason: 'ок' }), (e: Error & { status?: number }) => e.status === 400);
  await assert.rejects(f.store.resolveRollback(f.owner, { ...command, playerId: f.owner }), (e: Error & { status?: number }) => e.status === 404);
  assert.deepEqual(await f.store.resolveRollback(f.owner, command), { id: f.key(big), state: 'resolved', replayed: false });
  assert.deepEqual(await f.store.resolveRollback(f.owner, command), { id: f.key(big), state: 'resolved', replayed: true });
  await assert.rejects(f.store.resolveRollback(f.owner, { ...command, reason: 'Другая причина разбора' }),
    (e: Error & { status?: number }) => e.status === 409 && /другими параметрами/.test(e.message));
  await assert.rejects(f.store.resolveRollback(f.owner, { ...command, commandId: randomUUID() }),
    (e: Error & { status?: number }) => e.status === 409 && /не ждёт разбора отката/.test(e.message) && !e.message.includes('\u2014'));
  assert.equal(await f.store.provisionalUnits(f.player), 2_000_000n, 'only the provisional later transfer is left');
  assert.equal(await f.balance(f.player), '27000000');
  const closed = (await f.finality(f.key(big)))!;
  assert.deepEqual([closed.state, closed.resolved_by, closed.resolve_reason], ['resolved', f.owner, command.reason]);
  assert.equal((await f.store.status()).rollbackTotal, 1, 'the small one still waits for the owner');
});

test('a provider error or two providers that disagree are never taken as a rollback', async () => {
  const f = await fixture();
  await f.store.poll();
  const sent = await credited(f, 25_000_000n);
  const id = f.key(sent);
  f.secondary.freeze(sent.transactionHash);
  f.chain.drop(sent.transactionHash);
  f.chain.final = 1400n; f.chain.safe = 1500n;
  // The finalized block cannot be read: no check at all.
  f.primary.failFinalized = 2;
  await f.steps(1);
  assert.equal(calls(f.primary, 'transferReceipt'), 0);
  // The primary no longer shows the transfer, the secondary still does: unclear, never a miss.
  await f.steps(4, 10 * MINUTE);
  let row = (await f.finality(id))!;
  assert.deepEqual([row.state, Number(row.misses), row.error], ['provisional', 0, 'disagree']);
  assert.ok(Number(row.attempts) >= 3);
  // Both agree it is gone: two misses; then a provider error resets them.
  f.secondary.stale.clear();
  await f.steps(2, 10 * MINUTE);
  assert.equal(Number((await f.finality(id))!.misses), 2);
  f.primary.failTransferReceipts = 1_000_000;
  for (let i = 0; i < FINALITY_ALERT_ATTEMPTS + 2; i++) await f.steps(1, 10 * MINUTE);
  row = (await f.finality(id))!;
  assert.deepEqual([row.state, Number(row.misses), row.error], ['provisional', 0, 'provider']);
  assert.ok(Number(row.attempts) >= FINALITY_ALERT_ATTEMPTS);
  const unclear = await f.alerts('deposit-finality');
  assert.ok(unclear.some(a => a.deposit === id && a.cause === 'provider'), 'the owner hears of a check without a clear answer');
  assert.equal((await f.alerts('deposit-rollback')).length, 0);
  assert.equal(await f.balance(f.player), '25000000');
  assert.equal((await f.store.status()).networks[0].finality!.stuck, 1);
  // Clear answers again: three misses in a row roll it back.
  f.primary.failTransferReceipts = 0;
  await f.steps(1, 10 * MINUTE);
  await f.steps(2);
  assert.equal((await f.finality(id))!.state, 'rolled_back');
  assert.equal(await f.balance(f.player), '25000000');
});

test('a network that credits at the final block works as before: no safe block, no provisional deposits', async () => {
  for (const creditAt of [null, 'finalized'] as const) {
    const f = await fixture(creditAt);
    await f.store.poll();
    const sent = f.chain.send(USDC, f.address(f.player), 25_000_000n, 1050n);
    await f.store.requestSearch(f.player, 'base-sepolia');
    await f.store.poll();
    assert.equal(await f.balance(f.player), '0', 'block 1050 is safe but not final');
    f.chain.final = 1060n;
    await f.steps(1, 30_000);
    assert.equal(await f.balance(f.player), '25000000');
    assert.equal(calls(f.primary, 'safe') + calls(f.secondary, 'safe') + calls(f.primary, 'transferReceipt'), 0);
    assert.equal(await f.count('chain_deposit_finality'), 0);
    assert.equal(await f.store.provisionalUnits(f.player), 0n);
    assert.equal((await f.store.status()).networks[0].finality, undefined);
    assert.equal((await f.deposit(f.key(sent)))!.state, 'credited');
  }
});

test('migration v12 applies on a database of the previous release and keeps its deposits final', async () => {
  const f = await fixture(null);
  await f.store.poll();
  const old = f.chain.send(USDC, f.address(f.player), 25_000_000n, 990n);
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '25000000');
  // The schema of the previous release: migrations v1 to v11, no finality table.
  await f.store.flush();
  await f.db.exec('DROP TABLE chain_deposit_finality; ALTER TABLE chain_networks DROP COLUMN final_block');
  await f.db.prepare("DELETE FROM _royal_migrations WHERE id='chain-gateway-finality-v12'").run();
  assert.equal(await f.db.prepare("SELECT 1 FROM _royal_migrations WHERE id='chain-gateway-holds-v11'").get() !== undefined, true);
  f.store = await f.open(f.config('safe'));
  assert.equal(await f.count('chain_deposit_finality'), 0, 'a deposit of the previous release has no row: it is final');
  assert.equal(await f.store.provisionalUnits(f.player), 0n);
  assert.equal(Number((await f.db.prepare("SELECT count(*) AS n FROM _royal_migrations WHERE id='chain-gateway-finality-v12'").get())!.n), 1);
  // Opened once more: the applied migration is checked and left as it is.
  f.store = await f.open(f.config('safe'));
  // The old deposit is found again by the daily pass and stays credited once; a new one is provisional.
  f.chain.final = 1080n;
  await f.steps(1, DAY);
  const fresh = f.chain.send(USDC, f.address(f.player), 5_000_000n, 1150n);
  f.chain.safe = 1160n;
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.steps(1);
  assert.equal(await f.balance(f.player), '30000000');
  assert.equal((await f.finality(f.key(old))), undefined);
  assert.equal((await f.finality(f.key(fresh)))!.state, 'provisional');
});

test('a final head that cannot be read skips the finality check of that round, never a search at the safe block', async () => {
  const f = await fixture();
  await f.store.poll();
  const first = await credited(f, 25_000_000n);
  f.chain.final = 1080n;
  f.advance(10 * MINUTE);
  // The finality check of the first deposit is due; a second transfer arrives and the player asks for a search.
  f.chain.safe = 1160n;
  const second = f.chain.send(USDC, f.address(f.player), 5_000_000n, 1150n);
  await f.store.requestSearch(f.player, 'base-sepolia');
  f.primary.failFinalized = 1;
  const asked = calls(f.primary, 'transferReceipt') + calls(f.secondary, 'transferReceipt');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '30000000', 'the search read up to the safe block and credited the second transfer');
  assert.equal((await f.finality(f.key(second)))!.state, 'provisional');
  assert.equal(calls(f.primary, 'transferReceipt') + calls(f.secondary, 'transferReceipt'), asked, 'no finality check without the final head');
  assert.equal((await f.finality(f.key(first)))!.state, 'provisional');
  assert.ok((await f.alerts('deposit-finality')).some(a => /provider unreachable/.test(String(a.detail))), 'the owner hears of the failing head');
  // The next round after the pause reads the final head again and checks the first deposit.
  await f.steps(2, MINUTE);
  assert.equal((await f.finality(f.key(first)))!.state, 'final');
  assert.equal(await f.balance(f.player), '30000000');
});

test('a transfer found at the safe block and confirmed after the network switched to the final block is provisional too', async () => {
  const f = await fixture();
  await f.store.poll();
  const sent = f.chain.send(USDC, f.address(f.player), 25_000_000n, 1050n);
  // The confirming provider has no receipt yet: the transfer waits in the queue.
  let hold = true;
  for (const reader of [f.primary, f.secondary]) {
    const receipt = reader.receipt.bind(reader);
    reader.receipt = async (tx, index) => hold ? null : receipt(tx, index);
  }
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.count('chain_pending'), 1);
  // The owner switches the network to the final block while block 1050 is not final yet (1000).
  f.store = await f.open(f.config('finalized'));
  hold = false;
  await f.steps(3, 10 * MINUTE);
  assert.equal(await f.balance(f.player), '25000000');
  assert.equal((await f.finality(f.key(sent)))?.state, 'provisional', 'its block is above the last final head');
  assert.equal(await f.store.provisionalUnits(f.player), 25_000_000n);
  f.chain.final = 1060n;
  await f.steps(2, 10 * MINUTE);
  assert.equal((await f.finality(f.key(sent)))!.state, 'final');
  assert.equal(await f.store.provisionalUnits(f.player), 0n);
});

test('two equal transfers of one transaction, the first confirmed late, are both credited once, each at its own place', async () => {
  const f = await fixture();
  await f.store.poll();
  const first = f.chain.send(USDC, f.address(f.player), 5_000_000n, 1050n);
  const second: ChainLog = { ...first, topics: [...first.topics], logIndex: 4 };
  f.chain.logs.push(second);
  // The confirming provider does not answer for the first transfer yet.
  let hold = true;
  for (const reader of [f.primary, f.secondary]) {
    const receipt = reader.receipt.bind(reader);
    reader.receipt = async (tx, index) => hold && index === 3 ? null : receipt(tx, index);
  }
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(await f.balance(f.player), '5000000', 'only the second one is confirmed');
  // The second one becomes final in the same block: it keeps its own place, the first one stays free.
  f.chain.final = 1060n;
  await f.steps(2, 2 * MINUTE);
  const row = (await f.finality(f.key(second)))!;
  assert.deepEqual([row.state, Number(row.log_index), Number(row.moves)], ['final', 4, 0]);
  hold = false;
  await f.steps(3, 10 * MINUTE);
  assert.equal(await f.balance(f.player), '10000000');
  assert.equal(await f.count('chain_deposits'), 2);
  assert.equal(await f.count('chain_pending'), 0);
  assert.deepEqual([(await f.deposit(f.key(first)))!.state, (await f.deposit(f.key(second)))!.state], ['credited', 'credited']);
  // Found again by the daily pass: known by both places, credited no more.
  f.chain.final = 1200n;
  await f.steps(1, DAY);
  await f.steps(2);
  assert.equal(await f.balance(f.player), '10000000');
  assert.equal(await f.count('chain_deposits'), 2);
});

test('a held deposit whose transfer rolls back while its credit starts is never credited: the owner reviews it', async () => {
  const f = await fixture();
  await f.store.poll();
  const checked: ChainNetwork = { ...network('safe'), depositRisk: { mode: 'misttrack', holdScore: 71 } };
  f.store = await f.open({ enabled: true, minDepositUnits: 1_000_000n, mistTrackDailyRequests: 1000, networks: [checked] });
  f.store.useRiskScorer({ score: async () => ({ score: 10, level: 'Low' }) } as unknown as Parameters<ChainDepositStore['useRiskScorer']>[0]);
  const sent = f.chain.send(USDC, f.address(f.player), 25_000_000n, 1050n), id = f.key(sent);
  // Between the last look under the ledger lock and the credit itself, the finality check rolls the transfer back.
  const wallet = (f.store as unknown as { wallet: CryptoStore }).wallet, credit = wallet.creditChainDeposit.bind(wallet);
  let raced = 0;
  wallet.creditChainDeposit = (async (...args: Parameters<CryptoStore['creditChainDeposit']>) => {
    if (!raced++) await (f.store as unknown as { rollBack: (...a: unknown[]) => Promise<void> }).rollBack(checked, await f.finality(id), 3, f.now);
    return credit(...args);
  }) as CryptoStore['creditChainDeposit'];
  await f.store.requestSearch(f.player, 'base-sepolia');
  await f.store.poll();
  assert.equal(raced, 1, 'the check passed and the credit started');
  assert.equal(await f.balance(f.player), '0', 'nothing is credited');
  assert.equal((await f.deposit(id))!.state, 'review');
  assert.equal((await f.finality(id))!.state, 'rolled_back');
  assert.ok((await f.alerts('review')).some(a => a.deposit === id && a.cause === 'rollback'));
  assert.equal(await f.store.provisionalUnits(f.player), 0n);
});

test('a credited deposit still provisional on a network no longer in the settings waits for the owner, who closes it', async () => {
  const f = await fixture();
  await f.store.poll();
  const sent = await credited(f, 25_000_000n), id = f.key(sent);
  const command = { commandId: randomUUID(), depositId: id, playerId: f.player, reason: 'Перевод в окончательном блоке, проверено в обозревателе' };
  // While the network is in the settings, its provisional deposits close by themselves, never by the owner.
  await assert.rejects(f.store.resolveRollback(f.owner, command), (e: Error & { status?: number }) => e.status === 409 && /закроется само/.test(e.message));
  assert.equal((await f.store.status()).outsideTotal, 0);
  // The network leaves the settings: nobody checks the deposit any more, and the money would hold the player's payouts for good.
  f.store = await f.open({ enabled: true, minDepositUnits: 1_000_000n, networks: [{ ...network('safe'), id: 'base', name: 'Base' }] });
  await f.steps(3, DAY);
  assert.equal((await f.finality(id))!.state, 'provisional');
  assert.equal(await f.store.provisionalUnits(f.player), 25_000_000n);
  const status = await f.store.status();
  assert.equal(status.outsideTotal, 1);
  const listed = status.rollbacks!.find(r => r.id === id)!;
  assert.deepEqual([listed.state, listed.cause, listed.deposit, listed.rolledBackAt, listed.units], ['provisional', 'settings', 'credited', null, '25000000']);
  assert.match(chainRollbackText(listed), /больше нет в настройках шлюза/);
  assert.ok(chainAttention(status, f.now).some(i => /сетей вне настроек шлюза не станут окончательными сами: 1/.test(i.text)));
  // The same command as a rollback: password, reason, audit and idempotency of the cabinet; no money moves.
  assert.deepEqual(await f.store.resolveRollback(f.owner, command), { id, state: 'resolved', replayed: false });
  assert.deepEqual(await f.store.resolveRollback(f.owner, command), { id, state: 'resolved', replayed: true });
  const closed = (await f.finality(id))!;
  assert.deepEqual([closed.state, closed.rolled_back_at, closed.resolved_by, closed.resolve_reason], ['resolved', null, f.owner, command.reason]);
  assert.equal(await f.store.provisionalUnits(f.player), 0n);
  assert.equal(await f.balance(f.player), '25000000');
  const after = await f.store.status();
  assert.equal(after.outsideTotal, 0);
  assert.deepEqual(after.rollbacks!.map(r => [r.id, r.state, r.cause]), [[id, 'resolved', 'settings']]);
  // A gateway switched off lists no network: it closes nothing.
  f.store = await f.open({ enabled: false, minDepositUnits: 1_000_000n, networks: [] });
  assert.equal((await f.store.status()).outsideTotal ?? 0, 0);
});

test('a NOWPayments withdrawal never takes money of a deposit that is not final: refused, nothing reserved', async () => {
  const f = await fixture();
  await f.store.poll();
  const sent = await credited(f, 25_000_000n);
  // NOWPayments in memory on the same database: a quote and a payout of USDT on Tron.
  let payout: Record<string, string> = {};
  const provider = {
    currencies: async () => [{ code: 'usdttrc20', name: 'USDT', network: 'trx', memo: false }],
    estimate: async (_from: string, _to: string, value: string) => value, minimum: async () => '0.001', fee: async () => '1',
    validateAddress: async () => {}, balance: async () => ({ usdttrc20: { amount: '1000' } }),
    createPayout: async (id: string, currency: string, address: string, memo: string, value: string) => {
      payout = { id: '301', batch_withdrawal_id: '401', unique_external_id: id, currency, address, extra_id: memo, amount: value, status: 'WAITING', hash: 'abcd' };
      return { id: '401', withdrawals: [payout] };
    },
    payout: async () => payout, verify: async () => {},
  } as unknown as CryptoProvider;
  const legacy = new CryptoStore(f.db, { ...cryptoConfig({}), enabled: true, withdrawals: true, games: true, ipnSecret: 'testing-ipn-secret-123456' }, provider,
    undefined, () => f.now, undefined, undefined, true);
  await legacy.ready;
  const withdraw = async (units: string) => {
    const quote = await legacy.quote(f.player, { id: randomUUID(), amountUnits: units, currency: 'usdttrc20', address: 'T' + 'B'.repeat(33), memo: '' });
    return legacy.withdraw(f.player, { id: randomUUID(), quoteId: quote.id });
  };
  const operations = async () => Number((await f.db.prepare("SELECT count(*) AS n FROM crypto_operations WHERE kind='withdrawal'").get())!.n);
  // 25 credited at the safe block, not final: a withdrawal of 10 would leave 15, less than the 25 not final.
  await assert.rejects(withdraw('10000000'), (e: Error & { status?: number }) => e.status === 409
    && e.message === 'Вывод ждёт окончательного подтверждения недавнего пополнения. Попробуй через полчаса.');
  assert.equal(await operations(), 0, 'refused, never queued');
  assert.ok(!/[а-яё\u2014]/i.test(paymentMethodsEnglish['Вывод ждёт окончательного подтверждения недавнего пополнения. Попробуй через полчаса.'] ?? 'я'));
  const wallet = (await f.db.prepare('SELECT balance_units,reserved_units FROM crypto_wallets WHERE account_id=?').get(f.player))!;
  assert.deepEqual([String(wallet.balance_units), String(wallet.reserved_units)], ['25000000', '0'], 'the reserve is undone with the refusal');
  // Once the deposit is final, the same withdrawal goes.
  await f.db.prepare("UPDATE chain_deposit_finality SET state='final',final_at=? WHERE id=?").run(f.now, f.key(sent));
  await withdraw('10000000');
  assert.equal(await operations(), 1);
  assert.deepEqual(await legacy.audit(), { ok: true, mismatches: 0 });
});

test('the cashier states each network its own crediting time: on a network that credits at the safe block a fresh deposit may hold a withdrawal', async () => {
  const f = await fixture();
  assert.equal((await f.store.snapshot(f.player)).networks[0].creditAt, 'safe');
  for (const credit of ['finalized', null] as const) {
    f.store = await f.open(f.config(credit));
    assert.equal((await f.store.snapshot(f.player)).networks[0].creditAt, 'finalized');
  }
  const safe = chainCreditRules('safe'), final = chainCreditRules('finalized');
  assert.deepEqual(chainCreditRules(undefined), final, 'a snapshot of an older payment service: the final block');
  assert.deepEqual(final, ['Зачисление идёт после окончательного подтверждения в сети, обычно от нескольких минут до часа.']);
  assert.equal(safe.length, 2);
  assert.match(safe[1], /^Вывод денег только что зачисленного пополнения может подождать его окончательного подтверждения, примерно до получаса\.$/);
  for (const line of [...safe, ...final]) assert.ok(cashierEnglish[line] && !/[а-яё\u2014]/i.test(cashierEnglish[line]), line);
});

test('creditAt: absent means the final block, safe only on Base, the local chain and Base Sepolia, anything else stops the start', () => {
  const ENV = { CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/cfg.json',
    ...Object.fromEntries(['BASE_SEPOLIA', 'BASE', 'LOCAL', 'POLYGON_AMOY'].flatMap(id => [
      ['CHAIN_GATEWAY_RPC_' + id + '_PRIMARY', 'https://one.example/' + id], ['CHAIN_GATEWAY_RPC_' + id + '_SECONDARY', 'https://two.example/' + id]])) };
  const load = (extra: Record<string, unknown>, id = 'base-sepolia', chainId = 84532) => chainGatewayConfig(ENV, () => JSON.stringify({ mistTrackDailyRequests: 5000,
    networks: [{ id, name: 'Test', chainId, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
      tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6 }], dailyRequestBudget: { primary: 100000, secondary: 100000 },
      depositRisk: { mode: chainId === 8453 ? 'misttrack' : 'testnet-skip', holdScore: 71 }, ...extra }] })).networks[0];
  assert.equal('creditAt' in load({}), false, 'a settings file of the previous release keeps crediting at the final block');
  assert.equal(load({ creditAt: 'safe' }).creditAt, 'safe');
  assert.equal(load({ creditAt: 'finalized' }).creditAt, 'finalized');
  assert.equal(load({ creditAt: 'safe' }, 'base', 8453).creditAt, 'safe');
  assert.equal(load({ creditAt: 'safe' }, 'local', 84532).creditAt, 'safe');
  for (const value of ['latest', 'SAFE', true, 1, null]) {
    assert.throws(() => load({ creditAt: value }), /^Error: Invalid creditAt for base-sepolia: give "safe" or "finalized"$/, String(value));
  }
  assert.throws(() => load({ creditAt: 'safe' }, 'polygon-amoy', 80002), /^Error: creditAt safe for polygon-amoy is allowed only on base, base-sepolia and local$/);
  assert.equal(load({ creditAt: 'finalized' }, 'polygon-amoy', 80002).creditAt, 'finalized');
});

test('the local chain of the demo answers a safe block between the final and the newest one', async () => {
  const node = await EvmNode.blank(84532, { funded: [] });
  node.head = 20n; node.final = 10n;
  const number = async (tag: string) => BigInt((await node.rpc('eth_getBlockByNumber', [tag, false]) as { number: string }).number);
  assert.equal(await number('safe'), 10n, 'without a safe block it answers the final one, as before');
  node.safe = 15n;
  assert.deepEqual([await number('safe'), await number('finalized'), await number('latest')], [15n, 10n, 20n]);
  node.safe = 5n;
  assert.equal(await number('safe'), 10n, 'never below the final block');
  node.safe = 30n;
  assert.equal(await number('safe'), 20n, 'never above the newest block');
});
