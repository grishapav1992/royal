import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { validPlayerPromoList, validPromoRedeemResult } from '../src/shared/promoContract';
import { validProgressionSnapshot } from '../src/shared/progression';

process.env.AUTH_DB_PATH = ':memory:';
const { accounts } = await import('../server/accounts');
const { installPromoCodes } = await import('../server/promo/routes');
const { sendPromoMail } = await import('../server/promo/notifier');
const { MemoryMailer } = await import('../server/mail/transport');
const { adultConfirmations } = await import('../server/adultConfirmations');
const { AdminConfirmation } = await import('../server/admin/confirmation');
const { mailSubscriptions } = await import('../server/mail/subscriptions');
const adults = adultConfirmations(accounts.schema, accounts.ready), mail = mailSubscriptions(accounts.schema, adults.ready);
test.after(async () => { await mail.close(); await adults.close(); await accounts.close(); });

test('promo HTTP: owner-only administration with a confirmation, personal redemption by the shared word', { timeout: 45000 }, async () => {
  const owner = await accounts.login('promo-owner-' + randomUUID() + '@example.test');
  const player = await accounts.login('promo-player-' + randomUUID() + '@example.test');
  const stranger = await accounts.login('promo-stranger-' + randomUUID() + '@example.test');
  const mailer = new MemoryMailer(), app = express();
  const { promo } = installPromoCodes(app, { env: { FINANCE_ADMIN_ACCOUNT_IDS: owner.account.id }, mailer, worker: false, mailReady: mail.ready,
    confirmation: new AdminConfirmation(accounts, undefined, false) });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`, origin = `http://localhost:${address.port}`;
  const as = (login: typeof owner, admin = false) => ({ Cookie: 'royal_session=' + login.token, 'Content-Type': 'application/json', Origin: origin,
    ...(admin ? { 'x-royal-admin-account': login.account.id } : { 'X-Royal-Account-Id': login.account.id }) });
  const post = (path: string, headers: Record<string, string>, body: unknown) => fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(base + '/api/admin/promo/campaigns')).status, 401);
    assert.equal((await fetch(base + '/api/admin/promo/campaigns', { headers: as(player, true) })).status, 403);
    const campaignId = randomUUID();
    const campaign = { id: campaignId, code: 'PROMO', type: 'freespin_instant', title: '30 спинов', description: '', freeSpinCount: 30,
      freeSpinStakeUnits: '200000', bonusPercent: null, maxBonusCents: null, minDepositCents: 0, maxDepositCents: null, depositWindowHours: null,
      validUntil: Date.now() + 86400000 };
    assert.equal((await post('/api/admin/promo/campaigns', { ...as(owner, true), 'x-royal-admin-account': randomUUID() }, campaign)).status, 403);
    assert.equal((await post('/api/admin/promo/campaigns', as(owner, true), campaign)).status, 200);
    const preview = { campaignId, levels: { min: 1, max: 1 }, page: 1 };
    const previewPath = '/api/admin/promo/preview';
    assert.equal((await post(previewPath, as(player, true), preview)).status, 403);
    assert.equal((await post(previewPath, as(owner), preview)).status, 403);
    assert.equal((await post(previewPath, as(owner, true), { ...preview, email: 'extra' })).status, 400);
    const audience = await (await post(previewPath, as(owner, true), preview)).json();
    assert.ok(audience.availableIds.includes(player.account.id));
    assert.equal(JSON.stringify(audience).includes(player.account.email), false);
    const issue = { id: randomUUID(), campaignId, players: [player.account.email] };
    const group = { ...issue, players: [player.account.id], levels: preview.levels };
    assert.equal((await post('/api/admin/promo/issue', as(owner, true), group)).status, 403);
    assert.equal((await post('/api/admin/promo/issue', as(owner, true), issue)).status, 403);
    await accounts.confirmAdmin((await accounts.session(owner.token))!.hash);
    const issued = await (await post('/api/admin/promo/issue', as(owner, true), group)).json();
    const fresh = await (await post('/api/admin/promo/issue', as(owner, true), { ...issue, id: randomUUID() })).json();
    assert.deepEqual([fresh.created, fresh.skipped], [0, [player.account.email]], 'manual issuance sees the same active code');
    const issuedAgain = await (await post('/api/admin/promo/issue', as(owner, true), group)).json();
    assert.equal(issuedAgain.replayed, true);
    assert.equal(issued.created, 1);
    assert.deepEqual(await sendPromoMail(promo, mailer, 'https://club.test'), { sent: 0, failed: 0 }, 'no letter without consent');
    await adults.confirm(player.account.id);
    await mail.confirm(await mail.request(player.account.id, player.account.email, 'test'));
    assert.deepEqual(await sendPromoMail(promo, mailer, 'https://club.test'), { sent: 1, failed: 0 });
    assert.equal(mailer.sent[0].to, player.account.email); assert.match(mailer.sent[0].subject, /PROMO/);

    // A pause stops the codes at once; switching them on again is confirmed. Both leave a line with the owner's name in the journal.
    const state = (value: string) => post(`/api/admin/promo/campaigns/${campaignId}/state`, as(owner, true), { state: value });
    await accounts.financeAdmin.db.prepare('UPDATE session_families SET admin_until=0').run();
    assert.equal((await state('paused')).status, 200); assert.equal((await state('active')).status, 403); assert.equal((await state('closed')).status, 400);
    assert.equal((await promo.campaigns())[0].state, 'paused');
    await accounts.confirmAdmin((await accounts.session(owner.token))!.hash);
    assert.equal((await state('active')).status, 200);
    const journal = (await accounts.financeAdmin.history({ page: 1 })).rows.filter(row => row.source === 'promo');
    assert.deepEqual(journal.map(row => [row.action, row.reason, row.state, row.actor_name]), ['promo-active', 'promo-paused'].map(action => [action, 'Промокод PROMO', 'completed', owner.account.name]));

    assert.equal((await fetch(base + '/api/promo')).status, 401);
    assert.equal((await fetch(base + '/api/promo', { headers: { ...as(player), 'X-Royal-Account-Id': randomUUID() } })).status, 401);
    const before = await (await fetch(base + '/api/promo', { headers: as(player) })).json();
    assert(validPlayerPromoList(before)); assert.equal(before.promos[0].status, 'sent');
    const chest = '/api/promo/chest';
    assert.equal((await post(chest, { ...as(player), 'X-Royal-Account-Id': stranger.account.id }, { action: 'check' })).status, 401);
    assert.equal((await post(chest, as(player), { action: 'open', code: 'PROMO' })).status, 400);
    assert.equal((await post(chest, as(player), { action: 'buy', cost: 0 })).status, 400);
    assert.equal((await (await post(chest, as(stranger), { action: 'check' })).json()).state, 'empty');
    const check = await (await post(chest, as(player), { action: 'check' })).json();
    assert.equal(check.state, 'available'); assert.equal(check.promo, null);
    const opened = await (await post(chest, as(player), { action: 'open', dayStartedAt: check.dayStartedAt })).json();
    assert.equal(opened.state, 'opened'); assert.equal(opened.promo.id, before.promos[0].id);
    assert.equal(opened.promo.code, 'PROMO'); assert.equal(opened.promo.status, 'sent');
    assert.equal((await post('/api/promo/redeem', as(stranger), { code: 'promo' })).status, 404);
    assert.equal((await post('/api/promo/redeem', as(player), { code: 'promo', extra: 1 })).status, 400);
    const redeemed = await (await post('/api/promo/redeem', as(player), { code: 'promo' })).json();
    assert(validPromoRedeemResult(redeemed)); assert.equal(redeemed.outcome, 'rewarded');
    assert.equal((await post('/api/promo/redeem', as(player), { code: 'PROMO' })).status, 409);
    const snapshot = await accounts.progression.snapshot(player.account.id);
    assert(validProgressionSnapshot(snapshot));
    assert.equal(snapshot.grants.find(g => g.id === redeemed.promo.rewardGrantId)?.count, 30);

    const codes = await (await fetch(base + '/api/admin/promo/codes?campaignId=' + campaignId, { headers: as(owner, true) })).json();
    assert.equal(codes.count, 1); assert.equal(codes.rows[0].status, 'rewarded');
    const events = await (await fetch(base + `/api/admin/promo/codes/${codes.rows[0].id}/events`, { headers: as(owner, true) })).json();
    assert.deepEqual(events.events.map((e: { event: string }) => e.event), ['created', 'sent', 'activated', 'rewarded']);
  } finally { server.close(); }
});
