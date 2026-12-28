import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { chainGatewayConfig } from '../server/chain-gateway/config';
import { ChainDepositStore } from '../server/chain-gateway/deposits';
import { CryptoStore } from '../server/crypto/store';
import { PostgresDatabase } from '../server/database';
import { guardService, REPAIR_TIMES, repairTimes, SERVICE_REPAIRS, ServiceLives, ServiceRepair } from '../server/payments/repair';

const MINUTE = 60_000, HOUR = 60 * MINUTE;

test('a loop that hangs at two looks in a row ends the service; a database that is down does not', async () => {
  let silent: string[] = [], now = 1000, down = false;
  const done: string[] = [], lines: string[] = [];
  const lives = { mayEndAt: 0, end: async (ending: string, parts: string[] = []) => { if (down) throw new Error('no database'); done.push(ending + ' ' + parts.join()); } };
  const repair = new ServiceRepair({ silent: ms => { assert.equal(ms, REPAIR_TIMES.silenceMs); return silent; }, why: part => part + ' failed' }, lives, async () => { done.push('flush'); }, () => { done.push('exit'); }, REPAIR_TIMES, () => now, line => lines.push(line));
  await repair.check();
  silent = ['payouts']; await repair.check();
  silent = ['sweeps']; await repair.check();
  assert.deepEqual(done, [], 'another loop hangs at every look: each may only be slow');
  silent = ['deposits', 'sweeps']; down = true; await repair.check();
  down = false; await repair.check();
  assert.deepEqual(done, [], 'the database is back: its loops get a minute to go on by themselves');
  assert.match(lines[0], /sweeps: sweeps failed\), and the database does not answer/);
  silent = []; await repair.check();
  silent = ['deposits', 'sweeps']; await repair.check(); lives.mayEndAt = now + 1; await repair.check();
  assert.deepEqual(done, [], 'it rests after too many restarts');
  now++; await repair.check();
  assert.deepEqual(done, ['repair deposits,sweeps', 'flush', 'exit']);
  // A journal that hangs itself holds up nothing.
  done.length = 0;
  const stuck = new ServiceRepair({ silent: () => ['journal'], why: () => '' }, lives, () => new Promise(() => {}), () => { done.push('exit'); }, { ...REPAIR_TIMES, answerMs: 20 }, () => now, () => {});
  await stuck.check(); await stuck.check();
  assert.deepEqual(done, ['repair journal', 'exit']);
});

test('the next start knows how the last life ended, tells the owner, and after three bad ends within a day the service rests', async t => {
  const db = new PostgresDatabase(':memory:');
  t.after(async () => { await db.dropSchema().catch(() => {}); await db.close(); });
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  let now = Date.UTC(2026, 11, 28, 1);
  const chain = new ChainDepositStore(new CryptoStore(db, Promise.resolve(), () => now), chainGatewayConfig({}), () => { throw new Error('no network'); }, () => now, () => {});
  await chain.ready;
  const start = async () => { const lives = new ServiceLives(db, (alert, message) => chain.recordAlert(alert, message), REPAIR_TIMES, () => now); await lives.begin(); return lives; };
  const alerts = async () => (await db.prepare('SELECT code,params,repeats FROM chain_alerts ORDER BY id').all()).map(r => [r.code, JSON.parse(String(r.params)), Number(r.repeats)]);
  let life = await start();
  now += HOUR; await life.end('stop');
  life = await start();
  assert.deepEqual([await alerts(), life.mayEndAt], [[], now], 'a first start and a start after a stop are no news');
  // Every connection of the service is taken: the end is written past them.
  const taken = await Promise.all(Array.from({ length: db.pool.options.max }, () => db.pool.connect()));
  now += HOUR; await life.end('repair', ['payouts', 'sweeps']);
  for (const client of taken) client.release();
  now += MINUTE; life = await start();
  assert.deepEqual(await alerts(), [['service-restarted', { ending: 'repair', parts: 'payouts,sweeps', times: 1 }, 1]]);
  // Killed without a word.
  now += HOUR; life = await start();
  assert.deepEqual((await alerts())[0], ['service-restarted', { ending: 'lost', parts: '', times: 2 }, 2]);
  assert.equal(life.mayEndAt, now);
  now += HOUR; await life.end('repair', ['events']);
  const third = now; now += MINUTE; life = await start();
  assert.deepEqual((await alerts())[1], ['service-failing', { ending: 'repair', parts: 'events', times: SERVICE_REPAIRS }, 1]);
  assert.equal(life.mayEndAt, third + REPAIR_TIMES.restMs);
  // A release in between is no bad end, and the rest goes on.
  now += MINUTE; await life.end('stop'); life = await start();
  assert.deepEqual([(await alerts()).length, life.mayEndAt], [2, third + REPAIR_TIMES.restMs]);
  await life.end('stop');
  now += 25 * HOUR; life = await start();
  assert.equal(life.mayEndAt, now, 'a day later it starts from zero');
  await life.end('stop'); now += 31 * 24 * HOUR; life = await start();
  assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM chain_service_lives').get())!.n), 1, 'old lives are not kept');
  await assert.rejects(new ServiceLives(db, async () => {}, REPAIR_TIMES).end('repair', ['events']), /not recorded/);
  assert.equal(repairTimes({ NODE_ENV: 'production', PAYMENTS_TEST_REPAIR_FASTER: '900' }), REPAIR_TIMES, 'the times are fixed outside the tests');
});

