import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import { PaymentCredits, installPaymentCredits } from '../../server/payments/credits';
import { PaymentClient } from '../../server/payments/client';
import { createPaymentApp } from '../../server/payments/app';
import { serviceSignature } from '../../server/payments/protocol';
import { installCryptoWallet } from '../../server/cryptoWalletRoutes';
import { checksumAddress, depositAddressForAccount } from '../../server/chain-gateway/address';
import { chainGatewayAvailable, type ChainGatewayConfig, type ChainNetwork, type ChainSweepSettings } from '../../server/chain-gateway/config';
import { ChainDepositStore } from '../../server/chain-gateway/deposits';
import { ChainSweeper } from '../../server/chain-gateway/sweeps';
import { addressTopic, TRANSFER_TOPIC, type ChainLog, type ChainReader, type LogFilter } from '../../server/chain-gateway/rpc';
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';
import { createTreasurySigner } from '../../server/chain-gateway/signer';
import type { PayoutRpc } from '../../server/chain-gateway/sweep-rpc';

const requestSecret = 'a'.repeat(64), eventSecret = 'b'.repeat(64);
const FACTORY = '0xfac7000000000000000000000000000000000001', USDC = '0x0000000000000000000000000000000000c0ffee';
const SENDER = '0x5e00000000000000000000000000000000000005';
const hash = (n: number) => '0x' + n.toString(16).padStart(64, '0');

/** One finalized chain both providers agree on. */
class Chain implements ChainReader {
  finalizedBlock = 1000n; logs: ChainLog[] = [];
  send(to: string, raw: bigint) {
    this.logs.push({ address: USDC, topics: [TRANSFER_TOPIC, addressTopic(SENDER), addressTopic(to)], data: '0x' + raw.toString(16).padStart(64, '0'),
      blockNumber: 900n, blockHash: hash(0xb900), transactionHash: hash(this.logs.length + 1), logIndex: 0, removed: false });
  }
  async chainId() { return 84532; }
  async finalized() { return { number: this.finalizedBlock, hash: hash(0xb000) }; }
  async transfers(f: LogFilter) {
    const topics = f.recipients.map(addressTopic);
    return this.logs.filter(l => l.blockNumber >= f.fromBlock && l.blockNumber <= f.toBlock && f.contracts.includes(l.address) && topics.includes(l.topics[2]));
  }
  async receipt(txHash: string, logIndex: number) {
    const log = this.logs.find(l => l.transactionHash === txHash && l.logIndex === logIndex);
    return log ? { status: true, blockNumber: log.blockNumber, blockHash: log.blockHash, log } : null;
  }
}

async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { url: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
    close: () => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); } };
}

/** Browser -> game route -> signed call -> payment service -> scanner, as in production, with an in-memory chain. */
const TREASURY_KEY = Uint8Array.from(Buffer.from('59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d', 'hex'));
const TREASURY = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8';

