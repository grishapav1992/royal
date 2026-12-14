import test from 'node:test';
import assert from 'node:assert/strict';
import { ChainRpcError, JsonRpcReader, TRANSFER_TOPIC, addressTopic, providerErrorKind, rpcErrorReason } from '../../server/chain-gateway/rpc';
import { JsonRpcSweepClient, PROBE_FROM, quantity256 } from '../../server/chain-gateway/sweep-rpc';
import { DEPLOYED_TOPIC, SWEPT_TOPIC } from '../../server/chain-gateway/transaction';

const SECRET_URL = 'https://provider.example/v2/SECRET-KEY-123';
const FACTORY = '0xfac7000000000000000000000000000000000001';
const PAYER = '0x9a50000000000000000000000000000000000009';
const hash = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const TX = hash(0xabc);
type Body = { method: string; params: unknown[] };
/** A provider answering every request with `answer(body)`; the bodies it got are kept. */
function provider(answer: (body: Body) => Response | Promise<Response>) {
  const bodies: Body[] = [];
  const client = new JsonRpcSweepClient(SECRET_URL, (async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Body;
    bodies.push(body);
    return answer(body);
  }) as typeof fetch);
  return { client, bodies };
}
const result = (value: unknown) => provider(() => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: value })));
const errorResponse = (code: number, message: string, status = 200) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code, message } }), { status });
const failure = (code: number, message: string, status = 200) => provider(() => errorResponse(code, message, status));
const log = (index: number, address = FACTORY, topic = SWEPT_TOPIC) => ({
  address, topics: [topic, hash(7), addressTopic('0x' + '2'.repeat(40)), addressTopic('0x' + '3'.repeat(40))], data: '0x' + (5n).toString(16).padStart(64, '0'),
  blockNumber: '0x10', blockHash: hash(1), transactionHash: TX, logIndex: '0x' + index.toString(16), removed: false,
});
const receipt = (extra: Record<string, unknown> = {}) => ({
  status: '0x1', blockNumber: '0x10', blockHash: hash(1), transactionHash: TX, from: PAYER, to: FACTORY, gasUsed: '0x1d4c0',
  effectiveGasPrice: '0x3b9aca00', logs: [log(4), log(5, FACTORY, DEPLOYED_TOPIC), log(3, '0x0000000000000000000000000000000000c0ffee', TRANSFER_TOPIC),
    log(6, '0x' + '4'.repeat(40)), log(7, FACTORY, hash(99))], ...extra,
});

test('quantity256 reads wei amounts of up to 256 bits', () => {
  for (const value of [1n << 64n, (1n << 64n) + 1n, 10n ** 30n, (1n << 255n), (1n << 256n) - 1n]) assert.equal(quantity256('0x' + value.toString(16), 'balance'), value);
  assert.equal(quantity256('0x0', 'balance'), 0n);
  assert.equal(quantity256('0xABCDEF', 'balance'), 0xabcdefn);
  for (const value of ['0x1' + '0'.repeat(64), '0x', '12', 12, null, '0x-1', '0xg']) {
    assert.throws(() => quantity256(value, 'balance'), (error: ChainRpcError) => error instanceof ChainRpcError && error.kind === 'invalid', String(value));
  }
});

