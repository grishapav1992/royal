import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import express from 'express';
import { once } from 'node:events';
import { PostgresDatabase } from '../server/database';
import { CryptoStore } from '../server/crypto/store';
import { cryptoConfig } from '../server/crypto/config';
import type { CryptoProvider } from '../server/crypto/nowpayments';
import { PaymentOutbox } from '../server/payments/outbox';
import { PaymentCredits, installPaymentCredits } from '../server/payments/credits';
import { PaymentClient } from '../server/payments/client';
import { createPaymentApp } from '../server/payments/app';
import { trybitConfig, validTrybitToken, TrybitApi, type TrybitInvoice } from '../server/payments/trybit-provider';
import { TrybitStore } from '../server/payments/trybit';

const requestSecret = 'a'.repeat(64), eventSecret = 'b'.repeat(64);
const env = { TRYBIT_ENABLED: 'true', TRYBIT_API_KEY: 'k'.repeat(40), TRYBIT_SHOP_ID: 'shop-1', TRYBIT_SECRET_KEY: 's'.repeat(40) };
const jwt = (secret: string, payload: object = { exp: Math.floor(Date.now() / 1000) + 300 }) => {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return head + '.' + body + '.' + createHmac('sha256', secret).update(head + '.' + body).digest('base64url');
};
async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { url: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
    close: () => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); } };
}
async function fixture() {
  const db = new PostgresDatabase(':memory:'), gameDb = new PostgresDatabase(':memory:');
  const account = randomUUID(), other = randomUUID();
  for (const database of [db, gameDb]) {
    await database.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
    await database.prepare('INSERT INTO accounts VALUES (?),(?)').run(account, other);
  }
  const credits = new PaymentCredits(gameDb), game = express(); installPaymentCredits(game, credits, eventSecret);
  const gameServer = await listen(game), outbox = new PaymentOutbox(db, gameServer.url + '/internal/payments/events', eventSecret);
  const nowpayments = new Proxy({}, { get() { return () => { throw new Error('Trybit must not call NOWPayments'); }; } }) as CryptoProvider;
  const config = trybitConfig(env);
  const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, nowpayments,
    outbox.ready, undefined, undefined, event => outbox.record(event),
    id => !config.trialAccountIds || config.trialAccountIds.includes(id));
  // The fake Trybit keeps invoices by uuid; tests change them as Trybit would.
  const invoices = new Map<string, TrybitInvoice>(), created: unknown[] = [];
  let failCreate = false, serial = 0;
  const api = {
    async createInvoice(orderId: string, amountUsd: number) {
      created.push({ orderId, amountUsd });
      const uuid = 'INV-' + String(++serial).padStart(8, 'A');
      const invoice = { uuid, order_id: orderId, status: 'created', link: 'https://pay.trybit.com/' + uuid.slice(4), test_mode: false,
        amount_usd: amountUsd, received_usd: 0, currency: { code: 'USDT', fullcode: 'USDT_TRC20' }, expiry_date: '2030-01-01 10:00:00.000000' };
      invoices.set(uuid, invoice);
      if (failCreate) throw new Error('lost response');
      return { ...invoice };
    },
    async invoices(ids: string[]) { return ids.map(id => invoices.get(id)).filter(Boolean).map(row => ({ ...row })) as TrybitInvoice[]; },
  };
  const trybit = new TrybitStore(wallet, config, api);
  await trybit.ready;
  const paymentServer = await listen(createPaymentApp(wallet, requestSecret, undefined, trybit));
  const client = new PaymentClient({ url: paymentServer.url, requestSecret, eventSecret }, credits);
  const postback = (invoice: TrybitInvoice, token = jwt(config.secretKey)) => fetch(paymentServer.url + '/api/trybit/callback', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'success', invoice_id: String(invoice.uuid).slice(4), amount_crypto: 1, currency: 'USDT_TRC20',
      order_id: invoice.order_id, token, invoice_info: invoice }),
  });
  const update = (uuid: string, change: object) => { invoices.set(uuid, { ...invoices.get(uuid)!, ...change }); return invoices.get(uuid)!; };
  const create = (amountUnits = '10000000', id = randomUUID()) => client.trybit(account, { id, amountUnits }) as Promise<any>;
  const balance = async (id = account) => { await outbox.flush(); return (await credits.snapshot(id)).balanceUnits; };
  return { account, other, db, wallet, trybit, config, client, invoices, created, postback, update, create, balance,
    failCreate: (value: boolean) => { failCreate = value; },
    close: async () => { await paymentServer.close(); await gameServer.close(); await db.close(); await gameDb.close(); } };
}

