import test from 'node:test';
import assert from 'node:assert/strict';
import { isMainnetPayout, isMainnetToken, isOpStack, MAINNET_TOKENS, MISTTRACK_CHAIN, NATIVE_SYMBOL, networkOfChain, paymentGatewayConfig, payoutTokens, SAFE_NETWORKS, TEST_CHAIN_IDS } from '../../server/chain-gateway/config';
import { readRawSafeLimits, readSafeLimits, readSafeQuote, tokenUnits } from '../../server/chain-gateway/safe';
import { blacklistCall, payoutGasCap } from '../../server/chain-gateway/transaction';
import { RECHECK_MS } from '../../server/chain-gateway/payouts';
import { abnormalGas } from '../../server/chain-gateway/sweeps';
import { signingNetworks } from '../../server/payout-signer/policy';
import { chainAlertText, chainSafeLines } from '../../src/shared/chainGatewayAdmin';
import { pad } from '../../scripts/crypto-gateway/safe-abi';
import { onMainnet, safeGatewayConfig, safePayments, safeSettingsFile } from './safe-payments';
import { DESTINATION, TEST_LIMITS, USD, USDT_STATE, type UsdtNetwork } from './safe-fixture';

// The production networks of the cashier (owner decision of 25.12.2026): USDC on Base, USDT on six more. The payment tests run on the real code of
// each USDT, copied from its network (usdt-networks.json), with the module's limits in the units of that very coin. TRON has tests of its own
// (tron-config, sweep-tron, payout-tron).
const NETWORKS = Object.keys(USDT_STATE) as UsdtNetwork[];
const A = { factory: '0x' + 'f'.repeat(40), usdc: '0x' + 'c'.repeat(40), safe: '0x' + '5'.repeat(40), module: '0x' + 'a'.repeat(40) };
type Edit = (network: Record<string, unknown>) => void;
/** The settings file of one production network, as the owner writes it. */
const file = (id: string, edit?: Edit, chainId = MAINNET_TOKENS[id].chainId) =>
  ({ ...safeSettingsFile({ ...A, chainId, usdc: MAINNET_TOKENS[id].contract }, TEST_LIMITS, network => { onMainnet(id)(network); edit?.(network); }), mistTrackDailyRequests: 100 });
const read = (id: string, edit?: Edit, chainId?: number) => safeGatewayConfig(file(id, edit, chainId)).networks[0];
/** The settings as the deployed payment service reads them, several networks at once. */
const deployed = (files: { networks: object[] }[]) => paymentGatewayConfig({ NODE_ENV: 'production', CHAIN_GATEWAY_ENABLED: 'true', CHAIN_GATEWAY_CONFIG_FILE: 'settings.json',
  ...Object.fromEntries(Object.keys(MAINNET_TOKENS).flatMap(id => ['PRIMARY', 'SECONDARY'].map(role => [`CHAIN_GATEWAY_RPC_${id.toUpperCase()}_${role}`, `https://${role.toLowerCase()}.invalid`]))) },
() => JSON.stringify({ ...files[0], networks: files.flatMap(f => f.networks) }));
const token = (change: Record<string, unknown>): Edit => network => { network.tokens = [{ ...(network.tokens as object[])[0], ...change }]; };

