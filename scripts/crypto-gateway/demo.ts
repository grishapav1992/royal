import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync, type WriteStream } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { checksumAddress } from '../../server/chain-gateway/address';
import { temporaryDatabase } from '../database-test';
import {
  CHAINS, DEMO_ACCOUNTS_FILE, KEY_FILES, demoPlan, option, readDeployment, refuseProduction, safeDeploymentFile, testWallets, UsageError, writePrivateText,
} from './testnet';

// The local demo of the own crypto gateway: a real deposit and a real payout in the browser.
//   npm run demo:crypto                       local chain (default)
//   npm run demo:crypto -- --chain base-sepolia
//   npm run demo:crypto -- --chain base-sepolia --new-factory   once, with the owner: the setup replaces a factory of the old build
//   npm run demo:crypto -- --chain base-sepolia --safe          Safe mode: the payout money in a Safe, payouts through the payout module v2
//   npm run demo:crypto -- --safe                               Safe mode on the local chain
// With --safe the network is prepared by safe-setup.ts (it runs testnet-setup.ts first) and the payment service reads the Safe settings
// (<chain>-safe-networks.json); with ~/.royal-testnet/turnkey-settings.json it signs payouts through Turnkey (TURNKEY_API_KEY_FILE
// ~/.royal-testnet/turnkey-api-key.json, no casino wallet key file), without it the casino wallet's key file is the payout key.
// It starts the local chain (for local), prepares the network (testnet-setup.ts), an embedded PostgreSQL in a temporary directory,
// the payment service with the gateway on and the game server serving the casino, and creates a demo player and a demo owner who
// opens /admin. The logins are written to ~/.royal-testnet/demo-accounts.txt (owner-only, outside Git). Stop with Ctrl+C or "stop".
// It never reads a .env file: every process gets only the settings below. It refuses NODE_ENV=production and touches no production host.

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEMO_EMAILS = { player: 'player@demo.royal.test', owner: 'owner@demo.royal.test' };

refuseProduction();
if (process.argv[2] === '--create-accounts') await createAccounts();
else {
  try { await main(process.argv.slice(2)); } catch (error) {
    console.error(error instanceof Error ? error.message : 'Показ не запустился.');
    process.exit(error instanceof UsageError ? 2 : 1);
  }
}

/** Child mode: creates (or signs in) the two demo accounts in the game database and prints their ids. */
async function createAccounts() {
  const env = process.env;
  if (env.ROYAL_DEMO_LOCAL !== '1' || env.PGHOST !== '127.0.0.1' || env.PGDATABASE !== 'royal_test' ||
      !env.PGPORT || !env.PGPASSWORD || env.DATABASE_URL || env.DATABASE_URL_FILE || !env.ROYAL_DEMO_LOGINS) {
    console.error('Создание аккаунтов доступно только для временной базы показа.');
    process.exit(2);
  }
  const { accounts } = await import('../../server/accounts');
  const logins = JSON.parse(process.env.ROYAL_DEMO_LOGINS ?? '{}') as Record<'player' | 'owner', { email: string; password: string }>;
  const player = await accounts.login(logins.player.email, logins.player.password), owner = await accounts.login(logins.owner.email, logins.owner.password);
  await accounts.rename(player.account.id, 'Демо игрок');
  await accounts.rename(owner.account.id, 'Владелец демо');
  for (const session of [player, owner]) await accounts.logout(session.token);
  console.log('ROYAL_DEMO_ACCOUNTS ' + JSON.stringify({ player: player.account.id, owner: owner.account.id }));
  await accounts.close();
  process.exit(0);
}

interface Child { name: string; process: ChildProcess }

