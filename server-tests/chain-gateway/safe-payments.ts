// Shared local harness for the Safe tests and the owner console demo. All balances are test units.
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import type { ChainGatewayConfig, ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import { JsonRpcSweepClient } from '../../server/chain-gateway/sweep-rpc';
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';
import { startLocalRelay } from '../../scripts/crypto-gateway/safe-relay';
import { selector, withdrawal, type Limits } from '../../scripts/crypto-gateway/safe-abi';
import { safeFixture, DESTINATION, TEST_DAILY_WITHDRAWALS, TEST_LIMITS, USD } from './safe-fixture';

export async function safePayments(owner?: string, limits: Limits = TEST_LIMITS) {
  if (process.env.NODE_ENV !== 'test' || process.env.PGHOST !== '127.0.0.1' || process.env.PGDATABASE !== 'royal_test') {
    throw Error('Requires the temporary local database runner');
  }
  const worker = await startLocalRelay();
  const db = new PostgresDatabase(':memory:');
  const close = async () => {
    await worker.close();
    try { await db.dropSchema(); } finally { await db.close(); }
  };
  try {
    const f = await safeFixture({ relay: worker.address, owner, limits });
    const { node, safe, module } = f;
    const signer = await worker.attach(safe, module, node.usdc, f.owner);
    const player = randomUUID(), actor = randomUUID();
    await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
    await db.prepare('INSERT INTO accounts VALUES (?)').run(player);
    const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
    let now = f.time() * 1000;
    const clock = () => now;
    const unused = new Proxy({}, { get() { throw Error('External provider disabled'); } }) as CryptoProvider;
    const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, unused, outbox.ready, clock,
      undefined, change => outbox.record(change), true);
    const [minUnits, maxUnits, playerDailyUnits, casinoDailyUnits] = limits;
    const network: ChainNetwork = {
      id: 'local', name: 'Local Safe', chainId: node.chainId, factory: node.factory, blockSeconds: 2, maxBlockRange: 500,
      lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: node.usdc, decimals: 6, currency: 'USD', blacklist: 'circle' }],
      primaryRpc: 'https://primary.invalid', secondaryRpc: 'https://secondary.invalid', dailyRequestBudget: { primary: 100_000, secondary: 100_000 },
      depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 },
      payout: { enabled: true, treasury: safe, minUnits, maxUnits, playerDailyUnits, casinoDailyUnits, autoApproveUnits: 0n,
        riskReviewScore: 70, risk: 'testnet-skip', txType: 'eip1559', maxFeeWei: 1_000_000_000n, minTipWei: 1_000_000n,
        lowGasWei: 10n ** 15n, symbol: 'ETH' },
    };
    // The service file's top-level count, as the test settings write it; the Safe module enforces its own (TEST_GUARDS).
    const config: ChainGatewayConfig = { enabled: true, autoApproveEnabled: false, minDepositUnits: USD, networks: [network], playerDailyWithdrawals: TEST_DAILY_WITHDRAWALS };
    const store = new ChainDepositStore(wallet, config, () => { throw Error('No external scanner'); }, clock, () => {});
    // The owner's alerts as the payouts report them, for the tests.
    const alerts: ChainAlertInput[] = [], report = store.report.bind(store);
    store.report = (alert, message, gated) => { alerts.push(alert); report(alert, message, gated); };
    await store.ready;
    await f.mint(2000n * USD);
    await wallet.creditChainDeposit(player, randomUUID(), 'local:0x' + '1'.repeat(64) + ':0', String(100n * USD), { currency: 'usdc' }, async () => {});
    const lose = { replies: 0 };
    const client = (url: string) => new JsonRpcSweepClient(url, node.fetcher(() => 0n, () => lose.replies > 0 && lose.replies-- > 0));
    const logs: string[] = [];
    const make = () => new ChainPayouts(store, wallet, config, () => ({
      primary: client(network.primaryRpc), secondary: client(network.secondaryRpc),
    }), signer, { sanctions: new SanctionsList(undefined, clock), risk: null }, clock, line => logs.push(line));
    const api = {
      ...f, close, worker, signer, wallet, player, network, config, logs, alerts, make, lose, payouts: make(),
      async request(units = 10n * USD) {
        const { id } = await api.payouts.create(player, { id: randomUUID(), network: network.id, token: 'USDC',
          address: DESTINATION, amountUnits: String(units) });
        await api.payouts.step();
        return { id, order: withdrawal(id, player, DESTINATION, units), command: {
          payoutId: id, playerId: player, commandId: randomUUID(), reason: 'Локальная проверка владельцем',
        } };
      },
      approve: (command: object) => api.payouts.decide(actor, 'approve', command),
      async signOrder(order: ReturnType<typeof withdrawal>) {
        signer.authorize(order, await f.permission(order), await f.view(selector('epoch()')));
      },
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
    };
    return api;
  } catch (error) { await close(); throw error; }
}
