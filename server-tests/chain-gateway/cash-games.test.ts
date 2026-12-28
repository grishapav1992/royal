import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';
import express from 'express';
import { createEVM } from '@ethereumjs/evm';
import { createAccount, createAddressFromString, privateToAddress } from '@ethereumjs/util';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import { PaymentClient } from '../../server/payments/client';
import { createPaymentApp } from '../../server/payments/app';
import { startPaymentWorkers } from '../../server/payments/workers';
import { validPaymentEvent, type PaymentEvent } from '../../server/payments/protocol';
import { chainGatewayConfig, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore } from '../../server/chain-gateway/deposits';
import { ChainRpcError, type ChainReader } from '../../server/chain-gateway/rpc';
import type { PayoutRpc } from '../../server/chain-gateway/sweep-rpc';
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';
import { createTreasurySigner, type PayoutSigner } from '../../server/chain-gateway/signer';
import { balanceOfCall, word } from '../../server/chain-gateway/transaction';
import { ChainReserve } from '../../server/chain-gateway/reserve';
import { WALLET_ACCOUNT_HEADER } from '../../src/shared/walletAccount';
import { ROYAL_STAKE_LIMIT_HEADER } from '../../src/shared/gameStakes';
import { THUNDER_CLIENT_HEADER, THUNDER_GAME } from '../../src/shared/thunderHallRound';
import { CHAIN_PAYOUT_DEPOSIT_CANCELLED_TEXT, CHAIN_PAYOUT_DEPOSIT_LOST_TEXT, CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT } from '../../src/shared/chainPayouts';
import { MONEY_CHANGED, ORDER_BALANCE_CHANGED, OTHER_BALANCE, PLAY_ONLY } from '../../src/shared/cashBalance';
import { AUTO_WRITE_OFF_AFTER_MS, AUTO_WRITE_OFF_LATE_MS, AUTO_WRITE_OFF_REASON, CHAIN_AUTO_ACTOR } from '../../src/shared/chainWriteOff';
import { chainRollbackText } from '../../src/shared/chainGatewayAdmin';
import { SUN, tronAddress } from '../../server/chain-gateway/tron';
import { TronClient } from '../../server/chain-gateway/tron-rpc';
import { GAS, mintCall, PAYER, SENDER, tronChain, TRX, VAULT_DELAY, wallet as tronWallet } from './tron-fixture';

// Games on the money of the cashier: the real game server routes, the real payment service behind its signed HTTP calls, both ledgers in
// PostgreSQL. Only the chain is fake. What must hold everywhere: the money of a player in the cashier, in the games and on its way between
// them changes by deposits, payouts and the results of the games, and by nothing else.

process.env.AUTH_DB_PATH = ':memory:';
import { DRAGON_PATH_GAME } from '../../src/shared/dragonPathProtocol';
import { DRAGON_PATH_BELT_PATH } from '../../src/shared/dragonPathBelt';
const { accounts } = await import('../../server/accounts');
const { CashGames } = await import('../../server/cash/store');
const { cashGamesEnabled } = await import('../../server/cash');
const { cashierWithGames, installCashWallet, installPlayOnly } = await import('../../server/cash/routes');
const { CashFreeSpins } = await import('../../server/cash/gifts');
const { CashProgress } = await import('../../server/cash/progress');
const { cashFines } = await import('../../server/cash/fines');
const { CashDuels } = await import('../../server/cash/duels');
const { VirtualPvpLedger } = await import('../../server/pvp/virtual-wallet');
const { installDragonPathProgress } = await import('../../server/dragonPathProgressRoutes');
const { installProgression } = await import('../../server/progressionRoutes');
const { AuthCodes } = await import('../../server/mail/authCodes');
const { PayoutConfirmation } = await import('../../server/payoutConfirmation');
const { SkinOrders } = await import('../../server/cash/skins');
const { CommonSkinPayments, paySkinsWithCash } = await import('../../server/skinPayments');
const { SkinStudioStore } = await import('../../server/skinStudio');
const { installSkinStudio } = await import('../../server/skinStudioRoutes');
const { gameChanges, changeText } = await import('../../server/support/games');
const { installRiskLimits } = await import('../../server/risk/routes');
const { RiskStore } = await import('../../server/risk/store');
const { installDemoWallet } = await import('../../server/demoWalletRoutes');
const { installClubFineRoutes } = await import('../../server/clubFineRoutes');
const { installFlagToteRoutes } = await import('../../server/flagToteRoutes');
const { installCryptoWallet } = await import('../../server/cryptoWalletRoutes');
const { installFinanceAdmin } = await import('../../server/admin/routes');
const { installPaymentCredits } = await import('../../server/payments/credits');
const { depositWriteOff, depositWriteOffPlan } = await import('../../server/cash/writeoff');
const { autoWriteOffId, autoWriteOffPass } = await import('../../server/cash/autoWriteOff');
const { recordDemoUnits, saveDemoUnits, demoBalanceUnits } = await import('../../server/demoWalletAmounts');

const toBytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const KEY = toBytes('59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'), TREASURY = '0x' + hex(privateToAddress(KEY));
const USDC = '0x0000000000000000000000000000000000c0ffee', PLAYER_WALLET = '0x52908400098527886e0f7030069857d2e4169ee7';
const requestSecret = 'a'.repeat(64), eventSecret = 'b'.repeat(64), USD = 1_000_000n, CENT = 10_000n;

const factory = await (async () => {
  const artifacts = JSON.parse(readFileSync('contracts/crypto-gateway/artifacts.json', 'utf8')) as { contracts: Record<string, { bytecode: string }> };
  const evm = await createEVM(), deployer = createAddressFromString('0x1000000000000000000000000000000000000001');
  await evm.stateManager.putAccount(deployer, createAccount({ balance: 10n ** 21n }));
  const made = await evm.runCall({ caller: deployer, gasLimit: 10_000_000n,
    data: toBytes(artifacts.contracts.RoyalDepositFactory.bytecode + word(TREASURY) + word('0x5eeb000000000000000000000000000000000005')) });
  return { address: made.createdAddress!.toString().toLowerCase(), code: '0x' + hex(await evm.stateManager.getCode(made.createdAddress!)) };
})();
/** The chain as far as a request, a void and a cancel before signing ask it. */
const rpc = new Proxy({
  chainId: async () => 84532, finalized: async () => ({ number: 1000n, hash: '0x' + '1'.repeat(64) }), blockNumber: async () => 1000n,
  code: async (address: string) => address === factory.address ? factory.code : '0x', nonce: async () => 0n, balance: async () => 10n ** 17n,
  transfers: async () => [], receipt: async () => null, transaction: async () => false,
}, { get(target, key) { return Reflect.get(target, key) ?? (async () => { throw new Error('the fake chain does not answer ' + String(key)); }); } }) as unknown as PayoutRpc;

const open: (() => Promise<unknown>)[] = [];
// Every test opens two databases: closed at once, they do not use up the connections the other suites need.
afterEach(async () => { for (const close of open.splice(0).reverse()) await close().catch(() => {}); });
after(() => accounts.close());
async function listen(app: express.Express) {
  const server: Server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  open.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}

type Cut = (path: string, send: () => Promise<Response>) => Promise<Response>;
/** A network the cycle runs on instead of Base Sepolia: its settings, and for TRON its node, its signer and the player's address there. */
interface Elsewhere { network: Partial<ChainNetwork>; symbol: 'USDT'; clients?: () => { primary: PayoutRpc; secondary: PayoutRpc }; signer?: PayoutSigner; address?: string }
const gamesConfig = (payout: Partial<NonNullable<ChainNetwork['payout']>> = {}): ChainGatewayConfig => ({ enabled: true, games: true, autoApproveEnabled: false, minDepositUnits: USD,
  playerDailyWithdrawals: 5, networks: [{ id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: factory.address, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD', blacklist: 'circle' }], primaryRpc: 'https://a.example/key', secondaryRpc: 'https://b.example/key',
    dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 }, depositRisk: { mode: 'testnet-skip', holdScore: 71 },
    payout: { enabled: true, treasury: TREASURY, minUnits: USD, maxUnits: 100n * USD, playerDailyUnits: 200n * USD, casinoDailyUnits: 1000n * USD, autoApproveUnits: 0n, riskReviewScore: 70,
      risk: 'testnet-skip', txType: 'eip1559', maxFeeWei: 10n ** 9n, minTipWei: 10n ** 6n, lowGasWei: 10n ** 15n, symbol: 'ETH', ...payout } }] });

async function fixture(elsewhere?: Elsewhere, confirmation?: (payments: PaymentClient) => InstanceType<typeof PayoutConfirmation>) {
  const db = new PostgresDatabase(':memory:'), cashDb = new PostgresDatabase(':memory:');
  open.push(async () => { await db.dropSchema().catch(() => {}); await db.close(); }, async () => { await cashDb.dropSchema().catch(() => {}); await cashDb.close(); });
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const app = express(), base = await listen(app), clock = { offset: 0 }, now = () => Date.now() + clock.offset;
  const cut: { events?: Cut; payments?: Cut } = {};
  const outbox = new PaymentOutbox(db, base + '/internal/payments/events', eventSecret, undefined, (url, init) => {
    const send = () => fetch(url, init); return cut.events ? cut.events(String(url), send) : send();
  });
  const ledger = new CryptoStore(db, outbox.ready, now, change => outbox.record(change), true);
  const config = gamesConfig(); Object.assign(config.networks[0], elsewhere?.network);
  const [network] = config.networks, symbol = elsewhere?.symbol ?? 'USDC', reader = new Proxy({}, { get: () => () => { throw new Error('no scanner here'); } }) as ChainReader;
  const chain = new ChainDepositStore(ledger, config, () => ({ primary: reader, secondary: reader }), now, () => {});
  await chain.ready;
  // What each provider says the casino wallet holds; null: it does not answer.
  const wallet: { primary: bigint | null; secondary: bigint | null } = { primary: 0n, secondary: 0n };
  const provider = (role: 'primary' | 'secondary') => new Proxy(rpc, { get: (target, key) => key === 'chainId' ? async () => network.chainId : key !== 'call' ? Reflect.get(target, key) : async (to: string, data: string, from?: string) => {
    if (to !== USDC || data !== balanceOfCall(TREASURY)) return target.call(to, data, from);
    const units = wallet[role]; if (units === null) throw new ChainRpcError('network', 'no answer'); return '0x' + word(units);
  } });
  const payouts = new ChainPayouts(chain, ledger, config, elsewhere?.clients ?? (() => ({ primary: provider('primary'), secondary: provider('secondary') })), elsewhere?.signer ?? createTreasurySigner(KEY, TREASURY),
    { sanctions: new SanctionsList(undefined, now), risk: null }, now, () => {});
  const reserve = new ChainReserve(db, config, (network, treasury) => payouts.walletUnits(network, treasury), now);
  assert.ok(reserve.connected); ledger.reserve = reserve;
  const service = await listen(createPaymentApp(ledger, requestSecret, chain, undefined, payouts));
  const client = new PaymentClient({ url: service + '/', requestSecret, eventSecret }, accounts.paymentCredits, (url, init) => {
    const send = () => fetch(url, init), path = new URL(String(url)).pathname; return cut.payments ? cut.payments(path, send) : send();
  });
  const cash = new CashGames(client, { db: cashDb, now });
  await cash.ready;
  accounts.paymentCredits.useGames((id, event, units) => cash.deposit(id, event, units));
  const progress = new CashProgress({ game: accounts.progression.db, cash, progression: accounts.progression }); await progress.ready;
  const fines = cashFines({ game: accounts.progression.db, cash, assertAllowed: id => accounts.financeAdmin.assertAllowed(id) });
  installCashWallet(app, accounts, cash, id => { void progress.catchUp(id); }); installPlayOnly(app, accounts, cash);
  // Its table and index are made after the start: a short test must not drop the schema under them.
  await installRiskLimits(app, { env: {}, cash }).cashRisk!.ready;
  installDemoWallet(app); installClubFineRoutes(app, fines); installDragonPathProgress(app, progress);
  const stopTote = installFlagToteRoutes(app, accounts.wallet.tote); open.push(async () => stopTote());
  const gifts = new CashFreeSpins({ game: accounts.progression.db, cash, progression: accounts.progression, assertAllowed: id => accounts.financeAdmin.assertAllowed(id), draw: () => 0, now }); await gifts.ready;
  installProgression(app, { active: id => cash.active(id), spins: gifts, catchUp: id => progress.catchUp(id) });
  for (const path of ['/api/promo/redeem', '/api/promo/chest', '/api/nowpayments-sandbox/deposits', '/api/casinoapipro/sessions']) app.post(path, (_req, res) => { res.json({ reached: path }); });
  installCryptoWallet(app, cashierWithGames(client, cash), undefined, confirmation?.(client));
  // The owner's cabinet of this game server; the payment service reads the same list of owners from the settings.
  const owner = await accounts.login('cash-owner-' + randomUUID() + '@example.test');
  process.env.FINANCE_ADMIN_ACCOUNT_IDS = owner.account.id;
  installFinanceAdmin(app, Object.create(accounts, { cryptoWallet: { value: client } }), { FINANCE_ADMIN_ACCOUNT_IDS: owner.account.id }, { serveAdminHtml: false, cash });
  installPaymentCredits(app, accounts.paymentCredits, eventSecret);

  const admin = async (path: string, body: unknown) => {
    const response = await fetch(base + '/api/admin/' + path, { method: 'POST', body: JSON.stringify(body), headers: { Cookie: 'royal_session=' + owner.token,
      'Content-Type': 'application/json', Origin: base.replace('127.0.0.1', 'localhost'), 'x-royal-admin-account': owner.account.id } });
    return { status: response.status, body: await response.json() as any };
  };
  const look = async (path: string) => { const answer = await fetch(base + '/api/admin/' + path, { headers: { Cookie: 'royal_session=' + owner.token } }); return { status: answer.status, body: await answer.json() as any }; };
  const f = { look, wallet, chain, app, base, db, cashDb, ledger, payouts, client, cash, cut, clock, outbox, config, owner: owner.account.id, admin,
    /** The owner's debit in the cabinet. */
    debit: (p: { id: string }, units: bigint, id = randomUUID(), action = 'adjust') => admin('actions', { id, source: 'payments', action, playerId: p.id,
      ...(action === 'adjust' ? { deltaUnits: String(-units) } : {}), reason: 'Пополнение пропало из сети' }),
    async player(usd = 0n) {
      const { account, token } = await accounts.login('cash-' + randomUUID() + '@example.test');
      const headers = { Cookie: 'royal_session=' + token, 'Content-Type': 'application/json', Origin: base.replace('127.0.0.1', 'localhost'), [WALLET_ACCOUNT_HEADER]: account.id,
        [THUNDER_CLIENT_HEADER]: '1', [ROYAL_STAKE_LIMIT_HEADER]: '1' };
      const call = async (path: string, body?: unknown, extra: Record<string, string> = {}) => {
        const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...headers, ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: response.status, body: await response.json() as any };
      };
      const p = { id: account.id, call,
        deposit: async (units: bigint) => {
          await db.prepare('INSERT INTO accounts VALUES(?) ON CONFLICT DO NOTHING').run(account.id);
          await ledger.creditChainDeposit(account.id, randomUUID(), `${network.id}:0x${randomUUID().replaceAll('-', '').padStart(64, '0')}:0`, String(units), { currency: symbol.toLowerCase(), network: network.id }, async () => {});
        },
        bet: (cents: number, id = randomUUID(), path = '/api/cash-wallet/expansion') => call(path, { id, gameId: THUNDER_GAME, action: 'start', stakeUnits: String(cents), stakePolicyVersion: 1,
          settings: { thunderHall: { mode: 'normal' } } }),
        payout: (units: bigint, id = randomUUID(), address = elsewhere?.address ?? PLAYER_WALLET) => call('/api/crypto-wallet/chain/payouts', { id, network: network.id, token: symbol, address, amountUnits: String(units) }),
        games: async () => BigInt(await demoBalanceUnits(cashDb, account.id)) * CENT,
        cashier: async () => { const row = await db.prepare('SELECT balance_units,reserved_units FROM crypto_wallets WHERE account_id=?').get(account.id);
          return { available: BigInt(row?.balance_units ?? 0), reserved: BigInt(row?.reserved_units ?? 0) }; },
        seen: async () => { const r = await call('/api/crypto-wallet'); assert.equal(r.status, 200, JSON.stringify(r.body)); return { balance: BigInt(r.body.balanceUnits), reserved: BigInt(r.body.reservedUnits), games: BigInt(r.body.gamesUnits ?? -1) }; },
        transfers: () => cashDb.prepare("SELECT id,cents::int AS cents,state FROM cash_transfers WHERE account_id=? AND direction='out' ORDER BY created_at,id").all(account.id),
      };
      if (usd) { await p.deposit(usd); await f.move(); }
      return p;
    },
    /** One pass of the payment service worker. */
    async move() { await ledger.moveToGames(() => true); await outbox.flush(); },
    /** Delivers what was held back by a retry delay. */
    async retry() { await db.exec('UPDATE payment_outbox SET next_attempt_at=0 WHERE delivered_at IS NULL'); await outbox.flush(); },
    async audit() { assert.deepEqual(await ledger.audit(), { ok: true, mismatches: 0 }); },
  };
  return f;
}

test('the whole cycle: a deposit moves into the games, is played with and is paid out; a cancelled payout comes back', async () => {
  const f = await fixture(), p = await f.player();
  // Test money first: it stays what it is and never meets the money of the cashier.
  await accounts.wallet.operate(p.id, { id: randomUUID(), kind: 'deposit', amount: 70 });
  await p.deposit(25n * USD);
  assert.deepEqual(await p.cashier(), { available: 25n * USD, reserved: 0n });
  await f.move();
  assert.deepEqual(await p.cashier(), { available: 0n, reserved: 0n });
  assert.equal(await p.games(), 25n * USD);
  assert.deepEqual(await p.seen(), { balance: 25n * USD, reserved: 0n, games: 25n * USD });
  const wallet = (await p.call('/api/cash-wallet')).body;
  assert.equal(wallet.balance, 25); assert.equal(wallet.entries[0].source, 'cashier'); assert.equal(wallet.entries[0].kind, 'deposit');

  const bet = await p.bet(38);
  assert.equal(bet.status, 200, JSON.stringify(bet.body));
  const result = BigInt(bet.body.session.returnedUnits) - 38n;
  assert.equal(await p.games(), 25n * USD + result * CENT);
  assert.equal(await demoBalanceUnits(accounts.progression.db, p.id), 7000, 'the test balance did not move');

  const before = await p.games(), made = await p.payout(10n * USD);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal(made.body.state, 'checking'); assert.equal(made.body.fundUnits, undefined, 'the inner amount is not shown');
  assert.equal(await p.games(), before - 10n * USD);
  assert.deepEqual(await p.cashier(), { available: 0n, reserved: 10n * USD });
  await f.outbox.flush();
  assert.deepEqual(await p.seen(), { balance: before - 10n * USD, reserved: 10n * USD, games: before - 10n * USD });
  const kinds = (await f.db.prepare('SELECT entry_key FROM crypto_ledger WHERE account_id=? ORDER BY id').all(p.id)).map(r => String(r.entry_key).split(':')[0]);
  assert.deepEqual(kinds, ['deposit', 'to-games', 'from-games', 'reserve']);

  assert.equal((await p.call(`/api/crypto-wallet/chain/payouts/${made.body.id}/cancel`, {})).status, 200);
  await f.move();
  assert.equal(await p.games(), before, 'the cancelled payout is in the games again');
  assert.deepEqual(await p.cashier(), { available: 0n, reserved: 0n });
  assert.deepEqual(await p.seen(), { balance: before, reserved: 0n, games: before });
  const totals = await f.cash.totals([p.id]);
  assert.deepEqual([totals.gamesUnits, totals.waitingUnits, totals.wonUnits, totals.players[p.id]], [String(before), '0', String(result * CENT), String(before)]);
  // The owner's report counts the money in the games as money of the players, not as a free reserve of the casino.
  const report = await f.cash.report({ balances: { players: '7', reserved: '0', treasury: '100000000', house: '99999993', checkedAt: null }, wallets: { [p.id]: { available: '7', reserved: '0' }, other: { available: '1', reserved: '0' } } } as never);
  assert.deepEqual(report.balances, { players: String(before + 7n), reserved: '0', treasury: '100000000', house: String(99_999_993n - before), checkedAt: null, games: String(before), gamesResult: String(-result * CENT) });
  assert.deepEqual(report.wallets, { [p.id]: { available: String(before + 7n), reserved: '0', games: String(before) }, other: { available: '1', reserved: '0' } });
  await f.audit();
});