test('the coins of the settings are the contracts read from their networks, and each network has its fee coin and its name at MistTrack', () => {
  for (const id of NETWORKS) {
    const real = USDT_STATE[id], coin = MAINNET_TOKENS[id];
    assert.deepEqual([coin.chainId, coin.contract, coin.decimals, coin.symbol, coin.blacklist], [real.chainId, real.usdt, real.decimals, 'USDT', real.view ?? 'absent'], id);
  }
  assert.deepEqual(SAFE_NETWORKS.map(id => [id, NATIVE_SYMBOL[id], MISTTRACK_CHAIN[id]]), [['base', 'ETH', 'Base'], ['ethereum', 'ETH', 'ERC20'], ['optimism', 'ETH', 'Optimism'],
    ['bnb', 'BNB', 'BEP20'], ['polygon', 'POL', 'Polygon'], ['arbitrum', 'ETH', 'Arbitrum'], ['avalanche', 'AVAX', 'Avalanche']]);
  assert.deepEqual(Object.keys(MAINNET_TOKENS).filter(isOpStack), ['base', 'optimism']);
  for (const [id, coin] of Object.entries(MAINNET_TOKENS)) {
    assert.equal(networkOfChain(coin.chainId), id);
    assert.ok(isMainnetPayout({ id, chainId: coin.chainId }) && !TEST_CHAIN_IDS.has(coin.chainId));
    assert.equal(isMainnetPayout({ id, chainId: coin.chainId + 1 }), false);
  }
  assert.deepEqual([isMainnetPayout({ id: 'constructor', chainId: 1 }), isMainnetPayout({ id: 'tron', chainId: 1 }), networkOfChain(5)], [false, false, undefined]);
  assert.deepEqual(['arbitrum', 'ethereum', 'polygon', 'base'].map(id => payoutGasCap({ id })), [5_000_000n, 1_500_000n, 300_000n, 300_000n]);
});

test('the deployed service takes the seven networks alone or together, each with exactly its own coin', () => {
  const all = SAFE_NETWORKS;
  for (const id of all) assert.deepEqual([read(id).payoutError, read(id).payout?.safe?.module, payoutTokens(read(id)).length], [undefined, A.module, 1], id);
  assert.deepEqual(deployed(all.map(id => file(id))).networks.map(n => n.id), all);
  const refused = /^Error: Only the approved coin of a production network is allowed in the payment service/;
  for (const id of all) {
    for (const change of [{ contract: '0x' + 'd'.repeat(40) }, { decimals: MAINNET_TOKENS[id].decimals === 6 ? 18 : 6, ...(id === 'bnb' ? { blacklist: undefined } : {}) },
      { symbol: MAINNET_TOKENS[id].symbol === 'USDT' ? 'USDC' : 'USDT', ...(id === 'bnb' ? { blacklist: undefined } : {}) }, { blacklist: id === 'ethereum' ? 'circle' : 'usdt' }]) {
      if (change.contract && id === 'bnb') Object.assign(change, { blacklist: 'usdt' });
      assert.throws(() => deployed([file('base'), file(id, token(change))].slice(id === 'base' ? 1 : 0)), refused, id + JSON.stringify(change));
      // The payout block is off there too, whatever reads the settings.
      assert.equal(read(id, token(change)).payout, undefined, id + JSON.stringify(change));
    }
  }
  // Another coin beside the approved one, the bridged USDT of Optimism, a test network in between, and a name that is not the chain's.
  assert.throws(() => deployed([file('ethereum', n => { n.tokens = [...n.tokens as object[], { symbol: 'USDC', contract: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6 }]; })]), refused);
  assert.throws(() => deployed([file('optimism', token({ contract: '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58' }))]), refused);
  assert.throws(() => read('ethereum', undefined, 10), /Payouts on ethereum \(chain id 10\) are not approved/);
  assert.throws(() => read('ethereum', n => { delete n.payout; n.id = 'gnosis'; }), /not supported by address screening/);
});

test('going without a blacklist is no choice of the settings: only the USDT of BNB Chain may say that it keeps none', () => {
  assert.equal(read('bnb').tokens[0].blacklist, 'absent');
  for (const id of ['ethereum', 'polygon', 'base']) assert.throws(() => read(id, token({ blacklist: 'absent' })), /blacklist absent for \w+ on \w+ is allowed only for the USDT of BNB Chain/, id);
  assert.throws(() => read('bnb', token({ contract: '0x' + 'd'.repeat(40) })), /blacklist absent for USDT on bnb/);
  assert.throws(() => read('bnb', token({ blacklist: 'none' })), /blacklist none for USDT on bnb is allowed only on test chain ids/);
  const local = safeSettingsFile({ ...A, chainId: 97 }, TEST_LIMITS, token({ blacklist: 'absent' }));
  assert.throws(() => safeGatewayConfig(local), /blacklist absent for USDC on local/);
  // Without a word about the list nothing is paid out.
  assert.match(read('bnb', token({ blacklist: undefined })).payoutError ?? '', /No token of bnb has a blacklist check/);
  assert.equal(isMainnetToken(MAINNET_TOKENS.bnb, { ...read('bnb').tokens[0], blacklist: 'usdt' }), false);
  assert.equal(blacklistCall('blocked', DESTINATION), '0xfbac3951' + pad(DESTINATION));
});

