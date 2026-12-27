import test from 'node:test';
import assert from 'node:assert/strict';
import { fuel, testUsdt } from '../../scripts/crypto-gateway/rehearsal-coins';
import { launchSettings } from '../../scripts/crypto-gateway/mainnet-launch';
import { selector } from '../../scripts/crypto-gateway/safe-abi';
import { word } from '../../server/chain-gateway/transaction';
import { filled, fixture, keyOf } from './launch-fixture';
import { DEPLOYER } from './evm-node';

// The worthless coins of a rehearsal (scripts/crypto-gateway/rehearsal-coins.ts) on a local chain with the number of Polygon Amoy. No network, no money.

test('one address fuels every key of the rehearsal up to twice the low mark, and nothing is sent twice or without its key', async t => {
  const f = await fixture(t, { rehearsal: true, usdt: 'polygon', deployerEth: 10n ** 18n }), s = f.settings(), sender = keyOf(), lines: string[] = [];
  const o = { rpc: f.rpc, also: [sender.address], log: (line: string) => { lines.push(line); } };
  const holds = async (address: string) => BigInt(await f.node.rpc('eth_getBalance', [address, 'latest']) as string), tenth = 10n ** 17n;
  const start = await Promise.all([s.gasPayer, s.payer, sender.address].map(holds)), missing = start.reduce((sum, has) => sum + (has < tenth ? tenth - has : 0n), 0n);
  assert.ok(missing > 0n);
  assert.equal(await fuel(s, o), missing);
  assert.equal(f.node.sent.length, 0);
  await assert.rejects(fuel(s, { ...o, signer: () => sender }), /не от адреса deployer/);
  assert.equal(await fuel(s, { ...o, signer: () => f.keys.deployer }), 0n, lines.join('\n'));
  const sent = f.node.sent.length;
  assert.equal(sent, start.filter(has => has < tenth).length);
  for (const address of [s.gasPayer, s.payer, sender.address]) assert.ok(await holds(address) >= tenth);
  assert.equal(await fuel(s, { ...o, signer: () => f.keys.deployer }), 0n);
  assert.equal(f.node.sent.length, sent);
});

test('test USDT is minted and paid from a wallet once the coin stands, and never on a production network', async t => {
  const f = await fixture(t, { rehearsal: true, usdt: 'polygon' }), s = f.settings(), o = { rpc: f.rpc, log: () => {} }, wallet = f.keys.deployer, to = keyOf().address;
  const held = async (who: string) => BigInt((await f.node.simulate(DEPLOYER, s.network.token.contract, selector('balanceOf(address)') + word(who))).value);
  await assert.rejects(testUsdt(s, wallet.address, '5', { ...o, signer: () => wallet }), /монеты в этой сети ещё нет/);
  await f.run(f.plan.code);
  await testUsdt(s, wallet.address, '200', { ...o, signer: () => wallet });
  await testUsdt(s, to, '25,5', { ...o, signer: () => wallet, fromWallet: true });
  assert.deepEqual([await held(wallet.address), await held(to)], [174_500_000n, 25_500_000n]);
  const real = launchSettings(filled(f.keys, undefined, false, 'polygon')), sent = f.node.sent.length;
  await assert.rejects(fuel(real, { ...o, signer: () => wallet }), /только в тестовых сетях/);
  await assert.rejects(testUsdt(real, to, '1', { ...o, signer: () => wallet }), /только в тестовых сетях/);
  assert.equal(f.node.sent.length, sent);
});
