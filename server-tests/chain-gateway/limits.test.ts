import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../server/database';
import { applySchemaMigration } from '../../server/database-migrations';
import { ChainLimits, type ModuleLimits } from '../../server/chain-gateway/limits';
import { LIMITS_MIGRATION, LIMITS_SHARE_MIGRATION } from '../../server/chain-gateway/limits-schema';
import type { ChainGatewayConfig, ChainNetwork, ChainPayoutSettings } from '../../server/chain-gateway/config';
import type { SafeLimits } from '../../server/chain-gateway/safe';
import { CHAIN_LIMIT_GRACE_MS, CHAIN_LIMIT_UNREAD, chainLimitChangeText, chainLimitFault, chainLimitRange, chainShareDay, chainUsd, type ChainLimitName, type ChainLimitValue } from '../../src/shared/chainLimits';

const USD = 1_000_000n, usd = (n: number) => String(BigInt(Math.round(n * 100)) * 10_000n);
const SAFE: SafeLimits = { minimum: 1n * USD, maximum: 2000n * USD, playerDay: 2000n * USD, casinoDay: 2000n * USD, reserve: 1n, withdrawals: 1, singleBps: 1, playerBps: 1, casinoBps: 5000 };
const casinoShare = 30n * USD;
const PAYOUT = { enabled: true, minUnits: 10n * USD, maxUnits: 500n * USD, playerDailyUnits: 500n * USD, casinoDailyUnits: 2000n * USD, safe: { module: '0x' + 'a'.repeat(40), delay: 86_400 } } as ChainPayoutSettings;
const network = (id: string, name: string, payout?: Partial<ChainPayoutSettings> | null) =>
  ({ id, name, ...(payout === null ? {} : { payout: { ...PAYOUT, ...payout } }) }) as ChainNetwork;

/** The limits on a database of their own, without the rest of the gateway. `safe`: what the payout module shows, null before the first read. */
async function fixture(t: TestContext, networks = [network('base', 'Base')]) {
  const db = new PostgresDatabase(':memory:');
  t.after(async () => { try { await db.dropSchema(); } finally { await db.close(); } });
  await applySchemaMigration(db, LIMITS_MIGRATION);
  await applySchemaMigration(db, LIMITS_SHARE_MIGRATION);
  let clock = Date.UTC(2026, 11, 19, 12);
  const config = { enabled: true, minDepositUnits: 5n * USD, networks, playerDailyWithdrawals: 1 } as ChainGatewayConfig;
  const owner = randomUUID(), limits = new ChainLimits(db, config, () => clock);
  const f = {
    db, config, owner, limits, safe: SAFE as SafeLimits | null | undefined, module: (() => f.safe) as ModuleLimits,
    advance(ms: number) { clock += ms; }, get now() { return clock; },
    value: async (name: ChainLimitName, id = name === 'deposit-min' ? '' : 'base') => (await limits.status(f.module)).values.find(v => v.name === name && v.network === id)!,
    command: (name: ChainLimitName, from: string, to: string, o: Record<string, unknown> = {}) =>
      ({ commandId: randomUUID(), name, network: name === 'deposit-min' ? '' : 'base', fromUnits: from, units: to, reason: '', ...o }),
    set: (name: ChainLimitName, from: string, to: string, o: Record<string, unknown> = {}) => limits.set(owner, f.command(name, from, to, o), f.module),
  };
  return f;
}
const refuses = (run: Promise<unknown>, status: number, text: RegExp) => assert.rejects(run, (error: Error & { status?: number }) => {
  assert.equal(error.status, status, error.message);
  assert.match(error.message, text);
  assert.ok(!error.message.includes('\u2014'), 'no long dash');
  return true;
});

test('a changed limit holds at once, also in a process already running; without a change the settings file does', async t => {
  const f = await fixture(t), other = new ChainLimits(f.db, f.config, () => f.now), [base] = f.config.networks;
  assert.deepEqual(await f.limits.payout(base), { minUnits: 10n * USD, maxUnits: 500n * USD, playerDailyUnits: 500n * USD, casinoShare });
  assert.equal(await f.limits.depositMin(), 5n * USD);
  await f.set('payout-min', usd(10), usd(5));
  await f.set('player-day', usd(500), usd(800));
  await f.set('deposit-min', usd(5), usd(2.5));
  assert.deepEqual(await other.payout(base), { minUnits: 5n * USD, maxUnits: 800n * USD, playerDailyUnits: 800n * USD, casinoShare }, 'one withdrawal may take the whole day');
  assert.equal(await other.depositMin(), 2_500_000n);
  const value = await f.value('player-day');
  assert.deepEqual([value.units, value.startUnits, value.changedAt, value.networkName], [usd(800), usd(500), f.now, 'Base']);
  await f.set('player-day', usd(800), usd(500));
  assert.equal((await f.limits.payout(base)).playerDailyUnits, 500n * USD, 'the newest change holds');
});