async function main(argv: string[]) {
  if (argv.includes('--no-build')) throw new UsageError('--no-build недоступен. Для показа нужна локальная сборка.');
  const plan = demoPlan(argv), chain = plan.chain;
  const port = Number(option(argv, '--port') ?? '2600'), paymentsPort = port + 1;
  if (!Number.isInteger(port) || port < 1024 || port > 65000) throw new UsageError('--port: от 1024 до 65000');
  const logDir = option(argv, '--log-dir');
  const wallets = testWallets();
  for (const p of [port, paymentsPort, ...(chain === 'local' ? [8545, 8546] : [])]) {
    if (!await portFree(p)) throw new Error(`Порт ${p} занят. Останови прежний показ или выбери другой: --port <номер>.`);
  }

  const children: Child[] = [], logs: WriteStream[] = [];
  let database: Awaited<ReturnType<typeof temporaryDatabase>> | undefined, secrets = '', stopping = false;
  const stop = async (code: number, why?: string) => {
    if (stopping) return;
    stopping = true;
    if (why) console.error(why);
    console.log('Останавливаю показ...');
    for (const child of [...children].reverse()) await stopChild(child);
    await database?.cleanup().catch(() => console.error('Временную базу не удалось удалить.'));
    if (secrets) rmSync(secrets, { recursive: true, force: true });
    for (const log of logs) log.end();
    console.log('Показ остановлен. Локальная сеть и база удалены вместе с ним.');
    process.exit(code);
  };
  process.once('SIGINT', () => { void stop(0); }); process.once('SIGTERM', () => { void stop(0); }); process.once('SIGHUP', () => { void stop(0); });

  // Every process gets only these settings and never a .env file.
  const base: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG ?? 'en_US.UTF-8',
    NODE_ENV: 'development', ROYAL_DEMO_LOCAL: '1' };
  const run = (name: string, args: string[], env: NodeJS.ProcessEnv, ready?: RegExp) => new Promise<Child>((accept, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const record: Child = { name, process: child };
    children.push(record);
    const log = logDir ? createWriteStream(join(logDir, name + '.log'), { flags: 'a', mode: 0o600 }) : undefined;
    if (log) logs.push(log);
    let started = !ready;
    for (const stream of [child.stdout!, child.stderr!]) {
      createInterface({ input: stream }).on('line', line => {
        log?.write(`${new Date().toLocaleTimeString('ru-RU')} ${line}\n`);
        console.log(`[${name}] ${line}`);
        if (!started && ready!.test(line)) { started = true; accept(record); }
      });
    }
    child.once('error', reject);
    child.once('exit', code => {
      if (!started) reject(new Error(`${name}: процесс завершился с кодом ${code} до готовности.`));
      else if (!stopping && ready) void stop(1, `${name}: процесс неожиданно завершился (код ${code}).`);
    });
    if (started) accept(record);
  });
  const once = (name: string, args: string[], env: NodeJS.ProcessEnv = {}) => new Promise<string>((accept, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env: { ...base, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push({ name, process: child });
    let output = '';
    for (const stream of [child.stdout!, child.stderr!]) {
      createInterface({ input: stream }).on('line', line => { output += line + '\n'; if (!line.startsWith('ROYAL_DEMO_')) console.log(`[${name}] ${line}`); });
    }
    child.once('error', reject);
    child.once('close', code => code === 0 ? accept(output) : reject(new Error(`${name}: не получилось (код ${code}).`)));
  });

  try {
    if (chain === 'local') {
      console.log('1. Локальная сеть');
      await run('сеть', ['--import', 'tsx', 'scripts/crypto-gateway/dev-chain.ts'], {}, /Локальная сеть готова/);
    }
    console.log(plan.safe ? '2. Подготовка сети и режима Safe: фабрики адресов, тестовые монеты, Safe, модуль вывода, настройки'
      : '2. Подготовка сети: фабрика адресов, тестовые монеты, настройки');
    await once('подготовка', ['--import', 'tsx', plan.script, ...plan.setup]);
    const deployment = readDeployment(chain)!;
    // Written by safe-setup.ts only after the gateway's own Safe check passed; the addresses are shown with the logins.
    const safe = plan.safe ? JSON.parse(readFileSync(safeDeploymentFile(chain), 'utf8')) as { safe: string; module: string; payer: string } : null;

    console.log('3. Сборка кассы и кабинета');
    // A production build (a development build talks to the lobby through the dev proxy path) that reads no .env file.
    await once('сборка', ['--input-type=module', '-e', "import { build } from 'vite'; await build({ envDir: false, mode: 'production', logLevel: 'error' });"],
      { NODE_ENV: 'production' });

    console.log('4. Временная база PostgreSQL');
    database = await temporaryDatabase();
    // The embedded database adds its own Ctrl+C handler that stops the database and exits at once, before the services
    // are stopped and the temporary folder is removed. The demo's own handler does all of it, in that order.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.removeAllListeners(signal);
    process.once('SIGINT', () => { void stop(0); }); process.once('SIGTERM', () => { void stop(0); }); process.once('SIGHUP', () => { void stop(0); });
    const db = { PGHOST: database.env.PGHOST, PGPORT: database.env.PGPORT, PGDATABASE: database.env.PGDATABASE, PGUSER: database.env.PGUSER,
      PGPASSWORD: database.env.PGPASSWORD, PGSSLMODE: 'disable' };
    const client = new pg.Client({ host: db.PGHOST, port: Number(db.PGPORT), database: db.PGDATABASE, user: db.PGUSER, password: db.PGPASSWORD });
    await client.connect();
    await client.query('CREATE SCHEMA royal_payments');
    await client.end();

    console.log('5. Демо аккаунты');
    const logins = demoLogins();
    const created = await once('аккаунты', ['--import', 'tsx', 'scripts/crypto-gateway/demo.ts', '--create-accounts'], { ...db, ROYAL_DEMO_LOGINS: JSON.stringify(logins) });
    const ids = JSON.parse(created.split('\n').find(line => line.startsWith('ROYAL_DEMO_ACCOUNTS '))!.slice('ROYAL_DEMO_ACCOUNTS '.length)) as { player: string; owner: string };

    // Fresh service secrets for this run only, in owner-only files of a temporary directory.
    secrets = mkdtempSync(join(tmpdir(), 'royal-demo-secrets-'));
    for (const name of ['request', 'event']) writeFileSync(join(secrets, name), randomBytes(32).toString('hex'), { mode: 0o600 });
    const service = { PAYMENTS_REQUEST_SECRET_FILE: join(secrets, 'request'), PAYMENTS_EVENT_SECRET_FILE: join(secrets, 'event'), FINANCE_ADMIN_ACCOUNT_IDS: ids.owner };
    const rpcKey = 'CHAIN_GATEWAY_RPC_' + CHAINS[chain].network.toUpperCase().replace(/-/g, '_');

    console.log('6. Платёжный сервис со шлюзом');
    await run('платежи', ['--import', 'tsx', 'server/payments/index.ts'], { ...db, ...service, PORT: String(paymentsPort),
      PAYMENTS_GAME_EVENTS_URL: `http://127.0.0.1:${port}/internal/payments/events`,
      CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_GAMES_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: plan.configFile,
      [rpcKey + '_PRIMARY']: CHAINS[chain].primary, [rpcKey + '_SECONDARY']: CHAINS[chain].secondary,
      CHAIN_GATEWAY_GAS_KEY_FILE: KEY_FILES.gas, ...plan.signer });
    await waitHealthy(`http://127.0.0.1:${paymentsPort}/healthz`, 'платёжный сервис');

    console.log('7. Игровой сервер с кассой');
    await run('игра', ['--import', 'tsx', 'server/index.ts'], { ...db, ...service, PORT: String(port), PAYMENTS_SERVICE_URL: `http://127.0.0.1:${paymentsPort}/`, CASH_GAMES_ENABLED: 'true' },
      /Royal server listening/);
    await waitHealthy(`http://127.0.0.1:${port}/healthz`, 'игровой сервер');

    const text = [
      'Демо собственного криптошлюза (тестовые данные, не для боя)',
      `Сеть: ${CHAINS[chain].name}`,
      `Казино: http://127.0.0.1:${port}/`,
      `Кабинет владельца: http://127.0.0.1:${port}/admin`,
      `Свой кошелёк игрока для перевода и вывода (оператор): ${checksumAddress(wallets.operator)}`,
      `Перевод на адрес пополнения: node --import tsx scripts/crypto-gateway/send-deposit.ts --chain ${chain} --to <адрес из кассы> --amount 25 --token USDC`,
      `Тестовые монеты: USDC ${checksumAddress(deployment.tokens.USDC.contract)}, USDT ${checksumAddress(deployment.tokens.USDT.contract)}`,
      ...(safe ? [`Режим Safe: Safe ${checksumAddress(safe.safe)}, модуль вывода ${checksumAddress(safe.module)}, ключ выводов `
        + `${checksumAddress(safe.payer)} (${plan.turnkey ? 'Turnkey' : 'ключ кошелька казино'})`] : []),
      '',
    ].join('\n');
    writePrivateText(DEMO_ACCOUNTS_FILE, [text,
      `Игрок: ${logins.player.email} / ${logins.player.password}`,
      `Владелец: ${logins.owner.email} / ${logins.owner.password}`,
      '',
    ].join('\n'));
    console.log(text);
    console.log(`Логины сохранены в ${DEMO_ACCOUNTS_FILE}.`);
    console.log('Остановить: Ctrl+C или набери stop и Enter. Всё временное (сеть, база) удаляется при остановке.');
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', input => { if (String(input).trim() === 'stop') void stop(0); });
  } catch (error) {
    await stop(1, error instanceof Error ? error.message : 'Показ не запустился.');
  }
}

