import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import { PostgresDatabase, databaseConfig } from '../server/database';
import { CryptoStore } from '../server/crypto/store';
import { PaymentCredits, installPaymentCredits } from '../server/payments/credits';
import { PaymentClient, paymentClientConfig } from '../server/payments/client';
import { PaymentOutbox } from '../server/payments/outbox';
import { createPaymentApp } from '../server/payments/app';
import { startPaymentWorkers } from '../server/payments/workers';
import { serviceSignature, type PaymentEvent } from '../server/payments/protocol';

const requestSecret = 'a'.repeat(64), eventSecret = 'b'.repeat(64);
let transfer = 0;
/** What the own gateway does with a verified transfer (server/chain-gateway/deposits.ts). */
function credit(store: CryptoStore, accountId: string, value: string, id = randomUUID()) {
  return store.creditChainDeposit(accountId, id, 'base:0x' + (++transfer).toString(16).padStart(64, '0') + ':0', value,
    { currency: 'usdcbase', address: '0x' + 'a'.repeat(40), memo: '', txHash: '' }, async () => {});
}
async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  return { server, url: 'http://127.0.0.1:' + (server.address() as { port: number }).port };
}
const stop = (server: Server) => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
async function fixture(delivery?: typeof fetch) {
  const gameDb = new PostgresDatabase(':memory:'), paymentDb = new PostgresDatabase(':memory:');
  const userId = randomUUID(), otherId = randomUUID();
  await gameDb.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  await gameDb.prepare('INSERT INTO accounts VALUES (?),(?)').run(userId, otherId);
  await paymentDb.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  await paymentDb.prepare('INSERT INTO accounts VALUES (?),(?)').run(userId, otherId);
  const credits = new PaymentCredits(gameDb); await credits.ready;
  const game = express(); installPaymentCredits(game, credits, eventSecret); const gameServer = await listen(game);
  const outbox = new PaymentOutbox(paymentDb, gameServer.url + '/internal/payments/events', eventSecret, undefined, delivery);
  const store = new CryptoStore(paymentDb, outbox.ready, undefined, event => outbox.record(event), true);
  await store.ready;
  const paymentServer = await listen(createPaymentApp(store, requestSecret));
  const client = new PaymentClient({ url: paymentServer.url, requestSecret, eventSecret }, credits);
  return { gameDb, paymentDb, userId, otherId, credits, outbox, store, client, gameServer, paymentServer,
    close: async () => { await stop(paymentServer.server); await stop(gameServer.server); await gameDb.close(); await paymentDb.close(); } };
}
async function fund(f: Awaited<ReturnType<typeof fixture>>) {
  await credit(f.store, f.userId, '50000000'); await f.outbox.flush();
}
test('the game server fails closed without the separate service', async () => {
  assert.deepEqual(paymentClientConfig({}), { url: '', requestSecret: '', eventSecret: '' });
  const client = new PaymentClient(paymentClientConfig({}), {} as PaymentCredits);
  assert.deepEqual(await client.snapshot(randomUUID()), { state: 'disabled' });
  await assert.rejects(async () => client.chainPayout(randomUUID(), {}), (error: any) => error.status === 503);
  assert.throws(() => paymentClientConfig({ PAYMENTS_SERVICE_URL: 'https://external.example/', PAYMENTS_REQUEST_SECRET: requestSecret, PAYMENTS_EVENT_SECRET: eventSecret }));
});
test('separate gateway requires signed server calls and only settled money updates the game USDT balance', async () => {
  const f = await fixture();
  try {
    assert.equal((await fetch(f.paymentServer.url + '/internal/users/' + f.userId + '/snapshot')).status, 401);
    assert.equal((await fetch(f.gameServer.url + '/internal/payments/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_id: f.userId, deposit_amount: '999999' }) })).status, 401);
    assert.equal((await f.client.snapshot(f.userId) as any).balanceUnits, '0');
    const id = randomUUID(), key = 'base:0x' + 'f'.repeat(64) + ':0', detail = { currency: 'usdcbase', address: '0x' + 'a'.repeat(40), memo: '', txHash: '' };
    const send = () => f.store.creditChainDeposit(f.userId, id, key, '50000000', detail, async () => {});
    await Promise.all([send(), send()]); await f.outbox.flush(); await send(); await f.outbox.flush();
    assert.equal((await f.credits.snapshot(f.userId)).balanceUnits, '50000000');
    assert.equal((await f.client.snapshot(f.userId) as any).balanceUnits, '50000000');
    assert.equal((await f.credits.snapshot(f.otherId)).balanceUnits, '0');
    assert.equal((await f.gameDb.prepare('SELECT count(*)::int AS n FROM payment_credit_events').get())!.n, 1);
    assert.equal((await f.paymentDb.prepare('SELECT count(*)::int AS n FROM crypto_ledger').get())!.n, 1);
    assert.equal((await f.store.audit()).ok, true);
  } finally { await f.close(); }
});
test('the paths of the removed payment methods answer nothing, signed or not', async () => {
  const f = await fixture();
  try {
    const signed = async (method: string, path: string, body = '') => {
      const timestamp = String(Date.now());
      return (await fetch(f.paymentServer.url + path, { method, ...(body ? { body } : {}), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}),
        'x-royal-payments-timestamp': timestamp, 'x-royal-payments-signature': serviceSignature(requestSecret, 'request', timestamp, method, path, body) } })).status;
    };
    const user = '/internal/users/' + f.userId + '/';
    assert.equal(await signed('GET', user + 'snapshot'), 200, 'the signature itself is good');
    for (const path of ['currencies', 'stars']) assert.equal(await signed('GET', user + path), 404, path);
    for (const path of ['deposits', 'stars', 'quotes', 'withdrawals', 'display-rate', 'operations/' + randomUUID() + '/refresh']) assert.equal(await signed('POST', user + path, '{}'), 404, path);
    assert.equal(await signed('POST', '/internal/ipn', '{}'), 404);
    for (const path of ['/api/crypto-wallet/ipn', '/api/telegram-stars/webhook']) assert.equal((await fetch(f.paymentServer.url + path, { method: 'POST', body: '{}' })).status, 404, path);
    assert.equal((await fetch(f.paymentServer.url + '/api/telegram-stars/terms')).status, 404);
  } finally { await f.close(); }
});
test('lost event acknowledgment retries the persisted event without a second credit', async () => {
  let lose = true;
  const f = await fixture(async (...args) => { const response = await fetch(...args); if (lose) { lose = false; throw new Error('Acknowledgment lost'); } return response; });
  try {
    await fund(f); assert.equal((await f.credits.snapshot(f.userId)).balanceUnits, '50000000');
    assert.equal((await f.paymentDb.prepare('SELECT count(*)::int AS n FROM payment_outbox WHERE delivered_at IS NULL').get())!.n, 1);
    await f.paymentDb.exec('UPDATE payment_outbox SET next_attempt_at=0'); await f.outbox.flush();
    assert.equal((await f.credits.snapshot(f.userId)).balanceUnits, '50000000');
    assert.equal((await f.gameDb.prepare('SELECT count(*)::int AS n FROM payment_credit_events').get())!.n, 1);
    assert.equal((await f.paymentDb.prepare('SELECT count(*)::int AS n FROM payment_outbox WHERE delivered_at IS NULL').get())!.n, 0);
  } finally { await f.close(); }
});
test('ledger changes and queued notifications commit together; an event failure cannot commit money', async () => {
  const f = await fixture();
  try {
    const id = randomUUID(), record = f.outbox.record.bind(f.outbox); f.outbox.record = async () => { throw new Error('Outbox unavailable'); };
    await assert.rejects(() => credit(f.store, f.userId, '50000000', id));
    assert.equal((await f.store.snapshot(f.userId) as any).balanceUnits, '0');
    assert.equal((await f.paymentDb.prepare('SELECT count(*)::int AS n FROM crypto_ledger').get())!.n, 0);
    f.outbox.record = record; await credit(f.store, f.userId, '50000000', id); await f.outbox.flush();
    assert.equal((await f.credits.snapshot(f.userId)).balanceUnits, '50000000');
  } finally { await f.close(); }
});
test('a blocked notification preserves per-player order without blocking other players', async () => {
  const f = await fixture();
  try {
    const missing = randomUUID(); await f.paymentDb.prepare('INSERT INTO accounts VALUES (?)').run(missing);
    await credit(f.store, missing, '1000000'); await f.outbox.flush();
    await fund(f);
    assert.equal((await f.credits.snapshot(f.userId)).balanceUnits, '50000000');
    assert.equal((await f.paymentDb.prepare('SELECT count(*)::int AS n FROM payment_outbox WHERE delivered_at IS NULL').get())!.n, 1);
  } finally { await f.close(); }
});
test('withdrawal reserve and successful payout update the game balance once; the service runs no games', async () => {
  const f = await fixture();
  try {
    await fund(f);
    const id = randomUUID(), detail = { currency: 'usdcbase', address: '0x' + 'b'.repeat(40), memo: '', txHash: '' };
    await f.store.chainPayoutLedger(ledger => ledger.reserve(f.userId, id, 'payout', '10000000', detail)); await f.outbox.flush();
    assert.deepEqual(await f.credits.snapshot(f.userId), { balanceUnits: '40000000', reservedUnits: '10000000' });
    for (let i = 0; i < 2; i++) await f.store.chainPayoutLedger(ledger => ledger.finish(id, '0x' + 'c'.repeat(64)));
    await f.outbox.flush();
    assert.deepEqual(await f.credits.snapshot(f.userId), { balanceUnits: '40000000', reservedUnits: '0' });
    assert.deepEqual(await f.client.snapshot(f.userId), await f.store.snapshot(f.userId));
    assert.equal((await f.store.audit()).ok, true);
  } finally { await f.close(); }
});
test('forged, changed and expired credit notifications cannot modify game balances', async () => {
  const f = await fixture();
  try {
    const event: PaymentEvent = { event_id: 'c'.repeat(64), user_id: f.userId, payment_id: randomUUID(), kind: 'deposit', currency: 'USDT', scale: 6,
      deposit_amount: '1', available_delta_units: '1000000', reserved_delta_units: '0', created_at: Date.now() };
    const path = '/internal/payments/events';
    const send = (value: PaymentEvent, timestamp: string, signedBody = JSON.stringify(value)) => fetch(f.gameServer.url + path, { method: 'POST', body: JSON.stringify(value), headers: {
      'Content-Type': 'application/json', 'x-royal-payments-timestamp': timestamp, 'x-royal-payments-signature': serviceSignature(eventSecret, 'event', timestamp, 'POST', path, signedBody),
    } });
    assert.equal((await send(event, String(Date.now() - 120000))).status, 401);
    assert.equal((await send({ ...event, available_delta_units: '2000000' }, String(Date.now()), JSON.stringify(event))).status, 401);
    assert.equal((await send(event, String(Date.now()))).status, 200);
    assert.equal((await send(event, String(Date.now()))).status, 200);
    assert.equal((await send({ ...event, deposit_amount: '2', available_delta_units: '2000000' }, String(Date.now()))).status, 409);
    assert.equal((await f.credits.snapshot(f.userId)).balanceUnits, '1000000');
    await assert.rejects(() => f.client.snapshot(f.userId));
  } finally { await f.close(); }
});
test('payment database role cannot read or alter game accounts and game role cannot access payment keys or ledger tables', async () => {
  const admin = new PostgresDatabase(':memory:'), suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const payRole = 'pay_' + suffix, gameRole = 'game_' + suffix, paySchema = 'pay_' + suffix, gameSchema = 'game_' + suffix;
  const password = randomUUID(); let payDb: PostgresDatabase | undefined, gameDb: PostgresDatabase | undefined;
  try {
    await admin.exec(`CREATE ROLE ${payRole} LOGIN NOINHERIT PASSWORD '${password}'; CREATE ROLE ${gameRole} LOGIN NOINHERIT PASSWORD '${password}';
      CREATE SCHEMA ${paySchema} AUTHORIZATION ${payRole}; CREATE SCHEMA ${gameSchema} AUTHORIZATION ${gameRole};
      CREATE TABLE ${paySchema}.ledger(id TEXT); ALTER TABLE ${paySchema}.ledger OWNER TO ${payRole};
      CREATE TABLE ${gameSchema}.accounts(id TEXT); ALTER TABLE ${gameSchema}.accounts OWNER TO ${gameRole}`);
    const config = databaseConfig();
    payDb = new PostgresDatabase(paySchema, { existingSchema: true, config: { ...config, user: payRole, password } });
    gameDb = new PostgresDatabase(gameSchema, { existingSchema: true, config: { ...config, user: gameRole, password } });
    await payDb.ready; await gameDb.ready;
    await assert.rejects(() => payDb!.exec(`SELECT * FROM ${gameSchema}.accounts`));
    await assert.rejects(() => gameDb!.exec(`INSERT INTO ${paySchema}.ledger VALUES ('forged')`));
    await payDb.exec("INSERT INTO ledger VALUES ('owned')");
  } finally {
    await payDb?.close(); await gameDb?.close();
    await admin.exec(`DROP SCHEMA IF EXISTS ${paySchema} CASCADE; DROP SCHEMA IF EXISTS ${gameSchema} CASCADE; DROP ROLE IF EXISTS ${payRole}; DROP ROLE IF EXISTS ${gameRole}`);
    await admin.close();
  }
});

