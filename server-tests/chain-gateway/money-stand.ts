import { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import express from 'express';
import { createAccount } from '@ethereumjs/util';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import { PaymentClient } from '../../server/payments/client';
import { createPaymentApp } from '../../server/payments/app';
import type { ChainGatewayConfig, ChainNetwork, ChainPayoutSettings, ChainSweepSettings } from '../../server/chain-gateway/config';
import { ChainDepositStore } from '../../server/chain-gateway/deposits';
import { showAddress, typedAddress } from '../../server/chain-gateway/family';
import { ChainCasino } from '../../server/chain-gateway/casino';
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';
import { ChainReserve } from '../../server/chain-gateway/reserve';
import { JsonRpcReader, rpcRequest, TRANSFER_TOPIC } from '../../server/chain-gateway/rpc';
import { JsonRpcSweepClient } from '../../server/chain-gateway/sweep-rpc';
import { ChainSweeper } from '../../server/chain-gateway/sweeps';
import { transferCall } from '../../server/chain-gateway/transaction';
import { SUN } from '../../server/chain-gateway/tron';
import { TronClient, tronRequest } from '../../server/chain-gateway/tron-rpc';
import { WALLET_ACCOUNT_HEADER } from '../../src/shared/walletAccount';
import type { Limits } from '../../scripts/crypto-gateway/safe-abi';
import { A, ARTIFACTS, hex, hexq, pad, toBytes, type EvmNode as ChainNode } from './evm-node';
import { TronNode } from '../../scripts/crypto-gateway/tron-node';
import { safeFixture } from './safe-fixture';
import { signHash } from './launch-fixture';
import { Life, Networks, type Doom } from './mortal';
import { GAS, mintCall, OWNERS, ownerSign, PAYER, SENDER, tronChain, TRX, typedHash, type TypedData } from './tron-fixture';

// The stand of the tests about money (money-paths.test.ts, restart-points.test.ts); not a test file itself.
// Whose money is it: many players pay in and take out at the same moment on three networks with their real contracts (the Safe with its
// module on two of them, one with a token of 18 decimals, and the vault of TRON), through the routes of the game server with real sessions
// and the real payment service, while providers and answers get lost and the service restarts. Every dollar must reach the player whose
// address it was sent to, and every payout the wallet its player named, in exactly the sum asked for. What the chains hold is read from the
// chains themselves, never from the records of the service.

process.env.AUTH_DB_PATH = ':memory:';
const { accounts } = await import('../../server/accounts');
const { CashGames } = await import('../../server/cash/store');
const { cashierWithGames, installCashWallet } = await import('../../server/cash/routes');
const { installCryptoWallet } = await import('../../server/cryptoWalletRoutes');
const { installPaymentCredits } = await import('../../server/payments/credits');
const { demoBalanceUnits } = await import('../../server/demoWalletAmounts');

export const USD = 1_000_000n, CENT = 10_000n, MINUTE = 60_000, HOUR = 60 * MINUTE, DELAY = 60n;
const requestSecret = 'a'.repeat(64), eventSecret = 'b'.repeat(64);
const open: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of open.splice(0).reverse()) await close().catch(() => {}); });
after(() => accounts.close());

/** Repeatable chance: a failure is run again with MONEY_PATHS_SEED. */
export function chance(seed: number) {
  let state = seed >>> 0;
  const next = () => { state = state + 0x6d2b79f5 >>> 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  return { next, below: (n: number) => Math.floor(next() * n), pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] };
}
export const walletAddress = () => '0x' + randomUUID().replaceAll('-', '') + randomUUID().slice(0, 8);

export interface Chain { node: ChainNode; network: ChainNetwork; token: string; treasury: string; scale: bigint;
  /** The phone of the owner: its signature for an operation of the casino wallet, by the answer of the cabinet. */
  approve(asked: { safeHash: string; typedData?: unknown }): string }