/** The same demo logins on every run, so the owner can keep them; new passwords only when the file is missing. */
function demoLogins() {
  const file = existsSync(DEMO_ACCOUNTS_FILE) ? lstatSync(DEMO_ACCOUNTS_FILE) : null;
  const saved = file?.isFile() && !(file.mode & 0o077) ? readFileSync(DEMO_ACCOUNTS_FILE, 'utf8') : '';
  const passwordOf = (label: string, email: string) => saved.match(new RegExp(`^${label}: ${email.replace(/[.]/g, '\\.')} / (\\S+)$`, 'm'))?.[1];
  const fresh = () => 'Demo-' + randomBytes(9).toString('base64url').replace(/[-_]/g, 'x') + '-7a!';
  return {
    player: { email: DEMO_EMAILS.player, password: passwordOf('Игрок', DEMO_EMAILS.player) ?? fresh() },
    owner: { email: DEMO_EMAILS.owner, password: passwordOf('Владелец', DEMO_EMAILS.owner) ?? fresh() },
  };
}

async function portFree(port: number) {
  const server = createServer();
  return new Promise<boolean>(resolve => {
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function waitHealthy(url: string, label: string) {
  const started = Date.now();
  while (Date.now() - started < 60_000) {
    try { if ((await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2000) })).ok) return; } catch { /* not yet */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`${label} не ответил за минуту.`);
}

async function stopChild(child: Child) {
  const p = child.process;
  if (p.exitCode !== null || p.signalCode !== null) return;
  p.kill('SIGTERM');
  const exited = await Promise.race([new Promise<boolean>(resolve => p.once('exit', () => resolve(true))), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 15_000))]);
  if (!exited) p.kill('SIGKILL');
}
