import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../server/database';
import { DemoWalletStore } from '../server/demoWallet';
import { demoBalanceUnits, MAX_DEMO_UNITS, recordDemoUnits, saveDemoUnits } from '../server/demoWalletAmounts';
import { ProgressionStore } from '../server/progression/store';
import { LiveFreeSpinService } from '../server/progression/freeSpins';
import { PromoStore, PROMO_DEPOSIT_GRACE_MS } from '../server/promo/store';
import { FinanceAdminStore } from '../server/admin/store';
import { invitePlayers } from '../server/promo/invitations';
import { promoEmail, sendPromoMail } from '../server/promo/notifier';
import { MailRejectedError } from '../server/mail/unione';
import { MemoryMailer } from '../server/mail/transport';
import { MailSubscriptionStore } from '../server/mail/subscriptions';
import { AdultConfirmationStore } from '../server/adultConfirmations';
import { validProgressionSnapshot } from '../src/shared/progression';
import { promoBonusCents, promoTermsError, type PromoCampaignRequest } from '../src/shared/promoContract';

const HOUR = 3600000;
async function fixture() {
  const db = new PostgresDatabase(':memory:'), player = randomUUID(), other = randomUUID(), noMail = randomUUID();
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT,name TEXT)');
  await db.prepare('INSERT INTO accounts VALUES(?,?,?),(?,?,?),(?,?,?)').run(player, 'Player@Example.test', 'Игрок', other, 'other@example.test', 'Другой', noMail, null, 'Без почты');
  const adults = new AdultConfirmationStore(db.schema, db.ready), mail = new MailSubscriptionStore(db.schema, adults.ready);
  const subscribe = async (account: string, email: string) => {
    await adults.confirm(account); await mail.confirm(await mail.request(account, email, 'test'));
  };
  await subscribe(player, 'Player@Example.test'); await subscribe(other, 'other@example.test');
  let now = Date.now();
  const wallet = new DemoWalletStore(db), progression = new ProgressionStore(db, { prerequisite: wallet.ready });
  const spins = new LiveFreeSpinService(db, wallet, progression, () => 0, () => now); await spins.ready;
  const promo = new PromoStore(db, { prerequisite: progression.ready, now: () => now, redeemAttemptsPerMinute: 1000 }); await promo.ready;
  const admin = randomUUID();
  async function campaign(patch: Partial<PromoCampaignRequest> = {}) {
    const type = patch.type ?? 'freespin_instant';
    const base: PromoCampaignRequest = { id: randomUUID(), code: 'PROMO', type, title: '52 FS on Royal Coins', description: 'Подарок',
      freeSpinCount: type === 'deposit_bonus' ? null : 52, freeSpinStakeUnits: type === 'deposit_bonus' ? null : '100000',
      bonusPercent: type === 'deposit_bonus' ? 100 : null, maxBonusCents: type === 'deposit_bonus' ? 5000 : null,
      minDepositCents: type === 'freespin_instant' ? 0 : 2000, maxDepositCents: null, depositWindowHours: type === 'freespin_instant' ? null : 24,
      validUntil: now + 7 * 24 * HOUR };
    return promo.createCampaign(admin, { ...base, ...patch });
  }
  async function issue(campaignId: string, players: string[], id = randomUUID()) { return promo.issue(admin, { id, campaignId, players }); }
  async function deposit(account: string, cents: number) {
    const op = 'nowpayments-sandbox:' + randomUUID();
    await db.transaction(async () => {
      const balance = await demoBalanceUnits(db, account);
      await saveDemoUnits(db, account, balance + cents);
      await recordDemoUnits(db, account, op, 'deposit', cents, balance + cents, 'nowpayments-sandbox', 'NOWPayments Sandbox');
    }, { lockKey: 'account:' + account });
    return op;
  }
  const status = async (id: string) => String((await db.prepare('SELECT status FROM promo_codes WHERE id=?').get(id))!.status);
  const codeOf = async (account: string) => (await promo.list(account))[0];
  return { db, player, other, noMail, admin, promo, progression, spins, campaign, issue, deposit, status, codeOf,
    advance: (ms: number) => { now += ms; }, sync: () => { now = Date.now() + 1; }, now: () => now, adults, mail, subscribe, close: async () => { await mail.close(); await adults.close(); await db.close(); } };
}

