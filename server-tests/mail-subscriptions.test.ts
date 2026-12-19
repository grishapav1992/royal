import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { accounts } from '../server/accounts';
import { installAuth } from '../server/authRoutes';
import { adultConfirmations } from '../server/adultConfirmations';
import { installMailSubscriptions } from '../server/mail/routes';
import { CONFIRM_DAILY_LIMIT, CONFIRM_TTL_MS, MailSubscriptionStore } from '../server/mail/subscriptions';
import { DisabledMailer, mailerFromEnv, mailSiteUrl, MemoryMailer, type Mailer } from '../server/mail/transport';
import { english } from '../src/i18n/en';
import '../src/i18n/mailEn';

const adults = adultConfirmations(accounts.schema, accounts.ready);
let now = Date.now();
const subscriptions = new MailSubscriptionStore(accounts.schema, adults.ready, () => now);
after(async () => { await subscriptions.close(); await adults.close(); await accounts.close(); });

async function host(mailer: Mailer) {
  const app = express(); app.set('trust proxy', 'loopback'); installAuth(app);
  installMailSubscriptions(app, { subscriptions, adults, mailer, siteUrl: 'https://club.test' });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  let cookie = '';
  const call = async (path: string, body?: object) => {
    const response = await fetch(origin + path, { method: body ? 'POST' : 'GET', redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const session = response.headers.getSetCookie().find(value => value.startsWith('royal_session='));
    if (session) cookie = session.split(';')[0];
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: (text.startsWith('{') ? JSON.parse(text) : {}) as Record<string, any> };
  };
  const signIn = async (adult = true) => {
    cookie = ''; const email = `mail-${randomUUID()}@example.test`;
    const { body } = await call('/api/auth/login', { email, password: 'Royal-Test42!' });
    if (adult) await call('/api/auth/adult', { confirm: true });
    return { id: body.account.id as string, email };
  };
  return { origin, call, signIn, signOut: () => { cookie = ''; },
    close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}
const confirmToken = (mailer: MemoryMailer) => /#confirm=([a-f0-9]{64})/.exec(mailer.sent.at(-1)!.text)![1];
const unsubscribeToken = async (id: string) => {
  const { PostgresDatabase } = await import('../server/database'); const db = new PostgresDatabase(accounts.schema);
  try { return String((await db.prepare('SELECT unsubscribe_token FROM account_mail_subscriptions WHERE account_id=?').get(id))!.unsubscribe_token); } finally { await db.close(); }
};
const events = async (id: string) => {
  const { PostgresDatabase } = await import('../server/database'); const db = new PostgresDatabase(accounts.schema);
  try { return (await db.prepare('SELECT event,source FROM account_mail_events WHERE account_id=? ORDER BY id').all(id)).map(r => `${r.event}:${r.source}`); } finally { await db.close(); }
};

test('consent, confirmation by a button and one-click unsubscribe, with a journal of every step', async () => {
  const mailer = new MemoryMailer(), h = await host(mailer);
  try {
    assert.equal((await h.call('/api/mail/subscription')).status, 401);
    const player = await h.signIn();
    assert.deepEqual((await h.call('/api/mail/subscription')).body, { available: true, state: 'none', email: player.email });
    const asked = await h.call('/api/mail/subscription', { subscribe: true, source: 'entry' });
    assert.equal(asked.body.state, 'pending');
    assert.equal(mailer.sent.length, 1); assert.equal(mailer.sent[0].to, player.email);
    assert.doesNotMatch(mailer.sent[0].html + mailer.sent[0].text, /Твой промокод|Бонус/, 'the confirmation carries no advertising');
    const token = confirmToken(mailer);
    assert.notEqual((await h.call('/api/mail/confirm?token=' + token)).status, 200, 'following a link confirms nothing');
    assert.equal((await h.call('/api/mail/subscription')).body.state, 'pending');
    h.signOut();
    assert.equal((await h.call('/api/mail/confirm', { token })).status, 200, 'the letter may be opened on another device');
    assert.equal((await h.call('/api/mail/confirm', { token })).status, 200, 'opening it again is harmless');
    assert.equal(await subscriptions.state(player.id), 'confirmed');

    const leave = await unsubscribeToken(player.id);
    const opened = await h.call('/api/mail/unsubscribe?token=' + leave);
    assert.equal(opened.status, 302); assert.equal(opened.headers.get('location'), 'https://club.test/mail.html#unsubscribe=' + leave);
    assert.equal(await subscriptions.state(player.id), 'confirmed', 'a scanner that opens the link does not unsubscribe');
    const oneClick = await fetch(h.origin + '/api/mail/unsubscribe?token=' + leave, { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
    assert.equal(oneClick.status, 200);
    assert.equal(await subscriptions.state(player.id), 'unsubscribed');
    assert.equal((await h.call('/api/mail/unsubscribe', { token: leave })).status, 200, 'a repeated request succeeds');
    assert.equal((await h.call('/api/mail/confirm', { token })).status, 404, 'an old letter does not subscribe again');
    assert.deepEqual(await events(player.id), ['requested:entry', 'confirmed:letter', 'unsubscribed:one-click']);
  } finally { await h.close(); }
});

test('a refusal is remembered, the settings can change it, and under-18 accounts cannot subscribe', async () => {
  const mailer = new MemoryMailer(), h = await host(mailer);
  try {
    await h.signIn(false);
    const refused = await h.call('/api/mail/subscription', { subscribe: true });
    assert.equal(refused.status, 403); assert.ok(english[refused.body.error]);
    const player = await h.signIn();
    for (const bad of [{}, { subscribe: 'yes' }, { subscribe: 1 }]) assert.equal((await h.call('/api/mail/subscription', bad)).status, 400);
    assert.equal((await h.call('/api/mail/subscription', { subscribe: false, source: 'entry' })).body.state, 'declined');
    assert.equal(mailer.sent.length, 0);
    assert.equal((await h.call('/api/mail/subscription', { subscribe: true })).body.state, 'pending');
    assert.equal((await h.call('/api/mail/subscription', { subscribe: false })).body.state, 'unsubscribed');
    assert.equal((await h.call('/api/mail/confirm', { token: confirmToken(mailer) })).status, 404, 'a cancelled request cannot be confirmed');
    assert.deepEqual(await events(player.id), ['declined:entry', 'requested:settings', 'unsubscribed:settings']);
    for (const token of [undefined, 'x', 'A'.repeat(64)]) assert.equal((await h.call('/api/mail/confirm', { token })).status, 400);
    assert.equal((await h.call('/api/mail/unsubscribe', { token: 'b'.repeat(64) })).status, 404);
  } finally { await h.close(); }
});

test('letters to one address are limited, a failed letter can be repeated at once, links expire', async () => {
  const mailer = new MemoryMailer(), h = await host(mailer);
  try {
    const player = await h.signIn();
    mailer.failNext = true;
    const failed = await h.call('/api/mail/subscription', { subscribe: true });
    assert.equal(failed.status, 502); assert.ok(english[failed.body.error]);
    assert.equal((await h.call('/api/mail/subscription', { subscribe: true })).status, 200);
    const paused = await h.call('/api/mail/subscription', { subscribe: true });
    assert.equal(paused.status, 429); assert.equal(paused.headers.get('retry-after'), '60'); assert.ok(english[paused.body.error]);
    const first = confirmToken(mailer);
    for (let sent = 2; sent < CONFIRM_DAILY_LIMIT; sent++) { now += 61000; assert.equal((await h.call('/api/mail/subscription', { subscribe: true })).status, 200); }
    now += 61000;
    const enough = await h.call('/api/mail/subscription', { subscribe: true });
    assert.equal(enough.status, 429); assert.ok(english[enough.body.error]);
    assert.equal((await h.call('/api/mail/confirm', { token: first })).status, 404, 'only the latest letter works');
    const last = confirmToken(mailer);
    now += CONFIRM_TTL_MS;
    const expired = await h.call('/api/mail/confirm', { token: last });
    assert.equal(expired.status, 404); assert.ok(english[expired.body.error]);
    assert.equal(await subscriptions.state(player.id), 'pending');
    const results = await Promise.allSettled([1, 2, 3].map(() => subscriptions.request(player.id, player.email, 'test')));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, 'parallel requests make one letter');
  } finally { await h.close(); }
});

test('without a mail service nothing is offered or stored, and production starts without one', async () => {
  const h = await host(new DisabledMailer());
  try {
    const player = await h.signIn();
    assert.equal((await h.call('/api/mail/subscription')).body.available, false);
    assert.equal((await h.call('/api/mail/subscription', { subscribe: true })).status, 503);
    assert.equal(await subscriptions.state(player.id), 'none');
  } finally { await h.close(); }
  assert.equal(mailerFromEnv({ NODE_ENV: 'production', PROMO_MAIL_TRANSPORT: 'log' }).kind, 'disabled');
  assert.equal(mailSiteUrl({ PUBLIC_ORIGIN: 'https://api.test', ROYAL_MAIL_SITE_URL: 'https://club.test/' }), 'https://club.test');
});
