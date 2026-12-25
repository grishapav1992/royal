import test from 'node:test';
import assert from 'node:assert/strict';
import { isMainnetPayout, MAINNET_TOKENS, paymentGatewayConfig, payoutTokens } from '../../server/chain-gateway/config';
import { SUN, TRON_CHAIN_ID, tronAddress } from '../../server/chain-gateway/tron';
import { abnormalGas } from '../../server/chain-gateway/sweeps';
import { payoutGasCap } from '../../server/chain-gateway/transaction';

// The settings of TRON as the owner writes them: addresses as the wallets there show them, prices in sun, the vault named once.

const FACTORY = '0xfac7000000000000000000000000000000000001', VAULT = '0x7000000000000000000000000000000000000007', PAYER = '0x9a50000000000000000000000000000000000009';
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const SWEEP = { enabled: true, maxEnergySun: '210', nativeUsd: '0.29', maxFeeShareBps: 1000, batchUsd: 100, maxWaitHours: 168, maxAddresses: 20, lowGasBalance: '100' };
const PAYOUT = { enabled: true, minUnits: '1000000', maxUnits: '20000000', playerDailyUnits: '20000000', casinoDailyUnits: '50000000', autoApproveUnits: '0', riskReviewScore: 71,
  risk: 'misttrack', maxEnergySun: '210', lowGasBalance: '100', vaultDelay: 86_400 };
type Edit = (n: Record<string, unknown>) => void;
const read = (edit?: Edit, primary = 'https://one.invalid') => {
  const network: Record<string, unknown> = { id: 'tron', name: 'TRON', chainId: TRON_CHAIN_ID, factory: tronAddress(FACTORY), treasury: tronAddress(VAULT), blockSeconds: 3, maxBlockRange: 5000,
    lookbackSeconds: 3600, tokens: [{ symbol: 'USDT', contract: USDT, decimals: 6, blacklist: 'usdt' }], dailyRequestBudget: { primary: 100_000, secondary: 100_000 },
    depositRisk: { mode: 'misttrack', holdScore: 71 }, sweep: { ...SWEEP }, payout: { ...PAYOUT } };
  edit?.(network);
  return paymentGatewayConfig({ NODE_ENV: 'production', CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'f', CHAIN_GATEWAY_RPC_TRON_PRIMARY: primary,
    CHAIN_GATEWAY_RPC_TRON_SECONDARY: 'https://two.invalid#key' }, () => JSON.stringify({ gasPayer: PAYER, mistTrackDailyRequests: 100, dailyWithdrawals: 1, playerDailyWithdrawals: 1, networks: [network] })).networks[0];
};
const set = (block: 'sweep' | 'payout', change: Record<string, unknown>): Edit => n => { n[block] = { ...(n[block] as object), ...change }; };

test('the settings of TRON: T addresses become ours, the vault is the treasury and the module, prices are kept in 18 decimals', () => {
  const n = read();
  assert.equal(n.payoutError, undefined);
  assert.deepEqual([n.factory, n.treasury, n.sweep?.treasury, n.payout?.treasury, n.payout?.safe], [FACTORY, VAULT, VAULT, VAULT, { module: VAULT, delay: 86_400 }]);
  assert.deepEqual([n.tokens[0].contract, payoutTokens(n).length, isMainnetPayout(n)], [MAINNET_TOKENS.tron.contract, 1, true]);
  assert.deepEqual([n.sweep?.txType, n.sweep?.l1Fee, n.sweep?.maxFeeWei, n.sweep?.minTipWei, n.sweep?.lowGasWei, n.sweep?.symbol], ['tron', 'tron', 210n * SUN, 0n, 100n * 10n ** 18n, 'TRX']);
  assert.deepEqual([n.payout?.txType, n.payout?.maxFeeWei, n.payout?.symbol], ['tron', 210n * SUN, 'TRX']);
  // The form a contract tool prints is taken too.
  assert.deepEqual([read(x => { x.factory = FACTORY; x.treasury = VAULT; }).treasury, n.creditAt], [VAULT, undefined]);
  assert.deepEqual([abnormalGas({ id: 'tron' }, 2) > 2n * 130_285n + 60_000n, payoutGasCap(n)], [true, 400_000n]);
});

test('what does not fit TRON stops the start or turns the payouts off with a reason', () => {
  const starts = (edit: Edit) => () => read(edit);
  assert.throws(() => read(undefined, 'https://one.invalid/?key=SECRET'), (error: Error) => /Provider URL for tron must have no query/.test(error.message) && !error.message.includes('SECRET'));
  assert.throws(starts(n => { n.chainId = 1; }), /Invalid chainId for tron/);
  assert.throws(starts(n => { n.id = 'ethereum'; }), /Invalid chainId for ethereum/);
  assert.throws(starts(n => { delete n.treasury; }), /Invalid treasury for tron/);
  assert.throws(starts(n => { n.treasury = n.factory; }), /Invalid treasury for tron/);
  // One letter mistyped.
  assert.throws(starts(n => { n.factory = tronAddress(FACTORY).slice(0, -1) + (tronAddress(FACTORY).endsWith('x') ? 'y' : 'x'); }), /Invalid factory for tron/);
  assert.throws(starts(n => { n.maxBlockRange = 5001; }), /Invalid maxBlockRange for tron/);
  assert.throws(starts(n => { n.creditAt = 'safe'; }), /creditAt safe for tron/);
  assert.throws(starts(n => { n.tokens = [{ symbol: 'USDT', contract: tronAddress(PAYER), decimals: 6, blacklist: 'usdt' }]; }), /Only the approved coin/);
  assert.throws(starts(set('sweep', { maxFeeGwei: '1' })), /Invalid sweep settings for tron/);
  assert.throws(starts(set('sweep', { maxAddresses: 21 })), /Invalid sweep.maxAddresses for tron/);
  assert.throws(starts(set('sweep', { maxEnergySun: '0' })), /Invalid sweep.maxEnergySun for tron/);
  const off = (change: Record<string, unknown>) => { const n = read(set('payout', change)); assert.equal(n.payout, undefined); return n.payoutError; };
  assert.match(off({ vaultDelay: 0 })!, /vaultDelay must be whole seconds/);
  assert.match(off({ autoApproveUnits: '1000000' })!, /the owner approves every payout/);
  assert.match(off({ risk: 'testnet-skip' })!, /Invalid payout.risk for tron/);
  assert.match(off({ txType: 'eip1559' })!, /Invalid payout settings for tron/);
});