test('the limits of a coin of 18 decimals are read in dollars: what may leave is rounded down, what must stay up', () => {
  const unit = 10n ** 18n, words = (...values: bigint[]) => '0x' + values.map(pad).join('');
  const raw = words(unit + 1n, 500n * unit - 1n, 1000n * unit, 5000n * unit, 1000n * unit + 1n, 1n, 500n, 1000n, 2000n);
  const limits = readSafeLimits(raw, 18);
  assert.deepEqual([limits.minimum, limits.maximum, limits.playerDay, limits.casinoDay, limits.reserve, limits.withdrawals, limits.casinoBps],
    [USD + 1n, 500n * USD - 1n, 1000n * USD, 5000n * USD, 1000n * USD + 1n, 1, 2000]);
  assert.equal(readRawSafeLimits(raw).minimum, unit + 1n);
  const quote = readSafeQuote(words(unit, 500n * unit, 1000n * unit, 5000n * unit, 10n * unit - 1n, unit / 10n ** 12n - 1n, 7n * unit, 1n, 0n), 18);
  assert.deepEqual([quote.minimum, quote.playerLeft, quote.casinoLeft, quote.surplus, quote.slots], [USD, 10n * USD - 1n, 0n, 7n * USD, 1n]);
  // Six decimals are the ledger's own.
  assert.deepEqual(readSafeLimits(words(1n, 2n, 3n, 4n, 5n, 1n, 1n, 1n, 1n), 6), readRawSafeLimits(words(1n, 2n, 3n, 4n, 5n, 1n, 1n, 1n, 1n)));
  assert.deepEqual([tokenUnits(USD, 18), tokenUnits(USD, 6)], [unit, USD]);
});

test('the reserve signing server serves the same networks and no others', () => {
  const entry = { modules: [A.module], maxFeeGwei: '1', dailyFees: '1', dailyTransactions: 10 };
  const ids = SAFE_NETWORKS.map(id => MAINNET_TOKENS[id].chainId);
  assert.deepEqual([...signingNetworks({ networks: ids.map(chainId => ({ chainId, ...entry })) }).keys()], ids);
  for (const chainId of [5, 100, 42220]) assert.throws(() => signingNetworks({ networks: [{ chainId, ...entry }] }), /Invalid signing network chainId/);
  // A payout of Arbitrum may use its higher ceiling of gas, so its allowance of a day must cover it: 5 000 000 gas at 1 gwei.
  assert.throws(() => signingNetworks({ networks: [{ chainId: 42161, ...entry, dailyFees: '0.004' }] }), /dailyFees/);
  assert.ok(signingNetworks({ networks: [{ chainId: 137, ...entry, dailyFees: '0.004' }] }));
});

