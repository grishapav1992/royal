import test, { after, afterEach } from 'node:test';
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
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';
import { JsonRpcReader, rpcRequest, TRANSFER_TOPIC } from '../../server/chain-gateway/rpc';
import { JsonRpcSweepClient } from '../../server/chain-gateway/sweep-rpc';
import { ChainSweeper } from '../../server/chain-gateway/sweeps';
import { transferCall } from '../../server/chain-gateway/transaction';
import { SUN } from '../../server/chain-gateway/tron';
import { TronClient, tronRequest } from '../../server/chain-gateway/tron-rpc';
import { WALLET_ACCOUNT_HEADER } from '../../src/shared/walletAccount';
import type { Limits } from '../../scripts/crypto-gateway/safe-abi';
import { A, ARTIFACTS, hex, hexq, pad, toBytes, type EvmNode as ChainNode } from './evm-node';
import { safeFixture } from './safe-fixture';
import { GAS, mintCall, PAYER, tronChain, TRX } from './tron-fixture';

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

const USD = 1_000_000n, CENT = 10_000n, MINUTE = 60_000, HOUR = 60 * MINUTE, DELAY = 60n;
const requestSecret = 'a'.repeat(64), eventSecret = 'b'.repeat(64);
const open: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of open.splice(0).reverse()) await close().catch(() => {}); });
after(() => accounts.close());

/** Repeatable chance: a failure is run again with MONEY_PATHS_SEED. */
function chance(seed: number) {
  let state = seed >>> 0;
  const next = () => { state = state + 0x6d2b79f5 >>> 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  return { next, below: (n: number) => Math.floor(next() * n), pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] };
}
const walletAddress = () => '0x' + randomUUID().replaceAll('-', '') + randomUUID().slice(0, 8);

interface Chain { node: ChainNode; network: ChainNetwork; token: string; treasury: string; scale: bigint }
const payoutSettings = (treasury: string, module: string, o: Partial<ChainPayoutSettings>): ChainPayoutSettings => ({ enabled: true, treasury, minUnits: USD, maxUnits: 500n * USD,
  playerDailyUnits: 1000n * USD, casinoDailyUnits: 50_000n * USD, autoApproveUnits: 0n, riskReviewScore: 70, risk: 'testnet-skip', txType: 'eip1559', maxFeeWei: 10n ** 9n,
  minTipWei: 10n ** 6n, lowGasWei: 10n ** 15n, symbol: 'ETH', safe: { module, delay: Number(DELAY) }, ...o });
const SWEEP: Omit<ChainSweepSettings, 'treasury'> = { enabled: true, txType: 'eip1559', l1Fee: 'none', maxFeeWei: 10n ** 9n, minTipWei: 10n ** 6n, nativeUsdCents: 300_000n,
  maxFeeShareBps: 1000, batchUnits: 100n * USD, maxWaitMs: 72 * HOUR, maxAddresses: 20, lowGasWei: 10n ** 15n, symbol: 'ETH' };
const common = { depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 }, dailyRequestBudget: { primary: 10_000_000, secondary: 10_000_000 }, lookbackSeconds: 3600 };
/** What the casino wallet of every network holds before the players come. */
const FLOAT = 40_000n * USD;

