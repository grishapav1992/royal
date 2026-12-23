import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHmac } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import { PostgresDatabase } from '../server/database';
import { CryptoStore } from '../server/crypto/store';
import { amount, units, decimal } from '../server/crypto/amounts';
import { providerId, validIpn } from '../server/crypto/nowpayments';
import { installCryptoWallet } from '../server/cryptoWalletRoutes';
import { validCryptoWallet, usdtUnits } from '../src/shared/cryptoWallet';

async function fixture(open: boolean | ((id: string) => boolean) = true) {
  const db = new PostgresDatabase(':memory:');
  await db.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('alice'),('bob')");
  const store = new CryptoStore(db, undefined, undefined, undefined, open);
  await store.ready;
  return { db, store };
}
const deposit = (store: CryptoStore, n: number, value: string, id = randomUUID()) => store.creditChainDeposit('alice', id,
  'base:0x' + String(n).repeat(64).slice(0, 64) + ':0', value, { currency: 'usdcbase', address: '0x' + 'a'.repeat(40), memo: '', txHash: '' }, async () => {});

test('decimal amounts avoid float ledger arithmetic', () => {
  assert.equal(usdtUnits('0.000001'), '1'); assert.equal(units(0.1), 100000n);
  assert.equal(units('0.1234567'), 123456n);
  assert.equal(decimal(1e-8), '0.00000001'); assert.equal(amount(1234567n), '1.234567');
  for (const bad of ['1e6', '-1', '0', '1.0000001']) assert.throws(() => usdtUnits(bad));
});
test('a notification of the test balance uses deep sorted HMAC; a provider number is digits only', () => {
  const body = { z: [{ b: 2, a: 1 }], a: 4 }, secret = 'a-long-testing-secret';
  const signature = createHmac('sha512', secret).update('{"a":4,"z":[{"a":1,"b":2}]}').digest('hex');
  assert.equal(validIpn(body, signature, secret), true); assert.equal(validIpn({ ...body, a: 5 }, signature, secret), false);
  assert.equal(validIpn(body, 'bad', secret), false); assert.equal(validIpn(body, signature, ''), false);
  assert.equal(providerId(101), '101');
  for (const bad of ['', 'abc', '1'.repeat(31), undefined]) assert.throws(() => providerId(bad));
});
test('the balance shows only what the own gateway credited, and nothing else is offered on it', async () => {
  const { db, store } = await fixture();
  try {
    const id = randomUUID();
    await Promise.all([deposit(store, 1, '100000000', id), deposit(store, 1, '100000000', id)]);
    const wallet = await store.snapshot('alice');
    assert.equal(validCryptoWallet(wallet), true, 'the answer open pages and the game server check');
    assert.ok(wallet.state === 'enabled');
    assert.deepEqual([wallet.balanceUnits, wallet.reservedUnits, wallet.operations.length], ['100000000', '0', 1]);
    assert.deepEqual([wallet.cryptoDepositsEnabled, wallet.withdrawalsEnabled, wallet.gamesEnabled, wallet.ready, wallet.rounds], [false, false, false, false, []]);
    assert.equal((await store.snapshot('bob') as typeof wallet).balanceUnits, '0');
    assert.deepEqual(await store.audit(), { ok: true, mismatches: 0 });
  } finally { await db.close(); }
});
test('the cashier is closed by default and opens only for the accounts it was opened for', async () => {
  const closed = await fixture(false), one = await fixture(id => id === 'alice');
  try {
    assert.deepEqual(await closed.store.snapshot('alice'), { state: 'disabled' });
    assert.equal((await one.store.snapshot('alice')).state, 'enabled');
    assert.deepEqual(await one.store.snapshot('bob'), { state: 'disabled' });
  } finally { await closed.db.close(); await one.db.close(); }
});
test('the wallet routes require session ownership; the paths of the removed payment methods answer nothing and change nothing', async () => {
  const { db, store } = await fixture(); let server: Server | undefined;
  try {
    const app = express(), stop = installCryptoWallet(app, store as unknown as Parameters<typeof installCryptoWallet>[1], async token => token === 'test-token' ? { account: { id: 'alice' } } : null);
    server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server!.once('listening', resolve));
    const base = 'http://127.0.0.1:' + (server.address() as any).port;
    const headers = { Cookie: 'royal_session=test-token', 'X-Royal-Account-Id': 'alice', 'Content-Type': 'application/json' };
    assert.equal((await fetch(base + '/api/crypto-wallet')).status, 401);
    assert.equal((await fetch(base + '/api/crypto-wallet', { headers })).status, 200);
    assert.equal((await fetch(base + '/api/crypto-wallet', { headers: { ...headers, 'X-Royal-Account-Id': 'bob' } })).status, 401);
    assert.equal((await fetch(base + '/api/crypto-wallet', { headers: { ...headers, Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await fetch(base + '/api/crypto-wallet?amount=1', { headers })).status, 400);
    for (const path of ['ipn', 'stars', 'deposits', 'quotes', 'withdrawals', 'rounds', 'display-rate', 'operations/' + randomUUID() + '/refresh']) {
      const response = await fetch(base + '/api/crypto-wallet/' + path, { method: 'POST', headers, body: JSON.stringify({ id: randomUUID(), amountUnits: '1000000', currency: 'usdttrc20' }) });
      assert.equal(response.status, 404, path);
    }
    for (const path of ['stars', 'currencies']) assert.equal((await fetch(base + '/api/crypto-wallet/' + path, { headers })).status, 404, path);
    assert.equal((await store.snapshot('alice') as any).balanceUnits, '0'); stop();
  } finally { if (server) await new Promise<void>(resolve => server!.close(() => resolve())); await db.close(); }
});