async function fixture(withChain = true, overrides: Partial<ChainGatewayConfig> = {}, withSweeper = false, withPayouts = false) {
  const db = new PostgresDatabase(':memory:'), gameDb = new PostgresDatabase(':memory:');
  const player = randomUUID(), other = randomUUID();
  for (const database of [db, gameDb]) {
    await database.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
    await database.prepare('INSERT INTO accounts VALUES (?),(?)').run(player, other);
  }
  const credits = new PaymentCredits(gameDb), game = express(); installPaymentCredits(game, credits, eventSecret);
  const gameServer = await listen(game), outbox = new PaymentOutbox(db, gameServer.url + '/internal/payments/events', eventSecret);
  const nowpayments = new Proxy({}, { get() { return () => { throw new Error('must not call NOWPayments'); }; } }) as CryptoProvider;
  const config: ChainGatewayConfig = { enabled: true, trialAccountIds: [player], minDepositUnits: 1_000_000n, networks: [{
    id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD', blacklist: 'circle' }], primaryRpc: 'https://a.example', secondaryRpc: 'https://b.example',
    dailyRequestBudget: { primary: 100_000, secondary: 100_000 }, depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 },
    ...(withPayouts ? { payout: { enabled: true, treasury: TREASURY, minUnits: 1_000_000n, maxUnits: 500_000_000n, playerDailyUnits: 1_000_000_000n,
      casinoDailyUnits: 2_000_000_000n, autoApproveUnits: 100_000_000n, riskReviewScore: 70, risk: 'testnet-skip' as const, txType: 'eip1559' as const,
      maxFeeWei: 1_000_000_000n, minTipWei: 1_000_000n, lowGasWei: 10n ** 15n, symbol: 'ETH' as const } } : {}) }],
    ...(withPayouts ? { playerDailyWithdrawals: 1 } : {}), ...overrides };
  // The same balance gate as server/payments/runtime.ts: only accounts the gateway is open to see a money balance.
  const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, nowpayments, outbox.ready, undefined, undefined,
    change => outbox.record(change), id => chainGatewayAvailable(config, id));
  const chain = new Chain(), store = new ChainDepositStore(wallet, config, () => ({ primary: chain, secondary: chain }), Date.now, () => {});
  await store.ready;
  // The status of the sweeper comes from the database alone: its providers must never be asked for it.
  const sweeper = withSweeper ? new ChainSweeper(store, db, config, () => { throw new Error('the report must not ask a provider'); }, null) : undefined;
  // Opening a payout asks for finality. Cancelling and rejecting also check both providers for matching transfers.
  const reader = new Proxy({}, { get: (_target, name) => {
    if (name === 'finalized') return () => chain.finalized();
    if (name === 'chainId') return () => chain.chainId();
    if (name === 'blockNumber') return async () => chain.finalizedBlock;
    if (name === 'transfers') return (filter: LogFilter) => chain.transfers(filter);
    return () => { throw new Error('routes never ask a provider for ' + String(name)); };
  } }) as PayoutRpc;
  const payouts = withPayouts ? new ChainPayouts(store, wallet, config, () => ({ primary: reader, secondary: reader }),
    createTreasurySigner(TREASURY_KEY, TREASURY), { sanctions: new SanctionsList(undefined), risk: null }) : undefined;
  const payments = await listen(createPaymentApp(wallet, requestSecret, undefined, withChain ? store : undefined, sweeper, payouts));
  const client = new PaymentClient({ url: payments.url, requestSecret, eventSecret }, credits);
  const app = express();
  installCryptoWallet(app, client, async token => token === 'player' ? { account: { id: player } } : token === 'other' ? { account: { id: other } } : null);
  const site = await listen(app);
  const call = (who: 'player' | 'other', path: string, body?: unknown, headers: Record<string, string> = {}) => fetch(site.url + '/api/crypto-wallet/' + path, {
    method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    headers: { Cookie: 'royal_session=' + who, 'X-Royal-Account-Id': who === 'player' ? player : other, 'Content-Type': 'application/json', ...headers } });
  return { db, store, chain, player, other, payments, call, credits, outbox, client, wallet, config,
    close: async () => { await site.close(); await payments.close(); await gameServer.close(); await db.close(); await gameDb.close(); } };
}

