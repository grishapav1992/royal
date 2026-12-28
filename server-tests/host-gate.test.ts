import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import pg from 'pg';
import { PostgresDatabase } from '../server/database';
import { CashGames, type CashPayments } from '../server/cash/store';
import { VirtualPvpLedger } from '../server/pvp/virtual-wallet';

// What a replacement of the game server waits for (deployment/host-gate/quiesce.cjs), on PostgreSQL and with the real tables of the cash balance.
const GATE = 'deployment/host-gate/quiesce.cjs', BASE = 'deployment/releases/cat-purr-hall-only-20261030-v1/quiesce.cjs';
type Gate = { TABLES: string[]; CASH_TABLES: string[]; ACTIVE_SQL: string; decorateClient(client: pg.Client, base: unknown): pg.Client };
type Base = { runGate(options: object): Promise<number> };

/** The file as the installer runs it, on schemas of this test. */
function load<T>(file: string, game: string, cash: string): T {
  const module = { exports: {} as T, parent: {} };
  new Function('module', 'exports', 'require', readFileSync(file, 'utf8').replaceAll('royal_game', game).replaceAll('royal_cash', cash))(module, module.exports, createRequire(import.meta.url));
  return module.exports;
}

test('the game server is not replaced while a player has a stake of the money of the cashier', { timeout: 60_000 }, async () => {
  const cashDb = new PostgresDatabase(':memory:'), cash = new CashGames({} as CashPayments, { db: cashDb }), pvp = new VirtualPvpLedger(cashDb, cash.wallet);
  await cash.ready; await pvp.ready;
  const game = 'gate_' + randomUUID().replaceAll('-', ''), gate = load<Gate>(GATE, game, cashDb.schema), base = load<Base>(BASE, game, cashDb.schema);
  const client = () => new pg.Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE, user: process.env.PGUSER, password: process.env.PGPASSWORD });
  const admin = client(); await admin.connect();
  const account = randomUUID();
  const active = async () => Number((await admin.query(gate.ACTIVE_SQL)).rows[0].active);
  /** Runs the gate to its end: true when it had the server for itself, false when it gave up waiting. */
  const run = async (held?: () => Promise<void>) => {
    const input = new PassThrough(), output = new PassThrough(), events: string[] = [];
    const quiet = new Promise<void>(resolve => output.on('data', chunk => { for (const line of String(chunk).split('\n').filter(Boolean)) { events.push(JSON.parse(line).event); if (events.at(-1) === 'quiet') resolve(); } }));
    const end = base.runGate({ client: gate.decorateClient(client(), base), input, output, errorOutput: new PassThrough(),
      timings: { drainMs: 1500, leaseMs: 10_000, heartbeatMs: 200, pollMs: 50, queryMs: 1000, closeMs: 1000, writeMs: 1000 } });
    if (await Promise.race([quiet.then(() => true), end.then(() => false)])) {
      await held?.();
      input.write(JSON.stringify({ op: 'release', nonce: 'a'.repeat(32) }) + '\n');
    }
    return { code: await end, quiet: events.includes('quiet'), waited: events.includes('waiting') };
  };
  try {
    await admin.query(`CREATE SCHEMA ${game}`);
    for (const name of gate.TABLES) await admin.query(`CREATE TABLE ${game}.${name}(state TEXT,game_id TEXT)`);
    await cash.deposit(account, 'c'.repeat(64), 100_000_000n);
    assert.equal(await active(), 0);

    // A match of two players: the stake is held, and the gate gives up instead of cutting the match off.
    const matchId = randomUUID(); await pvp.pvpHold(account, { matchId, gameId: 'chess', stakeUnits: '50000000' });
    assert.equal(await active(), 1);
    const refused = await run(); assert.deepEqual([refused.code === 0, refused.quiet, refused.waited], [false, false, true]);
    await pvp.pvpFinish(account, { matchId, winnerId: null, reason: 'server' });
    assert.equal(await active(), 0);

    // While the server is replaced nothing changes on the cash balance either.
    const other = client(); await other.connect();
    try {
      const free = await run(async () => {
        await other.query('BEGIN'); await other.query("SET LOCAL lock_timeout='100ms'");
        await assert.rejects(other.query(`UPDATE ${cashDb.schema}.demo_wallets SET balance=balance`), { code: '55P03' });
        await other.query('ROLLBACK');
      });
      assert.deepEqual([free.code, free.quiet], [0, true]);
      await other.query(`UPDATE ${cashDb.schema}.demo_wallets SET balance=balance`);
    } finally { await other.end(); }
  } finally {
    await admin.query(`DROP SCHEMA IF EXISTS ${game} CASCADE`); await admin.end();
    await cashDb.dropSchema(); await cash.stop();
  }
});