test('terms validation keeps each promo type consistent', () => {
  const now = Date.now(), ok: PromoCampaignRequest = { id: randomUUID(), code: 'PROMO', type: 'freespin_instant', title: 'Подарок', description: '',
    freeSpinCount: 10, freeSpinStakeUnits: '100000', bonusPercent: null, maxBonusCents: null, minDepositCents: 0, maxDepositCents: null,
    depositWindowHours: null, validUntil: now + HOUR };
  assert.equal(promoTermsError(ok, now), null);
  assert.match(promoTermsError({ ...ok, code: 'promo' }, now)!, /заглавными/);
  assert.match(promoTermsError({ ...ok, freeSpinStakeUnits: '123' }, now)!, /номинал/);
  assert.match(promoTermsError({ ...ok, minDepositCents: 100 }, now)!, /условия депозита/);
  assert.match(promoTermsError({ ...ok, validUntil: now - 1 }, now)!, /Срок/);
  assert.match(promoTermsError({ ...ok, type: 'deposit_bonus' }, now)!, /фриспинов/);
  assert.equal(promoBonusCents(10000, { bonusPercent: 150, maxBonusCents: 20000, maxDepositCents: 5000 }), 7500);
  assert.equal(promoBonusCents(333, { bonusPercent: 100, maxBonusCents: 100, maxDepositCents: null }), 100);
});

test('issue creates one personal instance per player, replays by command id and reports unknown players', async () => {
  const f = await fixture(); try {
    const c = await f.campaign();
    const first = await f.issue(c.id, [f.player, 'OTHER@example.test', 'nobody@example.test'], 'a3b3c3d3-0000-4000-8000-000000000001');
    assert.deepEqual([first.created, first.notFound, first.skipped], [2, ['nobody@example.test'], []]);
    const replay = await f.issue(c.id, ['nobody@example.test', 'other@example.test', f.player], 'a3b3c3d3-0000-4000-8000-000000000001');
    assert.equal(replay.replayed, true); assert.equal(replay.created, 2);
    await assert.rejects(f.issue(c.id, [f.player], 'a3b3c3d3-0000-4000-8000-000000000001'), /другим списком/);
    const again = await f.issue(c.id, [f.player]);
    assert.deepEqual([again.created, again.skipped], [0, [f.player]], 'a live instance with the same word is not duplicated');
    const mine = await f.promo.list(f.player);
    assert.equal(mine.length, 1); assert.equal(mine[0].code, 'PROMO'); assert.equal(mine[0].status, 'new');
    assert.notEqual(mine[0].id, (await f.promo.list(f.other))[0].id);
    const events = await f.promo.events(mine[0].id); assert.deepEqual(events.map(e => e.event), ['created']);
  } finally { await f.close(); }
});