test('the watch begins with the record of the start: one that fails is tried again, and a stop is told as soon as there is something to tell', async t => {
  const said: string[] = [], log = console.error; console.error = line => { said.push(String(line)); };
  t.after(() => { console.error = log; });
  const guard = (begins: (() => Promise<void>)[]) => {
    const done: string[] = [], late = setTimeout(() => { done.push('late'); }, 150);
    const stop = guardService({ mayEndAt: Infinity, begin: () => { done.push('begin'); return begins.shift()!(); }, end: async (ending: string) => { done.push('end ' + ending); } } as unknown as ServiceLives,
      { start: () => { done.push('watch'); return () => { done.push('no watch'); }; } } as unknown as ServiceRepair, late, { ...REPAIR_TIMES, checkMs: 100 });
    return { done, stop };
  };
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)), busy = async () => { throw new Error('busy'); };
  const slow = guard([busy, busy, async () => {}]);
  await wait(400);
  assert.deepEqual(slow.done, ['begin', 'begin', 'begin', 'watch'], 'a start that only cannot be recorded goes on');
  await slow.stop();
  assert.deepEqual(slow.done.slice(4), ['no watch', 'end stop']);
  assert.match(said[0], /not recorded, it is tried again: busy/);
  const hung = guard([() => new Promise(() => {})]);
  await wait(200);
  assert.deepEqual(hung.done, ['begin', 'late'], 'a record that hangs ends the start');
  // Stopped while the record is still on its way.
  let arrive!: () => void;
  const early = guard([() => new Promise(resolve => { arrive = resolve; })]), stopped = early.stop();
  arrive(); await stopped; await wait(200);
  assert.deepEqual(early.done, ['begin', 'end stop']);
});

