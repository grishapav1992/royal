import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChainNetwork } from '../../server/chain-gateway/config';
import { ProviderPlace, SPARE_HOLD_MS } from '../../server/chain-gateway/providers';
import { ChainRpcError, TRANSFER_TOPIC, addressTopic } from '../../server/chain-gateway/rpc';
import { SUN, TRON_NILE_CHAIN_ID, tronSigned, tronTransactionId, tronDigest, type TronCall, TRON_TX_MS } from '../../server/chain-gateway/tron';
import { TronClient, tronRequest } from '../../server/chain-gateway/tron-rpc';
import { TRON_SEQUENCE_SELECTOR, tronSkipCall } from '../../server/chain-gateway/transaction';
import { GAS, PAYER, TRX, USD, mintCall, payCall, tronChain } from './tron-fixture';

// The client of TRON against the local node of that network, whose answers have the shapes read from the real one on 25.12.2026.

const START = Date.UTC(2026, 11, 25, 12), URL = 'https://tron.example/KEY';
const HOME = '0x7000000000000000000000000000000000000007', ID = '0x' + '1d'.repeat(32), WHO = '0x' + '3e'.repeat(32);
async function setup() {
  const chain = await tronChain({ start: START });
  await chain.node.mine([mintCall(chain.usdt, chain.vault, 10_000n * USD)]);
  chain.node.finalize();
  const client = new TronClient(URL, { fetcher: chain.node.fetcher() });
  const deadline = BigInt(START / 1000 + 86_400);
  const signed = async (data: string, o: Partial<TronCall> = {}, key = PAYER) => {
    const call: TronCall = { owner: PAYER.address, to: chain.vault, data, feeLimit: 40n * TRX, ...await client.reference(), ...o };
    const raw = tronSigned(call, key.signer.sign(tronDigest(call)));
    return { raw, hash: tronTransactionId(raw), call };
  };
  return { ...chain, client, deadline, signed, pay: (number: bigint, units = 20n * USD) => payCall(number, ID, WHO, HOME, units, deadline) };
}
const fails = (reason: string | undefined, kind = 'transport') => (error: unknown) => error instanceof ChainRpcError && error.reason === reason && error.kind === kind;

test('a payment: sent once, numbered by the vault, and its receipt tells what it cost', async () => {
  const f = await setup();
  assert.deepEqual([await f.client.chainId(), await f.client.nonce(f.vault, 'latest'), await f.client.nonce(f.vault, 'finalized')], [TRON_NILE_CHAIN_ID, 0n, 0n]);
  assert.deepEqual(await f.client.fees(), { nextBase: null, tip: null, gasPrice: 100n * SUN });
  assert.equal(await f.client.balance(PAYER.address), 5_000n * TRX * SUN);
  const head = await f.client.finalized(), reference = await f.client.reference();
  assert.deepEqual([reference.refBytes, reference.refHash, reference.timestamp, reference.expiration],
    [head.hash.slice(14, 18), head.hash.slice(18, 34), head.timestamp! * 1000n, head.timestamp! * 1000n + TRON_TX_MS]);
  const { raw, hash } = await f.signed(f.pay(0n));
  assert.equal(await f.client.transaction(hash), false);
  assert.equal(await f.client.send(raw, hash), 'accepted');
  assert.equal(await f.client.send(raw, hash), 'known');
  assert.deepEqual([await f.client.transaction(hash), await f.client.receipt(hash, f.usdt, 10, [TRANSFER_TOPIC])], [true, null], 'waiting');
  await f.node.mine();
  assert.equal(await f.client.transaction(hash), true);
  const receipt = (await f.client.receipt(hash, f.usdt, 10, [TRANSFER_TOPIC]))!;
  assert.deepEqual([receipt.status, receipt.from, receipt.to, receipt.logs.length, receipt.logs[0].topics[2], receipt.effectiveGasPrice], [true, PAYER.address, f.vault, 1, addressTopic(HOME), 0n]);
  assert.equal(await f.client.balance(PAYER.address), 5_000n * TRX * SUN - receipt.l1Fee!);
  assert.ok(receipt.l1Fee! > receipt.gasUsed * 100n * SUN, 'energy and bytes');
  // The number is used in the newest block at once, in the final one later.
  assert.deepEqual([await f.client.nonce(f.vault, 'pending'), await f.client.nonce(f.vault, 'finalized')], [1n, 0n]);
  f.node.finalize();
  assert.equal(await f.client.nonce(f.vault, 'finalized'), 1n);
});

