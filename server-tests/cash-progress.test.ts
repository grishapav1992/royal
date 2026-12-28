import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../server/database';
import { DemoWalletStore } from '../server/demoWallet';
import { demoBalanceUnits } from '../server/demoWalletAmounts';
import { ProgressionStore } from '../server/progression/store';
import { instrumentProgressionPvpLedger, instrumentProgressionWallet } from '../server/progression/sources';
import { CashGames, type CashPayments } from '../server/cash/store';
import { CashDuels } from '../server/cash/duels';
import { CashProgress } from '../server/cash/progress';
import { cashFines } from '../server/cash/fines';
import { ClubSanctionStore } from '../server/clubSanctions';
import { CosmicCrewError, CosmicCrewStore } from '../server/cosmicCrew';
import { VirtualPvpLedger } from '../server/pvp/virtual-wallet';
import { COSMIC_CREW_GAME } from '../src/shared/cosmicCrew';
import { seededRandom } from '../src/shared/draconaMath';

// Levels, collections and the club fine for players of the money of the cashier. Both ledgers in PostgreSQL and the real games.

const USD = 1_000_000, XP = 100;
const event = () => createHash('sha256').update(randomUUID()).digest('hex');

async function fixture() {
  const game = new PostgresDatabase(':memory:'), cashDb = new PostgresDatabase(':memory:'), a = randomUUID(), b = randomUUID();
  await game.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  for (const id of [a, b]) await game.prepare('INSERT INTO accounts VALUES(?)').run(id);
  const random = seededRandom(7), draw = (max: number) => Math.floor(random() * max);
  const plain = new DemoWalletStore(game, draw), progression = new ProgressionStore(game, { prerequisite: plain.ready });
  const wallet = instrumentProgressionWallet(game, plain, progression); await Promise.all([wallet.ready, progression.ready]);
  for (const id of [a, b]) await wallet.operate(id, { id: randomUUID(), kind: 'deposit', amount: 1000 });
  const cash = new CashGames({} as CashPayments, { db: cashDb, draw }); await cash.ready;
  const deposit = (id: string, usd: number) => cash.deposit(id, event(), BigInt(usd * USD));
  // Played before the levels counted this money.
  await deposit(a, 500); await cash.wallet.operate(a, { id: randomUUID(), kind: 'play', amount: 100, gameId: 'royal-coins', rulesVersion: 1, input: {} });
  const start = () => new CashProgress({ game, cash, progression });
  const progress = start(); await progress.ready;
  const coins = async (id: string, usd: number, on = cash.wallet) => { const op = { id: randomUUID(), kind: 'play', amount: usd, gameId: 'royal-coins', rulesVersion: 1, input: {} }; await on.operate(id, op as never); return op; };
  const xp = async (id: string) => Number((await progression.snapshot(id)).xp) / XP;
  return { game, cashDb, a, b, wallet, cash, progression, progress, start, deposit, coins, xp,
    async close() { for (const db of [game, cashDb]) { await db.dropSchema().catch(() => {}); await db.close(); } } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const scenario = (name: string, run: (f: Fixture) => Promise<void>) => test(name, async () => { const f = await fixture(); try { await run(f); } finally { await f.close(); } });
const mission = (stake: string, mode = 'normal') => ({ id: randomUUID(), action: 'start', gameId: COSMIC_CREW_GAME, stakeUnits: stake, stakePolicyVersion: 1, settings: { luelon: { mode } } });
const round = async (wallet: Fixture['wallet'], id: string, stake: string) => {
  let { session } = await wallet.expansion.operate(id, mission(stake) as never) as any;
  while (session.state === 'active') session = (await wallet.expansion.operate(id, spin(session) as never) as any).session;
};
const spin = (session: any) => ({ id: randomUUID(), action: 'move', gameId: COSMIC_CREW_GAME, sessionId: session.id, move: 'luelon-spin', revision: session.view.luelon.revision });

scenario('a round on the cash balance gives the experience of its stake once, and rounds from before give none', async f => {
  await f.progress.follow(f.a); assert.equal(await f.xp(f.a), 0);
  await f.coins(f.a, 10); await f.coins(f.a, 50); await f.coins(f.a, 10);
  // Several requests at once, and a server that starts again with nothing in its memory.
  const again = f.start(); await again.ready;
  await Promise.all([f.progress.follow(f.a), f.progress.follow(f.a), again.follow(f.a)]); await f.progress.follow(f.a);
  assert.equal(await f.xp(f.a), 70); assert.equal(await f.xp(f.b), 0);
  assert.equal(await demoBalanceUnits(f.game, f.a), 100_000, 'the test balance is as it was');
  // More rounds than one pass reads.
  await f.cashDb.exec(`INSERT INTO demo_operations(account_id,operation_id,kind,amount,result) SELECT '${f.a}','many-'||n,'play',1,'{"gameRound":{"gameId":"royal-coins"}}' FROM generate_series(1,450) n;
    INSERT INTO demo_ledger(account_id,operation_id,kind,amount,balance,created_at,amount_units,balance_units,entry_type,source)
    SELECT '${f.a}','many-'||n,'bet',-1,100,${Date.now()},-100,10000,'bet','royal-coins' FROM generate_series(1,450) n`);
  await f.progress.follow(f.a);
  for (let i = 0; i < 3; i++) await f.progression.processPending(f.a);
  assert.equal(await f.xp(f.a), 520);
});

scenario('an unfinished round counts when it is over and never disturbs the wallet of the test balance', async f => {
  const crew = new CosmicCrewStore(f.game, f.progression.ready, Date.now, f.progress);
  let { session } = await f.cash.wallet.expansion.operate(f.a, mission('10', 'cosmic-chaos') as never) as any;
  assert.equal(session.state, 'active');
  await f.progress.follow(f.a); assert.equal(await f.xp(f.a), 0);
  assert.equal((await f.game.prepare("SELECT count(*)::int AS n FROM progression_rounds WHERE state='pending'").get())!.n, 0);
  await f.wallet.snapshot(f.a);
  const during = await crew.snapshot(f.a); assert.deepEqual([during.points, during.active], [0, true]);
  while (session.state === 'active') session = (await f.cash.wallet.expansion.operate(f.a, spin(session) as never) as any).session;
  // The mission costs 4.00 with its ten spins, and they are one round.
  const after = await crew.snapshot(f.a); assert.deepEqual([after.points, after.active], [3, false]);
  assert.equal(await f.xp(f.a), 4);
  assert.equal((await f.game.prepare('SELECT count(*)::int AS n FROM cash_progress_rounds').get())!.n, 0);
});

scenario('a collection goes on with the points of both balances', async f => {
  const crew = new CosmicCrewStore(f.game, f.progression.ready, Date.now, f.progress); await crew.ready;
  await round(f.wallet, f.b, '10'); assert.equal((await crew.snapshot(f.b)).points, 1);
  await f.deposit(f.b, 100);
  await round(f.cash.wallet, f.b, '100'); assert.equal((await crew.snapshot(f.b)).points, 4);
  await f.game.prepare('UPDATE cosmic_crew_profiles SET points=100 WHERE account_id=?').run(f.b);
  const open = await f.cash.wallet.expansion.operate(f.b, mission('10', 'cosmic-chaos') as never) as any; assert.equal(open.session.state, 'active');
  await assert.rejects(crew.operate(f.b, { action: 'select', characterId: 'silver' } as never), (error: unknown) => error instanceof CosmicCrewError && error.code === 'round-active');
});

scenario('a game with steps counts its stake, and a duel is counted by its own ledger only', async f => {
  const start = { id: randomUUID(), action: 'start', amount: 10, mineCount: 3 };
  const { session } = await f.cash.wallet.mines.operate(f.a, start) as any; assert.equal(session.state, 'active');
  await f.progress.follow(f.a); assert.equal(await f.xp(f.a), 0);
  let current = session;
  for (let cell = 0; current.state === 'active' && cell < 25; cell++) current = (await f.cash.wallet.mines.operate(f.a, { id: randomUUID(), action: 'reveal', sessionId: session.id, cell }) as any).session;
  await f.progress.follow(f.a); assert.equal(await f.xp(f.a), 10);

  await f.deposit(f.b, 100);
  const duels = new CashDuels({ game: f.game, ready: f.progression.ready, progression: f.progression, schema: f.cashDb.schema, cash: f.cash,
    play: instrumentProgressionPvpLedger(f.game, new VirtualPvpLedger(f.game, f.wallet), f.progression), unsettled: async () => 0n }); await duels.started;
  const people = [f.a, f.b].map((accountId, i) => ({ accountId, name: 'Игрок ' + i, connected: true, available: true })), ids = people.map(p => ({ accountId: p.accountId, name: p.name, roomId: 'hall' }));
  await duels.pvp.syncRoom('hall', people, Date.now()); for (const p of ids) await duels.check(p.accountId);
  const id = (await duels.command(ids[0], { id: randomUUID(), action: 'invite', gameId: 'durak', targetId: f.b, stakeUnits: String(5 * USD) }, Date.now())).active!.id;
  await duels.command(ids[1], { id: randomUUID(), action: 'accept', challengeId: id }, Date.now());
  for (const p of ids) await duels.command(p, { id: randomUUID(), action: 'duel-ready', challengeId: id, termsRevision: 0 }, Date.now());
  await f.progress.follow(f.a); await f.wallet.snapshot(f.a);
  await duels.command(ids[1], { id: randomUUID(), action: 'resign', challengeId: id }, Date.now());
  for (const p of [f.a, f.b]) await f.progress.follow(p);
  assert.deepEqual([await f.xp(f.a), await f.xp(f.b)], [15, 5]);
});

scenario('a fault while counting is not an error for the player, and nothing is lost by it', async f => {
  await f.coins(f.a, 10);
  const record = f.progression.recordSettled, log = console.error; let said = 0;
  f.progression.recordSettled = async () => { throw new Error('no connection'); }; console.error = () => { said++; };
  try { await f.progress.catchUp(f.a); } finally { f.progression.recordSettled = record; console.error = log; }
  assert.equal(said, 1); assert.equal(await f.xp(f.a), 0);
  await f.progress.catchUp(f.a); assert.equal(await f.xp(f.a), 10);
});

scenario('the club fine is paid from the cash balance once, with the fine and the debit in one transaction', async f => {
  const club = new ClubSanctionStore(f.game, f.progression.ready); await club.ready;
  const blocked = new Set<string>(), charge = cashFines({ game: f.game, cash: f.cash, assertAllowed: async id => { if (blocked.has(id)) throw new Error('blocked'); } });
  const fines = { pay: (id: string, request: unknown) => club.pay(id, request, undefined, charge) };
  const mark = async (id: string) => (await club.recordViolation(id, { id: randomUUID(), reason: 'spam' })).outcome.sanction;
  const pay = (s: Awaited<ReturnType<typeof mark>>, id = randomUUID()) => ({ id, sanctionId: s.id, revision: s.revision, amountCents: s.amountCents });
  const before = await demoBalanceUnits(f.cashDb, f.a), first = await mark(f.a), request = pay(first);
  blocked.add(f.a); await assert.rejects(fines.pay(f.a, request), /blocked/); blocked.clear();
  assert.ok(await club.active(f.a)); assert.equal(await demoBalanceUnits(f.cashDb, f.a), before);
  const [one, two] = await Promise.all([fines.pay(f.a, request), fines.pay(f.a, request)]);
  assert.deepEqual([one.status, two.status, [one, two].filter(r => r.status === 'paid' && r.replayed).length], ['paid', 'paid', 1]);
  assert.equal(await demoBalanceUnits(f.cashDb, f.a), before - first.amountCents); assert.equal(await demoBalanceUnits(f.game, f.a), 100_000);
  assert.equal(await club.active(f.a), null);
  const entry = await f.cashDb.prepare("SELECT entry_type,amount_units::int AS amount FROM demo_ledger WHERE source='club-fine'").all();
  assert.deepEqual(entry.map(row => ({ ...row })), [{ entry_type: 'bet', amount: -first.amountCents }]);
  await f.progress.follow(f.a); assert.equal(await f.xp(f.a), 0, 'a fine is no round');
  // Not enough money: the fine stays.
  await f.deposit(f.b, 5); const second = await mark(f.b);
  assert.equal((await fines.pay(f.b, pay(second))).status, 'insufficient'); assert.ok(await club.active(f.b)); assert.equal(await demoBalanceUnits(f.cashDb, f.b), 500);
});