const payoutSettings = (treasury: string, module: string, o: Partial<ChainPayoutSettings>): ChainPayoutSettings => ({ enabled: true, treasury, minUnits: USD, maxUnits: 500n * USD,
  playerDailyUnits: 1000n * USD, casinoDailyUnits: 50_000n * USD, autoApproveUnits: 0n, riskReviewScore: 70, risk: 'testnet-skip', txType: 'eip1559', maxFeeWei: 10n ** 9n,
  minTipWei: 10n ** 6n, lowGasWei: 10n ** 15n, symbol: 'ETH', safe: { module, delay: Number(DELAY) }, ...o });
const SWEEP: Omit<ChainSweepSettings, 'treasury'> = { enabled: true, txType: 'eip1559', l1Fee: 'none', maxFeeWei: 10n ** 9n, minTipWei: 10n ** 6n, nativeUsdCents: 300_000n,
  maxFeeShareBps: 1000, batchUnits: 100n * USD, maxWaitMs: 72 * HOUR, maxAddresses: 20, lowGasWei: 10n ** 15n, symbol: 'ETH' };
const common = { depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 }, dailyRequestBudget: { primary: 10_000_000, secondary: 10_000_000 }, lookbackSeconds: 3600 };
/** What the casino wallet of every network holds before the players come. */
export const FLOAT = 40_000n * USD;

export async function safeChain(o: { id: string; chainId: number; decimals: number; symbol: 'USDC' | 'USDT'; native: 'ETH' | 'BNB'; silent?: boolean }): Promise<Chain & { start: number }> {
  const scale = 10n ** BigInt(o.decimals - 6);
  const limits: Limits = [USD * scale, 500n * USD * scale, 1000n * USD * scale, 50_000n * USD * scale, USD * scale, 2n, 10_000n, 10_000n, 10_000n];
  const f = await safeFixture({ payer: PAYER.address, chainId: o.chainId, limits, delay: DELAY, ...(o.silent ? { token: 'silent' as const } : {}) }), { node, safe, module } = f;
  // The gas payer of sweeps is one key for all networks, as in the service.
  node.factory = await node.deploy(ARTIFACTS.contracts.RoyalDepositFactory.bytecode + pad(safe) + pad(GAS.address));
  Object.assign(node, { senders: null });
  for (const { address } of [GAS, SENDER]) await node.evm.stateManager.putAccount(A(address), createAccount({ balance: 10n ** 18n }));
  if (o.id === 'base-sepolia') node.l1Fee = 10_000_000_000n;
  await f.mint(FLOAT * scale);
  node.finalize();
  const network: ChainNetwork = { ...common, id: o.id, name: o.id, chainId: o.chainId, factory: node.factory, blockSeconds: 2, maxBlockRange: 500,
    tokens: [{ symbol: o.symbol, contract: node.usdc, decimals: o.decimals, currency: 'USD', blacklist: 'none' }], primaryRpc: `https://a.example/${o.id}`, secondaryRpc: `https://b.example/${o.id}`,
    sweep: { ...SWEEP, treasury: safe, symbol: o.native, l1Fee: o.id === 'base-sepolia' ? 'op-stack' : 'none' }, payout: payoutSettings(safe, module, { symbol: o.native }) };
  return { node, network, token: node.usdc, treasury: safe, scale, start: f.time(), approve: asked => signHash(f.device, asked.safeHash) };
}
async function vaultChain(start: number): Promise<Chain> {
  const { node, usdt, vault, factory } = await tronChain({ start: start * 1000, delay: Number(DELAY), limits: { maximum: 500n * USD, playerDay: 1000n * USD, casinoDay: 50_000n * USD, reserve: USD,
    withdrawals: 2, singleBps: 10_000, playerBps: 10_000, casinoBps: 10_000 } });
  await node.mine([mintCall(usdt, vault, FLOAT)], start + 3); node.finalize();
  const network: ChainNetwork = { ...common, id: 'tron-nile', name: 'TRON', chainId: node.chainId, factory, treasury: vault, blockSeconds: 3, maxBlockRange: 5000,
    tokens: [{ symbol: 'USDT', contract: usdt, decimals: 6, currency: 'USD', blacklist: 'usdt' }], primaryRpc: 'https://a.example/tron', secondaryRpc: 'https://b.example/tron',
    sweep: { ...SWEEP, treasury: vault, txType: 'tron', l1Fee: 'tron', maxFeeWei: 210n * SUN, minTipWei: 0n, nativeUsdCents: 29n, lowGasWei: 100n * TRX * SUN, symbol: 'TRX' },
    payout: payoutSettings(vault, vault, { txType: 'tron', maxFeeWei: 210n * SUN, minTipWei: 0n, lowGasWei: 100n * TRX * SUN, symbol: 'TRX' }) };
  return { node, network, token: usdt, treasury: vault, scale: 1n, approve: asked => '0x' + ownerSign(typedHash(asked.typedData as TypedData)) };
}

