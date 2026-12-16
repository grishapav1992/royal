import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import { createRiskScorer } from '../../server/payments/runtime';
import { depositAddressForAccount } from '../../server/chain-gateway/address';
import { chainGatewayConfig, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore, RISK_ANSWER_MS, RISK_CACHE_MS, RISK_CALLS_PER_STEP, depositOperationId } from '../../server/chain-gateway/deposits';
import { MistTrackScorer, RiskError, type RiskScorer } from '../../server/chain-gateway/payout-checks';
import { addressTopic, TRANSFER_TOPIC, type ChainLog, type ChainReader, type LogFilter } from '../../server/chain-gateway/rpc';
import { CHAIN_DEPOSIT_HOLD_TEXT, chainAlertText, chainAttention, type ChainAlertRow, type ChainGatewayStatus } from '../../src/shared/chainGatewayAdmin';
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

async function fixture(o: { network?: Partial<ChainNetwork>; chain?: number; scorer?: RiskScorer | null } = {}) {
  const db = new PostgresDatabase(':memory:');
  databases.push(db);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  const nowpayments = new Proxy({}, { get() { return () => { throw new Error('must not call NOWPayments'); }; } }) as CryptoProvider;
  let clock = Date.UTC(2026, 11, 16, 12);
  const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, nowpayments, outbox.ready, () => clock, undefined,
    change => outbox.record(change), true);
  const chain = new FakeChain(), primary = new FakeReader(chain, o.chain), secondary = new FakeReader(chain, o.chain), lines: string[] = [];
  const scorer = new FakeScorer();
  const config: ChainGatewayConfig = { enabled: true, minDepositUnits: 1_000_000n, networks: [network(o.network)] };
  const store = new ChainDepositStore(wallet, config, () => ({ primary, secondary }), () => clock, message => lines.push(message));
  store.useRiskScorer(o.scorer === undefined ? scorer : o.scorer);
  await store.ready;
  const net = config.networks[0].id, owner = randomUUID();
  const f = {
    db, store, chain, scorer, lines, config, net, owner,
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

  // A small transfer is scored too: from the risky sender it waits (the score comes from the cache), from a clean one it is pooled.
  const small = await f.send(player, 600_000n, RISKY);
  assert.equal((await f.check(small))?.state, 'review');
  assert.deepEqual(f.scorer.calls, [BORDER, RISKY], 'the risky sender was scored once');
  const tiny = await f.send(player, 300_000n, CLEAN);
  assert.equal((await f.deposit(tiny))?.state, 'below_minimum');
  assert.equal((await f.store.snapshot(player)).pooledUnits, '300000', 'held money is not in the pool');

  // The player sees both held deposits as waiting for the administrator; the owner's report counts them.
  const listed = (await f.store.snapshot(player)).deposits;
  assert.deepEqual(listed.map(d => [d.units, d.state]).sort(), [['25000000', 'credited'], ['300000', 'below_minimum'], ['30000000', 'held'], ['600000', 'held']]);
  const status = await f.store.status();
  assert.deepEqual(status.networks[0].risk, { mode: 'misttrack', holdScore: 71, checking: 0, review: 2, frozen: 0, units: '30600000', addresses: 1 });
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
  const parse = (file: object) => chainGatewayConfig(env, () => JSON.stringify(file));
  assert.deepEqual(parse(net('base', 8453, { mode: 'misttrack', holdScore: 71 })).networks[0].depositRisk, { mode: 'misttrack', holdScore: 71 });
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

test('owner and player texts: the alert names amount and cause, the cashier states have English', () => {
  const alert = (params: Record<string, string | number>): ChainAlertRow => ({ id: 1, day: '2026-12-16', network: 'base', key: 'deposit-held:x', code: 'deposit-held',
    params, firstAt: 0, lastAt: 0, repeats: 1 });
  const money = (units: string) => (Number(units) / 1e6).toFixed(2);
  assert.deepEqual(chainAlertText(alert({ deposit: 'base:0x1:3', units: '30000000', token: 'USDC', cause: 'score', score: 85, level: 'High' }), 'Base', money), {
    title: 'Сеть Base: пополнение 30.00 USDC ждёт твоего решения.',
    advice: 'Оценка риска отправителя не ниже порога сети. Оценка риска 85, High. Проверь отправителя в обозревателе блоков и MistTrack, затем в списке '
      + '«Пополнения на проверке» зачисли пополнение или заморозь его.' });
  assert.match(chainAlertText(alert({ deposit: 'base:0x1:3', units: '5000000', token: 'USDT', cause: 'no-answer', error: 'http-500' }), 'Base', money).advice,
    /^MistTrack не ответил за час\. Код ответа: http-500\. Проверь ключ MistTrack/);
  for (const text of Object.values(CHAIN_DEPOSIT_HOLD_TEXT)) assert.ok(!text.includes('\u2014'));
  for (const text of ['Перевод проверяется', 'Перевод на проверке у администратора', 'Перевод не принят, деньги заморожены', 'Перевод найден', 'Перевод не принят',
    'Касса проверяет, откуда пришли деньги. Обычно это занимает несколько минут, потом сумма зачислится. Кассу можно закрыть.',
    'Администратор проверит, откуда пришли деньги, и решит, зачислить ли перевод. Деньги не потеряются. Статус виден в истории.',
    'Администратор не принял этот перевод после проверки. Сумма не зачислена на баланс.']) {
    assert.ok(cashierEnglish[text], text);
    assert.ok(!/[а-яё\u2014]/i.test(cashierEnglish[text]), cashierEnglish[text]);
  }
});
