import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { homeAddresses, phoneHtml, phonePage, signedBy, type PhoneRequest } from '../../scripts/crypto-gateway/tron-phone';
import { checksumAddress } from '../../server/chain-gateway/address';
import { orderHash, orderTypedData, type VaultOrder } from '../../server/chain-gateway/vault-owner';
import { signature } from './tron-launch-fixture';
import { wallet } from './tron-fixture';

const ONE = wallet('page one'), TWO = wallet('page two'), STRANGER = wallet('page stranger');
const order: VaultOrder = { chainId: 3448148188, vault: '0x' + '70'.repeat(20), target: '0x' + '70'.repeat(20), data: '0x8456cb59', number: 4n, deadline: 1_798_200_000n };
const request = (count = 1, title = 'Пауза'): PhoneRequest => ({ title, lines: ['Кошелёк перестанет платить.'], typedData: orderTypedData(order), hash: orderHash(order),
  who: [ONE.address, TWO.address], count });

/** The page as the phone finds it: the address the terminal prints. */
async function page(q: PhoneRequest, o: { minutes?: number; port?: number } = {}) {
  const lines: string[] = [], signed = phonePage({ log: line => lines.push(line), port: o.port ?? 0, addresses: () => ['127.0.0.1'], minutes: o.minutes ?? 1 })(q);
  signed.catch(() => {});
  while (!lines.some(line => /^Жду подпись/.test(line))) await new Promise(resolve => setTimeout(resolve, 5));
  const url = /http:\/\/[^\s]+/.exec(lines.join('\n'))![0];
  const post = async (body: unknown) => { const r = await fetch(url, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }); return [r.status, await r.json()] as [number, { text: string; done?: boolean }]; };
  return { lines, signed, url, post };
}

test('the page takes the signature of an owner, refuses a stranger and closes itself', async () => {
  const p = await page(request());
  assert.match(p.url, /^http:\/\/127\.0\.0\.1:\d+\/[a-z2-9]{10}$/);
  const answer = await fetch(p.url), policy = answer.headers.get('content-security-policy')!, html = await answer.text(), nonce = /script-src 'nonce-([^']+)'/.exec(policy)![1];
  assert.deepEqual([answer.status, answer.headers.get('cache-control'), answer.headers.get('x-frame-options')], [200, 'no-store', 'DENY']);
  assert.ok(policy.startsWith("default-src 'none'") && html.includes(`<script nonce="${nonce}">`) && html.includes('0x8456cb59'));
  assert.equal((await fetch(new URL('/', p.url))).status, 404);
  assert.equal((await fetch(p.url, { method: 'PUT' })).status, 405);
  // What the window of MetaMask must show stands in the terminal, taken from the order and not from the page.
  for (const line of ['     target: ' + checksumAddress(order.target), '     data: 0x8456cb59', '     number: 4', '     deadline: 1798200000']) assert.ok(p.lines.includes(line), line);
  for (const body of ['{', 'null', '7', '"x"', 'x'.repeat(5000), {}, { signature: '0x12' }]) assert.notEqual((await p.post(body))[1].done, true);
  const [status, other] = await p.post({ signature: signature(STRANGER, request().typedData), account: STRANGER.address });
  assert.equal(status, 200);
  assert.match(other.text, new RegExp(`Подписал счёт ${checksumAddress(STRANGER.address)}, а нужен ${checksumAddress(ONE.address)} или`));
  // The owner, but for another order.
  assert.equal((await p.post({ signature: signature(ONE, orderTypedData({ ...order, number: 5n })), account: ONE.address }))[1].done, undefined);
  assert.equal((await p.post({ signature: signature(ONE, request().typedData), account: ONE.address }))[1].done, true);
  assert.deepEqual([...await p.signed], [[ONE.address, signature(ONE, request().typedData)]]);
  await assert.rejects(fetch(p.url));
});

test('two signatures come from two accounts, and one account counts once', async () => {
  const p = await page(request(2)), one = { signature: signature(ONE, request().typedData), account: ONE.address };
  assert.match((await p.post(one))[1].text, /Подписей 1 из 2\. Переключи счёт/);
  assert.match((await p.post(one))[1].text, /Подписей 1 из 2\. Переключи счёт/);
  assert.equal((await p.post({ signature: signature(TWO, request().typedData) }))[1].done, true);
  assert.deepEqual([...(await p.signed).keys()].sort(), [ONE.address, TWO.address].sort());
});

test('nobody signs in time: the page closes and nothing is given', async () => {
  const p = await page(request(), { minutes: 0.002 });
  await assert.rejects(p.signed, /подписи нет\. Ничего не отправлено/);
  await assert.rejects(fetch(p.url));
});

test('while the ordinary port is taken the page is for this computer alone', async () => {
  const other = createServer(), port = await new Promise<number>(resolve => other.listen(0, '0.0.0.0', () => resolve((other.address() as { port: number }).port)));
  try {
    const p = await page(request(), { port });
    assert.match(p.lines.join('\n'), /Для телефона страницу открыть нельзя: занят порт 80[\s\S]*прерви команду \(Ctrl\+C\)/);
    assert.match(p.url, /^http:\/\/localhost:\d+\//);
    assert.equal((await p.post({ signature: signature(ONE, request().typedData) }))[1].done, true);
    await p.signed;
  } finally { other.close(); }
});

test('a signature counts only as the vault would take it', () => {
  const q = request(), good = signature(ONE, q.typedData), accounts = [TWO.address, ONE.address], v = parseInt(good.slice(130), 16);
  assert.deepEqual(signedBy(good, q.hash, accounts), { account: ONE.address, signature: good });
  // Some wallets write 0 and 1; the eth_sign form (31, 32) and a high s are nothing to the vault.
  assert.deepEqual(signedBy(good.slice(0, 130) + '0' + (v - 27), q.hash, accounts), { account: ONE.address, signature: good });
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n, high = good.slice(0, 66) + (N - BigInt('0x' + good.slice(66, 130))).toString(16).padStart(64, '0') + (v === 27 ? '1c' : '1b');
  for (const bad of [good.slice(0, 130) + (v + 4).toString(16), high, good + '00', good.slice(0, -2), null, 7]) assert.equal(signedBy(bad, q.hash, accounts), null);
  assert.equal(signedBy(good, q.hash, [STRANGER.address]), null);
});

test('what an order says is text on the page, never a part of it', () => {
  const html = phoneHtml(request(1, '</script><img src=x onerror=alert(1)>'), 'n');
  assert.equal(html.match(/<\/script>/g)!.length, 1);
  assert.ok(!html.includes('<img'));
});

test('only addresses of the home network are offered', () => {
  const at = (address: string, internal = false) => ({ address, internal, family: 'IPv4' as const, netmask: '', mac: '', cidr: null });
  assert.deepEqual(homeAddresses({ lo0: [at('127.0.0.1', true)], en0: [at('192.168.1.20'), { ...at('fe80::1'), family: 'IPv6' as const, scopeid: 1 }], en5: [at('169.254.3.4')], utun4: [at('10.8.0.2')], bridge100: [at('192.168.64.1')],
    en7: [at('172.20.10.3'), at('8.8.8.8')] }), ['192.168.1.20', '172.20.10.3']);
});