for (const id of NETWORKS) test(`${id}: a player is paid in the real USDT, within the limits of the module, and an address its issuer blocked is refused`, async t => {
  const f = await safePayments(undefined, TEST_LIMITS, { usdt: id });
  t.after(f.close);
  const real = USDT_STATE[id], unit = 10n ** BigInt(real.decimals);
  await f.payouts.step(); await f.payouts.step();
  let card = await f.card();
  assert.deepEqual([card.block, card.safe?.check.status, card.safe?.token], [null, 'ok', 'USDT'], f.logs.join('\n'));
  // The cabinet shows dollars, whatever the decimals of the coin.
  assert.deepEqual([card.safe?.view?.limits?.maximum, card.safe?.view?.limits?.reserve, card.safe?.view?.left?.casinoLeft, card.safe?.view?.left?.surplus],
    [500n * USD, 1000n * USD, 400n * USD, 1000n * USD].map(String));
  const lines = chainSafeLines(card.safe!, units => String(BigInt(units) / USD), () => '');
  assert.match(lines.find(l => l.title === 'Лимиты модуля')!.value, /от 1 до 500 USDT .* остаток 1000 USDT/);
  const [offer] = (await f.payouts.player(f.player)).networks;
  assert.deepEqual([offer.id, offer.tokens, offer.maxUnits, offer.leftUnits], [id, ['USDT'], String(100n * USD), String(200n * USD)]);
  await assert.rejects(f.request(100n * USD + 10_000n), /Максимальная сумма одного вывода 100,00 USD/);

  const { id: payout, command } = await f.request(12_340_000n);
  const row = await f.row(payout), checks = JSON.parse(row.checks);
  assert.deepEqual([row.state, row.symbol, String(row.raw_amount)], ['approval', 'USDT', String(12_34n * unit / 100n)]);
  assert.deepEqual([checks.blacklist, checks.sanctions, checks.risk.score], [real.view ? 'clean' : 'absent', 'clean', 5]);
  await f.approve(command);
  await f.drive();
  assert.equal((await f.row(payout)).state, 'paid', f.logs.join('\n'));
  assert.equal(await f.node.tokenBalance(real.usdt, DESTINATION), 12_34n * unit / 100n);
  assert.deepEqual(await f.balance(), { available: 100n * USD - 12_340_000n, reserved: 0n });
  assert.deepEqual(await f.wallet.audit(), { ok: true, mismatches: 0 });
  card = await f.card();
  assert.equal(card.safe?.check.status, 'ok');
  if (!real.view) return;

  // Blocked by the issuer between the request and the approval: the money returns, nothing is signed.
  f.advanceClock(86_400_000); await f.advance(86_401);
  const next = await f.request();
  assert.equal((await f.row(next.id)).state, 'approval', f.logs.join('\n'));
  const signed = f.turnkey.s.signed;
  await f.block(DESTINATION, real.view === 'usdt' ? 'isBlackListed(address)' : 'isBlocked(address)');
  await f.approve(next.command);
  // The lists are read again before the signature when the last look is older than ten minutes.
  f.advanceClock(RECHECK_MS); await f.advance(RECHECK_MS / 1000);
  await f.drive(2);
  assert.deepEqual([(await f.row(next.id)).state, f.turnkey.s.signed, (await f.balance()).reserved], ['rejected', signed, 0n], f.logs.join('\n'));
});

test('a module that lets out more than the settings by less than a ledger unit is not trusted', async t => {
  const f = await safePayments(undefined, TEST_LIMITS, { usdt: 'bnb', settings: network => { (network.payout as Record<string, unknown>).casinoDailyUnits = String(5000n * USD - 1n); } });
  t.after(f.close);
  await f.payouts.step();
  assert.equal((await f.card()).safe?.check.cause, 'limits');
});

test('only on Arbitrum may the gas of a sweep hold the price of its data on Ethereum, and only on Ethereum that of dear state', () => {
  for (const id of ['base', ...NETWORKS]) assert.equal(abnormalGas({ id }, 2), id === 'arbitrum' ? 5_130_000n : id === 'ethereum' ? 1_260_000n : 430_000n, id);
  // What Ethereum Sepolia estimated for one, ten and twenty new addresses on 27.12.2026, after the upgrade Ethereum itself gets on 26.01.2027.
  for (const [addresses, gas] of [[1, 433_623n], [10, 3_080_221n], [20, 6_020_931n]] as const) {
    for (const id of ['ethereum', 'ethereum-sepolia']) assert.ok(gas < abnormalGas({ id }, addresses) && gas * 3n > abnormalGas({ id }, addresses), id);
    assert.ok(gas > abnormalGas({ id: 'base' }, addresses));
  }
});

test('the messages about the casino money name the coin and the fee coin of their network', () => {
  const said = (params: Record<string, unknown>) => {
    const text = chainAlertText({ code: 'casino-slow', network: 'bnb', subject: 'x', params, at: 0 } as never, 'BNB Chain', units => String(BigInt(units) / USD));
    return text.title + ' ' + text.advice;
  };
  assert.match(said({ units: String(5n * USD), token: 'USDT', native: 'BNB', address: 'a', tx: 'b' }), /5 USDT, давно .* кончился BNB/);
  // An alert saved before 25.12.2026 names neither: it was USDC on Base.
  assert.match(said({ units: String(5n * USD), address: 'a', tx: 'b' }), /5 USDC, давно .* кончился ETH/);
});
