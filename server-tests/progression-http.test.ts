import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { validProgressionSnapshot } from '../src/shared/progression';

process.env.AUTH_DB_PATH = ':memory:';
const { accounts } = await import('../server/accounts');
const { installProgression } = await import('../server/progressionRoutes');
test.after(async () => { await accounts.close(); });

test('authenticated progression HTTP ignores client scope, starts at one, grants paid milestones and rejects obsolete spin requests', { timeout: 45000 }, async () => {
  const app = express(); installProgression(app);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}/api/progression`;
  const login = await accounts.login('progression-http-' + randomUUID() + '@example.test', 'Progression-http-test-42!');
  const headers = { Cookie: 'royal_session=' + login.token, 'X-Royal-Account-Id': login.account.id, 'Content-Type': 'application/json' };
  try {
    assert.equal((await fetch(base)).status, 401);
    assert.equal((await fetch(base, { headers: { ...headers, 'X-Royal-Account-Id': randomUUID() } })).status, 401);
    assert.equal((await fetch(base, { headers: { ...headers, Origin: 'https://foreign.invalid' } })).status, 403);
    assert.equal((await fetch(base + '?locationId=another-location', { headers })).status, 400);
    let snapshot = await (await fetch(base, { headers })).json();
    assert(validProgressionSnapshot(snapshot)); assert.equal(snapshot.level, 1); assert.equal(snapshot.xp, '0'); assert.equal(snapshot.grants.length, 0);
    await accounts.wallet.operate(login.account.id, { id: randomUUID(), kind: 'deposit', amount: 1000 });
    snapshot = await (await fetch(base, { headers })).json(); assert.equal(snapshot.level, 1); assert.equal(snapshot.xp, '0');
    const play = () => accounts.wallet.operate(login.account.id,
      { id: randomUUID(), kind: 'play', amount: 50, gameId: 'royal-roulette', rulesVersion: 1, input: {bet:'red'} });
    await play();
    await play();
    snapshot = await (await fetch(base, { headers })).json(); assert(validProgressionSnapshot(snapshot)); assert(snapshot.level >= 5);
    assert.deepEqual(snapshot.grants, []); assert.equal(snapshot.skinGrants?.length, 1);
    assert.deepEqual(snapshot.pendingRewardLevels, [5]);
    assert.equal(await accounts.progression.publicLevel(login.account.id), snapshot.level);
    const acknowledge = (level: number, requestHeaders = headers) => fetch(base + '/reward-notices', {
      method: 'POST', headers: requestHeaders, body: JSON.stringify({ level }),
    });
    assert.equal((await acknowledge(5, { ...headers, 'X-Royal-Account-Id': randomUUID() })).status, 401);
    assert.equal((await acknowledge(10)).status, 404);
    assert.equal((await acknowledge(5)).status, 204);
    assert.equal((await acknowledge(5)).status, 204);
    const acknowledged = await (await fetch(base, { headers })).json();
    assert.deepEqual(acknowledged.pendingRewardLevels, []);
    assert.deepEqual(acknowledged.grants, snapshot.grants);
    assert.deepEqual(acknowledged.skinGrants, snapshot.skinGrants);
    const before = await accounts.wallet.snapshot(login.account.id);
    assert.equal((await fetch(base + '/spins', { method:'POST', headers, body: JSON.stringify({id:randomUUID(), grantId:randomUUID()}) })).status, 405);
    assert.deepEqual(await accounts.wallet.snapshot(login.account.id), before);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
