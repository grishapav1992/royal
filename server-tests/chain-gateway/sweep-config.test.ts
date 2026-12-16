import test from 'node:test';
import assert from 'node:assert/strict';
import { chainGatewayConfig } from '../../server/chain-gateway/config';

const FACTORY = '0xfac7000000000000000000000000000000000001';
const USDC = '0x0000000000000000000000000000000000c0ffee';
const TREASURY = '0x7000000000000000000000000000000000000007';
const PAYER = '0x9a50000000000000000000000000000000000009';

const ENV = {
  CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/cfg.json',
  ...Object.fromEntries(['BASE_SEPOLIA', 'BASE', 'LOCAL', 'POLYGON_AMOY', 'BNB_TESTNET', 'ARBITRUM', 'ETHEREUM_SEPOLIA'].flatMap(id => [
    ['CHAIN_GATEWAY_RPC_' + id + '_PRIMARY', 'https://one.example/' + id], ['CHAIN_GATEWAY_RPC_' + id + '_SECONDARY', 'https://two.example/' + id],
  ])),
};
const SWEEP = {
  enabled: true, treasury: TREASURY, txType: 'eip1559', l1Fee: 'op-stack', maxFeeGwei: '0.05', minTipGwei: '0.001', nativeUsd: '5000',
  maxFeeShareBps: 100, batchUsd: 500, maxWaitHours: 168, maxAddresses: 50, lowGasBalance: '0.01',
};
// Deposits skip the risk check on test chain ids only; a production chain id has MistTrack.
const skipsRisk = (chainId: unknown) => [84532, 11155111, 80002, 421614, 97, 31337].includes(chainId as number);
const network = (extra: Record<string, unknown> = {}) => ({ id: 'base-sepolia', name: 'Base Sepolia', chainId: 84532, factory: FACTORY, blockSeconds: 2,
  maxBlockRange: 500, lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: USDC, decimals: 6 }],
  dailyRequestBudget: { primary: 100000, secondary: 100000 },
  depositRisk: { mode: skipsRisk(extra.chainId ?? 84532) ? 'testnet-skip' : 'misttrack', holdScore: 71 }, ...extra });
