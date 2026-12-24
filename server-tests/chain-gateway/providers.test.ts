import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChainNetwork } from '../../server/chain-gateway/config';
import { ChainProviders, PROVIDER_DOWN_MS, ProviderPlace, SPARE_CHECK_MS, SPARE_HOLD_MS, SPARE_RECHECK_MS } from '../../server/chain-gateway/providers';
import { ChainRpcError } from '../../server/chain-gateway/rpc';
import { JsonRpcSweepClient } from '../../server/chain-gateway/sweep-rpc';

const MINUTE = 60_000, CHAIN = 84532, HASH = '0x' + '1'.repeat(64);
const MAIN = 'https://main.example/KEY-A', SPARE = 'https://spare.example/KEY-B';
const network = (change: Partial<ChainNetwork> = {}): ChainNetwork => ({ id: 'base-sepolia', name: 'Base Sepolia', chainId: CHAIN, factory: '0x' + 'f'.repeat(40), blockSeconds: 2,
  maxBlockRange: 200, lookbackSeconds: 3600, tokens: [{ symbol: 'USDC', contract: '0x' + 'c'.repeat(40), decimals: 6, currency: 'USD', blacklist: 'circle' }],
  primaryRpc: 'https://other.example/KEY-C', secondaryRpc: MAIN, secondarySpareRpc: SPARE, dailyRequestBudget: { primary: 1000, secondary: 1000 },
  depositRisk: { mode: 'testnet-skip', holdScore: 71 }, creditAt: 'safe', ...change });

type Fault = 'refused' | 'dead' | 'internal' | 'odd' | 'empty' | null;
/** A provider with its own view of the chain; `fault` can be set for one method only. */
class Node {
  chainId = CHAIN; latest = 1000n; safe = 950n; finalized = 900n; fault: Fault = null; faults: Record<string, Fault> = {}; refuse = 0; calls: string[] = []; maxRange = 1000n;
  constructor(private clock: { now: number }) {}
  answer(method: string, params: unknown[]): Response {
    this.calls.push(method);
    const fault = this.faults[method] ?? this.fault;
    if (this.refuse > 0) { this.refuse--; return new Response('', { status: 429 }); }
    if (fault === 'dead') { this.clock.now += 15_000; throw new Error('timeout ' + MAIN); }
    if (fault === 'refused') return new Response('', { status: 429 });
    if (fault === 'empty') return new Response(JSON.stringify({ result: null }));
    if (fault === 'odd') return new Response(JSON.stringify({ error: { code: -32000, message: 'missing trie node' } }));
    if (fault === 'internal') return new Response(JSON.stringify({ error: { code: -32603, message: 'internal error' } }));
    const block = (number: bigint) => ({ number: '0x' + number.toString(16), hash: HASH, timestamp: '0x1' });
    const range = method === 'eth_getLogs' ? params[0] as { fromBlock: string; toBlock: string } : null;
    if (range && BigInt(range.toBlock) - BigInt(range.fromBlock) >= this.maxRange) {
      return new Response(JSON.stringify({ error: { code: -32000, message: 'block range too large' } }));
    }
    const result = method === 'eth_chainId' ? '0x' + this.chainId.toString(16) : method === 'eth_blockNumber' ? '0x' + this.latest.toString(16)
      : method === 'eth_getBlockByNumber' ? block(params[0] === 'finalized' ? this.finalized : this.safe) : method === 'eth_getLogs' ? []
      : method === 'eth_sendRawTransaction' ? HASH : '0x5';
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
  }
}
function fixture(change: Partial<ChainNetwork> = {}) {
  const clock = { now: 1_800_000_000_000 }, main = new Node(clock), spare = new Node(clock), pauses: number[] = [];
  const fetcher = (async (url: unknown, init: RequestInit) => {
    const { method, params } = JSON.parse(String(init.body)) as { method: string; params: unknown[] };
    return (String(url) === MAIN ? main : spare).answer(method, params);
  }) as typeof fetch;
  const options = { fetcher, now: () => clock.now, sleep: async (ms: number) => { pauses.push(ms); clock.now += ms; f.onSleep?.(); } };
  const place = new ProviderPlace(network(change), 'secondary', options);
  const alerts: { code: string; params: Record<string, string | number>; message: string }[] = [], again = { requests: 0, failed: 0 };
  place.events = { again: (requests, failed) => { again.requests += requests; again.failed += failed; }, alert: (code, params, message) => { alerts.push({ code, params, message }); } };
  const f = { clock, main, spare, pauses, place, client: new JsonRpcSweepClient(place), alerts, again, options, onSleep: undefined as (() => void) | undefined,
    codes: () => alerts.map(a => a.code) };
  return f;
}
const refused = (error: unknown) => error instanceof ChainRpcError && error.kind === 'transport';

