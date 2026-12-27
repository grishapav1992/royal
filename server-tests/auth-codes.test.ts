import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import express from 'express';
import { accounts } from '../server/accounts';
import { AdminConfirmation } from '../server/admin/confirmation';
import { installAuth } from '../server/authRoutes';
import { PostgresDatabase } from '../server/database';
import { authMailFromEnv } from '../server/mail/authApi';
import { AuthCodes } from '../server/mail/authCodes';
import { installSessionRefresh } from '../server/sessionCookies';

type Letter = { email: string; code: string };
const address = () => randomUUID() + '@example.test';
const sent: Letter[] = [];
let now = Date.now(), fail = false, origin = '', gate: Promise<void> | undefined;
const codes = new AuthCodes(accounts.schema, accounts.ready, async letter => {
  sent.push(letter);
  await gate;
  if (fail) throw new Error('Simulated outage');
}, () => now);
const db = new PostgresDatabase(accounts.schema);
const app = express();
// Each test is a visitor of its own: the letters of one address are limited.
app.set('trust proxy', 'loopback');
installSessionRefresh(app);
installAuth(app, { codes });
app.get('/api/public', (_req, res) => { res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); res.json({}); });
app.get('/api/probe', async (req, res) => { res.json({ email: (await accounts.sessionOf(req.headers.cookie))?.account.email ?? null }); });
const server = app.listen(0, '127.0.0.1');
let ip = 0;
before(async () => {
  if (!server.listening) await once(server, 'listening');
  origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  await codes.ready;
});
after(async () => {
  server.closeAllConnections();
  server.close();
  await Promise.all([db.close(), codes.close(), accounts.close()]);
});

/** A browser: it keeps the cookies and sends them back. */
function browser(from = `198.51.${ip >> 8}.${ip++ & 255}`) {
  const jar = new Map<string, string>();
  const call = async (path: string, body?: object, headers: Record<string, string> = {}) => {
    const res = await fetch(origin + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': from, Cookie: [...jar].map(pair => pair.join('=')).join('; '), ...headers } });
    const cookies = res.headers.getSetCookie();
    for (const cookie of cookies) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      if (value) jar.set(name, value); else jar.delete(name);
    }
    return { status: res.status, cache: res.headers.get('cache-control'), retry: Number(res.headers.get('retry-after')), cookies, body: await res.json() as any };
  };
  return { jar, call, login: (email: string) => call('/api/auth/login', { email }), enter: (email: string, code: unknown) => call('/api/auth/login', { email, code }) };
}
const last = () => sent.at(-1)!.code;
const other = (code: string) => code === '000000' ? '000001' : '000000';
const registered = async (email: string) => !!await db.prepare('SELECT id FROM accounts WHERE email=?').get(email);

