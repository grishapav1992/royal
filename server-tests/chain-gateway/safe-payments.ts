// Shared local harness for the Safe tests and the owner console demo. All balances are test units. The payment service gets Safe mode the
// way it does in production: from the payout.safe block of the network settings, read by chainGatewayConfig, with the payout key as an
// ordinary signer (a KMS key imitated by an isolated process, or a key file).
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import { chainGatewayConfig, isOpStack, MAINNET_TOKENS, type ChainGatewayConfig } from '../../server/chain-gateway/config';
import { ChainDepositStore, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import { JsonRpcSweepClient } from '../../server/chain-gateway/sweep-rpc';
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';
import { createGasSigner, createTreasurySigner, type PayoutSigner, type TransactionPayoutSigner } from '../../server/chain-gateway/signer';
import { createSigningServerSigner } from '../../server/chain-gateway/signing-server';
import { createSigningApp } from '../../server/payout-signer/app';
import { SigningLedger } from '../../server/payout-signer/ledger';
import { signingNetworks } from '../../server/payout-signer/policy';
import { SanctionsScreen, type OfficialSanctions } from '../../server/chain-gateway/sanctions';
import { signingDigest } from '../../server/chain-gateway/transaction';
import { startLocalPayer } from '../../scripts/crypto-gateway/safe-payer';
import type { Limits } from '../../scripts/crypto-gateway/safe-abi';
import { safeFixture, DELAY, DESTINATION, TEST_LIMITS, USD, type Order, type UsdtNetwork } from './safe-fixture';

/** Addresses of a local Safe network, for the settings file. */
export type SafeNetworkAddresses = { chainId: number; factory: string; usdc: string; safe: string; module: string };

/**
 * The gateway settings file of one local Safe network, as the owner writes it: the payout block with safe { module, delay }, the Safe as
 * the treasury, the owner approving every payout, and the service's own count of payouts per player in 24 hours equal to the module's
 * (`withdrawals` sets another). `edit` changes the file before it is read.
 */
export function safeSettingsFile(a: SafeNetworkAddresses, limits: Limits = TEST_LIMITS, edit?: (network: Record<string, unknown>) => void,
  withdrawals = Number(limits[5])) {
  const [minUnits, maxUnits, playerDailyUnits, casinoDailyUnits] = limits.map(String);
  const network: Record<string, unknown> = {
    id: 'local', name: 'Local Safe', chainId: a.chainId, factory: a.factory, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: a.usdc, decimals: 6, blacklist: 'circle' }], dailyRequestBudget: { primary: 100_000, secondary: 100_000 },
    depositRisk: { mode: 'testnet-skip', holdScore: 71 },
    payout: { enabled: true, treasury: a.safe, minUnits, maxUnits, playerDailyUnits, casinoDailyUnits, autoApproveUnits: '0', riskReviewScore: 70,
      risk: 'testnet-skip', txType: 'eip1559', maxFeeGwei: '1', minTipGwei: '0.001', lowGasBalance: '0.001',
      safe: { module: a.module, delay: Number(DELAY) } },
  };
  edit?.(network);
  return { playerDailyWithdrawals: withdrawals, networks: [network] };
}

/** The gateway settings of `file` as the payment service reads them (chainGatewayConfig), with loopback providers that are never called. */
export function safeGatewayConfig(file: object, env: NodeJS.ProcessEnv = {}): ChainGatewayConfig {
  return chainGatewayConfig({ CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'safe-settings.json', CHAIN_GATEWAY_MIN_DEPOSIT_UNITS: String(USD),
    CHAIN_GATEWAY_RPC_LOCAL_PRIMARY: 'http://primary.invalid', CHAIN_GATEWAY_RPC_LOCAL_SECONDARY: 'http://secondary.invalid',
    ...Object.fromEntries(Object.keys(MAINNET_TOKENS).flatMap(id => ['primary', 'secondary'].map(role => [`CHAIN_GATEWAY_RPC_${id}_${role}`.toUpperCase(), `https://${role}.invalid`]))), ...env },
  path => { if (path !== 'safe-settings.json') throw Error('No such settings file'); return JSON.stringify(file); });
}

/** The settings of `safeSettingsFile` as they are written for a production network: MistTrack for deposits and payouts, and its one coin. */
export const onMainnet = (id: string, name = id) => (network: Record<string, unknown>) => {
  Object.assign(network, { id, name, depositRisk: { mode: 'misttrack', holdScore: 71 }, payout: { ...network.payout as object, risk: 'misttrack' } });
  if (id === 'base') return;
  const { symbol, contract, decimals, blacklist } = MAINNET_TOKENS[id];
  network.tokens = [{ symbol, contract, decimals, blacklist }];
};
export const onBase = onMainnet('base', 'Base');