test('a provider that refuses for a moment is asked again and stays; the caller sees one answer and the repeats are counted', async () => {
  const f = fixture();
  f.main.refuse = 2;
  assert.equal(await f.client.blockNumber(), 1000n);
  assert.deepEqual(f.pauses, [1000, 2000], 'a pause before each repeat');
  assert.deepEqual([f.main.calls.length, f.spare.calls.length], [3, 0]);
  // The caller counts one request that succeeded: two more were made and two failed.
  assert.deepEqual(f.again, { requests: 2, failed: 2 });
  assert.deepEqual(f.alerts, []);
  assert.equal(f.place.status().state, 'ready');
  assert.equal(f.place.status().failingSince, null);
});

test('a provider that keeps refusing is replaced by its spare within the same request, once for all requests at a time', async () => {
  const f = fixture();
  f.main.fault = 'refused';
  const answers = await Promise.all([f.client.blockNumber(), f.client.balance('0x' + 'a'.repeat(40)), f.client.nonce('0x' + 'a'.repeat(40), 'latest')]);
  assert.deepEqual(answers, [1000n, 5n, 5n]);
  assert.equal(f.spare.calls.filter(m => m === 'eth_chainId').length, 1, 'one check for all of them');
  assert.deepEqual(f.codes(), ['provider-spare']);
  assert.equal(f.alerts[0].params.role, 'secondary');
  assert.ok(!JSON.stringify(f.alerts).includes('KEY') && !JSON.stringify(f.alerts).includes('example'), 'no provider address in an alert');
  assert.equal(f.place.status().state, 'works');
  const before = f.main.calls.length;
  await f.client.blockNumber();
  assert.equal(f.main.calls.length, before, 'the refusing provider is left alone');
});

test('a provider that does not answer at all is not waited for three times', async () => {
  const f = fixture(), began = f.clock.now;
  f.main.fault = 'dead';
  assert.equal(await f.client.blockNumber(), 1000n);
  assert.deepEqual(f.main.calls, ['eth_blockNumber'], 'one timeout');
  assert.ok(f.clock.now - began <= 15_000);
  assert.deepEqual(f.codes(), ['provider-spare']);
});

test('one request too heavy for a provider that answers the others is an error of that request, not a change', async () => {
  const f = fixture();
  f.main.faults.eth_getLogs = 'dead';
  await assert.rejects(f.client.transfers({ fromBlock: 1n, toBlock: 100n, contracts: ['0x' + 'c'.repeat(40)], recipients: ['0x' + 'a'.repeat(40)] }), refused);
  assert.equal(f.spare.calls.length, 0);
  assert.equal(f.place.status().state, 'ready');
  // One that gets through ends the count, as when the caller asks for less; three in a row that do not are the provider's trouble.
  const search = () => f.client.transfers({ fromBlock: 1n, toBlock: 100n, contracts: ['0x' + 'c'.repeat(40)], recipients: ['0x' + 'a'.repeat(40)] });
  await assert.rejects(search(), refused);
  f.main.faults = {}; await search();
  f.main.faults.eth_getLogs = 'dead';
  for (let i = 0; i < 2; i++) await assert.rejects(search(), refused);
  assert.equal(f.spare.calls.length, 0);
  assert.deepEqual(await search(), []);
  assert.equal(f.place.status().state, 'works');
});

test('a small request that runs out of time is a reason to leave even a provider that still names its chain', async () => {
  const f = fixture();
  f.main.faults = { eth_getBlockByNumber: 'dead' };
  assert.equal((await f.client.finalized()).number, 900n);
  assert.deepEqual(f.main.calls, ['eth_getBlockByNumber']);
  assert.equal(f.place.status().state, 'works');
});

test('an error in the words of the provider is its trouble for a read, and the answer to a call or an estimate', async () => {
  const f = fixture();
  f.main.fault = 'odd';
  for (const ask of [() => f.client.estimateGas('0x' + 'a'.repeat(40), '0x' + 'b'.repeat(40), '0x'), () => f.client.call('0x' + 'b'.repeat(40), '0x')]) {
    await assert.rejects(ask(), (error: unknown) => error instanceof ChainRpcError && error.reason === 'unclassified');
  }
  assert.deepEqual([f.main.calls.length, f.spare.calls.length], [2, 0]);
  assert.equal((await f.client.finalized()).number, 900n);
  assert.equal(f.main.calls.length, 5, 'three tries');
  assert.equal(f.place.status().state, 'works');
});