test('level preview and issue share eligibility, scope and atomic replay', async () => {
  const f = await fixture(), cash = new PostgresDatabase(':memory:');
  try {
    await new FinanceAdminStore(f.db).ready;
    await cash.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
    const promo = new PromoStore(f.db, { cashSchema: cash.schema, now: f.now });
    const campaignId = (await f.campaign()).id, levels = { min: 1, max: 100 };
    const show = (min = 1, max = 100, page = 1) => promo.preview({ campaignId, levels: { min, max }, page });
    const command = { id: randomUUID(), campaignId, players: [f.player, f.other], levels };
    const scope = f.progression.environment + ':' + f.progression.locationId;
    await f.db.prepare(`INSERT INTO progression_players VALUES(?,?,?,'0','0',100),(?,?,?,'0','0',45)`)
      .run(f.other, scope, f.progression.policy.version, f.player, 'other:place', f.progression.policy.version);
    for (const [min, max] of [[0, 1], [1, 101], [4, 3], [1.5, 2]]) await assert.rejects(show(min, max), /уровни/);
    await assert.rejects(show(1, 100, 0), /предпросмотра/);
    await assert.rejects(promo.issue(f.admin, { ...command, players: ['player@example.test'] }), /предпросмотра/);
    assert.deepEqual((await show(100)).availableIds, [f.other]);
    assert.equal((await show(2, 99)).total, 0);
    assert.equal((await show(1, 1)).rows.find(r => r.id === f.player)?.level, 1);
    assert.equal((await f.db.prepare('SELECT count(*) AS n FROM promo_issues').get())!.n, 0);
    await assert.rejects(promo.issue(f.admin, { ...command, levels: { min: 1, max: 99 } }), /изменился/);
    await cash.prepare('INSERT INTO accounts VALUES(?)').run(f.other);
    // A player of the money of the cashier gets free spins like everybody, but no percent of a deposit.
    assert.equal((await show(100)).rows[0].status, 'available');
    const percent = (await f.campaign({ type: 'deposit_bonus', code: 'PERCENT' })).id;
    assert.equal((await promo.preview({ campaignId: percent, levels: { min: 100, max: 100 }, page: 1 })).rows[0].status, 'cash');
    await assert.rejects(promo.issue(f.admin, { ...command, campaignId: percent, players: [f.other] }), /изменился/);
    await cash.prepare('DELETE FROM accounts WHERE id=?').run(f.other);
    await f.db.prepare('INSERT INTO finance_player_controls VALUES(?,true,?,?,?)').run(f.other, 'test', f.now(), f.admin);
    assert.equal((await show(100)).rows[0].status, 'blocked');
    await assert.rejects(promo.issue(f.admin, command), /изменился/);
    assert.equal((await promo.codes({})).count, 0);
    await f.db.prepare('UPDATE finance_player_controls SET blocked=false').run();
    await invitePlayers(f.db, f.admin, { id: randomUUID(), campaignId, players: ['new@example.test'], adultsOnly: true }, f.now());
    await f.db.prepare('INSERT INTO accounts VALUES(?,?,?)').run(randomUUID(), 'New@example.test', 'Новый');
    assert.equal((await show()).rows.find(r => r.name === 'Новый')?.status, 'invited');
    const results = await Promise.allSettled([promo.issue(f.admin, command), promo.issue(f.admin, { ...command, id: randomUUID() })]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const issued = results.find(r => r.status === 'fulfilled')!;
    assert.equal(issued.value.created, 2);
    const retry = { ...command, id: issued.value.id };
    assert.equal((await promo.issue(f.admin, retry)).replayed, true);
    await assert.rejects(promo.issue(f.admin, { ...retry, levels: { min: 2, max: 100 } }), /другим списком/);
    assert.equal((await promo.codes({})).count, 2);
    assert.deepEqual((await promo.events((await f.codeOf(f.player)).id))[0].details.levels, levels);
    await promo.redeem(f.player, 'PROMO');
    const after = await show();
    assert.deepEqual([after.total, after.available, after.issued], [4, 1, 3]);
    await promo.setCampaignState(campaignId, 'paused');
    await assert.rejects(show(), /недоступен/);
    await assert.rejects(promo.issue(f.admin, { ...command, id: randomUUID() }), /приостановлен/);
  } finally { await cash.close(); await f.close(); }
});

test('preview pages do not truncate the audience; 500 is the limit for a single confirmed group', async () => {
  const f = await fixture(); try {
    await new FinanceAdminStore(f.db).ready;
    const campaignId = (await f.campaign()).id, levels = { min: 1, max: 1 };
    const rows = await f.db.prepare(`INSERT INTO accounts SELECT gen_random_uuid()::text, n||'@example.test', n::text FROM generate_series(1,500) n RETURNING id`).all();
    const page = (page: number) => f.promo.preview({ campaignId, levels, page });
    const first = await page(1), last = await page(21);
    assert.deepEqual([first.total, first.available, first.availableIds, first.rows.length, last.rows.length], [503, 503, undefined, 25, 3]);
    const command = { id: randomUUID(), campaignId, levels, players: rows.map(r => r.id) };
    await assert.rejects(f.promo.issue(f.admin, { ...command, players: [...command.players, f.player] }), /500/);
    assert.equal((await f.promo.issue(f.admin, command)).created, 500);
    assert.equal((await page(1)).availableIds?.length, 3);
  } finally { await f.close(); }
});

test('instant free spins: shared word, any case, only for the owner, granted once into the qualified pool', async () => {
  const f = await fixture(); try {
    const c = await f.campaign();
    await f.issue(c.id, [f.player]);
    await assert.rejects(f.promo.redeem(f.other, 'PROMO'), /не найден/);
    await assert.rejects(f.promo.redeem(f.player, 'WRONG'), /не найден/);
    const result = await f.promo.redeem(f.player, '  promo ');
    assert.equal(result.outcome, 'rewarded'); assert.equal(result.promo.status, 'rewarded');
    await assert.rejects(f.promo.redeem(f.player, 'PROMO'), /уже использован/);
    const snapshot = await f.progression.snapshot(f.player);
    assert(validProgressionSnapshot(snapshot));
    const grant = snapshot.grants.find(g => g.id === result.promo.rewardGrantId)!;
    assert.deepEqual([grant.count, grant.remaining, grant.stakeUnits, grant.poolId], [52, 52, '100000', 'royal-slots-v1']);
    const before = await demoBalanceUnits(f.db, f.player);
    const spin = await f.spins.spin(f.player, { id: randomUUID(), grantId: grant.id, gameId: 'royal-fruits' });
    assert.equal(spin.remaining, 51);
    assert(await demoBalanceUnits(f.db, f.player) >= before, 'a promo spin never debits the wallet');
    assert.equal((await f.progression.audit()).ok, true);
    assert.deepEqual((await f.promo.events(result.promo.id)).map(e => e.event), ['created', 'activated', 'rewarded']);
  } finally { await f.close(); }
});

test('daily chest reveals the existing personal code once across chests, retries and Moscow midnight', async () => {
  const f = await fixture(); try {
    const midnight = Date.UTC(2027, 0, 2, 21);
    f.advance(midnight - 1000 - f.now());
    const first = await f.campaign({ code: 'FIRST', validUntil: f.now() + 48 * HOUR });
    const second = await f.campaign({ code: 'SECOND', freeSpinCount: 7 });
    await f.issue(first.id, [f.other]);
    const day = midnight - 24 * HOUR;
    assert.deepEqual(await f.promo.dailyChest(f.player, day), { dayStartedAt: day, state: 'empty', promo: null });
    await f.issue(first.id, [f.player]);
    const own = await f.codeOf(f.player);
    await f.promo.markSendFailed(own.id, 'offline');
    await f.issue(second.id, [f.player]);
    assert.deepEqual(await f.promo.dailyChest(f.player), { dayStartedAt: day, state: 'available', promo: null });
    const before = await demoBalanceUnits(f.db, f.player);
    const results = await Promise.all(Array.from({ length: 6 }, () => f.promo.dailyChest(f.player, day)));
    for (const r of results) {
      assert.equal(r.state, 'opened'); assert.equal(r.promo?.id, own.id); assert.equal(r.promo?.status, 'send_failed');
    }
    assert.equal((await f.db.prepare('SELECT count(*) AS n FROM promo_daily_chests').get())!.n, 1);
    const list = await f.promo.list(f.player);
    assert.equal(list.length, 2); assert.deepEqual(list.filter(p => p.fromChest).map(p => p.id), [own.id]);
    assert.equal(await demoBalanceUnits(f.db, f.player), before);
    assert.equal((await f.promo.redeem(f.player, 'FIRST')).promo.id, own.id);
    assert.equal((await f.promo.dailyChest(f.player, day)).promo?.status, 'rewarded');
    await assert.rejects(f.promo.redeem(f.player, 'FIRST'), /уже использован/);
    assert.notEqual((await f.promo.dailyChest(f.other, day)).promo?.id, own.id);
    f.advance(1000);
    await assert.rejects(f.promo.dailyChest(f.player, day), /новый день/);
    assert.equal((await f.promo.dailyChest(f.player)).state, 'available');
    assert.equal((await f.promo.dailyChest(f.player, midnight)).promo?.code, 'SECOND');
  } finally { await f.close(); }
});

test('an unavailable or previously activated code does not spend the free attempt', async () => {
  const f = await fixture(); try {
    const day = (await f.promo.dailyChest(f.player)).dayStartedAt;
    for (const code of ['PAUSED', 'CANCEL', 'USED', 'WAITING', 'LATE']) {
      const c = await f.campaign({ code, type: code === 'WAITING' ? 'deposit_bonus' : 'freespin_instant', validUntil: f.now() + HOUR });
      await f.issue(c.id, [f.player]);
      if (code === 'PAUSED') await f.promo.setCampaignState(c.id, 'paused');
      if (code === 'CANCEL') await f.promo.cancel(f.admin, (await f.promo.list(f.player)).find(p => p.code === code)!.id);
      if (code === 'USED' || code === 'WAITING') await f.promo.redeem(f.player, code);
      if (code !== 'LATE') assert.equal((await f.promo.dailyChest(f.player, day)).state, 'empty');
    }
    f.advance(HOUR);
    assert.equal((await f.promo.dailyChest(f.player)).state, 'empty');
    assert.equal((await f.db.prepare('SELECT count(*) AS n FROM promo_daily_chests').get())!.n, 0);
  } finally { await f.close(); }
});

test('parallel redemption of one instance grants exactly one package', async () => {
  const f = await fixture(); try {
    const c = await f.campaign(); await f.issue(c.id, [f.player]);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => f.promo.redeem(f.player, 'PROMO')));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM progression_rewards WHERE account_id=?').get(f.player))!.n), 1);
  } finally { await f.close(); }
});

