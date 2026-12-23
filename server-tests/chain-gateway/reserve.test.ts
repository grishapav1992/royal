import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../../server/database';
import { CryptoStore } from '../../server/crypto/store';
import { cryptoConfig } from '../../server/crypto/config';
import type { CryptoProvider } from '../../server/crypto/nowpayments';
import type { ChainGatewayConfig, ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore } from '../../server/chain-gateway/deposits';
import { ChainReserve } from '../../server/chain-gateway/reserve';
import type { ChainReader } from '../../server/chain-gateway/rpc';

// What the casino has in the own gateway (server/chain-gateway/reserve.ts). In doubt the sum is smaller, never larger: money counted twice,
// or money that may still disappear, would let the owner credit players with money the casino does not have.

const USD = 1_000_000n, USDC = '0x' + 'c0'.repeat(20), EURC = '0x' + 'e0'.repeat(20), OLD = '0x' + '0d'.repeat(20), TREASURY = '0x' + '7a'.repeat(20), HASH = '0x' + 'b1'.repeat(32);
const network = (value: Partial<ChainNetwork> = {}) => ({ id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: '0x' + 'fa'.repeat(20), blockSeconds: 2, maxBlockRange: 500,
  lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6, currency: 'USD' }, { symbol: 'USDT', contract: EURC, decimals: 6, currency: 'USD' }],
  primaryRpc: 'https://a.example/key', secondaryRpc: 'https://b.example/key', dailyRequestBudget: { primary: 1000, secondary: 1000 }, depositRisk: { mode: 'testnet-skip', holdScore: 71 },
  sweep: { treasury: TREASURY }, ...value }) as unknown as ChainNetwork;
const settings = (networks: ChainNetwork[], enabled = true) => ({ enabled, autoApproveEnabled: false, minDepositUnits: USD, playerDailyWithdrawals: 1, networks }) as unknown as ChainGatewayConfig;

const open: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of open.splice(0).reverse()) await close().catch(() => {}); });

