import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { accounts } from '../server/accounts';
import { adultConfirmations } from '../server/adultConfirmations';
import { installAuth } from '../server/authRoutes';
import { authCodeLetter, authCodeSenders, type SendAuthCode } from '../server/mail/authCodes';
import { MemoryMailer } from '../server/mail/transport';
import { MailRejectedError } from '../server/mail/unione';
import { SIGNUP_CODE_INVALID_MESSAGE, SIGNUP_CODE_LIMIT_MESSAGE, SIGNUP_CODE_REQUIRED_MESSAGE, signupCodes, SignupCodeStore } from '../server/signupCodes';
import { english } from '../src/i18n/en';
import '../src/i18n/entryModesEn';

const password = 'Royal-Test42!';
const address = (name: string) => `code-${name}-${randomUUID()}@example.test`;
const otherCode = (code: string) => code === '000000' ? '000001' : '000000';

after(async () => {
  await signupCodes(accounts.schema, accounts.ready).close();
  await adultConfirmations(accounts.schema, accounts.ready).close();
  await accounts.close();
});

async function stand(options: { sendSignupCode?: SendAuthCode; sendRecoveryCode?: SendAuthCode }, limit?: string) {
  const saved = process.env.AUTH_SIGNUP_ADDRESS_LIMIT;
  if (limit) process.env.AUTH_SIGNUP_ADDRESS_LIMIT = limit;
  const app = express(); app.set('trust proxy', 'loopback'); installAuth(app, options);
  if (saved === undefined) delete process.env.AUTH_SIGNUP_ADDRESS_LIMIT; else process.env.AUTH_SIGNUP_ADDRESS_LIMIT = saved;
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  return {
    post: async (path: string, body: object, ip = '198.51.100.20') => {
      const response = await fetch(origin + '/api/auth' + path, { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) });
      return { status: response.status, retry: Number(response.headers.get('retry-after')), cookie: response.headers.get('set-cookie'),
        body: await response.json() as { account?: { id: string; email: string }; code?: string; error?: string } };
    },
    close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}
/** Reports whether the address has an account without creating one: a valid password reaches the sign-up hook. */
async function registered(email: string) {
  const probe = new Error('probe');
  try { await accounts.login(email, password, undefined, () => { throw probe; }); return true; }
  catch (error) { return error !== probe; }
}

test('a new address gets a code and the account appears only after the right one', async () => {
  const letters: { email: string; code: string; language: string }[] = [];
  const server = await stand({ sendSignupCode: async (email, code, language) => { letters.push({ email, code, language }); } });
  try {
    const email = address('new');
    assert.equal((await server.post('/login', { email, password: 'short' })).status, 400);
    assert.equal(letters.length, 0, 'a weak password costs no letter');
    const asked = await server.post('/login', { email: email.toUpperCase(), password, language: 'en' });
    assert.deepEqual([asked.status, asked.body.code, asked.body.error, asked.cookie], [403, 'signup_code_required', SIGNUP_CODE_REQUIRED_MESSAGE, null]);
    assert.ok(asked.retry > 50 && asked.retry <= 60);
    assert.equal(letters.length, 1);
    assert.deepEqual([letters[0].email, letters[0].language], [email, 'en']);
    assert.match(letters[0].code, /^\d{6}$/);
    assert.equal(await registered(email), false);
    // Asking again within a minute keeps the first letter.
    assert.equal((await server.post('/login', { email, password })).body.code, 'signup_code_required');
    assert.equal(letters.length, 1);
    for (const code of [otherCode(letters[0].code), '12345', 123456, null, ['1']]) {
      const wrong = await server.post('/login', { email, password, code });
      assert.deepEqual([wrong.status, wrong.body.code, wrong.body.error], [400, 'signup_code_invalid', SIGNUP_CODE_INVALID_MESSAGE]);
    }
    // A code belongs to one address.
    assert.equal((await server.post('/login', { email: address('stranger'), password, code: letters[0].code })).body.code, 'signup_code_invalid');
    assert.equal(await registered(email), false);
    const done = await server.post('/login', { email, password, code: letters[0].code });
    assert.equal(done.status, 200);
    assert.equal(done.body.account?.email, email);
    assert.match(done.cookie ?? '', /royal_session=/);
    // The player signs in by password from now on; a repeated confirmation after a lost answer is not an error.
    assert.equal((await server.post('/login', { email, password })).status, 200);
    assert.equal((await server.post('/login', { email, password, code: letters[0].code })).body.account?.id, done.body.account?.id);
    assert.equal((await server.post('/login', { email, password: 'Wrong-Pass42!', code: letters[0].code })).status, 401);
    assert.equal(letters.length, 1, 'an existing account never gets a sign-up code');
  } finally { await server.close(); }
});