const load = (file: Record<string, unknown>) => chainGatewayConfig(ENV, () => JSON.stringify({ mistTrackDailyRequests: 5000, ...file }));
const sweeping = (sweep: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  load({ gasPayer: PAYER, networks: [network({ sweep, ...extra })] }).networks[0];
const without = (key: string) => Object.fromEntries(Object.entries(SWEEP).filter(([k]) => k !== key));

test('a sweep block is parsed into wei, cents, ledger units and milliseconds, with the coin fixed by the network', () => {
  const config = load({ gasPayer: PAYER.toUpperCase().replace('0X', '0x'), networks: [network({ sweep: SWEEP })] });
  assert.equal(config.gasPayer, PAYER);
  assert.deepEqual(config.networks[0].sweep, {
    enabled: true, treasury: TREASURY, txType: 'eip1559', l1Fee: 'op-stack', maxFeeWei: 50_000_000n, minTipWei: 1_000_000n, nativeUsdCents: 500_000n,
    maxFeeShareBps: 100, batchUnits: 500_000_000n, maxWaitMs: 168 * 3_600_000, maxAddresses: 50, lowGasWei: 10n ** 16n, symbol: 'ETH',
  });
  const edges = sweeping({ ...SWEEP, maxFeeGwei: '10000', minTipGwei: '10000', nativeUsd: '0.01', maxFeeShareBps: 1000, batchUsd: 1_000_000,
    maxWaitHours: 720, maxAddresses: 100, lowGasBalance: '1000' }).sweep!;
  assert.deepEqual([edges.maxFeeWei, edges.minTipWei, edges.nativeUsdCents, edges.batchUnits, edges.maxWaitMs, edges.lowGasWei],
    [10n ** 13n, 10n ** 13n, 1n, 10n ** 12n, 720 * 3_600_000, 1000n * 10n ** 18n]);
  const smallest = sweeping({ ...SWEEP, maxFeeGwei: '0.000000001', minTipGwei: '0', nativeUsd: '1000000', maxFeeShareBps: 1, batchUsd: 1,
    maxWaitHours: 1, maxAddresses: 1, lowGasBalance: '0.000000000000000001' }).sweep!;
  assert.deepEqual([smallest.maxFeeWei, smallest.minTipWei, smallest.nativeUsdCents, smallest.lowGasWei], [1n, 0n, 100_000_000n, 1n]);
  assert.equal(sweeping({ ...SWEEP, enabled: false }).sweep?.enabled, false);
  const coins = (id: string, chainId: number, l1Fee: string) =>
    load({ gasPayer: PAYER, networks: [network({ id, chainId, sweep: { ...SWEEP, l1Fee, txType: id.startsWith('bnb') ? 'legacy' : 'eip1559' } })] }).networks[0].sweep!;
  assert.equal(coins('polygon-amoy', 80002, 'none').symbol, 'POL');
  assert.deepEqual([coins('bnb-testnet', 97, 'none').symbol, coins('bnb-testnet', 97, 'none').txType], ['BNB', 'legacy']);
  assert.equal(coins('local', 31337, 'none').symbol, 'ETH');
});

test('every sweep field is required, typed and bounded; decimals come only as strings', () => {
  for (const key of Object.keys(SWEEP)) {
    assert.throws(() => sweeping(without(key)), new RegExp('^Error: Invalid sweep settings for base-sepolia$'), 'missing ' + key);
  }
  assert.throws(() => sweeping({ ...SWEEP, extra: 1 }), /^Error: Invalid sweep settings for base-sepolia$/, 'an extra key');
  for (const sweep of [null, [], 'on', true]) assert.throws(() => sweeping(sweep as never), /Invalid sweep settings for base-sepolia/, String(sweep));
  const bad: Record<string, unknown[]> = {
    enabled: ['true', 1, null],
    treasury: [123, '0x123', TREASURY + '0', 'x' + TREASURY.slice(1), null],
    txType: ['EIP1559', 'type2', 2, null],
    l1Fee: ['op', 'none', null, true],
    // Decimals as JSON numbers lose precision; too many fraction digits, leading zeros and signs are refused too.
    maxFeeGwei: [0.05, '0', '0.0000000001', '10000.000000001', '10001', '100000', '01', '.5', '5.', '-1', '1e3', ' 1', null],
    minTipGwei: [0.001, '0.0000000001', '0.050000001', '-0', '00', null],
    nativeUsd: [5000, '0', '0.001', '1000000.01', '10000000', '5,000', null],
    maxFeeShareBps: [0, 1001, 1.5, '100', null],
    batchUsd: [0, 1_000_001, 2.5, '500', null],
    maxWaitHours: [0, 721, 0.5, '168', null],
    maxAddresses: [0, 101, 10.5, '50', null],
    lowGasBalance: [0.01, '0', '0.0000000000000000001', '1000.000000000000000001', '10000', '1e-2', null],
  };
  for (const [key, values] of Object.entries(bad)) {
    for (const value of values) {
      assert.throws(() => sweeping({ ...SWEEP, [key]: value }), new RegExp('^Error: Invalid sweep\\.' + key + ' for base-sepolia$'), key + ' = ' + JSON.stringify(value));
    }
  }
});

test('the treasury, the gas payer, the L1 fee rule and chain ids are checked across the file', () => {
  for (const treasury of ['0x' + '0'.repeat(40), FACTORY, FACTORY.toUpperCase().replace('0X', '0x'), PAYER]) {
    assert.throws(() => sweeping({ ...SWEEP, treasury }), /^Error: Invalid sweep\.treasury for base-sepolia$/, treasury);
  }
  // Base needs the L1 data fee, the local chain may model either way, every other network has none.
  assert.throws(() => sweeping({ ...SWEEP, l1Fee: 'none' }), /Invalid sweep\.l1Fee for base-sepolia/);
  assert.equal(load({ gasPayer: PAYER, networks: [network({ id: 'base', chainId: 8453, sweep: SWEEP })] }).networks[0].sweep?.l1Fee, 'op-stack');
  assert.throws(() => load({ gasPayer: PAYER, networks: [network({ id: 'base', chainId: 8453, sweep: { ...SWEEP, l1Fee: 'none' } })] }), /Invalid sweep\.l1Fee for base/);
  for (const l1Fee of ['none', 'op-stack']) {
    assert.equal(load({ gasPayer: PAYER, networks: [network({ id: 'local', chainId: 31337, sweep: { ...SWEEP, l1Fee } })] }).networks[0].sweep?.l1Fee, l1Fee);
  }
  for (const [id, chainId] of [['arbitrum', 42161], ['polygon-amoy', 80002], ['bnb-testnet', 97], ['ethereum-sepolia', 11155111]] as const) {
    assert.throws(() => load({ gasPayer: PAYER, networks: [network({ id, chainId, sweep: SWEEP })] }), new RegExp('Invalid sweep\\.l1Fee for ' + id));
    assert.equal(load({ gasPayer: PAYER, networks: [network({ id, chainId, sweep: { ...SWEEP, l1Fee: 'none' } })] }).networks[0].sweep?.l1Fee, 'none');
  }
  // Any sweep block needs the gas payer, even a disabled one; the payer itself must be a non-zero address.
  for (const enabled of [true, false]) {
    assert.throws(() => load({ networks: [network({ sweep: { ...SWEEP, enabled } })] }), /gasPayer is required/);
  }
  for (const gasPayer of ['0x' + '0'.repeat(40), '0x123', 42, null, PAYER + '00']) {
    assert.throws(() => load({ gasPayer, networks: [network({ sweep: SWEEP })] }), /^Error: Invalid gasPayer$/, String(gasPayer));
  }
  // One key pays on every sweeping network and each chain keeps its own nonce: two sweeping networks may not share a chain.
  const local = (extra: Record<string, unknown>) => network({ id: 'local', ...extra });
  assert.throws(() => load({ gasPayer: PAYER, networks: [network({ sweep: SWEEP }), local({ chainId: 84532, sweep: { ...SWEEP, l1Fee: 'none' } })] }),
    /^Error: Two sweeping networks share chain id 84532$/);
  assert.throws(() => load({ gasPayer: PAYER, networks: [network({ sweep: SWEEP }), local({ chainId: 84532, sweep: { ...SWEEP, enabled: false } })] }),
    /Two sweeping networks share chain id 84532/);
  const shared = load({ gasPayer: PAYER, networks: [network({ sweep: SWEEP }), local({ chainId: 84532 })] });
  assert.deepEqual(shared.networks.map(n => !!n.sweep), [true, false], 'a network that does not sweep may share the chain id');
});

test('networks without a sweep block load as before, with or without a gas payer', () => {
  const plain = load({ networks: [network()] });
  assert.equal('sweep' in plain.networks[0], false);
  assert.equal('gasPayer' in plain, false);
  assert.deepEqual(Object.keys(plain.networks[0]).sort(), ['blockSeconds', 'chainId', 'dailyRequestBudget', 'depositRisk', 'factory', 'id', 'lookbackSeconds',
    'maxBlockRange', 'name', 'primaryRpc', 'secondaryRpc', 'tokens']);
  assert.equal(load({ gasPayer: PAYER, networks: [network()] }).gasPayer, PAYER);
  // The disabled gateway reads nothing, not even a broken sweep block.
  assert.deepEqual(chainGatewayConfig({ CHAIN_GATEWAY_CONFIG_FILE: '/cfg.json' }, () => { throw new Error('must not read'); }).networks, []);
});
