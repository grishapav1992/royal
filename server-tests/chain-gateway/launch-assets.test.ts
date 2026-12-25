import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { paymentGatewayConfig } from '../../server/chain-gateway/config';
import { createPaymentRuntime } from '../../server/payments/runtime';

const USDC = { symbol: 'USDC', contract: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 };
const MOCK = { ...USDC, contract: '0x0000000000000000000000000000000000c0ffee' };
const BASE = {
  id: 'base', chainId: 8453, factory: '0xfac7000000000000000000000000000000000001',
  blockSeconds: 2, maxBlockRange: 500, lookbackSeconds: 3600, tokens: [USDC],
  dailyRequestBudget: { primary: 100000, secondary: 100000 }, depositRisk: { mode: 'misttrack', holdScore: 71 },
};
const SEPOLIA = { ...BASE, id: 'base-sepolia', chainId: 84532, tokens: [MOCK], depositRisk: { mode: 'testnet-skip', holdScore: 71 } };
const ENV = {
  CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: '/cfg.json',
  ...Object.fromEntries(['BASE', 'BASE_SEPOLIA', 'LOCAL', 'ARBITRUM', 'ETHEREUM_SEPOLIA', 'OPTIMISM_SEPOLIA', 'BNB_TESTNET', 'POLYGON_AMOY', 'ARBITRUM_SEPOLIA', 'AVALANCHE_FUJI',
    'TRON_NILE'].flatMap(id => [
    ['CHAIN_GATEWAY_RPC_' + id + '_PRIMARY', 'https://one.example/rpc'], ['CHAIN_GATEWAY_RPC_' + id + '_SECONDARY', 'https://two.example/rpc'],
  ])),
};

