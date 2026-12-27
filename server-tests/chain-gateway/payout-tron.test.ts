import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { pad, selector } from './evm-node';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import type { ChainGatewayConfig, ChainNetwork, ChainPayoutSettings } from '../../server/chain-gateway/config';
import { ChainDepositStore, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import { depositAddressOn } from '../../server/chain-gateway/family';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import type { ChainReader } from '../../server/chain-gateway/rpc';
import type { PayoutSigner } from '../../server/chain-gateway/signer';
import { createSigningServerSigner } from '../../server/chain-gateway/signing-server';
import { createSigningApp } from '../../server/payout-signer/app';
import { SigningLedger } from '../../server/payout-signer/ledger';
import { signingNetworks } from '../../server/payout-signer/policy';
import { ONLY_SENDER_SQL } from '../../server/chain-gateway/sender-schema';
import { tronSkipCall } from '../../server/chain-gateway/transaction';
import { SUN, TRON_TX_MS, readTronSigned, tronAddress, tronDigest, tronSigned } from '../../server/chain-gateway/tron';
import { TronClient } from '../../server/chain-gateway/tron-rpc';
import { vaultPayCall } from '../../server/chain-gateway/vault';
import { GAS, PAYER, SENDER, TRX, USD, VAULT_DELAY, mintCall, ownerOrder, tronChain, wallet as walletOf, type VaultLimits, wrongTime } from './tron-fixture';

// Payouts end to end on the local node of TRON: the vault as compiled, real signatures, the real client. The ledger and the rows are real.

const MINUTE = 60_000, HOUR = 60 * MINUTE, START = Date.UTC(2026, 11, 25, 12), URL = 'https://tron.example/KEY';
const DESTINATION = walletOf('player').address, OTHER = walletOf('another player').address, NEXT = walletOf('next payer');
const PAYOUT: Omit<ChainPayoutSettings, 'treasury' | 'safe'> = { enabled: true, minUnits: USD, maxUnits: 500n * USD, playerDailyUnits: 1000n * USD, casinoDailyUnits: 2000n * USD,
  autoApproveUnits: 0n, riskReviewScore: 70, risk: 'testnet-skip', txType: 'tron', maxFeeWei: 210n * SUN, minTipWei: 0n, lowGasWei: 100n * TRX * SUN, symbol: 'TRX' };
const databases: PostgresDatabase[] = [];
afterEach(async () => { for (const db of databases.splice(0)) { await db.dropSchema().catch(() => {}); await db.close(); } });

async function setup(o: { payerSun?: bigint; held?: bigint; limits?: Partial<VaultLimits>; payout?: Partial<ChainPayoutSettings>; delay?: number } = {}) {
  const funded: [string, bigint][] = [[PAYER.address, o.payerSun ?? 5_000n * TRX], [SENDER.address, 5_000n * TRX], [NEXT.address, 5_000n * TRX]];
  const chain = await tronChain({ start: START, funded, limits: o.limits, ...(o.delay === undefined ? {} : { delay: o.delay }) }), { node, usdt, vault, factory } = chain;
  const db = new PostgresDatabase(':memory:');
  databases.push(db);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  let clock = START, deposits = 0;
  const wallet = new CryptoStore(db, outbox.ready, () => clock, change => outbox.record(change), true);
  const network: ChainNetwork = { id: 'tron-nile', name: 'TRON', chainId: node.chainId, factory, treasury: vault, blockSeconds: 3, maxBlockRange: 5000, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDT', contract: usdt, decimals: 6, currency: 'USD', blacklist: 'usdt' }], primaryRpc: URL, secondaryRpc: URL,
    dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 }, depositRisk: { mode: 'testnet-skip', holdScore: 71 },
    payout: { ...PAYOUT, treasury: vault, safe: { module: vault, delay: VAULT_DELAY }, ...o.payout } };
  const config: ChainGatewayConfig = { enabled: true, minDepositUnits: USD, gasPayer: GAS.address, networks: [network], playerDailyWithdrawals: 3 };
  const refuse = new Proxy({}, { get: () => () => { throw new Error('payouts never read through the scanner'); } }) as ChainReader;
  const lag = { primary: 0n, secondary: 0n }, lose = { primary: 0, secondary: 0 }, ahead = { primary: 0, secondary: 0 };
  const client = (role: 'primary' | 'secondary') => new TronClient(URL, { fetcher: wrongTime(node.fetcher(() => lag[role], () => lose[role] > 0 && lose[role]-- > 0), () => ahead[role]) });
  const alerts: ChainAlertInput[] = [], lines: string[] = [];
  const store = new ChainDepositStore(wallet, config, () => ({ primary: refuse, secondary: refuse }), () => clock, line => lines.push(line));
  const report = store.report.bind(store);
  store.report = (alert, message, gated) => { alerts.push(alert); lines.push(message); report(alert, message, gated); };
  await store.ready;
  const f = {
    ...chain, db, wallet, network, alerts, lines, lag, lose, ahead, store,
    get now() { return clock; },
    advance(ms: number) { clock += ms; },
    make(signer: PayoutSigner = PAYER.signer) {
      const clients = { primary: client('primary'), secondary: client('secondary') };
      return new ChainPayouts(store, wallet, config, () => clients, signer, { sanctions: new SanctionsList(undefined, () => clock), risk: null }, () => clock, line => lines.push(line));
    },
    payouts: undefined as unknown as ChainPayouts,
    async player(units = 1000n * USD) {
      const id = randomUUID();
      await db.prepare('INSERT INTO accounts VALUES (?)').run(id);
      await wallet.creditChainDeposit(id, randomUUID(), `${network.id}:0x${(++deposits).toString(16).padStart(64, '0')}:0`, String(units), { currency: 'usdt' }, async () => {});
      return id;
    },
    block: (calls: Parameters<typeof node.mine>[0] = []) => node.mine(calls, Math.floor(clock / 1000)),
    /** A step of the worker and, `ms` later, a block that is final at once. */
    async tick(ms = 2 * MINUTE) { clock += ms; await f.payouts.step(); await f.block(); node.finalize(); },
    async drive(steps = 5, ms?: number) { for (let i = 0; i < steps; i++) await f.tick(ms); },
    async request(player: string, units: bigint, address = tronAddress(DESTINATION)) {
      const { id } = await f.payouts.create(player, { id: randomUUID(), network: network.id, token: 'USDT', address, amountUnits: String(units) });
      await f.tick(MINUTE);
      return { id, command: () => ({ payoutId: id, playerId: player, commandId: randomUUID(), reason: 'Проверено владельцем' }) };
    },
    approve: (command: object) => f.payouts.decide(ACTOR, 'approve', command),
    /** A request the owner approved at once. */
    async approved(player: string, units: bigint, address?: string) { const made = await f.request(player, units, address); await f.approve(made.command()); return made; },
    owner: async (data: string) => { await f.block([await ownerOrder(node, vault, vault, data, BigInt(Math.floor(clock / 1000)) + 600n)]); node.finalize(); },
    /** A transaction of `key` with the vault, sent past the service. */
    async outside(data: string, key = PAYER) {
      const call = { owner: key.address, to: vault, data, feeLimit: 100n * TRX, ...await client('primary').reference() };
      assert.equal((await node.broadcast(tronSigned(call, key.signer.sign(tronDigest(call))).slice(2))).result, true);
    },
    row: async (id: string) => (await db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!,
    txs: (id: string) => db.prepare('SELECT * FROM chain_payout_txs WHERE payout_id=? ORDER BY round,attempt').all(id),
    ends: async (id: string) => (await f.txs(id)).map(tx => Number(readTronSigned(String(tx.raw))!.call.expiration)),
    balance: async (player: string) => {
      const row = (await db.prepare('SELECT balance_units,reserved_units FROM crypto_wallets WHERE account_id=?').get(player))!;
      return { available: BigInt(row.balance_units) / USD, reserved: BigInt(row.reserved_units) / USD };
    },
    paid: async (address = DESTINATION) => await node.tokenBalance(usdt, address) / USD,
    sequence: () => client('primary').nonce(vault, 'latest'),
    paused: async () => BigInt((await node.simulate(PAYER.address, vault, selector('paused()'))).value) === 1n,
    card: async () => (await f.payouts.decorate({ enabled: true, generatedAt: 0, day: '', resetAt: 0, networks: [], reviews: [], reviewTotal: 0, alerts: [], unsavedAlerts: 0 })).payouts!.networks[0],
    stop: async () => (await db.prepare('SELECT stopped_reason,pause_state FROM chain_payout_networks WHERE network=?').get(network.id)) ?? null,
    codes: (code?: string) => code ? alerts.filter(a => a.code === code) : alerts.map(a => a.code),
  };
  f.payouts = f.make();
  await f.block([mintCall(usdt, vault, o.held ?? 2_000n * USD)]);
  node.finalize();
  await f.payouts.step();
  return f;
}
const ACTOR = randomUUID();

test('two payouts from the vault: by its numbers, to the address as TRON writes it, each paid once, with the fee the network took', async () => {
  const f = await setup(), player = await f.player();
  assert.equal((await f.card()).safe?.check.status, 'ok', f.lines.join('\n'));
  const first = await f.request(player, 100n * USD);
  assert.deepEqual([(await f.row(first.id)).state, (await f.row(first.id)).address], ['approval', DESTINATION]);
  const coin = await f.node.balance(PAYER.address);
  // Both answers of the network are lost: the bytes sent again are the same.
  f.lose.primary = f.lose.secondary = 1;
  await f.approve(first.command());
  await f.drive(4);
  const row = await f.row(first.id), [tx] = await f.txs(first.id);
  assert.deepEqual([row.state, Number(row.nonce), row.treasury, row.sender, Number(row.tx_type)], ['paid', 0, f.vault, PAYER.address, 41], f.lines.join('\n'));
  assert.equal((await f.txs(first.id)).length, 1);
  assert.equal(BigInt(row.fee_wei), (coin - await f.node.balance(PAYER.address)) * SUN, 'the fee is what the key lost');
  assert.equal(readTronSigned(String(tx.raw))!.call.feeLimit, BigInt(tx.gas_limit) * 100n, 'at the one price of the network');
  const second = await f.approved(player, 50n * USD, tronAddress(OTHER));
  await f.drive(4);
  assert.deepEqual([(await f.row(second.id)).state, Number((await f.row(second.id)).nonce), await f.sequence()], ['paid', 1, 2n], f.lines.join('\n'));
  assert.deepEqual([await f.paid(), await f.paid(OTHER), await f.node.tokenBalance(f.usdt, f.vault) / USD], [100n, 50n, 1850n]);
  assert.deepEqual(await f.balance(player), { available: 850n, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
  const shown = await f.payouts.player(player);
  assert.deepEqual(shown.payouts.map(p => p.address).sort(), [tronAddress(DESTINATION), tronAddress(OTHER)].sort());
  assert.deepEqual(f.codes(), ['payout-approval', 'payout-approval']);
});

test('the address of a withdrawal: only the form of TRON, no mistyped letter, no address of the casino', async () => {
  const f = await setup(), player = await f.player();
  const ask = (address: string) => f.payouts.create(player, { id: randomUUID(), network: 'tron-nile', token: 'USDT', address, amountUnits: String(10n * USD) });
  const good = tronAddress(DESTINATION), at = good[20] === 'x' ? 'y' : 'x';
  await assert.rejects(ask(DESTINATION), /начинается с T и содержит 34 символа/);
  await assert.rejects(ask(good.slice(0, 33)), /начинается с T и содержит 34 символа/);
  await assert.rejects(ask(good.slice(0, 20) + at + good.slice(21)), /не сходится контрольная сумма/);
  for (const own of [f.vault, f.factory, f.usdt, PAYER.address, GAS.address, depositAddressOn(f.network, player, 0)]) {
    await assert.rejects(ask(tronAddress(own)), /На этот адрес вывести нельзя/);
  }
  assert.deepEqual(await f.balance(player), { available: 1000n, reserved: 0n });
  // The same request again is the same payout, another address under its number is not.
  const id = randomUUID(), body = { id, network: 'tron-nile', token: 'USDT', address: good, amountUnits: String(10n * USD) };
  assert.equal((await f.payouts.create(player, body)).id, id);
  assert.equal((await f.payouts.create(player, body)).id, id);
  await assert.rejects(f.payouts.create(player, { ...body, address: tronAddress(OTHER) }), /уже использован/);
});

test('a payment left out of every block is signed anew only once its end is final at both providers, and the money goes once', async () => {
  const f = await setup(), player = await f.player(), release = f.node.hold();
  const { id } = await f.approved(player, 100n * USD);
  await f.tick(MINUTE);
  const [end] = await f.ends(id);
  assert.equal((await f.row(id)).state, 'sending');
  // Past its end by our clock and by one provider, but the other still has final blocks before it.
  f.lag.secondary = 3n;
  while (f.now < end + 2 * MINUTE) await f.tick(MINUTE);
  assert.equal((await f.txs(id)).length, 1, 'one attempt while the other may still get into a block');
  f.lag.secondary = 0n;
  await f.drive(2);
  const ends = await f.ends(id);
  assert.equal(ends.length, 2, f.lines.join('\n'));
  assert.ok(ends[1] >= ends[0] + Number(TRON_TX_MS));
  release();
  await f.drive(4);
  assert.deepEqual([(await f.row(id)).state, await f.paid(), await f.sequence()], ['paid', 100n, 1n], f.lines.join('\n'));
  assert.equal((await f.row(id)).final_hash, (await f.txs(id))[1].hash);
  assert.deepEqual(await f.balance(player), { available: 900n, reserved: 0n });
});

test('a node with a wrong time: a payment is never signed with an end that is far away, and goes by the other node', async () => {
  const f = await setup(), player = await f.player(), YEAR = 365 * 86_400;
  f.ahead.primary = f.ahead.secondary = YEAR;
  const { id } = await f.approved(player, 40n * USD);
  await f.drive(3);
  assert.deepEqual([(await f.txs(id)).length, (await f.row(id)).state], [0, 'queued'], f.lines.join('\n'));
  f.ahead.secondary = 0;
  await f.drive(8);
  assert.deepEqual([(await f.txs(id)).length, (await f.row(id)).state, await f.paid()], [1, 'paid', 40n], f.lines.join('\n'));
});

test('a payment that failed in a block for want of energy used no number: it is made again after its end', async () => {
  const f = await setup(), player = await f.player(), release = f.node.hold();
  const { id } = await f.approved(player, 100n * USD);
  await f.tick(MINUTE);
  // The price of energy doubles before the block: the fee limit buys half of it.
  f.node.energyPrice = 200n;
  release();
  await f.drive(2, MINUTE);
  const [tx] = await f.txs(id);
  assert.equal((await f.node.rpc('eth_getTransactionReceipt', [tx.hash]) as { status: string }).status, '0x0');
  assert.deepEqual([(await f.row(id)).state, await f.sequence(), await f.paid()], ['sending', 0n, 0n]);
  await f.drive(12);
  const row = await f.row(id), attempts = await f.txs(id);
  assert.deepEqual([row.state, attempts.length, await f.paid(), await f.sequence()], ['paid', 2, 100n, 1n], f.lines.join('\n'));
  assert.equal(BigInt(attempts[1].max_fee_wei), 200n * SUN);
  assert.equal(Number(row.gas_limit), Number(attempts[1].gas_limit));
});

test('the vault refuses a signed payment in its block: the number is used, the money returns, the next payout goes', async () => {
  const f = await setup(), player = await f.player(), release = f.node.hold();
  const { id } = await f.approved(player, 100n * USD);
  await f.tick(MINUTE);
  // The issuer froze the vault after the payment was signed.
  const freeze = (value: bigint) => ({ to: f.usdt, data: selector('setBlacklisted(address,bool)') + pad(f.vault) + pad(value) });
  await f.block([freeze(1n)]);
  release();
  await f.drive(4);
  const row = await f.row(id);
  assert.deepEqual([row.state, row.end_reason, await f.sequence(), await f.paid()], ['failed', 'reverted', 1n, 0n], f.lines.join('\n'));
  assert.deepEqual(await f.balance(player), { available: 1000n, reserved: 0n });
  assert.equal(f.codes('payout-reverted').length, 1);
  await f.block([freeze(0n)]);
  const next = await f.approved(player, 20n * USD, tronAddress(OTHER));
  await f.drive(4);
  assert.deepEqual([(await f.row(next.id)).state, Number((await f.row(next.id)).nonce)], ['paid', 1], f.lines.join('\n'));
});

test('a payment the vault would refuse now is not signed again: it returns to the owner, who may approve it later', async () => {
  const f = await setup({ delay: 60, payout: {} }), player = await f.player(), release = f.node.hold();
  // The settings expect another delay of the vault, which only the full check sees.
  assert.equal((await f.card()).safe?.check.cause, 'delay');
  f.network.payout!.safe!.delay = 60;
  f.payouts = f.make();
  await f.tick();
  const { id, command } = await f.approved(player, 100n * USD);
  await f.tick(MINUTE);
  assert.equal((await f.row(id)).state, 'sending', f.lines.join('\n'));
  await f.owner(selector('pause()'));
  await f.drive(8);
  let row = await f.row(id);
  assert.deepEqual([row.state, row.review, row.nonce, (await f.txs(id)).length], ['approval', '["expired"]', null, 1], f.lines.join('\n'));
  assert.deepEqual(await f.balance(player), { available: 900n, reserved: 100n });
  assert.deepEqual(f.codes('payout-approval').map(a => a.params?.reasons), ['manual', 'expired']);
  release();
  // The owners lift the pause; the payout approved again takes the same number.
  const limits = { minimum: USD, maximum: 500n * USD, playerDay: 1000n * USD, casinoDay: 2000n * USD, reserve: 100n * USD, withdrawals: 3n, singleBps: 5000n, playerBps: 6000n, casinoBps: 9000n };
  await f.owner(selector('schedule((uint128,uint128,uint128,uint128,uint128,uint16,uint16,uint16,uint16),bool)') + Object.values(limits).map(v => pad(v)).join('') + pad(1n));
  f.advance(2 * MINUTE);
  await f.owner(selector('applyPending()'));
  assert.equal(await f.paused(), false);
  f.advance(HOUR);
  await f.tick();
  await f.approve(command());
  await f.drive(5);
  row = await f.row(id);
  assert.deepEqual([row.state, Number(row.nonce), await f.paid(), await f.sequence()], ['paid', 0, 100n, 1n], f.lines.join('\n'));
});

test('the owner cancels a payment stuck for an hour: the vault skips its number and the money returns', async () => {
  const f = await setup(), player = await f.player(), release = f.node.hold();
  const { id, command } = await f.approved(player, 100n * USD);
  await f.drive(35);
  assert.ok((await f.txs(id)).length > 1);
  await f.payouts.cancelStuck(ACTOR, command());
  await f.tick(MINUTE);
  const attempts = await f.txs(id), cancel = attempts.at(-1)!;
  assert.equal(cancel.kind, 'cancel', f.lines.join('\n'));
  assert.equal(readTronSigned(String(cancel.raw))!.call.data, tronSkipCall(0n));
  release();
  await f.drive(5);
  const row = await f.row(id);
  // The payment signed before may still be the first of the two in a block; then it is paid and nothing returns.
  if (row.state === 'paid') assert.deepEqual([await f.paid(), await f.balance(player)], [100n, { available: 900n, reserved: 0n }]);
  else assert.deepEqual([row.state, row.end_reason, await f.paid(), await f.balance(player)], ['cancelled', 'owner-cancel', 0n, { available: 1000n, reserved: 0n }], f.lines.join('\n'));
  assert.equal(await f.sequence(), 1n);
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
});

test('a cancel that no block took is signed again after its end, and the money returns', async () => {
  const f = await setup(), player = await f.player(), release = f.node.hold();
  const { id, command } = await f.approved(player, 100n * USD);
  // Every payment is over by the time of the cancel: the price is above the ceiling, so none is signed.
  await f.tick(MINUTE);
  f.node.energyPrice = 300n;
  await f.drive(40);
  assert.equal((await f.txs(id)).length, 1);
  assert.ok(f.codes('payout-fee').length >= 1);
  f.node.energyPrice = 100n;
  f.network.payout!.enabled = false;
  await f.payouts.cancelStuck(ACTOR, command());
  await f.drive(8);
  const cancels = (await f.txs(id)).filter(tx => tx.kind === 'cancel');
  assert.ok(cancels.length >= 2, f.lines.join('\n'));
  release();
  await f.drive(5);
  assert.deepEqual([(await f.row(id)).state, await f.balance(player), await f.paid(), await f.sequence()], ['cancelled', { available: 1000n, reserved: 0n }, 0n, 1n], f.lines.join('\n'));
});

test('a number taken past the service: payouts stop, and the key pauses the vault itself', async () => {
  const f = await setup(), player = await f.player();
  const first = await f.approved(player, 100n * USD);
  await f.drive(4);
  assert.equal((await f.row(first.id)).state, 'paid');
  await f.outside(tronSkipCall(1n));
  await f.block(); f.node.finalize();
  const second = await f.approved(player, 50n * USD);
  await f.drive(4);
  assert.deepEqual([(await f.row(second.id)).state, await f.paid()], ['queued', 100n]);
  assert.deepEqual(await f.stop(), { stopped_reason: 'foreign transaction at nonce 1', pause_state: 'paused' }, f.lines.join('\n'));
  assert.equal(await f.paused(), true);
  assert.deepEqual([f.codes('payout-key').length, f.codes('payout-safe-pause').map(a => a.params?.state)], [1, ['sent']]);
});

test('a stolen payout key is found on TRON while nobody asks for a payout: the vault is paused and the owner hears where the money went', async () => {
  const f = await setup(), player = await f.player();
  const first = await f.approved(player, 100n * USD);
  await f.drive(4);
  assert.equal((await f.row(first.id)).state, 'paid');
  await f.outside(vaultPayCall(1n, randomUUID(), randomUUID(), OTHER, 7n * USD, BigInt(Math.floor(f.now / 1000)) + 900n));
  await f.block(); f.node.finalize();
  assert.equal(await f.paid(OTHER), 7n, 'the thief is paid within the limits of the vault');
  await f.drive(4);
  assert.deepEqual(await f.stop(), { stopped_reason: 'foreign transaction at nonce 1', pause_state: 'paused' }, f.lines.join('\n'));
  const told = (await f.db.prepare("SELECT params FROM chain_alerts WHERE code='casino-outflow'").all()).map(row => JSON.parse(String(row.params)));
  assert.deepEqual(told.map(a => [a.units, a.token, a.address]), [[String(7n * USD), 'USDT', tronAddress(OTHER)]]);
});

test('a number taken past the service while a payment waits: its attempt fails in a block, the payout goes to the owner and payouts stop', async () => {
  const f = await setup(), player = await f.player(), release = f.node.hold();
  // The stranger's transaction is ahead of ours in the pool.
  const made = await f.request(player, 100n * USD);
  await f.approve(made.command());
  await f.outside(tronSkipCall(0n));
  await f.tick(MINUTE);
  assert.equal((await f.row(made.id)).state, 'sending', f.lines.join('\n'));
  release();
  await f.drive(16);
  const row = await f.row(made.id);
  assert.deepEqual([row.state, row.review, await f.paid(), await f.sequence()], ['approval', '["foreign"]', 0n, 1n], f.lines.join('\n'));
  assert.deepEqual(await f.balance(player), { available: 900n, reserved: 100n });
  assert.equal((await f.stop())?.stopped_reason, 'foreign transaction at nonce 0');
  assert.equal(await f.paused(), true);
});

test('the payer replaced while a payment waits: it returns to the owner within minutes, and the new key pays it', async () => {
  const f = await setup(), player = await f.player(), release = f.node.hold();
  const { id, command } = await f.approved(player, 100n * USD);
  await f.tick(MINUTE);
  await f.owner(selector('setPayer(address)') + pad(NEXT.address));
  release();
  f.payouts = f.make(NEXT.signer);
  await f.drive(9);
  let row = await f.row(id);
  assert.deepEqual([row.state, row.review], ['approval', '["expired"]'], f.lines.join('\n'));
  await f.approve(command());
  await f.drive(5);
  row = await f.row(id);
  assert.deepEqual([row.state, row.sender, Number(row.nonce), await f.paid(), await f.sequence()], ['paid', NEXT.address, 0, 100n, 1n], f.lines.join('\n'));
});

test('energy from staked coin pays for a payout; without it and without coin the payout waits and the owner hears what is missing', async () => {
  const f = await setup({ payerSun: 2n * TRX }), player = await f.player();
  const { id } = await f.approved(player, 100n * USD);
  await f.drive(2);
  assert.equal((await f.row(id)).state, 'queued');
  const [alert] = f.codes('payout-gas-empty') as { params?: Record<string, string> }[];
  assert.equal(alert.params?.symbol, 'TRX');
  assert.equal(alert.params?.balance, String(2n * TRX * SUN));
  assert.ok(BigInt(alert.params!.needed) > 5n * TRX * SUN && BigInt(alert.params!.needed) < 40n * TRX * SUN, alert.params!.needed);
  f.node.staked.set(PAYER.address, 400_000n);
  await f.drive(8);
  const row = await f.row(id);
  assert.deepEqual([row.state, await f.paid()], ['paid', 100n], f.lines.join('\n'));
  assert.ok(BigInt(row.fee_wei) < TRX * SUN, 'only the bytes of the transaction cost coin');
});

test('the vault is checked before anything is signed: its payer, its limits against the settings, a pause', async () => {
  for (const [cause, change] of [
    ['payer', async (f: Awaited<ReturnType<typeof setup>>) => { await f.owner(selector('setPayer(address)') + pad(NEXT.address)); }],
    ['limits', async (f: Awaited<ReturnType<typeof setup>>) => { f.network.payout!.casinoDailyUnits = 1999n * USD; }],
    ['paused', async (f: Awaited<ReturnType<typeof setup>>) => { await f.owner(selector('pause()')); }],
  ] as const) {
    const f = await setup(), player = await f.player();
    const { id } = await f.approved(player, 100n * USD).catch(error => { throw new Error(cause + ': ' + error); });
    // The approval is there, the worker has not signed yet.
    await change(f);
    f.payouts = f.make();
    await f.drive(3);
    assert.deepEqual([cause, (await f.card()).safe?.check.cause, (await f.row(id)).state, await f.paid()], [cause, cause, 'queued', 0n], f.lines.join('\n'));
  }
});

test('the wallet offered for a withdrawal is one of the same kind of network', async () => {
  const f = await setup(), player = await f.player();
  const deposit = async (network: string, sender: string) => f.db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,
    raw_amount,units,state,sender,created_at) VALUES (?,?,?,?,'USDT',?,?,0,1,?,'1000000',1000000,'credited',?,?)`).run(randomUUID(), network, player, DESTINATION, f.usdt,
    '0x' + randomUUID().replaceAll('-', '').repeat(2), '0x' + '1'.repeat(64), sender, f.now);
  await deposit('tron-nile', DESTINATION);
  await deposit('base-sepolia', OTHER);
  assert.equal((await f.payouts.player(player)).networks[0].depositSender, tronAddress(DESTINATION));
  const only = async (network: string) => (await f.db.prepare(ONLY_SENDER_SQL).get(player, network, network))?.sender;
  assert.deepEqual([await only('tron-nile'), await only('base-sepolia'), await only('tron')], [DESTINATION, OTHER, undefined]);
  // Confirmed with a code on TRON: known there, for this player and this wallet only, and not on the networks of the other kind.
  const known = async (who: string, address: string) => (await f.payouts.addressKnown(who, { id: randomUUID(), network: 'tron-nile', address: tronAddress(address) })).known;
  assert.equal(await known(player, DESTINATION), false);
  await f.payouts.confirmAddress(player, { network: 'tron-nile', address: tronAddress(DESTINATION) });
  assert.deepEqual([await known(player, DESTINATION), await known(player, OTHER), await known(await f.player(), DESTINATION)], [true, false, false]);
  assert.deepEqual(await f.db.prepare('SELECT tron,address FROM chain_payout_addresses').all(), [{ tron: true, address: DESTINATION }]);
  await deposit('tron-nile', OTHER);
  assert.deepEqual([await only('tron-nile'), await only('base-sepolia')], [undefined, OTHER]);
});

test('the own signing server signs the payouts of TRON end to end: the check, a payment, and the pause when the key is used elsewhere', async t => {
  const f = await setup(), player = await f.player(), secret = randomBytes(32).toString('hex'), lines: string[] = [];
  const networks = signingNetworks({ networks: [{ chainId: f.node.chainId, modules: [tronAddress(f.vault)], maxEnergySun: '210', dailyFees: '500', dailyTransactions: 20 }] });
  const app = createSigningApp({ networks, signer: PAYER.signer, secret, ledger: new SigningLedger(PAYER.address, { read: () => null, write: () => {} }), now: () => f.now, log: line => lines.push(line) });
  await new Promise<void>(done => app.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>(done => { app.close(() => done()); app.closeAllConnections(); }));
  f.payouts = f.make(createSigningServerSigner(secret, { url: 'http://127.0.0.1:' + (app.address() as AddressInfo).port, address: PAYER.address },
    { now: () => f.now, ceilings: new Map([[f.node.chainId, f.network.payout!.maxFeeWei]]) }));
  await f.tick();
  assert.deepEqual(lines.map(line => line.split(' ')[3].replace(',', '')), ['probe', 'pause', 'cancel'], f.lines.join('\n'));
  const { id } = await f.approved(player, 100n * USD);
  await f.drive(4);
  assert.deepEqual([(await f.row(id)).state, await f.paid(), await f.sequence()], ['paid', 100n, 1n], f.lines.join('\n'));
  await f.outside(tronSkipCall(1n));
  await f.block(); f.node.finalize();
  await f.approved(player, 50n * USD);
  await f.drive(4);
  assert.deepEqual([await f.paused(), (await f.stop())?.pause_state], [true, 'paused'], f.lines.join('\n'));
});