/** Turnkey with the payer's key: signs until a test makes it refuse or fall silent; every probe is kept. */
export function turnkeyOf(f: { payer: string; worker: { signer: PayoutSigner } }) {
  const s = { fail: null as Error | null, signed: 0, probes: [] as number[] };
  const digest = f.worker.signer as { sign(digest: Uint8Array): ReturnType<TransactionPayoutSigner['signTransaction']> };
  const signer: TransactionPayoutSigner = { address: f.payer, kind: 'turnkey', organizationId: randomUUID(),
    async signTransaction(fields) { if (s.fail) throw s.fail; s.signed++; return digest.sign(signingDigest(fields)); },
    async probe(chainId) { s.probes.push(chainId); if (s.fail) throw s.fail; return { organizationName: 'Royal test', userName: 'payouts' }; } };
  return { signer, s };
}

/**
 * `withdrawals`: playerDailyWithdrawals of the settings, the module's own count by default. `settings` changes the network of the settings
 * file before it is read (a test of another delay, for example). `base`: the chain is Base itself (chain id 8453) with its settings, the
 * official lists `official` and the payouts opened or not by the switch of the environment; Turnkey signs. `usdc`: the token is the real
 * USDC contract of Base, its code and settings copied from the chain. `usdt`: the same on another production network, with its real USDT; its
 * payouts are open. `legacy`: the Safe has version 2 of the module.
 */
