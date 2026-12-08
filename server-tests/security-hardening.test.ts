import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { AccountStore, accounts } from '../server/accounts';
import { installAuth } from '../server/authRoutes';
import { MiraBudget, miraBudgetLimits, type MiraBudgetVerdict } from '../server/miraBudget';
import { MiraService } from '../server/mira';
import { miraText } from '../server/miraLanguages';
import { CONTENT_SECURITY_POLICY, installSecurityHeaders } from '../server/securityHeaders';

after(async () => { await accounts.close(); });

async function serve(app: express.Express) {
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  return { origin, close: async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

test('Mira daily ceilings hold per account and for the whole club, survive a new store and reset on the next UTC day', async () => {
  const name = 'mira_budget_' + randomUUID().replaceAll('-', '');
  const store = new AccountStore(name);
  let now = Date.UTC(2026, 11, 8, 23, 59);
  const budget = new MiraBudget(store.schema, store.ready, { accountDaily: 2, globalDaily: 3 }, () => now);
  const other = new MiraBudget(store.schema, budget.ready, { accountDaily: 2, globalDaily: 3 }, () => now);
  try {
    const alice = (await store.login('mira-budget-alice@example.test', 'Royal-Test42!')).account.id;
    const bob = (await store.login('mira-budget-bob@example.test', 'Royal-Test42!')).account.id;
    const carol = (await store.login('mira-budget-carol@example.test', 'Royal-Test42!')).account.id;
    assert.equal(await budget.consume(alice), 'ok');
    assert.equal(await other.consume(alice), 'ok');
    assert.equal(await budget.consume(alice), 'account');
    // Parallel calls from several processes cannot pass the global ceiling together.
    const verdicts = await Promise.all([budget.consume(bob), other.consume(bob), budget.consume(carol)]);
    assert.deepEqual(verdicts.filter(verdict => verdict === 'ok').length, 1);
    assert.ok(verdicts.every(verdict => verdict === 'ok' || verdict === 'global'));
    assert.equal(await other.consume(carol), 'global');
    now += 60_000;
    assert.equal(await budget.consume(alice), 'ok');
  } finally { await other.close(); await budget.close(); await store.close(); }
});

test('Mira budget limits come from positive integers only', () => {
  assert.deepEqual(miraBudgetLimits({}), { accountDaily: 200, globalDaily: 3000 });
  assert.deepEqual(miraBudgetLimits({ MIRA_ACCOUNT_DAILY_LIMIT: '50', MIRA_GLOBAL_DAILY_LIMIT: '900' }), { accountDaily: 50, globalDaily: 900 });
  for (const value of ['0', '-1', '1.5', 'NaN', 'Infinity', '1e3', '99999999']) {
    assert.throws(() => miraBudgetLimits({ MIRA_GLOBAL_DAILY_LIMIT: value }));
  }
});

test('Mira does not call the provider once a daily ceiling is reached', async () => {
  const keys = ['CODEX_SALE_API_KEY', 'MIRA_PROVIDER'] as const, saved = keys.map(key => process.env[key]);
  process.env.CODEX_SALE_API_KEY = 'test-only'; process.env.MIRA_PROVIDER = 'codex-sale';
  let calls = 0, now = Date.now();
  const answers: MiraBudgetVerdict[] = ['ok', 'account', 'global'];
  const service = new MiraService((async () => {
    calls++;
    return Response.json({ output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ reply: 'Слушаю.', facts: [], impression: '', tone: 'neutral', choices: [], endConversation: false }) }] }] });
  }) as typeof fetch, undefined, () => now, undefined, undefined, { consume: async () => answers.shift() ?? 'ok' });
  try {
    assert.equal((await service.respond('alice', 'Привет')).reply, 'Слушаю.');
    now += 3000;
    await assert.rejects(service.respond('alice', 'Ещё'), { status: 429, message: miraText.ru.dailyLimit });
    now += 3000;
    await assert.rejects(service.respond('alice', 'Ещё', 'en'), { status: 429, message: miraText.en.closed });
    assert.equal(calls, 1);
    // A refused message does not occupy the conversation.
    now += 3000;
    assert.equal((await service.respond('alice', 'Снова')).reply, 'Слушаю.');
    assert.equal(calls, 2);
  } finally { keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; }); }
});

test('every response carries the browser protection headers', async () => {
  const app = express(); installSecurityHeaders(app);
  app.get('/', (_req, res) => res.type('html').send('<!doctype html><title>Рояль</title>'));
  app.get('/api/status', (_req, res) => res.json({ ok: true }));
  const server = await serve(app);
  try {
    for (const path of ['/', '/api/status', '/missing']) {
      const response = await fetch(server.origin + path); await response.arrayBuffer();
      // Express answers an unknown path with its own stricter policy, default-src 'none'.
      assert.equal(response.headers.get('content-security-policy'), path === '/missing' ? "default-src 'none'" : CONTENT_SECURITY_POLICY);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('x-frame-options'), 'SAMEORIGIN');
      assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    }
  } finally { await server.close(); }
  const directives = Object.fromEntries(CONTENT_SECURITY_POLICY.split('; ').map(item => { const [name, ...sources] = item.split(' '); return [name, sources]; }));
  assert.deepEqual(directives['script-src'], ["'self'", "'wasm-unsafe-eval'"]);
  assert.deepEqual(directives['object-src'], ["'none'"]);
  assert.deepEqual(directives['frame-ancestors'], ["'self'"]);
});

test('the mirror edge sends the same policy as the application', () => {
  const script = readFileSync('deployment/mirror-proxy/render-config.sh', 'utf8');
  assert.equal(script.match(/^CONTENT_SECURITY_POLICY="([^"]+)"$/m)?.[1], CONTENT_SECURITY_POLICY);
  assert.match(script, /X-Content-Type-Options "nosniff"/);
  const template = readFileSync('deployment/Caddyfile.mirror', 'utf8');
  assert.ok(template.includes(`Content-Security-Policy "${CONTENT_SECURITY_POLICY}"`));
});

test('sign-in issues a known-browser cookie only to the sign-in route and only once', async () => {
  const app = express(); installAuth(app);
  const server = await serve(app);
  const email = 'device-cookie-' + randomUUID() + '@example.test';
  const login = (cookie = '') => fetch(server.origin + '/api/auth/login', { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify({ email, password: 'Royal-Test42!' }) });
  try {
    const first = await login(); assert.equal(first.status, 200); await first.arrayBuffer();
    const cookies = first.headers.getSetCookie();
    const device = cookies.find(cookie => cookie.startsWith('royal_device='));
    assert.ok(device);
    assert.match(device, /Path=\/api\/auth\/login/);
    assert.match(device, /HttpOnly/);
    const value = device.split(';')[0];
    const second = await login(value); assert.equal(second.status, 200); await second.arrayBuffer();
    assert.equal(second.headers.getSetCookie().some(cookie => cookie.startsWith('royal_device=')), false);
  } finally { await server.close(); }
});
