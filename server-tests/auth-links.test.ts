import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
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
let now = Date.now(), fail = false, origin = '', gate: Promise<void> | undefined;
const links = new AuthLinks(accounts.schema, accounts.ready, async letter => {
  sent.push(letter);
  await gate;
  if (fail) throw new Error('Simulated outage');
}, () => now);
const db = new PostgresDatabase(accounts.schema);
const app = express();
// The budget of sign-ins of one network address is not measured here: every test comes from an address of its own.
let from = 0;
app.use((req, _res, next) => { Object.defineProperty(req, 'ip', { value: '203.0.113.' + from }); next(); });
beforeEach(() => { from++; });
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
  return { status: res.status, retry: Number(res.headers.get('retry-after')), cookie: res.headers.get('set-cookie'), body: await res.json() as any };
}
const login = (email: string) => post('login', { email, password });
const request = (email: string) => post('recovery/request', { email });
const reset = (email: string, resetToken: string) => post('recovery/reset', { email, resetToken, password: nextPassword });
const enter = (email: string, code: unknown, secret = password) => post('login', { email, password: secret, code });
const codeOf = (letter: AuthLetter | undefined) => { assert.ok(letter?.kind === 'signup'); return letter.code; };
const tokenOf = (letter: AuthLetter | undefined) => { assert.ok(letter?.kind === 'recovery'); return letter.token; };
const other = (code: string) => code === '000000' ? '000001' : '000000';
const registered = async (email: string) => !!await db.prepare('SELECT id FROM accounts WHERE email=?').get(email);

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
  const email = address(), token = 'b'.repeat(64);
  await send({ kind: 'signup', email, code: '048213' });
  await send({ kind: 'recovery', email, token });
  assert.equal(ids.size, 2);
  for (const message of messages) {
    assert.deepEqual(Object.keys(message).sort(), ['emailType', 'recipientEmail', 'sendAt', 'templateData']);
    assert.equal(message.recipientEmail, email);
    assert.match(message.sendAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  }
  assert.equal(messages[0].emailType, 'twoFactorAuth');
  assert.equal(messages[1].emailType, 'passwordRecovery');
  const senderDomain = 'royal-park.top', page = 'https://' + senderDomain + '/mail.html#';
  assert.deepEqual(messages[0].templateData, { senderDomain, loginCode: '048213' });
  assert.deepEqual(messages[1].templateData, { senderDomain, passwordResetUrl: page + 'reset=' + token });
  for (const status of [200, 202, 401, 422, 503]) {
    const bad = authMailFromEnv(env, async () => Response.json({ queued: ['wrong'], duplicates: [], details: email }, { status }))!;
    await assert.rejects(bad({ kind: 'recovery', email, token }), { message: 'Mail HTTP ' + status });
  }
});

test('a new address gets a code, and the account appears only with the right one', async () => {
  const email = address(), count = sent.length;
  assert.equal((await post('login', { email, password: 'bad' })).status, 400);
  assert.equal(sent.length, count, 'a weak password costs no letter');
  const asked = await login('  ' + email.toUpperCase() + ' ');
  assert.deepEqual([asked.status, asked.body.code, asked.cookie], [403, 'signup_code_required', null]);
  assert.ok(asked.retry > 50 && asked.retry <= 60);
  // Asking again within a minute keeps the first letter and its code.
  assert.equal((await login(email)).body.code, 'signup_code_required');
  assert.equal(sent.length, count + 1);
  const letter = sent.at(-1)!, code = codeOf(letter);
  assert.equal(letter.email, email);
  assert.match(code, /^\d{6}$/);
  assert.equal(await registered(email), false);
  const row = await db.prepare("SELECT signup_hash FROM auth_mail_requests WHERE kind='signup' ORDER BY issued_at DESC").get() as { signup_hash: string };
  assert.match(row.signup_hash, /^[a-f0-9]{32}:[a-f0-9]{64}$/, 'the stored code is salted');
  for (const wrong of [other(code), code.slice(1), Number(code), null, [code]]) {
    const answer = await enter(email, wrong);
    assert.deepEqual([answer.status, answer.body.code, answer.cookie], [400, 'signup_code_invalid', null]);
  }
  assert.equal((await enter(address(), code)).body.code, 'signup_code_invalid', 'a code belongs to one address');
  assert.equal((await enter(email, code, 'short')).body.code, 'password_requirements');
  const race = await Promise.all([enter(email, code), enter(email, code)]);
  assert.ok(race.some(r => r.status === 200 && /royal_session=/.test(r.cookie ?? '')));
  // Whoever comes second finds either a used code or the account that the same password opens.
  assert.ok(race.every(r => r.status === 200 || r.body.code === 'signup_code_invalid'));
  assert.equal(await registered(email), true);
  assert.equal((await db.prepare('SELECT count(*)::int AS n FROM auth_signup_proofs p JOIN accounts a ON a.id=p.account_id WHERE a.email=?').get(email))!.n, 1);
  // From now on the password alone signs in, and a code opens nothing.
  assert.equal((await login(email)).status, 200);
  assert.equal((await enter(email, code)).status, 200);
  assert.equal((await enter(email, code, 'Wrong-Pass-42!')).status, 401);
  assert.equal(sent.length, count + 1, 'an existing account never gets a sign-up code');
});

