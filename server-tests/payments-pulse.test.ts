import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { PostgresDatabase } from '../server/database';
import { CryptoStore } from '../server/crypto/store';
import { createPaymentApp } from '../server/payments/app';
import { PaymentClient } from '../server/payments/client';
import type { PaymentCredits } from '../server/payments/credits';
import { PaymentOutbox } from '../server/payments/outbox';
import { PULSE_SILENCE_MS, ServicePulse } from '../server/payments/pulse';

const requestSecret = 'a'.repeat(64), eventSecret = 'b'.repeat(64);

test('the service says which of its loops stopped: a step that throws or never ends is no sign of life', async () => {
  let now = 1000, fails = false;
  const pulse = new ServicePulse(() => now), stopped: string[] = [];
  const deposits = pulse.watch('deposits', async () => { if (fails) throw new Error('database'); });
  const payouts = pulse.loop('payouts', { step: () => new Promise<void>(() => {}), stop: () => { stopped.push('payouts'); } })!;
  assert.equal(pulse.loop('casino', undefined), undefined, 'a part that is not configured is not missed');
  assert.deepEqual(pulse.silent(), []);
  now += PULSE_SILENCE_MS; await deposits(); void payouts.step();
  assert.deepEqual(pulse.silent(), []);
  now += 1;
  assert.deepEqual(pulse.silent(), ['payouts']);
  fails = true; now += PULSE_SILENCE_MS;
  await assert.rejects(deposits(), /database/, 'the worker still reports the failure itself');
  assert.deepEqual(pulse.silent(), ['deposits', 'payouts']);
  assert.deepEqual(['deposits', 'payouts'].map(part => pulse.why(part)), ['database', 'its step does not end']);
  fails = false; await deposits();
  assert.deepEqual(pulse.silent(), ['payouts']);
  payouts.stop(); assert.deepEqual(stopped, ['payouts']);
});

test('the game server learns whether the cashier works, asks once in a while and never hears why', async () => {
  const db = new PostgresDatabase(':memory:');
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const store = new CryptoStore(db, Promise.resolve()), state = { silent: [] as string[], telegram: 0 };
  await store.ready;
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:1/event', eventSecret);
  await outbox.ready;
  const app = createPaymentApp(store, requestSecret, undefined, undefined, undefined,
    { decorate: async status => status, silentFor: () => state.telegram }, undefined, { silent: () => state.silent }, outbox);
  const server: Server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/', logged: string[] = [], log = console.error;
  console.error = line => { logged.push(String(line)); };
  let asked = 0;
  // Every client asks for the first time: the answer is kept for a few seconds.
  const works = (to = url) => new PaymentClient({ url: to, requestSecret, eventSecret }, {} as PaymentCredits, (...request) => { asked++; return fetch(...request); }).works();
  try {
    assert.deepEqual(await (await fetch(url + 'healthz/loops')).json(), { ok: true, silent: [], mute: false });
    assert.equal(await works(), 'ok');
    state.silent = ['payouts']; state.telegram = PULSE_SILENCE_MS;
    assert.equal(await works(), 'down');
    state.telegram++;
    const answer = await fetch(url + 'healthz/loops');
    assert.deepEqual([answer.status, await answer.json()], [503, { ok: false, silent: ['payouts'], mute: true }]);
    assert.equal(await works(), 'down');
    state.silent = [];
    assert.equal(await works(), 'mute', 'only its messages to the owner do not arrive');
    assert.equal((await fetch(url + 'healthz')).status, 200, 'the container is not restarted for it');
    state.telegram = 0;
    // An event the game server does not take: a deposit that never reaches the game, while every loop goes on.
    const event = async (id: string, at: number) => db.prepare('INSERT INTO payment_outbox(event_id,user_id,body) VALUES (?,?,?)').run(id, 'player', JSON.stringify({ created_at: at }));
    await event('fresh', Date.now());
    assert.equal(await works(), 'ok');
    await db.exec('DELETE FROM payment_outbox');
    await event('old', Date.now() - PULSE_SILENCE_MS - 1000);
    assert.deepEqual((await (await fetch(url + 'healthz/loops')).json()).silent, ['delivery']);
    assert.equal(await works(), 'down');
    await db.exec('UPDATE payment_outbox SET delivered_at=1');
    asked = 0;
    const client = new PaymentClient({ url, requestSecret, eventSecret }, {} as PaymentCredits, (...request) => { asked++; return fetch(...request); });
    assert.deepEqual(await Promise.all(Array.from({ length: 20 }, () => client.works())), Array(20).fill('ok'));
    assert.equal(asked, 1);
    assert.equal(await works(''), 'down', 'a cashier that is not connected does not work');
    await db.close();
    assert.equal(await works(), 'down');
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); console.error = log; }
  assert.equal(await works(), 'down', 'nobody answers');
  assert.ok(logged.some(line => line.includes('"silent":["payouts"]')));
});