test('deposit bonus waits for a qualifying deposit inside the window and pays once', async () => {
  const f = await fixture(); try {
    const c = await f.campaign({ type: 'deposit_bonus', code: 'BONUS', title: '100% к депозиту' });
    await f.issue(c.id, [f.player]);
    await f.deposit(f.player, 5000);
    f.sync();
    const activated = await f.promo.redeem(f.player, 'bonus');
    assert.equal(activated.outcome, 'activated'); assert.equal(activated.promo.depositDeadline, f.now() + 24 * HOUR);
    assert.equal((await f.promo.redeem(f.player, 'BONUS')).outcome, 'already_activated');
    assert.equal(await f.promo.processDeposits(), 0, 'a deposit made before activation does not count');
    await f.deposit(f.player, 1000);
    assert.equal(await f.promo.processDeposits(), 0, 'a deposit under the minimum does not count');
    const balance = await demoBalanceUnits(f.db, f.player);
    const op = await f.deposit(f.player, 8000);
    assert.equal(await f.promo.processDeposits(), 1);
    assert.equal(await demoBalanceUnits(f.db, f.player), balance + 8000 + 5000, '100% capped at 50.00');
    assert.equal(await f.promo.processDeposits(), 0);
    const row = (await f.db.prepare('SELECT * FROM promo_codes WHERE account_id=?').get(f.player))!;
    assert.deepEqual([row.status, row.deposit_operation_id, Number(row.bonus_cents)], ['rewarded', op, 5000]);
    const ledger = (await f.db.prepare("SELECT entry_type,source,amount_units FROM demo_ledger WHERE operation_id=?").get('promo:' + row.id))!;
    assert.deepEqual([ledger.entry_type, ledger.source, Number(ledger.amount_units)], ['deposit', 'promo', 5000]);
  } finally { await f.close(); }
});