test('without a mail service the account is created at once, as before', async () => {
  const server = await stand({});
  try { assert.equal((await server.post('/login', { email: address('plain'), password })).status, 200); }
  finally { await server.close(); }
});

test('a letter that did not leave creates no account and can be requested again at once', async () => {
  let failure: Error | undefined = new Error('down'); const sent: string[] = [];
  const server = await stand({ sendSignupCode: async (_email, code) => { if (failure) throw failure; sent.push(code); } });
  try {
    const email = address('down');
    const failed = await server.post('/login', { email, password });
    assert.deepEqual([failed.status, failed.body.code], [503, 'mail_failed']);
    failure = new MailRejectedError('invalid', false);
    const rejected = await server.post('/login', { email, password });
    assert.deepEqual([rejected.status, rejected.body.code], [400, 'mail_rejected']);
    failure = undefined;
    assert.equal((await server.post('/login', { email, password })).body.code, 'signup_code_required');
    assert.equal(sent.length, 1);
    assert.equal((await server.post('/login', { email, password, code: sent[0] })).status, 200);
  } finally { await server.close(); }
});

test('a slow mail service does not hold up the sign-in of other players', async () => {
  let release = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
  let waiting = 0, reached = () => {}; const allWaiting = new Promise<void>(resolve => { reached = resolve; });
  const server = await stand({ sendSignupCode: async () => { if (++waiting === 5) reached(); await gate; } });
  try {
    const email = address('member'); await accounts.login(email, password);
    const slow: Promise<{ status: number }>[] = [];
    for (let index = 0; index < 5; index++) {
      // One after another up to the mail call, so the four password slots are not what is being measured.
      const before = waiting; slow.push(server.post('/login', { email: address('slow' + index), password }));
      while (waiting === before) await new Promise(resolve => setTimeout(resolve, 5));
    }
    await allWaiting;
    assert.equal((await server.post('/login', { email, password })).status, 200);
    release();
    for (const answer of await Promise.all(slow)) assert.equal(answer.status, 403);
  } finally { release(); await server.close(); }
});

test('letters are limited per player address, and an exhausted address gets none', async () => {
  let sent = 0, last = '';
  const server = await stand({ sendSignupCode: async (_email, code) => { sent++; last = code; } }, '1');
  try {
    for (let index = 0; index < 3; index++) assert.equal((await server.post('/login', { email: address('ip' + index), password })).status, 403);
    assert.equal((await server.post('/login', { email: address('ip3'), password })).status, 429);
    assert.equal(sent, 3);
    const other = '198.51.100.21', email = address('other');
    assert.equal((await server.post('/login', { email, password }, other)).status, 403);
    assert.equal((await server.post('/login', { email, password, code: last }, other)).status, 200);
    const refused = await server.post('/login', { email: address('other2'), password }, other);
    assert.deepEqual([refused.status, refused.body.code], [429, 'signup_limited']);
    assert.equal(sent, 4);
  } finally { await server.close(); }
});