test('five wrong codes, ten minutes or a newer letter end a code', async () => {
  now = Date.now();
  const email = address();
  await login(email);
  const first = codeOf(sent.at(-1));
  for (let i = 0; i < 5; i++) assert.equal((await enter(email, other(first))).status, 400);
  assert.equal((await enter(email, first)).status, 400, 'the sixth attempt fails even with the right code');
  now += 61_000;
  await login(email);
  const second = codeOf(sent.at(-1));
  if (second !== first) assert.equal((await enter(email, first)).status, 400);
  now += 10 * 60_000;
  assert.equal((await enter(email, second)).status, 400);
  assert.equal(await registered(email), false);
  await login(email);
  assert.equal((await enter(email, codeOf(sent.at(-1)))).status, 200);
});

test('after five wrong codes the next letter comes at once, within the same five an hour', async () => {
  now = Date.now();
  const email = address(), count = sent.length;
  // Four earlier misses are written straight to the row: the sign-in budget of one address is not measured here.
  const miss = async (player: string) => {
    await db.prepare("UPDATE auth_mail_requests SET failed=4 WHERE kind='signup' AND address_hash=?")
      .run(createHash('sha256').update(player).digest('hex'));
    assert.equal((await enter(player, other(codeOf(sent.at(-1))))).status, 400);
  };
  for (let letter = 1; letter <= 5; letter++) {
    const answer = await login(email);
    assert.deepEqual([answer.status, answer.body.code], [403, 'signup_code_required']);
    assert.equal(sent.length, count + letter, 'the answer about a sent code is true');
    await login(email);
    assert.equal(sent.length, count + letter, 'a code that still works is not replaced within the minute');
    await miss(email);
  }
  const refused = await login(email);
  assert.deepEqual([refused.status, refused.body.code, sent.length], [429, 'mail_limited', count + 5]);
  const next = address();
  await login(next);
  await miss(next);
  await login(next);
  assert.equal((await enter(next, codeOf(sent.at(-1)))).status, 200);
});

test('an address gets five letters an hour, and the last code still works', async () => {
  now = Date.now();
  const email = address(), count = sent.length;
  for (let i = 0; i < 5; i++) { assert.equal((await login(email)).status, 403); now += 61_000; }
  assert.equal(sent.length, count + 5);
  const kept = await login(email);
  assert.deepEqual([kept.status, kept.body.code], [403, 'signup_code_kept']);
  assert.ok(kept.retry > 50 * 60);
  assert.equal(sent.length, count + 5);
  const last = codeOf(sent.at(-1));
  now += 10 * 60_000;
  const refused = await login(email);
  assert.deepEqual([refused.status, refused.body.code], [429, 'mail_limited']);
  assert.equal((await enter(email, last)).status, 400);
  now += 60 * 60_000;
  assert.equal((await login(email)).status, 403);
  assert.equal((await enter(email, codeOf(sent.at(-1)))).status, 200);
});

test('a letter that did not leave creates no account and can be asked for again at once', async () => {
  now = Date.now();
  const email = address();
  fail = true;
  try {
    const failed = await login(email);
    assert.deepEqual([failed.status, failed.body.code], [503, 'mail_failed']);
  } finally { fail = false; }
  assert.equal((await enter(email, codeOf(sent.at(-1)))).status, 400);
  assert.equal((await login(email)).status, 403);
  assert.equal((await enter(email, codeOf(sent.at(-1)))).status, 200);
});

test('a slow mail service does not hold up the sign-in of other players', async () => {
  now = Date.now();
  const email = address(); await accounts.login(email, password);
  let release = () => {}; gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const slow: ReturnType<typeof login>[] = [];
    for (let i = 0; i < 5; i++) {
      // One after another up to the mail call: the four password slots are not what is measured here.
      const before = sent.length; slow.push(login(address()));
      while (sent.length === before) await pause(5);
    }
    assert.equal((await login(email)).status, 200);
    release();
    for (const answer of await Promise.all(slow)) assert.equal(answer.status, 403);
  } finally { release(); gate = undefined; }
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
  assert.equal((await reset(address(), tokenOf(letter))).status, 400);
  now += 61_000;
  await request(email);
  const last = tokenOf(sent.at(-1));
  assert.equal((await reset(email, tokenOf(letter))).body.code, 'link_expired');
  assert.equal((await post('recovery/reset', { email, resetToken: last, password: 'short' })).body.code, 'password_requirements');
  const race = await Promise.all([reset(email, last), reset(email, last)]);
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
  assert.equal((await reset(email, tokenOf(sent.at(-1)))).status, 400);
  now += 61_000;
  await request(email);
  await db.prepare('UPDATE password_recovery SET reset_expires=0 WHERE account_id=?').run(account.id);
  assert.equal((await reset(email, tokenOf(sent.at(-1)))).status, 400);
  assert.equal((await login(email)).status, 200);
});