test('the cabinet never raises a player above the total of all players or the Safe, whatever is in the database', async t => {
  const f = await fixture(t), [base] = f.config.networks;
  await refuses(f.set('player-day', usd(500), usd(2000.01)), 400, /Больше 2\s000,00 USD нельзя: столько за 24 часа выводят все игроки вместе\./);
  f.safe = { ...SAFE, playerDay: 900n * USD };
  await refuses(f.set('player-day', usd(500), usd(901)), 400, /Больше 900,00 USD не пропустит Safe\. Сначала измени лимит в Safe с телефона\./);
  f.safe = { ...SAFE, maximum: 600n * USD };
  await refuses(f.set('player-day', usd(500), usd(601)), 400, /Больше 600,00 USD не пропустит Safe/);
  await f.set('player-day', usd(500), usd(600));
  assert.equal((await f.value('player-day')).safe, null);
  // The Safe was tightened, or the settings file lowered, after the change: the stricter number is told and holds.
  f.safe = { ...SAFE, maximum: 300n * USD };
  assert.equal((await f.value('player-day')).safe, usd(300));
  f.config.networks[0] = network('base', 'Base', { casinoDailyUnits: 400n * USD });
  assert.deepEqual(await f.limits.payout(f.config.networks[0]), { minUnits: 10n * USD, maxUnits: 400n * USD, playerDailyUnits: 400n * USD, casinoShare });
  assert.equal((await f.value('player-day')).units, usd(400));
  assert.equal((await f.limits.payout(base)).playerDailyUnits, 600n * USD);
});

test('several withdrawals a day: a player gets the count times one withdrawal at most, in the settings and in the Safe', async t => {
  const f = await fixture(t, [network('base', 'Base', { maxUnits: 200n * USD, playerDailyUnits: 1000n * USD })]);
  f.config.playerDailyWithdrawals = 3;
  assert.equal((await f.value('player-day')).units, usd(600));
  f.safe = { ...SAFE, maximum: 250n * USD, withdrawals: 2 };
  assert.deepEqual((await f.value('player-day')).highest, { units: usd(500), reason: 'safe' });
  f.safe = { ...SAFE, maximum: 250n * USD, withdrawals: 5 };
  assert.deepEqual((await f.value('player-day')).highest, { units: usd(750), reason: 'safe' });
});

test('the smallest withdrawal never passes the largest single one, or nobody could withdraw', async t => {
  const f = await fixture(t, [network('base', 'Base', { maxUnits: 200n * USD, playerDailyUnits: 1000n * USD })]);
  f.config.playerDailyWithdrawals = 3;
  await refuses(f.set('payout-min', usd(10), usd(200.01)), 400, /Больше 200,00 USD нельзя: это наибольший один вывод в файле настроек\./);
  f.safe = { ...SAFE, maximum: 150n * USD, withdrawals: 3 };
  await refuses(f.set('payout-min', usd(10), usd(150.01)), 400, /Больше 150,00 USD не пропустит Safe/);
  f.safe = SAFE;
  await f.set('payout-min', usd(10), usd(200));
  const { minUnits, maxUnits } = await f.limits.payout(f.config.networks[0]);
  assert.deepEqual([minUnits, maxUnits], [200n * USD, 200n * USD]);
  // Changed in the cabinet, the player's day is the largest single withdrawal too.
  await f.set('player-day', usd(600), usd(700));
  assert.deepEqual((await f.value('payout-min')).highest, { units: usd(700), reason: 'player-day' });
});