test('provider errors carry a reason for the sweeper while kind and text stay as before', async () => {
  const reasons: [number, string, string | undefined][] = [
    [3, 'execution reverted', 'reverted'], [-32000, 'execution reverted: TokenCallFailed', 'reverted'], [3, 'something', 'reverted'],
    [-32000, 'already known', 'known'], [-32000, 'ALREADY KNOWN', 'known'], [-32010, 'Known transaction: 0xabc', 'known'],
    [-32000, 'nonce too low: address 0x9a50, tx: 4 state: 5', 'nonce-low'],
    [-32000, 'replacement transaction underpriced', 'underpriced'], [-32000, 'max fee per gas less than block base fee: address 0x9a50', 'underpriced'],
    [-32000, 'transaction underpriced', 'underpriced'],
    [-32000, 'insufficient funds for gas * price + value: balance 0, tx cost 1', 'funds'],
    [-32000, 'invalid sender', 'rejected'], [-32000, 'intrinsic gas too low', 'rejected'], [-32000, 'rlp: expected input list', 'rejected'],
    [-32000, 'invalid chain id for signer', 'rejected'], [-32000, 'transaction type not supported', 'rejected'],
    [-32005, 'Your app has exceeded its compute units per second capacity', undefined], [-32005, 'rate limited', undefined],
    [-32000, 'header not found', undefined], [-32603, 'internal error', undefined],
    // A fee above the provider's own cap is final for these bytes: geth and its forks, then Besu.
    [-32000, 'tx fee (6.40 ether) exceeds the configured cap (1.00 ether)', 'rejected'], [-32000, 'Transaction fee cap exceeded', 'rejected'],
    [-32000, 'max fee per gas higher than 2^256-1', 'unclassified'], [-32000, 'max priority fee per gas higher than max fee per gas', 'unclassified'],
    // Besu, Nethermind and Erigon wordings.
    [-32000, 'Upfront cost exceeds account balance', 'funds'], [-32000, 'Intrinsic gas exceeds gas limit', 'rejected'],
    [-32000, 'Gas price below current base fee', 'underpriced'],
    [-32010, 'AlreadyKnown', 'known'], [-32010, 'OldNonce, Current nonce: 5, nonce of rejected tx: 4', 'nonce-low'],
    [-32010, 'FeeTooLow, MaxFeePerGas too low', 'underpriced'], [-32010, 'InsufficientFunds, Account balance: 0', 'funds'],
    [-32000, 'ALREADY_EXISTS: existing tx with same hash', 'known'],
    // An answer in other words is a refusal the sweeper does not know: neither a rate limit nor node trouble.
    [-32000, 'transaction refused by policy 42', 'unclassified'], [-32602, 'invalid argument 0: json: cannot unmarshal', 'unclassified'],
    [-32000, 'request timed out', undefined], [-32000, 'service temporarily unavailable', undefined], [429, 'slow down', undefined],
  ];
  for (const [code, message, reason] of reasons) {
    assert.equal(rpcErrorReason(code, message), reason, message);
    for (const status of [200, 400]) {
      await assert.rejects(failure(code, message, status).client.balance(PAYER), (error: ChainRpcError) => error instanceof ChainRpcError && error.reason === reason
        && error.kind === providerErrorKind(message) && !error.message.includes(message) && !error.message.includes('SECRET') && !error.message.includes('provider.example'),
      message + ' ' + status);
    }
  }
  assert.equal(rpcErrorReason(undefined, undefined), undefined);
  assert.equal(rpcErrorReason(-32000, 'x'.repeat(600) + 'already known'), 'unclassified', 'only the first 500 characters are read');
  assert.equal(rpcErrorReason(-32000, ''), 'unclassified', 'an error code alone is an answer');
  // Rate limits and node trouble without a JSON-RPC body stay transport errors without a reason.
  for (const status of [429, 503, 502]) {
    await assert.rejects(provider(() => new Response('slow down: ' + SECRET_URL, { status })).client.nonce(PAYER, 'latest'),
      (error: ChainRpcError) => error.kind === 'transport' && error.reason === undefined && !error.message.includes('SECRET') && !error.message.includes('slow'));
  }
  await assert.rejects(provider(() => new Response('not json', { status: 400 })).client.balance(PAYER), (error: ChainRpcError) => error.kind === 'transport' && !error.reason);
  await assert.rejects(new JsonRpcSweepClient(SECRET_URL, (async () => { throw new Error('connect ' + SECRET_URL); }) as typeof fetch).chainId(),
    (error: ChainRpcError) => error.kind === 'transport' && !error.message.includes('SECRET'));
  // The scanner reads execution reverted as a transport error exactly as before.
  await assert.rejects(new JsonRpcReader(SECRET_URL, (async () => errorResponse(3, 'execution reverted')) as typeof fetch).chainId(),
    (error: ChainRpcError) => error.kind === 'transport' && error.reason === 'reverted');
});