test('the cashier gets its own address, asks for a search, and the found transfer reaches the game balance', async () => {
  const f = await fixture();
  try {
    assert.equal((await fetch(f.payments.url.replace(/\/$/, '') + '/internal/users/' + f.player + '/chain')).status, 401, 'the payment service needs the signature');
    assert.equal((await f.call('player', 'chain', undefined, { 'X-Royal-Account-Id': f.other })).status, 401, 'one player cannot read another');
    const response = await f.call('player', 'chain');
    assert.equal(response.status, 200);
    const snapshot = await response.json() as any;
    const address = checksumAddress(depositAddressForAccount(FACTORY, f.player));
    assert.deepEqual(snapshot.networks, [{ id: 'base-sepolia', name: 'Base Sepolia', paused: false, lookbackMinutes: 60, tokens: [{ symbol: 'USDC', contract: checksumAddress(USDC) }], address,
      addressChangedAt: null, creditAt: 'finalized', test: true }]);
    assert.equal(snapshot.enabled, true); assert.equal(snapshot.minDepositUnits, '1000000'); assert.equal(snapshot.pooledUnits, '0');
    assert.deepEqual([snapshot.searches, snapshot.deposits], [[], []]);
    const money = await (await f.call('player', '')).json() as any;
    assert.equal(money.state, 'enabled', 'the money balance opens with the gateway');

    // Only the network id is accepted from the browser.
    for (const body of [{}, { network: 'base-sepolia', address: '0x1' }, { network: 7 }, { network: 'Base Sepolia' }, '[]']) {
      assert.equal((await f.call('player', 'chain/search', body)).status, 400, JSON.stringify(body));
    }
    const unknown = await f.call('player', 'chain/search', { network: 'arbitrum' });
    assert.equal(unknown.status, 400); assert.equal((await unknown.json() as any).error, 'Неизвестная сеть.');

    f.chain.send(depositAddressForAccount(FACTORY, f.player), 25_000_000n);
    const pressed = await f.call('player', 'chain/search', { network: 'base-sepolia' });
    assert.equal(pressed.status, 200);
    const search = await pressed.json() as any;
    assert.equal(search.network, 'base-sepolia'); assert.equal(search.found, false);
    assert.equal(search.expiresAt - search.startedAt, 24 * 3600_000);
    // The first step finds the transfer, the next one confirms it with the other provider (the real clock moved on in between).
    await f.store.poll(); await new Promise(resolve => setTimeout(resolve, 5)); await f.store.poll();
    await f.outbox.flush();
    assert.equal((await f.credits.snapshot(f.player)).balanceUnits, '25000000', 'credited to the game balance through the signed event');
    const after = await (await f.call('player', 'chain')).json() as any;
    assert.equal(after.deposits.length, 1);
    assert.deepEqual({ ...after.deposits[0], createdAt: 0, operationId: 0 }, { network: 'base-sepolia', networkName: 'Base Sepolia', token: 'USDC', units: '25000000',
      state: 'credited', txHash: hash(1), operationId: 0, createdAt: 0 });
    // The wallet lists the same credit as an operation; the snapshot names it so the cashier shows it once.
    const wallet = await (await f.call('player', '')).json() as any;
    assert.deepEqual(wallet.operations.map((op: any) => op.id), [after.deposits[0].operationId]);
    assert.deepEqual([after.searches[0].found, after.searches[0].active], [true, true]);
  } finally { await f.close(); }
});

test('an account outside the trial sees no address and cannot start a search', async () => {
  const f = await fixture();
  try {
    const snapshot = await (await f.call('other', 'chain')).json() as any;
    assert.equal(snapshot.enabled, false); assert.deepEqual(snapshot.networks, []);
    assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_addresses').get())?.n), 0, 'no address is created for a closed account');
    const refused = await f.call('other', 'chain/search', { network: 'base-sepolia' });
    assert.equal(refused.status, 503);
    assert.equal((await refused.json() as any).error, 'Пополнение криптовалютой пока не подключено для этого аккаунта.');
    assert.equal((await (await f.call('other', '')).json() as any).state, 'disabled');
  } finally { await f.close(); }
});

