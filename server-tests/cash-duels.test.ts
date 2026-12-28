import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../server/database';
import { DemoWalletStore } from '../server/demoWallet';
import { demoBalanceUnits, demoReservedUnits } from '../server/demoWalletAmounts';
import { ProgressionStore } from '../server/progression/store';
import { instrumentProgressionPvpLedger } from '../server/progression/sources';
import { VirtualPvpLedger } from '../server/pvp/virtual-wallet';
import { virtualPvpCommand } from '../server/pvp/virtual-service';
import { CommonCombatWallet } from '../server/commonCombatWallet';
import { CashGames, type CashPayments } from '../server/cash/store';
import { CashDuels } from '../server/cash/duels';
import { RiskStore } from '../server/risk/store';
import { CASH_DAY, CASH_DUEL_LOSS, CASH_DUEL_STAKE, MIXED_BALANCES, oneSidedWinner } from '../src/shared/cashClub';
import { VIRTUAL_PVP_SCOPE, validVirtualPvpWallet, type PvpSnapshot } from '../src/shared/pvp';

// Games against other players on the money of the cashier: both ledgers in PostgreSQL, the real matches and fights; only the answer of the
// payment service about deposits that are not final is fake. Everywhere the money of the players and the 5 % of the casino add up.

const USD = 1_000_000, ROOM = 'cash-duels';
const units = (usd: number) => String(Math.round(usd * USD));
const event = () => createHash('sha256').update(randomUUID()).digest('hex');