test('payment service refuses an arbitrary token labelled USDC before starting the database or workers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'royal-launch-assets-'));
  try {
    const file = join(dir, 'config.json');
    const env = {
      ...ENV, NODE_ENV: 'production', CHAIN_GATEWAY_CONFIG_FILE: file,
      PAYMENTS_REQUEST_SECRET: 'a'.repeat(64), PAYMENTS_EVENT_SECRET: 'b'.repeat(64),
      // A second guard immediately before the database makes even a failed test offline.
      PAYMENTS_GAME_EVENTS_URL: 'https://invalid.example/',
    };
    writeFileSync(file, JSON.stringify({ mistTrackDailyRequests: 5000, networks: [{ ...BASE, tokens: [MOCK] }] }));
    assert.throws(() => createPaymentRuntime(env), /^Error: Only the approved coin of a production network is allowed in the payment service: native USDC on Base, and USDT on /);
    writeFileSync(file, JSON.stringify({ mistTrackDailyRequests: 5000, networks: [BASE] }));
    assert.throws(() => createPaymentRuntime(env), /Invalid game payment-event URL/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** The test networks of USDT, each with the coin its production network has. */
const TESTS = ([['ethereum-sepolia', 11155111], ['optimism-sepolia', 11155420], ['bnb-testnet', 97, 18], ['polygon-amoy', 80002], ['arbitrum-sepolia', 421614], ['avalanche-fuji', 43113],
  ['tron-nile', 3448148188]] as const).map(([id, chainId, decimals = 6]) => ({ ...SEPOLIA, id, chainId, tokens: [{ ...MOCK, symbol: 'USDT', decimals }],
    // The casino wallet of TRON is named by the network itself.
    ...(id === 'tron-nile' ? { treasury: '0x00000000000000000000000000000000000dec1c' } : {}) }));
test('the deployed service takes test coins only by its own switch, only on public test networks and for the accounts of the list', () => {
  const account = '3f2b1c9e-6a44-4f0e-9d37-2f0b7a1c5e88';
  const on = { ...ENV, NODE_ENV: 'production', CHAIN_GATEWAY_TEST_NETWORK_ENABLED: 'true', CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS: account };
  const load = (networks: unknown[], env: Record<string, string | undefined> = {}) =>
    paymentGatewayConfig({ ...on, ...env }, () => JSON.stringify({ mistTrackDailyRequests: 5000, networks }));
  const config = load([SEPOLIA]);
  assert.deepEqual([config.networks[0].id, config.networks[0].chainId, config.trialAccountIds], ['base-sepolia', 84532, [account]]);
  // Off by default, whatever else is set, and nothing but true or false.
  assert.throws(() => load([SEPOLIA], { CHAIN_GATEWAY_TEST_NETWORK_ENABLED: undefined }), refused);
  assert.throws(() => load([SEPOLIA], { CHAIN_GATEWAY_TEST_NETWORK_ENABLED: 'false' }), refused);
  assert.throws(() => load([SEPOLIA], { CHAIN_GATEWAY_TEST_NETWORK_ENABLED: '1' }), /^Error: Invalid CHAIN_GATEWAY_TEST_NETWORK_ENABLED$/);
  // Real money never starts with the switch on, alone or beside the test network.
  const only = /^Error: CHAIN_GATEWAY_TEST_NETWORK_ENABLED allows only (public test networks, not (base|local)|one USD[CT] with (6|18) decimals on [a-z-]+)$/;
  // Every test network alone and all of them together, each with one coin of the kind its production network has.
  for (const network of TESTS) assert.deepEqual(load([network]).networks.map(n => n.id), [network.id]);
  assert.deepEqual(load([SEPOLIA, ...TESTS]).networks.map(n => n.id), ['base-sepolia', ...TESTS.map(n => n.id)]);
  for (const network of TESTS) {
    const [coin] = network.tokens, wrong = [[{ ...coin, symbol: 'USDC' }], [{ ...coin, decimals: 24 - coin.decimals }], [coin, { ...coin, symbol: 'USDC', contract: '0x00000000000000000000000000000000000dec1b' }]];
    for (const tokens of wrong) assert.throws(() => load([SEPOLIA, { ...network, tokens }]), network.id === 'tron-nile' && tokens.some(c => c.symbol === 'USDC') ? /tron-nile/ : only, network.id + JSON.stringify(tokens));
    assert.throws(() => load([network, BASE]), only);
  }
  for (const networks of [
    [BASE], [SEPOLIA, BASE], [BASE, SEPOLIA], [{ ...SEPOLIA, id: 'local' }], [{ ...SEPOLIA, id: 'local', chainId: 31337 }], [{ ...SEPOLIA, id: 'ethereum-sepolia', chainId: 11155111 }],
    [{ ...SEPOLIA, tokens: [MOCK, { ...MOCK, symbol: 'USDT', contract: '0x00000000000000000000000000000000000dec1a' }] }],
    [{ ...SEPOLIA, tokens: [{ ...MOCK, symbol: 'USDT' }] }], [{ ...SEPOLIA, tokens: [{ ...MOCK, decimals: 18 }] }],
  ]) assert.throws(() => load(networks), only, JSON.stringify(networks));
  assert.throws(() => load([SEPOLIA], { CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: 'true' }), /never runs together with CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED$/);
  assert.throws(() => load([SEPOLIA], { CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS: '' }), /needs CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS$/);
});

const parse = (networks: unknown[], mode?: string) =>
  paymentGatewayConfig({ ...ENV, NODE_ENV: mode }, () => JSON.stringify({ mistTrackDailyRequests: 5000, networks }));
const refused = /^Error: Only the approved coin of a production network is allowed in the payment service: native USDC on Base, and USDT on /;

test('the only mainnet option is native six-decimal Circle USDC on Base, regardless of address case', () => {
  const lower = USDC.contract.toLowerCase();
  assert.deepEqual(parse([BASE], 'production').networks[0].tokens, [{ ...USDC, currency: 'USD', contract: lower }]);
  assert.equal(parse([{ ...BASE, tokens: [{ ...USDC, contract: lower, blacklist: 'circle' }] }]).networks[0].tokens[0].blacklist, 'circle');
  for (const tokens of [
    [MOCK], [{ ...USDC, decimals: 18 }], [{ ...USDC, symbol: 'USDT' }], [{ ...USDC, blacklist: 'usdt' }],
    [USDC, { ...MOCK, symbol: 'USDT' }], [{ ...USDC, contract: '0x036CbD53842c5426634e7929541eC2318f3dCF7e' }],
  ]) assert.throws(() => parse([{ ...BASE, tokens }], 'production'), refused);
  assert.throws(() => parse([{ ...BASE, tokens: [MOCK] }], 'development'), refused);
  // A payout block is read there too; what it must hold is in safe-mainnet.test.ts.
  assert.throws(() => parse([{ ...BASE, payout: { enabled: false } }], 'production'), /playerDailyWithdrawals is required/);
});

test('reject other mainnets, renamed chains and mixed test and real tokens in either order', () => {
  const other = { ...BASE, id: 'arbitrum', chainId: 42161 };
  for (const networks of [
    [other], [BASE, other], [BASE, SEPOLIA], [SEPOLIA, BASE], [{ ...BASE, chainId: 84532 }],
    [{ ...SEPOLIA, chainId: 8453, depositRisk: BASE.depositRisk }], [{ ...SEPOLIA, chainId: 11155111 }],
    [{ ...BASE, id: 'arbitrum' }], [{ ...BASE, chainId: 1 }],
  ]) assert.throws(() => parse(networks, 'test'), refused);
  // A local id with the mainnet chain id cannot even give deposit risk settings: MistTrack does not score it and skipping needs a test chain id.
  assert.throws(() => parse([{ ...BASE, id: 'local' }], 'test'), /Invalid depositRisk\.mode for local/);
  assert.throws(() => parse([{ ...BASE, id: 'local', depositRisk: SEPOLIA.depositRisk }], 'test'), /depositRisk\.mode testnet-skip for local is allowed only on test chain ids/);
});

test('mock contracts are confined to matching test networks in explicitly non-production processes', () => {
  const local = { ...SEPOLIA, id: 'local' };
  const eth = { ...SEPOLIA, id: 'ethereum-sepolia', chainId: 11155111 };
  for (const mode of ['production', 'PRODUCTION', '', undefined]) {
    assert.throws(() => parse([SEPOLIA], mode), refused);
    assert.throws(() => parse([local], mode), refused);
  }
  assert.equal(parse([local], 'development').networks[0].tokens[0].contract, MOCK.contract);
  assert.equal(parse([{ ...local, chainId: 31337 }], 'test').networks[0].id, 'local');
  assert.equal(parse([SEPOLIA, eth], 'test').networks.length, 2);
  assert.deepEqual(paymentGatewayConfig({ NODE_ENV: 'production', CHAIN_GATEWAY_CONFIG_FILE: '/missing' },
    () => { throw new Error('must not read any files when disabled'); }).networks, []);
});