export type Move = { from: string; to: string; raw: bigint; token?: string };
/** Player transfers in the newest block, one inner list per transaction: an exchange pays many of its customers in one. */
export async function block(chain: Chain, time: number, transactions: Move[][] = []) {
  const { node } = chain;
  await node.mine([], time);
  let index = [...node.receipts.values()].filter(r => r.blockNumber === hexq(node.head)).reduce((n, r) => n + (r.logs as unknown[]).length, 0);
  const hashes: string[] = [];
  for (const moves of transactions) {
    const transactionHash = '0x' + (randomUUID() + randomUUID()).replaceAll('-', ''), logs: unknown[] = [];
    for (const move of moves) {
      const result = await node.evm.runCall({ block: node.evmBlock(), caller: A(move.from), to: A(move.token ?? chain.token), data: toBytes(transferCall(move.to, move.raw)), gasLimit: 1_000_000n });
      assert.equal(result.execResult.exceptionError, undefined, 'a player transfer failed');
      for (const [address, topics, data] of result.execResult.logs ?? []) {
        logs.push({ address: '0x' + hex(address), topics: topics.map(t => '0x' + hex(t)), data: '0x' + hex(data), blockNumber: hexq(node.head), blockHash: node.blockHash(node.head), transactionHash,
          logIndex: hexq(index++), removed: false });
      }
    }
    node.receipts.set(transactionHash, { transactionHash, blockNumber: hexq(node.head), blockHash: node.blockHash(node.head), from: moves[0].from, to: chain.token, status: '0x1', gasUsed: '0x5208',
      effectiveGasPrice: '0x1', logs });
    hashes.push(transactionHash);
  }
  return hashes;
}
/** Every transfer of the token out of the casino wallet the chain has, read from the chain. */
export const paidOut = (chain: Chain) => [...chain.node.receipts.values()].flatMap(r => r.logs as { address: string; topics: string[]; data: string }[])
  .filter(l => l.address === chain.token && l.topics[0] === TRANSFER_TOPIC && l.topics[1] === '0x' + pad(chain.treasury)).map(l => ({ to: '0x' + l.topics[2].slice(26), raw: BigInt(l.data) }));