test('calls ask for the latest state, probe from a keyless address and estimate gas without price fields', async () => {
  const code = result('0x6080'), call = result('0x' + '0'.repeat(63) + '1'), estimate = result('0x5208'), nonce = result('0x7'), balance = result('0xde0b6b3a7640000');
  assert.equal(await code.client.code(FACTORY), '0x6080');
  assert.deepEqual(code.bodies[0], { jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [FACTORY, 'latest'] });
  assert.equal(await call.client.call(FACTORY, '0xa9059cbb'), '0x' + '0'.repeat(63) + '1');
  assert.deepEqual(call.bodies[0].params, [{ from: PROBE_FROM, to: FACTORY, data: '0xa9059cbb' }, 'latest']);
  // A call from the treasury, to see whether it could move one unit of a token.
  await call.client.call(FACTORY, '0xa9059cbb', PAYER);
  assert.deepEqual(call.bodies[1].params, [{ from: PAYER, to: FACTORY, data: '0xa9059cbb' }, 'latest']);
  assert.equal(await estimate.client.estimateGas(PAYER, FACTORY, '0x1234'), 21000n);
  assert.deepEqual(estimate.bodies[0].params, [{ from: PAYER, to: FACTORY, data: '0x1234' }]);
  assert.equal(await nonce.client.nonce(PAYER, 'finalized'), 7n);
  assert.deepEqual(nonce.bodies[0].params, [PAYER, 'finalized']);
  assert.equal(await balance.client.balance(PAYER), 10n ** 18n);
  assert.deepEqual(balance.bodies[0], { jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [PAYER, 'latest'] });
  await assert.rejects(failure(3, 'execution reverted').client.estimateGas(PAYER, FACTORY, '0x'), (error: ChainRpcError) => error.reason === 'reverted');
  await assert.rejects(failure(3, 'execution reverted').client.call(FACTORY, '0x'), (error: ChainRpcError) => error.reason === 'reverted');
  assert.equal(await result('0x').client.call(FACTORY, '0x'), '0x');
  assert.equal(await result('0x' + 'AB'.repeat(4096)).client.call(FACTORY, '0x'), '0x' + 'ab'.repeat(4096));
  for (const bad of ['0x' + 'ab'.repeat(4097), '0x123', 'ab', null, 5]) {
    await assert.rejects(result(bad).client.call(FACTORY, '0x'), (error: ChainRpcError) => error.kind === 'invalid', String(bad).slice(0, 20));
  }
  // Code is at most 24 576 bytes (EIP-170).
  assert.equal((await result('0x' + 'fe'.repeat(24_576)).client.code(FACTORY)).length, 2 + 2 * 24_576);
  for (const bad of ['0x' + 'fe'.repeat(24_577), '0xf', null]) await assert.rejects(result(bad).client.code(FACTORY), (error: ChainRpcError) => error.kind === 'invalid');
  await assert.rejects(result('0x' + '1'.repeat(65)).client.balance(PAYER), (error: ChainRpcError) => error.kind === 'invalid');
});