test('the two minimums have a floor of one dollar, the smallest deposit a ceiling against a slip; the payout limits stay in order', async t => {
  const f = await fixture(t);
  await refuses(f.set('deposit-min', usd(5), usd(0.99)), 400, /Меньше 1,00 USD нельзя/);
  await refuses(f.set('deposit-min', usd(5), usd(100.01)), 400, /Больше 100,00 USD нельзя: это защита от лишнего нуля/);
  await refuses(f.set('payout-min', usd(10), usd(0.5)), 400, /Меньше 1,00 USD нельзя/);
  await refuses(f.set('payout-min', usd(10), usd(500.01)), 400, /Больше 500,00 USD нельзя: это предел игрока за 24 часа/);
  await refuses(f.set('player-day', usd(500), usd(9.99)), 400, /Меньше 10,00 USD нельзя: это наименьший вывод/);
  await refuses(f.set('deposit-min', usd(5), '5000001'), 400, /с точностью до цента/);
  await refuses(f.set('deposit-min', usd(5), usd(5)), 400, /Сейчас и так 5,00 USD/);
  f.safe = { ...SAFE, minimum: 3n * USD };
  await refuses(f.set('payout-min', usd(10), usd(2)), 400, /Меньше 3,00 USD не пропустит Safe/);
  await f.set('payout-min', usd(10), usd(3));
  await f.set('deposit-min', usd(5), usd(1));
  await f.set('deposit-min', usd(1), usd(100));
  assert.equal((await f.limits.status(f.module)).changeTotal, 3, 'a refused change leaves nothing');
});

test('before the Safe is read only a tighter limit is taken, so the loss can be cut while the network is down', async t => {
  const f = await fixture(t);
  f.safe = null;
  await refuses(f.set('player-day', usd(500), usd(600)), 400, /Лимиты Safe ещё не прочитаны/);
  await refuses(f.set('payout-min', usd(10), usd(9)), 400, /Лимиты Safe ещё не прочитаны/);
  await f.set('player-day', usd(500), usd(100));
  await f.set('payout-min', usd(10), usd(20));
  assert.deepEqual(await f.limits.payout(f.config.networks[0]), { minUnits: 20n * USD, maxUnits: 100n * USD, playerDailyUnits: 100n * USD, casinoShare });
  // A network that pays without a Safe is bounded by the settings alone.
  f.safe = undefined;
  assert.deepEqual((await f.value('player-day')).highest, { units: usd(2000), reason: 'casino' });
});

test('a command changes one limit once: a replay answers as done, another body, a stale number or a wrong request is refused', async t => {
  const f = await fixture(t), command = f.command('payout-min', usd(10), usd(7), { reason: '  Просьба игроков ' });
  const first = await f.limits.set(f.owner, command, f.module);
  assert.deepEqual([first.replayed, first.change.beforeUnits, first.change.units, first.change.reason, first.change.actorId], [false, usd(10), usd(7), 'Просьба игроков', f.owner]);
  await f.set('payout-min', usd(7), usd(8));
  const again = await f.limits.set(f.owner, command, f.module);
  assert.deepEqual([again.replayed, again.change], [true, first.change], 'a lost answer is repeated and does not bring the old number back');
  assert.equal((await f.value('payout-min')).units, usd(8));
  for (const other of [{ units: usd(6) }, { fromUnits: usd(9) }, { name: 'player-day' }, { reason: 'Другое' }]) {
    await refuses(f.limits.set(f.owner, { ...command, ...other }, f.module), 409, /уже использован/);
  }
  await refuses(f.limits.set(randomUUID(), command, f.module), 409, /уже использован/);
  await refuses(f.set('payout-min', usd(7), usd(9)), 409, /Лимит уже изменили, сейчас 8,00 USD\. Обнови страницу/);
  for (const bad of [{ network: 'polygon' }, { name: 'deposit-min' }]) await refuses(f.set('payout-min', usd(8), usd(9), bad), 400, /Такого лимита нет/);
  for (const bad of [{ name: 'casino-day' }, { units: '-1' }, { units: 9_000_000 }, { units: '9e6' }, { units: '0' }, { fromUnits: '' }, { network: 1 }, { commandId: 'x' }, { reason: null },
    { reason: 'a\nb' }, { reason: 'x'.repeat(501) }, { extra: 1 }]) {
    await refuses(f.set('payout-min', usd(8), usd(9), bad), 400, /Некорректный запрос владельца/);
  }
  for (const bad of [null, [], 'x', undefined]) await refuses(f.limits.set(f.owner, bad, f.module), 400, /Некорректный запрос владельца/);
  await refuses(f.limits.set('owner', f.command('payout-min', usd(8), usd(9)), f.module), 400, /Некорректный запрос владельца/);
  assert.equal((await f.value('payout-min')).units, usd(8));
});