test('one deposit completes only one of two waiting promos; free spins after deposit go to the pool', async () => {
  const f = await fixture(); try {
    const spins = await f.campaign({ type: 'freespin_after_dep', code: 'SPINS' });
    const bonus = await f.campaign({ type: 'deposit_bonus', code: 'BONUS' });
    await f.issue(spins.id, [f.player]); await f.issue(bonus.id, [f.player]);
    await f.promo.redeem(f.player, 'SPINS'); f.advance(1); await f.promo.redeem(f.player, 'BONUS');
    await f.deposit(f.player, 3000);
    assert.equal(await f.promo.processDeposits(), 1);
    const promos = await f.promo.list(f.player), byCode = Object.fromEntries(promos.map(p => [p.code, p]));
    assert.equal(byCode.SPINS.status, 'rewarded'); assert.equal(byCode.BONUS.status, 'activated');
    assert(validProgressionSnapshot(await f.progression.snapshot(f.player)));
    await f.deposit(f.player, 3000);
    assert.equal(await f.promo.processDeposits(), 1);
    assert.equal((await f.promo.list(f.player)).find(p => p.code === 'BONUS')!.bonusCents, 3000);
  } finally { await f.close(); }
});

test('expiry: unused codes after the date, deposit promos after the window and grace', async () => {
  const f = await fixture(); try {
    const late = await f.campaign({ code: 'LATE', validUntil: f.now() + HOUR });
    const wait = await f.campaign({ type: 'freespin_after_dep', code: 'WAIT' });
    await f.issue(late.id, [f.player]); await f.issue(wait.id, [f.player]);
    await f.promo.redeem(f.player, 'WAIT');
    f.advance(HOUR + 1);
    await assert.rejects(f.promo.redeem(f.player, 'LATE'), /истёк/);
    assert.equal(await f.promo.expire(), 1);
    await assert.rejects(f.promo.redeem(f.player, 'LATE'), /истёк/);
    f.advance(23 * HOUR);
    assert.equal(await f.promo.expire(), 0, 'the grace keeps the window open for a late credited deposit');
    f.advance(PROMO_DEPOSIT_GRACE_MS);
    assert.equal(await f.promo.expire(), 1);
    assert.deepEqual((await f.promo.list(f.player)).map(p => p.status).sort(), ['expired', 'expired']);
  } finally { await f.close(); }
});

