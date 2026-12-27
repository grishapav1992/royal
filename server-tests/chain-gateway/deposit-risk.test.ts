import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import { createRiskScorer } from '../../server/payments/runtime';
import { depositAddressForAccount } from '../../server/chain-gateway/address';
import { chainGatewayConfig, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore, RISK_ANSWER_MS, RISK_CACHE_MS, RISK_CALLS_PER_STEP, RISK_STEP_MS, depositOperationId, startChainGatewayWorker } from '../../server/chain-gateway/deposits';
import { MistTrackScorer, RiskError, type RiskScorer } from '../../server/chain-gateway/payout-checks';
import { addressTopic, TRANSFER_TOPIC, type ChainLog, type ChainReader, type LogFilter } from '../../server/chain-gateway/rpc';
import { CHAIN_DEPOSIT_HOLD_TEXT, chainAlertText, chainAttention, type ChainAlertCode, type ChainAlertRow, type ChainGatewayStatus } from '../../src/shared/chainGatewayAdmin';
import { cashierEnglish } from '../../src/i18n/cashierEn';

const FACTORY = '0xfac7000000000000000000000000000000000001';
const USDC = '0x0000000000000000000000000000000000c0ffee';
const USDT = '0x0000000000000000000000000000000000000018';
const CLEAN = '0x5e00000000000000000000000000000000000005';
const BORDER = '0x5e00000000000000000000000000000000000070';
const RISKY = '0x5e00000000000000000000000000000000000071';
const MINUTE = 60_000, HOUR = 60 * MINUTE;
const hash = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const REASON = 'Проверил отправителя в обозревателе';
const ZERO = '0x' + '0'.repeat(40);
/** A sender of its own for every number: nothing is answered from the cache. */
const sender = (i: number) => '0x5f' + i.toString(16).padStart(38, '0');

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
  constructor(private source: FakeChain, public chain = 84532) {}
  async chainId() { return this.chain; }
  async finalized() { return { number: this.source.finalized, hash: hash(Number(this.source.finalized) + 0xb000) }; }
  async transfers(f: LogFilter) {
    const topics = f.recipients.map(addressTopic), contracts = f.contracts.map(c => c.toLowerCase());
    return this.source.logs.filter(l => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock && contracts.includes(l.address.toLowerCase())
      && topics.includes(l.topics[2])).map(l => ({ ...l, topics: [...l.topics] }));
  }
  async receipt(txHash: string, logIndex: number) {
    const logs = this.source.logs.filter(l => l.transactionHash === txHash).map(l => ({ ...l }));
    return logs.length ? { status: true, blockNumber: logs[0].blockNumber, blockHash: logs[0].blockHash, log: logs.find(l => l.logIndex === logIndex) ?? null } : null;
  }
}

/** MistTrack in memory: a score per sender (10 unless set), or a failure while `fail` is set. */
class FakeScorer implements RiskScorer {
  scores = new Map<string, number>([[BORDER, 70], [RISKY, 71]]); calls: string[] = []; fail?: string;
  async score(_network: ChainNetwork, _symbol: 'USDC' | 'USDT', address: string) {
    this.calls.push(address.toLowerCase());
    if (this.fail) throw new RiskError(this.fail);
    const score = this.scores.get(address.toLowerCase()) ?? 10;
    return { score, level: score >= 71 ? 'High' : 'Low' };
  }
}

function network(overrides: Partial<ChainNetwork> = {}): ChainNetwork {
  return { id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD' }, { symbol: 'USDT', contract: USDT, decimals: 6, currency: 'USD' }],
    primaryRpc: 'https://a.example', secondaryRpc: 'https://b.example', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
    depositRisk: { mode: 'misttrack', holdScore: 71 }, ...overrides };
}

const databases: PostgresDatabase[] = [];
afterEach(async () => { for (const db of databases.splice(0)) { await db.dropSchema().catch(() => {}); await db.close(); } });

