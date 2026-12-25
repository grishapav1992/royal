import test from 'node:test';
import assert from 'node:assert/strict';
import { ChainRpcError, JsonRpcReader, TRANSFER_TOPIC, addressTopic, providerErrorKind } from '../../server/chain-gateway/rpc';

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

test('more addresses than a provider takes in one search are asked for in several', async () => {
  const asked: number[] = [];
  const reader = new JsonRpcReader(SECRET_URL, (async (_url: unknown, init: RequestInit) => {
    const topics = JSON.parse(String(init.body)).params[0].topics as string[][];
    asked.push(topics[2].length);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: [transferLog(asked.length)] }));
  }) as typeof fetch);
  const recipients = Array.from({ length: 2001 }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'));
  const logs = await reader.transfers({ fromBlock: 16n, toBlock: 20n, contracts: ['0x0000000000000000000000000000000000c0ffee'], recipients });
  assert.deepEqual([asked, logs.map(l => l.logIndex)], [[1000, 1000, 1], [1, 2, 3]]);
});

test('a refusal a smaller request may pass is told apart from rate limits and node trouble', async () => {
  for (const text of ['query returned more than 10000 results', 'Log response size exceeded. You can make eth_getLogs requests with up to a 2K block range',
    'eth_getLogs is limited to a 10,000 range', 'block range too large']) assert.equal(providerErrorKind(text), 'limit', text);
  for (const text of ['Your app has exceeded its compute units per second capacity', 'daily request count exceeded, request rate limited',
    'header not found', 'Too Many Requests', 'request timed out', undefined, '']) assert.equal(providerErrorKind(text), 'transport', String(text));
  const refused = (message: string) => new JsonRpcReader(SECRET_URL, (async () => new Response(JSON.stringify({ error: { code: -32005, message } }))) as typeof fetch);
  await assert.rejects(refused('query returned more than 10000 results').chainId(), (e: ChainRpcError) => e.kind === 'limit' && !e.message.includes('10000'));
  await assert.rejects(refused('rate limited').chainId(), (e: ChainRpcError) => e.kind === 'transport');
  await assert.rejects(new JsonRpcReader(SECRET_URL, (async () => new Response('', { status: 413 })) as typeof fetch).chainId(), (e: ChainRpcError) => e.kind === 'limit');
  await assert.rejects(new JsonRpcReader(SECRET_URL, (async () => new Response('', { status: 503 })) as typeof fetch).chainId(), (e: ChainRpcError) => e.kind === 'transport');
  const status400 = (message: string) => new JsonRpcReader(SECRET_URL, (async () => new Response(JSON.stringify({ error: { code: -32602, message } }), { status: 400 })) as typeof fetch);
  await assert.rejects(status400('Log response size exceeded.').chainId(), (e: ChainRpcError) => e.kind === 'limit');
  await assert.rejects(status400('invalid params').chainId(), (e: ChainRpcError) => e.kind === 'transport');
  for (const text of ['request limit reached', 'limit exceeded', 'exceeded concurrent requests limit', 'too many connections', 'failed to generate response'])
    assert.equal(providerErrorKind(text), 'transport', text);
});

test('the safe block is asked with its own tag, and a transaction receipt keeps only transfers of the token to the recipient, in log order', async () => {
  const methods: unknown[][] = [];
  const answer = (result: unknown) => (async (_url: unknown, init: RequestInit) => {
    methods.push(JSON.parse(String(init.body)).params);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
  }) as typeof fetch;
  const block = await new JsonRpcReader(SECRET_URL, answer({ number: '0x20', hash: hash(7) })).safe();
  assert.deepEqual([block.number, block.hash, methods[0]], [32n, hash(7), ['safe', false]]);
  await assert.rejects(new JsonRpcReader(SECRET_URL, reply(null) as typeof fetch).safe(), /No safe block/);
  const other = { ...transferLog(2), topics: [TRANSFER_TOPIC, addressTopic('0x' + '1'.repeat(40)), addressTopic('0x' + '3'.repeat(40))] };
  const foreign = { ...transferLog(3), address: '0x0000000000000000000000000000000000000bad' };
  const huge = { ...transferLog(1), topics: [hash(9)], data: '0x' + 'ab'.repeat(200_000) };
  const reader = new JsonRpcReader(SECRET_URL, reply({ status: '0x1', blockNumber: '0x10', blockHash: hash(1),
    logs: [transferLog(6), huge, other, foreign, transferLog(4)] }) as typeof fetch);
  const receipt = await reader.transferReceipt(hash(2), '0x0000000000000000000000000000000000c0ffee', '0x' + '2'.repeat(40));
  assert.deepEqual([receipt?.status, receipt?.blockNumber, receipt?.blockHash, receipt?.logs.map(l => l.logIndex)], [true, 16n, hash(1), [4, 6]]);
  assert.equal(await new JsonRpcReader(SECRET_URL, reply(null) as typeof fetch).transferReceipt(hash(2), '0x0000000000000000000000000000000000c0ffee', '0x' + '2'.repeat(40)), null);
  const twice = new JsonRpcReader(SECRET_URL, reply({ status: '0x1', blockNumber: '0x10', blockHash: hash(1), logs: [transferLog(4), transferLog(4)] }) as typeof fetch);
  await assert.rejects(twice.transferReceipt(hash(2), '0x0000000000000000000000000000000000c0ffee', '0x' + '2'.repeat(40)),
    (error: Error) => error instanceof ChainRpcError && /Duplicate log index/.test(error.message));
});
