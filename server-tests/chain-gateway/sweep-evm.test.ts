import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RLP } from '@ethereumjs/rlp';
import { privateToAddress } from '@ethereumjs/util';
import { EvmNode, N, hex, int, minimal, pad, selector, toBytes } from './evm-node';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import { PaymentOutbox } from '../../server/payments/outbox';
import { depositAddressForAccount, depositAddressForSalt, depositAddressForVersion, depositSalt, versionSalt } from '../../server/chain-gateway/address';
import type { ChainGatewayConfig, ChainNetwork, ChainSweepSettings } from '../../server/chain-gateway/config';
import { ChainDepositStore, type ChainAlertInput } from '../../server/chain-gateway/deposits';
import { ChainRpcError, type ChainReader } from '../../server/chain-gateway/rpc';
import { createGasSigner } from '../../server/chain-gateway/signer';
import { JsonRpcSweepClient } from '../../server/chain-gateway/sweep-rpc';
import { ChainSweeper, PAUSE_MS, RECHECK_MS } from '../../server/chain-gateway/sweeps';
import {
  SWEPT_TOPIC, buildSweepTransaction, setSweeperCall, signedRaw, signingDigest, sweepCalldata, transactionHash,
} from '../../server/chain-gateway/transaction';
import { safeFixture, send } from './safe-fixture';

// End to end on a real EVM: the contracts as compiled, real signatures, and the real JSON-RPC clients talking to a small node
// that checks every transaction on its own (RLP, signature, chain id, low s, nonce, fees, balance, intrinsic gas, replacement rule).
// The node is shared with payout-evm.test.ts (evm-node.ts).

const HOUR = 3_600_000, START = Date.UTC(2026, 11, 13, 12);
const KEY = Uint8Array.from(Buffer.from('2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6', 'hex'));
const SIGNER = createGasSigner(KEY, '0x' + hex(privateToAddress(KEY))), PAYER = SIGNER.address;
const TREASURY = '0x7ea5000000000000000000000000000000000007';
/** Another address the casino wallet could name as the sweeper: a key the gateway does not hold. */
const OTHER_SWEEPER = '0x5eeb000000000000000000000000000000000009';
/** The factory of the build before 17.12.2026: anyone could call its sweep, it has no sweeper(). */
const LEGACY = JSON.parse(readFileSync('server-tests/chain-gateway/legacy-factory.json', 'utf8')) as { RoyalDepositFactory: { bytecode: string } };
const SWEEP: ChainSweepSettings = { enabled: true, treasury: TREASURY, txType: 'eip1559', l1Fee: 'none', maxFeeWei: 1_000_000_000n, minTipWei: 1_000_000n,
  nativeUsdCents: 300_000n, maxFeeShareBps: 100, batchUnits: 100_000_000n, maxWaitMs: 72 * HOUR, maxAddresses: 50, lowGasWei: 10n ** 15n, symbol: 'ETH' };

// Each scenario has its own schema; closing it after the scenario keeps the test server under its connection limit.
const databases: PostgresDatabase[] = [];
afterEach(async () => { for (const db of databases.splice(0)) { await db.dropSchema().catch(() => {}); await db.close(); } });