test('without the gateway the routes answer closed, and without the payment service too', async () => {
  const f = await fixture(false);
  try {
    const snapshot = await (await f.call('player', 'chain')).json() as any;
    assert.deepEqual(snapshot, { enabled: false, minDepositUnits: '1000000', pooledUnits: '0', networks: [], searches: [], deposits: [] });
    assert.equal((await f.call('player', 'chain/search', { network: 'base-sepolia' })).status, 503);
  } finally { await f.close(); }
  const offline = new PaymentClient({ url: '', requestSecret: '', eventSecret: '' }, {} as PaymentCredits);
  assert.equal((await offline.chain(randomUUID()) as any).enabled, false);
  assert.throws(() => offline.chainSearch(randomUUID(), { network: 'base-sepolia' }), /не подключено/);
});

test('a signed request with extra fields is refused by the payment service itself', async () => {
  const f = await fixture();
  try {
    const path = '/internal/users/' + f.player + '/chain/search', body = JSON.stringify({ network: 'base-sepolia', accountId: f.other }), timestamp = String(Date.now());
    const response = await fetch(f.payments.url.replace(/\/$/, '') + path, { method: 'POST', body, headers: { 'Content-Type': 'application/json',
      'x-royal-payments-timestamp': timestamp, 'x-royal-payments-signature': serviceSignature(requestSecret, 'request', timestamp, 'POST', path, body) } });
    assert.equal(response.status, 400);
    assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_watches').get())?.n), 0);
  } finally { await f.close(); }
});

test('production wiring with the gateway switched off: the store answers closed and the money balance stays shut', async () => {
  // Production always builds the store; CHAIN_GATEWAY_ENABLED=false keeps it closed.
  const f = await fixture(true, { enabled: false });
  try {
    const snapshot = await (await f.call('player', 'chain')).json() as any;
    assert.deepEqual(snapshot, { enabled: false, minDepositUnits: '1000000', pooledUnits: '0', networks: [], searches: [], deposits: [] });
    const search = await f.call('player', 'chain/search', { network: 'base-sepolia' });
    assert.equal(search.status, 503);
    assert.match((await search.json() as any).error, /не подключено/);
    assert.equal(((await (await f.call('player', '')).json()) as any).state, 'disabled');
    assert.equal(Number((await f.db.prepare('SELECT count(*) AS n FROM chain_addresses').get())?.n), 0, 'no address is derived for anyone');
  } finally { await f.close(); }
});

test('the owner status carries the sweep of each network, recent sweeps and frozen addresses, without provider addresses', async () => {
  const owner = randomUUID(), previous = process.env.FINANCE_ADMIN_ACCOUNT_IDS;
  process.env.FINANCE_ADMIN_ACCOUNT_IDS = owner;
  const PAYER = '0x9a9e000000000000000000000000000000000009', TREASURY = '0x7ea5000000000000000000000000000000000007';
  const base: ChainNetwork = { id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD' as const }], primaryRpc: 'https://a.example', secondaryRpc: 'https://b.example',
    dailyRequestBudget: { primary: 100_000, secondary: 100_000 }, depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 } };
  const sweep: ChainSweepSettings = { enabled: false, treasury: TREASURY, txType: 'eip1559', l1Fee: 'op-stack', maxFeeWei: 500_000_000n, minTipWei: 1_000_000n,
    nativeUsdCents: 1_000_000n, maxFeeShareBps: 100, batchUnits: 100_000_000n, maxWaitMs: 72 * 3_600_000, maxAddresses: 50, lowGasWei: 10n ** 16n, symbol: 'ETH' };
  const f = await fixture(true, { gasPayer: PAYER, networks: [{ ...base, sweep }] }, true);
  try {
    f.chain.send(depositAddressForAccount(FACTORY, f.player), 25_000_000n);
    await f.store.requestSearch(f.player, 'base-sepolia');
    await f.store.poll(); await new Promise(resolve => setTimeout(resolve, 5)); await f.store.poll();
    const status = await f.client.admin('chain-status', owner, {}) as any;
    const n = status.networks[0].sweep;
    assert.deepEqual([n.enabled, n.payer, n.treasury, n.symbol, n.batchUnits, n.maxWaitHours, n.maxFeeGwei, n.wait], [false, PAYER, TREASURY, 'ETH', '100000000', 72,
      '0.5', { reason: 'off', since: null, until: null }]);
    assert.deepEqual(n.waiting, [{ token: 'USDC', units: '25000000', addresses: 1, oldestAt: n.waiting[0].oldestAt }], 'credited money waits on the address');
    assert.deepEqual([n.open, n.frozen, n.key, n.week, n.gas.balanceWei, n.gas.lowWei], [null, { count: 0, recent: 0, emptied: 0 }, { recent: 0 },
      { sweeps: 0, units: '0', feeWei: '0' }, null, '10000000000000000']);
    assert.deepEqual([status.sweeps, status.frozen], [[], []]);
    const text = JSON.stringify(status);
    assert.ok(!text.includes('https://') && !text.includes('a.example') && !text.includes('b.example'), 'provider addresses stay on the payment service');
  } finally {
    if (previous === undefined) delete process.env.FINANCE_ADMIN_ACCOUNT_IDS; else process.env.FINANCE_ADMIN_ACCOUNT_IDS = previous;
    await f.close();
  }
});

