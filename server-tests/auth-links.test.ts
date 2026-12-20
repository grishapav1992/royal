import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import express from 'express';
import { accounts } from '../server/accounts';
import { installAuth } from '../server/authRoutes';
import { PostgresDatabase } from '../server/database';
import { authMailFromEnv, type AuthLetter } from '../server/mail/authApi';
import { AuthLinks } from '../server/mail/authLinks';

const password = 'Test-Only-42!';
const nextPassword = 'Changed-42-Test!';
const address = () => randomUUID() + '@example.test';
const sent: AuthLetter[] = [];
let now = Date.now(), fail = false, origin = '';
const links = new AuthLinks(accounts.schema, accounts.ready, async letter => {
  sent.push(letter);
  if (fail) throw new Error('Simulated outage');
}, () => now);
const db = new PostgresDatabase(accounts.schema);
const app = express();
installAuth(app, { links });
const server = app.listen(0, '127.0.0.1');
before(async () => {
  if (!server.listening) await once(server, 'listening');
  origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  await links.ready;
});
after(async () => {
  server.closeAllConnections();
  server.close();
  await Promise.all([db.close(), links.close(), accounts.close()]);
});

async function post(path: string, body: object) {
  const res = await fetch(origin + '/api/auth/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, cookie: res.headers.get('set-cookie'), body: await res.json() as any };
}
const login = (email: string) => post('login', { email, password });
const request = (email: string) => post('recovery/request', { email });
const reset = (email: string, resetToken: string) => post('recovery/reset', { email, resetToken, password: nextPassword });
const confirm = (email: string, token: string) => post('signup/confirm', { email, password, token });

test('strict HTTPS templates use the same UUID as the provider receipt and expose no password', async () => {
  const env = { ROYAL_AUTH_MAIL_API_KEY: 'test-key' };
  assert.equal(authMailFromEnv({}), undefined);
  for (const site of ['http://royal-park.top', 'https://royal-park.top@other.test', 'https://other.test', 'https://royal-park.top/path'])
    assert.throws(() => authMailFromEnv({ ...env, ROYAL_AUTH_MAIL_SITE_URL: site }));
  assert.throws(() => authMailFromEnv({ ROYAL_AUTH_MAIL_SITE_URL: 'https://royal-park.top' }));
  const messages: any[] = [], ids = new Set();
  const send = authMailFromEnv(env, async (url, init) => {
    assert.equal(url, 'https://mail.fresh-royal.xyz:8443/api/v1/email');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('Authorization'), 'Bearer test-key');
    const id = headers.get('Idempotency-Key')!;
    assert.match(id, /^[a-f0-9-]{36}$/);
    ids.add(id);
    messages.push(JSON.parse(String(init?.body)));
    return Response.json(messages.length === 1 ? { queued: [id], duplicates: [] } : { queued: [], duplicates: [id] }, { status: 202 });
  })!;
  const email = address(), token = 'b'.repeat(64), cancelToken = 'c'.repeat(64);
  await send({ kind: 'signup', email, token, cancelToken });
  await send({ kind: 'recovery', email, token });
  assert.equal(ids.size, 2);
  for (const message of messages) {
    assert.deepEqual(Object.keys(message).sort(), ['emailType', 'recipientEmail', 'sendAt', 'templateData']);
    assert.equal(message.recipientEmail, email);
    assert.match(message.sendAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  }
  assert.equal(messages[0].emailType, 'emailVerification');
  assert.equal(messages[1].emailType, 'passwordRecovery');
  const senderDomain = 'royal-park.top', page = 'https://' + senderDomain + '/mail.html#';
  assert.deepEqual(messages[0].templateData, { senderDomain, verificationUrl: page + 'signup=' + token, unsubscribeUrl: page + 'cancel-signup=' + cancelToken });
  assert.deepEqual(messages[1].templateData, { senderDomain, passwordResetUrl: page + 'reset=' + token });
  for (const status of [200, 202, 401, 422, 503]) {
    const bad = authMailFromEnv(env, async () => Response.json({ queued: ['wrong'], duplicates: [], details: email }, { status }))!;
    await assert.rejects(bad({ kind: 'recovery', email, token }), { message: 'Auth mail HTTP ' + status });
  }
});

test('registration needs a single-use link, preserves password and signup checks, and existing players still sign in', async () => {
  const email = address(), count = sent.length;
  assert.equal((await post('login', { email, password: 'bad' })).status, 400);
  const challenge = await login('  ' + email.toUpperCase() + ' ');
  assert.equal(challenge.body.code, 'signup_link_required');
  assert.equal(challenge.cookie, null);
  await login(email);
  assert.equal(sent.length, count + 1);
  const letter = sent.at(-1)!;
  assert.ok(letter.kind === 'signup');
  assert.equal(letter.email, email);
  assert.equal(await db.prepare('SELECT id FROM accounts WHERE email=?').get(email), undefined);
  assert.equal(JSON.stringify(await db.prepare('SELECT * FROM auth_mail_requests').all()).includes(letter.token), false);
  assert.equal((await confirm(address(), letter.token)).status, 400);
  assert.equal((await confirm(email, letter.cancelToken)).status, 400);
  assert.equal((await post('signup/confirm', { email, token: letter.token, password: 'short' })).body.code, 'password_requirements');
  const race = await Promise.all([confirm(email, letter.token), confirm(email, letter.token)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
  assert.match(race.find(r => r.status === 200)!.cookie!, /royal_session=/);
  assert.equal((await login(email)).status, 200);
  assert.equal(sent.length, count + 1);
});

test('newest signup link wins, cancellation and expiry prevent creation, outages never bypass verification', async () => {
  const email = address();
  await login(email);
  const first = sent.at(-1)!;
  now += 61_000;
  await login(email);
  const second = sent.at(-1)!;
  assert.ok(second.kind === 'signup');
  assert.equal((await confirm(email, first.token)).status, 400);
  assert.equal((await post('signup/cancel', { token: second.cancelToken })).status, 200);
  assert.equal((await confirm(email, second.token)).status, 400);
  now += 61_000;
  fail = true;
  try { assert.equal((await login(email)).status, 503); } finally { fail = false; }
  assert.equal((await confirm(email, sent.at(-1)!.token)).status, 400);
  await login(email);
  now += 31 * 60_000;
  assert.equal((await confirm(email, sent.at(-1)!.token)).status, 400);
  assert.equal(await db.prepare('SELECT id FROM accounts WHERE email=?').get(email), undefined);
});

test('recovery is private, rate limited and single use, and invalidates every session', async () => {
  now = Date.now();
  const email = address(), first = await accounts.login(email, password), second = await accounts.login(email, password);
  const count = sent.length;
  const unknown = await request(address());
  assert.equal(sent.length, count);
  const known = await request(email);
  assert.deepEqual(known, unknown);
  assert.deepEqual(known.body, { ok: true, delivery: 'link' });
  assert.equal(known.status, 202);
  await request(email);
  assert.equal(sent.length, count + 1);
  const letter = sent.at(-1)!;
  assert.equal(letter.kind, 'recovery');
  assert.equal((await confirm(address(), letter.token)).status, 400);
  assert.equal((await reset(address(), letter.token)).status, 400);
  now += 61_000;
  await request(email);
  const last = sent.at(-1)!;
  assert.equal((await reset(email, letter.token)).body.code, 'link_expired');
  assert.equal((await post('recovery/reset', { email, resetToken: last.token, password: 'short' })).body.code, 'password_requirements');
  const race = await Promise.all([reset(email, last.token), reset(email, last.token)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
  for (const session of [first, second]) assert.equal(await accounts.session(session.token), undefined);
  assert.equal((await login(email)).status, 401);
  assert.equal((await post('login', { email, password: nextPassword })).status, 200);
});

test('failed or expired password reset links cannot change the password', async () => {
  const email = address(), { account } = await accounts.login(email, password);
  fail = true;
  try { assert.equal((await request(email)).status, 202); } finally { fail = false; }
  for (let i = 0; i < 50 && await db.prepare('SELECT 1 FROM password_recovery WHERE account_id=?').get(account.id); i++) await pause(10);
  assert.equal((await reset(email, sent.at(-1)!.token)).status, 400);
  now += 61_000;
  await request(email);
  await db.prepare('UPDATE password_recovery SET reset_expires=0 WHERE account_id=?').run(account.id);
  assert.equal((await reset(email, sent.at(-1)!.token)).status, 400);
  assert.equal((await login(email)).status, 200);
});
