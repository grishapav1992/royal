// Loopback-only, throwaway demo. Uses no local account, external wallet, provider or .env file. The page's device key is the only owner of
// the local Safe: it enables the payout module and sends Safe transactions for the pause, the limits and a new payout key. The payment
// service runs in Safe mode from its settings (payout.safe), with the payout key in an isolated process that imitates KMS; a payout needs
// only the owner's approval in the page. A new payout key named by the Safe is a key file of this test network, as after a key rotation.
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { temporaryDatabase } from '../database-test';
import { safePayments } from '../../server-tests/chain-gateway/safe-payments';
import { DESTINATION, DELAY, TEST_LIMITS, USD } from '../../server-tests/chain-gateway/safe-fixture';
import { addressAnswer, MODULE_SELECTORS, readSafeQuote, safeQuoteCall } from '../../server/chain-gateway/safe';
import { createTreasurySigner } from '../../server/chain-gateway/signer';
import { selector } from './safe-abi';

/** The gateway checks a Safe that did not fit again every 10 minutes; the demo moves its clock past that after each Safe transaction. */
const RECHECK_MS = 10 * 60_000;

type Harness = Awaited<ReturnType<typeof safePayments>>;
/**
 * The service's own count of payouts per player in 24 hours (playerDailyWithdrawals). It holds in Safe mode too, the smaller of it and the
 * module's count applies; the demo sets it to the largest count the device page accepts for the module, so the page shows the module's.
 */
const DEMO_WITHDRAWALS = 65_535;

async function demo(owner: string) {
  const f = await safePayments(owner, TEST_LIMITS, { withdrawals: DEMO_WITHDRAWALS });
  let current: Awaited<ReturnType<Harness['request']>> | undefined;
  let updated = Date.now();
  const words = async (method: string) => {
    const result = await f.node.simulate(owner, f.module, selector(method));
    if (!result.ok || result.value.length !== 2 + 9 * 64) throw Error('Limits unavailable');
    return result.value.slice(2).match(/.{64}/g)!.map(word => BigInt('0x' + word));
  };
  const capacity = async () => {
    const result = await f.node.simulate(owner, f.module, safeQuoteCall(f.player));
    if (!result.ok) throw Error('Limits unavailable');
    const quote = readSafeQuote(result.value, 6);
    const [network] = (await f.payouts.player(f.player)).networks;
    // Only one test player. Approval is checked against the module, new requests against the cashier's holds. While the payment service
    // holds the network (a pause, a payout key the module does not know) the cashier takes no request and shows the module's own numbers.
    const held = (await f.balance()).reserved;
    const available = quote.casinoLeft < quote.surplus ? quote.casinoLeft : quote.surplus;
    const open = network?.withdrawalsLeft !== undefined;
    return { ...quote, freeSlots: open ? network.withdrawalsLeft : Number(quote.slots), personal: open ? network.leftUnits : quote.playerLeft,
      global: available > held ? available - held : 0n };
  };
  const enabled = async () => await f.enabled() === 1n;
  const payer = async () => addressAnswer((await f.node.simulate(owner, f.module, MODULE_SELECTORS.payer)).value);
  const snapshot = async () => {
    const card = await f.card();
    return {
      safe: f.safe, module: f.module, nonce: f.node.nonceOf(owner, f.node.head), time: f.time(), enabled: await enabled(),
      paused: await f.view(selector('paused()')), applyAfter: await f.view(selector('applyAfter()')), resume: await f.view(selector('resumePending()')),
      limits: await words('limits()'), pending: await words('pending()'), capacity: await capacity(), balance: await f.balance(),
      treasury: await f.node.tokenBalance(f.node.usdc, f.safe), paid: await f.node.tokenBalance(f.node.usdc, DESTINATION),
      payer: await payer(), key: f.signer.address, spare: f.spare.address, check: card.safe?.check.status ?? null, block: card.block,
      order: current?.order, state: current ? (await f.row(current.id)).state : undefined,
    };
  };
  // The payment service sees the Safe transaction at its next check; a payout key named by the Safe is loaded as after a restart.
  async function settle() {
    if (await payer() === f.spare.address && f.signer.address !== f.spare.address) f.payouts = f.make(createTreasurySigner(f.spareSecret, f.spare.address));
    f.advanceClock(RECHECK_MS);
    await f.payouts.step();
  }
  async function act(input: Record<string, string>) {
    const seconds = Math.floor((Date.now() - updated) / 1000);
    if (seconds > 0) { await f.advance(seconds); updated += 1000 * seconds; }
    switch (input.action) {
      case 'control': {
        // Only a Safe transaction of the device: every change of the module goes through the Safe.
        if (!/^0x02[0-9a-f]{100,4096}$/.test(input.raw)) throw Error('Invalid test transaction');
        const hash = await f.node.accept(input.raw);
        const tx = f.node.pool.get(owner + '|' + f.node.nonceOf(owner, f.node.head));
        if (!tx || tx.hash !== hash || tx.value || tx.to !== f.safe) {
          for (const [k, item] of f.node.pool) if (item.hash === hash) f.node.pool.delete(k);
          throw Error('Wrong device or target');
        }
        await f.advance(1);
        if (f.node.receipts.get(hash)?.status !== '0x1') throw Error('Control refused');
        await settle();
        break;
      }
      case 'request':
        if (!await enabled() || current && (await f.row(current.id)).state !== 'paid') throw Error('Request pending');
        current = await f.request(10n * USD);
        break;
      case 'refund':
        if (!current || (await f.row(current.id)).state !== 'approval') throw Error('No cancellable request');
        await f.payouts.cancel(f.player, current.id);
        current = undefined;
        break;
      case 'approve': {
        // The owner's approval is the only signature the payout needs from the owner; the payout key pays within the module's limits.
        if (!current || (await f.row(current.id)).state !== 'approval') throw Error('No request');
        await f.approve(current.command);
        for (let i = 0; i < 4 && (await f.row(current.id)).state !== 'paid'; i++) await f.drive();
        break;
      }
      case 'advance': await f.advance(Number(DELAY)); break;
      case 'day':
        await f.advance(86_400);
        f.advanceClock(86_400_000);
        break;
      case 'status': break;
      default: throw Error('Unknown action');
    }
    return snapshot();
  }
  return { act, close: f.close };
}