async function fixture() {
  const db = new PostgresDatabase(':memory:'), account = randomUUID();
  open.push(async () => { await db.dropSchema().catch(() => {}); await db.close(); });
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)'); await db.prepare('INSERT INTO accounts VALUES(?)').run(account);
  const none = new Proxy({}, { get: () => () => { throw new Error('asks nobody'); } });
  const ledger = new CryptoStore(db, { ...cryptoConfig({}), enabled: false, withdrawals: false }, none as CryptoProvider, undefined, undefined, undefined, undefined, true);
  const config = settings([network()]), chain = new ChainDepositStore(ledger, config, () => ({ primary: none as ChainReader, secondary: none as ChainReader }), Date.now, () => {});
  await chain.ready;
  let block = 1000;
  const address = (n: number) => '0x' + n.toString(16).padStart(40, '0');
  return { db, config, reserve: new ChainReserve(db, config, async () => 0n),
    /** A recorded deposit of `usd` on address n; its block, for a sweep mark. */
    async deposit(n: number, usd: bigint, { state = 'credited', finality, token = USDC, net = 'base-sepolia' }: { state?: string; finality?: string; token?: string; net?: string } = {}) {
      const tx = '0x' + randomUUID().replaceAll('-', '').padEnd(64, '7'), id = `${net}:${tx}:0`, units = String(usd * USD); block++;
      await db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,block_hash,raw_amount,units,state,operation_id,created_at)
        VALUES (?,?,?,?,'USDC',?,?,0,?,?,?,?,?,NULL,1)`).run(id, net, account, address(n), token, tx, block, HASH, units, units, state);
      if (finality) await db.prepare(`INSERT INTO chain_deposit_finality(id,network,account_id,token,contract,address,tx_hash,raw_amount,units,block_number,block_hash,log_index,state,next_try_at,
        created_at,updated_at,final_at,rolled_back_at,resolve_id,resolved_by,resolved_at,resolve_reason) VALUES (?,?,?,'USDC',?,?,?,?,?,?,?,0,?,1,1,1,?,?,?,?,?,?)`).run(id, net, account, token, address(n), tx,
        units, units, block, HASH, finality, finality === 'final' ? 1 : null, ['rolled_back', 'resolved'].includes(finality) ? 1 : null,
        ...(finality === 'resolved' ? [randomUUID(), account, 1, 'Проверено'] : [null, null, null, null]));
      return block;
    },
    /** A transfer the risk check holds on address n. */
    async held(n: number, usd: bigint, state: 'checking' | 'released') {
      const tx = '0x' + randomUUID().replaceAll('-', '').padEnd(64, '7'); block++;
      await db.prepare(`INSERT INTO chain_deposit_checks(id,network,account_id,address,token,contract,sender,tx_hash,log_index,block_number,block_hash,raw_amount,units,log_json,state,next_try_at,
        found_at,created_at,updated_at,released_at) VALUES (?,'base-sepolia',?,?,'USDC',?,?,?,0,?,?,?,?,'{}',?,1,1,1,1,?)`).run(`base-sepolia:${tx}:0`, account, address(n), USDC, address(9999), tx, block, HASH,
        String(usd * USD), String(usd * USD), state, state === 'released' ? 1 : null);
      return block;
    },
    async mark(n: number, swept: number | null, value: { frozen?: boolean; emptied?: bigint } = {}) {
      await db.prepare(`INSERT INTO chain_sweep_marks(network,token,address,account_id,swept_block,swept_log,frozen_at,frozen_checked_at,emptied_at,emptied_units,updated_at) VALUES ('base-sepolia',?,?,?,?,?,?,?,?,?,1)`)
        .run(USDC, address(n), account, swept, swept === null ? null : 0, value.frozen ? 1 : null, value.frozen ? 1 : null, value.emptied ? 1 : null, value.emptied ? String(value.emptied * USD) : null);
    },
    /** A sweep of address n: open, or ended. */
    async sweep(n: number, state: 'open' | 'final') {
      const { id } = (await db.prepare(`INSERT INTO chain_sweeps(network,chain_id,factory,payer,nonce,token,symbol,decimals,reason,addresses,expected_units,tx_type,gas_limit,gas_estimate,l1_fee_wei,state,
        next_check_at,created_at,ended_at,updated_at) VALUES ('base-sepolia',84532,?,?,?,?,'USDC',6,'amount',1,1,2,50000,40000,'0',?,1,1,?,1) RETURNING id`).get(address(1), address(2), ++block, USDC, state, state === 'open' ? null : 1))!;
      await db.prepare('INSERT INTO chain_sweep_items(sweep_id,position,address,salt,account_id,expected_units) VALUES (?,0,?,?,?,1)').run(id, address(n), HASH, account);
    } };
}

test('credited deposits on the addresses count, by the rules of a sweep: not one that may disappear, is frozen, or is moved already', async () => {
  const f = await fixture(), sum = async () => Number((await f.reserve.recorded()).units) / 1e6;
  assert.equal(await sum(), 0);
  await f.deposit(10, 5n); await f.deposit(10, 7n, { finality: 'final' }); assert.equal(await sum(), 12);
  // Not final yet, rolled back, closed by the owner.
  await f.deposit(11, 100n, { finality: 'provisional' }); await f.deposit(12, 100n, { finality: 'rolled_back' }); await f.deposit(13, 100n, { finality: 'resolved' }); assert.equal(await sum(), 12);
  assert.equal((await f.reserve.recorded()).waiting, 100n * USD, 'only the first of them will count by itself');
  // Swept ones are in the casino wallet; one that came after the sweep counts again.
  await f.mark(14, await f.deposit(14, 100n)); assert.equal(await sum(), 12); await f.deposit(14, 3n); assert.equal(await sum(), 15);
  // The issuer froze the address, or took part of the coins from it.
  await f.deposit(15, 100n); await f.mark(15, null, { frozen: true }); assert.equal(await sum(), 15);
  await f.deposit(16, 10n); await f.mark(16, null, { emptied: 4n }); assert.equal(await sum(), 21); await f.deposit(17, 10n); await f.mark(17, null, { emptied: 40n }); assert.equal(await sum(), 21);
  // A network or a coin no longer in the settings: nobody asks its wallet, nobody sweeps it.
  await f.deposit(18, 100n, { net: 'base' }); await f.deposit(19, 100n, { token: OLD }); assert.equal(await sum(), 21); await f.deposit(20, 2n, { token: EURC }); assert.equal(await sum(), 23);
});

test('the coins of a sweep under way count in neither place, or only where they are, never twice', async () => {
  const f = await fixture(), sum = async () => Number((await f.reserve.recorded()).units) / 1e6;
  await f.deposit(10, 5n); await f.deposit(11, 7n); await f.sweep(10, 'open'); assert.deepEqual(await f.reserve.recorded(), { units: 7n * USD, waiting: 5n * USD });
  await f.db.exec("UPDATE chain_sweeps SET state='reverted',ended_at=1"); assert.deepEqual([await sum(), (await f.reserve.recorded()).waiting], [12, 0n]);
});

test('coins that came into the casino wallet but belong to no balance are taken off', async () => {
  const f = await fixture(), sum = async () => Number((await f.reserve.recorded()).units) / 1e6; await f.deposit(9, 50n);
  // Small transfers kept until the minimum and held ones: still on their address they are in neither sum.
  const small = await f.deposit(10, 3n, { state: 'below_minimum' }); await f.deposit(11, 4n, { state: 'review' }); const held = await f.held(12, 6n, 'checking'); await f.held(13, 8n, 'released'); assert.equal(await sum(), 50);
  await f.mark(10, small); assert.equal(await sum(), 47); await f.mark(12, held); assert.equal(await sum(), 41);
  await f.sweep(11, 'open'); assert.equal(await sum(), 37); await f.mark(13, 99999); assert.equal(await sum(), 37, 'a released one is counted as a deposit');
});

test('the wallets: every network answers in time or the sum is unknown; a receive-only network and test coins beside real money do not count', async () => {
  const f = await fixture(), asked: string[] = [], held = (values: Record<string, bigint | Error>) => async (n: ChainNetwork, wallet: string) => {
    asked.push(n.id + ' ' + wallet); const value = values[n.id]; if (value instanceof Error) throw value; return value; };
  const two = settings([network(), network({ id: 'other', payout: { treasury: '0x' + '7b'.repeat(20) } as never }), network({ id: 'receive', sweep: undefined })]);
  const reserve = new ChainReserve(f.db, two, held({ 'base-sepolia': 5n, other: 8n })); assert.equal(await reserve.wallets(), 13n);
  assert.deepEqual(asked, ['base-sepolia ' + TREASURY, 'other 0x' + '7b'.repeat(20)]);
  await assert.rejects(new ChainReserve(f.db, two, held({ 'base-sepolia': 5n, other: new Error('silent') })).wallets(), /silent/);
  await assert.rejects(new ChainReserve(f.db, two, () => new Promise(() => {}), false, Date.now, 20).wallets(), /did not arrive in time/);
  // connected: whether credits can be covered by the own gateway at all.
  const connected = (config: ChainGatewayConfig, real = false) => new ChainReserve(f.db, config, async () => 1n, real).connected;
  assert.deepEqual([connected(two), connected(settings([network()], false)), connected(settings([network({ sweep: undefined })])), connected(settings([network()]), true),
    connected(settings([network({ id: 'base', chainId: 8453 })]), true)], [true, false, false, false, true]);
  assert.deepEqual([reserve.test, new ChainReserve(f.db, settings([network(), network({ id: 'base', chainId: 8453 })]), async () => 1n).test], [false, false]);
  assert.equal(f.reserve.test, true);
});

test('the report reads the wallets at most every twenty seconds, and an unknown sum is unknown, not zero', async () => {
  const f = await fixture(); let now = 1000, calls = 0, value: bigint | null = 5n;
  const reserve = new ChainReserve(f.db, f.config, async () => { calls++; if (value === null) throw new Error('silent'); return value; }, false, () => now);
  assert.deepEqual(await Promise.all([reserve.shown(), reserve.shown()]), [{ units: 5n, at: 1000 }, { units: 5n, at: 1000 }]); value = null; now += 20_000;
  assert.deepEqual([await reserve.shown(), calls], [{ units: 5n, at: 1000 }, 1]); now++; assert.deepEqual([await reserve.shown(), calls], [{ units: null, at: 21_001 }, 2]);
  // A credit never uses the reading of the report.
  value = 9n; assert.deepEqual([await reserve.wallets(), calls], [9n, 3]);
});