test('fees: the next base fee and the middle tip of five blocks, or the legacy gas price', async () => {
  const history = result({ oldestBlock: '0x10', baseFeePerGas: ['0x1', '0x2', '0x3', '0x4', '0x5', '0x64'],
    reward: [['0x9'], ['0x1'], ['0x5'], ['0x7'], ['0x3']], gasUsedRatio: [0.5, 0.5, 0.5, 0.5, 0.5] });
  assert.deepEqual(await history.client.fees('eip1559'), { nextBase: 100n, tip: 5n, gasPrice: null });
  assert.deepEqual(history.bodies[0].params, ['0x5', 'latest', [50]]);
  assert.equal(history.bodies[0].method, 'eth_feeHistory');
  const even = result({ baseFeePerGas: ['0x1', '0x2'], reward: [['0x4'], ['0x8'], ['0x2'], ['0x6']] });
  assert.equal((await even.client.fees('eip1559')).tip, 6n, 'index floor(n/2) of the sorted tips');
  for (const reward of [undefined, null, [], [[], []]]) {
    assert.deepEqual(await result({ baseFeePerGas: ['0x7', '0x8'], reward }).client.fees('eip1559'), { nextBase: 8n, tip: 0n, gasPrice: null }, JSON.stringify(reward));
  }
  const big = (1n << 100n).toString(16);
  assert.equal((await result({ baseFeePerGas: ['0x' + big], reward: [['0x' + big]] }).client.fees('eip1559')).nextBase, 1n << 100n);
  for (const bad of [null, {}, { baseFeePerGas: [] }, { baseFeePerGas: ['0x1'], reward: [5] }, { baseFeePerGas: ['zz'] }, { baseFeePerGas: ['0x1'], reward: [['nope']] },
    { baseFeePerGas: Array(65).fill('0x1') }]) {
    await assert.rejects(result(bad).client.fees('eip1559'), (error: ChainRpcError) => error.kind === 'invalid', JSON.stringify(bad));
  }
  const legacy = result('0xb2d05e00');
  assert.deepEqual(await legacy.client.fees('legacy'), { nextBase: null, tip: null, gasPrice: 3_000_000_000n });
  assert.equal(legacy.bodies[0].method, 'eth_gasPrice');
});

test('a sent transaction is accepted only with its own hash; a known one counts as sent', async () => {
  const accepted = result(TX.toUpperCase().replace('0X', '0x'));
  assert.equal(await accepted.client.send('0x02f8', TX), 'accepted');
  assert.deepEqual(accepted.bodies[0], { jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: ['0x02f8'] });
  for (const message of ['already known', 'ALREADY_EXISTS: already known', 'known transaction: 0x1234']) {
    assert.equal(await failure(-32000, message).client.send('0x02f8', TX), 'known', message);
  }
  assert.equal(await failure(-32000, 'already known', 400).client.send('0x02f8', TX), 'known');
  for (const answer of [hash(0xdef), null, 'garbage', 7]) {
    await assert.rejects(result(answer).client.send('0x02f8', TX), (error: ChainRpcError) => error.kind === 'invalid' && error.message === 'Invalid transaction hash',
      String(answer));
  }
  for (const [message, reason] of [['nonce too low', 'nonce-low'], ['replacement transaction underpriced', 'underpriced'],
    ['insufficient funds for gas * price + value', 'funds'], ['invalid sender', 'rejected']]) {
    await assert.rejects(failure(-32000, message).client.send('0x02f8', TX), (error: ChainRpcError) => error.reason === reason && !error.message.includes(message));
  }
  await assert.rejects(provider(() => new Response('', { status: 503 })).client.send('0x02f8', TX), (error: ChainRpcError) => error.kind === 'transport' && !error.reason);
});

test('a provider knows a transaction when it returns it with the same hash, pooled or mined; null means it does not', async () => {
  const pooled = result({ hash: TX.toUpperCase().replace('0X', '0x'), blockNumber: null, nonce: '0x1' });
  assert.equal(await pooled.client.transaction(TX), true);
  assert.deepEqual(pooled.bodies[0], { jsonrpc: '2.0', id: 1, method: 'eth_getTransactionByHash', params: [TX] });
  assert.equal(await result({ hash: TX, blockNumber: '0x10' }).client.transaction(TX), true);
  assert.equal(await result(null).client.transaction(TX), false);
  for (const answer of [{ hash: hash(0xdef) }, {}, 'garbage', 7, undefined]) {
    await assert.rejects(result(answer).client.transaction(TX), (error: ChainRpcError) => error.kind === 'invalid' && error.message === 'Invalid transaction',
      JSON.stringify(answer));
  }
  await assert.rejects(provider(() => new Response('', { status: 503 })).client.transaction(TX), (error: ChainRpcError) => error.kind === 'transport'
    && !error.message.includes('SECRET') && !error.message.includes('provider.example'));
});