test('slow delivery for another player does not block wallet reads and payouts', async () => {
  let blocked = false;
  const gate = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
  const f = await fixture(async (url, init) => {
    if (blocked) { started.resolve(); await gate.promise; }
    return fetch(url, init);
  });
  let flushing: Promise<void> | undefined;
  const promptly = async <T>(request: Promise<T>): Promise<T> => {
    const timeout = AbortSignal.timeout(2000);
    return Promise.race([request, new Promise<never>((_resolve, reject) => {
      timeout.addEventListener('abort', () => reject(new Error('A request waited for unrelated delivery')), { once: true });
    })]);
  };
  try {
    await fund(f);
    await credit(f.store, f.otherId, '1000000');
    blocked = true; flushing = f.outbox.flush(); await started.promise;
    assert.equal((await promptly(f.client.snapshot(f.userId)) as any).balanceUnits, '50000000');
    const id = randomUUID(), detail = { currency: 'usdcbase', address: '0x' + 'b'.repeat(40), memo: '', txHash: '' };
    await promptly(f.store.chainPayoutLedger(async ledger => { await ledger.reserve(f.userId, id, 'payout', '10000000', detail); await ledger.finish(id, '0x' + 'c'.repeat(64)); }));
    await assert.rejects(() => promptly(f.client.snapshot(f.userId)), (error: any) => error.status === 503);
    await promptly(credit(f.store, f.userId, '1000000'));
    assert.equal((await f.credits.snapshot(f.otherId)).balanceUnits, '0');
    assert.equal((await f.credits.snapshot(f.userId)).balanceUnits, '50000000');
    blocked = false; gate.resolve(); await flushing; await f.outbox.flush();
    assert.equal((await f.client.snapshot(f.userId) as any).balanceUnits, '41000000');
    assert.equal((await f.client.snapshot(f.otherId) as any).balanceUnits, '1000000');
    assert.equal((await f.gameDb.prepare('SELECT count(*)::int AS n FROM payment_credit_events').get())!.n, 5);
    assert.equal((await f.store.audit()).ok, true);
  } finally { blocked = false; gate.resolve(); await flushing; await f.close(); }
});

test('notification processing resumes after a background delivery failure', async () => {
  const retried = Promise.withResolvers<void>(); let attempts = 0;
  const stopWorkers = startPaymentWorkers({ moveToGames: async () => { assert.fail('No games on the money of the cashier'); } }, { flush: async () => {
      if (++attempts === 1) throw new Error('Temporary database outage');
      retried.resolve();
    } });
  try {
    await Promise.race([retried.promise, new Promise<never>((_resolve, reject) => {
      AbortSignal.timeout(3500).addEventListener('abort', () => reject(new Error('Failed delivery did not retry')), { once: true });
    })]);
    assert.equal(attempts, 2);
  } finally { await stopWorkers(); }
});