test('refused, skipped and failed: a used number and nothing done, a cancel done, and as if never sent', async () => {
  const f = await setup();
  const receipt = async (data: string, o: Partial<TronCall> = {}) => {
    const { raw, hash } = await f.signed(data, o);
    await f.client.send(raw, hash);
    await f.node.mine();
    return f.client.receipt(hash, f.usdt, 10, [TRANSFER_TOPIC]);
  };
  // Above the limit of one payment: the vault says no and the number is gone.
  assert.equal((await receipt(f.pay(0n, 900n * USD)))!.status, false);
  assert.equal(await f.client.nonce(f.vault, 'latest'), 1n);
  assert.deepEqual([(await receipt(tronSkipCall(1n)))!.status, await f.client.nonce(f.vault, 'latest')], [true, 2n]);
  // A number used before, and too little energy: the transaction is in a block and failed, the coin is burned, the number stays.
  const before = await f.client.balance(PAYER.address);
  assert.equal(await receipt(f.pay(1n)), null);
  assert.equal(await receipt(f.pay(2n), { feeLimit: TRX }), null);
  assert.equal(await f.client.nonce(f.vault, 'latest'), 2n);
  assert.ok(await f.client.balance(PAYER.address) < before);
});

test('staked energy is asked for and spent first', async () => {
  const f = await setup();
  assert.equal(await f.client.energy(PAYER.address), 0n);
  f.node.staked.set(PAYER.address, 200_000n);
  assert.equal(await f.client.energy(PAYER.address), 200_000n);
  const { raw, hash } = await f.signed(f.pay(0n));
  await f.client.send(raw, hash);
  await f.node.mine();
  const receipt = (await f.client.receipt(hash, f.usdt, 10, [TRANSFER_TOPIC]))!;
  assert.equal(await f.client.energy(PAYER.address), 200_000n - receipt.gasUsed);
  assert.ok(receipt.l1Fee! < 2n * TRX * SUN, 'the bytes only');
  assert.ok((await f.client.estimateGas(PAYER.address, f.vault, f.pay(1n))) > 0n);
});

test('what a node refuses is told apart: sign anew, no coin, never, or its own trouble', async () => {
  const f = await setup(), at = await f.client.reference();
  const send = async (o: Partial<TronCall>, key = PAYER) => { const { raw, hash } = await f.signed(f.pay(0n), o, key); return f.client.send(raw, hash); };
  await assert.rejects(send({ timestamp: at.timestamp - TRON_TX_MS, expiration: at.timestamp }), fails('underpriced'), 'expired');
  await assert.rejects(send({ refHash: '00'.repeat(8) }), fails('underpriced'), 'another chain');
  await assert.rejects(send({ feeLimit: 15_000_000_001n }), fails('rejected'));
  await assert.rejects(send({}, GAS), fails('rejected'), 'a wrong signature');
  await assert.rejects(f.client.send('0x02f86c', '0x' + '0'.repeat(64)), fails('rejected', 'invalid'), 'no TRON transaction');
  const { raw } = await f.signed(f.pay(0n));
  await assert.rejects(f.client.send(raw, '0x' + '0'.repeat(64)), /Invalid transaction hash/);
  for (const [code, message, reason] of [['CONTRACT_VALIDATE_ERROR', 'Contract validate error : Validate TransferContract error, balance is not sufficient.', 'funds'],
    ['CONTRACT_VALIDATE_ERROR', 'Contract validate error : account [TX] does not exist', 'funds'], ['CONTRACT_VALIDATE_ERROR', 'Contract validate error : x', 'rejected'],
    ['BANDWITH_ERROR', '', 'funds'], ['SERVER_BUSY', '', undefined], ['OTHER_ERROR', '', undefined], ['SOMETHING_NEW', '', 'unclassified'], ['bad code!', '', 'unclassified']] as const) {
    f.node.refusal = { code, message };
    await assert.rejects(send({}), fails(reason), code + ' ' + message);
  }
});