test('the letter uses the strict HTTPS template and the UUID of the provider receipt', async () => {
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
  const email = address();
  await send({ email, code: '048213' });
  await send({ email, code: '000007' });
  assert.equal(ids.size, 2);
  assert.deepEqual(messages.map(m => [m.emailType, m.templateData.loginCode]), [['twoFactorAuth', '048213'], ['twoFactorAuth', '000007']]);
  await send({ email, code: '048213', money: true }); const money = messages.pop();
  assert.deepEqual([money.emailType, money.templateData.confirmationCode, money.templateData.loginCode], ['withdrawalConfirmation', '048213', undefined]);
  for (const message of messages) {
    assert.deepEqual(Object.keys(message).sort(), ['emailType', 'recipientEmail', 'sendAt', 'templateData']);
    assert.equal(message.recipientEmail, email);
    assert.match(message.sendAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  }
  for (const [i, loginCode] of ['048213', '000007'].entries()) {
    assert.equal(messages[i].emailType, 'twoFactorAuth');
    assert.deepEqual(messages[i].templateData, { senderDomain: 'royal-park.top', loginCode });
  }
  for (const status of [200, 202, 401, 422, 503]) {
    const bad = authMailFromEnv(env, async () => Response.json({ queued: ['wrong'], duplicates: [], details: email }, { status }))!;
    await assert.rejects(bad({ email, code: '048213' }), { message: 'Mail HTTP ' + status });
  }
});

test('a new and an existing address sign in the same way, and the account appears only with the right code', async () => {
  const email = address(), user = browser(), count = sent.length;
  for (const bad of ['', 'player', 'a@b', 7, null, 'x'.repeat(260) + '@example.test']) assert.equal((await user.call('/api/auth/login', { email: bad })).status, 400);
  assert.equal(sent.length, count);
  const asked = await user.login('  ' + email.toUpperCase() + ' ');
  assert.deepEqual([asked.status, asked.body.code], [403, 'signup_code_required']);
  assert.ok(asked.retry > 50 && asked.retry <= 60);
  assert.equal(asked.cookies.length, 1); assert.match(asked.cookies[0], /^royal_code=[a-f0-9]{64}; Max-Age=3600; Path=\/api\/auth\/login; .*HttpOnly; SameSite=Lax/);
  // Asking again within a minute keeps the first letter and its code.
  assert.equal((await user.login(email)).body.code, 'signup_code_required');
  assert.equal(sent.length, count + 1);
  const code = last(); assert.equal(sent.at(-1)!.email, email); assert.match(code, /^\d{6}$/);
  assert.equal(await registered(email), false);
  const stored = JSON.stringify(await db.prepare('SELECT * FROM auth_codes').all());
  assert(!stored.includes(user.jar.get('royal_code')!) && !stored.includes(email), 'the table opens nothing by itself');
  assert(!stored.includes(createHash('sha256').update(code).digest('hex')));
  for (const wrong of [other(code), code.slice(1), Number(code), null, [code]]) {
    const answer = await user.enter(email, wrong);
    assert.deepEqual([answer.status, answer.body.code, answer.cookies], [400, 'signup_code_invalid', []]);
  }
  assert.equal((await user.enter(address(), code)).body.code, 'signup_code_invalid', 'a code belongs to one address');
  assert.equal((await browser().enter(email, code)).body.code, 'signup_code_invalid', 'and to the browser that asked for it');
  const race = await Promise.all([user.enter(email, code), user.enter(email, code)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
  const entered = race.find(r => r.status === 200)!;
  assert.equal(entered.body.account.email, email); assert.equal(entered.body.account.password, undefined);
  assert.ok(entered.cookies.some(c => /^royal_session=[a-f0-9]{64}; Max-Age=3600; Path=\/;/.test(c)));
  assert.ok(entered.cookies.some(c => /^royal_refresh=[a-f0-9]{64}; Max-Age=2592000; Path=\/;.*HttpOnly/.test(c)));
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM auth_signup_proofs p JOIN accounts a ON a.id=p.account_id WHERE a.email=?').get(email))!.n, 1);
  // The next sign-in needs a new letter. A password from an old page changes nothing.
  const back = browser(), again = await back.call('/api/auth/login', { email, password: 'Old-Password-42!' });
  assert.deepEqual([again.status, again.body], [asked.status, asked.body], 'the answer does not tell whether the account exists');
  assert.equal(sent.length, count + 2);
  assert.equal((await back.enter(email, last())).body.account.id, entered.body.account.id);
});

test('five wrong codes, ten minutes or a newer letter end a code', async () => {
  now = Date.now();
  const email = address(), user = browser();
  await user.login(email);
  const first = last();
  for (let i = 0; i < 5; i++) assert.equal((await user.enter(email, other(first))).status, 400);
  assert.equal((await user.enter(email, first)).status, 400, 'the sixth attempt fails even with the right code');
  // The spent code does not make the player wait for the minute.
  await user.login(email);
  const second = last();
  now += 61_000; await user.login(email);
  if (last() !== second) assert.equal((await user.enter(email, second)).status, 400);
  now += 10 * 60_000;
  assert.equal((await user.enter(email, last())).status, 400);
  assert.equal(await registered(email), false);
  await user.login(email);
  assert.equal((await user.enter(email, last())).status, 200);
});

test('a network gets five letters an hour for an address, all of them together ten an hour and 24 a day', async () => {
  now = Date.now();
  const email = address(), user = browser(), count = sent.length;
  for (let i = 0; i < 5; i++) { assert.equal((await user.login(email)).status, 403); now += 61_000; }
  assert.equal(sent.length, count + 5);
  const kept = await user.login(email);
  assert.deepEqual([kept.status, kept.body.code], [403, 'signup_code_kept']);
  assert.ok(kept.retry > 50 * 60);
  assert.equal((await browser().login(email)).status, 403, 'the player on another network still gets a letter');
  for (let i = 0; i < 4; i++) assert.equal((await browser().login(email)).status, 403);
  const stranger = await browser().login(email);
  assert.deepEqual([stranger.status, stranger.body.code], [429, 'mail_limited'], 'the letters to one address are limited for everybody together');
  assert.equal(sent.length, count + 10);
  now += 10 * 60_000;
  assert.equal((await user.login(email)).status, 429);
  now += 60 * 60_000;
  for (let i = 0; i < 10; i++) assert.equal((await browser().login(email)).status, 403);
  now += 61 * 60_000;
  for (let i = 0; i < 4; i++) assert.equal((await browser().login(email)).status, 403);
  now += 60 * 60_000;
  const day = await browser().login(email); assert.equal(day.status, 429); assert.ok(day.retry > 20 * 3600);
  assert.equal(sent.length, count + 24);
});

test('a stranger who spends the letters of an address does not lock out the browser that signed in before', async () => {
  now = Date.now();
  const email = address(), owner = browser();
  await owner.login(email); assert.equal((await owner.enter(email, last())).status, 200);
  for (let i = 0; i < 10; i++) await browser().login(email);
  assert.equal((await browser().login(email)).status, 429);
  assert.equal((await owner.login(email)).status, 403);
  assert.equal((await owner.enter(email, last())).status, 200);
});

test('one visitor cannot send letters to an endless list of addresses', async () => {
  now = Date.now();
  const user = browser(); let refused = 0;
  for (let i = 0; i < 62; i++) { const { status, body } = await user.login(address()); if (status === 429) { refused++; assert.equal(body.code, 'mail_limited'); } }
  assert.equal(refused, 2);
});

test('a letter that did not leave opens nothing and can be asked for again at once', async () => {
  now = Date.now();
  const email = address(), user = browser();
  fail = true;
  try {
    const failed = await user.login(email);
    assert.deepEqual([failed.status, failed.body.code], [503, 'mail_failed']);
  } finally { fail = false; }
  assert.equal((await user.enter(email, last())).status, 400);
  assert.equal((await user.login(email)).status, 403);
  assert.equal((await user.enter(email, last())).status, 200);
});

test('a slow mail service does not hold up the sign-in of other players', async () => {
  now = Date.now();
  const email = address(), user = browser(); await user.login(email); const code = last();
  let release = () => {}; gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const slow = [];
    for (let i = 0; i < 12; i++) {
      const before = sent.length; slow.push(browser().login(address()));
      while (sent.length === before) await pause(5);
    }
    assert.equal((await user.enter(email, code)).status, 200);
    release();
    for (const answer of await Promise.all(slow)) assert.equal(answer.status, 403);
  } finally { release(); gate = undefined; }
});

test('the request after the hour renews both keys by itself, and every route sees the player', async () => {
  now = Date.now();
  const email = address(), user = browser(); await user.login(email); await user.enter(email, last());
  const first = user.jar.get('royal_refresh')!;
  user.jar.delete('royal_session');
  const answers = await Promise.all([1, 2, 3].map(() => user.call('/api/probe')));
  for (const answer of answers) {
    assert.equal(answer.body.email, email);
    assert.deepEqual(answer.cookies.map(c => c.split('=')[0]).sort(), ['royal_refresh', 'royal_session']);
  }
  assert.notEqual(user.jar.get('royal_refresh'), first);
  assert.deepEqual((await user.call('/api/probe')).cookies, [], 'nothing changes within the hour');
  // A foreign page cannot spend the key.
  user.jar.delete('royal_session');
  const foreign = await user.call('/api/auth/me', undefined, { Origin: 'https://other.example' });
  assert.deepEqual([foreign.status, foreign.cookies], [403, []]);
  assert.equal((await user.call('/api/auth/logout', {})).status, 200);
  assert.deepEqual([user.jar.has('royal_session'), user.jar.has('royal_refresh')], [false, false]);
  user.jar.set('royal_refresh', first);
  assert.equal((await user.call('/api/probe')).body.email, null); assert.equal(user.jar.has('royal_refresh'), false);
});

test('a session of the former kind receives the hourly keys when the site is opened', async () => {
  const email = address(), { account } = await accounts.login(email), token = createHash('sha256').update(email).digest('hex'), user = browser();
  await db.prepare('INSERT INTO sessions(hash,account_id,expires) VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'), account.id, Date.now() + 86400000);
  user.jar.set('royal_session', token);
  assert.deepEqual([(await user.call('/api/probe')).body.email, user.jar.has('royal_refresh')], [email, false]);
  assert.equal((await user.call('/api/auth/me')).body.account.email, email);
  assert.equal(user.jar.has('royal_refresh'), true); assert.notEqual(user.jar.get('royal_session'), token);
});

test('a money action needs a code from a letter to the owner in the same session', async () => {
  now = Date.now();
  const email = address(), { token } = await accounts.login(email), session = (await accounts.session(token))!.hash;
  const confirmation = new AdminConfirmation(accounts, codes);
  await assert.rejects(confirmation.require(session), { status: 403, code: 'confirm_required' });
  const { challenge, retryIn, kept } = await confirmation.letter(email, undefined);
  assert.equal(kept, false); assert.ok(retryIn > 50 && retryIn <= 60);
  const code = last();
  await assert.rejects(confirmation.confirm(session, email, { challenge, code: other(code) }), { status: 400, code: 'signup_code_invalid' });
  await assert.rejects(confirmation.confirm(session, email, { challenge: 'f'.repeat(64), code }), { status: 400 });
  // A code of a money action does not open a session.
  const thief = browser(); thief.jar.set('royal_code', challenge);
  assert.equal((await thief.enter(email, code)).status, 400);
  await assert.rejects(confirmation.require(session), { status: 403 });
  assert.ok((await confirmation.confirm(session, email, { challenge, code })).until > Date.now());
  await confirmation.require(session);
  await assert.rejects(confirmation.confirm(session, email, { challenge, code }), { status: 400 }, 'a code works once');
  await assert.rejects(new AdminConfirmation(accounts, undefined, false).letter(email, undefined), { status: 503 });
});

test('pages opened before the update learn that the password is gone', async () => {
  for (const step of ['request', 'verify', 'reset']) {
    const answer = await browser().call('/api/auth/recovery/' + step, { email: address() });
    assert.deepEqual([answer.status, answer.body.code], [410, 'password_retired']);
  }
});

test('a production server without the mail service signs nobody in', async () => {
  const saved = { NODE_ENV: process.env.NODE_ENV, PUBLIC_ORIGIN: process.env.PUBLIC_ORIGIN };
  const closed = express(), listening = closed.listen(0, '127.0.0.1'); await once(listening, 'listening');
  const email = address();
  try {
    process.env.NODE_ENV = 'production'; process.env.PUBLIC_ORIGIN = 'https://royal-park.top';
    installAuth(closed);
    for (const body of [{ email }, { email, code: '000000' }]) {
      const res = await fetch('http://127.0.0.1:' + (listening.address() as { port: number }).port + '/api/auth/login',
        { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://royal-park.top' }, body: JSON.stringify(body) });
      assert.deepEqual([res.status, (await res.json()).code], [503, 'mail_unavailable']);
    }
    assert.equal(await registered(email), false);
  } finally {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    listening.closeAllConnections(); listening.close();
  }
});

test('a public answer that carries new keys is not kept by anybody', async () => {
  now = Date.now();
  const email = address(), user = browser(); await user.login(email); await user.enter(email, last());
  assert.match((await user.call('/api/public')).cache!, /^public/);
  user.jar.delete('royal_session');
  const renewed = await user.call('/api/public');
  assert.equal(renewed.cookies.length, 2); assert.equal(renewed.cache, 'private, no-store');
});
