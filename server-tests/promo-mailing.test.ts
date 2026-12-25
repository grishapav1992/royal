import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { accounts } from '../server/accounts';
import { AdminConfirmation } from '../server/admin/confirmation';
import { emailApiFromEnv } from '../server/mail/emailApi';
import { installPromoCodes } from '../server/promo/routes';
import { sendInvitations, unsubscribeInvitation } from '../server/promo/invitations';
import { addRecipients, mailingStats, pauseMailing, prepareMailings, startMailing } from '../server/promo/mailing';
import { parseRecipients, recipientParts } from '../src/admin/promo';

const HOUR = 3_600_000, DAY = 24 * HOUR;
const email = (name: string) => `${name}-${randomUUID()}@example.test`;
/** Midnight in Moscow of a day in the near future, so the campaign dates stay valid. */
const day0 = Math.floor((Date.now() + 3 * HOUR) / DAY) * DAY - 3 * HOUR + 2 * DAY;
const terms = (code: string) => ({ id: randomUUID(), code, type: 'freespin_instant', title: 'Подарок', description: '',
  freeSpinCount: 30, freeSpinStakeUnits: '200000', bonusPercent: null, maxBonusCents: null, minDepositCents: 0,
  maxDepositCents: null, depositWindowHours: null, validUntil: day0 + 10 * DAY });

