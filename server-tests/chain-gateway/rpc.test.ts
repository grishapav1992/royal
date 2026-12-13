import test from 'node:test';
import assert from 'node:assert/strict';
import { ChainRpcError, JsonRpcReader, TRANSFER_TOPIC, addressTopic } from '../../server/chain-gateway/rpc';

const SECRET_URL = 'https://provider.example/v2/SECRET-KEY-123';
const hash = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const reply = (result: unknown, init: ResponseInit = {}) => async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), init);
const transferLog = (logIndex: number, data = '0x' + (5n).toString(16).padStart(64, '0')) => ({
  address: '0x0000000000000000000000000000000000c0ffee', topics: [TRANSFER_TOPIC, addressTopic('0x' + '1'.repeat(40)), addressTopic('0x' + '2'.repeat(40))],
  data, blockNumber: '0x10', blockHash: hash(1), transactionHash: hash(2), logIndex: '0x' + logIndex.toString(16), removed: false,
});

test('a receipt is reduced to the requested log; an unrelated oversized log does not break it', async () => {
  const huge = { ...transferLog(1), topics: [hash(9)], data: '0x' + 'ab'.repeat(200_000) };
  const reader = new JsonRpcReader(SECRET_URL, reply({ status: '0x1', blockNumber: '0x10', blockHash: hash(1), logs: [huge, transferLog(4), 'garbage'] }) as typeof fetch);
  const receipt = await reader.receipt(hash(2), 4);
  assert.equal(receipt?.log?.logIndex, 4);
  assert.equal((await reader.receipt(hash(2), 7))?.log, null);
});

test('responses over the cap are refused while reading, by header or by stream', async () => {
  const declared = new JsonRpcReader(SECRET_URL, (async () => new Response('{}', { headers: { 'content-length': String(10 ** 9) } })) as typeof fetch);
  await assert.rejects(declared.finalized(), /response too large/);
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(64 * 1024)); } });
  const streamed = new JsonRpcReader(SECRET_URL, (async () => new Response(endless)) as typeof fetch, 15000, 1024 * 1024);
  await assert.rejects(streamed.finalized(), /response too large/);
  assert.ok(pulled < 40, 'stops reading soon after the cap');
});

test('errors never contain the provider URL or its key', async () => {
  const cases: (() => Promise<unknown>)[] = [
    () => new JsonRpcReader(SECRET_URL, (async () => { throw new Error('connect ' + SECRET_URL); }) as typeof fetch).chainId(),
    () => new JsonRpcReader(SECRET_URL, (async () => new Response('nope', { status: 401 })) as typeof fetch).chainId(),
    () => new JsonRpcReader(SECRET_URL, (async () => new Response(JSON.stringify({ error: { code: -32000, message: SECRET_URL } }))) as typeof fetch).chainId(),
    () => new JsonRpcReader(SECRET_URL, reply({ number: 'zz' }) as typeof fetch).finalized(),
  ];
  for (const run of cases) {
    await assert.rejects(run(), (error: Error) => error instanceof ChainRpcError && !error.message.includes('SECRET') && !error.message.includes('provider.example'));
  }
});

test('log queries ask only for our token contracts and recipient addresses', async () => {
  let body: { method: string; params: [{ address: string[]; topics: unknown[] }] } | undefined;
  const reader = new JsonRpcReader(SECRET_URL, (async (_url: unknown, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: [transferLog(0)] }));
  }) as typeof fetch);
  const logs = await reader.transfers({ fromBlock: 16n, toBlock: 20n, contracts: ['0x0000000000000000000000000000000000c0ffee'], recipients: ['0x' + '2'.repeat(40)] });
  assert.equal(body?.method, 'eth_getLogs');
  assert.deepEqual(body?.params[0].topics, [TRANSFER_TOPIC, null, [addressTopic('0x' + '2'.repeat(40))]]);
  assert.equal(logs[0].blockNumber, 16n);
});