async function safeChain(o: { id: string; chainId: number; decimals: number; symbol: 'USDC' | 'USDT'; native: 'ETH' | 'BNB'; silent?: boolean }): Promise<Chain & { start: number }> {
  const scale = 10n ** BigInt(o.decimals - 6);
  const limits: Limits = [USD * scale, 500n * USD * scale, 1000n * USD * scale, 50_000n * USD * scale, USD * scale, 2n, 10_000n, 10_000n, 10_000n];
  const f = await safeFixture({ payer: PAYER.address, chainId: o.chainId, limits, delay: DELAY, ...(o.silent ? { token: 'silent' as const } : {}) }), { node, safe, module } = f;
  // The gas payer of sweeps is one key for all networks, as in the service.
  node.factory = await node.deploy(ARTIFACTS.contracts.RoyalDepositFactory.bytecode + pad(safe) + pad(GAS.address));
  Object.assign(node, { senders: null });
  await node.evm.stateManager.putAccount(A(GAS.address), createAccount({ balance: 10n ** 18n }));
  if (o.id === 'base-sepolia') node.l1Fee = 10_000_000_000n;
  await f.mint(FLOAT * scale);
  node.finalize();
  const network: ChainNetwork = { ...common, id: o.id, name: o.id, chainId: o.chainId, factory: node.factory, blockSeconds: 2, maxBlockRange: 500,
    tokens: [{ symbol: o.symbol, contract: node.usdc, decimals: o.decimals, currency: 'USD', blacklist: 'none' }], primaryRpc: `https://a.example/${o.id}`, secondaryRpc: `https://b.example/${o.id}`,
    sweep: { ...SWEEP, treasury: safe, symbol: o.native, l1Fee: o.id === 'base-sepolia' ? 'op-stack' : 'none' }, payout: payoutSettings(safe, module, { symbol: o.native }) };
  return { node, network, token: node.usdc, treasury: safe, scale, start: f.time() };
}
async function vaultChain(start: number): Promise<Chain> {
  const { node, usdt, vault, factory } = await tronChain({ start: start * 1000, delay: Number(DELAY), limits: { maximum: 500n * USD, playerDay: 1000n * USD, casinoDay: 50_000n * USD, reserve: USD,
    withdrawals: 2, singleBps: 10_000, playerBps: 10_000, casinoBps: 10_000 } });
  await node.mine([mintCall(usdt, vault, FLOAT)], start + 3); node.finalize();
  const network: ChainNetwork = { ...common, id: 'tron-nile', name: 'TRON', chainId: node.chainId, factory, treasury: vault, blockSeconds: 3, maxBlockRange: 5000,
    tokens: [{ symbol: 'USDT', contract: usdt, decimals: 6, currency: 'USD', blacklist: 'usdt' }], primaryRpc: 'https://a.example/tron', secondaryRpc: 'https://b.example/tron',
    sweep: { ...SWEEP, treasury: vault, txType: 'tron', l1Fee: 'tron', maxFeeWei: 210n * SUN, minTipWei: 0n, nativeUsdCents: 29n, lowGasWei: 100n * TRX * SUN, symbol: 'TRX' },
    payout: payoutSettings(vault, vault, { txType: 'tron', maxFeeWei: 210n * SUN, minTipWei: 0n, lowGasWei: 100n * TRX * SUN, symbol: 'TRX' }) };
  return { node, network, token: usdt, treasury: vault, scale: 1n };
}

