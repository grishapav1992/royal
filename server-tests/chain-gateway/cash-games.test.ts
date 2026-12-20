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
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import { PaymentClient } from '../../server/payments/client';
import { createPaymentApp } from '../../server/payments/app';
import { startPaymentWorkers } from '../../server/payments/workers';
import { validPaymentEvent, type PaymentEvent } from '../../server/payments/protocol';
import { chainGatewayConfig, type ChainGatewayConfig, type ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore } from '../../server/chain-gateway/deposits';
import type { ChainReader } from '../../server/chain-gateway/rpc';
import type { PayoutRpc } from '../../server/chain-gateway/sweep-rpc';
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';
import { createTreasurySigner } from '../../server/chain-gateway/signer';
import { word } from '../../server/chain-gateway/transaction';
import { WALLET_ACCOUNT_HEADER } from '../../src/shared/walletAccount';
import { ROYAL_STAKE_LIMIT_HEADER } from '../../src/shared/gameStakes';
import { THUNDER_CLIENT_HEADER, THUNDER_GAME } from '../../src/shared/thunderHallRound';
import { MONEY_CHANGED, OTHER_BALANCE, PLAY_ONLY } from '../../src/shared/cashBalance';

// Games on the money of the cashier: the real game server routes, the real payment service behind its signed HTTP calls, both ledgers in
// PostgreSQL. Only the chain is fake. What must hold everywhere: the money of a player in the cashier, in the games and on its way between
// them changes by deposits, payouts and the results of the games, and by nothing else.

process.env.AUTH_DB_PATH = ':memory:';
const { accounts } = await import('../../server/accounts');
const { CashGames } = await import('../../server/cash/store');
const { cashGamesEnabled } = await import('../../server/cash');
const { cashierWithGames, installCashWallet, installPlayOnly } = await import('../../server/cash/routes');
const { installRiskLimits } = await import('../../server/risk/routes');
const { RiskStore } = await import('../../server/risk/store');
const { installDemoWallet } = await import('../../server/demoWalletRoutes');
const { installClubFineRoutes } = await import('../../server/clubFineRoutes');
const { installFlagToteRoutes } = await import('../../server/flagToteRoutes');
const { installCryptoWallet } = await import('../../server/cryptoWalletRoutes');
const { installFinanceAdmin } = await import('../../server/admin/routes');
const { installPaymentCredits } = await import('../../server/payments/credits');
const { recordDemoUnits, demoBalanceUnits } = await import('../../server/demoWalletAmounts');

const toBytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const KEY = toBytes('59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d'), TREASURY = '0x' + hex(privateToAddress(KEY));
const USDC = '0x0000000000000000000000000000000000c0ffee', PLAYER_WALLET = '0x52908400098527886e0f7030069857d2e4169ee7';
const requestSecret = 'a'.repeat(64), eventSecret = 'b'.repeat(64), USD = 1_000_000n, CENT = 10_000n, PASSWORD = 'Cash-games-test-42!';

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
const gamesConfig = (payout: Partial<NonNullable<ChainNetwork['payout']>> = {}): ChainGatewayConfig => ({ enabled: true, games: true, autoApproveEnabled: false, minDepositUnits: USD,
  playerDailyWithdrawals: 5, networks: [{ id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: factory.address, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD', blacklist: 'circle' }], primaryRpc: 'https://a.example/key', secondaryRpc: 'https://b.example/key',
    dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 }, depositRisk: { mode: 'testnet-skip', holdScore: 71 },
    payout: { enabled: true, treasury: TREASURY, minUnits: USD, maxUnits: 100n * USD, playerDailyUnits: 200n * USD, casinoDailyUnits: 1000n * USD, autoApproveUnits: 0n, riskReviewScore: 70,
      risk: 'testnet-skip', txType: 'eip1559', maxFeeWei: 10n ** 9n, minTipWei: 10n ** 6n, lowGasWei: 10n ** 15n, symbol: 'ETH', ...payout } }] });