export async function safePayments(owner?: string, limits: Limits = TEST_LIMITS, options: { withdrawals?: number;
  settings?: (network: Record<string, unknown>) => void; base?: { open: boolean; official?: OfficialSanctions; usdc?: boolean };
  usdt?: UsdtNetwork; legacy?: boolean } = {}) {
  if (process.env.NODE_ENV !== 'test' || process.env.PGHOST !== '127.0.0.1' || process.env.PGDATABASE !== 'royal_test') {
    throw Error('Requires the temporary local database runner');
  }
  const real = !!options.base || !!options.usdt, coin = options.usdt && MAINNET_TOKENS[options.usdt];
  // The module counts in the units of its token, the settings in ledger units.
  const scale = 10n ** BigInt((coin?.decimals ?? 6) - 6), moduleLimits = limits.map((value, i) => i < 5 ? value * scale : value) as Limits;
  const worker = await startLocalPayer();
  const db = new PostgresDatabase(':memory:');
  const close = async () => {
    await worker.close();
    try { await db.dropSchema(); } finally { await db.close(); }
  };
  try {
    const f = await safeFixture({ payer: worker.address, owner, limits: moduleLimits, ...(options.base ? { chainId: 8453 } : {}), usdt: options.usdt, ...(options.base?.usdc ? { token: 'base' } : {}),
      legacy: options.legacy });
    const { node, safe, module } = f;
    if (options.base || isOpStack(options.usdt ?? '')) node.l1Fee = 10_000_000_000n;
    const player = randomUUID(), actor = randomUUID();
    await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
    await db.prepare('INSERT INTO accounts VALUES (?)').run(player);
    const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
    let now = f.time() * 1000;
    const clock = () => now;
    const wallet = new CryptoStore(db, outbox.ready, clock,
      change => outbox.record(change), true);
    const addresses = { chainId: node.chainId, factory: node.factory, usdc: node.usdc, safe, module };
    const file = safeSettingsFile(addresses, limits, network => { if (options.base) onBase(network); if (options.usdt) onMainnet(options.usdt)(network); options.settings?.(network); }, options.withdrawals);
    const config = safeGatewayConfig(real ? { ...file, mistTrackDailyRequests: 100 } : file,
      real ? { CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: String(options.base?.open ?? true) } : {});
    const [network] = config.networks;
    if (!network.payout?.safe) throw Error('Safe mode not configured: ' + network.payoutError);
    const store = new ChainDepositStore(wallet, config, () => { throw Error('No external scanner'); }, clock, () => {});
    // The owner's alerts as the payouts report them, for the tests.
    const alerts: ChainAlertInput[] = [], report = store.report.bind(store);
    store.report = (alert, message, gated) => { alerts.push(alert); report(alert, message, gated); };
    await store.ready;
    await f.mint(2000n * USD * scale);
    await wallet.creditChainDeposit(player, randomUUID(), 'local:0x' + '1'.repeat(64) + ':0', String(100n * USD), { currency: network.tokens[0].symbol.toLowerCase() }, async () => {});
    const lose = { replies: 0 };
    const client = (url: string) => new JsonRpcSweepClient(url, node.fetcher(() => 0n, () => lose.replies > 0 && lose.replies-- > 0));
    const logs: string[] = [];
    const turnkey = turnkeyOf({ payer: f.payer, worker });
    let signer: PayoutSigner = real ? turnkey.signer : worker.signer;
    const list = new SanctionsList(undefined, clock);
    const official = options.base?.official ?? (options.usdt ? { check: () => false, usable: () => true, status: () => [] } as unknown as OfficialSanctions : undefined);
    const sanctions = official ? new SanctionsScreen(list, official) : list;
    const risk = real ? { async score() { return { score: 5, level: 'Low' }; } } : null;
    /** A new payment service process (a restart) with the payout key `next`, by default the current one, and a reserve signer, by default none. */
    const make = (next: PayoutSigner = signer, standby: TransactionPayoutSigner | null = null) => {
      signer = next;
      return new ChainPayouts(store, wallet, config, () => ({
        primary: client(network.primaryRpc), secondary: client(network.secondaryRpc),
      }), next, { sanctions, risk }, clock, line => logs.push(line), standby);
    };
    const api = {
      ...f, close, clock, worker, turnkey, wallet, store, player, network, config, addresses, logs, alerts, make, lose, payouts: make(), db,
      get signer() { return signer; },
      async request(units = 10n * USD) {
        const { id } = await api.payouts.create(player, { id: randomUUID(), network: network.id, token: network.tokens[0].symbol,
          address: DESTINATION, amountUnits: String(units) });
        await api.payouts.step();
        const order: Order = { id, player, recipient: DESTINATION, amount: units * scale };
        return { id, order, command: {
          payoutId: id, playerId: player, commandId: randomUUID(), reason: 'Локальная проверка владельцем',
        } };
      },
      approve: (command: object) => api.payouts.decide(actor, 'approve', command),
      advanceClock(ms: number) { now += ms; },
      async drive(steps = 5) {
        for (let i = 0; i < steps; i++) {
          now += 120_000;
          await api.payouts.step();
          await f.advance(2);
        }
      },
      row: async (id: string) => (await db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!,
      txs: (id: string) => db.prepare('SELECT sender,hash,nonce,kind FROM chain_payout_txs WHERE payout_id=? ORDER BY attempt').all(id),
      async balance() {
        const row = (await db.prepare('SELECT balance_units,reserved_units FROM crypto_wallets WHERE account_id=?').get(player))!;
        return { available: BigInt(row.balance_units), reserved: BigInt(row.reserved_units) };
      },
      /** The network's payout card of the owner's cabinet. */
      async card() {
        const status = await api.payouts.decorate({ enabled: true, generatedAt: 0, day: '', resetAt: 0, networks: [], reviews: [], reviewTotal: 0,
          alerts: [], unsavedAlerts: 0 });
        return status.payouts!.networks[0];
      },
    };
    return api;
  } catch (error) { await close(); throw error; }
}

/** The real signing service with the spare key, on this computer and the clock of the test, and the payment service's client of it. */
export async function signingService(t: TestContext, f: Awaited<ReturnType<typeof safePayments>>, change: { maxFeeGwei?: string; modules?: string[]; dailyFees?: string; dailyTransactions?: number } = {}) {
  const secret = randomBytes(32).toString('hex'), lines: string[] = [], state = { down: false };
  const key = createTreasurySigner(f.spareSecret, f.spare.address);
  // The service signs at once, the key-file signer of the payouts answers with a promise: the same key, read here.
  const server = createSigningApp({ networks: signingNetworks({ networks: [{ chainId: f.network.chainId, modules: change.modules ?? [f.module], maxFeeGwei: change.maxFeeGwei ?? '1',
    dailyFees: change.dailyFees ?? '0.1', dailyTransactions: change.dailyTransactions ?? 100 }] }), ledger: new SigningLedger(f.spare.address, { read: () => null, write: () => undefined }),
    signer: createGasSigner(Uint8Array.from(f.spareSecret), f.spare.address), secret, now: f.clock, log: line => lines.push(line) });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const signer = createSigningServerSigner(secret, { url, address: f.spare.address }, { now: f.clock, ceilings: new Map([[f.network.chainId, f.network.payout!.maxFeeWei]]),
    fetch: (input, init) => state.down ? Promise.reject(new TypeError('fetch failed')) : fetch(input, init) });
  return { signer, lines, state, key };
}