test('two changes at the same moment by one seen number: one holds, the other is refused', async t => {
  const f = await fixture(t);
  let release = () => {}, held = () => {};
  const free = new Promise<void>(done => { release = done; }), taken = new Promise<void>(done => { held = done; });
  // The first change is written and not committed yet when the second one, by the same seen number, arrives.
  const first = f.db.transaction(async () => {
    await f.db.prepare(`INSERT INTO chain_limit_changes(command_id,network,name,before_units,units,actor_id,reason,created_at) VALUES (?,'base','payout-min',?,?,?,'',?)`)
      .run(randomUUID(), usd(10), usd(7), f.owner, f.now);
    held();
    await free;
  }, { lockKey: 'chain-limits' });
  await taken;
  let answer: string | undefined;
  const second = f.set('payout-min', usd(10), usd(8)).then(() => { answer = 'changed'; }, error => { answer = error.message; });
  const waits = async () => Number((await f.db.prepare("SELECT count(*) AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted").get())!.n) > 0;
  while (answer === undefined && !await waits()) await new Promise(next => setTimeout(next, 5));
  release();
  await Promise.all([first, second]);
  assert.match(answer!, /Лимит уже изменили, сейчас 7,00 USD/);
  assert.equal((await f.limits.status(f.module)).changeTotal, 1);
});

test('a raised smallest deposit still credits by the old number for 24 hours, and by the lowest of several', async t => {
  const f = await fixture(t);
  await f.set('deposit-min', usd(5), usd(20));
  assert.deepEqual([await f.limits.depositMin(), await f.limits.creditMin()], [20n * USD, 5n * USD]);
  f.advance(CHAIN_LIMIT_GRACE_MS / 2);
  await f.set('deposit-min', usd(20), usd(30));
  assert.equal(await f.limits.creditMin(), 5n * USD);
  const told = await f.value('deposit-min');
  assert.deepEqual([told.units, told.graceUnits, told.graceUntil], [usd(30), usd(5), f.now + CHAIN_LIMIT_GRACE_MS / 2]);
  f.advance(CHAIN_LIMIT_GRACE_MS / 2);
  assert.equal(await f.limits.creditMin(), 20n * USD, 'the first change is a day old, the second is not');
  f.advance(CHAIN_LIMIT_GRACE_MS / 2);
  assert.equal(await f.limits.creditMin(), 30n * USD);
  assert.deepEqual([(await f.value('deposit-min')).graceUnits, (await f.value('deposit-min')).graceUntil], [null, null]);
  await f.set('deposit-min', usd(30), usd(2));
  assert.equal(await f.limits.creditMin(), 2n * USD, 'a lowered number credits at once');
});