/** sweeper: the address the factory accepts sweeps from besides the treasury (the gas payer unless given); legacy: the old factory build. */
async function setup(o: { chainId?: number; id?: string; txType?: 'eip1559' | 'legacy'; symbol?: string; sweeper?: string; legacy?: boolean } = {}) {
  const node = await EvmNode.create(o.chainId ?? 84532, { senders: [[PAYER, 10n ** 18n]], treasury: TREASURY, sweeper: o.sweeper ?? PAYER });
  if (o.legacy) node.factory = await node.deploy(LEGACY.RoyalDepositFactory.bytecode + pad(TREASURY));
  const db = new PostgresDatabase(':memory:');
  databases.push(db);
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64));
  const nowpayments = new Proxy({}, { get() { return () => { throw new Error('must not call NOWPayments'); }; } }) as CryptoProvider;
  let clock = START, transfers = 0;
  const wallet = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, nowpayments, outbox.ready, () => clock, undefined,
    change => outbox.record(change), true);
  const network: ChainNetwork = { id: o.id ?? 'base-sepolia', name: 'Test', chainId: node.chainId, factory: node.factory, blockSeconds: 2, maxBlockRange: 500,
    lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: node.usdc, decimals: 6, currency: 'USD' }, { symbol: 'USDT', contract: node.usdt, decimals: 6, currency: 'USD' }],
    primaryRpc: 'https://a.example/key', secondaryRpc: 'https://b.example/key', dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
    depositRisk: { mode: 'testnet-skip' as const, holdScore: 71 }, sweep: { ...SWEEP, txType: o.txType ?? 'eip1559', symbol: o.symbol ?? 'ETH' } };
  const config: ChainGatewayConfig = { enabled: true, minDepositUnits: 1_000_000n, gasPayer: PAYER, networks: [network] };
  const refuse = new Proxy({}, { get: () => () => { throw new Error('the sweeper never reads through the scanner'); } }) as ChainReader;
  const alerts: ChainAlertInput[] = [], lines: string[] = [];
  const store = new ChainDepositStore(wallet, config, () => ({ primary: refuse, secondary: refuse }), () => clock, () => {});
  const report = store.report.bind(store);
  store.report = (alert, message, gated) => { alerts.push(alert); report(alert, message, gated); };
  await store.ready;
  const lag = { primary: 0n, secondary: 0n }, lose = { primary: 0, secondary: 0 };
  const client = (role: 'primary' | 'secondary') => new JsonRpcSweepClient(network[role === 'primary' ? 'primaryRpc' : 'secondaryRpc'],
    node.fetcher(() => lag[role], () => lose[role] > 0 && lose[role]-- > 0));
  const f = {
    node, db, network, store, alerts, lines, lag, lose, minted: new Map<string, bigint>(),
    clients: { primary: client('primary'), secondary: client('secondary') },
    get now() { return clock; },
    advance(ms: number) { clock += ms; },
    make() { return new ChainSweeper(store, db, config, () => f.clients, SIGNER, () => clock, line => lines.push(line)); },
    sweeper: undefined as unknown as ChainSweeper,
    restart() { f.clients = { primary: client('primary'), secondary: client('secondary') }; f.sweeper = f.make(); },
    async player() { const id = randomUUID(); await db.prepare('INSERT INTO accounts VALUES (?)').run(id); return id; },
    address: (id: string) => depositAddressForAccount(node.factory, id),
    /**
     * Mints in one block and records each as the scanner would: the block and log index of the token's Transfer, three days old.
     * version: the player's address version (0 unless given); its address row is written as the scanner writes it, unless it exists.
     */
    async mint(list: [token: string, id: string, units: bigint, version?: number][]) {
      const to = (id: string, version = 0) => depositAddressForVersion(node.factory, id, version);
      const { block, logs } = await node.mine(list.map(([token, id, units, version]) => ({ to: token, data: selector('mint(address,uint256)') + pad(to(id, version)) + pad(units) })));
      const keys: string[] = [];
      for (const [i, [token, id, units, version]] of list.entries()) {
        const tx = '0x' + (++transfers).toString(16).padStart(64, '0'), key = `${network.id}:${tx}:${logs[i][0]}`;
        // The address row the scanner wrote when it gave the player the address: the sweeper takes the salt from it.
        await db.prepare('INSERT INTO chain_addresses(network,account_id,address,version,created_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING')
          .run(network.id, id, to(id, version), version ?? 0, clock);
        await db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'credited',?)`).run(key, network.id, id, to(id, version), token === node.usdc ? 'USDC' : 'USDT',
          token, tx, logs[i][0], block, node.blockHash(block), String(units), units, clock - 80 * HOUR);
        f.minted.set(token, (f.minted.get(token) ?? 0n) + units);
        keys.push(key);
      }
      return { block, keys };
    },
    blacklist: (address: string, value: boolean) => node.mine([{ to: node.usdc, data: selector('setBlacklisted(address,bool)') + pad(address) + pad(value ? 1n : 0n) }]),
    /** Steps two minutes apart, each followed by a block that becomes final at once. */
    async drive(iterations = 10) {
      for (let i = 0; i < iterations; i++) { f.advance(2 * 60_000); await f.sweeper.step(); await node.mine(); node.finalize(); }
    },
    sweeps: () => db.prepare('SELECT * FROM chain_sweeps ORDER BY id').all(),
    txs: () => db.prepare('SELECT * FROM chain_sweep_txs ORDER BY sweep_id,attempt').all(),
    marks: () => db.prepare('SELECT * FROM chain_sweep_marks ORDER BY address').all(),
    codes: (code: string) => alerts.filter(a => a.code === code),
    ours: () => node.mined.filter(m => m.from === PAYER),
  };
  f.sweeper = f.make();
  return f;
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** Sum of the Swept amounts of a receipt on the node, per deposit address. */
function sweptLogs(f: Setup, hash: string) {
  const receipt = f.node.receipts.get(hash) as { logs: { address: string; topics: string[]; data: string }[] };
  return receipt.logs.filter(l => l.address === f.node.factory && l.topics[0] === SWEPT_TOPIC)
    .map(l => ['0x' + l.topics[2].slice(26), BigInt(l.data)] as const);
}

test('two tokens on a real EVM: everything minted reaches the treasury and the fees match the gas payer balance to the wei', async () => {
  const f = await setup();
  const players = [await f.player(), await f.player(), await f.player(), await f.player(), await f.player()];
  const gasBefore = await f.node.balance(PAYER);
  await f.mint([[f.node.usdc, players[0], 60_000_000n], [f.node.usdc, players[1], 45_000_000n], [f.node.usdt, players[2], 70_000_000n],
    [f.node.usdt, players[3], 35_000_000n]]);
  await f.drive(12);
  const first = await f.sweeps();
  assert.deepEqual(first.map(s => [s.state, Number(s.nonce), s.symbol, s.addresses]), [['final', 0, 'USDC', 2], ['final', 1, 'USDT', 2]]);
  assert.deepEqual([await f.node.tokenBalance(f.node.usdc, TREASURY), await f.node.tokenBalance(f.node.usdt, TREASURY)], [105_000_000n, 105_000_000n]);
  for (const [i, token] of [[0, f.node.usdc], [1, f.node.usdc], [2, f.node.usdt], [3, f.node.usdt]] as const) {
    assert.equal(await f.node.tokenBalance(token, f.address(players[i])), 0n);
    assert.ok((await f.node.code(f.address(players[i]))).length > 2, 'the clone is deployed');
  }
  assert.equal(await f.node.code(f.address(players[4])), '0x', 'no clone for a player without money');
  for (const sweep of first) {
    const items = await f.db.prepare('SELECT address,swept_raw FROM chain_sweep_items WHERE sweep_id=? ORDER BY position').all(sweep.id);
    assert.deepEqual(items.map(i => [i.address, BigInt(i.swept_raw)]), sweptLogs(f, sweep.final_hash).map(([a, v]) => [a, v]));
    assert.equal(BigInt(sweep.swept_raw), sweptLogs(f, sweep.final_hash).reduce((s, [, v]) => s + v, 0n));
  }
  const fees = (rows: typeof first) => rows.reduce((sum, s) => sum + BigInt(s.fee_wei), 0n);
  assert.equal(gasBefore - await f.node.balance(PAYER), fees(first), 'the fee recorded is what the gas payer paid');
  assert.deepEqual((await f.marks()).map(m => m.swept_block !== null), [true, true, true, true]);

  // Second round on two addresses already deployed: only they are swept, with less gas per address.
  // The second provider now sees finality two blocks later than the first.
  f.lag.secondary = 2n;
  await f.mint([[f.node.usdc, players[0], 30_000_000n], [f.node.usdc, players[1], 80_000_000n]]);
  await f.drive(8);
  const all = await f.sweeps();
  assert.equal(all.length, 3);
  assert.deepEqual([all[2].state, Number(all[2].nonce), all[2].addresses, all[2].swept_raw], ['final', 2, 2, '110000000']);
  assert.ok(Number(all[2].gas_used) < Number(all[0].gas_used), 'known clones cost less');
  assert.equal(await f.node.tokenBalance(f.node.usdc, TREASURY), 215_000_000n);
  assert.equal(gasBefore - await f.node.balance(PAYER), fees(all));
  assert.deepEqual(f.ours().map(m => m.nonce), [0n, 1n, 2n]);
});

test('a factory whose sweeper is not the gas payer: nothing is signed, no gas is spent, no address is taken as frozen; once the casino wallet names the gas payer the sweep goes', async () => {
  const f = await setup({ sweeper: OTHER_SWEEPER });
  const ids = [await f.player(), await f.player()];
  await f.mint(ids.map(id => [f.node.usdc, id, 80_000_000n] as [string, string, bigint]));
  const gas = await f.node.balance(PAYER);
  await f.drive(6);
  assert.deepEqual([f.ours().length, f.node.sent.length, (await f.sweeps()).length], [0, 0, 0], 'nothing signed or sent');
  assert.equal(await f.node.balance(PAYER), gas, 'no gas spent');
  assert.deepEqual(f.codes('sweep-sweeper').map(a => a.params), [{ cause: 'other', sweeper: OTHER_SWEEPER, payer: PAYER }]);
  assert.deepEqual([f.codes('sweep-frozen').length, f.codes('sweep-token').length, (await f.marks()).length], [0, 0, 0], 'no address or token is blamed');
  // On chain the factory refuses the gas payer, as it refuses anyone but its sweeper and the treasury.
  const salts = ids.map(depositSalt);
  assert.equal((await f.node.simulate(PAYER, f.node.factory, sweepCalldata(salts, f.node.usdc))).ok, false);
  assert.equal((await f.node.simulate(OTHER_SWEEPER, f.node.factory, sweepCalldata(salts, f.node.usdc))).ok, true);
  // Only the casino wallet may name another sweeper: it names the server's gas payer, and the next hourly read lets the sweep go.
  assert.equal((await f.node.simulate(PAYER, f.node.factory, setSweeperCall(PAYER))).ok, false);
  await f.node.mine([{ from: TREASURY, to: f.node.factory, data: setSweeperCall(PAYER) }]);
  f.advance(HOUR); await f.drive(6);
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, sweep.addresses], ['final', 2]);
  assert.equal(await f.node.tokenBalance(f.node.usdc, TREASURY), 160_000_000n);
  assert.equal(f.codes('sweep-sweeper').length, 1);
});

test('a factory of the old build, without sweeper(), is refused before anything is signed: its sweep is open to anyone', async () => {
  const f = await setup({ legacy: true });
  const p = await f.player();
  await f.mint([[f.node.usdc, p, 150_000_000n]]);
  await f.drive(6);
  assert.deepEqual([f.ours().length, f.node.sent.length, (await f.sweeps()).length], [0, 0, 0]);
  assert.deepEqual(f.codes('sweep-factory').map(a => a.params), [{ cause: 'legacy' }]);
  assert.equal(f.codes('sweep-sweeper').length, 0, 'the code check comes first');
  assert.equal((await f.node.simulate(PAYER, f.node.factory, '0x9189a59e')).ok, false, 'no sweeper() at all');
  // Why it must be replaced: anyone moves the money, here the test deployer.
  await f.node.mine([{ to: f.node.factory, data: sweepCalldata([depositSalt(p)], f.node.usdc) }]);
  assert.equal(await f.node.tokenBalance(f.node.usdc, TREASURY), 150_000_000n);
});

test('a Safe as the casino wallet sweeps through a Safe transaction and names a new sweeper; a stranger and the replaced key are refused', async () => {
  const s = await safeFixture(), { node } = s;
  const salt = depositSalt(randomUUID()), deposit = depositAddressForSalt(node.factory, salt), sweep = sweepCalldata([salt], node.usdc);
  const fund = (units: bigint) => node.mine([{ to: node.usdc, data: selector('mint(address,uint256)') + pad(deposit) + pad(units) }]);
  const balances = async () => [await node.tokenBalance(node.usdc, deposit), await node.tokenBalance(node.usdc, s.safe)];
  await fund(40_000_000n);
  assert.equal(await send(node, s.spare, node.factory, sweep), false, 'a stranger is refused');
  assert.deepEqual(await balances(), [40_000_000n, 0n]);
  assert.ok(await s.exec(node.factory, sweep), 'the Safe sweeps through a Safe transaction');
  assert.deepEqual(await balances(), [0n, 40_000_000n]);
  await fund(5_000_000n);
  assert.ok(await send(node, s.gas, node.factory, sweep), 'the gas payer named at deployment sweeps');
  assert.deepEqual(await balances(), [0n, 45_000_000n]);
  // The gas key is replaced: only the Safe names the new sweeper, never zero; the old key is refused from then on.
  assert.equal(await send(node, s.gas, node.factory, setSweeperCall(s.gas.address)), false, 'the sweeper cannot change the sweeper');
  assert.equal(await s.exec(node.factory, setSweeperCall('0x' + '0'.repeat(40))), false, 'a zero sweeper is refused');
  assert.ok(await s.exec(node.factory, setSweeperCall(s.spare.address)));
  assert.equal('0x' + (await node.simulate(s.spare.address, node.factory, '0x9189a59e')).value.slice(-40), s.spare.address);
  await fund(7_000_000n);
  assert.equal(await send(node, s.gas, node.factory, sweep), false, 'the replaced key is refused');
  assert.ok(await send(node, s.spare, node.factory, sweep), 'the new sweeper sweeps');
  assert.deepEqual(await balances(), [0n, 52_000_000n]);
});

test('a legacy network signs EIP-155 transactions the node accepts and runs', async () => {
  const f = await setup({ chainId: 97, id: 'bsc-testnet', txType: 'legacy', symbol: 'BNB' });
  const p = await f.player();
  await f.mint([[f.node.usdt, p, 150_000_000n]]);
  await f.drive(6);
  const [sweep] = await f.sweeps();
  assert.deepEqual([sweep.state, sweep.tx_type], ['final', 0]);
  const [attempt] = await f.txs();
  const fields = RLP.decode(toBytes(attempt.raw)) as Uint8Array[];
  assert.ok([97n * 2n + 35n, 97n * 2n + 36n].includes(int(fields[6])), 'v carries the chain id');
  assert.deepEqual(f.ours().map(m => m.type), [0]);
  assert.equal(await f.node.tokenBalance(f.node.usdt, TREASURY), 150_000_000n);
});

test('after a freeze the new address is deployed from its own salt on a real EVM and its money reaches the treasury; the old address keeps the frozen token', async () => {
  const f = await setup();
  const p = await f.player();
  const old = depositAddressForVersion(f.node.factory, p, 0), current = depositAddressForVersion(f.node.factory, p, 1);
  assert.equal(old, f.address(p));
  // On the first address: a credited USDC deposit, a USDT one and a USDC transfer the owner froze.
  const { keys } = await f.mint([[f.node.usdc, p, 60_000_000n], [f.node.usdt, p, 45_000_000n], [f.node.usdc, p, 30_000_000n]]);
  const deposit = (await f.db.prepare('SELECT * FROM chain_deposits WHERE id=?').get(keys[2]))!;
  await f.db.prepare('DELETE FROM chain_deposits WHERE id=?').run(keys[2]);
  await f.db.prepare(`INSERT INTO chain_deposit_checks(id,network,account_id,address,token,contract,sender,tx_hash,log_index,block_number,block_hash,raw_amount,
    units,log_json,state,cause,held_at,decision,decision_id,decided_by,decided_at,decision_reason,next_try_at,found_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'{}','frozen','score',?,'freeze',?,?,?,'Отправитель под санкциями',?,?,?,?)`).run(keys[2], f.network.id, p, old, 'USDC',
    f.node.usdc, '0x' + '5e'.repeat(20), deposit.tx_hash, deposit.log_index, deposit.block_number, deposit.block_hash, deposit.raw_amount, deposit.units,
    f.now, randomUUID(), randomUUID(), f.now, f.now, f.now, f.now, f.now);
  // The freeze retired the first address and gave version 1, as ChainDepositStore.decideDeposit writes them; the player sends to the new one.
  await f.db.prepare('UPDATE chain_addresses SET retired_at=?,retired_by=? WHERE network=? AND account_id=?').run(f.now, keys[2], f.network.id, p);
  await f.mint([[f.node.usdc, p, 150_000_000n, 1]]);
  assert.equal(await f.node.code(current), '0x', 'nothing is deployed at the new address before its sweep');
  await f.drive(8);
  const sweeps = await f.sweeps();
  assert.ok(sweeps.length >= 2 && sweeps.every(s => s.state === 'final'));
  const items = await f.db.prepare('SELECT i.address,i.salt FROM chain_sweep_items i ORDER BY i.sweep_id,i.position').all();
  assert.deepEqual(items.map(i => [i.address, i.salt]).sort(), [[old, versionSalt(p, 0)], [current, versionSalt(p, 1)]].sort(),
    'USDT of the first address and USDC of the new one, each with its own salt');
  assert.notEqual(await f.node.code(current), '0x', 'the factory deployed the forwarder at the new address from its salt');
  const swept = sweeps.flatMap(s => sweptLogs(f, String(s.final_hash)));
  assert.deepEqual(swept.map(([address, amount]) => [address, amount]).sort(), [[current, 150_000_000n], [old, 45_000_000n]].sort());
  assert.deepEqual([await f.node.tokenBalance(f.node.usdc, TREASURY), await f.node.tokenBalance(f.node.usdt, TREASURY)], [150_000_000n, 45_000_000n]);
  assert.deepEqual([await f.node.tokenBalance(f.node.usdc, old), await f.node.tokenBalance(f.node.usdc, current)], [90_000_000n, 0n],
    'the first address keeps its USDC: the frozen transfer and the deposit credited before it');
  const sent = f.ours().length;
  f.advance(PAUSE_MS + RECHECK_MS); await f.drive(6);
  assert.equal(f.ours().length, sent, 'the frozen token of the first address is never swept');
});

test('an address the issuer blacklisted is found by real estimates and left out, and swept after the issuer lifts it', async () => {
  const f = await setup();
  const ids = [await f.player(), await f.player(), await f.player(), await f.player()];
  await f.mint(ids.map(id => [f.node.usdc, id, 40_000_000n] as [string, string, bigint]));
  const frozen = f.address(ids[2]);
  await f.blacklist(frozen, true);
  await f.drive(6);
  assert.deepEqual(f.codes('sweep-frozen').map(a => a.params), [{ token: 'USDC', address: frozen, units: '40000000' }]);
  assert.deepEqual([await f.node.tokenBalance(f.node.usdc, TREASURY), await f.node.tokenBalance(f.node.usdc, frozen)], [120_000_000n, 40_000_000n]);
  assert.deepEqual((await f.marks()).filter(m => m.frozen_at !== null).map(m => m.address), [frozen]);
  await f.blacklist(frozen, false);
  f.advance(RECHECK_MS);
  await f.drive(6);
  assert.equal(f.codes('sweep-unfrozen').length, 1);
  assert.deepEqual([await f.node.tokenBalance(f.node.usdc, TREASURY), await f.node.tokenBalance(f.node.usdc, frozen)], [160_000_000n, 0n]);
});

test('a blacklisted treasury fails the probe: the token waits and no address is marked', async () => {
  const f = await setup();
  const ids = [await f.player(), await f.player()];
  await f.mint(ids.map(id => [f.node.usdc, id, 80_000_000n] as [string, string, bigint]));
  await f.blacklist(TREASURY, true);
  await f.drive(4);
  assert.deepEqual([f.codes('sweep-token').length, (await f.marks()).length, f.ours().length, f.node.sent.length], [1, 0, 0, 0]);
});

test('a transaction below the base fee waits in the pool; the node takes only a replacement 10% higher, and that one is mined', async () => {
  const f = await setup();
  const p = await f.player();
  await f.mint([[f.node.usdc, p, 150_000_000n]]);
  await f.sweeper.step();
  const [sweep] = await f.sweeps(), [attempt] = await f.txs();
  f.node.baseFee = 30_000_000n;
  await f.node.mine();
  assert.equal(f.ours().length, 0, 'held below the base fee');
  // A replacement 5% higher is refused by the node's own rule.
  const salts = (await f.db.prepare('SELECT salt FROM chain_sweep_items WHERE sweep_id=? ORDER BY position').all(sweep.id)).map(i => String(i.salt));
  const held = { tip: BigInt(attempt.tip_wei), maxFee: BigInt(attempt.max_fee_wei) };
  const low = buildSweepTransaction(f.network, f.node.usdc, salts, 0n, { tip: held.tip * 105n / 100n, maxFee: held.maxFee * 105n / 100n }, BigInt(sweep.gas_limit));
  const lowRaw = signedRaw(low, SIGNER.sign(signingDigest(low)));
  await assert.rejects(f.clients.primary.send(lowRaw, transactionHash(lowRaw)), (error: ChainRpcError) => error.reason === 'underpriced');
  f.advance(61_000); await f.sweeper.step();
  const attempts = await f.txs();
  assert.equal(attempts.length, 2);
  assert.ok(BigInt(attempts[1].max_fee_wei) * 10n >= BigInt(attempt.max_fee_wei) * 11n);
  await f.drive(4);
  const [done] = await f.sweeps();
  assert.deepEqual([done.state, done.final_hash], ['final', attempts[1].hash]);
  assert.deepEqual(f.ours().map(m => m.hash), [attempts[1].hash]);
});

test('a crash after saving and before sending, and a lost answer, both end with exactly one mined transaction of the saved bytes', async () => {
  const f = await setup();
  const p = await f.player();
  await f.mint([[f.node.usdc, p, 150_000_000n]]);
  for (const role of ['primary', 'secondary'] as const) f.clients[role].send = async () => { throw new Error('killed'); };
  await f.sweeper.step();
  const [attempt] = await f.txs();
  assert.deepEqual([f.node.sent.length, attempt.accepted_at], [0, null]);
  f.restart();
  f.advance(30_000); await f.sweeper.step();
  assert.deepEqual(f.node.sent, [attempt.hash]);
  await f.drive(4);
  assert.deepEqual(f.ours().map(m => m.hash), [attempt.hash]);

  const g = await setup();
  const q = await g.player();
  await g.mint([[g.node.usdc, q, 150_000_000n]]);
  g.lose.primary = 1; g.lose.secondary = 1;
  await g.sweeper.step();
  const [lost] = await g.txs();
  assert.deepEqual([g.node.sent, lost.accepted_at], [[lost.hash], null], 'the node took it, the answers never came');
  g.restart();
  g.advance(30_000); await g.sweeper.step();
  assert.notEqual((await g.txs())[0].accepted_at, null, 'already known counts as accepted');
  await g.drive(4);
  assert.deepEqual(g.ours().map(m => m.hash), [lost.hash]);
  assert.equal((await g.sweeps())[0].state, 'final');
});

test('a reorganisation drops the mined sweep: it is sent again, mined once in a new block, and the treasury gets the money once', async () => {
  const f = await setup();
  const p = await f.player();
  await f.mint([[f.node.usdc, p, 150_000_000n]]);
  await f.sweeper.step();
  const { block } = await f.node.mine();
  f.advance(60_000); await f.sweeper.step();
  assert.equal(Number((await f.sweeps())[0].seen_block), Number(block));
  await f.node.reorg();
  assert.equal(await f.node.tokenBalance(f.node.usdc, TREASURY), 0n);
  await f.drive(10);
  const [done] = await f.sweeps();
  assert.equal(done.state, 'final');
  assert.ok(Number(done.final_block) > Number(block));
  assert.ok(f.lines.some(line => line.endsWith('reorged out')));
  assert.equal(await f.node.tokenBalance(f.node.usdc, TREASURY), 150_000_000n);
  assert.equal(f.ours().length, 1);
});

test('the node refuses a changed byte, the same bytes on another chain and a high s', async () => {
  const f = await setup();
  const p = await f.player();
  await f.mint([[f.node.usdc, p, 150_000_000n]]);
  await f.sweeper.step();
  const [attempt] = await f.txs();
  const raw = String(attempt.raw), refused = (error: ChainRpcError) => error instanceof ChainRpcError && error.reason === 'rejected';
  const at = raw.indexOf(f.node.usdc.slice(2));
  const changed = raw.slice(0, at) + (raw[at] === 'a' ? 'b' : 'a') + raw.slice(at + 1);
  await assert.rejects(f.clients.secondary.send(changed, transactionHash(changed)), refused);
  const other = await EvmNode.create(1, { senders: [[PAYER, 10n ** 18n]], treasury: TREASURY, sweeper: PAYER });
  await assert.rejects(new JsonRpcSweepClient('https://c.example/key', other.fetcher()).send(raw, attempt.hash), refused);
  const fields = RLP.decode(toBytes(raw).slice(1)) as Uint8Array[];
  const high = '0x02' + hex(RLP.encode([...fields.slice(0, 9), minimal(1n - int(fields[9])), fields[10], minimal(N - int(fields[11]))]));
  await assert.rejects(f.clients.secondary.send(high, transactionHash(high)), refused);
  assert.deepEqual(f.node.sent, [attempt.hash]);
});

test('20 random rounds of deposits and blacklists: the treasury plus the blacklisted addresses hold everything minted', async () => {
  const f = await setup();
  let seed = 7;
  const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const ids = await Promise.all(Array.from({ length: 8 }, () => f.player()));
  const blacklisted = new Set<string>();
  for (let round = 0; round < 20; round++) {
    const list: [string, string, bigint][] = [];
    for (let i = 0, n = 1 + random(4); i < n; i++) {
      list.push([random(3) === 0 ? f.node.usdt : f.node.usdc, ids[random(ids.length)], BigInt(1 + random(80)) * 1_000_000n]);
    }
    await f.mint(list);
    if (random(4) === 0) {
      const address = f.address(ids[random(ids.length)]);
      const value = !blacklisted.has(address);
      await f.blacklist(address, value);
      if (value) blacklisted.add(address); else blacklisted.delete(address);
    }
    await f.drive(5);
  }
  // Time for paused networks, daily rechecks and the last sweeps.
  for (let i = 0; i < 3; i++) { f.advance(PAUSE_MS + RECHECK_MS); await f.drive(10); }
  const sweeps = await f.sweeps();
  assert.ok(sweeps.length >= 5 && sweeps.every(s => s.state !== 'open'));
  assert.ok(f.codes('sweep-frozen').length > 0 && sweeps.some(s => s.token === f.node.usdt), 'the rounds froze an address and swept both tokens');
  for (const token of [f.node.usdc, f.node.usdt]) {
    let held = 0n;
    for (const id of ids) {
      const balance = await f.node.tokenBalance(token, f.address(id));
      if (token === f.node.usdc && blacklisted.has(f.address(id))) held += balance;
      else assert.equal(balance, 0n, 'every address the issuer did not block is empty');
    }
    const treasury = await f.node.tokenBalance(token, TREASURY);
    assert.equal(treasury + held, f.minted.get(token) ?? 0n);
    const swept = sweeps.filter(s => s.token === token && s.state === 'final').reduce((sum, s) => sum + BigInt(s.swept_raw), 0n);
    assert.equal(swept, treasury, 'the recorded swept amounts are the treasury balance');
  }
});