test('Trybit configuration fails closed and API failures never expose the key', async () => {
  assert.equal(trybitConfig({}).enabled, false);
  assert.throws(() => trybitConfig({ TRYBIT_ENABLED: 'true' }));
  assert.throws(() => trybitConfig({ ...env, TRYBIT_API_URL: 'http://api.trybit.com/v2/' }));
  assert.throws(() => trybitConfig({ TRYBIT_TRIAL: 'true' }));
  assert.throws(() => trybitConfig({ TRYBIT_TRIAL_ACCOUNT_IDS: randomUUID() }));
  assert.throws(() => trybitConfig({ ...env, TRYBIT_MIN_UNITS: '0' }));
  const config = trybitConfig(env);
  const api = new TrybitApi(config, async () => { throw new Error(config.apiKey); });
  await assert.rejects(() => api.invoices(['INV-AAAAAAAA']), error => error instanceof Error && !error.message.includes(config.apiKey));
  let sent: { url: string; init: RequestInit } | undefined;
  const ok = new TrybitApi(config, async (url, init) => { sent = { url: String(url), init: init! };
    return new Response(JSON.stringify({ status: 'success', result: { uuid: 'INV-AAAAAAAA' } })); });
  await ok.createInvoice(randomUUID(), 10.5);
  assert.equal(sent!.url, 'https://api.trybit.com/v2/invoice/create');
  assert.equal((sent!.init.headers as Record<string, string>).Authorization, 'Token ' + config.apiKey);
  const body = JSON.parse(String(sent!.init.body));
  assert.equal(body.shop_id, 'shop-1'); assert.equal(body.amount, 10.5); assert.equal(body.currency, 'USD');
  assert(body.add_fields.available_currencies.every((code: string) => /^(USDT|USDC)_/.test(code)));
});

test('Trybit postback token is an HS256 JWT signed with the secret key', () => {
  const secret = 's'.repeat(40);
  assert(validTrybitToken(jwt(secret), secret));
  assert(validTrybitToken(jwt(secret, {}), secret));
  assert(!validTrybitToken(jwt('x'.repeat(40)), secret));
  assert(!validTrybitToken(jwt(secret, { exp: Math.floor(Date.now() / 1000) - 600 }), secret));
  assert(!validTrybitToken(undefined, secret)); assert(!validTrybitToken('a.b', secret));
  const [head, body] = jwt(secret).split('.');
  const none = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  assert(!validTrybitToken(none + '.' + body + '.', secret));
  assert(!validTrybitToken(head + '.' + body + '.', secret));
});