test('an expired transaction never gets into a block', async () => {
  const f = await setup(), { raw, hash } = await f.signed(f.pay(0n));
  await f.client.send(raw, hash);
  const end = Number((await f.client.reference()).expiration) / 1000;
  await f.node.mine([], end);
  assert.equal((await f.client.receipt(hash, f.usdt, 10, [TRANSFER_TOPIC]))?.status, true, 'the block before it was older than its end');
  const second = await f.signed(f.pay(1n), { timestamp: BigInt(end - 60) * 1000n, expiration: BigInt(end + 6) * 1000n });
  await f.client.send(second.raw, second.hash);
  f.node.times.set(f.node.head, end + 6);
  await f.node.mine();
  assert.deepEqual([await f.client.receipt(second.hash, f.usdt, 10, [TRANSFER_TOPIC]), await f.client.transaction(second.hash)], [null, false]);
});

test('answers that are not what was asked for are refused', async () => {
  const f = await setup(), { raw, hash } = await f.signed(f.pay(0n));
  await f.client.send(raw, hash);
  await f.node.mine();
  const answers = (path: string, answer: unknown) => new TronClient(URL, { fetcher: (async (url: string, init: RequestInit) =>
    String(url).endsWith(path) ? new Response(JSON.stringify(answer)) : f.node.fetcher()(url, init)) as typeof fetch });
  const receipt = (client: TronClient) => client.receipt(hash, f.usdt, 10, [TRANSFER_TOPIC]);
  await assert.rejects(receipt(answers('/wallet/gettransactioninfobyid', {})), fails(undefined), 'not there yet');
  await assert.rejects(receipt(answers('/wallet/gettransactioninfobyid', { id: hash.slice(2), blockNumber: 5 })), /Invalid transaction block/);
  await assert.rejects(receipt(answers('/wallet/gettransactioninfobyid', { id: hash.slice(2), blockNumber: Number(f.node.head), fee: 1.5 })), /Invalid transaction fee/);
  await assert.rejects(receipt(answers('/wallet/gettransactioninfobyid', [])), /invalid answer/);
  await assert.rejects(receipt(answers('/wallet/gettransactioninfobyid', { Error: 'class x' })), fails(undefined));
  await assert.rejects(answers('/walletsolidity/triggerconstantcontract', { result: { result: true, message: '5245' }, constant_result: [''] }).nonce(f.vault, 'finalized'), /Invalid sequence/);
  await assert.rejects(answers('/walletsolidity/triggerconstantcontract', { result: { code: 'OTHER_ERROR' } }).nonce(f.vault, 'finalized'), /Invalid sequence/);
  await assert.rejects(answers('/jsonrpc', { result: '0x' }).nonce(f.vault, 'latest'), /Invalid sequence/);
});

test('the key of a provider goes into the header and never into an address or an error', async () => {
  const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => { seen.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) }); return new Response('{"result":"0x1"}'); }) as unknown as typeof fetch;
  await tronRequest('https://api.example/#SECRET', 'eth_blockNumber', [], { fetcher });
  await tronRequest('https://api.example/#SECRET', 'wallet/getaccountresource', [{ address: '41' }], { fetcher });
  await tronRequest('https://node.example/PATH/', 'eth_blockNumber', [], { fetcher });
  assert.deepEqual(seen.map(s => [s.url, s.headers['TRON-PRO-API-KEY']]), [['https://api.example/jsonrpc', 'SECRET'], ['https://api.example/wallet/getaccountresource', 'SECRET'],
    ['https://node.example/PATH/jsonrpc', undefined]]);
  assert.equal(seen[1].body, '{"address":"41"}');
  const dead = (async () => { throw new Error('https://api.example/#SECRET'); }) as unknown as typeof fetch;
  await assert.rejects(tronRequest('https://api.example/#SECRET', 'eth_blockNumber', [], { fetcher: dead }), (error: Error) => !/SECRET|example/.test(error.message));
});