/** Every network beside Base as the cashier runs it on test coins; the USDT of BNB Chain has 18 decimals. */
const ELSEWHERE: Record<string, () => Promise<Elsewhere>> = {
  ...Object.fromEntries(([['ethereum-sepolia', 11155111, 'ETH', 6], ['optimism-sepolia', 11155420, 'ETH', 6], ['bnb-testnet', 97, 'BNB', 18], ['polygon-amoy', 80002, 'POL', 6],
    ['arbitrum-sepolia', 421614, 'ETH', 6], ['avalanche-fuji', 43113, 'AVAX', 6]] as const).map(([id, chainId, native, decimals]) => [id, async () => ({ symbol: 'USDT' as const,
    network: { id, name: id, chainId, tokens: [{ symbol: 'USDT' as const, contract: USDC, decimals, currency: 'USD' as const, blacklist: 'none' as const }],
      payout: { ...gamesConfig().networks[0].payout!, symbol: native } } })])),
  'tron-nile': async () => {
    const start = Math.floor(Date.now() / 1000) * 1000, chain = await tronChain({ start, funded: [[PAYER.address, 5_000n * TRX], [SENDER.address, 5_000n * TRX]] }), { node, usdt, vault } = chain;
    await node.mine([mintCall(usdt, vault, 2_000n * USD)], start / 1000 + 3); node.finalize();
    const client = () => new TronClient('https://tron.example/KEY', { fetcher: node.fetcher(() => 0n) });
    return { symbol: 'USDT', address: tronAddress(tronWallet('player').address), signer: PAYER.signer, clients: () => ({ primary: client(), secondary: client() }) as never,
      network: { id: 'tron-nile', name: 'TRON', chainId: node.chainId, factory: chain.factory, treasury: vault, blockSeconds: 3, maxBlockRange: 5000,
        tokens: [{ symbol: 'USDT', contract: usdt, decimals: 6, currency: 'USD', blacklist: 'usdt' }],
        payout: { ...gamesConfig().networks[0].payout!, treasury: vault, safe: { module: vault, delay: VAULT_DELAY }, txType: 'tron', maxFeeWei: 210n * SUN, minTipWei: 0n,
          lowGasWei: 100n * TRX * SUN, symbol: 'TRX' } } };
  },
};
for (const [id, elsewhere] of Object.entries(ELSEWHERE)) test(`the whole cycle on ${id}: the same dollars come in, are played with and go out in the coin of the network`, async () => {
  const f = await fixture(await elsewhere()), p = await f.player(25n * USD), raw = 10n ** BigInt(f.config.networks[0].tokens[0].decimals);
  assert.deepEqual(await p.seen(), { balance: 25n * USD, reserved: 0n, games: 25n * USD });
  const bet = await p.bet(38);
  assert.equal(bet.status, 200, JSON.stringify(bet.body));
  const before = await p.games();
  assert.equal(before, 25n * USD + (BigInt(bet.body.session.returnedUnits) - 38n) * CENT);
  const made = await p.payout(10n * USD);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.deepEqual([made.body.network, made.body.token, made.body.state], [id, 'USDT', 'checking']);
  assert.equal(await p.games(), before - 10n * USD);
  assert.deepEqual(await p.cashier(), { available: 0n, reserved: 10n * USD });
  const row = (await f.db.prepare('SELECT network,symbol,raw_amount,amount_units FROM chain_payouts WHERE id=?').get(made.body.id))!;
  assert.deepEqual([row.network, row.symbol, String(row.raw_amount), String(row.amount_units)], [id, 'USDT', String(10n * raw), String(10n * USD)]);
  // The owner sees the coin and the network of both operations.
  const report = (await f.admin('report', { source: 'payments', filters: { page: 1, size: 25 } })).body;
  assert.deepEqual(report.rows.filter((r: any) => r.playerId === p.id).map((r: any) => [r.kind, r.currency, r.network]).sort(), [['deposit', 'usdt', id], ['withdrawal', 'usdt', id]]);
  assert.equal((await p.call(`/api/crypto-wallet/chain/payouts/${made.body.id}/cancel`, {})).status, 200);
  await f.move();
  assert.equal(await p.games(), before, 'the cancelled payout is in the games again');
  await f.audit();
});

test('the report of the owner counts stakes and prizes of the cash games by game, player and period', async () => {
  const f = await fixture(), p = await f.player(25n * USD), q = await f.player(25n * USD);
  const report = async (filters: Record<string, unknown> = {}) => {
    const answer = await f.admin('report', { source: 'payments', filters }); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body;
  };
  const row = (r: any) => [r.rounds, r.stakes, r.payouts, r.ggr], none = [0, '0', '0', '0'], cents = (n: bigint) => String(n * CENT);
  assert.deepEqual(row((await report()).totals), none);
  await new Promise(done => setTimeout(done, 5)); const from = Date.now();
  let paid = 0n;
  for (const stake of [30, 20]) { const bet = await p.bet(stake); assert.equal(bet.status, 200, JSON.stringify(bet.body)); paid += BigInt(bet.body.session.returnedUnits); }
  // A stake given back is no stake: the round stays, its money does not.
  const games = f.cashDb, balance = await demoBalanceUnits(games, q.id);
  await recordDemoUnits(games, q.id, 'given-back', 'bet', -40, balance - 40, 'royal-mines'); await recordDemoUnits(games, q.id, 'given-back', 'refund', 40, balance, 'royal-mines');

  const all = await report(), played = [2, cents(50n), cents(paid), cents(50n - paid)];
  assert.equal(all.cashPlay, true);
  assert.deepEqual(row(all.totals), [3, ...played.slice(1)]);
  assert.equal(all.totals.ggr, String(-BigInt((await f.cash.totals()).wonUnits)), 'the same result as the balances show');
  const [slot, mines] = [all.games.find((g: any) => g.id !== 'royal-mines'), all.games.find((g: any) => g.id === 'royal-mines')];
  assert.equal(all.gameCount, 2); assert.deepEqual(row(slot), played); assert.deepEqual(row(mines), [1, '0', '0', '0']);
  assert.deepEqual(row(all.players.find((r: any) => r.id === p.id)), played);
  assert.equal(all.players.find((r: any) => r.id === p.id).deposits, String(25n * USD), 'the deposit of the cashier stays');

  // In this period nobody used the cashier: who only played is in the list, with the name and the balance.
  const later = await report({ from });
  assert.deepEqual(row(later.totals), row(all.totals)); assert.equal(later.playerCount, 2);
  const one = later.players.find((r: any) => r.id === p.id); assert.deepEqual(row(one), played); assert.ok(one.name); assert.equal(one.blocked, false);
  assert.equal(later.wallets[p.id].available, String(await p.games()));
  assert.deepEqual(row((await report({ to: from })).totals), none);
  assert.deepEqual(row((await report({ playerIds: [q.id] })).totals), [1, '0', '0', '0']);
  assert.deepEqual(row((await report({ game: slot.id })).totals), played);
  // These filters ask for operations no such round can be.
  for (const filters of [{ kind: 'deposit' }, { mode: 'pvp' }, { status: 'pending' }, { minUnits: '1' }]) assert.deepEqual(row((await report(filters)).totals), none);
});

test('a move whose answer is lost, or that fails halfway, adds the money to the games exactly once', async () => {
  const f = await fixture(), p = await f.player();
  // The game server took the event, its answer did not arrive: the same event comes again.
  f.cut.events = async (_path, send) => { await send(); f.cut.events = undefined; throw new Error('answer lost'); };
  await p.deposit(5n * USD); await f.ledger.moveToGames(() => true); await f.outbox.flush();
  // deposit was cut; its repeat and the move itself follow.
  f.cut.events = async (_path, send) => { const answer = await send(); f.cut.events = async (_p, again) => { await again(); f.cut.events = undefined; throw new Error('answer lost'); }; return answer; };
  await f.retry(); await f.retry(); await f.retry();
  assert.equal(await p.games(), 5n * USD);
  assert.equal((await f.db.prepare('SELECT count(*)::int AS n FROM payment_outbox WHERE delivered_at IS NULL').get())!.n, 0);
  // The cash balance took the money, the main database then failed: until the repeat the cashier says the balance is being updated.
  const db = accounts.progression.db;
  await db.exec("CREATE OR REPLACE FUNCTION cash_test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.body LIKE '%\"to-games\"%' THEN RAISE EXCEPTION 'main database failed'; END IF; RETURN NEW; END $$; CREATE TRIGGER cash_test_refuse BEFORE INSERT ON payment_credit_events FOR EACH ROW EXECUTE FUNCTION cash_test_refuse()");
  await p.deposit(3n * USD); await f.move();
  assert.equal(await p.games(), 8n * USD);
  assert.equal((await p.call('/api/crypto-wallet')).status, 503);
  await db.exec('DROP TRIGGER cash_test_refuse ON payment_credit_events');
  await f.retry();
  assert.equal(await p.games(), 8n * USD, 'not added twice');
  assert.deepEqual(await p.seen(), { balance: 8n * USD, reserved: 0n, games: 8n * USD });
  // A changed event with a known number is refused.
  await assert.rejects(f.cash.deposit(p.id, String((await f.cashDb.prepare("SELECT id FROM cash_transfers WHERE direction='in' LIMIT 1").get())!.id), 1n * USD));
  await f.audit();
});

test('with the games switched off on the game server the money waits in the event and arrives later', async () => {
  const f = await fixture(), p = await f.player();
  accounts.paymentCredits.useGames(undefined as never);
  await p.deposit(4n * USD); await f.move();
  assert.equal(await p.games(), 0n);
  assert.equal((await f.db.prepare('SELECT count(*)::int AS n FROM payment_outbox WHERE delivered_at IS NULL').get())!.n, 1);
  accounts.paymentCredits.useGames((id, event, units) => f.cash.deposit(id, event, units));
  await f.retry();
  assert.equal(await p.games(), 4n * USD);
});

test('a refused payout request returns its money before the refusal is answered, and its number is void for ever', async () => {
  const f = await fixture(), p = await f.player(20n * USD), id = randomUUID();
  const refused = await p.payout(20n * USD, id, factory.address);
  assert.equal(refused.status, 400); assert.match(refused.body.error, /^На этот адрес вывести нельзя/);
  assert.equal(await p.games(), 20n * USD);
  assert.deepEqual(await p.cashier(), { available: 0n, reserved: 0n });
  assert.deepEqual((await p.transfers()).map(r => r.state), ['returned']);
  const again = await p.payout(20n * USD, id, factory.address);
  assert.equal(again.status, 409); assert.match(again.body.error, /^Эта заявка отменена/);
  assert.equal(await p.games(), 20n * USD);
  // More than the player has: refused before any money moves.
  const much = await p.payout(21n * USD);
  assert.equal(much.status, 409); assert.equal(much.body.error, 'Недостаточно денег на доступном балансе.');
  assert.equal((await p.transfers()).length, 1);
  // A service that is down for good: nothing is certain, so the request stays open and no money comes back.
  f.cut.payments = async (path, send) => { if (/\/chain\/payouts/.test(path)) throw new Error('down'); return send(); };
  const lost = await p.payout(6n * USD);
  assert.equal(lost.status, 503);
  assert.equal(await p.games(), 14n * USD);
  assert.deepEqual(await p.seen(), { balance: 14n * USD, reserved: 6n * USD, games: 14n * USD }, 'the money on its way is shown as reserved');
  f.cut.payments = undefined;
  await f.cash.resolve(); assert.equal(await p.games(), 14n * USD, 'too early: the request may still be on its way');
  f.clock.offset += 91_000; await f.cash.resolve();
  assert.equal(await p.games(), 20n * USD);
  await f.audit();
});

test('a withdrawal to a wallet the casino does not know needs the code of a letter for that very wallet, and no money moves before it', async () => {
  const letters: { email: string; code: string; money?: boolean }[] = [], mail = { down: false };
  const codes = new AuthCodes(accounts.schema, accounts.ready, async letter => { if (mail.down) throw new Error('outage'); letters.push(letter); });
  open.push(() => codes.close()); await codes.ready;
  const f = await fixture(undefined, payments => new PayoutConfirmation(payments, codes)), p = await f.player(20n * USD), thief = await f.player(20n * USD);
  const OTHER = '0x' + '77'.repeat(20), id = randomUUID();
  const body = (id: string, address: string, letter: object = {}) => ({ id, network: 'base-sepolia', token: 'USDC', address, amountUnits: String(5n * USD), ...letter });
  const ask = (who: typeof p, body: object) => who.call('/api/crypto-wallet/chain/payouts', body);
  const letter = (who: typeof p, id: string, address: string, more: object = {}) => who.call('/api/crypto-wallet/chain/payouts/letter', { id, network: 'base-sepolia', address, ...more });
  const untouched = async () => assert.deepEqual([await p.games(), await p.transfers()], [20n * USD, []]);

  const first = await ask(p, body(id, PLAYER_WALLET));
  assert.deepEqual([first.status, first.body.code], [403, 'confirm_address'], JSON.stringify(first.body));
  await untouched();
  // A wrong address is refused before a letter leaves, and a letter that did not leave says so.
  assert.equal((await letter(p, id, '0x123')).status, 400);
  assert.equal((await letter(p, id, PLAYER_WALLET, { amountUnits: '1' })).status, 400);
  mail.down = true;
  const lost = await letter(p, id, PLAYER_WALLET);
  assert.deepEqual([lost.status, lost.body.code, letters.length], [503, 'mail_failed', 0]);
  mail.down = false;
  const sent = await letter(p, id, PLAYER_WALLET);
  assert.deepEqual([sent.status, sent.body.known, letters.length, letters[0].money], [200, false, 1, true]);
  assert.ok(sent.body.retryIn > 0 && sent.body.retryIn <= 60);
  const { challenge } = sent.body, { code } = letters[0], wrong = code === '000000' ? '000001' : '000000';
  // Another code, another wallet, another player: refused each time, and nothing has left the games.
  for (const [who, request] of [[p, body(id, PLAYER_WALLET, { challenge, code: wrong })], [p, body(id, OTHER, { challenge, code })], [p, body(id, PLAYER_WALLET, { code })],
    [thief, body(randomUUID(), PLAYER_WALLET, { challenge, code })]] as const) {
    const refused = await ask(who, request);
    assert.deepEqual([refused.status, refused.body.code], [400, 'signup_code_invalid'], JSON.stringify(refused.body));
  }
  await untouched();
  // The payment service does not answer: the code is not used up.
  f.cut.payments = async (path, send) => { if (path.endsWith('/address/confirm')) throw new Error('down'); return send(); };
  assert.equal((await ask(p, body(id, PLAYER_WALLET, { challenge, code }))).status, 503);
  f.cut.payments = undefined;
  await untouched();
  const made = await ask(p, body(id, PLAYER_WALLET, { challenge, code }));
  assert.deepEqual([made.status, made.body.id], [200, id], JSON.stringify(made.body));
  assert.equal(await p.games(), 15n * USD);
  // The same request again is its payout; the wallet is known from now on, on every network of its kind, for this player only.
  assert.equal((await ask(p, body(id, PLAYER_WALLET))).body.id, id);
  assert.deepEqual((await letter(p, randomUUID(), PLAYER_WALLET)).body, { known: true });
  await f.move();
  const next = await ask(p, body(randomUUID(), PLAYER_WALLET));
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.equal((await ask(p, body(randomUUID(), OTHER))).body.code, 'confirm_address');
  assert.equal((await ask(thief, body(randomUUID(), PLAYER_WALLET))).body.code, 'confirm_address');
  assert.equal(letters.length, 1);
  await f.audit();
});

test('without the mail service a production server refuses a withdrawal to an unknown wallet, and pays to a known one', async () => {
  const f = await fixture(undefined, payments => new PayoutConfirmation(payments, undefined, false)), p = await f.player(20n * USD);
  const refused = await p.payout(5n * USD);
  assert.deepEqual([refused.status, refused.body.code, await p.games()], [503, 'mail_unavailable', 20n * USD]);
  await f.payouts.confirmAddress(p.id, { network: 'base-sepolia', address: PLAYER_WALLET });
  assert.equal((await p.payout(5n * USD)).status, 200);
});

test('a lost answer: the payout that was made is found, also after the void was lost too', async () => {
  const f = await fixture(), p = await f.player(30n * USD);
  // Only the answer of the request is lost: the void finds the payout, and the player gets it as if nothing happened.
  let cuts = 1;
  f.cut.payments = async (path, send) => { const answer = await send(); if (/\/chain\/payouts/.test(path) && cuts-- > 0) throw new Error('answer lost'); return answer; };
  const first = await p.payout(10n * USD);
  assert.equal(first.status, 200); assert.equal(first.body.state, 'checking'); assert.equal(first.body.fundUnits, undefined);
  assert.equal(await p.games(), 20n * USD); assert.deepEqual(await p.cashier(), { available: 0n, reserved: 10n * USD });
  // Both answers are lost, then the browser sends the same request again.
  await f.outbox.flush(); cuts = 2; const id = randomUUID();
  assert.equal((await p.payout(5n * USD, id)).status, 503);
  await f.outbox.flush();
  assert.deepEqual(await p.seen(), { balance: 15n * USD, reserved: 15n * USD, games: 15n * USD }, 'the payout already in the cashier is not counted twice');
  const repeated = await p.payout(5n * USD, id);
  assert.equal(repeated.status, 200); assert.equal(repeated.body.id, id);
  assert.equal(await p.games(), 15n * USD);
  assert.equal((await p.payout(6n * USD, id)).status, 409, 'another request with a used number');
  // Both answers are lost and nobody asks again: the background check closes the transfer.
  cuts = 2;
  assert.equal((await p.payout(4n * USD)).status, 503);
  assert.equal(await p.games(), 11n * USD);
  f.clock.offset += 91_000; await f.cash.resolve();
  assert.deepEqual((await p.transfers()).map(r => [r.cents, r.state]).sort(), [[1000, 'done'], [400, 'done'], [500, 'done']]);
  assert.equal(await p.games(), 11n * USD); assert.deepEqual(await p.cashier(), { available: 0n, reserved: 19n * USD });
  // An odd answer of the service is not taken for an end of the request.
  f.cut.payments = async (path, send) => /\/chain\/payouts/.test(path) ? new Response('{"ok":true}', { status: 200 }) : send();
  assert.equal((await p.payout(1n * USD)).status, 503);
  f.cut.payments = async (path, send) => /\/chain\/payouts/.test(path) ? new Response('{"error":"Нужна сервисная подпись."}', { status: 401 }) : send();
  assert.equal((await p.payout(1n * USD)).status, 503, 'a refused signature says nothing about the request');
  f.cut.payments = undefined; f.clock.offset += 91_000; await f.cash.resolve();
  assert.equal(await p.games(), 11n * USD);
  await f.audit();
});