test('a sweep receipt keeps the factory events, the lowest log index of all logs and the L1 fee', async () => {
  const full = await result(receipt({ l1Fee: '0x' + (10n ** 20n).toString(16) })).client.receipt(TX, FACTORY.toUpperCase().replace('0X', '0x'), 10);
  assert.ok(full);
  assert.deepEqual({ ...full, logs: full.logs.map(l => [l.logIndex, l.topics[0]]) }, {
    status: true, blockNumber: 16n, blockHash: hash(1), transactionHash: TX, from: PAYER, to: FACTORY, gasUsed: 120_000n, effectiveGasPrice: 1_000_000_000n,
    l1Fee: 10n ** 20n, firstLogIndex: 3, logs: [[4, SWEPT_TOPIC], [5, DEPLOYED_TOPIC]],
  });
  assert.equal(full.logs[0].data, '0x' + (5n).toString(16).padStart(64, '0'));
  const reverted = await result(receipt({ status: '0x0', logs: [], to: null })).client.receipt(TX, FACTORY, 10);
  assert.deepEqual([reverted?.status, reverted?.firstLogIndex, reverted?.logs, reverted?.l1Fee, reverted?.to], [false, -1, [], null, null]);
  assert.equal(await result(null).client.receipt(TX, FACTORY, 10), null);
  const asked = result(receipt());
  await asked.client.receipt(TX, FACTORY, 10);
  assert.deepEqual(asked.bodies[0].params, [TX]);
  // An unrelated huge log of another contract is not parsed, but counts for the lowest index and the log limit.
  const huge = { ...log(1, '0x' + '5'.repeat(40)), data: '0x' + 'ab'.repeat(200_000) };
  assert.equal((await result(receipt({ logs: [huge, log(2)] })).client.receipt(TX, FACTORY, 2))?.firstLogIndex, 1);
  await assert.rejects(result(receipt()).client.receipt(TX, FACTORY, 4), (error: ChainRpcError) => error.kind === 'invalid', 'five logs over a limit of four');
  const broken: Record<string, unknown>[] = [
    { status: '0x2' }, { status: undefined }, { blockNumber: 'zz' }, { blockNumber: '0x' + (1n << 63n).toString(16) }, { blockHash: '0x12' },
    { transactionHash: hash(0xdef) }, { transactionHash: undefined }, { from: '0x12' }, { from: undefined }, { to: undefined }, { to: '0x12' },
    { gasUsed: undefined }, { gasUsed: '1' }, { effectiveGasPrice: undefined }, { l1Fee: 'x' }, { logs: undefined }, { logs: 'none' },
    { logs: [{ ...log(4), logIndex: 'x' }] }, { logs: [{ ...log(4), logIndex: '0x' + (1_000_000).toString(16) }] }, { logs: [{ ...log(4), blockHash: 'x' }] },
    { logs: [{ ...log(4), data: '0x123' }] },
  ];
  for (const extra of broken) {
    await assert.rejects(result(receipt(extra)).client.receipt(TX, FACTORY, 10), (error: ChainRpcError) => error instanceof ChainRpcError && error.kind === 'invalid',
      JSON.stringify(extra).slice(0, 80));
  }
  // The scanner's form of the call still works on the sweep client.
  const scanner = await result(receipt()).client.receipt(TX, 4);
  assert.equal(scanner?.log?.logIndex, 4);
});
