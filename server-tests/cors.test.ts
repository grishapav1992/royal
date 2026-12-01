import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { installCors, readAllowedOrigins, crossOriginEnabled, normalizeOrigin, originAllowed, carriesSessionCookie } from '../server/cors.ts';
import { readRuntimeConfig } from '../server/runtimeConfig.ts';

const MIRROR = 'https://mirror.example.net';
const CANONICAL = 'https://play.example.com';

function env(extra: Record<string, string> = {}) {
  return { NODE_ENV: 'production', PUBLIC_ORIGIN: CANONICAL, ...extra } as NodeJS.ProcessEnv;
}

async function listen(app: express.Application) {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { origin: `http://127.0.0.1:${port}`, close: () => new Promise<void>(done => server.close(() => done())) };
}

test('the allowlist holds the canonical site and the declared mirrors', () => {
  const allowed = readAllowedOrigins(env({ ROYAL_ALLOWED_ORIGINS: `${MIRROR}, https://mirror2.example.org ,` }));
  assert.deepEqual(allowed, [CANONICAL, MIRROR, 'https://mirror2.example.org'].sort());
  assert.equal(allowed.length, 3);

  assert.equal(normalizeOrigin('https://Mirror.Example.NET/'), 'https://mirror.example.net');
  assert.equal(normalizeOrigin('https://mirror.example.net/path'), undefined);
  assert.equal(normalizeOrigin('https://user:pass@mirror.example.net'), undefined);
  assert.equal(normalizeOrigin('not an origin'), undefined);

  assert.equal(crossOriginEnabled(env({ ROYAL_ALLOWED_ORIGINS: MIRROR })), true);
  assert.equal(crossOriginEnabled(env()), false);
  assert.equal(crossOriginEnabled(env({ ROYAL_CROSS_ORIGIN: '1' })), true);
});

test('only a declared origin may send requests', () => {
  const allowed = readAllowedOrigins(env({ ROYAL_ALLOWED_ORIGINS: MIRROR }));
  assert.equal(originAllowed(MIRROR, allowed), true);
  assert.equal(originAllowed(CANONICAL, allowed), true);
  assert.equal(originAllowed('https://evil.example.com', allowed), false);
  assert.equal(originAllowed('https://mirror.example.net.evil.com', allowed), false);
  assert.equal(originAllowed(undefined, allowed), true);
});

test('the middleware and the routes judge an origin the same way', async () => {
  const allowed = readAllowedOrigins(env({ ROYAL_ALLOWED_ORIGINS: MIRROR }));
  const development = { NODE_ENV: 'development' } as NodeJS.ProcessEnv;
  // The local development proxy keeps the browser origin, so both layers must accept it.
  assert.equal(originAllowed('http://localhost:5173', allowed, development), true);

  const app = express();
  installCors(app, { allowed, crossOrigin: true, env: development });
  app.get('/api/probe', (_req, res) => { res.json({ ok: true }); });
  const server = await listen(app);
  try {
    const local = await fetch(server.origin + '/api/probe', { headers: { Origin: 'http://localhost:5173' } });
    assert.equal(local.status, 200);
    assert.equal(local.headers.get('access-control-allow-origin'), 'http://localhost:5173');

    const foreign = await fetch(server.origin + '/api/probe', { headers: { Origin: 'https://evil.example.com' } });
    assert.equal(foreign.status, 403);
  } finally { await server.close(); }

  // On a production host the local exception is gone.
  const production = express();
  installCors(production, { allowed, crossOrigin: true, env: env() });
  production.get('/api/probe', (_req, res) => { res.json({ ok: true }); });
  const strict = await listen(production);
  try {
    const local = await fetch(strict.origin + '/api/probe', { headers: { Origin: 'http://localhost:5173' } });
    assert.equal(local.status, 403);
  } finally { await strict.close(); }
});