async function listen(app: express.Express) {
  const server: Server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  open.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

/** `doom`: where the payment service dies (mortal.ts); every death is followed by a start on the same database, as Docker does it. */
export async function world(random = chance(1), doom?: Doom) {
  const base = await safeChain({ id: 'base-sepolia', chainId: 84532, decimals: 6, symbol: 'USDC', native: 'ETH' });
  const bnb = await safeChain({ id: 'bnb-testnet', chainId: 97, decimals: 18, symbol: 'USDT', native: 'BNB', silent: true });
  let clock = Math.max(base.start, bnb.start) * 1000 + MINUTE;
  const tron = await vaultChain(Math.floor(clock / 1000)), chains: Chain[] = [base, bnb, tron], of = (id: string) => chains.find(c => c.network.id === id)!;
  const now = () => clock, seconds = () => Math.floor(clock / 1000);
  /** Shares of requests that are lost: to a provider, between the two services, and the events of the payment service. */
  const lost = { provider: 0, service: 0, events: 0 };
  /** What the answers of one provider are changed into, for a provider that lies. */
  const lies: { primary?: (method: string, body: any) => any; secondary?: (method: string, body: any) => any } = {};
  const flaky = (inner: typeof fetch, share: () => number): typeof fetch => async (url, init) => {
    const fate = random.next();
    if (fate < share() / 2) throw new TypeError('fetch failed');
    const answer = await inner(url, init);
    // The other half reached its target: only the answer is lost.
    if (fate < share()) throw new TypeError('fetch failed');
    return answer;
  };
  const fetcher = (chain: Chain, role: 'primary' | 'secondary') => flaky(async (url, init) => {
    const answer = await chain.node.fetcher()(url, init), lie = lies[role];
    if (!lie) return answer;
    return Response.json(lie(String((JSON.parse(String(init!.body)) as { method?: string }).method), await answer.json()));
  }, () => lost.provider);
  type Role = 'primary' | 'secondary';
  const asks = (network: ChainNetwork, role: Role, life?: Life) => { const plain = fetcher(of(network.id), role); return life ? life.fetch(plain, network.id) : plain; };
  const reader = (network: ChainNetwork, role: Role, life?: Life) => {
    const url = role === 'primary' ? network.primaryRpc : network.secondaryRpc, options = { fetcher: asks(network, role, life) };
    return new JsonRpcReader({ request: (method, params) => network.id === 'tron-nile' ? tronRequest(url, method, params, options) : rpcRequest(url, method, params, options) });
  };
  const client = (network: ChainNetwork, role: Role, life?: Life) => {
    const url = role === 'primary' ? network.primaryRpc : network.secondaryRpc;
    return network.id === 'tron-nile' ? new TronClient(url, { fetcher: asks(network, role, life) }) : new JsonRpcSweepClient(url, asks(network, role, life));
  };

  const db = new PostgresDatabase(':memory:'), cashDb = new PostgresDatabase(':memory:');
  open.push(async () => { await db.dropSchema().catch(() => {}); await db.close(); }, async () => { await cashDb.dropSchema().catch(() => {}); await cashDb.close(); });
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const app = express(), url = await listen(app);
  const config: ChainGatewayConfig = { enabled: true, games: true, autoApproveEnabled: false, minDepositUnits: USD, playerDailyWithdrawals: 2, gasPayer: GAS.address, networks: chains.map(c => c.network) };
  const lines: string[] = [], owner = randomUUID();
  /** The network of a payout, by its number: a point of the service in which it may die is told apart by the network. */
  const paying = new Map<unknown, string>(), networks = new Networks(value => paying.get(value) ?? chains.find(c => c.network.id === value)?.network.id);
  /** What the site of Safe knows: the signatures of the owner's phone, by the hash they are for. */
  const signed = new Map<string, string[]>(), byButton = new Map<string, string>(), site = () => ({ prefix: 'local', look: async (hash: string) => ({ signatures: signed.get(hash) ?? [], executed: null }) });
  /** One run of the payment service; called again on the same database it is a restart. */
  const start = async (life?: Life) => {
    const own = life?.db ?? db, key = <T extends Parameters<Life['key']>[0]>(signer: T, name: string) => life?.key(signer, name) ?? signer, events = flaky(fetch, () => lost.events);
    const outbox = new PaymentOutbox(own, url + '/internal/payments/events', eventSecret, undefined, life?.fetch(events) ?? events);
    const ledger = new CryptoStore(own, outbox.ready, now, change => outbox.record(change), true);
    const deposits = new ChainDepositStore(ledger, config, network => ({ primary: reader(network, 'primary', life), secondary: reader(network, 'secondary', life) }), now, line => lines.push(line));
    await deposits.ready;
    const clients = new Map(config.networks.map(n => [n.id, { primary: client(n, 'primary', life), secondary: client(n, 'secondary', life) }]));
    const payouts = new ChainPayouts(deposits, ledger, config, network => clients.get(network.id)! as never, key(PAYER.signer, 'the payout key') as never, { sanctions: new SanctionsList(undefined, now), risk: null }, now, line => lines.push(line));
    const sweeper = new ChainSweeper(deposits, own, config, network => clients.get(network.id)! as never, key(GAS.signer, 'the key of sweeps'), now, line => lines.push(line));
    ledger.reserve = new ChainReserve(own, config, (network, wallet) => payouts.walletUnits(network, wallet), now);
    const casino = new ChainCasino(deposits, ledger, payouts, key(SENDER.signer, 'the sender of casino money'), site, now, line => lines.push(line));
    return { outbox, ledger, deposits, payouts, sweeper, casino, life, app: createPaymentApp(ledger, requestSecret, deposits, undefined, payouts) };
  };
  type Service = Awaited<ReturnType<typeof start>>;
  /** The service that runs now, or the one Docker starts after the death of the last. */
  let service: Service, running: Promise<Service>;
  const born = async (): Promise<Service> => {
    for (;;) {
      const life = doom && new Life(db, doom, networks), ready = start(life);
      const next = life ? await Promise.race([ready, life.death.then(() => null)]) : await ready;
      if (next) { void life?.death.then(() => { running = life.gone().then(born); }); return service = next; }
      await life!.gone();
    }
  };
  service = await (running = born());
  /** Work of the living service; null when it dies first. */
  const live = async <T>(run: (service: Service) => Promise<T>): Promise<{ value: T } | null> => {
    const s = await running;
    if (!s.life) return { value: await run(s) };
    return Promise.race([s.life.death.then(() => null), run(s).then(value => ({ value }), error => { if (s.life!.dead) return null; throw error; })]);
  };
  const front = express();
  front.use((req, res, next) => { running.then(s => { s.life?.serves(req.socket); s.app(req, res, next); }, next); });
  const payments = new PaymentClient({ url: await listen(front) + '/', requestSecret, eventSecret }, accounts.paymentCredits, flaky(fetch, () => lost.service));
  const cash = new CashGames(payments, { db: cashDb, now });
  await cash.ready;
  accounts.paymentCredits.useGames((id, event, units) => cash.deposit(id, event, units));
  installCashWallet(app, accounts, cash);
  installCryptoWallet(app, cashierWithGames(payments, cash));
  installPaymentCredits(app, accounts.paymentCredits, eventSecret);

  const jams = new Map<Chain, number>(), calm = new Map<Chain, bigint>();
  /** One round of a jam; it starts with the first transfer on its way. Gives what is done after the block. */
  const jam = (chain: Chain): (() => void) | null => {
    const node = chain.node, left = jams.get(chain)!, tron = node instanceof TronNode;
    if (!(tron ? node.pending() : node.pool.size) && !calm.has(chain)) return null;
    jams.set(chain, left - 1);
    if (!calm.has(chain)) calm.set(chain, node.baseFee);
    const over = (after: () => void) => () => { if (left === 1) { node.baseFee = calm.get(chain)!; calm.delete(chain); } after(); };
    if (tron) return over(node.hold());
    // The price of a block runs away from everything sent so far, up to a quarter of the ceiling in the settings.
    for (const tx of node.pool.values()) if (tx.maxFee >= node.baseFee && tx.maxFee < chain.network.payout!.maxFeeWei / 4n) node.baseFee = tx.maxFee + 1n;
    return over(() => {});
  };
  const w = {
    base, bnb, tron, chains, of, db, cashDb, lost, lies, lines, config, seconds,
    get service() { return service; },
    async restart() { service.payouts.stop(); service.sweeper.stop(); await (running = born()); },
    /** What the owner does in the cabinet: done again when the service dies before it answers. */
    async press<T>(run: (service: Service) => Promise<T>): Promise<T> { for (;;) { const done = await live(run); if (done) return done.value; } },
    /** One round of every worker of the service, then a final block on each network. */
    async tick(ms = 2 * MINUTE) {
      clock += ms;
      const step = async (run: () => Promise<unknown>) => { try { await run(); } catch (error) { if (!lost.provider && !lost.service && !lost.events) throw error; } };
      await live(s => Promise.all([step(() => s.deposits.scan()), step(() => s.deposits.checkStep()), step(() => s.payouts.step()), step(() => s.sweeper.step()), step(() => s.casino.step()),
        step(async () => { await s.ledger.moveToGames(() => true); await db.exec('UPDATE payment_outbox SET next_attempt_at=0 WHERE delivered_at IS NULL'); await s.outbox.flush(); })]));
      for (const chain of chains) { const after = jams.get(chain) ? jam(chain) : null; await block(chain, seconds()); chain.node.finalize(); after?.(); }
    },
    /** For so many rounds after the next transfer is sent, no block of any network takes what is on its way: the fee went up, on TRON the blocks are full. */
    jam(rounds: number) { for (const chain of chains) jams.set(chain, rounds); },
    async until(done: () => Promise<boolean>, what: string, rounds = 400) {
      for (let i = 0; i < rounds; i++) { if (await done()) return i; await w.tick(); }
      const states = await db.prepare('SELECT network,state,review,end_reason,count(*) AS n FROM chain_payouts GROUP BY 1,2,3,4 ORDER BY 1,2').all();
      const stops = await db.prepare('SELECT network,stopped_reason FROM chain_payout_networks').all();
      const alerts = await db.prepare('SELECT network,code,params,repeats FROM chain_alerts ORDER BY last_at DESC LIMIT 12').all();
      assert.fail([what + ': not reached', ...[...states, ...stops, ...alerts].map(row => JSON.stringify(row)), ...lines.filter(line => !/unreachable/.test(line)).slice(-15)].join('\n'));
    },
    async player() {
      const { account, token } = await accounts.login('money-' + randomUUID() + '@example.test');
      const call = async (path: string, body?: unknown, as = account.id) => {
        const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          headers: { Cookie: 'royal_session=' + token, 'Content-Type': 'application/json', Origin: url.replace('127.0.0.1', 'localhost'), [WALLET_ACCOUNT_HEADER]: as } });
        return { status: response.status, body: await response.json() as any };
      };
      /** As the page does: an unanswered request is asked again. */
      const sure = async (path: string, body?: unknown) => {
        let last: unknown;
        for (let i = 0; i < 40; i++) { const r = await call(path, body); if (r.status < 500) return r; last = r.body; }
        return assert.fail(`no answer from ${path}: ${JSON.stringify(last)}`);
      };
      const p = { id: account.id, call, sure,
        /** The deposit addresses the cashier shows this player, as the network counts them. */
        addresses: async () => {
          const r = await sure('/api/crypto-wallet/chain');
          assert.equal(r.status, 200, JSON.stringify(r.body));
          return new Map((r.body.networks as { id: string; address: string }[]).map(n => {
            const typed = typedAddress(of(n.id).network, n.address);
            assert.ok('address' in typed); return [n.id, typed.address];
          }));
        },
        /**
         * Everything the player has, to the unit: in the games, in the cashier (which keeps parts of a cent) and in transfers below the
         * minimum. The page shows the same in whole cents.
         */
        money: async () => {
          const [balance, chain] = [await sure('/api/crypto-wallet'), await sure('/api/crypto-wallet/chain')];
          assert.deepEqual([balance.status, chain.status], [200, 200], JSON.stringify([balance.body, chain.body]));
          const row = await db.prepare('SELECT balance_units FROM crypto_wallets WHERE account_id=?').get(account.id);
          const units = BigInt(row?.balance_units ?? 0) + BigInt(await demoBalanceUnits(cashDb, account.id)) * CENT;
          assert.equal(BigInt(balance.body.balanceUnits), units / CENT * CENT, 'the page shows the money of this player');
          return { balance: units, reserved: BigInt(balance.body.reservedUnits), pooled: BigInt(chain.body.pooledUnits), deposits: chain.body.deposits as { txHash: string; units: string; state: string; network: string }[] };
        },
        payout: (network: string, units: bigint, address: string, id = randomUUID()) => ({ id: (paying.set(id, network), id), network, token: of(network).network.tokens[0].symbol, address: showAddress(network, address), amountUnits: String(units) }),
      };
      return p;
    },
    /** The owner approves every withdrawal that waits. */
    async approveAll() {
      for (const row of await db.prepare("SELECT id,account_id FROM chain_payouts WHERE state='approval'").all()) {
        const command = { payoutId: String(row.id), playerId: String(row.account_id), commandId: randomUUID(), reason: 'Проверено владельцем' };
        await w.press(s => s.payouts.decide(owner, 'approve', command));
      }
    },
    /** The owner asks for the casino's own money in the cabinet and signs it on the phone. */
    async askOut(chain: Chain, units: bigint, address: string) {
      const command = { commandId: randomUUID(), network: chain.network.id, address: showAddress(chain.network.id, address), units: String(units), reason: 'Проверка' };
      paying.set(command.commandId, chain.network.id);
      const asked = await w.press(s => s.casino.request(owner, command, 0n)), signature = chain.approve(asked);
      signed.set(asked.safeHash, [signature]);
      if (asked.typedData) byButton.set(asked.id, signature);
    },
    /** The button «Проверить подпись и отправить» for every request that waits for it, also for one whose transfer never got into a block. */
    async sendOut() {
      for (const { id } of await db.prepare("SELECT id FROM chain_casino_withdrawals WHERE state='signing'").all()) {
        clock += 5_000;
        await w.press(s => s.casino.send({ id, ...(byButton.has(String(id)) ? { signature: byButton.get(String(id)) } : {}) }, 0n, owner));
      }
    },
    credited: async () => Number((await db.prepare("SELECT count(*) AS n FROM chain_deposits WHERE state='credited'").get())!.n),
    async audit() { assert.deepEqual(await w.press(s => s.ledger.audit()), { ok: true, mismatches: 0 }); },
    /** What a chain says of the money of the casino and of the players' deposit addresses together. */
    async held(chain: Chain) {
      const rows = await db.prepare('SELECT address FROM chain_addresses WHERE network=?').all(chain.network.id);
      let sum = await chain.node.tokenBalance(chain.token, chain.treasury);
      for (const row of rows) sum += await chain.node.tokenBalance(chain.token, String(row.address));
      return sum;
    },
    fund: (chain: Chain, to: string, raw: bigint, token = chain.token) => chain.node.mine([mintCall(token, to, raw)], seconds()),
  };
  // The start of the service: the wallets and the modules of every network are checked before anything is signed.
  for (const chain of chains) { await block(chain, seconds()); chain.node.finalize(); }
  for (let i = 0; i < 3; i++) await w.tick();
  return w;
}
export type World = Awaited<ReturnType<typeof world>>;
export type Player = Awaited<ReturnType<World['player']>>;

/** One transfer from a wallet of its own to the address the player is shown, final at once. */
export async function pay(w: World, chain: Chain, to: string, units: bigint) {
  const from = walletAddress();
  await w.fund(chain, from, units * chain.scale);
  const [hash] = await block(chain, w.seconds(), [[{ from, to, raw: units * chain.scale }]]);
  chain.node.finalize();
  return hash;
}
export const search = async (p: Player, network: string) => assert.equal((await p.sure('/api/crypto-wallet/chain/search', { network })).status, 200);
export const PAYOUTS = '/api/crypto-wallet/chain/payouts';