async function fixture(o: { network?: Partial<ChainNetwork>; chain?: number; scorer?: RiskScorer | null; budget?: number | null } = {}) {
  const db = new PostgresDatabase(':memory:');
  databases.push(db);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  let clock = Date.UTC(2026, 11, 16, 12);
  const wallet = new CryptoStore(db, outbox.ready, () => clock,
    change => outbox.record(change), true);
  const chain = new FakeChain(), primary = new FakeReader(chain, o.chain), secondary = new FakeReader(chain, o.chain), lines: string[] = [];
  const scorer = new FakeScorer();
  // A budget far above any test unless given; null builds settings without one, as code could.
  const config: ChainGatewayConfig = { enabled: true, minDepositUnits: 1_000_000n, networks: [network(o.network)],
    ...(o.budget === null ? {} : { mistTrackDailyRequests: o.budget ?? 1_000_000 }) };
  const open = async () => {
    const opened = new ChainDepositStore(wallet, config, () => ({ primary, secondary }), () => clock, message => lines.push(message));
    opened.useRiskScorer(o.scorer === undefined ? scorer : o.scorer);
    await opened.ready;
    return opened;
  };
  let store = await open();
  const net = config.networks[0].id, owner = randomUUID();
  const f = {
    db, wallet, store, chain, scorer, lines, config, net, owner,
    /** A restart of the payment service: counts and alerts are saved, a new store opens on the same database. */
    async restart() { await store.flush(); store = f.store = await open(); },
    get now() { return clock; },
    advance(ms: number) { clock += ms; },
    async player() { const id = randomUUID(); await store.snapshot(id); return id; },
    address: (id: string) => depositAddressForAccount(FACTORY, id),
    /** A transfer to the player's address, found by the player's search and confirmed in one step of the service. */
    async send(player: string, raw: bigint, from = CLEAN, token = USDC) {
      const log = chain.send(token, depositAddressForAccount(FACTORY, player), raw, from);
      clock += MINUTE + 1000;
      await store.requestSearch(player, net);
      await store.poll();
      return `${net}:${log.transactionHash}:${log.logIndex}`;
    },
    async step(ms = 30_000) { clock += ms; await store.poll(); },
    check: (key: string) => db.prepare('SELECT * FROM chain_deposit_checks WHERE id=?').get(key),
    deposit: (key: string) => db.prepare('SELECT * FROM chain_deposits WHERE id=?').get(key),
    async balance(id: string) { return String((await db.prepare('SELECT balance_units FROM crypto_wallets WHERE account_id=?').get(id))?.balance_units ?? '0'); },
    async alerts(code: string) {
      await store.flush();
      return (await db.prepare('SELECT * FROM chain_alerts WHERE code=? ORDER BY id').all(code)).map(r => ({ key: String(r.alert_key), params: JSON.parse(String(r.params)) }));
    },
    decide: (action: 'credit' | 'freeze', key: string, playerId: string, commandId = randomUUID(), reason = REASON) =>
      store.decideDeposit(owner, action, { commandId, depositId: key, playerId, reason }),
    /** The scanner halts the network, as a provider mismatch would. */
    halt: () => db.prepare("UPDATE chain_networks SET halted_reason='receipt mismatch on a test transfer',halted_at=?,halt_seq=halt_seq+1 WHERE network=?").run(clock, net),
    /** The owner resumes the current halt. */
    async resume() {
      const seq = Number((await db.prepare('SELECT halt_seq FROM chain_networks WHERE network=?').get(net))?.halt_seq);
      return store.resumeHalt(owner, { commandId: randomUUID(), network: net, haltSeq: seq, reason: 'Проверил провайдеров' });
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

/**
 * A transfer on the chain recorded as confirmed and waiting for the check since `createdAt`, as startCheck records it (the service was
 * stopped, or the queue did not reach it).
 */
async function waitingCheck(f: Fixture, player: string, raw: bigint, from: string, createdAt: number) {
  const log = f.chain.send(USDC, f.address(player), raw, from), key = `${f.net}:${log.transactionHash}:${log.logIndex}`;
  await f.db.prepare(`INSERT INTO chain_deposit_checks(id,network,account_id,address,token,contract,sender,tx_hash,log_index,block_number,block_hash,
    raw_amount,units,log_json,state,next_try_at,found_at,created_at,updated_at) VALUES (?,?,?,?,'USDC',?,?,?,?,?,?,?,?,?,'checking',?,?,?,?)`)
    .run(key, f.net, player, f.address(player), USDC, from.toLowerCase(), log.transactionHash, log.logIndex, String(log.blockNumber), log.blockHash,
      String(raw), String(raw), JSON.stringify({ ...log, blockNumber: String(log.blockNumber) }), createdAt, createdAt, createdAt, f.now);
  return key;
}

/** A deposit held for the owner by a score at the threshold. */
async function held(f: Fixture, player: string, raw: bigint) {
  const key = await f.send(player, raw, RISKY);
  assert.equal((await f.check(key))?.state, 'review');
  return key;
}

test('the sender of every deposit is scored before crediting: at the threshold it waits for the owner, below it goes the normal way, small ones too', async () => {
  const f = await fixture();
  const player = await f.player();
  const below = await f.send(player, 25_000_000n, BORDER);
  assert.equal(await f.balance(player), '25000000', 'score 70 with holdScore 71 is credited at once');
  assert.deepEqual(f.scorer.calls, [BORDER]);
  const passed = (await f.check(below))!;
  assert.deepEqual([passed.state, Number(passed.score), passed.level, passed.cause], ['released', 70, 'Low', null]);
  assert.equal((await f.deposit(below))?.operation_id, depositOperationId(below), 'the normal operation id');

  const at = await f.send(player, 30_000_000n, RISKY);
  assert.equal(await f.balance(player), '25000000', 'score 71 is not credited');
  const row = (await f.check(at))!;
  assert.deepEqual([row.state, row.cause, Number(row.score), row.level, Number(row.attempts)], ['review', 'score', 71, 'High', 1]);
  assert.equal(await f.deposit(at), undefined, 'chain_deposits keeps its meaning: no row until the deposit goes the normal way');
  assert.deepEqual(await f.alerts('deposit-held'), [{ key: 'deposit-held:' + at,
    params: { deposit: at, units: '30000000', token: 'USDC', cause: 'score', score: 71, level: 'High' } }]);

  // A small transfer is scored too: from the risky sender it waits (the score comes from the cache); one of a new sender is saved up
  // unasked until the small ones reach the smallest deposit.
  const small = await f.send(player, 600_000n, RISKY);
  assert.equal((await f.check(small))?.state, 'review');
  assert.deepEqual(f.scorer.calls, [BORDER, RISKY], 'the risky sender was scored once');
  const tiny = await f.send(player, 300_000n, CLEAN);
  assert.deepEqual([await f.deposit(tiny), (await f.check(tiny))?.waits], [undefined, 'small']);
  assert.equal((await f.store.snapshot(player)).pooledUnits, '300000', 'held money is not in the pool');

  // The player sees both held deposits as waiting for the administrator; the owner's report counts them.
  const listed = (await f.store.snapshot(player)).deposits;
  assert.deepEqual(listed.map(d => [d.units, d.state]).sort(), [['25000000', 'credited'], ['300000', 'below_minimum'], ['30000000', 'held'], ['600000', 'held']]);
  const status = await f.store.status();
  assert.deepEqual(status.networks[0].risk, { mode: 'misttrack', holdScore: 71, checking: 0, small: 1, tomorrow: 0, review: 2, crediting: 0, frozen: 0, units: '30600000', addresses: 1,
    stranded: { units: '0', addresses: 0 } });
  assert.equal(status.depositCheckTotal, 2);
  assert.deepEqual(status.depositChecks!.map(r => [r.id, r.state, r.cause, r.score, r.sender, r.playerId]),
    [[small, 'review', 'score', 71, RISKY, player], [at, 'review', 'score', 71, RISKY, player]]);
  assert.match(chainAttention(status as ChainGatewayStatus, f.now).map(a => a.text).join('\n'), /пополнения на проверке ждут твоего решения: 2/);
});

test('a held deposit does not end the player\'s search, and a halted network checks nothing until it is resumed', async () => {
  const f = await fixture();
  const player = await f.player();
  const key = await f.send(player, 5_000_000n, RISKY);
  const watch = (await f.db.prepare("SELECT * FROM chain_watches WHERE account_id=? AND state='active'").get(player))!;
  assert.equal(watch.found_at, null, 'a doubtful transfer, possibly from someone else, must not end the search');
  // A transfer found while the network is halted is not scored; the owner cannot credit there either, but can freeze.
  await f.halt();
  await rejects(f.decide('credit', key, player), 409, /Сеть остановлена/);
  assert.equal((await f.check(key))?.decision, null, 'a refused credit leaves no decision');
  const frozen = await f.decide('freeze', key, player);
  assert.deepEqual([frozen.state, frozen.deposit], ['frozen', null]);
});

test('a score is reused for 24 hours per sender and network, only answers are kept, and MistTrack is asked at most 10 times a step', async () => {
  const f = await fixture();
  const [a, b] = [await f.player(), await f.player()];
  await f.send(a, 2_000_000n, CLEAN);
  f.advance(HOUR);
  await f.send(b, 3_000_000n, CLEAN);
  assert.deepEqual(f.scorer.calls, [CLEAN], 'one request for the same sender within 24 hours');
  assert.deepEqual([await f.balance(a), await f.balance(b)], ['2000000', '3000000']);
  const cached = (await f.db.prepare('SELECT * FROM chain_sender_risk WHERE network=? AND address=?').get(f.net, CLEAN))!;
  assert.equal(Number(cached.score), 10);
  f.advance(RISK_CACHE_MS - HOUR);
  await f.send(a, 4_000_000n, CLEAN);
  assert.deepEqual(f.scorer.calls, [CLEAN, CLEAN], 'asked again once the answer is 24 hours old');
  assert.equal(await f.balance(a), '6000000');

  // A failure is never kept: the next try asks again.
  f.scorer.fail = 'unreachable';
  const other = '0x5e000000000000000000000000000000000000aa', key = await f.send(b, 2_000_000n, other);
  assert.equal(await f.db.prepare('SELECT 1 FROM chain_sender_risk WHERE address=?').get(other), undefined);
  assert.deepEqual([(await f.check(key))?.state, (await f.check(key))?.error], ['checking', 'unreachable']);

  // Ten requests a step at most; deposits found while MistTrack pauses wait for the end of the pause.
  const players = [];
  for (let i = 0; i < 11; i++) players.push(await f.player());
  for (const [i, p] of players.entries()) f.chain.send(USDC, f.address(p), 2_000_000n, '0x5e' + (0xb0 + i).toString(16).padStart(38, '0'));
  for (const p of players) await f.store.requestSearch(p, f.net);
  const before = f.scorer.calls.length;
  await f.store.poll();
  assert.equal(f.scorer.calls.length, before, 'nobody is asked during the pause after a failure');
  assert.equal(Number((await f.db.prepare("SELECT count(*) AS n FROM chain_deposit_checks WHERE state='checking'").get())?.n), 12);
  f.scorer.fail = undefined;
  await f.step(2 * MINUTE);
  assert.equal(f.scorer.calls.length - before, RISK_CALLS_PER_STEP);
  await f.store.poll();
  assert.equal(f.scorer.calls.length - before, 12);
  assert.equal(Number((await f.db.prepare("SELECT count(*) AS n FROM chain_deposit_checks WHERE state<>'released'").get())?.n), 0);
  for (const p of players) assert.equal(await f.balance(p), '2000000');
  assert.equal(await f.balance(b), '5000000');
});

test('MistTrack not answering: the deposit is not credited, retried with a growing pause, and after an hour waits for the owner with that cause', async () => {
  const f = await fixture();
  f.scorer.fail = 'unreachable';
  const player = await f.player(), key = await f.send(player, 5_000_000n, CLEAN);
  const first = (await f.check(key))!;
  assert.deepEqual([first.state, Number(first.attempts), first.error, Number(first.next_try_at) - f.now], ['checking', 1, 'unreachable', MINUTE]);
  const created = Number(first.created_at);
  for (let i = 0; i < 140 && (await f.check(key))!.state === 'checking'; i++) await f.step(30_000);
  const row = (await f.check(key))!;
  assert.deepEqual([row.state, row.cause, row.error, row.score], ['review', 'no-answer', 'unreachable', null]);
  assert.ok(Number(row.held_at) - created >= RISK_ANSWER_MS && Number(row.held_at) - created < RISK_ANSWER_MS + MINUTE, 'after one hour');
  // A minute, then doubling up to 15 minutes: 0, 1, 3, 7, 15, 30, 45 and 60 minutes.
  assert.equal(f.scorer.calls.length, 8);
  assert.equal(Number(row.attempts), 8);
  assert.equal(await f.balance(player), '0');
  assert.deepEqual((await f.alerts('deposit-held')).map(a => a.params), [{ deposit: key, units: '5000000', token: 'USDC', cause: 'no-answer', error: 'unreachable' }]);
  // MistTrack answers again: the held deposit stays with the owner, nothing is credited by itself.
  f.scorer.fail = undefined;
  for (let i = 0; i < 5; i++) await f.step(10 * MINUTE);
  assert.equal((await f.check(key))?.state, 'review');
  assert.equal(await f.balance(player), '0');
  assert.equal(f.scorer.calls.length, 8);
  // A scorer that answers something other than a whole score counts as no answer; without a key nothing passes either.
  const g = await fixture({ scorer: { score: async () => ({ score: 7.5, level: 'Low' }) } });
  const p = await g.player(), odd = await g.send(p, 5_000_000n, CLEAN);
  assert.deepEqual([(await g.check(odd))?.state, (await g.check(odd))?.error], ['checking', 'invalid']);
  const h = await fixture({ scorer: null });
  const q = await h.player(), none = await h.send(q, 5_000_000n, CLEAN);
  assert.deepEqual([(await h.check(none))?.state, (await h.check(none))?.error], ['checking', 'no-key']);
  for (let i = 0; i < 9; i++) await h.step(8 * MINUTE);
  assert.deepEqual([(await h.check(none))?.state, (await h.check(none))?.cause], ['review', 'no-answer']);
  assert.equal(await h.balance(q), '0');
});

test('the owner credits a held deposit the normal way once: credited at or above the minimum, pooled below it, repeats change nothing', async () => {
  const f = await fixture();
  const player = await f.player(), stranger = await f.player();
  const key = await held(f, player, 30_000_000n);
  await rejects(f.decide('credit', key, stranger), 404, /Пополнение не найдено/);
  const command = randomUUID();
  const done = await f.decide('credit', key, player, command);
  assert.deepEqual(done, { id: key, decision: 'credit', state: 'released', deposit: 'credited', replayed: false });
  assert.equal(await f.balance(player), '30000000');
  const op = (await f.db.prepare('SELECT * FROM crypto_operations WHERE id=?').get(depositOperationId(key)))!;
  assert.equal(op.state, 'finished', 'the same operation id as a deposit that was never held');
  const row = (await f.check(key))!;
  assert.deepEqual([row.decision, row.decision_id, row.decided_by, row.decision_reason], ['credit', command, f.owner, REASON]);
  // The same command again is answered as done; another command or other parameters are refused.
  assert.deepEqual(await f.decide('credit', key, player, command), { ...done, replayed: true });
  await rejects(f.decide('credit', key, player, command, 'Другая причина решения'), 409, /Номер действия уже использован/);
  await rejects(f.decide('freeze', key, player, command), 409, /Номер действия уже использован/);
  await rejects(f.decide('credit', key, player), 409, /Решение по этому пополнению уже принято/);
  await rejects(f.decide('freeze', key, player), 409, /Решение по этому пополнению уже принято/);
  for (let i = 0; i < 3; i++) await f.step(MINUTE);
  assert.equal(await f.balance(player), '30000000');
  assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM payment_outbox').get())?.n), 1, 'one balance event for the game');

  // The same command twice at once and a step of the worker beside them: credited once.
  const again = await held(f, player, 7_000_000n), twin = randomUUID();
  const results = await Promise.all([f.decide('credit', again, player, twin), f.decide('credit', again, player, twin), f.store.poll()]);
  assert.deepEqual(results.slice(0, 2).map(r => (r as { replayed: boolean }).replayed).sort(), [false, true]);
  assert.equal(await f.balance(player), '37000000');

  // Below the minimum the credit joins the pool, then a clean small transfer credits both with one operation.
  const small = await held(f, player, 600_000n);
  assert.deepEqual(await f.decide('credit', small, player), { id: small, decision: 'credit', state: 'released', deposit: 'below_minimum', replayed: false });
  assert.equal(await f.balance(player), '37000000');
  assert.equal((await f.store.snapshot(player)).pooledUnits, '600000');
  const rest = await f.send(player, 500_000n, CLEAN);
  assert.equal(await f.balance(player), '38100000');
  assert.equal((await f.deposit(small))?.operation_id, depositOperationId(rest), 'the pool is settled by the credit of the larger part');
  assert.equal((await f.deposit(small))?.state, 'credited');
});

test('an owner credit that could not finish is finished by the worker once the network runs again; a deposit still checked cannot be decided', async () => {
  const f = await fixture();
  const player = await f.player();
  f.scorer.fail = 'unreachable';
  const checking = await f.send(player, 5_000_000n, CLEAN);
  await rejects(f.decide('credit', checking, player), 409, /ещё проверяется/);
  f.scorer.fail = undefined;
  await f.step(2 * MINUTE);
  const key = await held(f, player, 9_000_000n);
  // The decision is saved, the network halts before the credit goes through: the worker finishes it after the resume.
  await f.db.prepare(`UPDATE chain_deposit_checks SET decision='credit',decision_id=?,decided_by=?,decided_at=?,decision_reason=? WHERE id=?`)
    .run(randomUUID(), f.owner, f.now, REASON, key);
  await f.halt();
  await f.step();
  assert.equal(await f.balance(player), '5000000');
  await f.resume();
  await f.step();
  assert.equal(await f.balance(player), '14000000');
  assert.equal((await f.check(key))?.state, 'released');
});

test('a frozen deposit is never credited or pooled: the owner cannot credit it later and the player sees it as not accepted', async () => {
  const f = await fixture();
  const player = await f.player();
  const key = await held(f, player, 40_000_000n), small = await held(f, player, 500_000n);
  const command = randomUUID();
  assert.deepEqual(await f.decide('freeze', key, player, command), { id: key, decision: 'freeze', state: 'frozen', deposit: null, replayed: false });
  assert.equal((await f.decide('freeze', key, player, command)).replayed, true);
  await f.decide('freeze', small, player);
  await rejects(f.decide('credit', key, player), 409, /Решение по этому пополнению уже принято/);
  // A clean deposit afterwards is credited alone: frozen money never joins it.
  await f.send(player, 800_000n, CLEAN);
  for (let i = 0; i < 5; i++) await f.step(HOUR);
  assert.equal(await f.balance(player), '0');
  assert.equal((await f.store.snapshot(player)).pooledUnits, '800000');
  assert.equal(await f.deposit(key), undefined);
  assert.deepEqual((await f.store.snapshot(player)).deposits.filter(d => d.state === 'frozen').map(d => d.units).sort(), ['40000000', '500000']);
  // The schema itself refuses to release a frozen deposit or to freeze one without the owner's decision.
  await assert.rejects(f.db.prepare("UPDATE chain_deposit_checks SET state='released',released_at=1 WHERE id=?").run(key));
  await assert.rejects(f.db.prepare("UPDATE chain_deposit_checks SET decision=NULL,decision_id=NULL,decided_by=NULL,decided_at=NULL,decision_reason=NULL WHERE id=?").run(key));
  const status = await f.store.status();
  assert.deepEqual([status.networks[0].risk?.frozen, status.depositCheckTotal, status.depositChecks!.map(r => r.state)], [2, 0, ['frozen', 'frozen']]);
  f.advance(8 * 24 * HOUR);
  assert.deepEqual([(await f.store.status()).networks[0].risk?.frozen, (await f.store.status()).depositChecks], [2, []], 'listed for 7 days, counted for good');
});

test('settings that do not allow the check hold every deposit for the owner; testnet-skip credits test networks without asking MistTrack', async () => {
  // A network built in code without depositRisk, and testnet-skip on a production chain id: held, never credited unchecked.
  for (const [o, chain] of [[{ depositRisk: undefined as never }, 84532], [{ id: 'arbitrum', chainId: 42161, depositRisk: { mode: 'testnet-skip', holdScore: 71 } }, 42161]] as const) {
    const f = await fixture({ network: o as Partial<ChainNetwork>, chain });
    const player = await f.player(), key = await f.send(player, 5_000_000n, CLEAN);
    assert.deepEqual([(await f.check(key))?.state, (await f.check(key))?.cause], ['review', 'settings'], JSON.stringify(o));
    assert.equal(f.scorer.calls.length, 0);
    assert.equal(await f.balance(player), '0');
    assert.equal((await f.store.status()).networks[0].risk?.mode, null);
  }
  const g = await fixture({ network: { depositRisk: { mode: 'testnet-skip', holdScore: 71 } } });
  const player = await g.player(), key = await g.send(player, 5_000_000n, RISKY);
  assert.equal(await g.balance(player), '5000000');
  assert.equal(await g.check(key), undefined, 'no check row on a test network that skips the check');
  assert.equal(g.scorer.calls.length, 0);
  // Money of the casino keeps its own review without a MistTrack request.
  const casino = await fixture({ network: { payout: undefined } });
  const p = await casino.player(), back = await casino.send(p, 5_000_000n, FACTORY);
  assert.deepEqual([(await casino.deposit(back))?.state, await casino.check(back), casino.scorer.calls.length], ['review', undefined, 0]);
});

test('settings: mainnet networks need MistTrack and a hold score; testnet-skip only on test chain ids; the key only from a file', () => {
  const env = { CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/cfg.json',
    ...Object.fromEntries(['BASE', 'BASE_SEPOLIA', 'LOCAL', 'ARBITRUM'].flatMap(id => [
      ['CHAIN_GATEWAY_RPC_' + id + '_PRIMARY', 'https://one.example/rpc'], ['CHAIN_GATEWAY_RPC_' + id + '_SECONDARY', 'https://two.example/rpc']])) };
  const net = (id: string, chainId: number, depositRisk?: unknown) => ({ networks: [{ id, chainId, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500,
    lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6 }], dailyRequestBudget: { primary: 1000, secondary: 1000 },
    ...(depositRisk === undefined ? {} : { depositRisk }) }] });
  const parse = (file: object, top: object = { mistTrackDailyRequests: 5000 }) => chainGatewayConfig(env, () => JSON.stringify({ ...top, ...file }));
  assert.deepEqual(parse(net('base', 8453, { mode: 'misttrack', holdScore: 71 })).networks[0].depositRisk, { mode: 'misttrack', holdScore: 71 });
  // The daily number of MistTrack requests of the deposit check comes from the file only: required with MistTrack, a positive whole number.
  assert.equal(parse(net('base', 8453, { mode: 'misttrack', holdScore: 71 })).mistTrackDailyRequests, 5000);
  assert.throws(() => parse(net('base', 8453, { mode: 'misttrack', holdScore: 71 }), {}),
    /^Error: mistTrackDailyRequests is required when a network checks deposits with MistTrack \(depositRisk\.mode misttrack\)$/);
  for (const budget of [0, -1, 1.5, '5000', null, true]) {
    assert.throws(() => parse(net('base', 8453, { mode: 'misttrack', holdScore: 71 }), { mistTrackDailyRequests: budget }), /^Error: Invalid mistTrackDailyRequests$/,
      String(budget));
  }
  assert.equal(parse(net('base-sepolia', 84532, { mode: 'testnet-skip', holdScore: 71 }), {}).mistTrackDailyRequests, undefined,
    'not needed while no network asks MistTrack');
  assert.deepEqual(parse(net('base', 8453, { holdScore: 100, mode: 'misttrack' })).networks[0].depositRisk.holdScore, 100);
  assert.throws(() => parse(net('base', 8453)), /^Error: Invalid depositRisk for base: give \{ "mode": "misttrack", "holdScore": 1\.\.100 \}$/);
  assert.throws(() => parse(net('base', 8453, { mode: 'testnet-skip', holdScore: 71 })), /depositRisk\.mode testnet-skip for base is allowed only on test chain ids/);
  assert.throws(() => parse(net('arbitrum', 42161, { mode: 'testnet-skip', holdScore: 71 })), /allowed only on test chain ids/);
  for (const holdScore of [0, 101, 70.5, '71', null, -1]) {
    assert.throws(() => parse(net('base', 8453, { mode: 'misttrack', holdScore })), /Invalid depositRisk\.holdScore for base/, String(holdScore));
  }
  for (const bad of [null, [], 'misttrack', { mode: 'misttrack', holdScore: 71, extra: 1 }, { mode: 'misttrack' }]) {
    assert.throws(() => parse(net('base', 8453, bad)), /Invalid depositRisk/, JSON.stringify(bad));
  }
  assert.throws(() => parse(net('base', 8453, { mode: 'none', holdScore: 71 })), /Invalid depositRisk\.mode for base/);
  assert.throws(() => parse(net('local', 31337, { mode: 'misttrack', holdScore: 71 })), /MistTrack does not score this network/);
  assert.equal(parse(net('local', 31337, { mode: 'testnet-skip', holdScore: 71 })).networks[0].depositRisk.mode, 'testnet-skip');
  assert.equal(parse(net('base-sepolia', 84532, { mode: 'testnet-skip', holdScore: 71 })).networks[0].depositRisk.mode, 'testnet-skip');
  assert.equal(parse(net('base-sepolia', 84532, { mode: 'misttrack', holdScore: 50 })).networks[0].depositRisk.holdScore, 50);
  assert.throws(() => parse(net('base-sepolia', 84532)), /Invalid depositRisk for base-sepolia/, 'a test network gives its choice too');

  // The service with MistTrack on a network does not start without the key file; the key never comes from the environment.
  const checked = { enabled: true, minDepositUnits: 1n, networks: [network()] } as ChainGatewayConfig;
  const skipped = { ...checked, networks: [network({ depositRisk: { mode: 'testnet-skip', holdScore: 71 } })] };
  const load = () => 'mtKeyAbcdefGhij0123';
  assert.throws(() => createRiskScorer(checked, {}, load), /^Error: MISTTRACK_API_KEY_FILE is required when a network checks deposits with MistTrack/);
  assert.throws(() => createRiskScorer(checked, { MISTTRACK_API_KEY: 'x', MISTTRACK_API_KEY_FILE: '/key' }, load), /Use MISTTRACK_API_KEY_FILE/);
  assert.equal(createRiskScorer(skipped, {}, load), null);
  assert.equal(createRiskScorer({ ...checked, enabled: false }, {}, load), null);
  const scorer = createRiskScorer(checked, { MISTTRACK_API_KEY_FILE: '/key' }, load);
  assert.ok(scorer instanceof MistTrackScorer);
  assert.equal(JSON.stringify({ scorer }), '{"scorer":"[misttrack]"}');
});

test('the MistTrack key never reaches stored rows, alerts, console lines, the report or the cabinet', async () => {
  const KEY = 'mtKeyAbcdefGhij0123', urls: string[] = [];
  let mode: 'throw' | 'echo' | 'level' = 'throw';
  const fetcher = (async (url: string) => {
    urls.push(url);
    if (mode === 'throw') throw new Error('request to ' + url + ' failed');
    if (mode === 'echo') return new Response(JSON.stringify({ success: false, msg: 'mtKeyAbcdefGhij' }), { status: 200 });
    return new Response(JSON.stringify({ success: true, data: { score: 90, risk_level: KEY } }), { status: 200 });
  }) as typeof fetch;
  const f = await fixture({ scorer: new MistTrackScorer(KEY, fetcher) });
  const player = await f.player(), key = await f.send(player, 5_000_000n, RISKY);
  assert.equal((await f.check(key))?.error, 'unreachable');
  mode = 'echo';
  await f.step(2 * MINUTE);
  assert.equal((await f.check(key))?.error, 'refused', 'an error code echoing the key is replaced');
  mode = 'level';
  await f.step(5 * MINUTE);
  const row = (await f.check(key))!;
  assert.deepEqual([row.state, row.cause, Number(row.score), row.level], ['review', 'score', 90, ''], 'a level that is not MistTrack\'s own is dropped');
  // Two deposits waiting an hour without an answer leave their error code in the alert.
  mode = 'throw';
  const late = await f.send(player, 6_000_000n, CLEAN);
  for (let i = 0; i < 20; i++) await f.step(5 * MINUTE);
  assert.equal((await f.check(late))?.cause, 'no-answer');
  assert.ok(urls.length >= 4 && urls.every(u => u.includes(KEY)), 'the key went to MistTrack only');
  await f.store.flush();
  const dump = JSON.stringify([
    await f.db.prepare('SELECT * FROM chain_deposit_checks').all(), await f.db.prepare('SELECT * FROM chain_sender_risk').all(),
    await f.db.prepare('SELECT * FROM chain_alerts').all(), await f.db.prepare('SELECT * FROM chain_deposits').all(),
    await f.db.prepare('SELECT * FROM crypto_operations').all(), f.lines, await f.store.status(), await f.store.snapshot(player),
  ]);
  const status = await f.store.status();
  const texts = status.alerts.map(a => chainAlertText(a, 'Base Sepolia', u => u));
  for (const text of [dump, JSON.stringify(texts)]) {
    for (const secret of [KEY, KEY.toLowerCase(), 'AbcdefGhij', 'api_key', 'misttrack.io']) assert.ok(!text.includes(secret), secret);
  }
  assert.ok(texts.some(t => /Код ответа: unreachable\./.test(t.advice)));
  // The held alert never names the sender: the cabinet list shows it next to the decision only.
  for (const alert of status.alerts.filter(a => a.code === 'deposit-held')) assert.ok(!JSON.stringify(alert).includes(RISKY.slice(2)) && !JSON.stringify(alert).includes(CLEAN.slice(2)));
});

test('one player\'s flood of transfers from many senders does not delay another player\'s check: players take turns', async () => {
  const f = await fixture();
  const flooder = await f.player(), victim = await f.player();
  // 200 transfers of 0.01 USDC (the dust floor) from 200 different senders, confirmed and waiting for the check.
  for (let i = 0; i < 200; i++) f.chain.send(USDC, f.address(flooder), 10_000n, sender(0x1000 + i));
  f.advance(MINUTE + 1000);
  await f.store.requestSearch(flooder, f.net);
  for (let i = 0; i < 4; i++) await f.step(5_000);
  const queued = Number((await f.db.prepare("SELECT count(*) AS n FROM chain_deposit_checks WHERE account_id=? AND state='checking'").get(flooder))?.n);
  assert.ok(queued > 100, `the flood waits for the check: ${queued}`);
  // The other player's deposit is checked and credited in the step that confirms it, ahead of the flood.
  const key = await f.send(victim, 50_000_000n, CLEAN);
  assert.equal(await f.balance(victim), '50000000');
  assert.equal((await f.check(key))?.state, 'released');
  // The flood itself still goes on, ten requests a step.
  const before = f.scorer.calls.length;
  await f.step(5_000);
  assert.equal(f.scorer.calls.length - before, RISK_CALLS_PER_STEP);
});

test('dust costs no request: transfers below the smallest deposit wait until the player\'s small ones reach it together, then all of them are checked', async () => {
  const f = await fixture({ budget: 20 });
  const flooder = await f.player(), victim = await f.player();
  const dust: string[] = [];
  for (let i = 0; i < 20; i++) dust.push(await f.send(flooder, 10_000n, sender(i)));
  assert.equal(f.scorer.calls.length, 0);
  // The honest deposit still has a request and is credited at once.
  await f.send(victim, 50_000_000n, CLEAN);
  assert.deepEqual([await f.balance(victim), f.scorer.calls.length], ['50000000', 1]);
  // Hours later the owner has heard of none of it, and the player sees the money saved up, not a check without an end.
  for (let i = 0; i < 5; i++) await f.step(HOUR);
  assert.deepEqual([await f.alerts('deposit-held'), (await f.check(dust[0]))!.waits, f.scorer.calls.length], [[], 'small', 1]);
  const seen = await f.store.snapshot(flooder);
  assert.deepEqual([seen.pooledUnits, new Set(seen.deposits.map(d => d.state))], ['200000', new Set(['below_minimum'])]);
  const { risk } = (await f.store.status()).networks[0];
  assert.deepEqual([risk!.checking, risk!.small, risk!.addresses], [0, 20, 0]);
  // Small transfers of one sender that reach the smallest deposit: one request, and everything of that sender is credited together.
  const saver = await f.player();
  const first = await f.send(saver, 600_000n, sender(100));
  assert.equal((await f.check(first))!.waits, 'small');
  await f.send(saver, 400_000n, sender(100));
  await f.step();
  assert.deepEqual([await f.balance(saver), f.scorer.calls.length], ['1000000', 2]);
  // A bad sender is still found before anything is credited.
  const other = await f.player();
  const bad = await f.send(other, 500_000n, RISKY);
  await f.send(other, 500_000n, CLEAN);
  await f.step();
  assert.deepEqual([(await f.check(bad))!.state, (await f.check(bad))!.cause, await f.balance(other)], ['review', 'score', '0']);
  // The owner lowers the smallest deposit: what reaches it now is checked without another transfer.
  const late = await f.player(), waiting = await f.send(late, 700_000n, sender(200));
  assert.equal((await f.check(waiting))!.waits, 'small');
  f.config.minDepositUnits = 700_000n;
  await f.step(2 * MINUTE);
  assert.equal(await f.balance(late), '700000');
});

test('one player and all small transfers together have a share of the daily requests: the others are always left some', async () => {
  const f = await fixture({ budget: 20 });
  const player = await f.player();
  // Small ones that do reach the smallest deposit: two requests a day for this player (half of the share of five), the rest tomorrow.
  const small: string[] = [];
  for (let i = 0; i < 6; i++) small.push(await f.send(player, 500_000n, sender(i)));
  for (let i = 0; i < 4; i++) await f.step(HOUR);
  assert.equal(f.scorer.calls.length, 2);
  const states = async () => (await Promise.all(small.map(k => f.check(k)))).map(r => r!.waits ?? r!.state).sort();
  assert.deepEqual(await states(), ['released', 'released', 'share', 'share', 'share', 'share']);
  assert.equal(await f.balance(player), '1000000');
  // Deposits of the smallest size and more have the rest of the share: three more, then the owner decides, told why.
  const large: string[] = [];
  for (let i = 0; i < 4; i++) large.push(await f.send(player, 2_000_000n, sender(50 + i)));
  assert.equal(f.scorer.calls.length, 5);
  await f.step(HOUR + MINUTE);
  const over = (await Promise.all(large.map(k => f.check(k)))).filter(r => r!.state !== 'released');
  assert.deepEqual(over.map(r => [r!.state, r!.cause, r!.error]), [['review', 'no-answer', 'share']]);
  const [alert] = (await f.store.status()).alerts.filter(a => a.code === 'deposit-held');
  assert.match(chainAlertText(alert, 'Base Sepolia', u => u).advice, /его доля проверок MistTrack за сутки кончилась\. Один игрок может занять/);
  const waiting = (await f.store.status()).networks[0].risk;
  assert.deepEqual([waiting!.small, waiting!.tomorrow], [0, 4]);
  // Many players with dust that counts: all of it takes half of the day at most, whatever the larger deposits took.
  for (let p = 0; p < 6; p++) {
    const other = await f.player();
    for (let i = 0; i < 3; i++) await f.send(other, 500_000n, sender(1000 + p * 10 + i));
  }
  await f.step();
  assert.equal(f.scorer.calls.length, 13);
  assert.deepEqual(await f.db.prepare('SELECT requests,small FROM chain_risk_usage').all(), [{ requests: 13, small: 10 }]);
  const honest = await f.player();
  await f.send(honest, 5_000_000n, sender(5000));
  assert.equal(await f.balance(honest), '5000000');
  // The next day goes on with what waited.
  await f.step(12 * HOUR);
  assert.ok((await states()).filter(s => s === 'released').length > 2);
  assert.equal((await f.alerts('deposit-held')).length, 1);
});

test('a deposit no MistTrack request was left for goes to the owner after its hour; a step asks nobody once it has run its time', async () => {
  const f = await fixture();
  // 15 deposits of 15 players from 15 senders, confirmed 61 minutes ago and not scored yet: ten requests a step, the other five are late.
  const keys: string[] = [];
  for (let i = 0; i < 15; i++) keys.push(await waitingCheck(f, await f.player(), 2_000_000n, sender(i), f.now - RISK_ANSWER_MS - MINUTE));
  await f.step(1000);
  assert.equal(f.scorer.calls.length, RISK_CALLS_PER_STEP);
  const rows = await Promise.all(keys.map(k => f.check(k)));
  assert.equal(rows.filter(r => r?.state === 'released').length, RISK_CALLS_PER_STEP);
  assert.deepEqual(rows.filter(r => r?.state !== 'released').map(r => [r?.state, r?.cause, r?.error]), Array(5).fill(['review', 'no-answer', 'queue']));
  const alerts = (await f.alerts('deposit-held')).map(a => a.params);
  assert.equal(alerts.length, 5);
  const text = chainAlertText({ id: 1, day: '2026-12-16', network: f.net, key: 'deposit-held:x', code: 'deposit-held', params: alerts[0], firstAt: 0, lastAt: 0,
    repeats: 1 }, 'Base Sepolia', u => u);
  assert.match(text.advice, /^MistTrack не ответил за час\. Очередь проверки не дошла до этого пополнения за час\. Переводов на проверку больше/);

  // A slow MistTrack: once a step has run RISK_STEP_MS, nobody else is asked in it; the rest wait for the next step.
  const g = await fixture();
  const score = g.scorer.score.bind(g.scorer);
  g.scorer.score = async (network, symbol, address) => { g.advance(RISK_STEP_MS); return score(network, symbol, address); };
  const slow: string[] = [];
  for (let i = 0; i < 3; i++) slow.push(await waitingCheck(g, await g.player(), 2_000_000n, sender(0x100 + i), g.now));
  await g.store.poll();
  assert.equal(g.scorer.calls.length, 1, 'one request, then the step is over its time');
  assert.deepEqual((await Promise.all(slow.map(k => g.check(k)))).map(r => r?.state).sort(), ['checking', 'checking', 'released']);
  await g.store.poll();
  await g.store.poll();
  assert.equal(g.scorer.calls.length, 3);
  assert.deepEqual((await Promise.all(slow.map(k => g.check(k)))).map(r => r?.state), ['released', 'released', 'released']);
});

test('mistTrackDailyRequests: the owner hears of 90% and 100%, then nobody is asked until 00:00 UTC and deposits go to the owner after an hour', async () => {
  const f = await fixture({ budget: 10 });
  const players: string[] = [];
  for (let i = 0; i < 13; i++) players.push(await f.player());
  for (let i = 0; i < 9; i++) await f.send(players[i], 2_000_000n, sender(i));
  assert.equal(f.scorer.calls.length, 9);
  assert.deepEqual((await f.alerts('risk-budget-90')).map(a => a.params), [{ used: 9, budget: 10 }]);
  assert.deepEqual(await f.alerts('risk-budget-100'), []);
  await f.send(players[9], 2_000_000n, sender(9));
  assert.deepEqual((await f.alerts('risk-budget-100')).map(a => a.params), [{ used: 10, budget: 10 }]);
  for (let i = 0; i < 10; i++) assert.equal(await f.balance(players[i]), '2000000');
  // Spent: the next deposit is not asked about and waits for its hour at most.
  const waiting = await f.send(players[10], 2_000_000n, sender(10));
  assert.equal(f.scorer.calls.length, 10);
  const row = (await f.check(waiting))!;
  assert.deepEqual([row.state, row.error, Number(row.next_try_at) - Number(row.created_at)], ['checking', 'budget', RISK_ANSWER_MS]);
  // The count is kept in the database: a restart does not start it again, and the owner is not told twice.
  await f.restart();
  const after = await f.send(players[11], 2_000_000n, sender(11));
  assert.equal(f.scorer.calls.length, 10);
  assert.equal(Number((await f.db.prepare('SELECT requests FROM chain_risk_usage WHERE day=?').get('2026-12-16'))?.requests), 10);
  for (let i = 0; i < 5; i++) await f.step(15 * MINUTE);
  for (const key of [waiting, after]) {
    const held = (await f.check(key))!;
    assert.deepEqual([held.state, held.cause, held.error], ['review', 'no-answer', 'budget']);
  }
  assert.equal(f.scorer.calls.length, 10);
  assert.equal((await f.alerts('risk-budget-100')).length, 1);
  assert.deepEqual([await f.balance(players[10]), await f.balance(players[11])], ['0', '0']);
  const status = await f.store.status();
  assert.deepEqual(status.depositRiskUsage, { requests: 10, budget: 10 });
  assert.ok(chainAttention(status, f.now).some(i => i.level === 'critical' && /^Суточный лимит запросов к MistTrack исчерпан/.test(i.text)));
  const alert = status.alerts.find(a => a.code === 'deposit-held' && a.params?.deposit === waiting)!;
  assert.match(chainAlertText(alert, 'Base Sepolia', u => u).advice, /Суточный лимит запросов к MistTrack \(mistTrackDailyRequests\) исчерпан\./);
  // A new UTC day starts the count again.
  f.advance(12 * HOUR);
  await f.send(players[12], 2_000_000n, sender(12));
  assert.equal(f.scorer.calls.length, 11);
  assert.equal(await f.balance(players[12]), '2000000');

  // Settings built without the limit: nobody is asked, and the owner sees why.
  const g = await fixture({ budget: null });
  const p = await g.player(), none = await g.send(p, 2_000_000n, CLEAN);
  assert.deepEqual([(await g.check(none))?.state, (await g.check(none))?.error, g.scorer.calls.length], ['checking', 'no-budget', 0]);
  const unset = await g.store.status();
  assert.deepEqual(unset.depositRiskUsage, { requests: 0, budget: null });
  assert.ok(chainAttention(unset, g.now).some(i => i.level === 'critical' && /^Не задан суточный лимит запросов к MistTrack/.test(i.text)));
});

test('the worker runs the deposit check beside the network scan: a slow MistTrack does not hold up searches and confirmations', async () => {
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  let scans = 0, checks = 0;
  const store = { config: { enabled: true, minDepositUnits: 1n, networks: [] }, scan: async () => { scans++; },
    checkStep: async () => { checks++; await gate; }, flush: async () => {} };
  const stop = startChainGatewayWorker(store, 5, 1000);
  try {
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(scans >= 5, `the scan keeps its pace: ${scans}`);
    assert.equal(checks, 1, 'one check step at a time');
  } finally { open(); await stop(); }
});

test('a deposit being checked on a network removed from the settings goes to the owner: frozen at once, credited once the network is back', async () => {
  const f = await fixture();
  f.scorer.fail = 'unreachable';
  const player = await f.player(), key = await f.send(player, 5_000_000n, CLEAN), later = await f.send(player, 6_000_000n, sender(1));
  assert.deepEqual([(await f.check(key))?.state, (await f.check(later))?.state], ['checking', 'checking']);
  // The network leaves the settings; another one stays, so the service runs.
  const reader = new FakeReader(f.chain);
  const moved = new ChainDepositStore(f.wallet, { ...f.config, networks: [network({ id: 'base-other' })] }, () => ({ primary: reader, secondary: reader }),
    () => f.now, () => {});
  moved.useRiskScorer(f.scorer);
  await moved.ready;
  f.advance(MINUTE);
  await moved.poll();
  for (const k of [key, later]) {
    const row = (await f.check(k))!;
    assert.deepEqual([row.state, row.cause, row.network], ['review', 'settings', f.net]);
  }
  await moved.flush();
  const held = (await f.db.prepare("SELECT network,params FROM chain_alerts WHERE code='deposit-held' ORDER BY id").all())
    .map(r => [r.network, JSON.parse(String(r.params)).cause]);
  assert.deepEqual(held, [[f.net, 'settings'], [f.net, 'settings']]);
  const status = await moved.status();
  assert.equal(status.depositCheckTotal, 2);
  assert.ok(chainAttention(status, f.now).some(i => i.text === 'Пополнения на проверке в сетях вне настроек шлюза ждут твоего решения: 2.'));
  await rejects(moved.decideDeposit(f.owner, 'credit', { commandId: randomUUID(), depositId: key, playerId: player, reason: REASON }), 409,
    /^Сети этого пополнения нет в настройках\. Зачислить его можно, когда сеть вернётся в настройки\.$/);
  const frozen = await moved.decideDeposit(f.owner, 'freeze', { commandId: randomUUID(), depositId: key, playerId: player, reason: REASON });
  assert.equal(frozen.state, 'frozen');
  // With the network back in the settings the owner credits the other one the normal way.
  assert.equal((await f.decide('credit', later, player)).deposit, 'credited');
  assert.equal(await f.balance(player), '6000000');
});

test('a held deposit the owner decided to credit is not counted as waiting for the owner: the report shows it apart until the credit finishes', async () => {
  const f = await fixture();
  const player = await f.player();
  const key = await held(f, player, 30_000_000n);
  // The decision is saved, the network halts before the credit goes through.
  await f.db.prepare(`UPDATE chain_deposit_checks SET decision='credit',decision_id=?,decided_by=?,decided_at=?,decision_reason=? WHERE id=?`)
    .run(randomUUID(), f.owner, f.now, REASON, key);
  await f.halt();
  const status = await f.store.status();
  const risk = status.networks[0].risk!;
  assert.deepEqual([risk.review, risk.crediting, risk.units, status.depositCheckTotal], [0, 1, '0', 0]);
  assert.equal(status.depositChecks![0].decision, 'credit');
  assert.ok(!chainAttention(status, f.now).some(i => /ждут твоего решения/.test(i.text)), 'nothing asks the owner to decide again');
});

test('a failed check step has an alert of its own: it names the deposit check, not a network', async () => {
  const f = await fixture();
  await f.db.exec('ALTER TABLE chain_deposit_checks RENAME TO chain_deposit_checks_away');
  try { await f.step(); } finally { await f.db.exec('ALTER TABLE chain_deposit_checks_away RENAME TO chain_deposit_checks'); }
  await f.store.flush();
  const rows = await f.db.prepare("SELECT network,code FROM chain_alerts WHERE network='' ORDER BY id").all();
  assert.deepEqual(rows.map(r => [r.network, r.code]), [['', 'deposit-check']]);
  const alert = (await f.store.status()).alerts.find(a => a.code === 'deposit-check')!;
  assert.equal(chainAlertText(alert, '', u => u).title, 'Проверка отправителей пополнений не выполнена.');
  assert.ok(f.lines.some(l => l.startsWith('Chain gateway deposit check failed: ')));
});

test('coins minted to a player\'s address (a transfer from the zero address) wait for the owner: MistTrack is never asked about it', async () => {
  const f = await fixture();
  const player = await f.player();
  const key = await f.send(player, 5_000_000n, ZERO);
  const row = (await f.check(key))!;
  assert.deepEqual([row.state, row.cause, row.score, row.error], ['review', 'mint', null, null]);
  assert.deepEqual(f.scorer.calls, []);
  assert.equal(await f.db.prepare('SELECT 1 FROM chain_sender_risk WHERE address=?').get(ZERO), undefined, 'nothing is kept for the zero address');
  const again = await f.send(player, 7_000_000n, ZERO);
  assert.equal((await f.check(again))?.cause, 'mint', 'every mint waits for the owner');
  assert.equal(await f.balance(player), '0');
  const [first] = await f.alerts('deposit-held');
  assert.deepEqual(first.params, { deposit: key, units: '5000000', token: 'USDC', cause: 'mint' });
  const text = chainAlertText({ id: 1, day: '2026-12-16', network: f.net, key: first.key, code: 'deposit-held', params: first.params, firstAt: 0, lastAt: 0,
    repeats: 1 }, 'Base Sepolia', u => u);
  assert.match(text.advice, /^Отправителя нет: монеты выпущены прямо на адрес игрока.+Найди в обозревателе блоков исходный перевод в другой сети/);
  // The owner credits it the normal way after checking the original transfer.
  await f.decide('credit', key, player);
  assert.equal(await f.balance(player), '5000000');
});

test('owner and player texts: the alert names amount and cause, the cashier states have English', () => {
  const alert = (params: Record<string, string | number>): ChainAlertRow => ({ id: 1, day: '2026-12-16', network: 'base', key: 'deposit-held:x', code: 'deposit-held',
    params, firstAt: 0, lastAt: 0, repeats: 1 });
  const money = (units: string) => (Number(units) / 1e6).toFixed(2);
  assert.deepEqual(chainAlertText(alert({ deposit: 'base:0x1:3', units: '30000000', token: 'USDC', cause: 'score', score: 85, level: 'High' }), 'Base', money), {
    title: 'Сеть Base: пополнение 30.00 USDC ждёт твоего решения.',
    advice: 'Оценка риска отправителя не ниже порога сети. Оценка риска 85, High. Проверь отправителя в обозревателе блоков и MistTrack, затем '
      + 'на «Главной» кабинета зачисли пополнение или заморозь его.' });
  assert.match(chainAlertText(alert({ deposit: 'base:0x1:3', units: '5000000', token: 'USDT', cause: 'no-answer', error: 'http-500' }), 'Base', money).advice,
    /^MistTrack не ответил за час\. Код ответа: http-500\. Проверь ключ MistTrack/);
  for (const text of Object.values(CHAIN_DEPOSIT_HOLD_TEXT)) assert.ok(!text.includes('\u2014'));
  for (const text of ['Перевод проверяется', 'Перевод на проверке у администратора', 'Перевод не принят, деньги заморожены', 'Перевод найден', 'Перевод не принят',
    'Касса проверяет, откуда пришли деньги. Обычно это занимает несколько минут, потом сумма зачислится. Кассу можно закрыть.',
    'Администратор проверит, откуда пришли деньги, и решит, зачислить ли перевод. До решения сумма не зачисляется на баланс. Статус виден в истории.',
    'Администратор не принял этот перевод после проверки. Сумма не зачислена на баланс.']) {
    assert.ok(cashierEnglish[text], text);
    assert.ok(!/[а-яё\u2014]/i.test(cashierEnglish[text]), cashierEnglish[text]);
  }
});