test('a place of TRON changes to its spare for reads and never sends a transaction twice', async () => {
  const f = await setup(), clock = { now: Number(f.node.time) }, calls: string[] = [], dead = new Set<string>();
  const network = { id: 'tron-nile', chainId: TRON_NILE_CHAIN_ID, factory: f.factory, payout: {}, maxBlockRange: 100, tokens: [{ symbol: 'USDT', contract: f.usdt, decimals: 6, currency: 'USD' }],
    primaryRpc: 'https://main.example/#A', primarySpareRpc: 'https://spare.example/#B', secondaryRpc: 'https://other.example' } as unknown as ChainNetwork;
  const fetcher = (async (url: string, init: RequestInit) => {
    const host = new globalThis.URL(url).host;
    calls.push(host + new globalThis.URL(url).pathname);
    return dead.has(host) ? new Response('', { status: 429 }) : f.node.fetcher()(url, init);
  }) as typeof fetch;
  const place = new ProviderPlace(network, 'primary', { fetcher, now: () => clock.now, sleep: async ms => { clock.now += ms; } });
  const client = new TronClient(place), { raw, hash } = await f.signed(f.pay(0n));
  assert.equal(await client.nonce(f.vault, 'finalized'), 0n);
  dead.add('main.example'); calls.length = 0;
  await assert.rejects(client.send(raw, hash), ChainRpcError);
  assert.deepEqual(calls, ['main.example/wallet/broadcasthex']);
  assert.equal(await client.energy(PAYER.address), 0n);
  assert.equal(place.status().state, 'works');
  assert.equal(await client.send(raw, hash), 'accepted');
  assert.equal(calls.at(-1), 'spare.example/wallet/broadcasthex');
  // Back at the main provider after the pause, but a transaction never waits for that check.
  dead.clear(); clock.now += SPARE_HOLD_MS; calls.length = 0;
  assert.equal(await client.send(raw, hash), 'known');
  assert.deepEqual(calls, ['spare.example/wallet/broadcasthex']);
  assert.equal((await f.client.call(f.vault, TRON_SEQUENCE_SELECTOR)).length, 66);
});

test('a spare that serves only the requests other networks know never takes over: nothing could be swept or paid with it', async () => {
  const f = await setup(), clock = { now: Number(f.node.time) };
  const network = { id: 'tron-nile', chainId: TRON_NILE_CHAIN_ID, factory: f.factory, payout: {}, maxBlockRange: 100, tokens: [{ symbol: 'USDT', contract: f.usdt, decimals: 6, currency: 'USD' }],
    primaryRpc: 'https://main.example', primarySpareRpc: 'https://spare.example', secondaryRpc: 'https://other.example' } as unknown as ChainNetwork;
  let half = true;
  const fetcher = (async (url: string, init: RequestInit) => {
    const at = new globalThis.URL(url);
    if (at.host === 'main.example') return new Response('', { status: 503 });
    return half && at.pathname !== '/jsonrpc' ? new Response('not found', { status: 404 }) : f.node.fetcher()(url, init);
  }) as typeof fetch;
  const place = new ProviderPlace(network, 'primary', { fetcher, now: () => clock.now, sleep: async ms => { clock.now += ms; } }), client = new TronClient(place);
  await assert.rejects(client.nonce(f.vault, 'finalized'), ChainRpcError);
  assert.equal(place.status().state, 'bad');
  half = false; clock.now += 61_000;
  assert.equal(await client.nonce(f.vault, 'finalized'), 0n);
  assert.equal(place.status().state, 'works');
});