test('«Не отправлять заявку» returns the money of a lost request, or answers with the payout it made', async () => {
  const f = await fixture(), p = await f.player(10n * USD), lost = randomUUID();
  f.cut.payments = async (path, send) => { if (/\/chain\/payouts/.test(path)) throw new Error('down'); return send(); };
  assert.equal((await p.payout(10n * USD, lost)).status, 503); assert.equal(await p.games(), 0n);
  f.cut.payments = undefined;
  const other = await f.player(USD);
  assert.equal((await other.call(`/api/crypto-wallet/chain/payouts/${lost}/void`, {})).status, 409, 'another player cannot end it');
  assert.equal((await other.payout(USD, lost)).status, 409);
  assert.deepEqual((await p.call(`/api/crypto-wallet/chain/payouts/${lost}/void`, {})).body, { voided: true, payout: null });
  assert.equal(await p.games(), 10n * USD);
  assert.deepEqual((await p.call(`/api/crypto-wallet/chain/payouts/${lost}/void`, {})).body, { voided: true, payout: null });
  assert.equal(await p.games(), 10n * USD);
  const made = await p.payout(3n * USD), answer = await p.call(`/api/crypto-wallet/chain/payouts/${made.body.id}/void`, {});
  assert.deepEqual(answer.body, { voided: false, payout: made.body });
  assert.equal(await p.games(), 7n * USD);
  await f.audit();
});

test('requests at the same moment: one number makes one payout, two numbers never spend the same money', async () => {
  const f = await fixture(), p = await f.player(10n * USD), id = randomUUID();
  const same = await Promise.all(Array.from({ length: 4 }, () => p.payout(4n * USD, id)));
  assert.ok(same.every(r => r.status === 200 && r.body.id === id), JSON.stringify(same));
  assert.equal(await p.games(), 6n * USD); assert.deepEqual(await p.cashier(), { available: 0n, reserved: 4n * USD });
  await f.outbox.flush();
  const two = await Promise.all([p.payout(5n * USD), p.payout(5n * USD)]);
  // The loser hears that the money is not enough, or that the balance is being updated.
  assert.equal(two.filter(r => r.status === 200).length, 1, JSON.stringify(two));
  assert.equal(await p.games(), USD);
  // Bets, a new deposit on its way and the worker, all at once: the sum is what the answers say.
  await p.deposit(3n * USD);
  const [bets] = await Promise.all([Promise.all([p.bet(10), p.bet(10), p.bet(10)]), f.move(), f.move()]);
  await f.retry();
  const results = bets.map(bet => bet.status === 200 ? BigInt(bet.body.session.returnedUnits) - 10n : 0n);
  assert.ok(bets.some(bet => bet.status === 200), JSON.stringify(bets));
  assert.equal(await p.games(), 4n * USD + results.reduce((sum, won) => sum + won, 0n) * CENT);
  assert.deepEqual(await p.cashier(), { available: 0n, reserved: 9n * USD });
  await f.audit();
});

test('a request made before the first deposit reached the games is repeated after it: no money is taken twice', async () => {
  const f = await fixture(), p = await f.player(), id = randomUUID();
  await p.deposit(10n * USD); await f.outbox.flush();
  const first = await p.payout(4n * USD, id);
  assert.equal(first.status, 200); assert.equal(first.body.fundUnits, undefined); assert.deepEqual(await p.transfers(), []);
  await f.move();
  assert.equal(await p.games(), 6n * USD);
  const again = await p.payout(4n * USD, id);
  assert.equal(again.status, 200); assert.equal(again.body.id, id);
  assert.equal(await p.games(), 6n * USD, 'what this payout did not take from the games is back');
  assert.deepEqual(await p.cashier(), { available: 0n, reserved: 4n * USD });
  assert.deepEqual((await p.transfers()).map(r => [r.cents, r.state]), [[0, 'done']]);
  await f.audit();
});

test('parts of a cent stay in the cashier and are never lost', async () => {
  const f = await fixture(), p = await f.player(10_123_456n);
  assert.equal(await p.games(), 1012n * CENT); assert.deepEqual(await p.cashier(), { available: 3456n, reserved: 0n });
  assert.deepEqual(await p.seen(), { balance: 1012n * CENT, reserved: 0n, games: 1012n * CENT });
  const made = await p.payout(5_005_000n);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal(await p.games(), 1012n * CENT - 501n * CENT);
  assert.deepEqual(await p.cashier(), { available: 3456n + 5000n, reserved: 5_005_000n });
  await p.deposit(USD + 2000n); await f.move();
  assert.deepEqual(await p.cashier(), { available: 456n, reserved: 5_005_000n });
  assert.equal(await p.games(), (1012n - 501n + 100n + 1n) * CENT);
  // The money of an unfinished move is in the cashier at that moment: the payout asks the games first and takes only the rest here.
  await p.deposit(2n * USD); await f.outbox.flush();
  assert.equal((await p.payout(7_121_000n)).status, 200);
  assert.equal(await p.games(), 0n);
  assert.deepEqual(await p.cashier(), { available: 456n + 2n * USD - 1_001_000n, reserved: 5_005_000n + 7_121_000n });
  await f.audit();
});

test('a payout takes the money of the games first: what the cashier holds may move into the games meanwhile', async () => {
  const f = await fixture(), p = await f.player(10n * USD);
  await p.deposit(5n * USD); await f.outbox.flush();
  assert.deepEqual([await p.games(), await p.cashier()], [10n * USD, { available: 5n * USD, reserved: 0n }]);
  f.cut.payments = async (path, send) => { if (path.endsWith('/chain/payouts')) await f.ledger.moveToGames(() => true); return send(); };
  assert.equal((await p.payout(4n * USD)).status, 200);
  f.cut.payments = undefined; await f.retry();
  assert.deepEqual(await p.seen(), { balance: 11n * USD, reserved: 4n * USD, games: 11n * USD });
  // More than the games have: the cashier adds what it holds.
  await p.deposit(5n * USD); await f.outbox.flush();
  assert.equal((await p.payout(15n * USD)).status, 200);
  assert.deepEqual([await p.games(), await p.cashier()], [0n, { available: USD, reserved: 19n * USD }]);
  await f.outbox.flush();
  assert.equal((await p.payout(2n * USD)).status, 409);
  await f.audit();
});

test('a page that still shows the other balance cannot stake, and nobody else learns which balance an account uses', async () => {
  const f = await fixture(), p = await f.player(5n * USD), q = await f.player();
  const stale = await p.bet(10, randomUUID(), '/api/demo-wallet/expansion');
  assert.equal(stale.status, 409); assert.equal(stale.body.error, MONEY_CHANGED);
  assert.equal((await p.call('/api/demo-wallet/flight')).status, 409);
  const balance = await p.call('/api/demo-wallet');
  assert.deepEqual([balance.status, balance.body.error], [409, MONEY_CHANGED], 'the page hears it on the balance itself and turns');
  assert.equal((await p.call('/api/cash-wallet')).body.balance, 5);
  assert.equal(await p.games(), 5n * USD);
  const early = await q.bet(10, randomUUID(), '/api/cash-wallet/expansion');
  assert.equal(early.status, 409); assert.equal(early.body.error, MONEY_CHANGED);
  assert.equal((await q.call('/api/cash-wallet')).body.error, MONEY_CHANGED);
  assert.equal((await q.call('/api/demo-wallet')).status, 200);
  // Another account in the header: the wallet routes answer as they always did.
  for (const path of ['/api/cash-wallet/expansion', '/api/demo-wallet/expansion', '/api/cash-wallet/flag-tote']) {
    const foreign = await q.call(path, { action: 'start', id: randomUUID() }, { [WALLET_ACCOUNT_HEADER]: p.id });
    assert.equal(foreign.status, 401, path);
  }
  assert.equal((await fetch(f.base + '/api/cash-wallet', { headers: { [WALLET_ACCOUNT_HEADER]: p.id } })).status, 401);
  // The test balance of the second player works as before.
  await accounts.wallet.operate(q.id, { id: randomUUID(), kind: 'deposit', amount: 5 });
  assert.equal((await q.bet(10, randomUUID(), '/api/demo-wallet/expansion')).status, 200);
  assert.equal((await p.call('/api/demo-wallet/club-fine')).status, 200, 'the club fine is not a game');
});

test('a stake with the money of the cashier gives experience and moves the belt; the fine is paid from the balance the page shows', async () => {
  const f = await fixture(), p = await f.player();
  const history = async (db: typeof f.db, count: number) => { for (let i = 0; i < count; i++) {
    const id = randomUUID(); await db.prepare("INSERT INTO demo_casino_sessions VALUES(?,?,?,'settled','{}',0)").run(p.id, id, DRAGON_PATH_GAME);
    await recordDemoUnits(db, p.id, id, 'bet', -10, 5000, DRAGON_PATH_GAME, 'Ставка'); } };
  await accounts.wallet.operate(p.id, { id: randomUUID(), kind: 'deposit', amount: 70 }); await history(accounts.progression.db, 2);
  const belt = async () => (await p.call(DRAGON_PATH_BELT_PATH)).body.completedRounds; assert.equal(await belt(), 2);
  await p.deposit(50n * USD); await f.move();
  await history(f.cashDb, 3); assert.equal(await belt(), 5, 'the belt goes on');

  const before = Number((await p.call('/api/progression')).body.xp), bet = await p.bet(38); assert.equal(bet.status, 200, JSON.stringify(bet.body));
  assert.equal(Number((await p.call('/api/progression')).body.xp) - before, 38);

  const mark = async () => (await accounts.clubSanctions.recordViolation(p.id, { id: randomUUID(), reason: 'spam' })).outcome.sanction, sanction = await mark();
  const request = { id: randomUUID(), sanctionId: sanction.id, revision: sanction.revision, amountCents: sanction.amountCents }, money = await p.games();
  for (const path of ['/api/demo-wallet/club-fine', '/api/cash-wallet/club-fine']) assert.equal((await p.call(path)).body.sanction.id, sanction.id, 'read at either address');
  const wrong = await p.call('/api/demo-wallet/club-fine', request); assert.equal(wrong.status, 409); assert.match(wrong.body.error, /Штраф не оплачен/);
  assert.equal(await p.games(), money);
  const paid = await p.call('/api/cash-wallet/club-fine', request); assert.deepEqual([paid.status, paid.body.status, paid.body.sanction], [200, 'paid', null]);
  assert.equal(await p.games(), money - BigInt(sanction.amountCents) * CENT); assert.equal(await demoBalanceUnits(accounts.progression.db, p.id), 7000);

  // A player of the test balance pays from it, and cannot reach the other one.
  const q = await f.player(); await accounts.wallet.operate(q.id, { id: randomUUID(), kind: 'deposit', amount: 70 });
  const other = (await accounts.clubSanctions.recordViolation(q.id, { id: randomUUID(), reason: 'spam' })).outcome.sanction;
  const fine = { id: randomUUID(), sanctionId: other.id, revision: other.revision, amountCents: other.amountCents };
  assert.equal((await q.call('/api/cash-wallet/club-fine', fine)).status, 409);
  assert.equal((await q.call('/api/demo-wallet/club-fine', fine)).body.status, 'paid'); assert.equal(await demoBalanceUnits(accounts.progression.db, q.id), 7000 - other.amountCents);
});

test('a free spin is paid to the balance the games of the player use, and the player can withdraw the win', async () => {
  const f = await fixture(), p = await f.player(50n * USD), q = await f.player();
  const spin = async (who: typeof p, count = 1) => {
    const grantId = randomUUID(), db = accounts.progression.db;
    await db.prepare(`INSERT INTO progression_rewards(id,account_id,location_id,milestone_id,policy_version,type,level,game_id,count,remaining,nominal_units,currency,rules_version,created_at,pool_id)
      VALUES(?,?,?,?,'promo-v1','free_spins',1,'',?,?,'100000',?,1,?,'royal-slots-v1')`).run(grantId, who.id, accounts.progression.locationId, 'test:' + grantId, count, count, accounts.progression.environment, Date.now());
    return who.call('/api/progression/spins', { id: randomUUID(), grantId, gameId: 'royal-coins' });
  };
  const won = await spin(p); assert.equal(won.status, 200, JSON.stringify(won.body));
  assert.deepEqual([won.body.money, won.body.wallet.balance, won.body.payoutUnits], ['cash', 51.2, '1200000']);
  assert.equal(await p.games(), 51_200_000n); assert.equal((await accounts.wallet.snapshot(p.id)).balance, 0);
  const test = await spin(q); assert.deepEqual([test.status, test.body.money], [200, 'play']); assert.equal(await q.games(), 0n);
  // The win is money of the player: it leaves with a withdrawal, and both ledgers still agree.
  assert.equal((await p.payout(51_200_000n)).status, 200); assert.equal(await p.games(), 0n);
  await f.audit();
});

test('test money cannot reach the cash balance, and what still needs the test balance says so', async () => {
  const f = await fixture(), p = await f.player(5n * USD), q = await f.player();
  for (const path of ['/api/promo/redeem', '/api/promo/chest']) assert.equal((await p.call(path, {})).status, 200, path);
  for (const path of ['/api/nowpayments-sandbox/deposits', '/api/casinoapipro/sessions']) {
    const refused = await p.call(path, {});
    assert.deepEqual([refused.status, refused.body.error], [409, PLAY_ONLY], path);
    assert.equal((await q.call(path, {})).status, 200, path);
  }
  const tote = await p.call('/api/cash-wallet/flag-tote');
  assert.deepEqual([tote.status, tote.body.error], [409, PLAY_ONLY]);
  assert.equal((await p.call('/api/cash-wallet/operations', { id: randomUUID(), kind: 'deposit', amount: 50 })).status, 410);
  await accounts.wallet.operate(p.id, { id: randomUUID(), kind: 'deposit', amount: 50 });
  assert.equal(await p.games(), 5n * USD);
  // Nor can the browser name money of the games for a payout.
  for (const who of [p, q]) {
    const forged = await who.call('/api/crypto-wallet/chain/payouts', { id: randomUUID(), network: 'base-sepolia', token: 'USDC', address: PLAYER_WALLET, amountUnits: '5000000', fundUnits: '5000000' });
    assert.equal(forged.status, 400);
  }
  assert.equal((await q.payout(5n * USD)).status, 409, 'a player without a deposit has nothing to withdraw');
  await assert.rejects(f.client.chainPayout(q.id, { id: randomUUID(), network: 'base-sepolia', token: 'USDC', address: PLAYER_WALLET, amountUnits: '5000000', fundUnits: '5000000' }), { status: 409 });
  for (const fund of [4_999_999n, 5_010_000n, -10_000n]) {
    await assert.rejects(f.payouts.create(q.id, { id: randomUUID(), network: 'base-sepolia', token: 'USDC', address: PLAYER_WALLET, amountUnits: '5000000' }, fund), { status: 400 }, String(fund));
  }
  await f.audit();
});

test('a stake the test balance took is never taken again from the money of the cashier', async () => {
  const f = await fixture(), p = await f.player(), id = randomUUID();
  await accounts.wallet.operate(p.id, { id: randomUUID(), kind: 'deposit', amount: 70 });
  const tested = await p.bet(10, id, '/api/demo-wallet/expansion');
  assert.equal(tested.status, 200, JSON.stringify(tested.body));
  const left = await demoBalanceUnits(accounts.progression.db, p.id);
  await p.deposit(5n * USD); await f.move();
  // Its answer was lost, the first deposit arrived, and the page sends the same number again.
  assert.deepEqual(await p.bet(10, id), { status: 409, body: { error: OTHER_BALANCE } });
  assert.equal(await p.games(), 5n * USD); assert.equal(await demoBalanceUnits(accounts.progression.db, p.id), left);
  assert.equal((await p.bet(10)).status, 200);
});

test('a stopped account places no new stakes, an accepted stake is still answered', async () => {
  const f = await fixture(), p = await f.player(5n * USD), id = randomUUID();
  const first = await p.bet(20, id); assert.equal(first.status, 200);
  const db = accounts.progression.db;
  await db.prepare('INSERT INTO finance_player_controls(player_id,blocked,reason,actor_id,updated_at) VALUES(?,TRUE,?,?,?)').run(p.id, 'Проверка', p.id, Date.now());
  const before = await p.games(), refused = await p.bet(20);
  assert.equal(refused.status, 403); assert.match(refused.body.error, /приостановлены/);
  const repeated = await p.bet(20, id);
  assert.equal(repeated.status, 200); assert.equal(repeated.body.session.id, first.body.session.id);
  assert.equal(await p.games(), before);
  assert.equal((await p.call('/api/cash-wallet')).status, 200);
});

test('the limits of stakes use the bank of the owner and today\'s result of the cash games only', async () => {
  const f = await fixture(), p = await f.player(50n * USD);
  const limit = async (path: string) => (await (await fetch(f.base + path)).json() as any).games[THUNDER_GAME];
  assert.deepEqual([await limit('/api/risk/limits'), await limit('/api/risk/cash-limits')], [38, 38]);
  const over = await p.bet(39);
  assert.equal(over.status, 409); assert.equal(over.body.maxStakeUnits, 38);
  // The router takes any case and a slash at the end for the same address, and so does the limit.
  for (const path of ['/api/cash-wallet/Expansion', '/api/cash-wallet/expansion/', '/API/Cash-Wallet/expansion', '/api/cash-wallet/expansion//', '/api/cash-wallet/eXpansion/?x=1']) {
    const before = await p.games(), answer = await p.bet(39, randomUUID(), path);
    assert.notEqual(answer.status, 200, path); assert.equal(await p.games(), before, path);
  }
  // The casino lost 3 500 USD of cash today: the brake holds for cash stakes, test stakes are as before.
  const cash = await demoBalanceUnits(f.cashDb, p.id);
  await recordDemoUnits(f.cashDb, p.id, randomUUID(), 'win', 350_000, cash, THUNDER_GAME);
  // The state is read again every few seconds.
  for (let i = 0; i < 80 && await limit('/api/risk/cash-limits') === 38; i++) await new Promise(resolve => setTimeout(resolve, 100));
  const settled = await limit('/api/risk/cash-limits');
  assert.ok(settled < 38, 'the cash limit follows the loss');
  assert.equal(await limit('/api/risk/limits'), 38);
  assert.equal((await p.bet(38)).status, 409);
  // Money of the cashier that comes and goes is no result of the games.
  assert.equal((await p.payout(40n * USD)).status, 200);
  const bank = new RiskStore(accounts.progression.db), risk = new RiskStore(f.cashDb, f.cash.ready, undefined, bank);
  await Promise.all([bank.ready, risk.ready]);
  assert.equal(await risk.todayNet(0), -350_000);
});