test('a code expires, allows five attempts and is limited to five letters an hour', async () => {
  let now = 1_800_000_000_000;
  const store = new SignupCodeStore(':memory:', undefined, () => now);
  try {
    const email = 'Limits@Example.test', first = await store.issue(email);
    assert.equal(first.resendAt, now + 60_000);
    assert.equal((await store.issue(email)).code, undefined);
    for (let index = 0; index < 5; index++) assert.equal(await store.verify(email, otherCode(first.code!)), false);
    assert.equal(await store.verify(email, first.code), false, 'the sixth attempt fails even with the right code');
    now += 60_000;
    const second = await store.issue(email);
    assert.equal(await store.verify('limits@example.test', second.code), true);
    now += 10 * 60_000;
    assert.equal(await store.verify(email, second.code), false);
    for (let index = 0; index < 3; index++) { assert.match((await store.issue(email)).code!, /^\d{6}$/); now += 60_000; }
    // The fifth letter still works; after it expires the address waits for the end of the hour.
    const kept = await store.issue(email);
    assert.deepEqual([kept.code, kept.resendAt], [undefined, 1_800_000_000_000 + 3_600_000]);
    now += 10 * 60_000;
    await assert.rejects(store.issue(email), { status: 429, code: 'signup_code_limited', retryAt: 1_800_000_000_000 + 3_600_000 });
    now = 1_800_000_000_000 + 3_600_000;
    const next = await store.issue(email);
    await store.consume(email);
    assert.equal(await store.verify(email, next.code), false);
  } finally { await store.close(); }
});

test('the recovery answer does not wait for the mail service or show its failure', async () => {
  const codes: string[] = [];
  const server = await stand({ sendRecoveryCode: async (_email, code) => { codes.push(code); throw new Error('down'); } });
  try {
    const email = address('recovery'); await accounts.login(email, password);
    for (const target of [email, address('missing')]) {
      const answer = await server.post('/recovery/request', { email: target });
      assert.deepEqual([answer.status, answer.body], [202, { ok: true }]);
    }
    assert.equal(codes.length, 1);
    const grant = await server.post('/recovery/verify', { email, code: codes[0] }) as { status: number };
    assert.equal(grant.status, 200);
  } finally { await server.close(); }
});

test('codes stay off without complete mail settings and sign-up has its own switch', async () => {
  const unione = { NODE_ENV: 'production', AUTH_MAIL_TRANSPORT: 'unione', UNIONE_API_KEY: 'test-key', AUTH_MAIL_FROM: 'club@example.test' };
  assert.deepEqual(Object.keys(authCodeSenders({ NODE_ENV: 'production' })), []);
  assert.deepEqual(Object.keys(authCodeSenders({ NODE_ENV: 'production', AUTH_SIGNUP_CODE: 'true' })), []);
  assert.deepEqual(Object.keys(authCodeSenders({ ...unione, UNIONE_API_KEY: '', AUTH_SIGNUP_CODE: 'true' })), []);
  assert.deepEqual(Object.keys(authCodeSenders({ NODE_ENV: 'production', AUTH_MAIL_TRANSPORT: 'file', AUTH_MAIL_OUTBOX_FILE: '/tmp/never', AUTH_SIGNUP_CODE: 'true' })), []);
  // Promo letters being on does not switch the codes on.
  assert.deepEqual(Object.keys(authCodeSenders({ ...unione, AUTH_MAIL_TRANSPORT: '', PROMO_MAIL_TRANSPORT: 'unione', PROMO_MAIL_FROM: 'news@example.test' })), []);
  assert.deepEqual(Object.keys(authCodeSenders(unione)), ['sendRecoveryCode']);
  assert.deepEqual(Object.keys(authCodeSenders({ ...unione, AUTH_SIGNUP_CODE: 'true' })), ['sendRecoveryCode', 'sendSignupCode']);
  const mailer = new MemoryMailer();
  await authCodeSenders({ AUTH_SIGNUP_CODE: 'true' }, mailer).sendSignupCode!('a@example.test', '048213', 'ru');
  assert.equal(mailer.sent[0].to, 'a@example.test');
  for (const kind of ['signup', 'password'] as const) for (const language of ['ru', 'en'] as const) {
    const letter = authCodeLetter(kind, 'a@example.test', '048213', language);
    assert.ok(letter.text.includes('048213') && letter.html.includes('048213') && !letter.subject.includes('048213'));
    assert.doesNotMatch(letter.html, /href|http/);
  }
});

test('every refusal has an English translation', () => {
  for (const message of [SIGNUP_CODE_REQUIRED_MESSAGE, SIGNUP_CODE_LIMIT_MESSAGE, SIGNUP_CODE_INVALID_MESSAGE,
    'Почта не принимает письма на этот адрес. Проверь его или укажи другой.', 'Не удалось отправить письмо с кодом. Попробуй ещё раз.']) assert.ok(english[message], message);
});
