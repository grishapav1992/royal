import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../server/database';
import { DemoWalletStore } from '../server/demoWallet';
import { demoBalanceUnits } from '../server/demoWalletAmounts';
import { ProgressionStore } from '../server/progression/store';
import { CashGames, type CashPayments } from '../server/cash/store';
import { CashFreeSpins, giftDeposits } from '../server/cash/gifts';
import { PromoStore } from '../server/promo/store';
import { CASH_DAY, CASH_GIFT_DAY } from '../src/shared/cashClub';
import { validRewardSpinResult } from '../src/shared/progression';
import type { PromoCampaignRequest } from '../src/shared/promoContract';

// Gifts for players of the money of the cashier: free spins that pay into it, promo codes and the chest. Both ledgers in PostgreSQL.

const USD = 1_000_000, HOUR = 3_600_000;
const event = () => createHash('sha256').update(randomUUID()).digest('hex');

async function fixture(options: { draw?: (max: number) => number } = {}) {
  const game = new PostgresDatabase(':memory:'), cashDb = new PostgresDatabase(':memory:'), a = randomUUID(), b = randomUUID(), test = randomUUID();
  await game.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT,name TEXT)');
  for (const id of [a, b, test]) await game.prepare('INSERT INTO accounts VALUES(?,?,?)').run(id, id + '@example.test', 'Игрок');
  const clock = { offset: 0 }, now = () => Date.now() + clock.offset, blocked = new Set<string>();
  const wallet = new DemoWalletStore(game, undefined, now); await wallet.ready;
  for (const id of [a, b, test]) await wallet.operate(id, { id: randomUUID(), kind: 'deposit', amount: 100 });
  const cash = new CashGames({} as CashPayments, { db: cashDb, now }); await cash.ready;
  const progression = new ProgressionStore(game, { prerequisite: wallet.ready }); await progression.ready;
  const spins = new CashFreeSpins({ game, cash, progression, draw: options.draw, now, assertAllowed: async id => { if (blocked.has(id)) throw new Error('blocked'); } }); await spins.ready;
  /** What the cashier says about the player's operations, and how often it was asked. */
  const cashier = { operations: [] as { id: string; kind: string; creditedUnits: string; createdAt: number }[], asked: 0 };
  const promo = new PromoStore(game, { prerequisite: progression.ready, now, redeemAttemptsPerMinute: 1000, cashSchema: cashDb.schema, cash: { active: id => cash.active(id),
    deposits: giftDeposits(cash, { snapshot: async () => { cashier.asked++; return { state: 'enabled', operations: cashier.operations } as any; } }) } }); await promo.ready;
  /** Money arrives in the games. deposit: the cashier knows it as a deposit; otherwise a withdrawal came back. */
  const arrive = async (id: string, usd: number, deposit = true) => {
    clock.offset += 10;
    if (deposit) cashier.operations.push({ id: randomUUID(), kind: 'deposit', creditedUnits: String(usd * USD), createdAt: now() });
    clock.offset += 10; await cash.deposit(id, event(), BigInt(usd * USD)); clock.offset += 10;
  };
  for (const id of [a, b]) await arrive(id, 10);
  const grant = async (id: string, count: number, cents: number, only?: string) => {
    const reward = randomUUID();
    await game.prepare(`INSERT INTO progression_rewards(id,account_id,location_id,milestone_id,policy_version,type,level,game_id,count,remaining,nominal_units,currency,rules_version,created_at,pool_id)
      VALUES(?,?,?,?,'promo-v1','free_spins',1,?,?,?,?,?,1,?,?)`).run(reward, id, progression.locationId, 'test:' + reward, only ?? '', count, count, String(cents * 10_000),
      progression.environment, now(), only ? null : 'royal-slots-v1');
    return reward;
  };
  const campaign = async (patch: Partial<PromoCampaignRequest>, players: string[]) => {
    const free = patch.type !== 'deposit_bonus', c = await promo.createCampaign(randomUUID(), { id: randomUUID(), code: 'GIFT', type: 'freespin_instant', title: 'Подарок', description: '',
      freeSpinCount: free ? 5 : null, freeSpinStakeUnits: free ? '100000' : null, bonusPercent: free ? null : 100, maxBonusCents: free ? null : 5000,
      minDepositCents: patch.type && patch.type !== 'freespin_instant' ? 2000 : 0, maxDepositCents: null, depositWindowHours: patch.type && patch.type !== 'freespin_instant' ? 24 : null,
      validUntil: now() + 7 * 24 * HOUR, ...patch } as PromoCampaignRequest);
    await promo.issue(randomUUID(), { id: randomUUID(), campaignId: c.id, players }); return c;
  };
  const left = async (id: string) => Number((await game.prepare('SELECT remaining FROM progression_rewards WHERE id=?').get(id))!.remaining);
  const given = async () => Number((await cashDb.prepare("SELECT coalesce(sum(amount_units),0) AS n FROM demo_ledger WHERE source LIKE 'reward:%'").get())!.n);
  return { game, cashDb, a, b, test, wallet, cash, progression, spins, promo, clock, now, blocked, cashier, arrive, grant, campaign, left, given,
    money: async (id: string) => await demoBalanceUnits(cashDb, id), play: async (id: string) => await demoBalanceUnits(game, id),
    async close() { for (const db of [game, cashDb]) { await db.dropSchema().catch(() => {}); await db.close(); } } };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