test('money under review, accounts outside the trial list and less than a cent stay in the cashier', async () => {
  const f = await fixture(), held = await f.player(), outside = await f.player(), small = await f.player();
  await held.deposit(5n * USD); await outside.deposit(5n * USD); await small.deposit(9_999n);
  await f.db.prepare('INSERT INTO crypto_wallet_holds(account_id,operation_id,reason,created_at) VALUES(?,?,?,?)').run(held.id, randomUUID(), 'test', Date.now());
  assert.equal(await f.ledger.moveToGames(id => id !== outside.id), 0);
  await f.outbox.flush();
  for (const p of [held, outside]) assert.deepEqual([await p.games(), (await p.cashier()).available], [0n, 5n * USD]);
  assert.equal((await small.cashier()).available, 9_999n);
  assert.equal((await outside.seen()).games, -1n, 'their cashier looks as before');
  // The review begins after the worker chose this player and before it moves the money.
  const late = await f.player(); await late.deposit(5n * USD);
  const real = f.db.transaction;
  f.db.transaction = (async (run: never, options: never) => {
    f.db.transaction = real;
    await f.db.prepare('INSERT INTO crypto_wallet_holds(account_id,operation_id,reason,created_at) VALUES(?,?,?,?)').run(late.id, randomUUID(), 'test', Date.now());
    return real.call(f.db, run, options);
  }) as typeof real;
  assert.equal(await f.ledger.moveToGames(id => id === late.id), 0);
  assert.equal(f.db.transaction, real, 'the review did begin in between');
  assert.equal((await late.cashier()).available, 5n * USD);
});

test('the balance survives a restart of the game server, and a transfer left open is finished after it', async () => {
  const f = await fixture(), p = await f.player(9n * USD);
  f.cut.payments = async (path, send) => { if (/\/chain\/payouts/.test(path)) throw new Error('down'); return send(); };
  assert.equal((await p.payout(2n * USD)).status, 503);
  f.cut.payments = undefined;
  const next = new CashGames(f.client, { db: f.cashDb, now: () => Date.now() + 91_000 });
  await next.ready;
  assert.equal(next.active(p.id), true); assert.equal(next.active(randomUUID()), false); assert.equal(next.active(undefined), false);
  await next.resolve();
  assert.equal(await p.games(), 9n * USD);
});