async function fixture(options: { cash?: Record<'a' | 'b', number>; play?: Record<'a' | 'b', number>; games?: boolean } = {}) {
  const game = new PostgresDatabase(':memory:'), cashDb = new PostgresDatabase(':memory:'), a = randomUUID(), b = randomUUID();
  await game.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  for (const id of [a, b]) await game.prepare('INSERT INTO accounts VALUES(?)').run(id);
  const clock = { offset: 0 }, now = () => Date.now() + clock.offset;
  const wallet = new DemoWalletStore(game, undefined, now); await wallet.ready;
  for (const [id, amount] of [[a, options.play?.a], [b, options.play?.b]] as const) if (amount) await wallet.operate(id, { id: randomUUID(), kind: 'deposit', amount });
  const cash = new CashGames({} as CashPayments, { db: cashDb, now }); await cash.ready;
  const progression = new ProgressionStore(game, { prerequisite: wallet.ready });
  const unsettled = new Map<string, bigint>(), service = { up: true, asked: 0 };
  const start = (games = true) => new CashDuels({ game, ready: progression.ready, progression, schema: cashDb.schema, now, cash: games ? cash : undefined,
    play: instrumentProgressionPvpLedger(game, new VirtualPvpLedger(game, wallet), progression),
    unsettled: async id => { service.asked++; if (!service.up) throw new Error('no answer'); return unsettled.get(id) ?? 0n; } });
  const duels = start(); await duels.started;
  const deposit = async (id: string, usd: number) => { clock.offset += 1; await cash.deposit(id, event(), BigInt(units(usd))); clock.offset += 1; };
  for (const [id, amount] of [[a, options.cash?.a], [b, options.cash?.b]] as const) if (amount) await deposit(id, amount);
  const aa = { accountId: a, name: 'Анна', roomId: ROOM }, bb = { accountId: b, name: 'Борис', roomId: ROOM };
  const people = [aa, bb].map(p => ({ accountId: p.accountId, name: p.name, connected: true, available: true }));
  await duels.pvp.syncRoom(ROOM, people, now());
  const money = async (id: string) => await demoBalanceUnits(cashDb, id) / 100, test = async (id: string) => await demoBalanceUnits(game, id) / 100;
  /** An invitation, its acceptance and both players ready: the way of every game with an offered stake. */
  const ask = (stake: number, gameId = 'durak', from = aa, to = bb) => duels.command(from, { id: randomUUID(), action: 'invite', gameId, targetId: to.accountId, stakeUnits: units(stake) }, now());
  const answer = (id: string, who = bb) => duels.command(who, { id: randomUUID(), action: 'accept', challengeId: id }, now());
  const ready = async (id: string, who: typeof aa) => {
    for (const p of [a, b]) await duels.check(p).catch(() => {});
    return duels.command(who, { id: randomUUID(), action: 'duel-ready', challengeId: id, termsRevision: 0 }, now());
  };
  const play = async (stake: number, gameId = 'durak') => {
    const asked = await ask(stake, gameId), id = asked.active!.id;
    await answer(id); await ready(id, aa);
    const started = await ready(id, bb); assert.equal(started.active!.status, 'playing');
    return id;
  };
  const resign = (id: string, who: typeof aa) => duels.command(who, { id: randomUUID(), action: 'resign', challengeId: id }, now());
  return { game, cashDb, a, b, aa, bb, people, wallet, cash, progression, duels, start, unsettled, service, clock, now, deposit, money, test, ask, answer, ready, play, resign,
    async close() { for (const db of [game, cashDb]) { await db.dropSchema().catch(() => {}); await db.close(); } } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const scenario = (name: string, options: Parameters<typeof fixture>[0], run: (f: Fixture) => Promise<void>) => test(name, async () => {
  const f = await fixture(options); try { await run(f); } finally { await f.close(); }
});
const refused = (text: RegExp, status = 409) => (error: unknown) => { assert.match((error as Error).message, text); assert.equal((error as { status?: number }).status, status); return true; };

scenario('10 $ against 10 $: the winner gets 19 $, the casino 1 $, and the test balance is not touched', { cash: { a: 100, b: 100 }, play: { a: 500, b: 500 } }, async f => {
  const id = await f.play(10);
  assert.deepEqual([await f.money(f.a), await f.money(f.b)], [90, 90]);
  assert.equal(await demoReservedUnits(f.cashDb, f.a), 1900, 'the cashier sees an open round');
  const end = await f.resign(id, f.bb);
  assert.equal(end.active!.winnerId, f.a);
  assert.deepEqual([await f.money(f.a), await f.money(f.b)], [109, 90]);
  assert.deepEqual([await f.test(f.a), await f.test(f.b)], [500, 500]);
  const bank = await f.cashDb.prepare('SELECT * FROM virtual_pvp_banks WHERE match_id=?').get(id);
  assert.equal(Number(bank!.fee_units), 100); assert.equal(bank!.state, 'settled');
  assert.equal((await f.game.prepare('SELECT 1 FROM virtual_pvp_banks').all()).length, 0);
  assert.equal(await demoReservedUnits(f.cashDb, f.a), 0);
  // Both players get the experience of a paid game.
  const outbox = await f.game.prepare("SELECT DISTINCT account_id FROM progression_outbox WHERE account_id IN (?,?)").all(f.a, f.b);
  assert.equal(outbox.length, 2);
});

scenario('on the test balance everything stays as it was', { play: { a: 200, b: 200 } }, async f => {
  const id = await f.play(100); await f.resign(id, f.aa);
  assert.deepEqual([await f.test(f.a), await f.test(f.b)], [100, 290]);
  assert.equal((await f.game.prepare('SELECT 1 FROM cash_pvp_matches').all()).length, 0);
  assert.equal((await f.cashDb.prepare('SELECT 1 FROM virtual_pvp_banks').all()).length, 0);
});

scenario('a draw, a lost connection and a stopped server give the stakes back without commission', { cash: { a: 50, b: 50 } }, async f => {
  const drawn = await f.play(10, 'pool');
  await f.duels.pvp.adjudicate(ROOM, drawn, null, 'draw', f.now()); assert.deepEqual([await f.money(f.a), await f.money(f.b)], [50, 50]);
  const lost = await f.play(10);
  assert.equal(await f.money(f.a), 40);
  // Nobody watches the room any more: the sweep of the next process returns both stakes.
  const next = f.start(); await next.started;
  f.clock.offset += 600_000; await next.pvp.sweep(f.now());
  assert.deepEqual([await f.money(f.a), await f.money(f.b)], [50, 50]);
  assert.equal((await f.cashDb.prepare('SELECT state FROM virtual_pvp_banks WHERE match_id=?').get(lost))!.state, 'refunded');
});

scenario('a match with the money of the cashier ends with it also while the cash games are switched off', { cash: { a: 50, b: 50 }, play: { a: 30, b: 30 } }, async f => {
  await f.play(10);
  const off = f.start(false); await off.started;
  f.clock.offset += 600_000; await off.pvp.sweep(f.now());
  assert.deepEqual([await f.money(f.a), await f.money(f.b)], [50, 50]);
  assert.deepEqual([await f.test(f.a), await f.test(f.b)], [30, 30]);
});

scenario('test money is never played against the money of the cashier', { cash: { a: 50, b: 0 }, play: { a: 100, b: 100 } }, async f => {
  await assert.rejects(f.ask(10), refused(/разные балансы/));
  await assert.rejects(f.ask(10, 'durak', f.bb, f.aa), refused(/разные балансы/));
  assert.equal((await f.game.prepare('SELECT 1 FROM pvp_matches').all()).length, 0, 'a refusal leaves no offer');
  // An offer for anyone stays with players of the same balance.
  const table = await f.duels.command(f.aa, { id: randomUUID(), action: 'invite', gameId: 'durak', targetId: null, stakeUnits: units(10) }, f.now());
  const seen = f.duels.shown(f.b, await f.duels.pvp.snapshot(f.bb, f.now()));
  assert.equal(seen.money, 'play'); assert.deepEqual(seen.otherBalance, [table.active!.id]);
  assert.equal(f.duels.shown(f.a, await f.duels.pvp.snapshot(f.aa, f.now())).money, 'cash');
  await assert.rejects(f.answer(table.active!.id), refused(/разные балансы/));
  assert.equal((await f.duels.pvp.snapshot(f.aa, f.now())).active!.status, 'open');
  assert.deepEqual([await f.money(f.a), await f.test(f.a), await f.test(f.b)], [50, 100, 100]);
  // The same game and stake on the other balance is an offer of its own, not an answer to the waiting one.
  const own = await f.duels.command(f.bb, { id: randomUUID(), action: 'invite', gameId: 'durak', targetId: null, stakeUnits: units(10) }, f.now());
  assert.equal(own.active!.creatorId, f.b); assert.equal(own.active!.status, 'open'); assert.notEqual(own.active!.id, table.active!.id);
});

scenario('the same offer of a player with the same balance is accepted, as before', { cash: { a: 50, b: 50 } }, async f => {
  const offer = (who: typeof f.aa) => f.duels.command(who, { id: randomUUID(), action: 'invite', gameId: 'durak', targetId: null, stakeUnits: units(10) }, f.now());
  const first = await offer(f.aa), second = await offer(f.bb);
  assert.equal(second.active!.id, first.active!.id); assert.equal(second.active!.status, 'arriving');
});

scenario('a fight dearer than the limit is refused when the stake is chosen', { cash: { a: 50, b: 0 }, play: { a: 0, b: 200 } }, async f => {
  assert.match(f.duels.tooDear(f.a, 100)!, /до 50 \$/); assert.equal(f.duels.tooDear(f.a, 50), undefined);
  assert.equal(f.duels.tooDear(f.b, 100), undefined, 'the test balance keeps its stakes'); assert.equal(f.duels.tooDear(f.a, 'x'), undefined);
});

scenario('a player who pays in between an agreement and its start is refused with nothing charged', { cash: { a: 50, b: 0 }, play: { a: 100, b: 100 } }, async f => {
  // Both held on their own balance at the first stake: the money of the match is that of the first one, the second has the other.
  const match = { matchId: randomUUID(), gameId: 'durak', stakeUnits: units(10) }, ledger = Reflect.get(f.duels.pvp, 'ledger');
  await f.duels.check(f.a);
  await assert.rejects(f.game.transaction(async () => { await ledger.pvpHold(f.a, match, f.now()); await ledger.pvpHold(f.b, match, f.now()); }), refused(new RegExp(MIXED_BALANCES.slice(0, 20))));
  await assert.rejects(f.game.transaction(async () => { await ledger.pvpHold(f.b, match, f.now()); await ledger.pvpHold(f.a, match, f.now()); }), refused(/разные балансы/));
  assert.deepEqual([await f.money(f.a), await f.test(f.b)], [50, 100]);
  assert.equal((await f.game.prepare('SELECT 1 FROM cash_pvp_matches').all()).length, 0);
  // A stake taken before the first deposit is found again on its own balance.
  await f.game.transaction(() => ledger.pvpHold(f.b, match, f.now())); await f.deposit(f.b, 20);
  await f.game.transaction(() => ledger.pvpHold(f.b, match, f.now()));
  assert.deepEqual([await f.test(f.b), await f.money(f.b)], [90, 20]);
  await assert.rejects(f.ask(5, 'durak', f.bb, f.aa).then(async offer => { await f.answer(offer.active!.id, f.aa); await f.ready(offer.active!.id, f.aa); return f.ready(offer.active!.id, f.bb); }), refused(/не закончил|текущую ставку/));
  await ledger.pvpFinish(f.b, { matchId: match.matchId, winnerId: null, reason: 'cancel' }, f.now());
  assert.deepEqual([await f.test(f.b), await f.money(f.b)], [100, 20]);
});

scenario('an offer made on the test balance never becomes a stake of the money that arrived later', { cash: { a: 0, b: 50 }, play: { a: 100, b: 100 } }, async f => {
  const service = virtualPvpCommand(f.duels.pvp, f.duels), sync = () => service(f.a, 'pvp-sync', { roomId: ROOM, people: f.people });
  const table = () => f.duels.command(f.aa, { id: randomUUID(), action: 'invite', gameId: 'durak', targetId: null, stakeUnits: units(10) }, f.now());
  const untouched = async (cash: number) => assert.deepEqual([await f.money(f.a), await f.test(f.a), await f.money(f.b), await f.test(f.b)], [cash, 100, 50, 100]);
  const offer = (await table()).active!;
  await f.deposit(f.a, 20);
  // Both use the money of the cashier now, and the hall has not looked yet.
  await assert.rejects(f.answer(offer.id), refused(/Баланс для игр сменился у одного из игроков/));
  assert.equal((await f.duels.pvp.snapshot(f.aa, f.now())).active!.status, 'open', 'a refusal changes nothing');
  assert.equal((await sync()).value.matches.length, 0);
  const seen = (await f.duels.pvp.snapshot(f.aa, f.now())).active!; assert.deepEqual([seen.id, seen.status, seen.reason], [offer.id, 'cancelled', 'cancel']);
  await untouched(20);
  // The next offer is for the new balance and is played with it.
  const next = (await table()).active!; await sync(); await f.answer(next.id); await f.ready(next.id, f.aa);
  assert.equal((await f.ready(next.id, f.bb)).active!.status, 'playing'); assert.deepEqual([await f.money(f.a), await f.test(f.a), await f.money(f.b)], [10, 100, 40]);
  await sync(); assert.equal((await f.duels.pvp.snapshot(f.aa, f.now())).active!.status, 'playing', 'a match with its stakes goes on');
});

scenario('two players who agreed on the test balance and were ready are not charged after their first deposits', { play: { a: 100, b: 100 } }, async f => {
  const agreed = (await f.ask(10)).active!.id; await f.answer(agreed); await f.ready(agreed, f.aa);
  await f.deposit(f.a, 20); await f.deposit(f.b, 20);
  await assert.rejects(f.ready(agreed, f.bb), refused(/Баланс для игр сменился/));
  await f.duels.dropChanged(ROOM, f.now());
  assert.equal((await f.duels.pvp.snapshot(f.bb, f.now())).active!.status, 'cancelled');
  assert.deepEqual([await f.money(f.a), await f.money(f.b), await f.test(f.a), await f.test(f.b)], [20, 20, 100, 100]);
  // The invited player alone has moved: the one who waits is told at once.
  const third = await f.ask(5); await f.duels.dropChanged(ROOM, f.now()); assert.equal((await f.duels.pvp.snapshot(f.aa, f.now())).active!.id, third.active!.id, 'an offer on the same balance stays');
  assert.equal((await f.duels.pvp.snapshot(f.aa, f.now())).active!.status, 'open');
});

scenario('an offer from a page that still shows the other balance is refused', { cash: { a: 50, b: 50 } }, async f => {
  const offer = (shown?: 'cash' | 'play') => f.duels.command(f.aa, { id: randomUUID(), action: 'invite', gameId: 'durak', targetId: null, stakeUnits: units(10) }, f.now(), undefined, shown);
  await assert.rejects(offer('play'), refused(/Баланс для игр сменился/));
  assert.equal((await f.game.prepare('SELECT 1 FROM pvp_matches').all()).length, 0); assert.equal((await f.game.prepare('SELECT 1 FROM cash_pvp_offers').all()).length, 0);
  assert.equal((await offer('cash')).active!.status, 'open');
});

scenario('a stake is at most 50 $', { cash: { a: 300, b: 300 } }, async f => {
  await assert.rejects(f.ask(50.1), refused(/до 50 \$/));
  assert.equal((await f.duels.pvp.snapshot(f.aa, f.now())).active, null);
  const id = await f.play(CASH_DUEL_STAKE / 100); await f.resign(id, f.bb);
  assert.deepEqual([await f.money(f.a), await f.money(f.b)], [345, 250]);
});

scenario('a player loses at most 200 $ to other players in 24 hours', { cash: { a: 300, b: 300 } }, async f => {
  for (let i = 0; i < CASH_DUEL_LOSS / CASH_DUEL_STAKE; i++) await f.resign(await f.play(50), f.bb);
  assert.equal(await f.money(f.b), 100);
  await assert.rejects(f.ask(1, 'durak', f.bb, f.aa), refused(/200 \$ за сутки/));
  // The winner is told only that the opponent cannot play.
  const offer = await f.ask(1); await assert.rejects(f.answer(offer.active!.id), refused(/200 \$ за сутки/));
  await f.duels.command(f.aa, { id: randomUUID(), action: 'cancel', challengeId: offer.active!.id }, f.now());
  f.clock.offset += CASH_DAY + 1000; await f.duels.pvp.syncRoom(ROOM, f.people, f.now());
  await f.resign(await f.play(1), f.bb);
  assert.equal(await f.money(f.b), 99);
});

scenario('money of a deposit that is not final yet cannot be staked', { cash: { a: 20, b: 60 } }, async f => {
  // One answer of the cashier serves the steps of an action for a few seconds, so the clock moves on with every change of it.
  const later = async (ms = 6_000) => { f.clock.offset += ms; await f.duels.pvp.syncRoom(ROOM, f.people, f.now()); };
  f.unsettled.set(f.b, BigInt(units(55)));
  await assert.rejects(f.ask(10, 'durak', f.bb, f.aa), refused(/ещё подтверждается сетью/));
  const id = await f.play(5); await f.resign(id, f.aa);
  assert.deepEqual([await f.money(f.a), await f.money(f.b)], [15, 64.5]);
  // Confirmed later.
  f.unsettled.delete(f.b); await later(); await f.resign(await f.play(10), f.aa);
  // The cashier does not answer: no stake is taken on trust, and nothing hangs.
  f.service.up = false; await later(120_000);
  await assert.rejects(f.ask(1), refused(/не успела подтвердить/));
  await assert.rejects(f.duels.check(f.a), /no answer/);
  // Nobody waits for a silent cashier twice: a hall that waits stops the matches of others.
  const asked = f.service.asked; for (const id of [f.a, f.b, f.a]) await assert.rejects(f.duels.check(id), /no answer/);
  assert.equal(f.service.asked, asked);
  f.service.up = true; await later();
  // A deposit after the question is not taken for confirmed money.
  const offer = await f.ask(1); await f.duels.command(f.aa, { id: randomUUID(), action: 'cancel', challengeId: offer.active!.id }, f.now());
  const before = await f.money(f.a); await f.deposit(f.a, 40);
  const ledger = Reflect.get(f.duels.pvp, 'ledger');
  await assert.rejects(ledger.pvpHold(f.a, { matchId: randomUUID(), gameId: 'durak', stakeUnits: units(before + 1) }, f.now()), refused(/ещё подтверждается сетью/));
});

scenario('one stake at a time, and a casino round or a payout cannot use the held money', { cash: { a: 15, b: 15 } }, async f => {
  const ledger = Reflect.get(f.duels.pvp, 'ledger'), match = () => ({ matchId: randomUUID(), gameId: 'durak', stakeUnits: units(6) });
  await f.duels.check(f.a);
  const both = await Promise.allSettled([ledger.pvpHold(f.a, match(), f.now()), ledger.pvpHold(f.a, match(), f.now()),
    f.cash.wallet.operate(f.a, { id: randomUUID(), kind: 'spin', amount: 10 })]);
  const held = both.slice(0, 2).filter(r => r.status === 'fulfilled').length, spun = both[2].status === 'fulfilled';
  assert.ok(held <= 1 && held + Number(spun) >= 1, JSON.stringify(both.map(r => r.status)));
  assert.ok(await f.money(f.a) >= 0);
});

scenario('Mortal Kombat: both stakes at once, 5 % to the casino, and a refusal both players can read', { cash: { a: 60, b: 60 } }, async f => {
  const fight = new CommonCombatWallet(f.duels.combat, id => f.duels.check(id)), id = randomUUID();
  await fight.fund(id, [f.a, f.b], 10); await fight.fund(id, [f.a, f.b], 10);
  assert.deepEqual([await f.money(f.a), await f.money(f.b)], [50, 50]);
  assert.deepEqual(await fight.settle(id, f.b), { winner: f.b, fee: 1, payout: 19 });
  assert.deepEqual([await f.money(f.a), await f.money(f.b)], [50, 69]);
  await assert.rejects(fight.fund(randomUUID(), [f.a, f.b], 100), refused(/до 50 \$/));
  await fight.fund(randomUUID(), [f.a, f.b], 1).then(() => {}); f.clock.offset += 200_000; await f.duels.combat.recoverExpired();
  const poor = randomUUID(); await fight.fund(poor, [f.a, f.b], 10); await fight.settle(poor, f.b);
  await assert.rejects(fight.fund(randomUUID(), [f.a, f.b], 50), refused(/У одного из игроков/));
  const lost = randomUUID(); await fight.fund(lost, [f.a, f.b], 1); const during = await f.money(f.b);
  f.clock.offset += 200_000; await f.duels.combat.recoverExpired();
  assert.equal(await f.money(f.b), during + 1);
});

scenario('the hall sends the cash wallet, notices its changes and answers a refusal so that the page can go on', { cash: { a: 30, b: 30 } }, async f => {
  const service = virtualPvpCommand(f.duels.pvp, f.duels), sync = async () => (await service(f.a, 'pvp-sync', { roomId: ROOM, people: f.people })).value.snapshots as { accountId: string; snapshot: PvpSnapshot }[];
  const command = (who: typeof f.aa, request: object) => service(who.accountId, 'pvp-command', { ...who, request: { id: randomUUID(), walletScope: VIRTUAL_PVP_SCOPE, ...request } });
  await sync(); assert.equal((await sync()).length, 0);
  await f.deposit(f.a, 7);
  const [changed] = await sync(); assert.equal(changed!.accountId, f.a);
  assert.ok(validVirtualPvpWallet(changed!.snapshot.wallet)); assert.equal(Number(changed!.snapshot.wallet.balanceUnits) / USD, await f.money(f.a));
  const poor = await command(f.aa, { action: 'invite', gameId: 'durak', targetId: f.b, stakeUnits: units(45) });
  assert.equal(poor.status, 409); assert.match(poor.value.code, /не хватает денег/);
});

scenario('the owner sees the commission as the result of the casino, and the pairs whose games all end the same way', { cash: { a: 200, b: 200 } }, async f => {
  for (let i = 0; i < 4; i++) await f.resign(await f.play(10), f.bb);
  let [pair] = await f.cash.pairs(); assert.equal(oneSidedWinner(pair!), undefined, 'four games prove nothing');
  await f.resign(await f.play(10), f.bb);
  [pair] = await f.cash.pairs();
  const winner = oneSidedWinner(pair!)!; assert.deepEqual([winner.id, winner.won, winner.net], [f.a, 5, 4500]);
  assert.deepEqual([pair!.games, pair!.today, pair!.stakes], [5, 5, 10000]);
  assert.equal((await f.cash.pairs([f.b])).length, 1); assert.equal((await f.cash.pairs([randomUUID()])).length, 0); assert.equal((await f.cash.pairs([])).length, 0);
  // An open game holds stakes, and neither it nor the prizes are a loss or a win of the casino's own games.
  const before = await f.cash.totals(); await f.play(20);
  assert.deepEqual(await f.cash.totals().then(t => [t.gamesUnits, t.wonUnits]), [before.gamesUnits, before.wonUnits], 'the casino never counts the stakes of an open match as its own');
  const risk = new RiskStore(f.cashDb, f.cash.ready, f.now); assert.equal(await risk.todayNet(0), 0);
  await f.duels.pvp.syncRoom(ROOM, f.people, f.now());
  const all = (await f.cash.play({}))!, chess = all.games.find(g => g.id === 'pvp:durak')!;
  assert.deepEqual([all.totals.rounds, chess.rounds], [6, 6]);
  assert.equal(chess.ggr, units(5 * 1 + 40));
  assert.equal((await f.cash.play({ mode: 'house' }))!.totals.rounds, 0); assert.equal((await f.cash.play({ mode: 'pvp' }))!.totals.rounds, 6);
  f.clock.offset += 8 * CASH_DAY; assert.equal((await f.cash.pairs()).length, 0);
});

test('without the cash games the matches are those of the test balance', async () => {
  const f = await fixture({ play: { a: 20, b: 20 } });
  try {
    const plain = f.start(false); await plain.started;
    const seen = plain.shown(f.a, await plain.pvp.snapshot(f.aa, f.now()));
    assert.equal(seen.money, undefined);
    const asked = await plain.command(f.aa, { id: randomUUID(), action: 'invite', gameId: 'durak', targetId: f.b, stakeUnits: units(100) }, f.now()).catch(error => error);
    assert.ok(asked instanceof Error);
  } finally { await f.close(); }
});
