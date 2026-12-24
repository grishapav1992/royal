// The files of the switch are what both programs accept: one test network, own accounts only, and never real money.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { paymentGatewayConfig } from '../../../server/chain-gateway/config';

const folder = new URL('.', import.meta.url), text = (name: string) => readFileSync(new URL(name, folder), 'utf8');
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
/** The environment block of one service in the compose file. */
function environment(service: string) {
  const [, block] = text('compose.cashier-test.yaml').split('\n  ' + service + ':\n    environment:\n');
  const rows: Record<string, string> = {};
  for (const line of block.split('\n')) {
    if (/^ {6}#/.test(line)) continue;
    const match = line.match(/^ {6}([A-Z_]+): "?(.*?)"?$/);
    if (!match) break;
    rows[match[1]] = match[2].startsWith('${CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS:?') ? ACCOUNT : match[2];
  }
  return rows;
}
const read = (path: string) => path === '/run/secrets/cashier_networks' ? text('networks.json') : 'secret';
const env = (extra: Record<string, string> = {}) => ({ NODE_ENV: 'production', ...environment('payments'), ...extra });

test('the payment service accepts the settings on the server, on test coins and for the named accounts only', () => {
  const config = paymentGatewayConfig(env(), read), [network] = config.networks;
  assert.deepEqual([config.enabled, config.games, config.mainnetPayouts ?? false, config.trialAccountIds], [true, true, false, [ACCOUNT]]);
  assert.deepEqual([config.networks.length, network.id, network.chainId, network.creditAt], [1, 'base-sepolia', 84532, 'safe']);
  assert.equal(network.payout!.safe!.delay, 86400);
  assert.equal(network.payout!.treasury, network.sweep!.treasury);
  assert.deepEqual([network.payout!.minUnits, network.payout!.maxUnits, network.payout!.autoApproveUnits], [1_000_000n, 500_000_000n, 0n]);
  assert.equal(config.turnkey ?? config.payoutSigner, undefined, 'the payout key is a file');
  assert.equal(new Set([network.primaryRpc, network.secondaryRpc, network.primarySpareRpc, network.secondarySpareRpc].map(url => new URL(url!).hostname)).size, 4);
});

test('the same settings never start beside real money or for everybody', () => {
  assert.throws(() => paymentGatewayConfig(env({ CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS: '' }), read), /TRIAL_ACCOUNT_IDS/);
  assert.throws(() => paymentGatewayConfig(env({ CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: 'true' }), read), /MAINNET_PAYOUTS/);
  assert.throws(() => paymentGatewayConfig(env({ CHAIN_GATEWAY_TEST_NETWORK_ENABLED: 'false' }), read), /Only native USDC on Base/);
});

test('the game server runs the games on the money of the cashier', () => {
  assert.deepEqual(environment('game'), { CASH_GAMES_ENABLED: 'true' });
  // Read as text: importing server/cash opens the database of the game.
  const source = readFileSync(new URL('../../../server/cash/index.ts', import.meta.url), 'utf8');
  assert.match(source, /env\.CASH_GAMES_ENABLED \?\? 'false'/);
});

test('no key, no chat and no account of a person is in the release', () => {
  for (const name of ['compose.cashier-test.yaml', 'networks.json', 'prepare.mjs', 'configure.py']) {
    assert.doesNotMatch(text(name), /chatId": "|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/, name);
    if (name !== 'prepare.mjs') assert.doesNotMatch(text(name), /\b[0-9a-f]{64}\b/, name);
  }
});