test('settings: both switches are off by default and refuse a half configured start', () => {
  assert.equal(cashGamesEnabled({}), false);
  assert.equal(cashGamesEnabled({ CASH_GAMES_ENABLED: 'true', PAYMENTS_SERVICE_URL: 'http://payments:2570/' }), true);
  assert.throws(() => cashGamesEnabled({ CASH_GAMES_ENABLED: 'true' }), /PAYMENTS_SERVICE_URL/);
  assert.throws(() => cashGamesEnabled({ CASH_GAMES_ENABLED: 'yes' }));
  const network = { id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: factory.address, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD' }], depositRisk: { mode: 'testnet-skip', holdScore: 71 }, dailyRequestBudget: { primary: 1000, secondary: 1000 } };
  const env = { CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/gateway.json', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_PRIMARY: 'https://a.example/k', CHAIN_GATEWAY_RPC_BASE_SEPOLIA_SECONDARY: 'https://b.example/k' };
  const read = (extra: Record<string, string>) => chainGatewayConfig({ ...env, ...extra }, () => JSON.stringify({ networks: [network] }));
  assert.equal(read({}).games, false);
  assert.throws(() => read({ CHAIN_GATEWAY_GAMES_ENABLED: 'true' }), /needs a network with payouts/);
  assert.throws(() => read({ CHAIN_GATEWAY_GAMES_ENABLED: '1' }), /Invalid CHAIN_GATEWAY_GAMES_ENABLED/);
  assert.throws(() => chainGatewayConfig({ CHAIN_GATEWAY_GAMES_ENABLED: 'maybe' }), /Invalid CHAIN_GATEWAY_GAMES_ENABLED/);
});

test('events between the cashier and the games carry whole cents in one direction only', () => {
  const event = (kind: PaymentEvent['kind'], available: string, reserved = '0') => ({ event_id: 'c'.repeat(64), user_id: randomUUID(), payment_id: randomUUID(), kind, currency: 'USDT', scale: 6,
    deposit_amount: '0', available_delta_units: available, reserved_delta_units: reserved, created_at: 1 });
  assert.equal(validPaymentEvent(event('to-games', '-10000')), true); assert.equal(validPaymentEvent(event('from-games', '10000')), true);
  for (const [kind, available, reserved] of [['to-games', '10000', '0'], ['to-games', '-9999', '0'], ['to-games', '0', '0'], ['to-games', '-10000', '10000'], ['from-games', '-10000', '0'],
    ['from-games', '15000', '0'], ['from-games', '10000', '-10000']] as const) assert.equal(validPaymentEvent(event(kind, available, reserved)), false, kind + available + reserved);
});

test('the worker moves and delivers; without the switch nothing moves; a failed move does not stop the delivery', async () => {
  const run = async (games: ((id: string) => boolean) | undefined, fails = false) => {
    const calls: string[] = [];
    const stop = startPaymentWorkers({ moveToGames: async () => { calls.push('move'); if (fails) throw new Error('move failed'); return 0; } },
      { flush: async () => { calls.push('flush'); } }, games);
    await new Promise(resolve => setTimeout(resolve, 1200)); await stop();
    return calls;
  };
  const [on, off, failed] = await Promise.all([run(() => true), run(undefined), run(() => true, true)]);
  assert.deepEqual(on, ['move', 'flush']); assert.deepEqual(off, ['flush']); assert.deepEqual(failed, ['move', 'flush']);
});

/** Every ledger entry of the player as [kind, units]. */
const entries = async (f: Awaited<ReturnType<typeof fixture>>, p: { id: string }) => (await f.db.prepare('SELECT entry_key,available_delta FROM crypto_ledger WHERE account_id=? ORDER BY id').all(p.id))
  .map(r => [String(r.entry_key).split(':')[0], BigInt(r.available_delta)]);
const history = async (p: { call: (path: string) => Promise<{ body: any }> }) => (await p.call('/api/cash-wallet')).body.entries.map((e: any) => [e.source, e.amount]);

test('the debit of the owner takes the money from the games first and the rest from the cashier, once, also for a stopped player', async () => {
  const f = await fixture(), p = await f.player(25n * USD);
  const bet = await p.bet(30); assert.equal(bet.status, 200, JSON.stringify(bet.body));
  const before = await p.games(), won = (await f.cash.totals()).wonUnits;
  // This part is still in the cashier; parts of a cent always are.
  await p.deposit(5_003_456n); await f.outbox.flush();
  assert.equal((await f.debit(p, 0n, randomUUID(), 'block')).status, 200);
  const id = randomUUID(), made = await f.debit(p, before + 2_001_000n, id);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.deepEqual([await p.games(), await p.cashier()], [0n, { available: 3_002_456n, reserved: 0n }]);
  assert.deepEqual((await entries(f, p)).slice(-2), [['from-games', before], ['adjustment', -(before + 2_001_000n)]]);
  assert.deepEqual((await history(p))[0], ['cashier-debit', -Number(before / CENT) / 100], 'the player sees it in the history');
  assert.equal((await f.cash.totals()).wonUnits, won, 'a debit is not a loss in the games');
  // The same command again changes nothing.
  assert.deepEqual((await f.debit(p, before + 2_001_000n, id)).body, { ok: true, replayed: true });
  assert.equal((await f.debit(p, USD, id)).status, 409);
  await f.move();
  assert.deepEqual([await p.games(), await p.cashier()], [3n * USD, { available: 2456n, reserved: 0n }], 'the rest of the cashier moves into the games as before');
  // Less than a cent of the debit: the games give a whole cent, what is left of it stays in the cashier.
  assert.equal((await f.debit(p, 1_005_000n)).status, 200);
  assert.deepEqual([await p.games(), await p.cashier()], [3n * USD - 101n * CENT, { available: 2456n + 5000n, reserved: 0n }]);
  // Everything to the last unit.
  await f.outbox.flush(); const left = await p.games() + 7456n;
  assert.equal((await f.debit(p, left)).status, 200);
  assert.deepEqual([await p.games(), await p.cashier()], [0n, { available: 0n, reserved: 0n }]);
  const report = (await f.admin('report', { source: 'payments', filters: { kind: 'adjustment', playerIds: [p.id] } })).body;
  assert.equal(report.totals.count, 3); assert.equal(report.totals.adjustments, String(-(before + 2_001_000n + 1_005_000n + left)));
  assert.deepEqual(report.wallets[p.id], { available: '0', reserved: '0', games: '0' });
  assert.equal((await p.bet(10)).status, 403, 'the player is still stopped');
  // Only the debit works without NOWPayments and without a casino wallet. A credit is covered by the money there, so it says what is missing.
  f.ledger.reserve = undefined; const credit = await f.debit(p, -USD); assert.deepEqual([credit.status, credit.body.error], [503, 'Криптовалютные платежи пока не подключены.']);
  await f.outbox.flush(); await f.audit();
});

test('a debit of more than the player has is refused with what is left, and nothing moves', async () => {
  const f = await fixture(), p = await f.player(20n * USD);
  assert.equal((await p.payout(6n * USD)).status, 200); await f.outbox.flush();
  const id = randomUUID(), refused = await f.debit(p, 14n * USD + 1n, id);
  assert.equal(refused.status, 409); assert.equal(refused.body.rejectedCommandId, id);
  assert.equal(refused.body.error, 'Недостаточно денег для списания: у игрока доступно 14,00 USDT. Ещё 6,00 USDT в заявках на вывод: отклони неотправленную заявку, и деньги вернутся на его баланс.');
  assert.equal(await p.games(), 14n * USD);
  assert.deepEqual((await history(p))[0], ['cashier', -6], 'the player sees no debit that did not happen');
  // The number is over for good: also a late request with it debits nothing.
  const op = { id, actorId: f.owner, playerId: p.id, deltaUnits: '-1000000', reason: 'Пополнение пропало из сети' };
  await assert.rejects(f.client.admin('adjust', f.owner, op), /Это списание отменено/);
  // A player without money in the games is refused by the payment service with the same words.
  const poor = await f.player(); await poor.deposit(1_500_001n); await f.outbox.flush();
  assert.match((await f.debit(poor, 2n * USD)).body.error, /^Недостаточно денег для списания: у игрока доступно 1,500001 USDT\.$/);
  assert.equal((await f.debit(poor, 1_500_001n)).status, 200); assert.deepEqual(await poor.cashier(), { available: 0n, reserved: 0n });
  assert.equal((await f.debit(await f.player(), USD)).status, 409, 'a player who never deposited');
  // The payment service refuses after the games gave the money: it is back before the refusal is answered.
  process.env.FINANCE_ADMIN_ACCOUNT_IDS = randomUUID();
  const closed = await f.debit(p, 2n * USD);
  process.env.FINANCE_ADMIN_ACCOUNT_IDS = f.owner;
  assert.equal(closed.status, 403); assert.equal(await p.games(), 14n * USD);
  assert.deepEqual((await history(p)).slice(0, 2), [['cashier-debit', 2], ['cashier-debit', -2]]);
  // The gateway is closed for the player: the cashier tells no balance, the payment service still decides.
  await p.deposit(USD); await f.outbox.flush();
  (f.ledger as any).open = false;
  assert.match((await f.debit(p, 16n * USD)).body.error, /доступно 15,00 USDT/); assert.equal(await p.games(), 14n * USD);
  assert.equal((await f.debit(p, 14_500_000n)).status, 200, 'the part in the cashier counts too'); assert.equal(await p.games(), 0n);
  // A player the cashier never saw at all: a clear refusal, not a command that stays open for ever.
  const unknown = await f.debit(await f.player(), USD);
  assert.deepEqual([unknown.status, unknown.body.error], [404, 'Платёжный кошелёк игрока ещё не создан.']); assert.ok(unknown.body.rejectedCommandId);
  (f.ledger as any).open = true;
  await f.outbox.flush(); await f.audit();
});

test('a lost answer never debits twice and never forgets a debit', async () => {
  const f = await fixture(), p = await f.player(50n * USD), path = /\/admin\/adjust$|\/adjustments\//;
  // Only the answer of the debit is lost: the void finds it.
  let cuts = 1;
  const lose = async (url: string, send: () => Promise<Response>) => { const answer = await send(); if (path.test(url) && cuts-- > 0) throw new Error('answer lost'); return answer; };
  f.cut.payments = lose;
  assert.equal((await f.debit(p, 5n * USD)).status, 200); assert.equal(await p.games(), 45n * USD);
  // Both answers are lost, the owner repeats the same command.
  await f.outbox.flush(); cuts = 2; const id = randomUUID(), unsure = await f.debit(p, 5n * USD, id);
  assert.equal(unsure.status, 503); assert.equal(unsure.body.rejectedCommandId, undefined); assert.equal(await p.games(), 40n * USD);
  assert.equal((await f.debit(p, 5n * USD, id)).status, 200); assert.equal(await p.games(), 40n * USD);
  // Both answers are lost and nobody repeats it: the background check finds the debit, and the command is answered later.
  await f.outbox.flush(); cuts = 2; const late = randomUUID();
  assert.equal((await f.debit(p, 5n * USD, late)).status, 503);
  f.clock.offset += 91_000; await f.cash.resolve();
  assert.deepEqual((await p.transfers()).map(r => [r.cents, r.state]), [[500, 'done'], [500, 'done'], [500, 'done']]);
  assert.equal((await f.debit(p, 5n * USD, late)).status, 200); assert.equal(await p.games(), 35n * USD);
  // The request never arrives, the service answers the void: refused, the money is back, the number is over.
  await f.outbox.flush(); f.cut.payments = async (url, send) => { if (/\/admin\/adjust$/.test(url)) throw new Error('down'); return send(); };
  const dropped = await f.debit(p, 5n * USD);
  assert.equal(dropped.status, 409); assert.ok(dropped.body.rejectedCommandId); assert.match(dropped.body.error, /^Это списание не выполнено, деньги остались у игрока/);
  assert.equal(await p.games(), 35n * USD);
  // The service is down for good: the money waits outside both balances, and returns when the void is answered at last.
  f.cut.payments = async (url, send) => { if (path.test(url)) throw new Error('down'); return send(); };
  const open = randomUUID();
  assert.equal((await f.debit(p, 5n * USD, open)).status, 503); assert.equal(await p.games(), 30n * USD);
  f.cut.payments = undefined; await f.cash.resolve(); assert.equal(await p.games(), 30n * USD, 'too early: the request may still be on its way');
  f.clock.offset += 91_000; await f.cash.resolve(); assert.equal(await p.games(), 35n * USD);
  const over = await f.debit(p, 5n * USD, open);
  assert.equal(over.status, 409); assert.equal(over.body.rejectedCommandId, open); assert.equal(await p.games(), 35n * USD);
  await f.outbox.flush(); await f.audit();
});

test('a debit asked before the money reached the games and repeated after it takes nothing more', async () => {
  for (const units of [4n * USD, 7n * USD]) {
    const f = await fixture(), p = await f.player(); await p.deposit(10n * USD); await f.outbox.flush();
    let cuts = 2;
    f.cut.payments = async (url, send) => { const answer = await send(); if (/\/admin\/adjust$|\/adjustments\//.test(url) && cuts-- > 0) throw new Error('answer lost'); return answer; };
    const id = randomUUID();
    assert.equal((await f.debit(p, units, id)).status, 503);
    await f.move(); assert.equal(await p.games(), 10n * USD - units);
    // Four of the six left would be enough for a second debit, seven of three would look like a refusal: both are the debit already made.
    assert.equal((await f.debit(p, units, id)).status, 200);
    assert.deepEqual([await p.games(), await p.cashier()], [10n * USD - units, { available: 0n, reserved: 0n }]);
    await f.audit();
  }
});

test('while money is between the cashier and the games a debit waits and is repeated with the same number', async () => {
  const f = await fixture(), p = await f.player(3n * USD);
  await p.deposit(4n * USD); await f.outbox.flush();
  f.cut.events = async () => { throw new Error('down'); };
  await f.ledger.moveToGames(() => true); await f.outbox.flush();
  const id = randomUUID(), early = await f.debit(p, 6n * USD, id);
  assert.equal(early.status, 503); assert.equal(early.body.rejectedCommandId, undefined); assert.equal(await p.games(), 3n * USD, 'nothing was taken');
  f.cut.events = undefined; await f.retry();
  assert.equal((await f.debit(p, 6n * USD, id)).status, 200); assert.equal(await p.games(), USD);
  await f.audit();
});

test('a player cannot end or reuse a debit by its number from the history', async () => {
  const f = await fixture(), p = await f.player(9n * USD), id = randomUUID();
  f.cut.payments = async (url, send) => { if (/\/admin\/adjust$|\/adjustments\//.test(url)) throw new Error('down'); return send(); };
  assert.equal((await f.debit(p, 9n * USD, id)).status, 503); assert.equal(await p.games(), 0n);
  assert.deepEqual(await p.seen(), { balance: 0n, reserved: 9n * USD, games: 0n }, 'the money on its way is shown as reserved');
  assert.equal((await p.call(`/api/crypto-wallet/chain/payouts/${id}/void`, {})).status, 409);
  assert.equal((await p.payout(9n * USD, id)).status, 409);
  assert.equal(await p.games(), 0n);
  f.cut.payments = undefined;
  assert.equal((await p.call(`/api/crypto-wallet/chain/payouts/${id}/void`, {})).status, 409); assert.equal(await p.games(), 0n);
  assert.equal((await f.debit(p, 9n * USD, id)).status, 200);
  assert.equal((await p.payout(9n * USD, id)).status, 409);
  // The other way round: the number of a payout makes no debit.
  const q = await f.player(9n * USD), made = await q.payout(2n * USD); assert.equal(made.status, 200); await f.outbox.flush();
  assert.equal((await f.debit(q, 2n * USD, made.body.id)).status, 409); assert.equal(await q.games(), 7n * USD);
  await f.outbox.flush(); await f.audit();
});

test('debits and payouts at the same moment never spend the same money', async () => {
  const f = await fixture(), p = await f.player(10n * USD), id = randomUUID();
  const same = await Promise.all([f.debit(p, 4n * USD, id), f.debit(p, 4n * USD, id)]);
  assert.deepEqual(same.map(r => r.status), [200, 200], JSON.stringify(same.map(r => r.body))); assert.equal(await p.games(), 6n * USD);
  await f.outbox.flush();
  const both = await Promise.all([f.debit(p, 6n * USD), f.debit(p, 6n * USD), p.payout(6n * USD)]);
  assert.equal(both.filter(r => r.status === 200).length, 1, JSON.stringify(both.map(r => r.body)));
  assert.equal(await p.games(), 0n);
  await f.outbox.flush(); await f.audit();
});

test('the payment service takes money of the games only for a debit that needs it', async () => {
  const f = await fixture(), p = await f.player(10n * USD);
  const op = (deltaUnits: string, fundUnits: unknown) => f.client.admin('adjust', f.owner, { id: randomUUID(), actorId: f.owner, playerId: p.id, deltaUnits, reason: 'Проверка суммы', fundUnits });
  for (const [delta, fund] of [['-1000000', '0'], ['-1000000', '5'], ['-1000000', '1010000'], ['-1000000', '-10000'], ['-1000000', 10000], ['1000000', '10000'], ['9999', '10000']] as const)
    await assert.rejects(op(delta, fund), (e: any) => e.status === 400, `${delta} ${fund}`);
  assert.deepEqual(await p.cashier(), { available: 0n, reserved: 0n });
  // Another player's number is never an answer.
  const id = randomUUID(); assert.equal((await f.debit(p, USD, id)).status, 200);
  await assert.rejects(f.client.adjustmentVoid((await f.player(USD)).id, id), (e: any) => e.status === 409);
  await f.audit();
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Player = Awaited<ReturnType<Fixture['player']>>;
/** A deposit credited at the safe block, as the scanner records it: final ones are confirmed later, a lost one leaves the chain. */
async function safeDeposit(f: Fixture, p: Player, units: bigint, state: 'provisional' | 'rolled_back' = 'provisional') {
  const tx = '0x' + randomUUID().replaceAll('-', '').padEnd(64, '7'), id = `base-sepolia:${tx}:0`, operation = randomUUID(), now = Date.now(), address = '0x' + 'ad'.repeat(20);
  await f.db.prepare('INSERT INTO accounts VALUES(?) ON CONFLICT DO NOTHING').run(p.id);
  await f.ledger.creditChainDeposit(p.id, operation, id, String(units), { currency: 'usdc' }, async () => {
    await f.db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,operation_id,created_at)
      VALUES (?,'base-sepolia',?,?,'USDC',?,?,0,1000,?,?,?,'credited',?,?)`).run(id, p.id, address, USDC, tx, '0x' + 'b1'.repeat(32), String(units), units, operation, now);
    await f.db.prepare(`INSERT INTO chain_deposit_finality(id,network,account_id,token,contract,address,tx_hash,raw_amount,units,block_number,block_hash,log_index,state,
      next_try_at,created_at,updated_at,rolled_back_at) VALUES (?,'base-sepolia',?,'USDC',?,?,?,?,?,1000,?,0,?,?,?,?,?)`).run(id, p.id, USDC, address, tx, String(units), units,
      '0x' + 'b1'.repeat(32), state, now, now, now, state === 'rolled_back' ? now : null);
  });
  return id;
}
/** Runs something once while the write-off searches the chain for a transfer of a withdrawal, outside the ledger lock. */
async function duringSearch(run: () => Promise<void>, act: () => Promise<{ status: number; body: any }>) {
  const transfers = rpc.transfers; let ran = false;
  (rpc as any).transfers = async (...args: unknown[]) => { if (!ran) { ran = true; await run(); } return (transfers as any)(...args); };
  try { const answer = await act(); assert.ok(ran, 'the chain was searched'); return answer; } finally { (rpc as any).transfers = transfers; }
}
const lose = (f: Fixture, id: string) => f.db.prepare("UPDATE chain_deposit_finality SET state='rolled_back',rolled_back_at=? WHERE id=?").run(Date.now(), id);
/** The result of a round in the games, in units of the cashier. */
async function result(f: Fixture, p: Player, units: bigint) {
  const cents = Number(units / CENT), balance = Number(await demoBalanceUnits(f.cashDb, p.id)) + cents;
  await f.cashDb.transaction(async () => {
    await saveDemoUnits(f.cashDb, p.id, balance);
    await recordDemoUnits(f.cashDb, p.id, randomUUID(), cents < 0 ? 'bet' : 'win', cents, balance, THUNDER_GAME);
  }, { lockKey: 'account:' + p.id });
}
const plan = (f: Fixture, p: Player, depositId: string) => f.admin('chain/deposits/writeoff-plan', { depositId, playerId: p.id });
const writeOff = (f: Fixture, p: Player, depositId: string, mode = 'all', id: string = randomUUID()) =>
  f.admin('chain/deposits/writeoff', { id, depositId, playerId: p.id, mode, reason: 'Перевода в сети нет' });
const review = async (f: Fixture, id: string) => { const row = (await f.db.prepare('SELECT state,taken_units FROM chain_deposit_finality WHERE id=?').get(id))!;
  return [row.state, row.taken_units === null ? null : BigInt(row.taken_units)]; };
const deposits = async (p: Player) => (await p.call('/api/crypto-wallet/chain')).body.deposits;

test('a withdrawal of winnings made with a deposit that never arrived is cancelled: one action takes the deposit and the winnings and closes the review', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD);
  await f.move(); await result(f, p, 75n * USD);
  const asked = await p.payout(100n * USD); assert.equal(asked.status, 200, JSON.stringify(asked.body));
  await f.db.prepare("UPDATE chain_payouts SET state='queued',approval='owner' WHERE id=?").run(asked.body.id);
  const payout = async () => (await p.call('/api/crypto-wallet/chain/payouts')).body.payouts[0];
  assert.equal((await payout()).text, CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT); assert.equal((await deposits(p))[0].state, 'credited');
  // Not lost yet: the owner has nothing to decide.
  await f.outbox.flush(); assert.equal((await plan(f, p, id)).status, 409); assert.equal((await writeOff(f, p, id)).status, 409);
  await lose(f, id);
  assert.equal((await payout()).text, CHAIN_PAYOUT_DEPOSIT_LOST_TEXT); assert.equal((await deposits(p))[0].state, 'lost');
  const seen = await plan(f, p, id); assert.equal(seen.status, 200, JSON.stringify(seen.body));
  assert.deepEqual({ ...seen.body, all: { ...seen.body.all, cancel: seen.body.all.cancel.map((r: any) => [r.id, r.units]) }, deposit: undefined }, { depositId: id, playerId: p.id, token: 'USDC',
    units: String(25n * USD), resultUnits: String(75n * USD), ownUnits: '0', totalUnits: String(100n * USD), gamesUnits: '0', inPayoutsUnits: String(100n * USD), signedUnits: '0',
    otherUnits: '0', all: { takeUnits: String(100n * USD), leftUnits: '0', cancel: [[asked.body.id, String(100n * USD)]] }, deposit: undefined, choice: false });
  const command = randomUUID(), made = await writeOff(f, p, id, 'all', command);
  assert.equal(made.status, 200, JSON.stringify(made.body)); assert.deepEqual(made.body.result, { takenUnits: String(100n * USD), replayed: false });
  assert.deepEqual([await p.games(), await p.cashier(), await review(f, id)], [0n, { available: 0n, reserved: 0n }, ['resolved', 100n * USD]]);
  await f.move(); assert.deepEqual(await p.seen(), { balance: 0n, reserved: 0n, games: 0n });
  const ended = await payout(); assert.deepEqual([ended.state, ended.text, ended.cancellable], ['cancelled', CHAIN_PAYOUT_DEPOSIT_CANCELLED_TEXT, false]);
  const [told] = await deposits(p); assert.deepEqual([told.state, told.units, told.takenUnits], ['written_off', String(25n * USD), String(100n * USD)]); assert.ok(told.writtenOffAt > 0);
  // The same command again changes nothing; a new one has nothing to close.
  assert.deepEqual((await writeOff(f, p, id, 'all', command)).body, { ok: true, replayed: true });
  assert.equal((await writeOff(f, p, id, 'deposit', command)).status, 409); assert.equal((await writeOff(f, p, id)).status, 409);
  const { rows } = (await f.admin('audit', { playerId: p.id })).body; assert.deepEqual([rows[0].action, rows[0].reason], ['chain-deposit-writeoff', `Пополнение ${id}: Перевода в сети нет`]);
  // The player deposits again and plays as before.
  await p.deposit(5n * USD); await f.move(); assert.equal(await p.games(), 5n * USD); assert.equal((await p.bet(10)).status, 200); await f.audit();
});

test('own money of the player stays: the owner chooses between the deposit with its winnings and the deposit alone, and a covered withdrawal goes on', async () => {
  const f = await fixture();
  for (const [mode, left] of [['all', 100n], ['deposit', 150n]] as const) {
    const p = await f.player(100n * USD), id = await safeDeposit(f, p, 25n * USD); await f.move(); await result(f, p, 50n * USD);
    const asked = await p.payout(60n * USD); assert.equal(asked.status, 200); await f.outbox.flush(); await lose(f, id);
    const { body } = await plan(f, p, id);
    assert.deepEqual([body.ownUnits, body.resultUnits, body.totalUnits, body.choice], [String(100n * USD), String(50n * USD), String(175n * USD), true]);
    assert.deepEqual([body.all.takeUnits, body.all.leftUnits, body.deposit.takeUnits, body.deposit.leftUnits], [75n, 100n, 25n, 150n].map(v => String(v * USD)));
    assert.deepEqual([body.all.cancel, body.deposit.cancel], [[], []]);
    assert.equal((await writeOff(f, p, id, mode)).status, 200);
    assert.deepEqual([await p.games() + (await p.cashier()).available, (await p.cashier()).reserved], [(left - 60n) * USD, 60n * USD]);
    assert.equal((await p.call('/api/crypto-wallet/chain/payouts')).body.payouts[0].state, 'checking', 'the withdrawal of own money stays');
  }
  // The withdrawal holds more than his own money: it is cancelled, and what is his comes back to the balance.
  const p = await f.player(100n * USD), id = await safeDeposit(f, p, 25n * USD); await f.move(); await result(f, p, 5n * USD);
  assert.equal((await p.payout(99n * USD)).status, 200); await f.outbox.flush(); await lose(f, id);
  assert.equal((await plan(f, p, id)).body.all.cancel.length, 0, 'the games have the thirty-one and the write-off needs thirty');
  await result(f, p, -10n * USD);
  const lost = (await plan(f, p, id)).body;
  assert.deepEqual([lost.resultUnits, lost.all.takeUnits, lost.all.leftUnits, lost.choice, lost.all.cancel.length], [String(-5n * USD), String(25n * USD), String(95n * USD), false, 1]);
  assert.equal((await writeOff(f, p, id)).status, 200); await f.move();
  assert.deepEqual([await p.games(), await p.cashier()], [95n * USD, { available: 0n, reserved: 0n }]); await f.audit();
});

test('a lost deposit that was played away takes what is left and nothing more, also nothing at all', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD);
  await f.move(); await result(f, p, -15n * USD); await lose(f, id);
  const seen = (await plan(f, p, id)).body; assert.deepEqual([seen.resultUnits, seen.ownUnits, seen.all.takeUnits, seen.choice], [String(-15n * USD), '0', String(10n * USD), false]);
  assert.equal((await writeOff(f, p, id)).status, 200); assert.deepEqual([await p.games(), await review(f, id)], [0n, ['resolved', 10n * USD]]);
  const q = await f.player(), empty = await safeDeposit(f, q, 25n * USD); await f.move(); await result(f, q, -25n * USD); await lose(f, empty);
  // Without its answer the command stays open, and the repeat finds the closed review.
  f.cut.payments = async (url, send) => { const answer = await send(); if (/\/admin\/chain-deposit-writeoff$/.test(url)) throw new Error('answer lost'); return answer; };
  const command = randomUUID(); assert.equal((await writeOff(f, q, empty, 'all', command)).status, 503); f.cut.payments = undefined;
  const again = await writeOff(f, q, empty, 'all', command); assert.deepEqual([again.status, again.body.result], [200, { takenUnits: '0', replayed: true }]);
  assert.deepEqual([await review(f, empty), (await q.transfers()).length, (await deposits(q))[0].takenUnits], [['resolved', 0n], 0, '0']); await f.audit();
});

test('winnings taken with one lost deposit are not taken again with another one, in either order', async () => {
  const f = await fixture();
  for (const order of [[0, 1], [1, 0]]) {
    const p = await f.player(100n * USD), ids = [await safeDeposit(f, p, 25n * USD)];
    await f.move(); await result(f, p, 10n * USD); ids.push(await safeDeposit(f, p, 20n * USD)); await f.move(); await result(f, p, 50n * USD);
    await lose(f, ids[order[0]]);
    // The other one is not final either: it is named, and it is not own money.
    const seen = (await plan(f, p, ids[order[0]])).body;
    assert.deepEqual([seen.otherUnits, seen.choice], [String((order[0] ? 25n : 20n) * USD), true]);
    assert.equal((await writeOff(f, p, ids[order[0]])).status, 200); await f.outbox.flush(); await lose(f, ids[order[1]]);
    assert.equal((await writeOff(f, p, ids[order[1]])).status, 200);
    assert.equal(await p.games(), 100n * USD, 'his own hundred, nothing less');
  }
  // Only the deposit was taken the first time: the winnings are still there for the second decision.
  const p = await f.player(), first = await safeDeposit(f, p, 25n * USD); await f.move(); const second = await safeDeposit(f, p, 20n * USD); await f.move();
  await result(f, p, 50n * USD); await lose(f, first); await lose(f, second);
  assert.equal((await writeOff(f, p, first, 'deposit')).status, 200); await f.outbox.flush(); assert.equal((await writeOff(f, p, second)).status, 200);
  assert.equal(await p.games(), 0n); await f.audit();
});

test('a write-off waits for an unfinished round and for money on its way, and the review stays open', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await lose(f, id);
  const open = (state: string) => f.cashDb.prepare(`INSERT INTO demo_casino_sessions(account_id,id,game_id,state,payload,reserved_units) VALUES(?,?,'github-hilo',?,'{}',0)
    ON CONFLICT(account_id,id) DO UPDATE SET state=excluded.state`).run(p.id, 'round', state);
  await open('active');
  const round = await writeOff(f, p, id); assert.equal(round.status, 409); assert.match(round.body.error, /не закончен раунд/); assert.ok(round.body.rejectedCommandId);
  assert.deepEqual([await p.games(), await review(f, id)], [25n * USD, ['rolled_back', null]]); await open('settled');
  // Money held for a round of another kind is a round without an end too.
  await f.cashDb.prepare("INSERT INTO virtual_pvp_banks(match_id,game_id,stake_units,state,created_at,updated_at) VALUES('m','chess',100,'open',1,1)").run();
  await f.cashDb.prepare("INSERT INTO virtual_pvp_holds VALUES('m',?,100,200,'held')").run(p.id);
  assert.match((await writeOff(f, p, id)).body.error, /не закончен раунд/); await f.cashDb.prepare("UPDATE virtual_pvp_holds SET state='refunded'").run();
  // A withdrawal without an answer holds the money of the games outside both balances.
  f.cut.payments = async (url, send) => { if (/\/chain\/payouts/.test(url)) throw new Error('down'); return send(); };
  assert.equal((await p.payout(10n * USD)).status, 503); f.cut.payments = undefined;
  const command = randomUUID(), moving = await writeOff(f, p, id, 'all', command); assert.deepEqual([moving.status, moving.body.rejectedCommandId], [503, undefined]);
  f.clock.offset += 91_000; await f.cash.resolve(); f.clock.offset = 0;
  // Money the payment service sent to the games and nobody confirmed yet.
  f.cut.events = async () => { throw new Error('the game server is away'); }; await p.deposit(5n * USD); await f.move();
  assert.equal((await plan(f, p, id)).status, 503); assert.equal((await writeOff(f, p, id, 'all', command)).status, 503);
  assert.deepEqual([await p.games(), await review(f, id)], [25n * USD, ['rolled_back', null]]);
  f.cut.events = undefined; await f.retry();
  assert.equal((await writeOff(f, p, id, 'all', command)).status, 200); assert.equal(await p.games(), 5n * USD); await f.outbox.flush(); await f.audit();
});

test('money that moves while the owner writes a deposit off is counted again or refuses it, never missed', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await result(f, p, 75n * USD); await lose(f, id);
  // The player asks for a withdrawal between the answer of the cashier and the count in the games.
  let once = true;
  f.cut.payments = async (url, send) => { const answer = await send(); if (once && /writeoff-view$/.test(url)) { once = false; assert.equal((await p.payout(100n * USD)).status, 200); await f.outbox.flush(); } return answer; };
  assert.equal((await writeOff(f, p, id)).status, 200); f.cut.payments = undefined;
  assert.deepEqual([await p.games(), await p.cashier(), (await p.call('/api/crypto-wallet/chain/payouts')).body.payouts[0].state], [0n, { available: 0n, reserved: 0n }, 'cancelled']);
  // The player drops the withdrawal after the count: the money is in the cashier, and the write-off takes it there.
  const q = await f.player(), lost = await safeDeposit(f, q, 25n * USD); await f.move(); await result(f, q, 75n * USD);
  const asked = await q.payout(100n * USD); assert.equal(asked.status, 200); await f.outbox.flush(); await lose(f, lost);
  f.cut.payments = async (url, send) => { if (/chain-deposit-writeoff$/.test(url)) assert.equal((await q.call(`/api/crypto-wallet/chain/payouts/${asked.body.id}/cancel`, {})).status, 200); return send(); };
  assert.equal((await writeOff(f, q, lost)).status, 200); f.cut.payments = undefined; await f.outbox.flush();
  assert.deepEqual([await q.games(), await q.cashier()], [0n, { available: 0n, reserved: 0n }]);
  // Enough money came to the cashier while the chain was searched: the withdrawal is not cancelled for nothing.
  const t = await f.player(40n * USD), vanished = await safeDeposit(f, t, 25n * USD); await f.move();
  const kept = await t.payout(65n * USD); assert.equal(kept.status, 200, JSON.stringify(kept.body)); await f.outbox.flush(); await lose(f, vanished);
  assert.equal((await duringSearch(() => t.deposit(30n * USD), () => writeOff(f, t, vanished))).status, 200);
  assert.deepEqual([await t.cashier(), await review(f, vanished)], [{ available: 5n * USD, reserved: 65n * USD }, ['resolved', 25n * USD]]);
  // It moved into the games already: nothing is taken, nothing is closed, and the next try counts it there.
  const r = await f.player(), gone = await safeDeposit(f, r, 25n * USD); await f.move();
  const held = await r.payout(25n * USD); await f.outbox.flush(); await lose(f, gone);
  f.cut.payments = async (url, send) => { if (/chain-deposit-writeoff$/.test(url)) { await r.call(`/api/crypto-wallet/chain/payouts/${held.body.id}/cancel`, {}); await f.move(); } return send(); };
  const refused = await writeOff(f, r, gone); f.cut.payments = undefined; assert.equal(refused.status, 409); assert.match(refused.body.error, /Деньги игрока изменились/);
  assert.deepEqual([await r.games(), await review(f, gone)], [25n * USD, ['rolled_back', null]]);
  assert.equal((await writeOff(f, r, gone)).status, 200); assert.equal(await r.games(), 0n);
  // All he had was counted, and more came before the debit: nothing is closed while it is there.
  const s = await f.player(), late = await safeDeposit(f, s, 25n * USD); await f.move(); await result(f, s, -15n * USD); await lose(f, late);
  f.cut.payments = async (url, send) => { if (/chain-deposit-writeoff$/.test(url)) await s.deposit(3n * USD); return send(); };
  const more = await writeOff(f, s, late); f.cut.payments = undefined; assert.equal(more.status, 409);
  assert.deepEqual([await s.games(), await review(f, late)], [10n * USD, ['rolled_back', null]]); await f.move(); await f.audit();
});

test('a write-off without its answer is made once or not at all', async () => {
  const f = await fixture(), path = /\/admin\/chain-deposit-writeoff$|\/adjustments\//;
  const start = async () => { const p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await result(f, p, 15n * USD); await lose(f, id);
    assert.equal((await p.payout(30n * USD)).status, 200); await f.outbox.flush(); return { p, id }; };
  const empty = { available: 0n, reserved: 0n };
  // Only its answer is lost: the void finds the debit.
  const a = await start(); let cuts = 1;
  f.cut.payments = async (url, send) => { const answer = await send(); if (path.test(url) && cuts-- > 0) throw new Error('answer lost'); return answer; };
  const found = await writeOff(f, a.p, a.id); assert.deepEqual([found.status, found.body.result], [200, { takenUnits: String(40n * USD), replayed: true }]);
  assert.deepEqual([await a.p.games(), await a.p.cashier(), await review(f, a.id)], [0n, empty, ['resolved', 40n * USD]]);
  // Both answers are lost, the owner repeats the same command.
  const b = await start(); cuts = 2; const command = randomUUID(); assert.equal((await writeOff(f, b.p, b.id, 'all', command)).status, 503);
  assert.equal((await writeOff(f, b.p, b.id, 'all', command)).status, 200); assert.deepEqual([await b.p.games(), await b.p.cashier()], [0n, empty]);
  // Its number never answers another request, also past the journal of the cabinet.
  const op = { id: command, actorId: f.owner, playerId: b.p.id, depositId: b.id, mode: 'all' as const, reason: 'Перевода в сети нет' };
  assert.deepEqual(await f.cash.writeOff(op), { takenUnits: String(40n * USD), replayed: true });
  for (const other of [{ mode: 'deposit' as const }, { reason: 'Другая причина' }, { depositId: a.id }, { playerId: a.p.id }]) await assert.rejects(f.cash.writeOff({ ...op, ...other }), (e: any) => e.status === 409);
  // The request never arrives: refused for good, everything is as before, and a late copy of it does nothing.
  const c = await start(); let sent: unknown;
  f.cut.payments = async (url, send) => { if (/chain-deposit-writeoff$/.test(url)) throw new Error('down'); return send(); };
  const admin = f.client.admin.bind(f.client); f.client.admin = ((action: any, actor: string, value: unknown) => { if (action === 'chain-deposit-writeoff') sent = value; return admin(action, actor, value); }) as typeof f.client.admin;
  const dropped = await writeOff(f, c.p, c.id); assert.equal(dropped.status, 409); assert.ok(dropped.body.rejectedCommandId); f.cut.payments = undefined;
  assert.deepEqual([await c.p.games(), await c.p.cashier(), await review(f, c.id)], [10n * USD, { available: 0n, reserved: 30n * USD }, ['rolled_back', null]]);
  await assert.rejects(admin('chain-deposit-writeoff', f.owner, sent), (e: any) => e.status === 409);
  assert.deepEqual([await review(f, c.id), (await c.p.cashier()).reserved], [['rolled_back', null], 30n * USD]);
  // Winnings of a write-off that did not happen still count for the next one. The same request sent twice is answered as done.
  assert.equal((await writeOff(f, c.p, c.id)).status, 200);
  assert.deepEqual(((({ takenUnits, replayed }) => ({ takenUnits, replayed })))(await admin('chain-deposit-writeoff', f.owner, sent) as any), { takenUnits: String(40n * USD), replayed: true });
  await assert.rejects(admin('chain-deposit-writeoff', f.owner, { ...sent as object, reason: 'Другая причина' }), (e: any) => e.status === 409); assert.deepEqual([await c.p.games(), await c.p.cashier()], [0n, empty]); await f.outbox.flush(); await f.audit();
});

test('a withdrawal that may already be paid, or a closed way to the chain, refuses the write-off as a whole', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move();
  const asked = await p.payout(25n * USD); assert.equal(asked.status, 200); await f.outbox.flush(); await lose(f, id);
  const transfers = rpc.transfers; let fail = true;
  (rpc as any).transfers = async (...args: unknown[]) => { if (fail) throw new ChainRpcError('down'); return (transfers as any)(...args); };
  try { const down = await writeOff(f, p, id); assert.ok([409, 503].includes(down.status), JSON.stringify(down.body)); } finally { (rpc as any).transfers = transfers; }
  assert.deepEqual([await p.cashier(), await review(f, id)], [{ available: 0n, reserved: 25n * USD }, ['rolled_back', null]]);
  // A search finds the transfer of the withdrawal while the write-off looks: its money never returns, and nothing is written off.
  const found = await duringSearch(async () => { await f.db.prepare("UPDATE chain_payouts SET evidence=?,state='approval' WHERE id=?").run('{"kind":"transfer"}', asked.body.id); }, () => writeOff(f, p, id));
  assert.equal(found.status, 409); assert.match(found.body.error, /Деньги игрока изменились/);
  assert.deepEqual([await p.cashier(), await review(f, id)], [{ available: 0n, reserved: 25n * USD }, ['rolled_back', null]]);
  assert.equal((await f.db.prepare('SELECT state FROM chain_payouts WHERE id=?').get(asked.body.id))!.state, 'approval');
  // Signed meanwhile: the transfer is on its way, so nothing is written off behind it.
  await f.db.prepare("UPDATE chain_payouts SET state='sending',round=1,treasury=?,nonce=1,gas_limit=60000,tx_type=2 WHERE id=?").run(TREASURY.toLowerCase(), asked.body.id);
  const seen = (await plan(f, p, id)).body; assert.deepEqual([seen.signedUnits, seen.totalUnits], [String(25n * USD), '0']);
});

test('the write-off checks who asks and what, and a closed or never credited deposit has nothing to write off', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await lose(f, id);
  const ask = (body: Record<string, unknown>) => f.admin('chain/deposits/writeoff', { id: randomUUID(), depositId: id, playerId: p.id, mode: 'all', reason: 'Перевода в сети нет', ...body });
  for (const bad of [{ mode: 'half' }, { reason: 'нет' }, { depositId: 'x' }, { playerId: 'x' }, { takeUnits: '1' }]) assert.equal((await ask(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await ask({ password: 'wrong' })).status, 400); assert.equal((await plan(f, await f.player(USD), id)).status, 404); assert.equal((await plan(f, p, id.replace(/:0$/, ':9'))).status, 404);
  const reach = await fetch(f.base + '/api/admin/chain/deposits/writeoff-plan', { method: 'POST', body: JSON.stringify({ depositId: id, playerId: p.id }), headers: { 'Content-Type': 'application/json' } });
  assert.ok([401, 403].includes(reach.status));
  for (const value of [{ goalUnits: '0', takeUnits: '0', fundUnits: '0' }, { goalUnits: '5', takeUnits: '6', fundUnits: '0' }, { goalUnits: '30000', takeUnits: '20000', fundUnits: '30000' },
    { goalUnits: '20000', takeUnits: '20000', fundUnits: '5' }]) {
    await assert.rejects(f.client.admin('chain-deposit-writeoff', f.owner, { commandId: randomUUID(), depositId: id, playerId: p.id, reason: 'Перевода в сети нет', ...value }), (e: any) => e.status === 400);
  }
  // Closed without a debit because the money did arrive: it is a credited deposit again.
  assert.equal((await f.admin('chain/deposits/resolve', { id: randomUUID(), depositId: id, playerId: p.id, reason: 'Перевод в сети есть' })).status, 200);
  assert.deepEqual([(await deposits(p))[0].state, await review(f, id)], ['credited', ['resolved', null]]); assert.equal((await plan(f, p, id)).status, 409); assert.equal((await writeOff(f, p, id)).status, 409);
  const small = await safeDeposit(f, p, 5n * USD, 'rolled_back'); await f.move(); await f.db.prepare("UPDATE chain_deposits SET state='review' WHERE id=?").run(small);
  assert.equal((await plan(f, p, small)).status, 409); assert.equal(await p.games(), 30n * USD); await f.audit();
});

test('without the games the write-off takes the deposit from the cashier, and parts of a cent too', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25_003_456n); await f.outbox.flush(); await lose(f, id);
  const op = { id: randomUUID(), actorId: f.owner, playerId: p.id, depositId: id, mode: 'all' as const, reason: 'Перевода в сети нет' };
  assert.equal((await depositWriteOffPlan(f.client, undefined, f.owner, id, p.id)).all.takeUnits, '25003456');
  assert.deepEqual(await depositWriteOff(f.client, undefined, op), { takenUnits: '25003456', replayed: false }); assert.deepEqual(await depositWriteOff(f.client, undefined, op), { takenUnits: '25003456', replayed: true });
  assert.deepEqual([await p.cashier(), await review(f, id)], [{ available: 0n, reserved: 0n }, ['resolved', 25_003_456n]]);
  // With the games: the cents were played with, the rest of a cent never left the cashier.
  const q = await f.player(), part = await safeDeposit(f, q, 25_003_456n); await f.move(); await result(f, q, 5n * USD); await lose(f, part);
  assert.equal((await writeOff(f, q, part)).status, 200); assert.deepEqual([await q.games(), await q.cashier()], [0n, { available: 0n, reserved: 0n }]); await f.outbox.flush(); await f.audit();
});

const fill = (f: Fixture, units: bigint) => { f.wallet.primary = units; f.wallet.secondary = units; };
/** The owner's credit in the cabinet. */
const credit = (f: Fixture, p: { id: string }, units: bigint, id: string = randomUUID()) => f.debit(p, -units, id);
const told = async (f: Fixture) => (await f.db.prepare("SELECT params FROM chain_alerts WHERE code='balance-credit' ORDER BY id").all()).map(r => JSON.parse(String(r.params)));

test('a credit from the cabinet needs no NOWPayments: it takes what the casino wallet holds above everything the players have', async () => {
  const f = await fixture(), p = await f.player(25n * USD), q = await f.player(USD);
  // As the cabinet asks it, past the limit of requests a minute.
  const refused = async (units: bigint, text: RegExp) => assert.rejects(f.client.admin('adjust', f.owner, { id: randomUUID(), actorId: f.owner, playerId: q.id, deltaUnits: String(units),
    reason: 'Возврат игроку', gamesWonUnits: (await f.cash.totals()).wonUnits }), (e: any) => e.status === 409 && text.test(e.message));
  // The wallet holds exactly what the players deposited: nothing of it is the casino's.
  fill(f, 26n * USD); await refused(1n, /уже принадлежит игрокам/);
  fill(f, 41n * USD); await refused(15n * USD + 1n, /у казино свободно 15,00 USDT/); assert.match((await credit(f, q, 15n * USD + 1n)).body.error, /свободно 15,00 USDT/);
  const id = randomUUID(), made = await credit(f, q, 15n * USD, id);
  assert.equal(made.status, 200, JSON.stringify(made.body)); await f.move(); assert.equal(await q.games(), 16n * USD);
  assert.deepEqual((await credit(f, q, 15n * USD, id)).body, { ok: true, replayed: true }); await refused(CENT, /уже принадлежит игрокам/);
  // What a player wins is owed to them, wherever the money lies; what they lose is the casino's again.
  fill(f, 50n * USD); await result(f, p, 10n * USD); await refused(CENT, /уже принадлежит игрокам/);
  await result(f, p, -30n * USD); await refused(29n * USD + CENT, /свободно 29,00 USDT/);
  // Money in a withdrawal is owed as well, also while it leaves the games.
  assert.equal((await p.payout(5n * USD)).status, 200); await refused(29n * USD + CENT, /свободно 29,00 USDT/);
  assert.equal((await credit(f, p, 29n * USD)).status, 200); await f.move(); assert.equal(await p.games(), 29n * USD);
  await refused(1n, /уже принадлежит игрокам/);
  // The owner hears of each credit once, and of no debit.
  assert.equal((await f.debit(p, USD)).status, 200);
  assert.deepEqual(await told(f), [{ player: q.id, units: String(15n * USD), kind: 'adjust' }, { player: p.id, units: String(29n * USD), kind: 'adjust' }]);
  await f.audit();
});

test('a credit counts only money both providers confirm, and a silent network refuses it for good instead of counting zero or guessing', async () => {
  const f = await fixture(), p = await f.player(USD); f.wallet.primary = 100n * USD; f.wallet.secondary = 11n * USD;
  assert.match((await credit(f, p, 11n * USD)).body.error, /свободно 10,00 USDT/);
  f.wallet.secondary = null; const id = randomUUID(), silent = await credit(f, p, USD, id);
  assert.deepEqual([silent.status, silent.body.rejectedCommandId], [409, id]); assert.match(silent.body.error, /сеть не отвечает. Ничего не начислено/);
  fill(f, 100n * USD); assert.equal((await credit(f, p, USD, id)).status, 409, 'the refused action stays refused');
  // One made already is answered also while the network is silent.
  const op = { id: randomUUID(), actorId: f.owner, playerId: p.id, deltaUnits: String(USD), reason: 'Возврат игроку', gamesWonUnits: '0' };
  assert.equal((await f.client.admin('adjust', f.owner, op)).replayed, false); f.wallet.primary = null;
  assert.equal((await f.client.admin('adjust', f.owner, op)).replayed, true); assert.equal((await told(f)).length, 1);
  await f.move(); assert.equal(await p.games(), 2n * USD); await f.audit();
});

test('two credits at the same moment never give the same free money twice', async () => {
  const f = await fixture(), p = await f.player(USD), q = await f.player(USD); fill(f, 12n * USD);
  const answers = await Promise.all([credit(f, p, 10n * USD), credit(f, q, 10n * USD), credit(f, p, 10n * USD)]);
  assert.deepEqual(answers.map(a => a.status).sort(), [200, 409, 409]); await f.move(); assert.equal(await p.games() + await q.games(), 12n * USD); await f.audit();
});

test('a credit without the result of the games is refused once money moved into them, and nobody sends a wrong one', async () => {
  const f = await fixture(), p = await f.player(); fill(f, 100n * USD);
  const ask = (extra: Record<string, unknown>, deltaUnits = String(USD)) => f.client.admin('adjust', f.owner, { id: randomUUID(), actorId: f.owner, playerId: p.id, deltaUnits, reason: 'Возврат игроку', ...extra });
  await p.deposit(USD); assert.equal((await ask({})).replayed, false, 'no money was ever in the games'); await f.move();
  await assert.rejects(ask({}), (e: any) => e.status === 409 && /Выигрыши игроков в играх сейчас не проверить/.test(e.message));
  for (const gamesWonUnits of [5, '-0', '1.5', '', null, '1'.repeat(19)]) await assert.rejects(ask({ gamesWonUnits }), (e: any) => e.status === 400, String(gamesWonUnits));
  await ask({ gamesWonUnits: String(90n * USD) }); await assert.rejects(ask({ gamesWonUnits: String(97n * USD) }), (e: any) => e.status === 409);
  await ask({}, String(-USD)); await f.audit();
});

const giveBack = (f: Fixture, p: { id: string }, depositId: string, id: string = randomUUID()) =>
  f.admin('chain/deposits/return', { id, depositId, playerId: p.id, reason: 'Перевод всё-таки пришёл' });

test('a written-off deposit comes back to the player: the whole debited sum, once, and only from free money', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await result(f, p, 50n * USD); await lose(f, id);
  const refusal = async (text: RegExp) => { const answer = await giveBack(f, p, id); assert.equal(answer.status, 409, JSON.stringify(answer.body)); assert.match(answer.body.error, text); };
  fill(f, 74n * USD); await refusal(/ничего не списано/);
  assert.equal((await writeOff(f, p, id)).status, 200); await f.outbox.flush(); assert.equal(await p.games(), 0n);
  const row = async () => (await f.client.admin('chain-status', f.owner, {})).rollbacks.find((r: any) => r.id === id);
  assert.equal((await row()).returnedAt, null); await refusal(/свободно 74,00 USDT/);
  fill(f, 75n * USD); const command = randomUUID(), answers = await Promise.all([giveBack(f, p, id, command), giveBack(f, p, id)]);
  assert.deepEqual(answers.map(a => a.status).sort(), [200, 409]); await f.move();
  assert.deepEqual([await p.games(), await review(f, id)], [75n * USD, ['resolved', 75n * USD]]); assert.ok((await row()).returnedAt > 0);
  const [shown] = await deposits(p); assert.deepEqual([shown.state, shown.units, shown.takenUnits], ['credited', String(25n * USD), undefined]);
  fill(f, 1000n * USD); await refusal(/уже вернули игроку/);
  assert.deepEqual(await told(f), [{ player: p.id, units: String(75n * USD), kind: 'return' }]);
  const { rows } = (await f.admin('audit', { playerId: p.id })).body; assert.ok(rows.some((r: any) => r.action === 'chain-deposit-return' && r.reason === `Пополнение ${id}: Перевод всё-таки пришёл`));
  // The player plays and withdraws with it as before.
  assert.equal((await p.payout(75n * USD)).status, 200); assert.deepEqual(await p.cashier(), { available: 0n, reserved: 75n * USD }); await f.audit();
});

test('there is no credit without its notice to the owner, and a repeated action writes no second one', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await lose(f, id); assert.equal((await writeOff(f, p, id)).status, 200); await f.outbox.flush(); fill(f, 500n * USD);
  const notices = async () => (await f.db.prepare("SELECT repeats FROM chain_alerts WHERE code='balance-credit' ORDER BY id").all()).map(r => Number(r.repeats));
  // The notice cannot be saved: neither can the credit. The action stays open and passes later with the same number.
  await f.db.exec("ALTER TABLE chain_alerts ADD CONSTRAINT no_credit CHECK(code<>'balance-credit')");
  const plain = randomUUID(), back = randomUUID(), held = async () => await p.games() + (await p.cashier()).available;
  assert.ok((await credit(f, p, 2n * USD, plain)).status >= 500); assert.ok((await giveBack(f, p, id, back)).status >= 500);
  assert.deepEqual([await held(), await notices()], [0n, []]);
  await f.db.exec('ALTER TABLE chain_alerts DROP CONSTRAINT no_credit');
  for (let i = 0; i < 2; i++) {
    assert.equal((await credit(f, p, 2n * USD, plain)).status, 200); assert.equal((await giveBack(f, p, id, back)).status, 200);
    assert.deepEqual([await held(), await notices()], [27n * USD, [1, 1]]);
  }
  // Asked past the cabinet, which answers a finished action itself: the service adds no second notice either.
  await f.client.admin('chain-deposit-return', f.owner, { commandId: back, depositId: id, playerId: p.id, reason: 'Перевод всё-таки пришёл', gamesWonUnits: '0' });
  assert.deepEqual([await held(), await notices()], [27n * USD, [1, 1]]); await f.audit();
});

test('a return whose answer was lost is made once, and it is refused for a deposit nothing was taken for', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await lose(f, id); assert.equal((await writeOff(f, p, id)).status, 200); fill(f, 500n * USD);
  const command = randomUUID();
  f.cut.payments = async (url, send) => { const answer = await send(); if (/chain-deposit-return$/.test(url)) throw new Error('answer lost'); return answer; };
  assert.equal((await giveBack(f, p, id, command)).status, 503); f.cut.payments = undefined; f.wallet.primary = null;
  const again = await giveBack(f, p, id, command); assert.deepEqual([again.status, again.body.result.replayed, again.body.result.returnedUnits], [200, true, String(25n * USD)]);
  await f.move(); assert.equal(await p.games(), 25n * USD); assert.equal((await told(f)).length, 1); fill(f, 500n * USD);
  // A lost deposit that was played away: nothing was debited, so nothing comes back. One closed without a debit: the same.
  const q = await f.player(), empty = await safeDeposit(f, q, 5n * USD); await f.move(); await result(f, q, -5n * USD); await lose(f, empty); assert.equal((await writeOff(f, q, empty)).status, 200);
  const kept = await safeDeposit(f, q, 5n * USD); await f.move(); await lose(f, kept);
  assert.equal((await f.admin('chain/deposits/resolve', { id: randomUUID(), depositId: kept, playerId: q.id, reason: 'Перевод в сети есть' })).status, 200);
  const ask = (value: Record<string, unknown>) => f.client.admin('chain-deposit-return', f.owner, { commandId: randomUUID(), depositId: id, playerId: p.id, reason: 'Возврат игроку', gamesWonUnits: '0', ...value });
  for (const [depositId, playerId, status] of [[empty, q.id, 409], [kept, q.id, 409], [id, q.id, 404], [id.replace(/:0$/, ':9'), p.id, 404]] as const) {
    await assert.rejects(ask({ depositId, playerId }), (e: any) => e.status === status && (status === 404 || /ничего не списано/.test(e.message)), depositId);
  }
  // The number of another credit is never a return.
  const lost = await safeDeposit(f, p, 3n * USD); await f.move(); await lose(f, lost); assert.equal((await writeOff(f, p, lost)).status, 200); await f.outbox.flush();
  const used = { id: randomUUID(), actorId: f.owner, playerId: p.id, deltaUnits: String(3n * USD), reason: 'Возврат игроку', gamesWonUnits: '0' }; await f.client.admin('adjust', f.owner, used);
  await assert.rejects(ask({ depositId: lost, commandId: used.id }), (e: any) => e.status === 409);
  for (const bad of [{ reason: 'нет' }, { depositId: 'x' }, { playerId: 'x' }, { commandId: 'x' }, { units: '1' }, { gamesWonUnits: 1 }]) await assert.rejects(ask({ depositId: lost, ...bad }), (e: any) => e.status === 400, JSON.stringify(bad));
  assert.equal((await f.admin('chain/deposits/return', { id: randomUUID(), depositId: lost, playerId: p.id, reason: 'Перевод пришёл', password: 'wrong' })).status, 400);
  await ask({ depositId: lost }); await f.audit();
});

test('the report names the money of the casino wallet and what of it is free, and never shows an unknown one as a number', async () => {
  const f = await fixture(), p = await f.player(25n * USD); fill(f, 100n * USD); await result(f, p, 5n * USD); await safeDeposit(f, p, 7n * USD); await f.move();
  const look = async () => { const answer = await f.admin('report', { source: 'payments', filters: {} }); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body; };
  const seen = await look();
  // Seven of the players' money lie on an address and are not final: not counted as the casino's yet.
  assert.deepEqual([seen.environment, seen.enabled, seen.balances.treasury, seen.balances.players, seen.balances.house, seen.balances.note], ['test', true, String(100n * USD), String(37n * USD), String(63n * USD), undefined]);
  assert.equal(seen.balances.waiting, String(7n * USD)); assert.match((await credit(f, p, 64n * USD)).body.error, /свободно 63,00 USDT\. Ещё 7,00 USDT пополнений ждут подтверждения сети, повтори позже\.$/);
  await f.db.exec("UPDATE chain_deposit_finality SET state='final',final_at=1"); assert.equal((await look()).balances.waiting, undefined); assert.deepEqual([(await look()).balances.treasury, (await look()).balances.house], [String(107n * USD), String(70n * USD)]);
  assert.match((await credit(f, p, 70n * USD + CENT)).body.error, /свободно 70,00 USDT/); f.wallet.secondary = null; f.clock.offset += 30_000;
  const unknown = await look(); assert.deepEqual([unknown.balances.treasury, unknown.balances.house, unknown.balances.players], [null, null, String(37n * USD)]); assert.match(unknown.balances.note, /сеть не отвечает/);
});


/** The wait of the automatic write-off has passed for a deposit lost now. */
const WAITED = AUTO_WRITE_OFF_AFTER_MS + 60_000;
/** One pass of the automatic write-off of the game server; what it logged. */
async function autoPass(f: Fixture) { const log: string[] = []; await autoWriteOffPass(f.client, f.cash, accounts.financeAdmin, m => log.push(m)); return log; }
const due = async (f: Fixture) => ((await f.client.admin('chain-deposit-writeoff-due', CHAIN_AUTO_ACTOR, {})) as any).deposits.map((d: any) => d.depositId);
/** The automatic attempts on a deposit the journal knows, in their order. */
const attempts = async (id: string) => { const ids = [0, 1, 2].map(n => autoWriteOffId(id, n)), states = await accounts.financeAdmin.commandStates(ids);
  return ids.map(i => states.get(i)).filter(Boolean); };
const lostRow = async (f: Fixture, id: string) => (await f.chain.status()).rollbacks!.find(r => r.id === id)!;
const alerted = async (f: Fixture, code: string) => { await f.chain.flush();
  return (await f.db.prepare('SELECT params FROM chain_alerts WHERE code=? ORDER BY id').all(code)).map(r => JSON.parse(String(r.params))); };
const loseAt = (f: Fixture, id: string, at: number) => f.db.prepare("UPDATE chain_deposit_finality SET state='rolled_back',rolled_back_at=? WHERE id=?").run(at, id);

test('a lost deposit with nothing to choose is written off by itself after the wait, with its winnings and once; the owner hears of it', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await result(f, p, 5n * USD);
  const asked = await p.payout(30n * USD); assert.equal(asked.status, 200, JSON.stringify(asked.body)); await f.outbox.flush(); await lose(f, id);
  // The owner has the wait to look first: nothing is offered and nothing is written.
  assert.deepEqual([await due(f), await autoPass(f), await attempts(id), await review(f, id)], [[], [], [], ['rolled_back', null]]);
  const waiting = await lostRow(f, id); assert.ok(Math.abs(waiting.autoAt! - Date.now() - AUTO_WRITE_OFF_AFTER_MS) < 60_000); assert.equal(waiting.ownerNeeded, null);
  assert.match(chainRollbackText(waiting), /спишет пополнение и выигрыш на нём сам в указанное время/);
  f.clock.offset = WAITED; assert.deepEqual(await due(f), [id]);
  assert.deepEqual(await autoPass(f), []);
  assert.deepEqual([await p.games(), await p.cashier(), await review(f, id), await attempts(id)], [0n, { available: 0n, reserved: 0n }, ['resolved', 30n * USD], ['completed']]);
  assert.equal((await p.call('/api/crypto-wallet/chain/payouts')).body.payouts[0].state, 'cancelled');
  assert.deepEqual(await alerted(f, 'writeoff-auto'), [{ deposit: id, player: p.id, units: String(25n * USD), token: 'USDC', taken: String(30n * USD), cancelled: 1 }]);
  // The history names no account: the command of the automatic author, as the cabinet would write the owner's.
  const { rows } = (await f.admin('audit', { playerId: p.id })).body;
  assert.deepEqual(rows.map((r: any) => [r.action, r.actor_id, r.state, r.reason]), ['completed', 'pending'].map(state => ['chain-deposit-writeoff', CHAIN_AUTO_ACTOR, state,
    `Пополнение ${id}: ${AUTO_WRITE_OFF_REASON}`]));
  // Again: nothing more is taken, written or told.
  assert.deepEqual([await due(f), await autoPass(f), (await alerted(f, 'writeoff-auto')).length, (await f.admin('audit', { playerId: p.id })).body.rows.length], [[], [], 1, 2]);
  const closed = await lostRow(f, id); assert.equal(closed.auto, true); assert.match(chainRollbackText(closed), /списано автоматически, разбор завершён/);
  // The player is told as after the owner's write-off; a mistake is given back the same way.
  const [seen] = await deposits(p); assert.deepEqual([seen.state, seen.takenUnits], ['written_off', String(30n * USD)]);
  fill(f, 100n * USD); assert.equal((await f.admin('chain/deposits/return', { id: randomUUID(), depositId: id, playerId: p.id, reason: 'Перевод нашёлся' })).status, 200);
  await f.move(); assert.equal(await p.games(), 30n * USD); await f.audit();
});

test('own money and winnings are never written off by themselves: the owner is told once and chooses', async () => {
  const f = await fixture(), p = await f.player(100n * USD), id = await safeDeposit(f, p, 25n * USD); await f.move(); await result(f, p, 50n * USD); await lose(f, id);
  f.clock.offset = WAITED; assert.deepEqual(await autoPass(f), []);
  assert.deepEqual([await p.games(), await review(f, id), await attempts(id)], [175n * USD, ['rolled_back', null], []]);
  assert.deepEqual(await alerted(f, 'writeoff-owner'), [{ deposit: id, player: p.id, units: String(25n * USD), token: 'USDC', cause: 'choice' }]);
  const left = await lostRow(f, id); assert.deepEqual([left.ownerNeeded, left.autoAt], ['choice', null]); assert.match(chainRollbackText(left), /Выбери, что списать/);
  // Not offered or told again; the owner's own write-off works as before.
  assert.deepEqual([await due(f), await autoPass(f), (await alerted(f, 'writeoff-owner')).length], [[], [], 1]);
  assert.equal((await writeOff(f, p, id, 'deposit')).status, 200); assert.deepEqual(await review(f, id), ['resolved', 25n * USD]); await f.move(); await f.audit();
});

test('a round or money on its way waits and uses up no attempt; refused three times, the deposit is left to the owner and the money stays', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await lose(f, id); f.clock.offset = WAITED;
  const open = (state: string) => f.cashDb.prepare(`INSERT INTO demo_casino_sessions(account_id,id,game_id,state,payload,reserved_units) VALUES(?,?,'github-hilo',?,'{}',0)
    ON CONFLICT(account_id,id) DO UPDATE SET state=excluded.state`).run(p.id, 'round', state);
  await open('active'); assert.deepEqual([await autoPass(f), await attempts(id), await review(f, id)], [[], [], ['rolled_back', null]]); await open('settled');
  // Money the payment service sent to the games and nobody confirmed yet.
  f.cut.events = async () => { throw new Error('the game server is away'); }; await p.deposit(5n * USD); await f.move();
  assert.deepEqual([await autoPass(f), await attempts(id)], [[], []]); f.cut.events = undefined; await f.retry();
  // Each refusal of the payment service is one attempt, and the money comes back to the games.
  f.cut.payments = async (url, send) => /chain-deposit-writeoff$/.test(url) ? new Response(JSON.stringify({ error: 'Отказ' }), { status: 409 }) : send();
  for (let n = 1; n <= 3; n++) {
    assert.deepEqual(await autoPass(f), []); assert.deepEqual([await p.games(), (await attempts(id)).length], [30n * USD, n]);
  }
  assert.deepEqual([await attempts(id), await alerted(f, 'writeoff-owner')], [['rejected', 'rejected', 'rejected'], []]);
  assert.deepEqual(await autoPass(f), []); f.cut.payments = undefined;
  assert.deepEqual([(await alerted(f, 'writeoff-owner')).map(a => a.cause), await review(f, id), await due(f)], [['failed'], ['rolled_back', null], []]);
  assert.match(chainRollbackText(await lostRow(f, id)), /не прошло 3 раза подряд/);
  assert.equal((await writeOff(f, p, id)).status, 200); assert.deepEqual([await p.games(), await review(f, id)], [5n * USD, ['resolved', 25n * USD]]); await f.move(); await f.audit();
});

test('an automatic attempt without answers is resumed with its own number: a void one is followed by the next number, a made one is made once', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await lose(f, id); f.clock.offset = WAITED;
  const history = async (q: Player) => (await f.admin('audit', { playerId: q.id })).body.rows.length;
  // The payment service is unreachable for the write-off and for the void: the money waits outside both balances.
  f.cut.payments = async (url, send) => { if (/chain-deposit-writeoff$|\/adjustments\//.test(url)) throw new Error('down'); return send(); };
  assert.equal((await autoPass(f)).length, 1); assert.deepEqual([await attempts(id), await review(f, id), await p.games()], [['pending'], ['rolled_back', null], 0n]);
  // Still due, still open: the next pass resumes it once and starts nothing beside it.
  // The payment service is away altogether: the pass asks it first and tries nothing, so the history gets no repeat.
  const cut = f.cut.payments, quiet = await history(p); f.cut.payments = async () => { throw new Error('down'); };
  await assert.rejects(autoPass(f)); f.cut.payments = cut; assert.deepEqual([await attempts(id), await history(p)], [['pending'], quiet]);
  const written = await history(p); assert.equal((await autoPass(f)).length, 1); assert.deepEqual([await attempts(id), await history(p)], [['pending'], written + 1]);
  // Back again: the void is final, the money returns, and the next number writes it off.
  f.cut.payments = undefined; assert.deepEqual(await autoPass(f), []);
  assert.deepEqual([await attempts(id), await review(f, id), await p.games(), (await alerted(f, 'writeoff-auto')).length], [['rejected', 'completed'], ['resolved', 25n * USD], 0n, 1]);
  // The write-off is made, only its answer and the void are lost: the review is closed, so the list no longer has it, and the journal does.
  const q = await f.player(), other = await safeDeposit(f, q, 25n * USD); await f.move(); await loseAt(f, other, Date.now());
  f.cut.payments = async (url, send) => {
    if (/\/adjustments\//.test(url)) throw new Error('down');
    const answer = await send(); if (/chain-deposit-writeoff$/.test(url)) throw new Error('answer lost'); return answer;
  };
  assert.equal((await autoPass(f)).length, 1); assert.deepEqual([await attempts(other), await review(f, other)], [['pending'], ['resolved', 25n * USD]]);
  f.cut.payments = undefined; assert.deepEqual([await due(f), await autoPass(f), await attempts(other)], [[], [], ['completed']]);
  assert.deepEqual([await q.games(), (await q.transfers()).map((t: any) => t.state), (await alerted(f, 'writeoff-auto')).length], [0n, ['done'], 2]);
  assert.deepEqual([await autoPass(f), await attempts(other)], [[], ['completed']]); await f.move(); await f.audit();
});

test('own money that arrives while the automatic write-off counts refuses it, and the deposit goes to the owner untouched', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await result(f, p, 5n * USD); await lose(f, id); f.clock.offset = WAITED;
  let views = 0;
  f.cut.payments = async (url, send) => {
    if (/chain-deposit-writeoff-view$/.test(url) && ++views === 2) { await p.deposit(100n * USD); await f.outbox.flush(); }
    return send();
  };
  assert.deepEqual(await autoPass(f), []); f.cut.payments = undefined;
  assert.deepEqual([await attempts(id), await review(f, id), await p.games(), (await p.cashier()).available], [['rejected'], ['rolled_back', null], 30n * USD, 100n * USD]);
  assert.deepEqual([(await alerted(f, 'writeoff-owner')).map(a => a.cause), await due(f), await autoPass(f), await attempts(id)], [['choice'], [], [], ['rejected']]);
  await f.move(); await f.audit();
});

test('the same automatic attempt arriving twice at once is made once and answered as done', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.outbox.flush(); await lose(f, id); f.clock.offset = WAITED;
  const op = { id: autoWriteOffId(id, 0), actorId: CHAIN_AUTO_ACTOR, playerId: p.id, depositId: id, mode: 'all' as const, reason: AUTO_WRITE_OFF_REASON, auto: true };
  const answers = await Promise.all([depositWriteOff(f.client, undefined, op), depositWriteOff(f.client, undefined, op)]);
  assert.deepEqual(answers.map(a => [a.takenUnits, a.replayed]).sort(), [[String(25n * USD), false], [String(25n * USD), true]]);
  assert.deepEqual([await p.cashier(), await review(f, id), (await alerted(f, 'writeoff-auto')).length], [{ available: 0n, reserved: 0n }, ['resolved', 25n * USD], 1]);
  await f.audit();
});

test('a lost deposit not written off two hours after it was due goes to the owner, and an attempt still open is settled with the money back', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await lose(f, id);
  const q = await f.player(), other = await safeDeposit(f, q, 10n * USD); await f.move(); await lose(f, other); f.clock.offset = WAITED;
  const lateness = async () => ((await f.client.admin('chain-deposit-writeoff-due', CHAIN_AUTO_ACTOR, {})) as any).deposits.map((d: any) => [d.depositId, d.late]);
  // One player stays in a round; for the other the payment service never answers the write-off and the money waits outside both balances.
  await f.cashDb.prepare(`INSERT INTO demo_casino_sessions(account_id,id,game_id,state,payload,reserved_units) VALUES(?,'round','github-hilo','active','{}',0)`).run(q.id);
  f.cut.payments = async (url, send) => { if (/chain-deposit-writeoff$|\/adjustments\//.test(url)) throw new Error('down'); return send(); };
  assert.equal((await autoPass(f)).length, 1); assert.deepEqual([await attempts(id), await attempts(other), await p.games()], [['pending'], [], 0n]);
  f.clock.offset = WAITED + AUTO_WRITE_OFF_LATE_MS - 120_000; assert.deepEqual(await lateness(), [[id, false], [other, false]]);
  f.clock.offset = WAITED + AUTO_WRITE_OFF_LATE_MS; assert.deepEqual(await lateness(), [[id, true], [other, true]]);
  // Both go to the owner, once each, with the reason; the open attempt is tried once more first.
  assert.equal((await autoPass(f)).length, 1);
  assert.deepEqual([(await alerted(f, 'writeoff-owner')).map(a => [a.deposit, a.cause]), await due(f), (await lostRow(f, id)).ownerNeeded, (await lostRow(f, other)).autoAt],
    [[[id, 'late'], [other, 'late']], [], 'late', null]);
  assert.match(chainRollbackText(await lostRow(f, other)), /не прошло за 2 часа после срока: у игрока всё время шёл раунд/);
  // Back again: the open attempt is void for good and the money returns to the games; nothing is debited and nothing tried again.
  f.cut.payments = undefined; assert.deepEqual(await autoPass(f), []);
  assert.deepEqual([await attempts(id), await p.games(), await review(f, id), await q.games()], [['rejected'], 25n * USD, ['rolled_back', null], 10n * USD]);
  assert.deepEqual([await autoPass(f), await attempts(id), await attempts(other), (await alerted(f, 'writeoff-owner')).length], [[], ['rejected'], [], 2]);
  // The owner writes it off himself.
  assert.equal((await writeOff(f, p, id)).status, 200); assert.deepEqual([await p.games(), await review(f, id)], [0n, ['resolved', 25n * USD]]); await f.move(); await f.audit();
});

test('more lost deposits at once than the limit on one network: none is written off by itself and the owner is told; up to the limit they are', async () => {
  const f = await fixture(), players = await Promise.all([1, 2, 3, 4, 5, 6, 7].map(() => f.player())), ids: string[] = [];
  for (const p of players) ids.push(await safeDeposit(f, p, 5n * USD));
  await f.move();
  // Three lost together now: the limit itself, all of them go. Four lost a day later, the last one at the end of the wait of the first.
  const day = 24 * 3600_000, now = Date.now();
  for (const id of ids.slice(0, 3)) await loseAt(f, id, now);
  for (const [n, id] of ids.slice(3).entries()) await loseAt(f, id, now + day + 3600_000 + (n === 3 ? AUTO_WRITE_OFF_AFTER_MS - 1000 : 0));
  f.clock.offset = WAITED;
  assert.deepEqual((await due(f)).sort(), ids.slice(0, 3).sort());
  assert.deepEqual(await alerted(f, 'writeoff-burst'), [{ count: 4, limit: 3 }]);
  assert.deepEqual(await autoPass(f), []);
  // The four are due by the time, and none is offered or written off.
  f.clock.offset = day + 3600_000 + WAITED + AUTO_WRITE_OFF_AFTER_MS; assert.deepEqual([await due(f), await autoPass(f)], [[], []]);
  assert.deepEqual(await Promise.all(ids.map(id => review(f, id))), [...ids.slice(0, 3).map(() => ['resolved', 5n * USD]), ...ids.slice(3).map(() => ['rolled_back', null])]);
  const burst = await lostRow(f, ids[3]); assert.deepEqual([burst.ownerNeeded, burst.autoAt], ['burst', null]); assert.match(chainRollbackText(burst), /пропало сразу больше 3 пополнений/);
  // The payment service refuses one of a burst also when asked directly.
  await assert.rejects(f.client.admin('chain-deposit-writeoff', CHAIN_AUTO_ACTOR, { commandId: randomUUID(), depositId: ids[3], playerId: players[3].id, reason: AUTO_WRITE_OFF_REASON,
    goalUnits: String(5n * USD), takeUnits: '0', fundUnits: '0' }), (e: any) => e.status === 409 && /ждёт решения владельца/.test(e.message));
  await f.move(); await f.audit();
});

test('the payment service lets the automatic author write off only due deposits, and do nothing else', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); await lose(f, id);
  const auto = (action: any, value: unknown) => f.client.admin(action, CHAIN_AUTO_ACTOR, value);
  const refused = (status: number, text?: RegExp) => (e: any) => e.status === status && (!text || text.test(e.message));
  for (const [action, value] of [['adjust', { id: randomUUID(), actorId: CHAIN_AUTO_ACTOR, playerId: p.id, deltaUnits: String(-USD), reason: 'Перевода в сети нет' }],
    ['chain-deposit-return', { commandId: randomUUID(), depositId: id, playerId: p.id, reason: 'Перевод нашёлся' }], ['chain-status', {}], ['report', {}],
    ['chain-deposit-resolve', { commandId: randomUUID(), depositId: id, playerId: p.id, reason: 'Перевод в сети есть' }]] as const) {
    await assert.rejects(auto(action, value), refused(403), action);
  }
  for (const action of ['chain-deposit-writeoff-due', 'chain-deposit-writeoff-leave'] as const) await assert.rejects(f.client.admin(action, f.owner, {}), refused(403), action);
  const run = (depositId = id, playerId = p.id) => auto('chain-deposit-writeoff', { commandId: randomUUID(), depositId, playerId, reason: AUTO_WRITE_OFF_REASON,
    goalUnits: String(25n * USD), takeUnits: String(25n * USD), fundUnits: '0' });
  const LEFT = /ждёт решения владельца/;
  await assert.rejects(run(), refused(409, LEFT), 'not due yet');
  const provisional = await safeDeposit(f, p, 5n * USD); await f.move(); f.clock.offset = WAITED;
  await assert.rejects(run(provisional), refused(409, LEFT), 'never lost');
  const leave = (value: Record<string, unknown>) => auto('chain-deposit-writeoff-leave', { depositId: id, playerId: p.id, cause: 'failed', ...value });
  for (const bad of [{ cause: 'later' }, { depositId: 'x' }, { playerId: 'x' }, { more: 1 }]) await assert.rejects(leave(bad), refused(400), JSON.stringify(bad));
  await assert.rejects(leave({ playerId: (await f.player()).id }), refused(404));
  assert.deepEqual(await due(f), [id]); f.config.autoWriteOff = false; assert.deepEqual(await due(f), []); await assert.rejects(run(), refused(409, LEFT), 'switched off');
  f.config.autoWriteOff = undefined;
  assert.deepEqual([await leave({}), await leave({ cause: 'choice' })], [{ left: true, replayed: false }, { left: true, replayed: true }]);
  assert.deepEqual([await due(f), (await lostRow(f, id)).ownerNeeded], [[], 'failed']); await assert.rejects(run(), refused(409, LEFT), 'left to the owner');
  assert.deepEqual(await leave({ depositId: provisional }), { left: false, replayed: false });
  assert.deepEqual([await p.games(), await review(f, id)], [30n * USD, ['rolled_back', null]]); await f.audit();
});

test('switched off, a lost deposit waits for the owner as before, and the alert and the card say so', async () => {
  const f = await fixture(), p = await f.player(), id = await safeDeposit(f, p, 25n * USD); await f.move(); f.config.autoWriteOff = false; await lose(f, id); f.clock.offset = WAITED;
  assert.deepEqual([await autoPass(f), await attempts(id), await review(f, id)], [[], [], ['rolled_back', null]]);
  const row = await lostRow(f, id); assert.deepEqual([row.autoAt, row.ownerNeeded, (await f.chain.status()).autoWriteOff], [undefined, undefined, false]);
  assert.match(chainRollbackText(row), /Сервис ничего не списал, выводы игрока ждут/);
});

test('the numbers of the automatic attempts are valid, stay the same after a restart and differ per deposit and attempt', () => {
  const a = 'base-sepolia:0x' + 'a'.repeat(64) + ':0', b = 'base-sepolia:0x' + 'b'.repeat(64) + ':0';
  const ids = [autoWriteOffId(a, 0), autoWriteOffId(a, 1), autoWriteOffId(a, 2), autoWriteOffId(b, 0)];
  for (const id of ids) assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(new Set(ids).size, 4); assert.equal(autoWriteOffId(a, 1), ids[1]); assert.ok(!ids.includes(CHAIN_AUTO_ACTOR));
});

/** The shop of the club on this game server, with a tailor who draws nothing: the same orders, payments and refunds as in the atelier. */
async function shop(f: Fixture) {
  const db = accounts.progression.db, tailor = { fails: false }, clock = { ahead: 0 };
  const orders = new SkinOrders(db, accounts.ready, f.cash), off = new SkinOrders(db, accounts.ready);
  paySkinsWithCash(orders.payments); open.push(async () => paySkinsWithCash(undefined));
  const store = new SkinStudioStore(db, new CommonSkinPayments(db, accounts.wallet.ready), { available: () => true, generate: async () => { if (tailor.fails) throw new Error('no drawing'); return Buffer.from('look'); } },
    () => true, () => {}, accounts.skinStudio.ready, () => Date.now() + clock.ahead);
  open.push(await installSkinStudio(f.app, store, token => accounts.session(token), false, orders.choose));
  const order = async (p: Player, offerId: 'atelier' | 'janitor' = 'janitor', balance: string | null = 'cash', id = randomUUID(), extra = {}) => {
    await db.prepare('UPDATE accounts SET skin=0 WHERE id=?').run(p.id);
    return { id, ...await p.call('/api/skin-studio/generations?' + new URLSearchParams({ offerId, ...(balance ? { balance } : {}) }), { id, prompt: 'Рыцарь', offerId, ...extra }) };
  };
  const job = async (id: string) => (await db.prepare('SELECT state,error FROM skin_jobs WHERE id=?').get(id)) as { state: string; error: string } | undefined;
  // Several passes, each after the pause that follows a payment without an answer.
  const work = async () => { clock.ahead += 20_000; for (let i = 0; i < 3; i++) await store.tick(); };
  /** A restart of the game server with the cash games switched off, or on again. */
  const restart = (cash: boolean) => paySkinsWithCash(cash ? orders.payments : off.payments);
  return { tailor, orders, restart, order, job, work, test: (p: Player) => demoBalanceUnits(db, p.id),
    topUp: (p: Player, amount: number) => accounts.wallet.operate(p.id, { id: randomUUID(), kind: 'deposit', amount: amount as 50 }) };
}
const quiet = async (run: () => Promise<unknown>) => { const error = console.error; console.error = () => {}; try { await run(); } finally { console.error = error; } };

test('a look is paid with the money of the cashier once, and the report counts it as a purchase, not as a game', async () => {
  const f = await fixture(), s = await shop(f), p = await f.player(20n * USD);
  await s.topUp(p, 50);
  const first = await s.order(p); assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal((await s.order(p, 'janitor', 'cash', first.id)).status, 200, 'the same order again');
  await s.work();
  assert.equal((await s.job(first.id))!.state, 'ready');
  assert.equal(await p.games(), 15n * USD); assert.equal(await s.test(p), 5000, 'the test balance is not touched');
  assert.equal((await s.order(p, 'janitor', 'cash', first.id)).status, 200); await s.work();
  assert.equal(await p.games(), 15n * USD);
  // A page from before the wardrobe knew two balances names none.
  await accounts.progression.db.prepare("UPDATE skin_jobs SET state='failed' WHERE id=?").run(first.id);
  const second = await s.order(p, 'atelier', null); assert.equal(second.status, 200, JSON.stringify(second.body)); await s.work();
  assert.equal(await p.games(), 14n * USD);
  const bet = await p.bet(20); assert.equal(bet.status, 200); const paid = BigInt(bet.body.session.returnedUnits);

  const report = async (filters: Record<string, unknown> = {}) => (await f.admin('report', { source: 'payments', filters })).body, all = await report();
  assert.equal(all.totals.purchases, String(6n * USD)); assert.equal(all.totals.stakes, String(20n * CENT)); assert.equal(all.totals.rounds, 1);
  assert.equal(all.totals.ggr, String((20n - paid) * CENT)); assert.equal(all.gameCount, 1); assert.equal(all.games.length, 1);
  assert.equal(BigInt(all.totals.ggr) + BigInt(all.totals.purchases), -BigInt((await f.cash.totals()).wonUnits), 'together: what the balances show');
  const row = all.players.find((r: any) => r.id === p.id); assert.deepEqual([row.purchases, row.rounds], [String(6n * USD), 1]);
  assert.deepEqual([(await report({ kind: 'game' })).totals.purchases, (await report({ kind: 'purchase' })).totals.purchases, (await report({ kind: 'purchase' })).totals.rounds], ['0', String(6n * USD), 0]);
  assert.deepEqual((await report({ game: 'janitor-skins' })).games, []);
  // The brake of the stakes knows games only, and the assistant of the support names a purchase.
  const risk = new RiskStore(f.cashDb, f.cash.ready); await risk.ready;
  assert.equal(await risk.todayNet(0), Number(20n - paid));
  const told = (await gameChanges(f.cashDb, p.id)).changes.map(changeText);
  assert.ok(told.some(line => line.startsWith('образы Жоры: покупка образа 5.00 USD')), told.join('\n')); assert.ok(told.some(line => line.startsWith('ателье: покупка образа 1.00 USD')));
  await f.audit();
});

test('a look that was not drawn gives the money back to the cash balance once, and until then nothing is written off', async () => {
  const f = await fixture(), s = await shop(f), p = await f.player(20n * USD);
  const { id } = await s.order(p); let during = 0n, open = false;
  s.tailor.fails = true;
  paySkinsWithCash(async (account, order) => { const shop = await s.orders.payments(account, order); return shop && { skinPurchase: async (...v) => { if (v[2] === 'refund') { during = await p.games(); open = await f.cash.openRound(p.id); } return shop.skinPurchase(...v); } }; });
  await quiet(s.work);
  assert.deepEqual([(await s.job(id))!.state, during, open], ['failed', 15n * USD, true]);
  assert.equal(await p.games(), 20n * USD); assert.equal(await f.cash.openRound(p.id), false);
  assert.equal((await f.admin('report', { source: 'payments', filters: {} })).body.totals.purchases, '0');
  assert.equal(await s.test(p), 0);
});

test('an order never moves to the other balance: too little cash, a page that shows the test balance, a deposit between the order and its payment', async () => {
  const f = await fixture(), s = await shop(f), poor = await f.player(3n * USD);
  await s.topUp(poor, 50);
  const refused = await s.order(poor); assert.equal(refused.status, 200); await s.work(); await s.work();
  const failed = (await s.job(refused.id))!; assert.equal(failed.state, 'failed'); assert.match(failed.error, /недостаточно денег/);
  assert.deepEqual([await poor.games(), await s.test(poor)], [3n * USD, 5000]);

  const other = await s.order(poor, 'atelier', 'play'); assert.deepEqual([other.status, other.body.error, await s.job(other.id)], [409, ORDER_BALANCE_CHANGED, undefined]);
  const p = await f.player(); await s.topUp(p, 50);
  const early = await s.order(p, 'atelier', 'cash'); assert.deepEqual([early.status, early.body.error], [409, ORDER_BALANCE_CHANGED]);
  // Accepted on the test balance; the first deposit arrives before the payment, and the page repeats the order from the other balance.
  const accepted = await s.order(p, 'janitor', 'play'); assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  await p.deposit(20n * USD); await f.move();
  assert.equal((await s.order(p, 'janitor', 'play', accepted.id)).status, 200); assert.equal((await s.order(p, 'janitor', 'cash', accepted.id)).status, 200);
  await s.work();
  assert.deepEqual([(await s.job(accepted.id))!.state, await p.games(), await s.test(p)], ['ready', 20n * USD, 4500]);
});

test('with the cash games switched off an order waits: no charge and no refund on the test balance, then it goes on', async () => {
  const f = await fixture(), s = await shop(f), p = await f.player(20n * USD); await s.topUp(p, 50);
  const { id } = await s.order(p); s.restart(false);
  await quiet(s.work);
  assert.deepEqual([(await s.job(id))!.state, await p.games(), await s.test(p)], ['reserving', 20n * USD, 5000]);
  s.restart(true); await s.work();
  assert.deepEqual([(await s.job(id))!.state, await p.games(), await s.test(p)], ['ready', 15n * USD, 5000]);
  // The same between the payment and its return: the tailor was interrupted, and the money waits for the balance it came from.
  const db = accounts.progression.db; await db.prepare("UPDATE skin_jobs SET state='failed' WHERE id=?").run(id);
  const second = await s.order(p); await f.cash.purchases.skinPurchase(p.id, second.id, 'reserve', { priceUnits: '5000000', offerId: 'janitor' });
  await db.prepare("UPDATE skin_jobs SET state='generating' WHERE id=?").run(second.id);
  s.restart(false); await quiet(s.work);
  assert.deepEqual([(await s.job(second.id))!.state, await p.games(), await s.test(p)], ['refunding', 10n * USD, 5000]);
  assert.equal(await db.prepare('SELECT 1 FROM skin_purchases WHERE id=?').get(second.id), undefined, 'nothing is noted on the test balance');
  s.restart(true); await s.work();
  assert.deepEqual([(await s.job(second.id))!.state, await p.games(), await s.test(p)], ['failed', 15n * USD, 5000]);
  assert.equal(await f.cash.openRound(p.id), false);
});

test('a stopped account buys no look, a free order of a level needs no balance, and nobody orders for another player', async () => {
  const f = await fixture(), s = await shop(f), p = await f.player(20n * USD), q = await f.player(20n * USD), other = await f.player(20n * USD), marks = async () => Number((await accounts.progression.db.prepare('SELECT count(*) AS n FROM cash_skin_orders WHERE account_id=ANY(?::text[])').get([p.id, q.id, other.id]))!.n);
  await accounts.progression.db.prepare('INSERT INTO finance_player_controls(player_id,blocked,reason,actor_id,updated_at) VALUES(?,TRUE,?,?,?)').run(p.id, 'Проверка', p.id, Date.now());
  const refused = await s.order(p); assert.equal(refused.status, 403); assert.match(refused.body.error, /приостановлены/); assert.equal(await s.job(refused.id), undefined);
  // The right itself is checked by the rewards of the levels; the balance of the page does not matter.
  const free = await s.order(q, 'atelier', 'play', randomUUID(), { rewardGrantId: randomUUID() });
  assert.notEqual(free.status, 200); assert.notEqual(free.body.error, ORDER_BALANCE_CHANGED); assert.match(free.body.error, /генераци/);
  assert.equal(await marks(), 0);
  const { id } = await s.order(q); await s.work();
  assert.equal((await s.order(q, 'janitor', 'cash', id)).status, 200); assert.equal((await s.order(other, 'janitor', 'cash', id)).status, 409, 'the number of another player');
  assert.deepEqual([await marks(), await p.games(), await q.games(), await other.games()], [1, 20n * USD, 15n * USD, 20n * USD]);
  assert.equal(await s.orders.payments(other.id, id), undefined);
  // A number marked by one player whose order the shop refused cannot move the order of another player to the test balance.
  await s.topUp(other, 50);
  const taken = await s.order(q); assert.equal(taken.status, 409, 'the first look is not chosen yet'); assert.equal(await marks(), 2);
  assert.equal((await s.order(other, 'janitor', 'cash', taken.id)).status, 409); await s.work();
  assert.deepEqual([await s.job(taken.id), await other.games(), await s.test(other)], [undefined, 20n * USD, 5000]);
});

test('money of a deposit that may still disappear is not staked against another player, and the owner sees who hands money to whom', async () => {
  const f = await fixture(), p = await f.player(30n * USD), q = await f.player(100n * USD), db = accounts.progression.db;
  // The question goes over HTTP to the real payment service.
  const duels = new CashDuels({ game: db, ready: accounts.ready, progression: accounts.progression, schema: f.cashDb.schema, cash: f.cash, play: new VirtualPvpLedger(db, accounts.wallet),
    unsettled: id => f.client.chainUnsettled(id) }); await duels.started;
  const ROOM = 'cash-room', actors = [p, q].map((one, i) => ({ accountId: one.id, name: 'Игрок ' + i, roomId: ROOM })), [a, b] = actors;
  await duels.pvp.syncRoom(ROOM, actors.map(one => ({ accountId: one.accountId, name: one.name, connected: true, available: true })), Date.now());
  const act = (who: typeof a, body: object) => duels.command(who!, { id: randomUUID(), ...body }, Date.now());
  const ask = async (dollars: bigint) => (await act(a, { action: 'invite', gameId: 'durak', targetId: q.id, stakeUnits: String(dollars * USD) })).active!.id;
  await safeDeposit(f, p, 20n * USD); await f.move(); assert.equal(await p.games(), 50n * USD);
  assert.equal(await f.client.chainUnsettled(p.id), 20n * USD); assert.equal(await f.client.chainUnsettled(q.id), 0n);
  await assert.rejects(ask(40n), (error: any) => error.status === 409 && /подтвер/i.test(error.message));
  f.cut.payments = async (url, send) => { if (/chain\/unsettled$/.test(url)) throw new Error('down'); return send(); };
  await new Promise(resolve => setTimeout(resolve, 5)); await assert.rejects(ask(60n)); delete f.cut.payments;
  assert.equal(await p.games(), 50n * USD);
  for (let i = 0; i < 5; i++) {
    const id = await ask(5n); await act(b, { action: 'accept', challengeId: id });
    for (const who of actors) { for (const one of actors) await duels.check(one.accountId); await act(who, { action: 'duel-ready', challengeId: id, termsRevision: 0 }); }
    await act(a, { action: 'resign', challengeId: id });
  }
  assert.deepEqual([await p.games(), await q.games()], [25n * USD, 122_500_000n]);
  const pairs = await f.look('duels'); assert.equal(pairs.status, 200, JSON.stringify(pairs.body));
  const [pair] = pairs.body.pairs, winner = [pair.a, pair.b].find((one: any) => one.id === q.id);
  assert.deepEqual([pairs.body.pairs.length, pair.games, winner.won, winner.net], [1, 5, 5, 2250]); assert.match(winner.email, /@example\.test$/);
  // Beside the withdrawal of the winner the owner reads whom the money came from; the loser's has no such word.
  for (const one of [p, q]) assert.equal((await one.payout(10n * USD)).status, 200);
  await f.db.exec("UPDATE chain_payouts SET state='approval'");
  const chain = await f.look('chain'); assert.equal(chain.status, 200, JSON.stringify(chain.body));
  const waiting = new Map(chain.body.payouts.approvals.map((row: any) => [row.playerId, row]));
  assert.equal((waiting.get(q.id) as any).duels.games, 5); assert.equal((waiting.get(p.id) as any).duels, undefined);
});
