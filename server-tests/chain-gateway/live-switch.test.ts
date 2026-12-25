import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { privateToAddress } from '@ethereumjs/util';
import pg from 'pg';
import { databaseConfig, PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import { PaymentCredits } from '../../server/payments/credits';
import { ChainDepositStore } from '../../server/chain-gateway/deposits';
import { chainGatewayConfig } from '../../server/chain-gateway/config';
import { launchSettings, complete } from '../../scripts/crypto-gateway/mainnet-launch';
import { completeTron, tronSettings } from '../../scripts/crypto-gateway/tron-launch';
import { checksumAddress } from '../../server/chain-gateway/address';
import { randomGasKey } from '../../server/chain-gateway/signer';
import { filled, newKeys } from './launch-fixture';
import { apiKeyPair, keyFileOf } from './turnkey-fixture';
import { filled as filledTron } from './tron-launch-fixture';

// The SQL of deployment/cashier-live on a real PostgreSQL with the stores of the service, and what the service says of settings before a switch.

const STAMP = '20261225120000', at = (n: number) => '0x' + n.toString(16).padStart(40, '0');
const script = (name: string) => readFileSync(new URL('../../deployment/cashier-live/' + name, import.meta.url), 'utf8').replaceAll('STAMP', STAMP);
const TEST_FILE = JSON.stringify({ networks: [{ id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: at(0xfac), blockSeconds: 2, maxBlockRange: 1000, lookbackSeconds: 600,
  dailyRequestBudget: { primary: 100_000, secondary: 100_000 }, depositRisk: { mode: 'testnet-skip', holdScore: 71 }, tokens: [{ symbol: 'USDC', contract: at(0xc0ffee), decimals: 6, blacklist: 'none' }] }] });
const nodes = (id: string) => Object.fromEntries(['PRIMARY', 'SECONDARY'].map(end => [`CHAIN_GATEWAY_RPC_${id}_${end}`, `https://${end.toLowerCase()}.invalid`]));

const kit = fileURLToPath(new URL('../../deployment/cashier-live', import.meta.url));
/** What journal() of switch.py says of this database: its own questions, asked here in place of docker. */
async function journal(admin: pg.Pool) {
  const run = spawn('python3', ['-B', '-c', `import json, sys
sys.path.insert(0, sys.argv[1])
import switch
def ask(text):
    print(json.dumps(text), flush=True)
    return json.loads(sys.stdin.readline())
switch.sql = ask
print(json.dumps({'held': switch.journal()}), flush=True)`, kit], { stdio: ['pipe', 'pipe', 'inherit'] });
  for await (const line of createInterface({ input: run.stdout })) {
    const said = JSON.parse(line) as string | { held: unknown };
    if (typeof said !== 'string') return said.held;
    const [[value]] = (await admin.query({ text: said, rowMode: 'array' })).rows;
    run.stdin.write(JSON.stringify(JSON.stringify(value)) + '\n');
  }
  throw new Error('switch.py said nothing');
}

test('the switch keeps the test journal whole beside an empty one, and the way back closes with the first address or money of the real one', async t => {
  const admin = new pg.Pool({ ...databaseConfig(), max: 4 });
  t.after(() => admin.end());
  await admin.query('CREATE ROLE royal_payments_app');
  const open = (schema: string) => new PostgresDatabase(schema, { config: databaseConfig() });
  const service = async (env: Record<string, string>, file: string) => {
    const db = open('royal_payments');
    await db.exec('CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY)');
    const outbox = new PaymentOutbox(db, 'http://game:2567/internal/payments/events', 'e'.repeat(64)), store = new CryptoStore(db, outbox.ready, undefined, change => outbox.record(change), () => true);
    const chain = new ChainDepositStore(store, chainGatewayConfig({ NODE_ENV: 'test', CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'x', ...env }, () => file), () => { throw new Error('No node is asked'); });
    return { db, store, chain };
  };
  const rows = async (sql: string) => (await admin.query(sql)).rows, player = randomUUID();
  const testCoins = nodes('BASE_SEPOLIA'), s = launchSettings(filled(newKeys()));
  const real = JSON.stringify(complete(s.gateway, { safe: at(0xa1), module: at(0xa2), factory: at(0xa3) } as never, s.delay)), realEnv = { ...nodes('BASE') };

  const game = open('royal_game'), credits = new PaymentCredits(game, game.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)'));
  await credits.ready;
  await game.prepare('INSERT INTO accounts VALUES (?)').run(player);
  await game.prepare('INSERT INTO payment_credit_wallets VALUES (?,70,5)').run(player);
  const cash = open('royal_cash');
  await cash.exec('CREATE TABLE cash_accounts(id TEXT PRIMARY KEY)');
  await cash.prepare('INSERT INTO cash_accounts VALUES (?)').run(player);
  let now = await service(testCoins, TEST_FILE);
  await now.chain.ready;
  await now.chain.requestSearch(player, 'base-sepolia');
  await now.db.close();
  // The journal itself refuses to change its money: only an empty one of its own can take the real settings.
  now = await service(realEnv, real);
  await assert.rejects(now.chain.ready, /require separate payment databases/);
  await now.db.close(); await cash.close(); await game.close();

  await admin.query(script('switch.sql'));
  assert.deepEqual(await rows('SELECT * FROM royal_game.payment_credit_wallets'), []);
  assert.deepEqual(await rows(`SELECT network FROM royal_payments_test_${STAMP}.chain_addresses`), [{ network: 'base-sepolia' }]);
  assert.deepEqual(await rows("SELECT pg_get_userbyid(nspowner) AS owner,to_regnamespace('royal_cash') AS cash FROM pg_namespace WHERE nspname='royal_payments'"), [{ owner: 'royal_payments_app', cash: null }]);
  assert.deepEqual(await journal(admin), { environment: null, networks: [], used: false }, 'a schema without a table');
  now = await service(realEnv, real);
  await now.chain.ready;
  assert.deepEqual(await journal(admin), { environment: 'mainnet', networks: [], used: false });
  await assert.rejects(admin.query(script('switch.sql').replaceAll(STAMP, '20261225130000')), /The journal does not hold test coins/);
  await admin.query('ROLLBACK');
  await now.db.close();

  // Back, with and without the schema of the games, and forth again.
  await admin.query(script('restore.sql'));
  assert.deepEqual(await rows('SELECT * FROM royal_game.payment_credit_wallets'), [{ user_id: player, available_units: 70, reserved_units: 5 }]);
  assert.deepEqual(await rows('SELECT (SELECT id FROM royal_cash.cash_accounts) AS id,(SELECT environment FROM royal_payments.chain_ledger_environment) AS environment'), [{ id: player, environment: 'test' }]);
  assert.deepEqual(await rows(`SELECT environment FROM royal_payments_unused_${STAMP}.chain_ledger_environment`), [{ environment: 'mainnet' }]);
  assert.deepEqual(await rows("SELECT to_regclass('royal_payments.game_credit_wallets') AS left"), [{ left: null }]);
  now = await service(testCoins, TEST_FILE);
  await now.chain.ready;
  await now.db.close();
  await admin.query(`DROP SCHEMA royal_payments_unused_${STAMP} CASCADE`);

  await admin.query(script('switch.sql'));
  now = await service(realEnv, real);
  await now.chain.ready;
  const games = open('royal_cash');
  await games.exec('CREATE TABLE cash_accounts(id TEXT PRIMARY KEY)');
  await games.close();
  // Money needs no address: the owner may credit a player, and take the casino's own money out.
  const closed = async (part: string, networks: string[]) => {
    assert.deepEqual(await journal(admin), { environment: 'mainnet', networks, used: true });
    await assert.rejects(admin.query(script('restore.sql')), new RegExp('Real money is already in the journal: ' + part));
    await admin.query('ROLLBACK');
  };
  await now.db.prepare('INSERT INTO accounts VALUES (?)').run(player);
  await now.db.prepare('INSERT INTO crypto_ledger(account_id,operation_id,entry_key,available_delta,reserved_delta,counterparty_delta,balance_units,reserved_units,created_at) VALUES (?,?,?,1,0,-1,1,0,1)').run(player, randomUUID(), 'adjustment:x');
  await closed('crypto_ledger', []);
  await now.chain.requestSearch(player, 'base');
  await closed('chain_addresses', ['base']);
  await now.db.close();
  assert.deepEqual(await rows('SELECT environment FROM royal_payments.chain_ledger_environment'), [{ environment: 'mainnet' }], 'a refused way back changes nothing');
});

test('switch.py and the service agree on every file and setting; the service judges them without a database, and says why it would not start', t => {
  const secrets = mkdtempSync(join(tmpdir(), 'royal-live-')), folder = join(secrets, 'next');
  t.after(() => rmSync(secrets, { recursive: true, force: true }));
  mkdirSync(folder, { mode: 0o700 });
  const keys = newKeys(), pair = apiKeyPair(), one = randomBytes(32).toString('hex');
  const s = launchSettings(filled(keys, file => { file.gateway.turnkey!.apiPublicKey = pair.publicKey; }));
  const base = complete(s.gateway, { safe: at(0xa1), module: at(0xa2), factory: at(0xa3) } as never, s.delay) as Record<string, any>;
  const w = tronSettings(filledTron()), tron = completeTron(w.gateway, { vault: at(0xc1), factory: at(0xc2) }, w.delay) as Record<string, any>;
  // The gas key of a fixture stays inside it, so this one is made here and named in the settings.
  const gas = randomGasKey(), networks = { ...base, gasPayer: checksumAddress('0x' + Buffer.from(privateToAddress(gas)).toString('hex')), networks: [...base.networks, ...tron.networks] };
  const ends = ['primary', 'secondary', 'primary-spare', 'secondary-spare'];
  const write = (name: string, text: string) => { rmSync(join(folder, name), { force: true }); writeFileSync(join(folder, name), text, { mode: 0o400 }); };
  for (const [name, text] of Object.entries({ 'networks.json': JSON.stringify(networks), 'gas-key': Buffer.from(gas).toString('hex'), 'sender-key': one, 'telegram-token': '12345678:' + 'a'.repeat(35),
    'misttrack-key': 'm'.repeat(32), 'turnkey-key.json': JSON.stringify(keyFileOf(pair)), 'signer-secret': randomBytes(32).toString('hex'),
    'settings.json': JSON.stringify({ accounts: 'all', minDepositUnits: '5000000', payoutsOpen: false }),
    ...Object.fromEntries(['base', 'tron'].flatMap(id => ends.map(end => [`rpc-${id}-${end}`, `https://${end}.${id}.invalid/v1#node-key`]))) })) write(name, text);

  // The settings as Compose would give them to the container.
  const made = spawnSync('python3', ['-B', '-c', `import json, os, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import switch
switch.SECRETS = Path(sys.argv[2]); switch.NEXT = switch.SECRETS / 'next'; switch.ROOT_USER = switch.SERVICE_USER = os.getuid()
mounted, chosen, _ = switch.read_new()
print(json.dumps(switch.overlay(switch.NEXT, mounted, chosen)))`, kit, secrets], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const overlay = JSON.parse(made.stdout) as { services: { payments: { environment: Record<string, string> } }; secrets: Record<string, { file: string }> };
  const env = Object.fromEntries(Object.entries(overlay.services.payments.environment).map(([name, value]) => [name, value.startsWith('/run/secrets/') ? overlay.secrets[value.slice(13)].file : value]));
  const ask = (more: Record<string, string> = {}) => {
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'server/payments/index.ts', '--check-settings'], { encoding: 'utf8', cwd: fileURLToPath(new URL('../..', import.meta.url)),
      env: { PATH: process.env.PATH, NODE_ENV: 'production', PGHOST: '127.0.0.1', PGPORT: '1', PAYMENTS_REQUEST_SECRET: 'd'.repeat(64), PAYMENTS_EVENT_SECRET: 'e'.repeat(64), ...env, ...more } });
    return { status: run.status, answer: JSON.parse(run.stdout) as Record<string, any>, text: run.stdout + run.stderr };
  };
  const { status, answer, text } = ask();
  assert.equal(status, 0, text);
  assert.deepEqual([answer.environment, answer.accounts, answer.minDepositUnits, answer.payoutsOpen, answer.games, answer.autoApprove, answer.withdrawalsPerDay], ['mainnet', 'all', '5000000', false, false, false, 1]);
  assert.deepEqual([answer.signer, answer.reserveSigner, answer.telegram, answer.sanctions, answer.ownerWithdrawals], ['turnkey', true, true, true, true]);
  assert.deepEqual(answer.networks.map((n: any) => [n.id, n.spareNodes, n.collects, n.payout.enabled, n.payoutError]), [['base', true, true, true, undefined], ['tron', true, true, true, undefined]]);
  assert.match(answer.networks[1].wallet, /^T\w{33}$/);
  for (const hidden of ['node-key', '.invalid', '555000111', one, pair.privateKey, 'm'.repeat(32)]) assert.ok(!text.includes(hidden), hidden);
  // With payouts open the games open too: what can be won there can be taken out.
  assert.deepEqual((({ payoutsOpen, games }) => [payoutsOpen, games])(ask({ CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: 'true' }).answer), [true, true]);

  write('gas-key', randomBytes(32).toString('hex'));
  const wrong = ask();
  assert.deepEqual([wrong.status, Object.keys(wrong.answer)], [2, ['error']]);
  assert.match(wrong.answer.error, /gas/i);
});