test('answers with an error of their own are passed on at once: a revert and a range too large', async () => {
  const f = fixture();
  f.main.maxRange = 10n;
  await assert.rejects(f.client.transfers({ fromBlock: 1n, toBlock: 100n, contracts: ['0x' + 'c'.repeat(40)], recipients: ['0x' + 'a'.repeat(40)] }),
    (error: unknown) => error instanceof ChainRpcError && error.kind === 'limit');
  assert.deepEqual([f.main.calls.length, f.spare.calls.length, f.pauses.length], [1, 0, 0]);
  assert.deepEqual(f.again, { requests: 0, failed: 0 });
});

test('a spare behind what the place has already answered never takes over; one that catches up does', async () => {
  for (const head of ['latest', 'finalized', 'safe'] as const) {
    const f = fixture();
    await f.client.blockNumber(); await f.client.finalized(); await f.client.safe();
    f.spare[head] -= 1n;
    f.main.fault = 'refused';
    await assert.rejects(f.client.balance('0x' + 'a'.repeat(40)), refused, head);
    assert.equal(f.place.status().state, 'bad', head);
    assert.deepEqual(f.codes(), [], head);
    // Within the next minute it is not even asked.
    const asked = f.spare.calls.length;
    await assert.rejects(f.client.balance('0x' + 'a'.repeat(40)), refused, head);
    assert.equal(f.spare.calls.length, asked, head);
    f.clock.now += MINUTE;
    // The next request finds it caught up while it is being checked.
    f.onSleep = () => { if (f.spare.calls.includes('eth_blockNumber')) f.spare[head] = 2000n; };
    assert.equal(await f.client.balance('0x' + 'a'.repeat(40)), 5n, head);
    assert.equal(f.place.status().state, 'works', head);
  }
});

test('a spare of another chain never takes over, nor one without the heads the network is credited at', async () => {
  const other = fixture();
  other.spare.chainId = 1; other.main.fault = 'refused';
  await assert.rejects(other.client.blockNumber(), refused);
  assert.deepEqual(other.spare.calls, ['eth_chainId']);
  const old = fixture();
  old.spare.faults.eth_getBlockByNumber = 'internal'; old.main.fault = 'refused';
  await assert.rejects(old.client.blockNumber(), refused);
  assert.equal(old.place.status().state, 'bad');
  // One without a transfer search would hold up every deposit and payout; the owner was told that it cannot take over.
  for (const fault of ['refused', 'empty'] as const) {
    const blind = fixture();
    blind.spare.faults.eth_getLogs = fault; blind.main.fault = 'refused';
    await assert.rejects(blind.client.blockNumber(), refused);
    assert.deepEqual([blind.place.status().state, blind.codes()], ['bad', []], fault);
  }
});

test('two providers that both refuse do not take turns: the one just left rests for a minute', async () => {
  const f = fixture();
  f.main.faults.eth_getBalance = f.spare.faults.eth_getBalance = 'refused';
  await assert.rejects(f.client.balance('0x' + 'a'.repeat(40)), refused);
  assert.equal(f.place.status().state, 'works');
  const main = f.main.calls.length;
  for (let i = 0; i < 5; i++) await assert.rejects(f.client.balance('0x' + 'a'.repeat(40)), refused);
  assert.equal(f.main.calls.length, main);
  assert.deepEqual(f.codes(), ['provider-spare']);
  f.clock.now += MINUTE;
  await assert.rejects(f.client.balance('0x' + 'a'.repeat(40)), refused);
  assert.deepEqual(f.codes(), ['provider-spare', 'provider-back']);
});

