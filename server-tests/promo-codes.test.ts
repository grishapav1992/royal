import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../server/database';
import { DemoWalletStore } from '../server/demoWallet';
import { demoBalanceUnits, MAX_DEMO_UNITS, recordDemoUnits, saveDemoUnits } from '../server/demoWalletAmounts';
import { ProgressionStore } from '../server/progression/store';
import { PromoStore, PROMO_DEPOSIT_GRACE_MS } from '../server/promo/store';
import { MemoryPromoMailer, promoEmail, sendPromoMail } from '../server/promo/notifier';
import { validProgressionSnapshot } from '../src/shared/progression';
import { promoBonusCents, promoTermsError, type PromoCampaignRequest } from '../src/shared/promoContract';

const HOUR = 3600000;
async function fixture() {
  const db = new PostgresDatabase(':memory:'), player = randomUUID(), other = randomUUID(), noMail = randomUUID();
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT,name TEXT)');
  await db.prepare('INSERT INTO accounts VALUES(?,?,?),(?,?,?),(?,?,?)').run(player, 'Player@Example.test', 'Игрок', other, 'other@example.test', 'Другой', noMail, null, 'Без почты');
  let now = Date.now();
  const wallet = new DemoWalletStore(db), progression = new ProgressionStore(db, { prerequisite: wallet.ready });
  const promo = new PromoStore(db, { prerequisite: progression.ready, now: () => now, redeemAttemptsPerMinute: 1000 }); await promo.ready;
  const admin = randomUUID();
  async function campaign(patch: Partial<PromoCampaignRequest> = {}) {
    const type = patch.type ?? 'deposit_bonus';
    const base: PromoCampaignRequest = { id: randomUUID(), code: 'PROMO', type, title: 'Бонус', description: 'Подарок',
      bonusPercent: 100, maxBonusCents: 5000,
      minDepositCents: 2000, maxDepositCents: null, depositWindowHours: 24,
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
  return { db, player, other, noMail, admin, promo, progression, campaign, issue, deposit, status, codeOf,
    advance: (ms: number) => { now += ms; }, sync: () => { now = Date.now() + 1; }, now: () => now, close: () => db.close() };
}

test('terms validation keeps each promo type consistent', () => {
  const now = Date.now(), ok: PromoCampaignRequest = { id: randomUUID(), code: 'PROMO', type: 'deposit_bonus', title: 'Подарок', description: '',
    bonusPercent: 100, maxBonusCents: 5000, minDepositCents: 2000, maxDepositCents: null,
    depositWindowHours: 24, validUntil: now + HOUR };
  assert.equal(promoTermsError(ok, now), null);
  assert.match(promoTermsError({ ...ok, code: 'promo' }, now)!, /заглавными/);
  for (const type of ['freespin_instant','freespin_after_dep']) assert(promoTermsError({ ...ok, type }, now));
  assert.match(promoTermsError({ ...ok, validUntil: now - 1 }, now)!, /Срок/);
  assert(promoTermsError({ ...ok, freeSpinCount: 1 }, now));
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

test('only the owner can activate a code and it creates no spin package', async () => {
  const f = await fixture(); try {
    const c = await f.campaign();
    await f.issue(c.id, [f.player]);
    await assert.rejects(f.promo.redeem(f.other, 'PROMO'), /не найден/);
    await assert.rejects(f.promo.redeem(f.player, 'WRONG'), /не найден/);
    const result = await f.promo.redeem(f.player, '  promo ');
    assert.equal(result.outcome, 'activated'); assert(!('rewardGrantId' in result.promo));
    assert.equal((await f.promo.redeem(f.player, 'PROMO')).outcome, 'already_activated');
    const snapshot = await f.progression.snapshot(f.player);
    assert(validProgressionSnapshot(snapshot));
    assert.equal((await f.progression.audit()).ok, true);
    assert.deepEqual(snapshot.grants, []);
    assert.deepEqual((await f.promo.events(result.promo.id)).map(e => e.event), ['created', 'activated']);
  } finally { await f.close(); }
});

test('parallel activation of one instance records one event', async () => {
  const f = await fixture(); try {
    const c = await f.campaign(); await f.issue(c.id, [f.player]);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => f.promo.redeem(f.player, 'PROMO')));
    assert.equal(results.filter(r => r.status === 'fulfilled' && r.value.outcome === 'activated').length, 1);
    assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM progression_rewards WHERE account_id=?').get(f.player))!.n), 0);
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

test('one deposit completes only one of two waiting promos', async () => {
  const f = await fixture(); try {
    const first = await f.campaign({ type: 'deposit_bonus', code: 'FIRST' });
    const bonus = await f.campaign({ type: 'deposit_bonus', code: 'BONUS' });
    await f.issue(first.id, [f.player]); await f.issue(bonus.id, [f.player]);
    await f.promo.redeem(f.player, 'FIRST'); f.advance(1); await f.promo.redeem(f.player, 'BONUS');
    await f.deposit(f.player, 3000);
    assert.equal(await f.promo.processDeposits(), 1);
    const promos = await f.promo.list(f.player), byCode = Object.fromEntries(promos.map(p => [p.code, p]));
    assert.equal(byCode.FIRST.status, 'rewarded'); assert.equal(byCode.BONUS.status, 'activated');
    assert(validProgressionSnapshot(await f.progression.snapshot(f.player)));
    await f.deposit(f.player, 3000);
    assert.equal(await f.promo.processDeposits(), 1);
    assert.equal((await f.promo.list(f.player)).find(p => p.code === 'BONUS')!.bonusCents, 3000);
  } finally { await f.close(); }
});

test('expiry: unused codes after the date, deposit promos after the window and grace', async () => {
  const f = await fixture(); try {
    const late = await f.campaign({ code: 'LATE', validUntil: f.now() + HOUR });
    const wait = await f.campaign({ type: 'deposit_bonus', code: 'WAIT' });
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

test('letters: sent once, failures retried later, players without e-mail are reported', async () => {
  const f = await fixture(); try {
    const c = await f.campaign(); await f.issue(c.id, [f.player, f.other, f.noMail]);
    const mailer = new MemoryPromoMailer(); mailer.failNext = true;
    const first = await sendPromoMail(f.promo, mailer, 'https://club.test');
    assert.deepEqual(first, { sent: 1, failed: 2 });
    assert.equal(mailer.sent.length, 1); assert.match(mailer.sent[0].text, /Твой промокод: PROMO/);
    assert.deepEqual(await sendPromoMail(f.promo, mailer, 'https://club.test'), { sent: 0, failed: 0 }, 'failed letters wait for the retry time');
    f.advance(10 * 60000);
    assert.deepEqual(await sendPromoMail(f.promo, mailer, 'https://club.test'), { sent: 1, failed: 1 });
    const rows = await f.db.prepare('SELECT account_id,status,send_error FROM promo_codes ORDER BY account_id').all();
    assert.equal(rows.find(r => r.account_id === f.noMail)!.status, 'send_failed');
    assert.match(rows.find(r => r.account_id === f.noMail)!.send_error, /нет почты/);
    assert.equal(rows.filter(r => r.status === 'sent').length, 2);
    await f.promo.redeem(f.player, 'PROMO');
    const html = promoEmail({ promo: (await f.codeOf(f.other))!, email: 'a@b.test', name: '<b>' }, 'https://club.test').html;
    assert(!html.includes('<b>,'), 'the player name is escaped');
  } finally { await f.close(); }
});

test('review fixes: claimed letters are not resent, two senders send once', async () => {
  const f = await fixture(); try {
    const c = await f.campaign(); await f.issue(c.id, [f.player, f.other]);
    const claimed = (await f.promo.pendingMessages()).find(m => m.promo.id && m.email.toLowerCase() === 'player@example.test')!;
    assert.equal(await f.promo.claimMessage(claimed.promo.id), true);
    assert.equal(await f.promo.claimMessage(claimed.promo.id), false, 'a claimed letter is held back');
    const mailer = new MemoryPromoMailer();
    const [a, b] = await Promise.all([sendPromoMail(f.promo, mailer, 'https://club.test'), sendPromoMail(f.promo, mailer, 'https://club.test')]);
    assert.equal(a.sent + b.sent, 1); assert.equal(mailer.sent.length, 1, 'only the unclaimed letter goes, and only once');
    assert.equal(mailer.sent[0].to, 'other@example.test');
  } finally { await f.close(); }
});

test('review fixes: late credited deposit counts within grace, blocked accounts wait, wallet limit is recorded', async () => {
  const f = await fixture(); try {
    let allowed = false;
    const guarded = new PromoStore(f.db, { now: f.now, moneyAllowed: async () => allowed }); await guarded.ready;
    const c = await f.campaign({ type: 'deposit_bonus', code: 'LATE', depositWindowHours: 1 });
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

test('the same player by ID and e-mail gets one instance and no grant', async () => {
  const f = await fixture(); try {
    const c = await f.campaign();
    const result = await f.issue(c.id, [f.player, 'player@example.test']);
    assert.deepEqual([result.created, result.skipped, result.notFound], [1, [], []]);
    const redeemed = await f.promo.redeem(f.player, 'PROMO');
    assert(!('rewardGrantId' in redeemed.promo));
    await f.deposit(f.player, 3000); await f.promo.processDeposits();
    f.advance(40 * 24 * HOUR);
    assert.equal((await f.promo.list(f.player)).length, 0, 'old rewarded promos leave the list');
  } finally { await f.close(); }
});