test('the owner reads the gateway status and resumes a halted network through the signed admin route', async () => {
  const owner = randomUUID(), previous = process.env.FINANCE_ADMIN_ACCOUNT_IDS;
  process.env.FINANCE_ADMIN_ACCOUNT_IDS = owner;
  const f = await fixture(), bare = await fixture(false);
  try {
    const path = '/internal/admin/chain-status', body = JSON.stringify({ actorId: owner, value: {} });
    const unsigned = await fetch(f.payments.url.replace(/\/$/, '') + path, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
    assert.equal(unsigned.status, 401, 'the payment service needs the signature');
    const refused = (status: number) => (error: any) => error.status === status;
    await assert.rejects(f.client.admin('chain-status', f.player, {}), refused(403), 'only the owner');
    await assert.rejects(f.client.admin('chain-status', owner, { x: 1 }), refused(400));
    await assert.rejects(f.client.admin('chain-status', owner, []), refused(400));

    await f.db.prepare(`INSERT INTO chain_networks(network,halted_reason,halted_at,halt_seq,updated_at) VALUES ('base-sepolia','provider chain id mismatch',?,1,?)
      ON CONFLICT (network) DO UPDATE SET halted_reason=excluded.halted_reason,halted_at=excluded.halted_at,halt_seq=1`).run(1000, 1000);
    const status = await f.client.admin('chain-status', owner, {}) as any;
    assert.equal(status.enabled, true);
    assert.deepEqual(status.networks.map((n: any) => [n.id, n.halt]), [['base-sepolia', { seq: 1, kind: 'chain-id', reason: 'provider chain id mismatch', at: 1000 }]]);
    assert.ok(!JSON.stringify(status).includes('https://'), 'provider addresses stay on the payment service');

    const commandId = randomUUID(), value = { commandId, network: 'base-sepolia', haltSeq: 1, reason: 'Проверил адреса провайдеров' };
    await assert.rejects(f.client.admin('chain-resume', owner, { ...value, playerId: f.player }), refused(400));
    await assert.rejects(f.client.admin('chain-resume', owner, { ...value, network: 'arbitrum' }),
      (error: any) => error.status === 400 && error.message === 'Неизвестная сеть.');
    await assert.rejects(f.client.admin('chain-resume', f.player, value), refused(403));
    assert.deepEqual(await f.client.admin('chain-resume', owner, value), { network: 'base-sepolia', haltSeq: 1, resumed: true, replayed: false });
    assert.deepEqual(await f.client.admin('chain-resume', owner, value), { network: 'base-sepolia', haltSeq: 1, resumed: true, replayed: true });
    assert.equal((await f.client.admin('chain-status', owner, {}) as any).networks[0].halt, null);

    const off = await bare.client.admin('chain-status', owner, {}) as any;
    assert.deepEqual([off.enabled, off.networks, off.reviews, off.alerts, off.reviewTotal, off.unsavedAlerts], [false, [], [], [], 0, 0]);
    await assert.rejects(bare.client.admin('chain-resume', owner, value), (error: any) => error.status === 503 && /не подключён/.test(error.message));
  } finally {
    if (previous === undefined) delete process.env.FINANCE_ADMIN_ACCOUNT_IDS; else process.env.FINANCE_ADMIN_ACCOUNT_IDS = previous;
    await f.close(); await bare.close();
  }
});

test('the player asks for a payout through the game route, sees it, cancels it; the owner approves and rejects through the signed admin route', async () => {
  const owner = randomUUID(), previous = process.env.FINANCE_ADMIN_ACCOUNT_IDS;
  process.env.FINANCE_ADMIN_ACCOUNT_IDS = owner;
  const f = await fixture(true, {}, false, true), bare = await fixture(false);
  try {
    await f.wallet.creditChainDeposit(f.player, randomUUID(), 'base-sepolia:' + hash(77) + ':0', '300000000', { currency: 'usdc' }, async () => {});
    const list = await (await f.call('player', 'chain/payouts')).json() as any;
    assert.equal(list.enabled, true);
    assert.deepEqual(list.networks, [{ id: 'base-sepolia', name: 'Base Sepolia', tokens: ['USDC'], minUnits: '1000000', maxUnits: '500000000',
      dailyUnits: '1000000000', leftUnits: '1000000000', dailyWithdrawals: 1, withdrawalsLeft: 1, manualApproval: true, test: true }]);
    const destination = '0x52908400098527886E0F7030069857D2E4169EE7';
    const body = { id: randomUUID(), network: 'base-sepolia', token: 'USDC', address: destination, amountUnits: '20000000' };
    for (const bad of [{ ...body, extra: 1 }, { ...body, amountUnits: 20 }, { ...body, address: destination.toLowerCase().replace('e0f', 'E0f') }, '[]']) {
      assert.equal((await f.call('player', 'chain/payouts', bad)).status, 400, JSON.stringify(bad));
    }
    const created = await f.call('player', 'chain/payouts', body);
    assert.equal(created.status, 200);
    const payout = await created.json() as any;
    assert.deepEqual([payout.state, payout.address, payout.units, payout.cancellable, payout.fundUnits], ['checking', destination, '20000000', true, undefined]);
    assert.deepEqual(await (await f.call('player', 'chain/payouts', body)).json(), payout, 'the same request again answers the same payout');
    const next = await f.call('player', 'chain/payouts', { ...body, id: randomUUID() });
    assert.equal(next.status, 409);
    assert.match((await next.json() as any).error, /количество выводов/);
    const held = await (await f.call('player', 'chain/payouts')).json() as any;
    assert.equal(held.networks[0].withdrawalsLeft, 0);
    assert.equal(held.networks[0].leftUnits, '0');
    assert.equal((await f.call('other', 'chain/payouts', { ...body, id: randomUUID() })).status, 503, 'outside the trial');
    assert.equal((await f.call('other', 'chain/payouts/' + payout.id + '/cancel', {})).status, 404, 'one player cannot cancel another');
    const cancelled = await (await f.call('player', 'chain/payouts/' + payout.id + '/cancel', {})).json() as any;
    assert.equal(cancelled.state, 'cancelled');
    assert.equal((await f.call('player', 'chain/payouts/' + payout.id + '/cancel', { reason: 'x' })).status, 400);
    // «Не отправлять заявку» through the game route: a request without a payout is voided and refused later, one with a payout answers it.
    const lostId = randomUUID();
    assert.deepEqual(await (await f.call('player', 'chain/payouts/' + lostId + '/void', {})).json(), { voided: true, payout: null });
    const late = await f.call('player', 'chain/payouts', { ...body, id: lostId });
    assert.equal(late.status, 409);
    assert.equal((await late.json() as any).error, 'Эта заявка отменена, вывода по ней не будет. Создай новую заявку.');
    assert.deepEqual(await (await f.call('player', 'chain/payouts/' + payout.id + '/void', {})).json(), { voided: false, payout: cancelled });
    const foreign = await f.call('other', 'chain/payouts/' + payout.id + '/void', {});
    assert.equal(foreign.status, 409, 'one player cannot void or see another player\'s request');
    assert.equal((await foreign.json() as any).error, 'Номер заявки уже использован.');
    for (const [path, bad] of [[lostId, { reason: 'x' }], ['not-a-request', {}], [lostId, '[]']] as const) {
      assert.equal((await f.call('player', 'chain/payouts/' + path + '/void', bad)).status, 400, path + ' ' + JSON.stringify(bad));
    }

    // Exercise the two pre-existing approvals that an owner may still need to process.
    f.config.playerDailyWithdrawals = 2;
    // A payout above the automatic limit waits for the owner once checked; here the row is put there as the worker would.
    const big = await (await f.call('player', 'chain/payouts', { ...body, id: randomUUID(), amountUnits: '150000000' })).json() as any;
    const small = await (await f.call('player', 'chain/payouts', { ...body, id: randomUUID(), amountUnits: '10000000' })).json() as any;
    await f.db.prepare(`UPDATE chain_payouts SET state='approval',review='["amount"]' WHERE id IN (?,?)`).run(big.id, small.id);
    f.config.playerDailyWithdrawals = 1;
    const status = await f.client.admin('chain-status', owner, {}) as any;
    assert.deepEqual(status.payouts.approvals.map((p: any) => p.id).sort(), [big.id, small.id].sort());
    assert.ok(!JSON.stringify(status).includes('https://'), 'provider addresses stay on the payment service');
    const refused = (code: number) => (error: any) => error.status === code;
    const approve = { commandId: randomUUID(), payoutId: big.id, playerId: f.player, reason: 'Игрок проверен вручную' };
    await assert.rejects(f.client.admin('chain-payout-approve', f.player, approve), refused(403), 'only the owner');
    await assert.rejects(f.client.admin('chain-payout-approve', owner, { ...approve, playerId: f.other }), refused(404));
    await assert.rejects(f.client.admin('chain-payout-approve', owner, { ...approve, reason: 'x' }), refused(400));
    assert.equal((await f.client.admin('chain-payout-approve', owner, approve) as any).payout.state, 'queued');
    assert.equal((await f.client.admin('chain-payout-approve', owner, approve) as any).replayed, true);
    const reject = { commandId: randomUUID(), payoutId: small.id, playerId: f.player, reason: 'Адрес не принадлежит игроку' };
    assert.equal((await f.client.admin('chain-payout-reject', owner, reject) as any).payout.state, 'rejected');
    const after = await (await f.call('player', 'chain/payouts')).json() as any;
    assert.deepEqual(after.payouts.map((p: any) => [p.id, p.state]).sort(), [[payout.id, 'cancelled'], [big.id, 'processing'], [small.id, 'rejected']].sort());
    const money = (await f.db.prepare('SELECT balance_units,reserved_units FROM crypto_wallets WHERE account_id=?').get(f.player))!;
    assert.deepEqual([String(money.balance_units), String(money.reserved_units)], ['150000000', '150000000'], 'the approved payout stays reserved, the others came back');
    const resume = { commandId: randomUUID(), network: 'base-sepolia', stopSeq: 1, reason: 'Проверил кошелёк казино' };
    await assert.rejects(f.client.admin('chain-payout-resume', owner, resume), (error: any) => error.status === 409);
    // «Лимиты кассы»: the owner's number reaches the player's cashier with the next answer.
    const before = status.limits.values.find((v: any) => v.name === 'payout-min');
    const limit = { commandId: randomUUID(), name: 'payout-min', network: 'base-sepolia', fromUnits: before.units, units: '7000000', reason: 'Проверка' };
    await assert.rejects(f.client.admin('chain-limit-set', f.player, limit), refused(403), 'only the owner');
    await assert.rejects(f.client.admin('chain-limit-set', owner, { ...limit, units: '1' }), refused(400));
    assert.deepEqual([(await f.client.admin('chain-limit-set', owner, limit) as any).replayed, (await f.client.admin('chain-limit-set', owner, limit) as any).replayed], [false, true]);
    assert.equal((await (await f.call('player', 'chain/payouts')).json() as any).networks[0].minUnits, '7000000');
    await assert.rejects(f.client.admin('chain-limit-set', owner, { ...limit, commandId: randomUUID() }), refused(409), 'a stale number');
    // Marking a payout paid and cancelling a stuck one go through the same signed route, for the owner only.
    const mark = { commandId: randomUUID(), payoutId: small.id, playerId: f.player, txHash: hash(5), reason: 'Перевод найден в сети' };
    await assert.rejects(f.client.admin('chain-payout-mark-paid', f.player, mark), refused(403), 'only the owner');
    await assert.rejects(f.client.admin('chain-payout-mark-paid', owner, { ...mark, txHash: '0x12' }), refused(400));
    await assert.rejects(f.client.admin('chain-payout-mark-paid', owner, mark), (error: any) => error.status === 409 && /не отправляется и не завершён/.test(error.message));
    const stuck = { commandId: randomUUID(), payoutId: big.id, playerId: f.player, reason: 'Вывод завис надолго' };
    await assert.rejects(f.client.admin('chain-payout-cancel-stuck', f.player, stuck), refused(403), 'only the owner');
    await assert.rejects(f.client.admin('chain-payout-cancel-stuck', owner, stuck), (error: any) => error.status === 409 && /не попал в блок/.test(error.message));
    // The payout in flight is in the owner's report with its own row, whatever the list of recent payouts holds.
    await f.db.prepare(`UPDATE chain_payouts SET state='sending',nonce=0,treasury=?,gas_limit=65000,tx_type=2,round=1,signed_at=? WHERE id=?`)
      .run(TREASURY, Date.now() - 7_200_000, big.id);
    const flying = (await f.client.admin('chain-status', owner, {}) as any).payouts.networks[0].queue.inflight;
    assert.equal(flying.id, big.id);
    assert.deepEqual([flying.payout.id, flying.payout.playerId, flying.payout.address, flying.payout.units, flying.payout.token, flying.payout.state,
      flying.payout.createdAt, flying.payout.signed, flying.payout.cancelRequestedAt], [big.id, f.player, destination, '150000000', 'USDC', 'sending', big.createdAt, true, null]);

    const off = await bare.client.admin('chain-status', owner, {}) as any;
    assert.equal(off.payouts, undefined);
    await assert.rejects(bare.client.admin('chain-payout-approve', owner, approve), (error: any) => error.status === 503 && /не подключён/.test(error.message));
    await assert.rejects(bare.client.admin('chain-payout-mark-paid', owner, mark), (error: any) => error.status === 503 && /не подключён/.test(error.message));
    await assert.rejects(bare.client.admin('chain-payout-cancel-stuck', owner, stuck), (error: any) => error.status === 503 && /не подключён/.test(error.message));
    assert.deepEqual(await (await bare.call('player', 'chain/payouts')).json(), { enabled: false, networks: [], payouts: [] });
    assert.equal((await bare.call('player', 'chain/payouts', body)).status, 503);
    assert.equal((await bare.call('player', 'chain/payouts/' + randomUUID() + '/void', {})).status, 503);
  } finally {
    if (previous === undefined) delete process.env.FINANCE_ADMIN_ACCOUNT_IDS; else process.env.FINANCE_ADMIN_ACCOUNT_IDS = previous;
    await f.close(); await bare.close();
  }
});
