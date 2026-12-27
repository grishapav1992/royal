import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { WALLET_ACCOUNT_HEADER } from '../../src/shared/walletAccount';

// One browser, two players one after the other: what the page shows and sends after the account changed. The answers of the server are held
// back, so that those meant for the first player come when the second one is already there.

const stored = new Map<string, string>();
Object.assign(globalThis, { sessionStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); }, removeItem: (key: string) => { stored.delete(key); } } });
const { ChainClient, ChainPayoutClient } = await import('../../src/wallet/ChainClient');

type Asked = { path: string; account: string; body: any; answer: (value: unknown, status?: number) => void };
function server() {
  const asked: Asked[] = [];
  globalThis.fetch = ((url: string, init: RequestInit) => new Promise<Response>(resolve => asked.push({ path: String(url).replace(/^.*\/api\/crypto-wallet\//, ''),
    account: (init.headers as Record<string, string>)[WALLET_ACCOUNT_HEADER], body: init.body ? JSON.parse(String(init.body)) : undefined,
    answer: (value, status = 200) => resolve(Response.json(value, { status })) }))) as typeof fetch;
  return asked;
}
const address = (digit: string) => '0x' + digit.repeat(40), wait = () => new Promise(resolve => setTimeout(resolve, 5));
const network = { id: 'base-sepolia', name: 'Base Sepolia' };
const deposits = (digit: string) => ({ enabled: true, minDepositUnits: '1000000', pooledUnits: '0', searches: [], deposits: [],
  networks: [{ ...network, address: address(digit), tokens: [{ symbol: 'USDC', contract: address('c') }], paused: false, lookbackMinutes: 60 }] });
const payouts = (...list: unknown[]) => ({ enabled: true, payouts: list,
  networks: [{ ...network, tokens: ['USDC'], minUnits: '1000000', maxUnits: '100000000', dailyUnits: '100000000', leftUnits: '100000000' }] });

test('the deposit address of the player before never shows to the next one, however late it comes', async t => {
  const fetcher = globalThis.fetch; t.after(() => { globalThis.fetch = fetcher; });
  const asked = server(), page = new ChainClient(), [first, second] = [randomUUID(), randomUUID()];
  page.setAccount(first); const one = page.refresh(); asked[0].answer(deposits('a')); await one;
  assert.equal(page.network('base-sepolia')!.address, address('a'));
  const late = page.refresh();
  page.setAccount(second);
  assert.equal(page.network('base-sepolia'), undefined, 'nothing of the first player is left on the page');
  const own = page.refresh();
  asked[1].answer(deposits('a')); await late;
  assert.equal(page.network('base-sepolia'), undefined, 'the late answer is dropped');
  asked[2].answer(deposits('b')); await own;
  assert.equal(page.network('base-sepolia')!.address, address('b'));
  assert.deepEqual(asked.map(a => a.account), [first, first, second], 'every request names the player it is made for');
});

test('a withdrawal one player confirmed is never sent for the next one and waits for its own player', async t => {
  const fetcher = globalThis.fetch; t.after(() => { globalThis.fetch = fetcher; });
  const asked = server(), page = new ChainPayoutClient(), [first, second] = [randomUUID(), randomUUID()];
  page.setAccount(first); const list = page.refresh(); asked[0].answer(payouts()); await list;
  const sent = page.submit({ id: randomUUID(), network: 'base-sepolia', token: 'USDC', address: address('1'), amountUnits: '5000000' }); await wait();
  const request = asked[1].body;
  assert.deepEqual([asked[1].account, request.address, request.amountUnits], [first, address('1'), '5000000']);
  page.setAccount(second);
  assert.deepEqual([page.pending, page.busy, page.snapshot], [undefined, false, undefined]);
  asked[1].answer({ error: 'Касса занята.' }, 503); await sent; await wait();
  assert.deepEqual([page.pending, page.error], [undefined, '']);
  const other = page.refresh(); asked[2].answer(payouts()); await other;
  assert.deepEqual(asked.map(a => [a.account, a.body?.id]), [[first, undefined], [first, request.id], [second, undefined]], 'nothing of the first player is sent for the second');
  // Back again: the same request with its number, so it can be paid only once.
  page.setAccount(first);
  assert.deepEqual(page.pending, request);
});