async function fixture() {
  const db = new PostgresDatabase(':memory:'), cashDb = new PostgresDatabase(':memory:');
  open.push(async () => { await db.dropSchema().catch(() => {}); await db.close(); }, async () => { await cashDb.dropSchema().catch(() => {}); await cashDb.close(); });
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const app = express(), base = await listen(app), clock = { offset: 0 }, now = () => Date.now() + clock.offset;
  const cut: { events?: Cut; payments?: Cut } = {};
  const outbox = new PaymentOutbox(db, base + '/internal/payments/events', eventSecret, undefined, (url, init) => {
    const send = () => fetch(url, init); return cut.events ? cut.events(String(url), send) : send();
  });
  const nowpayments = new Proxy({}, { get() { return () => { throw new Error('must not call NOWPayments'); }; } }) as CryptoProvider;
  const ledger = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, nowpayments, outbox.ready, now, undefined, change => outbox.record(change), true);
  const config = gamesConfig(), reader = new Proxy({}, { get: () => () => { throw new Error('no scanner here'); } }) as ChainReader;
  const chain = new ChainDepositStore(ledger, config, () => ({ primary: reader, secondary: reader }), now, () => {});
  await chain.ready;
  const payouts = new ChainPayouts(chain, ledger, config, () => ({ primary: rpc, secondary: rpc }), createTreasurySigner(KEY, TREASURY),
    { sanctions: new SanctionsList(undefined, now), risk: null }, now, () => {});
  const service = await listen(createPaymentApp(ledger, requestSecret, undefined, chain, undefined, payouts));
  const client = new PaymentClient({ url: service + '/', requestSecret, eventSecret }, accounts.paymentCredits, (url, init) => {
    const send = () => fetch(url, init), path = new URL(String(url)).pathname; return cut.payments ? cut.payments(path, send) : send();
  });
  const cash = new CashGames(client, { db: cashDb, now });
  await cash.ready;
  accounts.paymentCredits.useGames((id, event, units) => cash.deposit(id, event, units));
  installCashWallet(app, accounts, cash); installPlayOnly(app, accounts, cash);
  installRiskLimits(app, { env: {}, cash });
  installDemoWallet(app); installClubFineRoutes(app);
  const stopTote = installFlagToteRoutes(app, accounts.wallet.tote); open.push(async () => stopTote());
  for (const path of ['/api/promo/redeem', '/api/nowpayments-sandbox/deposits', '/api/skin-studio/generations']) app.post(path, (_req, res) => { res.json({ reached: path }); });
  installCryptoWallet(app, cashierWithGames(client, cash));
  // The owner's cabinet of this game server; the payment service reads the same list of owners from the settings.
  const owner = await accounts.login('cash-owner-' + randomUUID() + '@example.test', PASSWORD);
  process.env.FINANCE_ADMIN_ACCOUNT_IDS = owner.account.id;
  installFinanceAdmin(app, Object.create(accounts, { cryptoWallet: { value: client } }), { FINANCE_ADMIN_ACCOUNT_IDS: owner.account.id }, { serveAdminHtml: false, cash });
  installPaymentCredits(app, accounts.paymentCredits, eventSecret);

  const admin = async (path: string, body: unknown) => {
    const response = await fetch(base + '/api/admin/' + path, { method: 'POST', body: JSON.stringify(body), headers: { Cookie: 'royal_session=' + owner.token,
      'Content-Type': 'application/json', Origin: base.replace('127.0.0.1', 'localhost'), 'x-royal-admin-account': owner.account.id } });
    return { status: response.status, body: await response.json() as any };
  };
  const f = { app, base, db, cashDb, ledger, payouts, client, cash, cut, clock, outbox, config, owner: owner.account.id, admin,
    /** The owner's debit in the cabinet. */
    debit: (p: { id: string }, units: bigint, id = randomUUID(), action = 'adjust') => admin('actions', { id, source: 'payments', action, playerId: p.id,
      ...(action === 'adjust' ? { deltaUnits: String(-units) } : {}), reason: 'Пополнение пропало из сети', password: PASSWORD }),
    async player(usd = 0n) {
      const { account, token } = await accounts.login('cash-' + randomUUID() + '@example.test', PASSWORD);
      const headers = { Cookie: 'royal_session=' + token, 'Content-Type': 'application/json', Origin: base.replace('127.0.0.1', 'localhost'), [WALLET_ACCOUNT_HEADER]: account.id,
        [THUNDER_CLIENT_HEADER]: '1', [ROYAL_STAKE_LIMIT_HEADER]: '1' };
      const call = async (path: string, body?: unknown, extra: Record<string, string> = {}) => {
        const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...headers, ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: response.status, body: await response.json() as any };
      };
      const p = { id: account.id, call,
        deposit: async (units: bigint) => {
          await db.prepare('INSERT INTO accounts VALUES(?) ON CONFLICT DO NOTHING').run(account.id);
          await ledger.creditChainDeposit(account.id, randomUUID(), `base-sepolia:0x${randomUUID().replaceAll('-', '').padStart(64, '0')}:0`, String(units), { currency: 'usdc' }, async () => {});
        },
        bet: (cents: number, id = randomUUID(), path = '/api/cash-wallet/expansion') => call(path, { id, gameId: THUNDER_GAME, action: 'start', stakeUnits: String(cents), stakePolicyVersion: 1,
          settings: { thunderHall: { mode: 'normal' } } }),
        payout: (units: bigint, id = randomUUID(), address = PLAYER_WALLET) => call('/api/crypto-wallet/chain/payouts', { id, network: 'base-sepolia', token: 'USDC', address, amountUnits: String(units) }),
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

test('test money cannot reach the cash balance, and what still needs the test balance says so', async () => {
  const f = await fixture(), p = await f.player(5n * USD), q = await f.player();
  for (const path of ['/api/promo/redeem', '/api/nowpayments-sandbox/deposits', '/api/skin-studio/generations']) {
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
    const stop = startPaymentWorkers({ config: { enabled: false } as never, reconcile: async () => {}, moveToGames: async () => { calls.push('move'); if (fails) throw new Error('move failed'); return 0; } },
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
  // Only the debit works without NOWPayments. A credit is covered by the money there, so it says what is missing.
  const credit = await f.debit(p, -USD); assert.deepEqual([credit.status, credit.body.error], [503, 'Криптовалютные платежи пока не подключены.']);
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
  (f.ledger as any).externalCreditsEnabled = false;
  assert.match((await f.debit(p, 16n * USD)).body.error, /доступно 15,00 USDT/); assert.equal(await p.games(), 14n * USD);
  assert.equal((await f.debit(p, 14_500_000n)).status, 200, 'the part in the cashier counts too'); assert.equal(await p.games(), 0n);
  // A player the cashier never saw at all: a clear refusal, not a command that stays open for ever.
  const unknown = await f.debit(await f.player(), USD);
  assert.deepEqual([unknown.status, unknown.body.error], [404, 'Платёжный кошелёк игрока ещё не создан.']); assert.ok(unknown.body.rejectedCommandId);
  (f.ledger as any).externalCreditsEnabled = true;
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