test('the main provider comes back after a while when it answers and is not behind; until then it is tried less and less often', async () => {
  const f = fixture();
  f.main.fault = 'refused';
  await f.client.blockNumber();
  f.clock.now += SPARE_HOLD_MS - 1000;
  const asked = f.main.calls.length;
  await f.client.blockNumber();
  assert.equal(f.main.calls.length, asked, 'not before its time');
  f.clock.now += 1000;
  await f.client.blockNumber();
  assert.ok(f.main.calls.length > asked, 'tried');
  assert.equal(f.place.status().state, 'works');
  assert.deepEqual(f.codes(), ['provider-spare', 'provider-spare'], 'the condition is raised again while it lasts');
  const again = f.main.calls.length;
  f.clock.now += SPARE_HOLD_MS + MINUTE;
  await f.client.blockNumber();
  assert.equal(f.main.calls.length, again, 'twice the time after a failed return');
  // It answers again, but behind what the spare has said meanwhile: still not used.
  f.main.fault = null; f.spare.latest = 5000n;
  await f.client.blockNumber();
  f.clock.now += SPARE_HOLD_MS;
  assert.equal(await f.client.blockNumber(), 5000n);
  assert.equal(f.place.status().state, 'works');
  f.main.latest = 6000n;
  f.clock.now += 60 * MINUTE;
  assert.equal(await f.client.blockNumber(), 6000n);
  assert.deepEqual([f.place.status().state, f.place.status().since], ['ready', null]);
  assert.equal(f.codes().at(-1), 'provider-back');
});

test('a signed transaction goes once to the provider in use: no repeat here and no other provider', async () => {
  const f = fixture();
  f.main.fault = 'refused';
  await assert.rejects(f.client.send('0x02', HASH), refused);
  assert.deepEqual([f.main.calls, f.spare.calls, f.pauses], [['eth_sendRawTransaction'], [], []]);
});

test('without a spare the provider is asked three times and the error goes to the caller; a silence of five minutes is told', async () => {
  const f = fixture({ secondarySpareRpc: undefined });
  assert.equal(f.place.status().state, 'none');
  f.main.fault = 'refused';
  await assert.rejects(f.client.blockNumber(), refused);
  assert.equal(f.main.calls.length, 3);
  assert.deepEqual(f.again, { requests: 2, failed: 2 }, 'the caller counts one request and its failure');
  for (let passed = 0; passed < PROVIDER_DOWN_MS; passed += MINUTE) { assert.deepEqual(f.codes(), []); f.clock.now += MINUTE; await assert.rejects(f.client.blockNumber(), refused); }
  assert.deepEqual(f.codes(), ['provider-down']);
  assert.deepEqual([f.alerts[0].params.spare, f.alerts[0].params.role], [0, 'secondary']);
  f.main.fault = null;
  await f.client.blockNumber();
  assert.equal(f.place.status().failingSince, null);
  // Two failures an hour apart are not an hour of silence.
  f.main.refuse = 3; await assert.rejects(f.client.blockNumber(), refused);
  f.clock.now += 60 * MINUTE; f.main.refuse = 3;
  await assert.rejects(f.client.blockNumber(), refused);
  assert.deepEqual(f.codes(), ['provider-down']);
});

test('the spare is checked before it is needed: its chain, its heads and the widest search of the settings', async () => {
  const f = fixture();
  await f.place.checkSpare();
  assert.deepEqual(f.codes(), []);
  assert.ok(f.spare.calls.includes('eth_getLogs'));
  assert.equal(f.main.calls.length, 0);
  assert.equal(f.again.requests, f.spare.calls.length, 'its requests are counted');
  const asked = f.spare.calls.length;
  f.clock.now += SPARE_CHECK_MS - 1; await f.place.checkSpare();
  assert.equal(f.spare.calls.length, asked);
  f.spare.maxRange = 50n; f.clock.now += 1; await f.place.checkSpare();
  assert.deepEqual(f.codes(), ['provider-spare-bad']);
  assert.equal(f.place.status().state, 'bad');
  f.spare.maxRange = 200n; f.clock.now += SPARE_RECHECK_MS; await f.place.checkSpare();
  assert.equal(f.place.status().state, 'ready');
});

test('the two places of a network never share a provider', () => {
  const both = network({ primarySpareRpc: 'https://fourth.example/KEY-D' }), asked: Record<string, Set<string>> = { primary: new Set(), secondary: new Set() };
  const clock = { now: 0 };
  let role = 'primary';
  const providers = new ChainProviders({ networks: [both] }, { now: () => clock.now, sleep: async ms => { clock.now += ms; },
    fetcher: (async (url: unknown) => { asked[role].add(new URL(String(url)).host); return new Response('', { status: 503 }); }) as typeof fetch });
  assert.equal(providers.place(both, 'primary'), providers.place(both, 'primary'), 'one place for everybody who asks');
  return (async () => {
    for (role of ['primary', 'secondary']) await assert.rejects(new JsonRpcSweepClient(providers.place(both, role as 'primary' | 'secondary')).blockNumber(), refused);
    assert.deepEqual([[...asked.primary].sort(), [...asked.secondary].sort()], [['fourth.example', 'other.example'], ['main.example', 'spare.example']]);
  })();
});