test('a paid invoice credits what reached the club once, through the shared wallet and ledger', async () => {
  const f = await fixture();
  try {
    const order = await f.create();
    assert.equal(order.status, 'created'); assert.match(order.payUrl, /^https:\/\/pay\.trybit\.com\//);
    assert.deepEqual(f.created, [{ orderId: order.id, amountUsd: 10 }]);
    assert.equal(await f.balance(), '0');
    const uuid = [...f.invoices.keys()][0];
    // The notification body is not trusted: the amount comes from the API read.
    const forged = { ...f.invoices.get(uuid)!, status: 'paid', received_usd: 1000 };
    assert.equal((await f.postback(forged)).status, 200);
    assert.equal(await f.balance(), '0');
    const paid = f.update(uuid, { status: 'paid', amount_paid_usd: 10, received_usd: 9.8 });
    assert.equal((await f.postback(paid)).status, 200);
    await Promise.all([f.postback(paid), f.postback(paid), f.trybit.apply({ ...paid })]);
    assert.equal(await f.balance(), '9800000');
    assert.equal(await f.balance(f.other), '0');
    assert.equal((await f.db.prepare('SELECT count(*)::int AS n FROM crypto_ledger').get())!.n, 1);
    const wallet = await f.client.snapshot(f.account) as any;
    assert.equal(wallet.balanceUnits, '9800000'); assert.equal(wallet.operations[0].creditedUnits, '9800000');
    const view = await f.client.trybit(f.account) as any;
    assert.equal(view.operations[0].status, 'paid'); assert.equal(view.operations[0].receivedUnits, '9800000');
    assert.equal((await f.wallet.audit()).ok, true);
  } finally { await f.close(); }
});

test('partial payments are credited at once and only the increase is added later', async () => {
  const f = await fixture();
  try {
    await f.create('20000000');
    const uuid = [...f.invoices.keys()][0];
    await f.postback(f.update(uuid, { status: 'partial', received_usd: 5 }));
    assert.equal(await f.balance(), '5000000');
    await f.postback(f.update(uuid, { status: 'overpaid', received_usd: 21.5 }));
    assert.equal(await f.balance(), '21500000');
    // A smaller later report never takes money back; it needs a manual check.
    await f.postback(f.update(uuid, { status: 'overpaid', received_usd: 3 }));
    assert.equal(await f.balance(), '21500000');
    assert.equal((await f.client.trybit(f.account) as any).operations[0].status, 'review');
    assert.equal((await f.db.prepare('SELECT count(*)::int AS n FROM crypto_ledger').get())!.n, 2);
  } finally { await f.close(); }
});

test('unsigned, test-mode and non-stablecoin notifications never credit', async () => {
  const f = await fixture();
  try {
    await f.create(); await f.create(); await f.create();
    const [a, b, c] = [...f.invoices.keys()];
    const paid = f.update(a, { status: 'paid', received_usd: 10 });
    assert.equal((await f.postback(paid, '')).status, 401);
    assert.equal((await f.postback(paid, jwt('x'.repeat(40)))).status, 401);
    f.update(a, { status: 'created', received_usd: 0 });
    await f.postback(f.update(b, { status: 'paid', received_usd: 10, test_mode: true }));
    await f.postback(f.update(c, { status: 'paid', received_usd: 10, currency: { code: 'BTC', fullcode: 'BTC' } }));
    assert.equal(await f.balance(), '0');
    const states = (await f.client.trybit(f.account) as any).operations.map((op: any) => op.status).sort();
    assert.deepEqual(states, ['created', 'review', 'test']);
  } finally { await f.close(); }
});

test('a lost create response is bound by the later notification; retries keep one invoice per order', async () => {
  const f = await fixture();
  try {
    const id = randomUUID();
    f.failCreate(true);
    assert.equal((await f.create('10000000', id)).status, 'unconfirmed');
    f.failCreate(false);
    assert.equal((await f.create('10000000', id)).status, 'unconfirmed');
    await assert.rejects(() => f.create('20000000', id), /Нельзя изменить/);
    assert.equal(f.created.length, 1);
    const uuid = [...f.invoices.keys()][0];
    await f.postback(f.update(uuid, { status: 'paid', received_usd: 10 }));
    assert.equal(await f.balance(), '10000000');
    await assert.rejects(() => f.create('1'), /Укажи сумму/);
    await assert.rejects(() => f.client.trybit(f.account, { id: randomUUID(), amountUnits: '10000000', extra: 1 }));
  } finally { await f.close(); }
});

test('reconciliation reads open invoices when the notification is lost; trial limits accounts', async () => {
  const f = await fixture();
  try {
    await f.create();
    const uuid = [...f.invoices.keys()][0];
    f.update(uuid, { status: 'paid', received_usd: 10 });
    await f.db.prepare('UPDATE trybit_invoices SET updated_at=updated_at-60000').run();
    await f.trybit.reconcile();
    assert.equal(await f.balance(), '10000000');
    f.config.trialAccountIds = [f.account];
    assert.equal((await f.client.trybit(f.other) as any).enabled, false);
    await assert.rejects(() => f.client.trybit(f.other, { id: randomUUID(), amountUnits: '10000000' }), /не подключена/);
    f.config.enabled = false;
    await assert.rejects(() => f.create(), /не подключена/);
  } finally { await f.close(); }
});
