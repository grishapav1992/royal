import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { accounts } from '../server/accounts';
import { installAuth } from '../server/authRoutes';
import { AuthLinks } from '../server/mail/authLinks';
import { emailApiFromEnv } from '../server/mail/emailApi';
import { installPromoCodes } from '../server/promo/routes';
import { invitePlayers, sendInvitations } from '../server/promo/invitations';

const email = () => randomUUID() + '@example.test';
const password = 'Test-Promo-42!';
const campaign = { id: randomUUID(), code: 'HELLO', type: 'freespin_instant', title: 'Подарок', description: '',
  freeSpinCount: 30, freeSpinStakeUnits: '200000', bonusPercent: null, maxBonusCents: null, minDepositCents: 0,
  maxDepositCents: null, depositWindowHours: null, validUntil: Date.now() + 86400000 };

test('invitations before signup, confirmed address, manual entry and a single grant per recipient', { timeout: 60000 }, async t => {
  const signupCodes = new Map<string, string>();
  const deliveries = new Map<string, Record<string, string>>();
  const keys: string[] = [];
  let unavailable = false;
  const api = emailApiFromEnv({ ROYAL_AUTH_MAIL_API_KEY: 'test-key' }, async (_, options) => {
    const { emailType, recipientEmail, templateData } = JSON.parse(String(options?.body));
    const key = new Headers(options?.headers).get('idempotency-key')!;
    keys.push(key);
    if (unavailable || emailType !== 'promo') return new Response('', { status: 503 });
    deliveries.set(recipientEmail, templateData);
    return Response.json({ queued: [key], duplicates: [] }, { status: 202 });
  })!;
  const links = new AuthLinks(accounts.schema, accounts.ready, async letter => { if (letter.kind === 'signup') signupCodes.set(letter.email, letter.code); });
  const owner = await accounts.login(email(), password), app = express();
  const { promo } = installPromoCodes(app, { env: { FINANCE_ADMIN_ACCOUNT_IDS: owner.account.id }, worker: false, inviteApi: api });
  installAuth(app, { links, promo });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { server.closeAllConnections(); server.close(); await links.close(); await accounts.close(); });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const post = (path: string, body: object, headers: Record<string, string> = {}) => fetch(base + '/api/' + path,
    { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body) });
  const admin = { Cookie: 'royal_session=' + owner.token, 'x-royal-admin-account': owner.account.id };
  const path = 'admin/promo/invitations', actor = owner.account.id;
  const a = email(), b = email(), c = email(), d = email(), e = email();
  const issue = { id: randomUUID(), campaignId: campaign.id, players: [a.toUpperCase(), a, b, c, d, e, owner.account.email], password, adultsOnly: true };
  await promo.createCampaign(actor, campaign);
  assert.equal((await post(path, issue)).status, 401);
  assert.equal((await post(path, { ...issue, adultsOnly: false }, admin)).status, 400);
  assert.equal((await post(path, { ...issue, password: 'Bad-pass-42!' }, admin)).status, 401);
  assert.deepEqual(await (await post(path, issue, admin)).json(), { queued: 5, suppressed: 0, existing: 1, duplicate: 0, replayed: false });
  assert.equal((await (await post(path, issue, admin)).json()).replayed, true);
  assert.equal((await (await post(path, { ...issue, id: randomUUID() }, admin)).json()).duplicate, 5);
  assert.equal(deliveries.size, 0);
  await promo.setCampaignState(campaign.id, 'paused');
  await sendInvitations(promo.db, api);
  assert.equal(keys.length, 0);
  await promo.setCampaignState(campaign.id, 'active');
  await Promise.all([sendInvitations(promo.db, api), sendInvitations(promo.db, api)]);
  assert.equal(keys.length, 5);
  assert.equal((await promo.db.prepare('SELECT 1 FROM promo_invitations WHERE outbox IS NOT NULL').all()).length, 0);
  const link = (address: string) => new URL(deliveries.get(address)!.promoActivationUrl).hash.split('=')[1];
  assert.match(deliveries.get(a)!.promoActivationUrl, /^https:\/\/royal-park\.top\/#promo=[0-9a-f]{64}$/);
  assert.equal(deliveries.get(b)!.promoCode, 'HELLO');
  assert.match(deliveries.get(b)!.promoDescription, /30 фриспинов по 0.20 USDT/);
  assert.notEqual(link(a), link(b));
  const signup = async (address: string, invitation?: string) => {
    const credentials = { email: address, password };
    const pending = await post('auth/login', { ...credentials, invitation });
    assert.equal(pending.status, 403);
    assert.equal(pending.headers.get('set-cookie'), null);
    assert.equal((await pending.json()).code, 'signup_code_required');
    assert.equal((await post('auth/login', { ...credentials, invitation, code: link(address) })).status, 400);
    const confirm = await post('auth/login', { ...credentials, invitation, code: signupCodes.get(address) });
    assert.equal(confirm.status, 200);
    const { account, adult, reward } = await confirm.json();
    assert.equal(adult, false);
    return { id: account.id as string, reward, headers: { Cookie: confirm.headers.get('set-cookie')!.split(';')[0], 'X-Royal-Account-Id': account.id } };
  };
  const grants = async (id: string) => (await accounts.progression.snapshot(id)).grants.map(grant => grant.count);
  assert.equal((await post('promo/activate', { token: link(a) })).status, 401);
  const first = await signup(a, link(a));
  assert.deepEqual(first.reward, { code: 'HELLO', spins: 30 });
  assert.deepEqual(await grants(first.id), [30]);
  assert.equal((await post('promo/activate', { token: link(a) }, first.headers)).status, 200);
  assert.equal((await post('promo/redeem', { code: 'HELLO' }, first.headers)).status, 409);
  // A link opened again names only the spins that are left.
  const left = (n: number) => promo.db.prepare('UPDATE progression_rewards SET remaining=? WHERE account_id=?').run(n, first.id);
  for (const spins of [12, 0]) {
    await left(spins);
    assert.equal((await (await post('promo/activate', { token: link(a) }, first.headers)).json()).spinsLeft, spins);
    const again = await post('auth/login', { email: a, password, invitation: link(a) });
    assert.deepEqual((await again.json()).reward, { code: 'HELLO', spins });
  }
  await left(30);
  assert.equal((await promo.issue(actor, { id: randomUUID(), campaignId: campaign.id, players: [a] })).created, 0);
  assert.deepEqual(await grants(first.id), [30]);

  const manual = await signup(b);
  assert.equal((await fetch(base + '/api/promo', { headers: { ...manual.headers, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await fetch(base + '/api/promo', { headers: { ...manual.headers, 'Sec-Fetch-Site': 'cross-site', Origin: base } })).status, 200);
  assert.equal(manual.reward, undefined);
  assert.deepEqual(await grants(manual.id), []);
  assert.deepEqual(await promo.list(manual.id), []);
  assert.equal((await post('promo/activate', { token: link(a) }, manual.headers)).status, 404);
  assert.equal((await post('promo/redeem', { code: 'OTHER' }, manual.headers)).status, 404);
  await promo.setCampaignState(campaign.id, 'paused');
  assert.equal((await post('promo/redeem', { code: 'hello' }, manual.headers)).status, 503);
  // A paused code is no refusal of the link: the sign-in goes on and names no answer, so the page keeps the link.
  assert.equal((await post('promo/activate', { token: link(b) }, manual.headers)).status, 503);
  const waiting = await post('auth/login', { email: b, password, invitation: link(b) });
  assert.equal(waiting.status, 200);
  assert.equal('reward' in await waiting.json(), false);
  assert.deepEqual(await promo.list(manual.id), []);
  await promo.setCampaignState(campaign.id, 'active');
  const attempts = await Promise.all([1, 2].map(() => post('promo/redeem', { code: 'hello' }, manual.headers)));
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual(await grants(manual.id), [30]);
  const foreign = await signup(c, link(d));
  assert.equal(foreign.reward, null);
  assert.deepEqual(await grants(foreign.id), []);
  const concurrent = await Promise.all([
    post('promo/activate', { token: link(c) }, foreign.headers), post('promo/redeem', { code: 'hello' }, foreign.headers),
  ]);
  assert.equal(concurrent[0].status, 200);
  assert.deepEqual(await grants(foreign.id), [30]);

  const unverified = await accounts.login(d, password);
  await assert.rejects(() => promo.redeem(unverified.account.id, 'hello'), { status: 404 });
  await assert.rejects(() => promo.redeemInvitation(unverified.account.id, link(d)), { status: 404 });
  const stop = 'promo-invitations/unsubscribe', token = new URL(deliveries.get(e)!.unsubscribeUrl).hash.split('=')[1];
  assert.equal((await fetch(base + '/api/' + stop)).status, 404);
  assert.equal((await post(stop, { token: link(e) })).status, 400);
  for (let i = 0; i < 2; i++) assert.equal((await post(stop, { token })).status, 200);
  const other = { ...campaign, id: randomUUID(), code: 'GIFT' };
  await promo.createCampaign(actor, other);
  const retry = email();
  const next = await invitePlayers(promo.db, actor, { ...issue, id: randomUUID(), campaignId: other.id, players: [e, retry] }, Date.now());
  assert.equal(next.suppressed, 1);
  assert.equal(next.queued, 1);
  unavailable = true;
  await sendInvitations(promo.db, api);
  unavailable = false;
  await sendInvitations(promo.db, api, () => Date.now() + 61000);
  assert.equal(keys.length, 7);
  assert.equal(keys[5], keys[6]);
  assert(deliveries.has(retry));
  const expiring = email();
  await invitePlayers(promo.db, actor, { ...issue, id: randomUUID(), players: [expiring] }, Date.now());
  await sendInvitations(promo.db, api, () => campaign.validUntil);
  assert.equal(deliveries.has(expiring), false);
  assert.equal((await promo.db.prepare('SELECT 1 FROM promo_invitations WHERE outbox IS NOT NULL').all()).length, 0);
  const stats = (await (await fetch(base + '/api/admin/promo/campaigns', { headers: admin })).json()).invitations[campaign.id];
  assert.equal(Number(stats.claimed), 3);
  assert.equal(Number(stats.accepted), 5);
});