async function serveSafeDemo() {
  if (process.env.NODE_ENV !== 'test') throw Error('Local test runner only');
  const html = await readFile(new URL('./safe-device.html', import.meta.url));
  const result = await build({ entryPoints: ['scripts/crypto-gateway/safe-device.ts'], write: false, platform: 'browser', bundle: true, minify: true });
  let session: Awaited<ReturnType<typeof demo>> | undefined, busy = false, origin = '';
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if ('http://' + req.headers.host !== origin) return res.writeHead(403).end();
    if (req.method === 'GET' && req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
    if (req.method === 'GET' && req.url === '/device.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(result.outputFiles[0].contents);
    if (req.url !== '/local' || req.method !== 'POST' || req.headers.origin !== origin
      || req.headers['content-type'] !== 'application/json') return res.writeHead(403).end();
    if (busy) return res.writeHead(409).end();
    busy = true;
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8192) throw Error('Too large');
      }
      const input = JSON.parse(body);
      if (input.action === 'start' && /^0x[0-9a-f]{40}$/.test(input.owner)) {
        await session?.close();
        session = undefined;
        session = await demo(input.owner);
        input.action = 'status';
      }
      if (!session) throw Error('No session');
      const output = await session.act(input);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(output, (_, v) => typeof v === 'bigint' ? String(v) : v));
    } catch { res.writeHead(400).end(); }
    finally { busy = false; }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing local port');
  origin = 'http://127.0.0.1:' + address.port;
  return { origin, async close() {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await session?.close();
  } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.env.NODE_ENV === 'production') throw Error('Local test demo only');
  // Match demo:crypto. embedded-postgres installs an exit hook that otherwise
  // terminates this standalone CLI before it removes the temporary directory.
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const stopped = new Promise<void>(resolve => {
    for (const signal of signals) {
      process.removeAllListeners(signal);
      process.on(signal, () => resolve());
    }
  });
  const postgres = await temporaryDatabase();
  try {
    Object.assign(process.env, postgres.env);
    const live = await serveSafeDemo();
    console.log('Локальный Safe с тестовыми USDC. Открой ' + live.origin + ' в одной вкладке. Для остановки нажми Ctrl+C.');
    await stopped;
    // The terminal can signal the whole process group, including PostgreSQL.
    try { await live.close(); } catch (error) {
      if (!['57P01', 'ECONNREFUSED', 'ECONNRESET'].includes(String((error as NodeJS.ErrnoException).code))) throw error;
    }
  } finally { await postgres.cleanup(); }
}
