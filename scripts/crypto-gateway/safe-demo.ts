// Loopback-only, throwaway demo. Uses no local account, external wallet, provider or .env file.
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { temporaryDatabase } from '../database-test';
import { safePayments } from '../../server-tests/chain-gateway/safe-payments';
import { DESTINATION, DELAY, USD } from '../../server-tests/chain-gateway/safe-fixture';
import { payCall, selector } from './safe-abi';

type Harness = Awaited<ReturnType<typeof safePayments>>;
async function demo(owner: string) {
  const f = await safePayments(owner);
  let current: Awaited<ReturnType<Harness['request']>> | undefined;
  let updated = Date.now();
  const words = async (method: string) => {
    const result = await f.node.simulate(owner, f.module, selector(method));
    if (!result.ok || result.value.length !== 2 + 9 * 64) throw Error('Limits unavailable');
    return result.value.slice(2).match(/.{64}/g)!.map(word => BigInt('0x' + word));
  };
  const capacity = async () => {
    const result = await f.node.simulate(owner, f.module, f.signer.quoteCall(f.player));
    if (!result.ok) throw Error('Limits unavailable');
    const quote = f.signer.readQuote(result.value);
    const [network] = (await f.payouts.player(f.player)).networks;
    if (network?.withdrawalsLeft === undefined) throw Error('Cashier limits unavailable');
    // Only one test player. Approval is checked against the module, new requests against the cashier's holds.
    const held = (await f.balance()).reserved;
    const available = quote.casinoLeft < quote.surplus ? quote.casinoLeft : quote.surplus;
    return { ...quote, freeSlots: network.withdrawalsLeft, personal: network.leftUnits,
      global: available > held ? available - held : 0n };
  };
  const enabled = async () => await f.enabled() === 1n;
  const snapshot = async () => ({
    safe: f.safe, module: f.module, nonce: f.node.nonceOf(owner, f.node.head), time: f.time(), enabled: await enabled(),
    paused: await f.view(selector('paused()')), epoch: await f.view(selector('epoch()')),
    applyAfter: await f.view(selector('applyAfter()')), resume: await f.view(selector('resumePending()')),
    limits: await words('limits()'), pending: await words('pending()'), capacity: await capacity(), balance: await f.balance(),
    treasury: await f.node.tokenBalance(f.node.usdc, f.safe), paid: await f.node.tokenBalance(f.node.usdc, DESTINATION),
    order: current?.order, state: current ? (await f.row(current.id)).state : undefined,
  });
  async function act(input: Record<string, string>) {
    const seconds = Math.floor((Date.now() - updated) / 1000);
    if (seconds > 0) { await f.advance(seconds); updated += 1000 * seconds; }
    switch (input.action) {
      case 'control': {
        if (!/^0x02[0-9a-f]{100,4096}$/.test(input.raw)) throw Error('Invalid test transaction');
        const hash = await f.node.accept(input.raw);
        const tx = f.node.pool.get(owner + '|' + f.node.nonceOf(owner, f.node.head));
        if (!tx || tx.hash !== hash || tx.value || tx.to !== (await enabled() ? f.module : f.safe)) {
          for (const [k, item] of f.node.pool) if (item.hash === hash) f.node.pool.delete(k);
          throw Error('Wrong device or target');
        }
        await f.advance(1);
        if (f.node.receipts.get(hash)?.status !== '0x1') throw Error('Control refused');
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
        if (!current || (await f.row(current.id)).state !== 'approval') throw Error('No request');
        const proof = { v: BigInt(input.v), r: BigInt(input.r), s: BigInt(input.s), deadline: BigInt(input.deadline) };
        if (proof.deadline > BigInt(f.time() + 900)) throw Error('Invalid expiry');
        if (!(await f.node.simulate(f.relay, f.module, payCall(current.order, proof))).ok) throw Error('Approval refused');
        await f.approve(current.command);
        f.signer.authorize(current.order, proof, await f.view(selector('epoch()')));
        await f.drive();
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