test('cancel, paused campaigns and the attempt limit', async () => {
  const f = await fixture(); try {
    const c = await f.campaign(); await f.issue(c.id, [f.player, f.other]);
    const instance = (await f.codeOf(f.player))!;
    await f.promo.cancel(f.admin, instance.id);
    await assert.rejects(f.promo.redeem(f.player, 'PROMO'), /не найден/);
    await assert.rejects(f.promo.cancel(f.admin, instance.id), /ещё не выдана/);
    await f.promo.setCampaignState(c.id, 'paused');
    await assert.rejects(f.promo.redeem(f.other, 'PROMO'), /временно недоступен/);
    const limited = new PromoStore(f.db, { now: f.now, redeemAttemptsPerMinute: 3 }); await limited.ready;
    for (let i = 0; i < 3; i++) await assert.rejects(limited.redeem(f.other, 'NOPE'), /не найден/);
    await assert.rejects(limited.redeem(f.other, 'NOPE'), /Слишком много/);
  } finally { await f.close(); }
});

test('letters: sent once, failures retried later, players without a confirmed address get none', async () => {
  const f = await fixture(); try {
    const c = await f.campaign(); await f.issue(c.id, [f.player, f.other, f.noMail]);
    const mailer = new MemoryMailer(); mailer.failNext = true;
    const first = await sendPromoMail(f.promo, mailer, 'https://club.test');
    assert.deepEqual(first, { sent: 1, failed: 1 });
    assert.equal(mailer.sent.length, 1); assert.match(mailer.sent[0].text, /Твой промокод: PROMO/);
    assert.deepEqual(await sendPromoMail(f.promo, mailer, 'https://club.test'), { sent: 0, failed: 0 }, 'failed letters wait for the retry time');
    f.advance(10 * 60000);
    assert.deepEqual(await sendPromoMail(f.promo, mailer, 'https://club.test'), { sent: 1, failed: 0 });
    const rows = await f.db.prepare('SELECT account_id,status,send_error FROM promo_codes ORDER BY account_id').all();
    assert.equal(rows.find(r => r.account_id === f.noMail)!.status, 'new', 'the code stays in the club');
    assert.match(mailer.sent[0].headers!['List-Unsubscribe'], /^<https:\/\/club\.test\/api\/mail\/unsubscribe\?token=[a-f0-9]{64}>$/);
    assert.equal(mailer.sent[0].headers!['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.match(mailer.sent[0].text, /Отписаться: https:\/\/club\.test\/mail\.html#unsubscribe=[a-f0-9]{64}/);
    assert.equal(rows.filter(r => r.status === 'sent').length, 2);
    await f.promo.redeem(f.player, 'PROMO');
    const html = promoEmail({ promo: (await f.codeOf(f.other))!, email: 'a@b.test', name: '<b>', unsubscribeToken: 'a'.repeat(64) }, 'https://club.test').html;
    assert(!html.includes('<b>,'), 'the player name is escaped');
  } finally { await f.close(); }
});

test('review fixes: claimed letters are not resent, two senders send once', async () => {
  const f = await fixture(); try {
    const c = await f.campaign(); await f.issue(c.id, [f.player, f.other]);
    const claimed = (await f.promo.pendingMessages()).find(m => m.promo.id && m.email.toLowerCase() === 'player@example.test')!;
    assert.equal(await f.promo.claimMessage(claimed.promo.id), true);
    assert.equal(await f.promo.claimMessage(claimed.promo.id), false, 'a claimed letter is held back');
    const mailer = new MemoryMailer();
    const [a, b] = await Promise.all([sendPromoMail(f.promo, mailer, 'https://club.test'), sendPromoMail(f.promo, mailer, 'https://club.test')]);
    assert.equal(a.sent + b.sent, 1); assert.equal(mailer.sent.length, 1, 'only the unclaimed letter goes, and only once');
    assert.equal(mailer.sent[0].to, 'other@example.test');
  } finally { await f.close(); }
});

test('review fixes: late credited deposit counts within grace, blocked accounts wait, wallet limit is recorded', async () => {
  const f = await fixture(); try {
    let allowed = false;
    const guarded = new PromoStore(f.db, { now: f.now, moneyAllowed: async () => allowed }); await guarded.ready;
    const c = await f.campaign({ type: 'freespin_after_dep', code: 'LATE', depositWindowHours: 1 });
    await f.issue(c.id, [f.player]); f.sync(); await f.promo.redeem(f.player, 'LATE');
    const deadline = f.now() + HOUR;
    await f.db.transaction(async () => {
      const balance = await demoBalanceUnits(f.db, f.player);
      await saveDemoUnits(f.db, f.player, balance + 3000);
      await f.db.prepare(`INSERT INTO demo_ledger(account_id,operation_id,kind,amount,balance,created_at,amount_units,balance_units,entry_type,source,game_name)
        VALUES(?,?,'deposit',30,?,?,3000,?,'deposit','nowpayments-sandbox','NOWPayments Sandbox')`)
        .run(f.player, 'nowpayments-sandbox:' + randomUUID(), Math.floor((balance + 3000) / 100), deadline + PROMO_DEPOSIT_GRACE_MS - 1000, balance + 3000);
    }, { lockKey: 'account:' + f.player });
    f.advance(HOUR + PROMO_DEPOSIT_GRACE_MS - 1);
    assert.equal(await guarded.processDeposits(), 0, 'a blocked account does not get the reward');
    allowed = true;
    assert.equal(await guarded.processDeposits(), 1, 'a deposit credited after the deadline but inside the grace counts');

    const bonus = await f.campaign({ type: 'deposit_bonus', code: 'FULL' });
    await f.issue(bonus.id, [f.other]); f.sync(); await f.promo.redeem(f.other, 'FULL');
    await saveDemoUnits(f.db, f.other, MAX_DEMO_UNITS - 2000 - 1000);
    await f.deposit(f.other, 2000);
    assert.equal(await f.promo.processDeposits(), 1);
    const row = (await f.db.prepare("SELECT id,bonus_cents FROM promo_codes WHERE account_id=? AND code='FULL'").get(f.other))!;
    assert.equal(Number(row.bonus_cents), 1000);
    const rewarded = (await f.promo.events(row.id)).find(e => e.event === 'rewarded')!;
    assert.deepEqual([rewarded.details.fullBonusCents, rewarded.details.limitedByWallet], [2000, true]);
  } finally { await f.close(); }
});

test('review fixes: the same player by ID and e-mail gets one instance; grant codes outlive the promo list', async () => {
  const f = await fixture(); try {
    const c = await f.campaign();
    const result = await f.issue(c.id, [f.player, 'player@example.test']);
    assert.deepEqual([result.created, result.skipped, result.notFound], [1, [], []]);
    const redeemed = await f.promo.redeem(f.player, 'PROMO');
    f.advance(40 * 24 * HOUR);
    assert.equal((await f.promo.list(f.player)).length, 0, 'old rewarded promos leave the list');
    assert.deepEqual(await f.promo.grantCodes(f.player), { [redeemed.promo.rewardGrantId!]: 'PROMO' });
  } finally { await f.close(); }
});

test('letters need 18+, consent and a confirmed address; unsubscribing stops a letter that is already queued', async () => {
  const f = await fixture(); try {
    const extra = ['no-consent', 'pending', 'not-adult'].map(name => ({ id: randomUUID(), email: name + '@example.test' }));
    for (const a of extra) await f.db.prepare('INSERT INTO accounts VALUES(?,?,?)').run(a.id, a.email, a.email);
    await f.adults.confirm(extra[0].id); await f.adults.confirm(extra[1].id);
    await f.mail.request(extra[1].id, extra[1].email, 'test');
    await f.mail.confirm(await f.mail.request(extra[2].id, extra[2].email, 'test'));
    const c = await f.campaign(); await f.issue(c.id, [f.player, f.other, ...extra.map(a => a.id)]);
    const queued = await f.promo.pendingMessages();
    assert.deepEqual(queued.map(m => m.email).sort(), ['Player@Example.test', 'other@example.test']);
    const leaving = queued.find(m => m.email === 'other@example.test')!;
    await f.mail.unsubscribe(leaving.unsubscribeToken, 'test');
    assert.equal(await f.promo.claimMessage(leaving.promo.id), false, 'the check repeats right before sending');
    const mailer = new MemoryMailer();
    assert.deepEqual(await sendPromoMail(f.promo, mailer, 'https://club.test'), { sent: 1, failed: 0 });
    assert.equal(mailer.sent[0].to, 'Player@Example.test');
    await f.db.prepare('UPDATE accounts SET email=? WHERE id=?').run('changed@example.test', f.player);
    const next = await f.campaign({ code: 'SECOND' }); await f.issue(next.id, [f.player]);
    assert.deepEqual(await f.promo.pendingMessages(), [], 'a changed address must be confirmed again');
  } finally { await f.close(); }
});

test('a person who left at the mail service is unsubscribed in the club; a bad address only fails the letter', async () => {
  const f = await fixture(); try {
    const c = await f.campaign(); await f.issue(c.id, [f.player, f.other]);
    const mailer = { kind: 'test', send: async ({ to }: { to: string }) => { throw new MailRejectedError(to === 'other@example.test' ? 'complained' : 'invalid', to === 'other@example.test'); } };
    assert.deepEqual(await sendPromoMail(f.promo, mailer, 'https://club.test', token => f.mail.unsubscribe(token, 'mail-service')), { sent: 0, failed: 2 });
    assert.equal(await f.mail.state(f.other), 'unsubscribed'); assert.equal(await f.mail.state(f.player), 'confirmed');
    f.advance(10 * 60000);
    assert.deepEqual((await f.promo.pendingMessages()).map(m => m.email), ['Player@Example.test'], 'no more letters to the person who left');
  } finally { await f.close(); }
});