test('the history keeps every change and nothing can rewrite it; the report shows the newest and the totals of all players', async t => {
  const f = await fixture(t, [network('base', 'Base'), network('legacy', 'Legacy', { safe: undefined }), network('deposits', 'Only deposits', null)]);
  for (let i = 0; i < 27; i++) await f.set('deposit-min', i % 2 ? usd(6) : usd(5), i % 2 ? usd(5) : usd(6), { reason: 'Проба ' + i });
  const status = await f.limits.status(n => n.id === 'base' ? SAFE : undefined);
  assert.deepEqual([status.changes.length, status.changeTotal, status.changes[0].reason, status.changes[0].networkName], [25, 27, 'Проба 26', '']);
  assert.deepEqual(status.values.map(v => v.network + ':' + v.name), [':deposit-min', 'base:payout-min', 'base:player-day', 'base:casino-share', 'legacy:payout-min', 'legacy:player-day']);
  assert.deepEqual(status.totals, [
    { network: 'base', networkName: 'Base', units: usd(2000), safeUnits: usd(2000), delaySeconds: 86_400 },
    { network: 'legacy', networkName: 'Legacy', units: usd(2000), safeUnits: null, delaySeconds: null }]);
  f.config.enabled = false;
  const off = await f.limits.status(f.module);
  assert.deepEqual([off.values, off.totals, off.changeTotal], [[], [], 27]);
  for (const bad of [['base', 'deposit-min', 1, 2], ['', 'player-day', 1, 2], ['base', 'casino-day', 1, 2], ['base', 'player-day', 1, 1], ['base', 'player-day', 1, 0],
    ['', 'casino-share', 1, 2], ['base', 'casino-share', 1, 100_000_001]]) {
    await assert.rejects(f.db.prepare('INSERT INTO chain_limit_changes(command_id,network,name,before_units,units,actor_id,reason,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(randomUUID(), ...bad, f.owner, '', f.now), bad.join(' '));
  }
});

test('the share of all players: 30 % until the owner changes it, from 1 % to the share of the module, and only where a Safe pays', async t => {
  const f = await fixture(t, [network('base', 'Base'), network('legacy', 'Legacy', { safe: undefined })]), [base, legacy] = f.config.networks;
  assert.deepEqual([(await f.limits.payout(base)).casinoShare, (await f.limits.payout(legacy)).casinoShare], [30n * USD, null]);
  const start = await f.value('casino-share');
  assert.deepEqual([start.units, start.startUnits, start.lowest, start.highest, start.changedAt],
    [usd(30), usd(30), { units: usd(1), reason: 'share-floor' }, { units: usd(50), reason: 'safe' }, null]);
  assert.equal(chainLimitRange(start, chainUsd), 'Можно от 1 до 50 %.');
  await refuses(f.set('casino-share', usd(30), usd(50.01)), 400, /Больше 50 % не пропустит Safe/);
  await refuses(f.set('casino-share', usd(30), usd(0.99)), 400, /Меньше 1 % нельзя/);
  await refuses(f.set('casino-share', usd(30), usd(30)), 400, /Сейчас и так 30 %\./);
  await refuses(f.set('casino-share', usd(30), '30000001'), 400, /Укажи процент/);
  await refuses(f.set('casino-share', usd(30), usd(40), { network: 'legacy' }), 400, /Такого лимита нет/);
  const { change } = await f.set('casino-share', usd(30), usd(12.5));
  assert.equal(chainLimitChangeText(change, chainUsd), 'Все игроки за 24 часа (Base): 30 → 12,50 %');
  assert.equal((await f.limits.payout(base)).casinoShare, 12_500_000n);
  await refuses(f.set('casino-share', usd(30), usd(20)), 409, /сейчас 12,50 %\. Обнови/);
  // The module was made stricter than the cabinet: the page tells its share. Unread, the share only goes down.
  f.safe = { ...SAFE, casinoBps: 1000 };
  assert.equal((await f.value('casino-share')).safe, usd(10));
  f.safe = null;
  await refuses(f.set('casino-share', usd(12.5), usd(13)), 400, /Лимиты Safe ещё не прочитаны/);
  await f.set('casino-share', usd(12.5), usd(5));
});

test('the day of a share grows with a deposit and does not depend on how the payouts are split', () => {
  assert.deepEqual([chainShareDay(30n * USD, 1000n * USD, 0n), chainShareDay(30n * USD, 2000n * USD, 0n)], [300n * USD, 600n * USD]);
  let balance = 1000n * USD, paid = 0n;
  for (const part of [100n, 150n, 50n]) { assert.ok(paid + part * USD <= chainShareDay(30n * USD, balance, paid)); balance -= part * USD; paid += part * USD; }
  assert.equal(chainShareDay(30n * USD, balance, paid) - paid, 0n);
});

test('the range and the refusal texts of the cabinet', () => {
  const limit = { name: 'player-day', units: usd(10), lowest: { units: usd(1), reason: 'floor' }, highest: { units: null, reason: 'safe' } } as Pick<ChainLimitValue, 'name' | 'units' | 'lowest' | 'highest'>;
  assert.equal(chainLimitRange(limit, chainUsd), CHAIN_LIMIT_UNREAD);
  assert.equal(chainLimitFault(limit, 11n * USD, chainUsd), CHAIN_LIMIT_UNREAD);
  assert.equal(chainLimitFault(limit, 1n * USD, chainUsd), null, 'the bound itself is allowed');
  assert.equal(chainLimitFault({ ...limit, highest: { units: usd(20), reason: 'casino' } }, 20n * USD, chainUsd), null);
  assert.equal(chainLimitRange({ ...limit, highest: { units: usd(20), reason: 'casino' } }, chainUsd), 'Можно от 1,00 до 20,00 USD.');
  assert.deepEqual(['1', '1230000', '2000000000'].map(chainUsd).map(s => s.replace(/\s/g, ' ')), ['0,000001', '1,23', '2 000,00']);
});