const scenario = (name: string, run: (f: Fixture) => Promise<void>, options: Parameters<typeof fixture>[0] = {}) => test(name, async () => {
  const f = await fixture(options); try { await run(f); } finally { await f.close(); }
});
const coins = (grantId: string, id = randomUUID()) => ({ id, grantId, gameId: 'royal-coins' });
const refused = (text: RegExp) => (error: unknown) => { assert.match((error as Error).message, text); assert.equal((error as { status?: number }).status, 409); return true; };
/** Every symbol the same: the largest win of Royal Coins, 12 stakes. */
const best = { draw: () => 0 };

scenario('a free spin pays into the money of the cashier once, and the test balance stays as it is', async f => {
  const grant = await f.grant(f.a, 3, 10), request = coins(grant);
  const first = await f.spins.spin(f.a, request);
  assert.ok(validRewardSpinResult(first)); assert.equal(first.payoutUnits, String(120 * 10_000)); assert.equal((first.wallet as { balance: number }).balance, 11.2);
  assert.deepEqual([await f.money(f.a), await f.play(f.a), await f.left(grant)], [1120, 10000, 2]);
  const again = await f.spins.spin(f.a, request);
  assert.equal(again.replayed, true); assert.deepEqual([await f.money(f.a), await f.left(grant)], [1120, 2]);
  const entry = await f.cashDb.prepare("SELECT entry_type,source,amount_units::int AS amount FROM demo_ledger WHERE operation_id=?").get('reward:' + request.id);
  assert.deepEqual({ ...entry }, { entry_type: 'win', source: 'reward:royal-coins', amount: 120 });
  await assert.rejects(f.spins.spin(f.b, coins(grant)), /reward_unavailable/, 'the spins of another player');
}, best);

scenario('all players together win at most 50 $ in 24 hours; a refused spin is saved and works the next day', async f => {
  const mine = await f.grant(f.a, 60, 10), other = await f.grant(f.b, 60, 10);
  // Two players press at once, more often than the limit allows.
  const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => i % 2 ? f.spins.spin(f.a, coins(mine)) : f.spins.spin(f.b, coins(other))));
  const won = results.filter(r => r.status === 'fulfilled').length;
  assert.equal(won, Math.floor(CASH_GIFT_DAY / 120)); assert.equal(await f.given(), won * 120);
  for (const r of results) if (r.status === 'rejected') refused(/на сегодня закончились/)(r.reason);
  assert.equal(await f.left(mine) + await f.left(other), 120 - won, 'a refused spin is not used');
  await assert.rejects(f.spins.spin(f.a, coins(mine)), refused(/на сегодня закончились/));
  f.clock.offset += CASH_DAY + 1000;
  await f.spins.spin(f.a, coins(mine));
}, best);

scenario('a spin whose largest win does not fit is refused before the draw, with what to do', async f => {
  const fruits = (grantId: string) => ({ id: randomUUID(), grantId, gameId: 'royal-fruits' });
  const half = await f.grant(f.a, 5, 50), small = await f.grant(f.a, 5, 10), large = await f.grant(f.a, 5, 500), only = await f.grant(f.a, 5, 50, 'royal-fruits');
  await f.spins.spin(f.a, fruits(small));
  await assert.rejects(f.spins.spin(f.a, fruits(half)), refused(/Royal Fruits может не поместиться.*Royal Coins/));
  await f.spins.spin(f.a, coins(half));
  await assert.rejects(f.spins.spin(f.a, coins(large)), refused(/больше суточного предела/));
  await assert.rejects(f.spins.spin(f.a, { id: randomUUID(), grantId: only }), refused(/больше суточного предела/));
  assert.deepEqual([await f.left(half), await f.left(large), await f.left(only)], [4, 5, 5]);
  await assert.rejects(f.spins.spin(f.a, { id: randomUUID(), grantId: small }), /reward_game_unavailable/);
  f.blocked.add(f.a); await assert.rejects(f.spins.spin(f.a, coins(half)), /blocked/); assert.equal(await f.left(half), 4);
});

