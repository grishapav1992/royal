import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';

// The hourly copy of the production database (deployment/finance/operations.py) takes only the schemas on its list, checks that each of
// their tables has a primary key and that each runtime login writes only to its own schemas. One table that breaks this stops the copy of
// everything, and a schema missing from the list is left out without a word. Here the real servers make their tables under the production
// names and logins, and the real tool looks at them. pg_dump itself needs the database container and is checked on the server.

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const admin = { host: process.env.PGHOST!, port: Number(process.env.PGPORT), user: process.env.PGUSER!, password: process.env.PGPASSWORD! };
const database = 'royal_backup_' + randomUUID().replaceAll('-', ''), password = randomBytes(24).toString('hex');
const logins = ['royal_game_app', 'royal_payments_app'];
const closing: (() => Promise<unknown>)[] = [];

const cluster = new pg.Client({ ...admin, database: process.env.PGDATABASE! });
await cluster.connect();
await cluster.query('CREATE DATABASE ' + database);
for (const login of logins) {
  await cluster.query(`CREATE ROLE ${login} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
  await cluster.query(`GRANT CONNECT, CREATE ON DATABASE ${database} TO ${login}`);
}
const owner = new pg.Client({ ...admin, database });
await owner.connect();
after(async () => {
  for (const close of closing.reverse()) await close();
  await owner.end();
  await cluster.query(`DROP DATABASE ${database} WITH (FORCE)`);
  for (const login of logins) await cluster.query('DROP ROLE ' + login);
  await cluster.end();
});

type Report = { schemas: string[]; owners: Record<string, string>; logins: string[]; copied: string[]; checked: string[]; unsafe_roles: number; digest: string };
const report = async (schema = 'royal_cash'): Promise<Report> => JSON.parse((await promisify(execFile)(process.env.ROYAL_TEST_PYTHON ?? 'python3',
  [join(root, 'server-tests/chain-gateway/backup.py'), process.execPath, JSON.stringify(admin), database, schema], { timeout: 120_000 })).stdout);

test('the hourly copy takes the money of the games and of the cashier', async () => {
  Object.assign(process.env, { PGDATABASE: database, PGPASSWORD: password });
  // The payment service, as server/payments/index.ts starts it.
  process.env.PGUSER = 'royal_payments_app';
  await owner.query('CREATE SCHEMA royal_payments AUTHORIZATION royal_payments_app');
  const { createPaymentRuntime } = await import('../../server/payments/runtime');
  const payments = createPaymentRuntime({ ...process.env, PAYMENTS_REQUEST_SECRET: randomBytes(32).toString('hex'), PAYMENTS_EVENT_SECRET: randomBytes(32).toString('hex') });
  closing.push(() => payments.db.close());
  await Promise.all([payments.store.ready, payments.outbox.ready, payments.stars.ready, payments.chain.ready]);
  // The games on the money of the cashier, as server/cash/index.ts and server/risk/routes.ts start them: the server makes the schema itself.
  process.env.PGUSER = 'royal_game_app';
  const { CashGames } = await import('../../server/cash/store'), { RiskStore } = await import('../../server/risk/store');
  const cash = new CashGames({} as ConstructorParameters<typeof CashGames>[0]);
  closing.push(() => cash.db.close());
  await cash.ready; await new RiskStore(cash.db, cash.ready).ready;
  const player = randomUUID();
  await cash.deposit(player, randomBytes(32).toString('hex'), 25_000_000n);

  const made = (await owner.query("SELECT schemaname||'.'||tablename AS name FROM pg_tables WHERE schemaname IN ('royal_cash','royal_payments')")).rows.map(row => row.name as string);
  assert.ok(made.includes('royal_cash.cash_transfers') && made.includes('royal_payments.chain_deposits'));
  const first = await report();
  assert.deepEqual(made.filter(name => !first.copied.includes(name)), [], 'tables left out of the copy');
  assert.deepEqual(first.checked, first.copied);
  assert.equal(first.owners.royal_cash, 'royal_game_app');
  assert.equal(first.unsafe_roles, 0);

  // A changed balance is seen after a restore, and a login that may write to the money of another service stops the copy.
  assert.equal((await owner.query('UPDATE royal_cash.cash_transfers SET cents=cents+1')).rowCount, 1);
  await owner.query('GRANT USAGE ON SCHEMA royal_cash TO royal_payments_app; GRANT UPDATE ON royal_cash.cash_transfers TO royal_payments_app');
  const second = await report();
  assert.notEqual(second.digest, first.digest);
  assert.equal(second.unsafe_roles, 1);
  // Why every new table needs a primary key: without one there is no copy of anything.
  await owner.query('CREATE TABLE royal_cash.without_key(id BIGINT)');
  await assert.rejects(report('none'), /fingerprint_primary_key_invalid/);
  await owner.query('DROP TABLE royal_cash.without_key');
});

test('every schema the servers write to is on the list of the copy', async () => {
  const { schemas, owners, logins: known } = await report('none'), used = new Set<string>();
  const read = (directory: string) => {
    for (const item of readdirSync(join(root, directory), { withFileTypes: true })) {
      const path = directory + '/' + item.name;
      if (item.isDirectory()) read(path);
      else if (/\.ts$/.test(item.name) && !/ \d+\.ts$/.test(item.name))
        for (const match of readFileSync(join(root, path), 'utf8').matchAll(/new PostgresDatabase\(\s*['"`](royal_[a-z_]+)/g)) used.add(match[1]);
    }
  };
  read('server');
  assert.ok(used.has('royal_payments') && used.has('royal_cash'));
  assert.deepEqual([...used].filter(schema => !schemas.includes(schema) || !known.includes(owners[schema])), []);
});