test('a declared origin receives the credential headers and a foreign one is refused', async () => {
  const app = express();
  installCors(app, { allowed: readAllowedOrigins(env({ ROYAL_ALLOWED_ORIGINS: MIRROR })), crossOrigin: true });
  app.get('/api/probe', (_req, res) => { res.json({ ok: true }); });
  const server = await listen(app);
  try {
    const allowed = await fetch(server.origin + '/api/probe', { headers: { Origin: MIRROR } });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('access-control-allow-origin'), MIRROR);
    assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');
    assert.match(allowed.headers.get('access-control-expose-headers') ?? '', /Retry-After/);
    assert.match(allowed.headers.get('vary') ?? '', /Origin/);

    const refused = await fetch(server.origin + '/api/probe', { headers: { Origin: 'https://evil.example.com' } });
    assert.equal(refused.status, 403);
    assert.equal(refused.headers.get('access-control-allow-origin'), null);
  } finally { await server.close(); }
});

test('the preflight is answered without reaching the route', async () => {
  const app = express();
  installCors(app, { allowed: readAllowedOrigins(env({ ROYAL_ALLOWED_ORIGINS: MIRROR })), crossOrigin: true });
  app.post('/api/probe', (_req, res) => { res.status(500).json({ error: 'the route must not run' }); });
  const server = await listen(app);
  try {
    const preflight = await fetch(server.origin + '/api/probe', {
      method: 'OPTIONS',
      headers: { Origin: MIRROR, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-royal-wallet-account' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), MIRROR);
    assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
    assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /POST/);
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /x-royal-wallet-account/);
  } finally { await server.close(); }
});

test('a session cookie without an origin is refused, a service call without a cookie is not', async () => {
  const app = express();
  installCors(app, { allowed: readAllowedOrigins(env({ ROYAL_ALLOWED_ORIGINS: MIRROR })), crossOrigin: true });
  app.get('/api/probe', (_req, res) => { res.json({ ok: true }); });
  const server = await listen(app);
  try {
    const withCookie = await fetch(server.origin + '/api/probe', { headers: { Cookie: 'royal_session=token' } });
    assert.equal(withCookie.status, 403);

    const service = await fetch(server.origin + '/api/probe');
    assert.equal(service.status, 200);
  } finally { await server.close(); }
});

test('the session cookie of the player is recognised', () => {
  const request = { headers: { cookie: 'other=1; royal_session=token' } } as unknown as express.Request;
  assert.equal(carriesSessionCookie(request), true);
  assert.equal(carriesSessionCookie({ headers: { cookie: 'other=1' } } as unknown as express.Request), false);
  assert.equal(carriesSessionCookie({ headers: {} } as unknown as express.Request), false);
});

test('the runtime configuration carries the origin contract', () => {
  const config = readRuntimeConfig(env({ ROYAL_ALLOWED_ORIGINS: MIRROR, ROYAL_SERVE_MODE: 'api' }));
  assert.equal(config.crossOrigin, true);
  assert.equal(config.allowedOrigins.includes(MIRROR), true);
  assert.equal(config.allowedOrigins.includes(CANONICAL), true);
  assert.equal(config.serveMode, 'api');

  const monolithic = readRuntimeConfig(env());
  assert.equal(monolithic.crossOrigin, false);
  assert.deepEqual(monolithic.allowedOrigins, [CANONICAL]);
});

test('the session cookie travels with a mirror only in the cross-origin mode', async () => {
  const source = await readFile(resolve('server/authRoutes.ts'), 'utf8');
  assert.match(source, /sameSite: \(crossOrigin \? 'none' : 'lax'\)/);
  assert.match(source, /secure: crossOrigin \|\| process\.env\.NODE_ENV === 'production'/);
});

test('the client asks the backend of the configured origin', async () => {
  const source = await readFile(resolve('src/network/apiBase.ts'), 'utf8');
  assert.match(source, /VITE_API_ORIGIN/);
  assert.match(source, /requestStorageAccess/);

  const lobby = await readFile(resolve('src/network/LobbyClient.ts'), 'utf8');
  assert.match(lobby, /VITE_SERVER_URL \|\| API_ORIGIN/);
});