scenario('the chest and the codes give free spins, never a percent of a deposit on real money', async f => {
  await f.campaign({ type: 'deposit_bonus', code: 'PERCENT', validUntil: f.now() + 24 * HOUR }, [f.a, f.test]);
  assert.equal((await f.promo.dailyChest(f.a)).state, 'empty'); assert.equal((await f.promo.dailyChest(f.test)).state, 'available');
  await assert.rejects(f.promo.redeem(f.a, 'PERCENT'), refused(/процент к пополнению/));
  assert.equal((await f.promo.list(f.a))[0].status, 'new', 'the refused code is not used');
  assert.equal((await f.promo.redeem(f.test, 'PERCENT')).outcome, 'activated');
  await f.campaign({}, [f.a]);
  const day = (await f.promo.dailyChest(f.a)).dayStartedAt, opened = await f.promo.dailyChest(f.a, day);
  assert.equal(opened.promo!.code, 'GIFT');
  const answer = await f.promo.redeem(f.a, 'GIFT'); assert.equal(answer.outcome, 'rewarded');
  await f.spins.spin(f.a, coins(answer.promo.rewardGrantId!)); assert.equal(await f.money(f.a), 1120);
}, best);

scenario('a code of a percent that waited for a deposit ends with a reason once the money comes from the cashier', async f => {
  await f.campaign({ type: 'deposit_bonus', code: 'PERCENT', validUntil: f.now() + 24 * HOUR }, [f.test]);
  await f.promo.redeem(f.test, 'PERCENT');
  const code = async () => (await f.promo.list(f.test))[0];
  assert.equal(await f.promo.processDeposits(), 0); assert.deepEqual([(await code()).status, (await code()).cashClosedAt], ['activated', undefined], 'without the cashier it waits');
  const play = await f.play(f.test);
  await f.arrive(f.test, 100);
  assert.equal(await f.promo.processDeposits(), 0);
  const closed = await code(); assert.equal(closed.status, 'expired'); assert.ok(Math.abs(closed.cashClosedAt! - f.now()) < 60_000);
  assert.deepEqual((await f.promo.events(closed.id)).at(-1)!.details, { reason: 'cash_balance' });
  assert.deepEqual([await f.money(f.test), await f.play(f.test)], [10_000, play], 'nothing is added to the deposit');
  await assert.rejects(f.promo.redeem(f.test, 'PERCENT'), refused(/процент к пополнению/));
  // A code whose time ran out stays an ordinary expired code.
  await f.campaign({ type: 'freespin_after_dep', code: 'LATE' }, [f.a]); await f.promo.redeem(f.a, 'LATE');
  f.clock.offset += 40 * 24 * HOUR; assert.equal(await f.promo.expire(), 1);
  assert.deepEqual([(await f.promo.list(f.a))[0].status, (await f.promo.list(f.a))[0].cashClosedAt], ['expired', undefined]);
});

scenario('a code that asks for a deposit takes one of the cashier, but not a withdrawal that came back', async f => {
  await f.campaign({ type: 'freespin_after_dep' }, [f.a, f.test]);
  const code = async (id: string) => (await f.promo.list(id))[0];
  await f.promo.redeem(f.a, 'GIFT'); await f.promo.redeem(f.test, 'GIFT');
  assert.equal(await f.promo.processDeposits(), 0); assert.equal(f.cashier.asked, 0, 'nothing arrived, so nobody is asked');
  await f.arrive(f.a, 30, false);
  assert.equal(await f.promo.processDeposits(), 0); await f.promo.processDeposits(); assert.equal(f.cashier.asked, 1, 'asked once for one arrival');
  await f.arrive(f.a, 5); assert.equal(await f.promo.processDeposits(), 0, 'less than the code asks for');
  await f.arrive(f.a, 20); assert.equal(await f.promo.processDeposits(), 1);
  assert.equal((await code(f.a)).status, 'rewarded'); assert.equal((await f.game.prepare("SELECT remaining FROM progression_rewards WHERE account_id=?").get(f.a))!.remaining, 5);
  // The first deposit of a player who had only the test balance until now.
  await f.arrive(f.test, 25); assert.equal(await f.promo.processDeposits(), 1); assert.equal((await code(f.test)).status, 'rewarded');
  // One deposit serves one code.
  await f.campaign({ type: 'freespin_after_dep', code: 'SECOND' }, [f.a]); await f.promo.redeem(f.a, 'SECOND');
  assert.equal(await f.promo.processDeposits(), 0);
});
