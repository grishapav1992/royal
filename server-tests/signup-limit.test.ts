import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { accounts } from '../server/accounts';
import { installAuth } from '../server/authRoutes';
import { SIGNUP_LIMIT_MESSAGE, SignupAddressLimit, signupAddress, signupAddressLimit } from '../server/signupLimit';
import { english } from '../src/i18n/en';

after(async () => { await accounts.close(); });

async function serve(app: express.Express) {
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  return { origin, close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

test('signup addresses group IPv6 by /64 and unwrap IPv4-mapped addresses', () => {
  const block = signupAddress('2001:db8:abcd:1234::1');
  for (const ip of ['2001:db8:abcd:1234::2', '2001:DB8:ABCD:1234:ffff:ffff:ffff:ffff', '2001:0db8:abcd:1234:0:0:0:1', '2001:db8:abcd:1234::1%eth0']) {
    assert.equal(signupAddress(ip), block, ip);
  }
  assert.notEqual(signupAddress('2001:db8:abcd:1235::1'), block);
  assert.equal(signupAddress('192.0.2.1'), '192.0.2.1');
  assert.equal(signupAddress('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(signupAddress('::ffff:c000:201'), '192.0.2.1');
  assert.notEqual(signupAddress('192.0.2.1'), signupAddress('192.0.2.2'));
  assert.equal(signupAddress(undefined), 'unknown');
});

test('the signup limit comes from a positive integer and defaults to 10 an hour in production', () => {
  assert.equal(signupAddressLimit({ NODE_ENV: 'production' }), 10);
  assert.equal(signupAddressLimit({ NODE_ENV: 'production', AUTH_SIGNUP_ADDRESS_LIMIT: '' }), 10);
  assert.equal(signupAddressLimit({ NODE_ENV: 'production', AUTH_SIGNUP_ADDRESS_LIMIT: '1000' }), 1000);
  assert.equal(signupAddressLimit({ NODE_ENV: 'test' }), undefined);
  assert.equal(signupAddressLimit({}), undefined);
  assert.equal(signupAddressLimit({ AUTH_SIGNUP_ADDRESS_LIMIT: '3' }), 3);
  for (const value of ['0', '-1', '1.5', 'NaN', 'Infinity', '1e3', '9999999']) {
    assert.throws(() => signupAddressLimit({ AUTH_SIGNUP_ADDRESS_LIMIT: value }), value);
  }
});

test('the signup window opens again after an hour', () => {
  let now = 0;
  const limit = new SignupAddressLimit(2, () => now);
  limit.take('198.51.100.1'); limit.take('198.51.100.1');
  assert.throws(() => limit.take('198.51.100.1'), (error: { status: number; code: string; retryAt: number }) =>
    error.status === 429 && error.code === 'signup_limited' && error.retryAt === 3_600_000);
  limit.take('198.51.100.2');
  now = 3_600_000; limit.prune();
  limit.take('198.51.100.1');
  // Without a configured limit every signup passes.
  const open = new SignupAddressLimit(undefined, () => now);
  for (let i = 0; i < 50; i++) open.take('198.51.100.1');
});

test('one address can create only the allowed number of accounts but still signs in to existing ones', async () => {
  const saved = process.env.AUTH_SIGNUP_ADDRESS_LIMIT;
  process.env.AUTH_SIGNUP_ADDRESS_LIMIT = '2';
  const app = express(); app.set('trust proxy', 'loopback'); installAuth(app);
  if (saved === undefined) delete process.env.AUTH_SIGNUP_ADDRESS_LIMIT; else process.env.AUTH_SIGNUP_ADDRESS_LIMIT = saved;
  const server = await serve(app);
  const run = randomUUID();
  const login = async (email: string, ip: string, password = 'Royal-Test42!') => {
    const response = await fetch(server.origin + '/api/auth/login', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ email, password }) });
    return { status: response.status, retryAfter: response.headers.get('retry-after'), body: await response.json() as { error?: string; code?: string } };
  };
  const email = (name: string) => `signup-${name}-${run}@example.test`;
  try {
    // A password that fails the rules does not use up a signup.
    assert.equal((await login(email('weak'), '198.51.100.9', 'short')).status, 400);
    assert.equal((await login(email('a'), '198.51.100.9')).status, 200);
    assert.equal((await login(email('b'), '198.51.100.9')).status, 200);
    const refused = await login(email('c'), '198.51.100.9');
    assert.equal(refused.status, 429);
    assert.equal(refused.body.code, 'signup_limited');
    assert.equal(refused.body.error, SIGNUP_LIMIT_MESSAGE);
    assert.ok(Number(refused.retryAfter) > 3500 && Number(refused.retryAfter) <= 3600, String(refused.retryAfter));
    // The refused address got no account, existing accounts still sign in, and other addresses are not affected.
    assert.equal((await login(email('a'), '198.51.100.9')).status, 200);
    assert.equal((await login(email('c'), '198.51.100.10')).status, 200);
    // Changing the host part of an IPv6 address does not reset the count.
    assert.equal((await login(email('d'), '2001:db8:1:2::10')).status, 200);
    assert.equal((await login(email('e'), '2001:db8:1:2::11')).status, 200);
    assert.equal((await login(email('f'), '2001:db8:1:2:ffff::12')).status, 429);
  } finally { await server.close(); }
});

test('the signup refusal has an English translation', () => {
  assert.ok(english[SIGNUP_LIMIT_MESSAGE]);
});