type Move = { from: string; to: string; raw: bigint; token?: string };
/** Player transfers in the newest block, one inner list per transaction: an exchange pays many of its customers in one. */
async function block(chain: Chain, time: number, transactions: Move[][] = []) {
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
const paidOut = (chain: Chain) => [...chain.node.receipts.values()].flatMap(r => r.logs as { address: string; topics: string[]; data: string }[])
  .filter(l => l.address === chain.token && l.topics[0] === TRANSFER_TOPIC && l.topics[1] === '0x' + pad(chain.treasury)).map(l => ({ to: '0x' + l.topics[2].slice(26), raw: BigInt(l.data) }));

async function listen(app: express.Express) {
  const server: Server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  open.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

async function world(random = chance(1)) {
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
  const reader = (network: ChainNetwork, role: 'primary' | 'secondary') => {
    const url = role === 'primary' ? network.primaryRpc : network.secondaryRpc, options = { fetcher: fetcher(of(network.id), role) };
    return new JsonRpcReader({ request: (method, params) => network.id === 'tron-nile' ? tronRequest(url, method, params, options) : rpcRequest(url, method, params, options) });
  };
  const client = (network: ChainNetwork, role: 'primary' | 'secondary') => {
    const url = role === 'primary' ? network.primaryRpc : network.secondaryRpc;
    return network.id === 'tron-nile' ? new TronClient(url, { fetcher: fetcher(of(network.id), role) }) : new JsonRpcSweepClient(url, fetcher(of(network.id), role));
  };

  const db = new PostgresDatabase(':memory:'), cashDb = new PostgresDatabase(':memory:');
  open.push(async () => { await db.dropSchema().catch(() => {}); await db.close(); }, async () => { await cashDb.dropSchema().catch(() => {}); await cashDb.close(); });
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const app = express(), url = await listen(app);
  const config: ChainGatewayConfig = { enabled: true, games: true, autoApproveEnabled: false, minDepositUnits: USD, playerDailyWithdrawals: 2, gasPayer: GAS.address, networks: chains.map(c => c.network) };
  const lines: string[] = [], owner = randomUUID();
  /** One run of the payment service; called again on the same database it is a restart. */
  const start = async () => {
    const outbox = new PaymentOutbox(db, url + '/internal/payments/events', eventSecret, undefined, flaky(fetch, () => lost.events));
    const ledger = new CryptoStore(db, outbox.ready, now, change => outbox.record(change), true);
    const deposits = new ChainDepositStore(ledger, config, network => ({ primary: reader(network, 'primary'), secondary: reader(network, 'secondary') }), now, line => lines.push(line));
    await deposits.ready;
    const clients = new Map(config.networks.map(n => [n.id, { primary: client(n, 'primary'), secondary: client(n, 'secondary') }]));
    const payouts = new ChainPayouts(deposits, ledger, config, network => clients.get(network.id)! as never, PAYER.signer as never, { sanctions: new SanctionsList(undefined, now), risk: null }, now, line => lines.push(line));
    const sweeper = new ChainSweeper(deposits, db, config, network => clients.get(network.id)! as never, GAS.signer, now, line => lines.push(line));
    return { outbox, ledger, deposits, payouts, sweeper, app: createPaymentApp(ledger, requestSecret, deposits, undefined, payouts) };
  };
  let service = await start();
  const front = express();
  front.use((req, res, next) => service.app(req, res, next));
  const payments = new PaymentClient({ url: await listen(front) + '/', requestSecret, eventSecret }, accounts.paymentCredits, flaky(fetch, () => lost.service));
  const cash = new CashGames(payments, { db: cashDb, now });
  await cash.ready;
  accounts.paymentCredits.useGames((id, event, units) => cash.deposit(id, event, units));
  installCashWallet(app, accounts, cash);
  installCryptoWallet(app, cashierWithGames(payments, cash));
  installPaymentCredits(app, accounts.paymentCredits, eventSecret);

  const w = {
    base, bnb, tron, chains, of, db, cashDb, lost, lies, lines, config, seconds,
    get service() { return service; },
    async restart() { service.payouts.stop(); service.sweeper.stop(); service = await start(); },
    /** One round of every worker of the service, then a final block on each network. */
    async tick(ms = 2 * MINUTE) {
      clock += ms;
      const step = async (run: () => Promise<unknown>) => { try { await run(); } catch (error) { if (!lost.provider && !lost.service && !lost.events) throw error; } };
      await Promise.all([step(() => service.deposits.scan()), step(() => service.deposits.checkStep()), step(() => service.payouts.step()), step(() => service.sweeper.step()),
        step(async () => { await service.ledger.moveToGames(() => true); await db.exec('UPDATE payment_outbox SET next_attempt_at=0 WHERE delivered_at IS NULL'); await service.outbox.flush(); })]);
      for (const chain of chains) { await block(chain, seconds()); chain.node.finalize(); }
    },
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
        payout: (network: string, units: bigint, address: string, id = randomUUID()) => ({ id, network, token: of(network).network.tokens[0].symbol, address: showAddress(network, address), amountUnits: String(units) }),
      };
      return p;
    },
    /** The owner approves every withdrawal that waits. */
    async approveAll() {
      for (const row of await db.prepare("SELECT id,account_id FROM chain_payouts WHERE state='approval'").all()) {
        await service.payouts.decide(owner, 'approve', { payoutId: String(row.id), playerId: String(row.account_id), commandId: randomUUID(), reason: 'Проверено владельцем' });
      }
    },
    credited: async () => Number((await db.prepare("SELECT count(*) AS n FROM chain_deposits WHERE state='credited'").get())!.n),
    async audit() { assert.deepEqual(await service.ledger.audit(), { ok: true, mismatches: 0 }); },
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
type World = Awaited<ReturnType<typeof world>>;
type Player = Awaited<ReturnType<World['player']>>;

const SEED = Number(process.env.MONEY_PATHS_SEED ?? 20261227), PLAYERS = 20;

test('twenty players pay in and take out at once on three networks with losses and restarts: every sum reaches its own player and its own wallet', async t => {
  t.diagnostic('seed ' + SEED);
  const random = chance(SEED), w = await world(random), players: Player[] = await Promise.all(Array.from({ length: PLAYERS }, () => w.player()));
  // Everybody opens the cashier at the same moment: nobody may see the address of another player, on any network.
  const shown = await Promise.all(players.map(p => p.addresses())), owners = new Map<string, Set<number>>();
  for (const [i, s] of shown.entries()) { assert.equal(s.size, w.chains.length); for (const a of s.values()) owners.set(a, (owners.get(a) ?? new Set()).add(i)); }
  assert.ok([...owners.values()].every(o => o.size === 1), 'no address belongs to two players, on any network');
  assert.deepEqual(await Promise.all(players.map(p => p.addresses())), shown, 'and keeps it');

  // Deposits. An exchange pays many players in one transaction, some twice and some the same sum; others pay from wallets of their own.
  const expected = new Map(players.map(p => [p.id, 0n])), sent = new Map(players.map(p => [p.id, new Map<string, bigint>()])), arrived = new Map(w.chains.map(c => [c, 0n]));
  const stranger = walletAddress();
  Object.assign(w.lost, { provider: 0.06, events: 0.2, service: 0.1 });
  for (const chain of w.chains) {
    const { id } = chain.network, exchange = walletAddress(), to = (i: number) => shown[i].get(id)!;
    const units = () => random.pick([25n * USD, 25n * USD, BigInt(20 + random.below(180)) * USD, BigInt(20_000_000 + random.below(100_000_000)), BigInt(100_000 + random.below(800_000))]);
    // Tails below a millionth of a dollar exist only in the token with 18 decimals.
    const raw = (u: bigint) => u * chain.scale + (chain.scale > 1n ? BigInt(random.below(1_000_000)) : 0n);
    const batch: Move[] = players.flatMap((_, i) => Array.from({ length: 1 + random.below(2) }, () => ({ from: exchange, to: to(i), raw: raw(units()) })));
    batch.push({ ...batch[0] }, { from: exchange, to: stranger, raw: raw(77n * USD) });
    const own: Move[] = players.flatMap((_, i) => random.next() < 0.6 ? [{ from: walletAddress(), to: to(i), raw: raw(units()) }] : []);
    await w.fund(chain, exchange, batch.reduce((sum, m) => sum + m.raw, 0n));
    for (const m of own) await w.fund(chain, m.from, m.raw);
    const [batchHash, ...ownHashes] = await block(chain, w.seconds(), [batch, ...own.map(m => [m])]);
    chain.node.finalize();
    for (const [hash, moves] of [[batchHash, batch], ...own.map((m, i) => [ownHashes[i], [m]] as const)] as const) for (const m of moves) {
      const i = players.findIndex((_, n) => to(n) === m.to);
      if (i < 0) continue;
      const u = m.raw / chain.scale, mine = sent.get(players[i].id)!;
      expected.set(players[i].id, expected.get(players[i].id)! + u); mine.set(hash, (mine.get(hash) ?? 0n) + u);
      arrived.set(chain, arrived.get(chain)! + m.raw);
    }
  }
  await Promise.all(players.flatMap(p => w.chains.map(async c => assert.equal((await p.sure('/api/crypto-wallet/chain/search', { network: c.network.id })).status, 200))));
  const wanted = [...expected.values()].reduce((a, b) => a + b, 0n);
  await w.until(async () => BigInt((await w.db.prepare("SELECT coalesce(sum(units),0)::text AS units FROM chain_deposits WHERE state IN ('credited','below_minimum')").get())!.units) >= wanted, 'all deposits credited', 60);
  await w.restart();
  Object.assign(w.lost, { provider: 0, events: 0, service: 0 });
  for (let i = 0; i < 4; i++) await w.tick();
  const before = await Promise.all(players.map(p => p.money()));
  for (const [i, p] of players.entries()) {
    assert.equal(before[i].balance + before[i].pooled, expected.get(p.id), 'a player has exactly what was sent to the addresses of this player');
    assert.equal(before[i].reserved, 0n);
    const listed = new Map<string, bigint>();
    for (const d of before[i].deposits) listed.set(d.txHash, (listed.get(d.txHash) ?? 0n) + BigInt(d.units));
    assert.deepEqual([...listed].sort(), [...sent.get(p.id)!].sort(), 'the history names the transfers of this player and of nobody else');
  }
  await w.audit();

  // Withdrawals, all at once, each to a wallet of its own; the page repeats what was not answered with the same number, and twice at once.
  Object.assign(w.lost, { provider: 0.06, events: 0.2, service: 0.15 });
  let refused = 0;
  const orders = await Promise.all(players.map(async (p, i) => {
    const offered = ((await p.sure('/api/crypto-wallet/chain/payouts')).body.networks as { id: string; offered?: false; leftUnits: string }[]).filter(n => n.offered !== false);
    assert.ok(offered.length);
    const chain = w.of(offered[i % offered.length].id), whole = before[i].balance / CENT * CENT, most = whole < 500n * USD ? whole : 500n * USD;
    const units = i % 4 === 0 ? most : i % 4 === 1 ? 7n * USD : USD + BigInt(random.below(Number((most - USD) / CENT))) * CENT;
    const wallet = walletAddress();
    // A refusal is final: that number never pays, the money is back, and the player asks again. Asked twice at once, one number is one withdrawal.
    for (let attempt = 0; attempt < 20; attempt++) {
      const order = p.payout(chain.network.id, units, wallet);
      const answers = await Promise.all([p.sure('/api/crypto-wallet/chain/payouts', order), p.sure('/api/crypto-wallet/chain/payouts', order)]);
      const made = answers.find(a => a.status === 200);
      if (!made) { assert.deepEqual(answers.map(a => a.status), [409, 409], JSON.stringify(answers)); refused++; continue; }
      assert.deepEqual([made.body.id, made.body.units, made.body.address, made.body.network], [order.id, String(units), order.address, chain.network.id], 'the answer repeats the request');
      return { p, chain, units, to: wallet, id: order.id };
    }
    return assert.fail('no withdrawal was accepted');
  }));
  assert.equal(Number((await w.db.prepare('SELECT count(*) AS n FROM chain_payouts').get())!.n), PLAYERS, 'one withdrawal per player, however often it was sent');
  let restarted = false;
  const rounds = await w.until(async () => {
    await w.approveAll().catch(error => { if (Number(error.status) !== 503) throw error; });
    const paid = Number((await w.db.prepare("SELECT count(*) AS n FROM chain_payouts WHERE state='paid'").get())!.n);
    if (paid >= PLAYERS / 3 && !restarted) { restarted = true; await w.restart(); }
    return paid === PLAYERS;
  }, 'all withdrawals paid');
  assert.ok(restarted);
  t.diagnostic(`all paid after ${rounds} rounds; ${refused} requests were lost, refused and asked again`);
  Object.assign(w.lost, { provider: 0, events: 0, service: 0 });
  for (let i = 0; i < 8; i++) await w.tick();

  for (const chain of w.chains) {
    const mine = orders.filter(o => o.chain === chain);
    assert.deepEqual(paidOut(chain).map(x => `${x.to} ${x.raw}`).sort(), mine.map(o => `${o.to} ${o.units * chain.scale}`).sort(),
      'the casino wallet paid exactly the asked sums to exactly the named wallets, each once, and nothing else');
    for (const o of mine) assert.equal(await chain.node.tokenBalance(chain.token, o.to), o.units * chain.scale);
    assert.equal(await w.held(chain), FLOAT * chain.scale + arrived.get(chain)! - mine.reduce((sum, o) => sum + o.units * chain.scale, 0n), 'no coin is missing or left over');
  }
  for (const [i, o] of orders.entries()) {
    const now = await o.p.money();
    assert.deepEqual([now.balance + now.pooled, now.reserved], [expected.get(o.p.id)! - o.units, 0n], 'the balance went down by the withdrawal and by nothing else');
    const list = (await o.p.sure('/api/crypto-wallet/chain/payouts')).body.payouts as { id: string; units: string; state: string }[];
    assert.deepEqual(list.map(x => [x.id, x.units, x.state]), [[orders[i].id, String(o.units), 'done']]);
  }
  assert.ok((await w.db.prepare("SELECT 1 FROM chain_sweeps WHERE state='final'").all()).length > 0, 'the coins went on to the casino wallet meanwhile');
  await w.audit();
});

/** One transfer from a wallet of its own to the address the player is shown, final at once. */
async function pay(w: World, chain: Chain, to: string, units: bigint) {
  const from = walletAddress();
  await w.fund(chain, from, units * chain.scale);
  const [hash] = await block(chain, w.seconds(), [[{ from, to, raw: units * chain.scale }]]);
  chain.node.finalize();
  return hash;
}
const search = async (p: Player, network: string) => assert.equal((await p.sure('/api/crypto-wallet/chain/search', { network })).status, 200);
const PAYOUTS = '/api/crypto-wallet/chain/payouts';

test('the number, the session or the header of another player and a changed sum move no money; two players may take the same sum to one wallet', async () => {
  const w = await world(), a = await w.player(), b = await w.player(), chain = w.base, { id } = chain.network;
  await pay(w, chain, (await a.addresses()).get(id)!, 100n * USD); await pay(w, chain, (await b.addresses()).get(id)!, 60n * USD);
  await Promise.all([search(a, id), search(b, id)]);
  const total = async (p: Player) => { const m = await p.money(); return [m.balance, m.reserved]; };
  await w.until(async () => await w.credited() === 2, 'both deposits', 30);
  for (let i = 0; i < 2; i++) await w.tick();
  assert.deepEqual([await total(a), await total(b)], [[100n * USD, 0n], [60n * USD, 0n]]);

  const mine = walletAddress(), order = a.payout(id, 40n * USD, mine), thief = walletAddress();
  assert.equal((await a.call(PAYOUTS, order)).status, 200);
  const refused = async (answer: Promise<{ status: number; body: unknown }>, what: string) => { const r = await answer; assert.ok([400, 401, 404, 409].includes(r.status), `${what}: ${r.status} ${JSON.stringify(r.body)}`); };
  await refused(b.call(PAYOUTS, order), 'the request of another player sent again');
  await refused(b.call(PAYOUTS, b.payout(id, 40n * USD, thief, order.id)), 'the number of another player with a wallet of one\'s own');
  await refused(b.call(PAYOUTS, b.payout(id, 50n * USD, thief), a.id), 'one\'s own session with the header of another player');
  await refused(b.call(`${PAYOUTS}/${order.id}/cancel`, {}), 'a cancel of the withdrawal of another player');
  await refused(b.call(`${PAYOUTS}/${order.id}/void`, {}), 'a void of the withdrawal of another player');
  await refused(b.call('/api/crypto-wallet', undefined, a.id), 'the balance of another player');
  await refused(a.call(PAYOUTS, { ...order, amountUnits: String(90n * USD) }), 'the same number with another sum');
  await refused(a.call(PAYOUTS, { ...order, address: thief }), 'the same number with another wallet');
  await refused(b.call(PAYOUTS, b.payout(id, 61n * USD, thief)), 'more than the player has');
  await w.tick();
  assert.deepEqual([await total(a), await total(b)], [[60n * USD, 40n * USD], [60n * USD, 0n]]);
  assert.deepEqual((await b.sure(PAYOUTS)).body.payouts, [], 'nobody sees the withdrawals of others');

  // The same sum to one wallet, as with a common wallet of an exchange: each is paid once, neither passes for the other.
  const shared = walletAddress(), both = await Promise.all([a.call(PAYOUTS, a.payout(id, 30n * USD, shared)), b.call(PAYOUTS, b.payout(id, 30n * USD, shared))]);
  assert.deepEqual(both.map(r => r.status), [200, 200], JSON.stringify(both));
  await w.until(async () => { await w.approveAll(); return Number((await w.db.prepare("SELECT count(*) AS n FROM chain_payouts WHERE state='paid'").get())!.n) === 3; }, 'three withdrawals', 60);
  for (let i = 0; i < 5; i++) await w.tick();
  assert.deepEqual(paidOut(chain).map(x => `${x.to} ${x.raw}`).sort(), [`${mine} ${40n * USD}`, `${shared} ${30n * USD}`, `${shared} ${30n * USD}`].sort());
  assert.deepEqual([await total(a), await total(b)], [[30n * USD, 0n], [30n * USD, 0n]]);
  assert.equal(await chain.node.tokenBalance(chain.token, thief), 0n);
  await w.audit();
});

test('a provider that names another player or another sum credits nobody, and one that hides a payout never gets it paid again', async () => {
  const w = await world(), a = await w.player(), b = await w.player(), [wrong, right] = [await a.addresses(), await b.addresses()], paid = 120n * USD;
  const swap = (log: { topics: string[] }) => { const chain = w.chains.find(c => log.topics[2] === '0x' + pad(right.get(c.network.id)!)); return chain ? { ...log, topics: [...log.topics.slice(0, 2), '0x' + pad(wrong.get(chain.network.id)!)] } : log; };
  const more = (log: { topics: string[]; data: string }) => ({ ...log, data: '0x' + pad(BigInt(log.data) * 10n) });
  const state = async () => (await w.db.prepare('SELECT network,halted_reason,halt_seq FROM chain_networks ORDER BY network').all()).map(r => ({ network: String(r.network), reason: r.halted_reason as string | null, seq: Number(r.halt_seq) }));
  // The provider that finds a transfer lies on the first two networks, the one that confirms it on the third.
  w.lies.primary = (method, body) => method === 'eth_getLogs' && Array.isArray(body.result) ? { ...body, result: body.result.map((log: any) => log.address === w.base.token ? swap(log) : log.address === w.bnb.token ? more(log) : log) } : body;
  w.lies.secondary = (method, body) => method === 'eth_getTransactionReceipt' && body.result ? { ...body, result: { ...body.result, logs: body.result.logs.map((log: any) => log.address === w.tron.token ? swap(log) : log) } } : body;
  for (const chain of w.chains) await pay(w, chain, right.get(chain.network.id)!, paid);
  await Promise.all(w.chains.flatMap(c => [search(a, c.network.id), search(b, c.network.id)]));
  for (let i = 0; i < 12; i++) await w.tick();
  assert.deepEqual([(await a.money()).balance, (await b.money()).balance], [0n, 0n], 'two providers that disagree credit nobody');
  assert.ok((await state()).every(n => n.reason?.startsWith('providers disagree')), JSON.stringify(await state()));

  // The truth again: the owner lets the networks go on, and the money is the player's it was sent to.
  delete w.lies.primary; delete w.lies.secondary;
  for (const n of await state()) await w.service.deposits.resumeHalt(randomUUID(), { commandId: randomUUID(), network: n.network, haltSeq: n.seq, reason: 'Проверено владельцем' });
  for (let i = 0; i < 6; i++) await w.tick();
  assert.deepEqual((await state()).map(n => n.reason), [null, null, null], 'one decision of the owner is enough');
  assert.deepEqual([(await a.money()).balance, (await b.money()).balance], [0n, 3n * paid]);

  // A payout the second provider denies: it stays unfinished, and the wallet is paid once.
  const wallet = walletAddress(), chain = w.base;
  assert.equal((await b.call(PAYOUTS, b.payout(chain.network.id, 50n * USD, wallet))).status, 200);
  w.lies.secondary = (method, body) => method === 'eth_getTransactionReceipt' || method === 'eth_getTransactionByHash' ? { ...body, result: null } : method === 'eth_getLogs' ? { ...body, result: [] } : body;
  for (let i = 0; i < 30; i++) { await w.approveAll(); await w.tick(); }
  await w.restart();
  for (let i = 0; i < 30; i++) await w.tick(10 * MINUTE);
  assert.deepEqual(paidOut(chain), [{ to: wallet, raw: 50n * USD }], 'paid once');
  assert.notEqual((await w.db.prepare('SELECT state FROM chain_payouts').get())!.state, 'paid');
  assert.deepEqual([(await b.money()).balance, (await b.money()).reserved], [3n * paid - 50n * USD, 50n * USD], 'nothing returns to the balance while it is not clear');
  delete w.lies.secondary;
  await w.until(async () => (await w.db.prepare('SELECT state FROM chain_payouts').get())!.state === 'paid', 'the payout ends', 60);
  for (let i = 0; i < 2; i++) await w.tick();
  assert.deepEqual([paidOut(chain).length, (await b.money()).balance, (await b.money()).reserved], [1, 3n * paid - 50n * USD, 0n]);
  await w.audit();
});