test('scheduled mailing: daily limit, time of letters, opt-out, pause and the cabinet', { timeout: 60000 }, async t => {
  const sent: { to: string; sendAt: number; key: string; data: Record<string, string> }[] = [];
  let unavailable = false;
  const api = emailApiFromEnv({ ROYAL_AUTH_MAIL_API_KEY: 'test-key' }, async (_, options) => {
    const body = JSON.parse(String(options?.body)), key = new Headers(options?.headers).get('idempotency-key')!;
    sent.push({ to: body.recipientEmail, sendAt: Date.parse(body.sendAt), key, data: body.templateData });
    return unavailable ? new Response('', { status: 503 }) : Response.json({ queued: [key], duplicates: [] }, { status: 202 });
  })!;
  const owner = await accounts.login(email('owner')), actor = owner.account.id, app = express();
  const { promo } = installPromoCodes(app, { env: { FINANCE_ADMIN_ACCOUNT_IDS: actor }, worker: false, inviteApi: api, confirmation: new AdminConfirmation(accounts, undefined, false) });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { server.closeAllConnections(); server.close(); await accounts.close(); });
  await once(server, 'listening');
  await promo.ready;
  const db = promo.db;
  const run = async (at: number) => { const from = sent.length; const queued = await prepareMailings(db, at); await sendInvitations(db, api, () => at); return { queued, sent: sent.slice(from) }; };

  await t.test('sends at the planned time, within the limit, and carries the rest over', async () => {
    const campaign = terms('PLAN'); await promo.createCampaign(actor, campaign);
    const a = email('a'), b = email('b'), c = email('c'), past = email('past');
    const rows = [[a.toUpperCase(), day0 + 10 * HOUR], [b, day0 + 11 * HOUR], [c, day0 + 12 * HOUR],
      [past, day0 - 5 * DAY + 13 * HOUR], [owner.account.email, day0 + 9 * HOUR], [email('late'), campaign.validUntil]];
    assert.deepEqual(await addRecipients(db, { campaignId: campaign.id, rows }, day0), { saved: 5, already: 0, late: 1 });
    assert.deepEqual(await run(day0), { queued: 0, sent: [] }, 'an uploaded list alone sends nothing');
    await startMailing(db, actor, { campaignId: campaign.id, dailyLimit: 2, adultsOnly: true }, day0);
    // The overdue recipient goes first; the registered owner does not use up the limit.
    assert.equal((await run(day0)).queued + (await run(day0)).queued, 2);
    assert.equal(sent.length, 0, 'letters wait here until an hour before their time');
    assert.deepEqual((await run(day0 + 9 * HOUR)).sent.map(l => [l.to, l.sendAt]), [[a, day0 + 10 * HOUR]]);
    assert.deepEqual((await run(day0 + 12 * HOUR)).sent.map(l => [l.to, l.sendAt]), [[past, day0 + 13 * HOUR]]);
    assert.deepEqual((await mailingStats(db, day0 + 12 * HOUR))[campaign.id], { state: 'active', dailyLimit: 2, waiting: 2, today: 2 });
    assert.equal((await run(day0 + DAY)).queued, 2);
    assert.deepEqual((await run(day0 + DAY + 11 * HOUR)).sent.map(l => [l.to, l.sendAt]), [[b, day0 + DAY + 11 * HOUR], [c, day0 + DAY + 12 * HOUR]]);
    assert.deepEqual(await run(day0 + 2 * DAY), { queued: 0, sent: [] });
    assert.deepEqual(await addRecipients(db, { campaignId: campaign.id, rows: [[a, day0 + 3 * DAY]] }, day0 + 2 * DAY), { saved: 0, already: 1, late: 0 });
    assert.equal(new Set(sent.map(l => l.to)).size, sent.length, 'nobody gets two letters');
    assert.equal((await db.prepare("SELECT 1 FROM promo_mailing_recipients WHERE state<>'waiting' AND email IS NOT NULL").all()).length, 0);
  });

  await t.test('a time that has passed today moves to tomorrow, a repeated upload corrects the time', async () => {
    const campaign = terms('MOVE'); await promo.createCampaign(actor, campaign);
    const a = email('a');
    await addRecipients(db, { campaignId: campaign.id, rows: [[a, day0 + 18 * HOUR]] }, day0);
    assert.equal((await addRecipients(db, { campaignId: campaign.id, rows: [[a, day0 + 10 * HOUR]] }, day0)).saved, 1);
    await startMailing(db, actor, { campaignId: campaign.id, dailyLimit: 5, adultsOnly: true }, day0);
    assert.equal((await run(day0 + 15 * HOUR)).queued, 0);
    assert.deepEqual((await run(day0 + DAY + 9.5 * HOUR)).sent.map(l => l.sendAt), [day0 + DAY + 10 * HOUR]);
  });

  await t.test('opt-out and pause stop prepared letters, a missed letter keeps its time of day', async () => {
    const campaign = terms('STOP'); await promo.createCampaign(actor, campaign);
    const a = email('a'), b = email('b');
    await addRecipients(db, { campaignId: campaign.id, rows: [[a, day0 + 10 * HOUR], [b, day0 + 10 * HOUR]] }, day0);
    await startMailing(db, actor, { campaignId: campaign.id, dailyLimit: 5, adultsOnly: true }, day0);
    assert.equal((await run(day0)).queued, 2);
    const { outbox } = (await db.prepare("SELECT outbox FROM promo_invitations WHERE campaign_id=? AND outbox LIKE ?").get(campaign.id, `%${a}%`))!;
    await unsubscribeInvitation(db, JSON.parse(outbox).unsubscribe);
    await pauseMailing(db, actor, campaign.id, day0);
    assert.deepEqual((await run(day0 + 10 * HOUR)).sent, []);
    await startMailing(db, actor, { campaignId: campaign.id, dailyLimit: 5, adultsOnly: true }, day0 + 23 * HOUR);
    assert.deepEqual((await run(day0 + 23 * HOUR)).sent, []);
    assert.deepEqual((await run(day0 + DAY + 9 * HOUR)).sent.map(l => [l.to, l.sendAt]), [[b, day0 + DAY + 10 * HOUR]]);
  });

  await t.test('a missed letter that would leave after the end of its code is dropped and takes no place in the limit', async () => {
    const ends = day0 + DAY + 9.5 * HOUR, campaign = { ...terms('LATE'), validUntil: ends }; await promo.createCampaign(actor, campaign);
    const late = email('late'), early = email('early'), next = email('next');
    await addRecipients(db, { campaignId: campaign.id, rows: [[late, day0 + 10 * HOUR], [early, day0 + 9 * HOUR]] }, day0);
    await startMailing(db, actor, { campaignId: campaign.id, dailyLimit: 2, adultsOnly: true }, day0);
    assert.equal((await run(day0)).queued, 2);
    await pauseMailing(db, actor, campaign.id, day0);
    assert.deepEqual((await run(day0 + 12 * HOUR)).sent, []);
    await addRecipients(db, { campaignId: campaign.id, rows: [[next, day0 + 9.25 * HOUR]] }, day0);
    await startMailing(db, actor, { campaignId: campaign.id, dailyLimit: 2, adultsOnly: true }, day0 + 12 * HOUR);
    assert.deepEqual((await run(day0 + DAY + 9.4 * HOUR)).sent.map(l => [l.to, l.sendAt]).sort(),
      [[early, day0 + DAY + 9 * HOUR], [next, day0 + DAY + 9.25 * HOUR]].sort());
    assert.equal((await db.prepare("SELECT count(*)::int AS n FROM promo_invitations WHERE campaign_id=? AND delivery='suppressed' AND outbox IS NULL").get(campaign.id))!.n, 1);
  });

  await t.test('midnight is a time like any other, and letters late by a day use the limit of the new day', async () => {
    const campaign = terms('NIGHT'); await promo.createCampaign(actor, campaign);
    const midnight = email('midnight');
    await addRecipients(db, { campaignId: campaign.id, rows: [[midnight, day0]] }, day0);
    await startMailing(db, actor, { campaignId: campaign.id, dailyLimit: 2, adultsOnly: true }, day0);
    assert.deepEqual((await run(day0 + 5000)).sent.map(l => [l.to, l.sendAt]), [[midnight, day0]]);
    await addRecipients(db, { campaignId: campaign.id, rows: Array.from({ length: 5 }, (_, i) => [email('n' + i), day0 + 12 * HOUR]) }, day0);
    assert.equal(await prepareMailings(db, day0 + DAY), 2);
    // The server was down for the rest of that day.
    assert.equal(await prepareMailings(db, day0 + 2 * DAY), 0);
    assert.equal((await mailingStats(db, day0 + 2 * DAY))[campaign.id].today, 2);
    assert.equal((await run(day0 + 2 * DAY + 11.5 * HOUR)).sent.length, 2);
  });

  await t.test('a list that was never sent keeps no addresses after the end of the campaign', async () => {
    const campaign = terms('GONE'); await promo.createCampaign(actor, campaign);
    await addRecipients(db, { campaignId: campaign.id, rows: [[email('gone'), day0 + 10 * HOUR]] }, day0);
    const kept = async () => (await db.prepare('SELECT state,email IS NOT NULL AS kept FROM promo_mailing_recipients WHERE campaign_id=?').get(campaign.id))!;
    await prepareMailings(db, campaign.validUntil - 1);
    assert.deepEqual({ ...await kept() }, { state: 'waiting', kept: true });
    await prepareMailings(db, campaign.validUntil);
    assert.deepEqual({ ...await kept() }, { state: 'suppressed', kept: false });
  });

  await t.test('a failed request is repeated with the same number and time; two servers do not double letters', async () => {
    const campaign = terms('RETRY'); await promo.createCampaign(actor, campaign);
    const list = Array.from({ length: 15 }, (_, i) => email('r' + i));
    await addRecipients(db, { campaignId: campaign.id, rows: list.map(to => [to, day0 + 10 * HOUR]) }, day0);
    await startMailing(db, actor, { campaignId: campaign.id, dailyLimit: 10, adultsOnly: true }, day0);
    const prepared = await Promise.all([prepareMailings(db, day0), prepareMailings(db, day0)]);
    assert.equal(prepared[0] + prepared[1], 10);
    const from = sent.length, at = day0 + 9 * HOUR;
    unavailable = true; await sendInvitations(db, api, () => at); unavailable = false;
    await Promise.all([1, 2].map(() => sendInvitations(db, api, () => at + 61000)));
    const letters = sent.slice(from);
    assert.equal(letters.length, 20);
    assert.equal(new Set(letters.map(l => l.key + l.to + l.sendAt)).size, 10);
  });

  await t.test('cabinet requests', async () => {
    const campaign = terms('HTTP'); await promo.createCampaign(actor, campaign);
    const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    const admin = { Cookie: 'royal_session=' + owner.token, 'x-royal-admin-account': actor };
    const post = (path: string, body: object, headers: Record<string, string> = admin) => fetch(base + '/api/admin/promo/mailing/' + path,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body) });
    const upload = { campaignId: campaign.id, rows: [[email('h'), day0]] }, start = { campaignId: campaign.id, dailyLimit: 5, adultsOnly: true };
    assert.equal((await post('recipients', upload, {})).status, 401);
    assert.equal((await post('recipients', { ...upload, rows: [['no-address', day0]] })).status, 400);
    assert.equal((await post('recipients', { ...upload, rows: [[email('h'), null]] })).status, 400);
    assert.deepEqual(await (await post('recipients', upload)).json(), { saved: 1, already: 0, late: 0 });
    assert.equal((await post('pause', { campaignId: campaign.id })).status, 404);
    assert.equal((await post('start', start)).status, 403);
    await accounts.confirmAdmin((await accounts.session(owner.token))!.hash);
    assert.equal((await post('start', { ...start, adultsOnly: false })).status, 400);
    assert.equal((await post('start', { ...start, dailyLimit: 0 })).status, 400);
    assert.equal((await post('start', start)).status, 200);
    const { mailings } = await (await fetch(base + '/api/admin/promo/campaigns', { headers: admin })).json();
    assert.deepEqual(mailings[campaign.id], { state: 'active', dailyLimit: 5, waiting: 1, today: 0 });
    // Whoever is added to a mailing that is going gets a letter without another step, so the upload asks for the confirmation too.
    await db.prepare('UPDATE session_families SET admin_until=0').run();
    const more = { campaignId: campaign.id, rows: [[email('later'), day0]] };
    assert.equal((await post('recipients', more)).status, 403);
    await accounts.confirmAdmin((await accounts.session(owner.token))!.hash);
    assert.deepEqual(await (await post('recipients', more)).json(), { saved: 1, already: 0, late: 0 });
    assert.equal((await post('pause', { campaignId: campaign.id })).status, 200);
    assert.deepEqual((await accounts.financeAdmin.history({ page: 1 })).rows.map(row => row.action), ['promo-mailing-pause', 'promo-recipients', 'promo-mailing-start', 'promo-recipients']);
  });
});

test('recipient list: header, separators, time zones and request size', () => {
  const at = Date.parse('2026-12-24T10:30:00Z');
  assert.deepEqual(parseRecipients('\uFEFFemail;created_at\r\na@b.co;2026-12-24 10:30\n"c@d.co","2026-12-24T10:30:00.000Z"\ne@f.co\t2026-12-24 13:30:00+03\n\n', 'Z'),
    [['a@b.co', at], ['c@d.co', at], ['e@f.co', at]]);
  assert.deepEqual(parseRecipients('a@b.co;2026-12-24 13:30', '+03:00'), [['a@b.co', at]]);
  assert.throws(() => parseRecipients('a@b.co;2026-12-24 10:30\nb@c.co;завтра', 'Z'), /Строка 2/);
  assert.throws(() => parseRecipients('', 'Z'));
  const rows = Array.from({ length: 5000 }, (_, i) => ['x'.repeat(i % 200) + i + '@example.test', at] as [string, number]), parts = recipientParts(rows);
  assert.deepEqual(parts.flat(), rows);
  assert(parts.every(p => p.length <= 500 && JSON.stringify({ campaignId: randomUUID(), rows: p }).length < 64 * 1024));
});