test('the whole service: hung on its database or standing still it ends itself, and the next start goes on; a healthy one and one without a database stay', async t => {
  const db = new PostgresDatabase('royal_payments');
  await db.ready;
  // The service asks at its start whether its role may read the schema of the game.
  await db.pool.query('CREATE SCHEMA IF NOT EXISTS royal_game');
  const folder = mkdtempSync(join(tmpdir(), 'royal-repair-')), sockets = new Set<Socket>();
  // Between the service and the database: open connections may fall silent, and new ones too.
  let deaf = false;
  const proxy = createServer(socket => {
    if (deaf) { sockets.add(socket); socket.on('error', () => {}); return; }
    const up = connect(Number(process.env.PGPORT ?? 5432), process.env.PGHOST);
    for (const [a, b] of [[socket, up], [up, socket]]) { sockets.add(a); a.on('error', () => {}); a.on('close', () => { sockets.delete(a); b.destroy(); }); a.pipe(b); }
  });
  proxy.listen(0, '127.0.0.1'); await once(proxy, 'listening');
  const silence = () => { for (const socket of sockets) { socket.unpipe(); socket.pause(); } };
  const free = createServer(); free.listen(0, '127.0.0.1'); await once(free, 'listening');
  const port = (free.address() as { port: number }).port; free.close();
  const freeze = join(folder, 'freeze.mjs');
  writeFileSync(freeze, "process.on('SIGUSR2', () => { for (;;); });\n");
  const running = new Set<ReturnType<typeof spawn>>();
  t.after(async () => {
    for (const child of running) child.kill('SIGKILL');
    for (const socket of sockets) socket.destroy();
    proxy.close(); rmSync(folder, { recursive: true, force: true });
    await db.dropSchema().catch(() => {}); await db.close();
  });
  const start = async () => {
    let output = '';
    // The built file of a release is tried the same way: PAYMENTS_ENTRY=dist-server/payments.js.
    const entry = process.env.PAYMENTS_ENTRY, child = spawn(process.execPath, [...(entry ? [] : ['--import', 'tsx']), '--import', freeze, entry ?? 'server/payments/index.ts'], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, NODE_ENV: 'test',
      PGHOST: '127.0.0.1', PGPORT: String((proxy.address() as { port: number }).port), PGDATABASE: process.env.PGDATABASE, PGUSER: process.env.PGUSER, PGPASSWORD: process.env.PGPASSWORD,
      PAYMENTS_REQUEST_SECRET: 'a'.repeat(64), PAYMENTS_EVENT_SECRET: 'b'.repeat(64), PORT: String(port), HOST: '127.0.0.1', PAYMENTS_TEST_REPAIR_FASTER: '900' } });
    running.add(child);
    for (const stream of [child.stdout!, child.stderr!]) stream.on('data', part => { output += part; });
    const ended = once(child, 'exit').then(([code, signal]) => { running.delete(child); return signal ?? code; });
    for (let i = 0; ; i++) {
      if (await fetch(`http://127.0.0.1:${port}/healthz`).then(r => r.ok, () => false)) break;
      if (i > 200 || !running.has(child)) assert.fail('the service did not start: ' + output);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    // The life is recorded right after the service begins to answer.
    for (let i = 0; i < 100 && !(await db.prepare('SELECT 1 FROM chain_service_lives WHERE ended_at IS NULL').get()); i++) await new Promise(resolve => setTimeout(resolve, 50));
    return { child, output: () => output, ended, alive: () => running.has(child),
      within: (ms: number) => Promise.race([ended, new Promise<'still running'>(resolve => { setTimeout(resolve, ms, 'still running').unref(); })]) };
  };
  const last = async () => (await db.prepare('SELECT ending,parts FROM chain_service_lives WHERE ended_at IS NOT NULL ORDER BY id DESC LIMIT 1').get())!;
  const told = async () => (await db.prepare('SELECT code,params FROM chain_alerts ORDER BY last_at,id').all()).map(r => `${r.code} ${JSON.parse(String(r.params)).ending}`);

  let service = await start();
  assert.equal(await service.within(6000), 'still running', 'a healthy service goes on for three times the silence: ' + service.output());
  service.child.kill('SIGTERM');
  assert.equal(await service.within(9000), 0, service.output());
  assert.equal((await last()).ending, 'stop');

  service = await start();
  assert.deepEqual(await told(), []);
  silence();
  assert.equal(await service.within(20_000), 1, 'its connections hang, the database answers: ' + service.output());
  assert.deepEqual({ ...await last() }, { ending: 'repair', parts: 'events' });

  service = await start();
  assert.deepEqual(await told(), ['service-restarted repair']);
  service.child.kill('SIGUSR2');
  assert.equal(await service.within(20_000), 'SIGKILL', 'the whole program stands still');
  assert.match(service.output(), /stands still/);

  service = await start();
  assert.equal((await last()).ending, 'lost');
  assert.deepEqual(await told(), ['service-restarted lost']);
  deaf = true; silence();
  assert.equal(await service.within(12_000), 'still running', 'no database: a restart would not bring it back');
  assert.match(service.output(), /database does not answer/);
  deaf = false; for (const socket of [...sockets]) socket.destroy();
  assert.equal(await service.within(5000), 'still running', 'it goes on by itself once the database is back');
  assert.ok((await fetch(`http://127.0.0.1:${port}/healthz/loops`)).ok);
  service.child.kill('SIGTERM');
  assert.equal(await service.within(9000), 0, service.output());
});
