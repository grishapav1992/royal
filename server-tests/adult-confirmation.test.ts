import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { accounts } from '../server/accounts';
import { installAuth } from '../server/authRoutes';
import { adultConfirmations } from '../server/adultConfirmations';
import { english } from '../src/i18n/en';
import '../src/i18n/entryModesEn';

after(async () => { await adultConfirmations(accounts.schema, accounts.ready).close(); await accounts.close(); });

test('a new account is asked once; its own 18+ statement is kept on the server and reported on sign-in', async () => {
  const app = express(); app.set('trust proxy', 'loopback'); installAuth(app);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  let cookie = '';
  const call = async (path: string, body?: object) => {
    const response = await fetch(origin + '/api/auth' + path, { method: body ? 'POST' : 'GET',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const session = response.headers.getSetCookie().find(value => value.startsWith('royal_session='));
    if (session) cookie = session.split(';')[0];
    return { status: response.status, body: await response.json() as { account?: { id: string } | null; adult?: boolean; error?: string } };
  };
  const email = `adult-${randomUUID()}@example.test`;
  try {
    assert.equal((await call('/adult', { confirm: true })).status, 401, 'no statement without a session');
    const first = await call('/login', { email, password: 'Royal-Test42!' });
    assert.equal(first.status, 200);
    assert.equal(first.body.adult, false, 'a new account has not said it yet');
    assert.equal((await call('/me')).body.adult, false);
    const refused = await call('/adult', { confirm: 'yes' });
    assert.equal(refused.status, 400, 'only an explicit true counts');
    assert.ok(english[refused.body.error!], 'the refusal has an English translation');
    assert.equal((await call('/me')).body.adult, false);
    assert.deepEqual((await call('/adult', { confirm: true })).body, { adult: true });
    assert.equal((await call('/me')).body.adult, true);
    assert.equal((await call('/adult', { confirm: true })).status, 200, 'confirming again is harmless');
    await call('/logout', {}); cookie = '';
    assert.deepEqual((await call('/me')).body, { account: null, adult: false });
    assert.equal((await call('/login', { email, password: 'Royal-Test42!' })).body.adult, true, 'the statement is not asked again');
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('a repeated statement is stored once and unknown accounts are not adults', async () => {
  const store = adultConfirmations(accounts.schema, accounts.ready);
  const { account } = await accounts.login(`adult-store-${randomUUID()}@example.test`, 'Royal-Test42!');
  assert.equal(await store.confirmed(account.id), false);
  await store.confirm(account.id, 1000);
  await store.confirm(account.id, 2000);
  assert.equal(await store.confirmed(account.id), true);
  assert.equal(await store.confirmed('missing-account'), false);
});
