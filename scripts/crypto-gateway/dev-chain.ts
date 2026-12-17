import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { checksumAddress } from '../../server/chain-gateway/address';
import { EvmNode, NodeError } from './evm-node';
import { SINGLETON_FACTORY, SINGLETON_FACTORY_CODE } from './safe-contracts';
import { CHAINS, LOCAL_PORT, option, refuseProduction, testWallets, UsageError } from './testnet';

// The local demo chain: one EVM node (scripts/crypto-gateway/evm-node.ts) behind an HTTP JSON-RPC server on 127.0.0.1, with the
// chain id of Base Sepolia (84532) and its OP Stack L1 data fee, so the gateway's test-network rules and fee checks apply unchanged.
// A block every --block-seconds (2), the finalized block --finality (4) blocks behind the newest and the safe block --safe (1) behind it, as
// on Base where a block is safe once its batch is posted to Ethereum and final later. It answers on two ports
// (8545 and 8546): the gateway requires two different providers, and here both read the same node.
// The operator, the casino wallet (treasury) and the gas payer of ~/.royal-testnet start with test coin, and the Safe singleton factory is
// there from the start, as on Base. State lives in memory:
// a restart is a fresh chain, and scripts/crypto-gateway/testnet-setup.ts --chain local deploys the contracts again.
//   node --import tsx scripts/crypto-gateway/dev-chain.ts [--port 8545] [--block-seconds 2] [--finality 4] [--safe 1]

refuseProduction();
try { await main(); } catch (error) {
  console.error(error instanceof Error ? error.message : 'Локальная сеть не запустилась.');
  process.exit(error instanceof UsageError ? 2 : 1);
}

async function main() {
const argv = process.argv.slice(2);
const number = (name: string, fallback: number, low: number, high: number) => {
  const text = option(argv, name);
  const value = text === undefined ? fallback : Number(text);
  if (!Number.isFinite(value) || value < low || value > high) throw new UsageError(`${name}: от ${low} до ${high}`);
  return value;
};
const port = number('--port', LOCAL_PORT, 1024, 65534), blockSeconds = number('--block-seconds', 2, 0.5, 60), finality = BigInt(Math.round(number('--finality', 4, 0, 100)));
const safeLag = BigInt(Math.round(number('--safe', Math.min(1, Number(finality)), 0, 100)));
if (safeLag > finality) throw new UsageError('--safe: не больше --finality');
const wallets = testWallets();
const ETH = 10n ** 18n;
const node = await EvmNode.blank(CHAINS.local.chainId, {
  funded: [[wallets.operator, 1000n * ETH], [wallets.treasury, 10n * ETH], [wallets.gasPayer, 10n * ETH]], anySender: true,
  // The L1 data fee of Base: a hundredth of a gwei per transaction on top of its gas, answered by the GasPriceOracle and kept in receipts.
  l1Fee: 10_000_000_000n,
});
node.final = node.head - finality;
node.safe = node.head - safeLag;
// Like Base, the chain has the Safe singleton factory from the start (an OP Stack preinstall): the Safe mode setup (safe-setup.ts) deploys
// Safe 1.5.0 through it at the canonical addresses.
await node.preinstall(SINGLETON_FACTORY, SINGLETON_FACTORY_CODE);

// Every call and every block runs one after another: a call simulates on a checkpoint of the same state a block changes.
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(work: () => Promise<T>): Promise<T> => {
  const next = queue.then(work, work);
  queue = next.catch(() => {});
  return next;
};

async function answer(request: { id?: unknown; method?: unknown; params?: unknown }) {
  const id = request?.id ?? null;
  if (typeof request?.method !== 'string') return { jsonrpc: '2.0', id, error: { code: -32600, message: 'invalid request' } };
  try {
    const result = await serial(() => node.rpc(request.method as string, Array.isArray(request.params) ? request.params : []));
    return { jsonrpc: '2.0', id, result };
  } catch (error) {
    if (error instanceof NodeError) return { jsonrpc: '2.0', id, error: { code: error.code, message: error.message } };
    return { jsonrpc: '2.0', id, error: { code: -32603, message: 'internal error' } };
  }
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'POST') { res.writeHead(405).end(); return; }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1024 * 1024) { res.writeHead(413).end(); return; }
    parts.push(chunk as Buffer);
  }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }));
    return;
  }
  const result = Array.isArray(body) ? await Promise.all(body.map(answer)) : await answer(body as Record<string, unknown>);
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
}

const servers = [port, port + 1].map(p => createServer((req, res) => { handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500).end(); }); }));
await Promise.all(servers.map((server, i) => new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port + i, '127.0.0.1', resolve); })));

const timer = setInterval(() => {
  void serial(async () => {
    const pooled = node.pool.size;
    const { block } = await node.mine([], Math.floor(Date.now() / 1000));
    if (node.head - finality > node.final) node.final = node.head - finality;
    if (node.head - safeLag > (node.safe ?? 0n)) node.safe = node.head - safeLag;
    const included = node.mined.filter(m => m.block === block).length;
    if (included) console.log(`Блок ${block}: транзакций ${included}${pooled > included ? `, ждут ${pooled - included}` : ''}`);
  }).catch(error => console.error('Блок не собран:', error instanceof Error ? error.message : error));
}, blockSeconds * 1000);

console.log(`Локальная сеть готова: номер сети ${CHAINS.local.chainId}, блок каждые ${blockSeconds} с, безопасный блок отстаёт на ${safeLag}, окончательный на ${finality}.`);
console.log(`Провайдеры: http://127.0.0.1:${port} (основной) и http://127.0.0.1:${port + 1} (второй). Состояние только в памяти.`);
console.log(`С тестовой монетой: оператор ${checksumAddress(wallets.operator)}, кошелёк казино ${checksumAddress(wallets.treasury)}, оплата комиссий ${checksumAddress(wallets.gasPayer)}.`);

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  for (const server of servers) server.close();
  void queue.finally(() => { console.log('Локальная сеть остановлена.'); process.exit(0); });
};
process.once('SIGINT', stop); process.once('SIGTERM', stop);
}
