import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pad, selector } from './evm-node';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import type { ChainGatewayConfig, ChainNetwork, ChainSweepSettings } from '../../server/chain-gateway/config';
import { ChainDepositStore, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import { depositAddressOn } from '../../server/chain-gateway/family';
import { JsonRpcReader } from '../../server/chain-gateway/rpc';
import { ChainSweeper, PAUSE_MS, RECHECK_MS } from '../../server/chain-gateway/sweeps';
import { transferCall } from '../../server/chain-gateway/transaction';
import { SUN, readTronSigned, tronAddress, tronDigest, tronSigned } from '../../server/chain-gateway/tron';
import { TronClient, tronRequest } from '../../server/chain-gateway/tron-rpc';
import { hashBeside } from '../../src/shared/chainTron';
import { GAS, TRX, USD, mintCall, tronChain, wallet as walletOf, wrongTime } from './tron-fixture';

// End to end on the local node of TRON: the contracts as compiled, real signatures, the scanner that finds a player's transfer and the sweeper
// that takes it to the vault, both with the real clients.

const HOUR = 3_600_000, MINUTE = 60_000, START = Date.UTC(2026, 11, 25, 12), URL = 'https://tron.example/KEY';
/** 0.29 $ a coin and a tenth of the money for the fee, as the owner would have to allow on this network. */
const SWEEP: Omit<ChainSweepSettings, 'treasury'> = { enabled: true, txType: 'tron', l1Fee: 'tron', maxFeeWei: 210n * SUN, minTipWei: 0n, nativeUsdCents: 29n,
  maxFeeShareBps: 1000, batchUnits: 100n * USD, maxWaitMs: 72 * HOUR, maxAddresses: 20, lowGasWei: 100n * TRX * SUN, symbol: 'TRX' };
const WALLET = walletOf('player');
const databases: PostgresDatabase[] = [];
afterEach(async () => { for (const db of databases.splice(0)) { await db.dropSchema().catch(() => {}); await db.close(); } });

async function setup(o: { funded?: bigint } = {}) {
  const chain = await tronChain({ start: START, ...(o.funded === undefined ? {} : { funded: [[GAS.address, o.funded]] }) }), { node, usdt, vault, factory } = chain;
  const db = new PostgresDatabase(':memory:');
  databases.push(db);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  let clock = START;
  const wallet = new CryptoStore(db, outbox.ready, () => clock, change => outbox.record(change), true);
  const network: ChainNetwork = { id: 'tron-nile', name: 'TRON', chainId: node.chainId, factory, treasury: vault, blockSeconds: 3, maxBlockRange: 5000, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDT', contract: usdt, decimals: 6, currency: 'USD', blacklist: 'usdt' }], primaryRpc: URL, secondaryRpc: URL,
    dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 }, depositRisk: { mode: 'testnet-skip', holdScore: 71 }, sweep: { ...SWEEP, treasury: vault } };
  const config: ChainGatewayConfig = { enabled: true, minDepositUnits: USD, gasPayer: GAS.address, networks: [network] };
  const lag = { primary: 0n, secondary: 0n }, lose = { primary: 0, secondary: 0 }, ahead = { primary: 0, secondary: 0 };
  const fetcher = (role: 'primary' | 'secondary') => wrongTime(node.fetcher(() => lag[role], () => lose[role] > 0 && lose[role]-- > 0), () => ahead[role]);
  const reader = (role: 'primary' | 'secondary') => new JsonRpcReader({ request: (method, params) => tronRequest(URL, method, params, { fetcher: fetcher(role) }) });
  const alerts: ChainAlertInput[] = [], lines: string[] = [];
  const store = new ChainDepositStore(wallet, config, () => ({ primary: reader('primary'), secondary: reader('secondary') }), () => clock, line => lines.push(line));
  const report = store.report.bind(store);
  store.report = (alert, message, gated) => { alerts.push(alert); lines.push(message); report(alert, message, gated); };
  await store.ready;
  let transfers = 0;
  const f = {
    ...chain, db, network, store, alerts, lines, lag, lose, ahead, wallet,
    clients: { primary: new TronClient(URL, { fetcher: fetcher('primary') }), secondary: new TronClient(URL, { fetcher: fetcher('secondary') }) },
    get now() { return clock; },
    advance(ms: number) { clock += ms; },
    make: () => new ChainSweeper(store, db, config, () => f.clients, GAS.signer, () => clock, line => lines.push(line)),
    sweeper: undefined as unknown as ChainSweeper,
    async player() { const id = randomUUID(); await db.prepare('INSERT INTO accounts VALUES (?)').run(id); return id; },
    address: (id: string) => depositAddressOn(network, id, 0),
    /** Coins to players' addresses in one block, recorded as the scanner would record them. */
    async mint(list: [id: string, units: bigint][]) {
      const { block, logs } = await f.block(list.map(([id, units]) => mintCall(usdt, f.address(id), units)));
      for (const [i, [id, units]] of list.entries()) {
        const tx = '0x' + (++transfers).toString(16).padStart(64, '0');
        await db.prepare('INSERT INTO chain_addresses(network,account_id,address,version,created_at) VALUES (?,?,?,0,?) ON CONFLICT DO NOTHING').run(network.id, id, f.address(id), clock);
        await db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,created_at)
          VALUES (?,?,?,?,'USDT',?,?,?,?,?,?,?,'credited',?)`).run(`${network.id}:${tx}:${logs[i][0]}`, network.id, id, f.address(id), usdt, tx, logs[i][0], block, node.blockHash(block),
          String(units), units, clock);
      }
    },
    /** A block at the time of the test's clock. */
    block: (calls: Parameters<typeof node.mine>[0] = []) => node.mine(calls, Math.floor(clock / 1000)),
    freeze: (address: string, value: boolean) => f.block([{ to: usdt, data: selector('setBlacklisted(address,bool)') + pad(address) + pad(value ? 1n : 0n) }]),
    /** Steps two minutes apart, each followed by a block that becomes final at once. */
    async drive(steps = 10) { for (let i = 0; i < steps; i++) { f.advance(2 * MINUTE); await f.sweeper.step(); await f.block(); node.finalize(); } },
    held: () => node.tokenBalance(usdt, vault),
    sweeps: () => db.prepare('SELECT * FROM chain_sweeps ORDER BY id').all(),
    txs: () => db.prepare('SELECT * FROM chain_sweep_txs ORDER BY sweep_id,attempt').all(),
    codes: () => alerts.map(a => a.code),
  };
  await f.block();
  node.finalize();
  f.sweeper = f.make();
  return f;
}

test('a player asks for an address, pays to it from a wallet of TRON, is credited, and the money reaches the vault', async () => {
  const f = await setup(), id = await f.player();
  const shown = (await f.store.snapshot(id)).networks[0];
  assert.deepEqual([shown.address, shown.tokens], [tronAddress(f.address(id)), [{ symbol: 'USDT', contract: tronAddress(f.usdt) }]]);
  await f.store.requestSearch(id, 'tron-nile');
  // The player's own wallet: a signed transfer like any other on the network.
  await f.block([mintCall(f.usdt, WALLET.address, 200n * USD)]);
  await f.node.fund(WALLET.address, 50n * TRX);
  f.node.finalize();
  f.advance(MINUTE);
  const call = { owner: WALLET.address, to: f.usdt, data: transferCall(f.address(id), 120n * USD), feeLimit: 40n * TRX, ...await f.clients.primary.reference() };
  assert.equal((await f.node.broadcast(tronSigned(call, WALLET.signer.sign(tronDigest(call))).slice(2))).result, true);
  await f.block();
  f.node.finalize();
  for (let i = 0; i < 4; i++) { f.advance(2 * MINUTE); await f.store.poll(); await f.block(); f.node.finalize(); }
  const deposits = (await f.store.snapshot(id)).deposits;
  assert.deepEqual(deposits.map(d => [d.state, d.units, d.token]), [['credited', String(120n * USD), 'USDT']], f.lines.join('\n'));
  assert.equal((await f.db.prepare('SELECT sender FROM chain_deposits').get())!.sender, WALLET.address);
  // The history of the player and the journal of the owner name the address as the network writes it, and by it the hash too.
  const { address, txHash } = JSON.parse(String((await f.db.prepare('SELECT detail FROM crypto_operations').get())!.detail));
  assert.deepEqual([address, hashBeside(address, txHash)], [tronAddress(f.address(id)), txHash.slice(2)]);
  assert.equal(hashBeside(f.address(id), txHash), txHash);
  await f.drive(6);
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, Number(sweep.tx_type), String(sweep.swept_units), await f.held()], ['final', 41, String(120n * USD), 120n * USD], f.lines.join('\n'));
  assert.deepEqual(f.codes(), []);
});

test('sweeps are numbered by the factory, cost what the network took, and an address known before is cheaper', async () => {
  const f = await setup(), players = [await f.player(), await f.player()], before = await f.node.balance(GAS.address);
  await f.mint([[players[0], 60n * USD], [players[1], 45n * USD]]);
  await f.drive(6);
  await f.mint([[players[0], 80n * USD], [players[1], 70n * USD]]);
  await f.drive(6);
  const sweeps = await f.sweeps();
  assert.deepEqual(sweeps.map(s => [s.state, Number(s.nonce), Number(s.addresses), String(s.swept_units)]), [['final', 0, 2, String(105n * USD)], ['final', 1, 2, String(150n * USD)]]);
  assert.equal(await f.held(), 255n * USD);
  assert.equal(before - await f.node.balance(GAS.address), sweeps.reduce((sum, s) => sum + BigInt(String(s.fee_wei)), 0n) / SUN, 'the coin the key lost');
  assert.ok(Number(sweeps[1].gas_used) < Number(sweeps[0].gas_used));
  // Every limit was enough and none is far above the need.
  for (const s of sweeps) assert.ok(Number(s.gas_used) <= Number(s.gas_estimate) && Number(s.gas_estimate) < Number(s.gas_used) * 1.5, `${s.gas_used} of ${s.gas_estimate}`);
  const row = await f.db.prepare('SELECT payer,next_nonce,gas_payer,gas_wei FROM chain_sweep_networks').get();
  assert.deepEqual([row!.payer, Number(row!.next_nonce), row!.gas_payer], [f.factory, 2, GAS.address]);
  assert.deepEqual(f.codes(), []);
  // A new process goes on from the saved number.
  f.sweeper = f.make();
  await f.mint([[players[0], 100n * USD]]);
  await f.drive(6);
  assert.deepEqual([(await f.sweeps()).length, await f.held()], [3, 355n * USD]);
});

test('no block takes the transaction: nothing else is signed before its end, then the same sweep goes again and moves the money once', async () => {
  const f = await setup(), id = await f.player();
  await f.mint([[id, 150n * USD]]);
  f.advance(2 * MINUTE);
  await f.sweeper.step();
  const [first] = await f.txs(), end = Number(readTronSigned(String(first.raw))!.call.expiration);
  assert.equal(f.node.pending(), 1);
  // The network is busy: blocks come, none with our transaction.
  const blocked = async () => { const waiting = f.node.hold(); await f.block(); f.node.finalize(); waiting(); };
  while (f.now < end - MINUTE) { f.advance(MINUTE); await blocked(); await f.sweeper.step(); }
  assert.equal((await f.txs()).length, 1, 'one that may still go is the only one');
  // Its end has passed by the clock and at one provider, not at the other.
  f.lag.secondary = 2n;
  f.advance(2 * MINUTE);
  await blocked();
  await f.block();
  f.node.finalize();
  assert.equal(f.node.pending(), 0, 'the network dropped it');
  await f.sweeper.step();
  assert.equal((await f.txs()).length, 1);
  f.lag.secondary = 0n;
  await f.drive(6);
  const txs = await f.txs(), [sweep] = await f.sweeps();
  assert.deepEqual([txs.length, sweep.state, Number(sweep.nonce), sweep.final_hash, await f.held()], [2, 'final', 0, txs[1].hash, 150n * USD]);
  assert.deepEqual([txs[0].max_fee_wei, Number(txs[1].attempt)], [txs[1].max_fee_wei, 2], 'at the same price');
  assert.equal(f.node.mined.filter(m => m.type === 41).length, 1);
});

test('a node with a wrong time: the sweep refers to the other one, and with neither nothing is signed that would never end', async () => {
  const f = await setup(), id = await f.player(), YEAR = 365 * 86_400;
  await f.mint([[id, 150n * USD]]);
  f.ahead.primary = f.ahead.secondary = YEAR;
  await f.drive(2);
  assert.equal((await f.txs()).length, 0, f.lines.join('\n'));
  // Behind is as bad: such a transaction has ended before it is sent.
  f.ahead.primary = -3600;
  await f.drive(1);
  assert.equal((await f.txs()).length, 0);
  f.ahead.primary = YEAR;
  f.ahead.secondary = 0;
  f.advance(PAUSE_MS);
  await f.block();
  f.node.finalize();
  await f.drive(1);
  const [tx] = await f.txs();
  assert.ok(Math.abs(Number(readTronSigned(String(tx.raw))!.call.expiration) - f.now) <= 15 * MINUTE);
  f.ahead.primary = 0;
  await f.drive(5);
  assert.deepEqual([(await f.sweeps()).map(s => s.state), await f.held()], [['final'], 150n * USD], f.lines.join('\n'));
});

test('energy got dearer while a sweep waited: it is not signed at the new price past the share of the owner, the next decision weighs it', async () => {
  const f = await setup(), id = await f.player();
  // Enough for the fee at 100 sun and too little at 210.
  await f.mint([[id, 60n * USD]]);
  f.advance(73 * HOUR);
  await f.block();
  f.node.finalize();
  await f.sweeper.step();
  assert.equal((await f.txs()).length, 1, f.lines.join('\n'));
  const blocked = async () => { const back = f.node.hold(); await f.block(); f.node.finalize(); back(); };
  f.node.energyPrice = 210n;
  for (let i = 0; i < 8; i++) { f.advance(2 * MINUTE); await blocked(); }
  await f.drive(3);
  assert.deepEqual([(await f.txs()).length, (await f.sweeps()).map(s => s.state), await f.held()], [1, ['released'], 0n], f.lines.join('\n'));
  f.node.energyPrice = 100n;
  f.advance(PAUSE_MS);
  await f.drive(5);
  assert.deepEqual([(await f.sweeps()).at(-1)!.state, await f.held()], ['final', 60n * USD], f.lines.join('\n'));
});

test('an ended transaction still lies in the pool of a node: it did not fail in a block, so the sweep is signed anew at once', async () => {
  const f = await setup(), id = await f.player();
  await f.mint([[id, 150n * USD]]);
  f.advance(2 * MINUTE);
  await f.sweeper.step();
  const [first] = await f.txs(), blocked = async () => { const back = f.node.hold(); await f.block(); f.node.finalize(); back(); };
  for (let i = 0; i < 7; i++) { f.advance(2 * MINUTE); await blocked(); }
  const known = f.clients.primary.transaction.bind(f.clients.primary);
  f.clients.primary.transaction = async hash => hash === first.hash || known(hash);
  await f.drive(4);
  assert.deepEqual([(await f.txs()).length, (await f.sweeps()).map(s => s.state), f.codes()], [2, ['final'], []], f.lines.join('\n'));
});

test('dirty money comes to an address while its sweep waits for a block: the sweep is not signed again, and takes nothing until the owner has decided', async () => {
  const f = await setup(), id = await f.player(), tx = '0x' + 'd'.repeat(64);
  await f.mint([[id, 150n * USD]]);
  f.advance(2 * MINUTE);
  await f.sweeper.step();
  assert.equal((await f.txs()).length, 1);
  const waiting = f.node.hold(), { block, logs } = await f.block([mintCall(f.usdt, f.address(id), 40n * USD)]);
  await f.db.prepare(`INSERT INTO chain_deposit_checks(id,network,account_id,address,token,contract,sender,tx_hash,log_index,block_number,block_hash,raw_amount,units,log_json,state,
    cause,held_at,next_try_at,found_at,created_at,updated_at) VALUES (?,?,?,?,'USDT',?,?,?,?,?,?,?,?,'{}','review','score',?,?,?,?,?)`).run(`${f.network.id}:${tx}:${logs[0][0]}`, f.network.id, id,
    f.address(id), f.usdt, WALLET.address, tx, logs[0][0], block, f.node.blockHash(block), String(40n * USD), 40n * USD, f.now, f.now, f.now, f.now, f.now);
  waiting();
  // Its end passes without a block.
  const blocked = async () => { const back = f.node.hold(); await f.block(); f.node.finalize(); back(); };
  for (let i = 0; i < 8; i++) { f.advance(2 * MINUTE); await blocked(); }
  await f.drive(4);
  assert.deepEqual([(await f.txs()).length, (await f.sweeps()).map(s => s.state), await f.held()], [1, ['released'], 0n], f.lines.join('\n'));
  assert.ok(f.codes().includes('sweep-rejected'));
  assert.match(f.lines.join('\n'), /money that is not settled came to its addresses since/);
  f.advance(PAUSE_MS);
  await f.drive(4);
  assert.equal(await f.held(), 0n, 'the owner has not decided');
  await f.db.prepare("UPDATE chain_deposit_checks SET state='released',decision='credit',decision_id=?,decided_by=?,decided_at=?,decision_reason='ok',released_at=?").run(randomUUID(), randomUUID(), f.now, f.now);
  await f.drive(6);
  assert.deepEqual([(await f.sweeps()).at(-1)!.state, await f.held()], ['final', 190n * USD], f.lines.join('\n'));
});

test('the answer to a send is lost: the node has the transaction, so it is not signed again', async () => {
  const f = await setup(), id = await f.player();
  await f.mint([[id, 150n * USD]]);
  f.lose.primary = 1;
  await f.drive(6);
  assert.deepEqual([(await f.txs()).length, (await f.sweeps())[0].state, await f.held()], [1, 'final', 150n * USD]);
});

test('an address the issuer froze is left out, also when the freeze comes after the signing; the number is used and nobody is swept twice', async () => {
  const f = await setup(), players = [await f.player(), await f.player(), await f.player()];
  await f.mint([[players[0], 60n * USD], [players[1], 70n * USD], [players[2], 80n * USD]]);
  f.advance(2 * MINUTE);
  await f.sweeper.step();
  await f.freeze(f.address(players[1]), true);
  f.node.finalize();
  await f.drive(2);
  const [refused] = await f.sweeps();
  assert.deepEqual([refused.state, Number(refused.nonce), Number(refused.addresses), await f.held()], ['reverted', 0, 3, 0n]);
  assert.ok(f.codes().includes('sweep-reverted'));
  f.advance(PAUSE_MS);
  await f.drive(4);
  const next = (await f.sweeps())[1];
  assert.deepEqual([next.state, Number(next.nonce), Number(next.addresses), await f.held()], ['final', 1, 2, 140n * USD]);
  assert.deepEqual(f.alerts.filter(a => a.code === 'sweep-frozen').map(a => a.params!.address), [f.address(players[1])]);
  await f.freeze(f.address(players[1]), false);
  await f.mint([[players[1], 40n * USD]]);
  f.advance(RECHECK_MS);
  await f.drive(4);
  assert.ok(f.codes().includes('sweep-unfrozen'));
  assert.equal(await f.held(), 250n * USD);
});

test('a transaction that fails in a block used no number: the sweep is given up after its end and the next one takes the number', async () => {
  const f = await setup(), id = await f.player();
  await f.mint([[id, 150n * USD]]);
  f.advance(2 * MINUTE);
  await f.sweeper.step();
  // Twice the price of energy between the signing and the block: the limit in coin buys half of what the sweep needs.
  f.node.energyPrice = 200n;
  await f.block();
  f.node.finalize();
  const [tx] = await f.txs();
  assert.equal((f.node.receipts.get(String(tx.hash)) as { status: string }).status, '0x0');
  await f.sweeper.step();
  assert.deepEqual([(await f.sweeps())[0].state, (await f.txs()).length], ['open', 1], 'while it could still run elsewhere');
  await f.drive(7);
  const [first] = await f.sweeps();
  assert.deepEqual([first.state, first.end_reason, (await f.sweeps()).length], ['released', 'rejected', 1]);
  assert.deepEqual(f.codes(), ['sweep-rejected']);
  f.advance(PAUSE_MS);
  await f.drive(4);
  const second = (await f.sweeps())[1];
  assert.deepEqual([second.state, Number(second.nonce), await f.held()], ['final', 0, 150n * USD]);
});

test('energy from staked coin is spent first: small sums go too, and the coin pays for the bytes only', async () => {
  const f = await setup(), id = await f.player();
  await f.mint([[id, 12n * USD]]);
  f.advance(73 * HOUR);
  await f.block();
  await f.drive(3);
  assert.equal((await f.sweeps()).length, 0, 'the fee would take over a tenth');
  f.node.staked.set(GAS.address, 400_000n);
  f.advance(HOUR);
  await f.drive(6);
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep?.state, await f.held()], ['final', 12n * USD], f.lines.join('\n'));
  assert.ok(BigInt(String(sweep.fee_wei)) < TRX * SUN, String(sweep.fee_wei));
});

test('too little coin: the owner hears of it, and the sweep goes once there is enough', async () => {
  const f = await setup({ funded: 3n * TRX }), id = await f.player();
  await f.mint([[id, 150n * USD]]);
  await f.drive(2);
  assert.deepEqual([(await f.sweeps()).length, f.codes().includes('sweep-gas-empty')], [0, true]);
  await f.node.fund(GAS.address, 200n * TRX);
  f.advance(HOUR);
  await f.drive(4);
  assert.deepEqual([(await f.sweeps())[0]?.state, await f.held()], ['final', 150n * USD]);
});

test('contracts that are not ours: nothing is swept', async () => {
  const f = await setup(), id = await f.player();
  await f.mint([[id, 150n * USD]]);
  f.network.treasury = GAS.address;
  f.sweeper = f.make();
  await f.drive(2);
  assert.deepEqual([(await f.sweeps()).length, f.codes()[0]], [0, 'sweep-factory']);
});
