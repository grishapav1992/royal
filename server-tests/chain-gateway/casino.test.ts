import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChainCasino, safeSite, type SafeSite } from '../../server/chain-gateway/casino';
import { WALLET_WATCH_MS } from '../../server/chain-gateway/payouts';
import { ChainReserve } from '../../server/chain-gateway/reserve';
import { checksumAddress } from '../../server/chain-gateway/address';
import { SAFE_NETWORKS } from '../../server/chain-gateway/config';
import { CryptoError } from '../../server/crypto/config';
import { SafeServiceSilent, safeExecCall, safeTransactionHash } from '../../server/chain-gateway/safe-owner';
import { loadSafeSenderKey } from '../../server/chain-gateway/signer';
import { createChainCasino } from '../../server/payments/runtime';
import { createPaymentApp } from '../../server/payments/app';
import { serviceSignature } from '../../server/payments/protocol';
import { transferCall } from '../../server/chain-gateway/transaction';
import { casinoFree } from '../../src/shared/chainCasino';
import { pad, selector } from '../../scripts/crypto-gateway/safe-abi';
import { safePayments } from './safe-payments';
import { A } from './evm-node';
import { signHash } from './launch-fixture';
import { DESTINATION, send as sendRaw, testKey, USD } from './safe-fixture';

// «Деньги казино» on a real Safe 1.5.0 with the payout module, in a local network. The Safe holds 2 000 USDC, the player's balance is 100 and the
// module always leaves 1 000 in the Safe: 900 are free.
const FREE = 900n * USD;
type Rpc = { role: 'primary' | 'secondary'; method: string; args: unknown[]; real: () => Promise<any> };
const refused = (status: number, text: RegExp) => (error: unknown) => error instanceof CryptoError && error.status === status && text.test(error.message);

async function stand(t: TestContext, options: Parameters<typeof safePayments>[2] = {}) {
  const f = await safePayments(undefined, undefined, options);
  t.after(f.close);
  let extra = 0;
  const now = () => f.clock() + extra, lines: string[] = [];
  f.wallet.reserve = new ChainReserve(f.db, f.config, (network, wallet) => f.payouts.walletUnits(network, wallet), now);
  /** What the services of Safe know: signatures by hash, the transaction that carried a hash out, and whether they answer. */
  const site = { signatures: new Map<string, string[]>(), executed: new Map<string, string>(), silent: null as null | 'busy' | 'down', looks: 0 };
  const look: SafeSite['look'] = async hash => {
    site.looks++;
    if (site.silent) throw new SafeServiceSilent(site.silent === 'busy');
    return { signatures: site.signatures.get(hash) ?? [], executed: site.executed.get(hash) ?? null };
  };
  /** What a provider answers instead of the truth; every request passes here and is counted. */
  const nodes = { requests: 0, answer: (rpc: Rpc) => rpc.real() };
  const payouts = new Proxy(f.payouts, { get(target, key) {
    if (key !== 'rpc') { const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; }
    return (network: typeof f.network) => {
      const clients = target.rpc(network), wrap = (role: Rpc['role']) => new Proxy(clients[role], { get(client, method) {
        const value = Reflect.get(client, method);
        return typeof value !== 'function' ? value : (...args: unknown[]) => { nodes.requests++; return nodes.answer({ role, method: String(method), args, real: () => value.apply(client, args) }); };
      } });
      return { primary: wrap('primary'), secondary: wrap('secondary') };
    };
  } });
  /** The wallet of a process whose counting of the free money waits for `before`. */
  const slowly = (before: () => Promise<unknown>) => new Proxy(f.wallet, { get(target, key) {
    const value = Reflect.get(target, key);
    if (key === 'casinoOwn') return async (...args: unknown[]) => { await before(); return value.apply(target, args); };
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const make = (signer: typeof f.spare | null = f.spare, wallet = f.wallet) => new ChainCasino(f.store, wallet, payouts, signer, () => ({ prefix: 'local', look }), now, line => lines.push(line));
  const api = { ...f, site, nodes, make, slowly, lines, casino: make(), actor: randomUUID(),
    later(ms = 5_000) { extra += ms; },
    ask: (units: bigint = 100n * USD, change: Record<string, unknown> = {}) => api.casino.request(api.actor, { commandId: randomUUID(), network: f.network.id, address: checksumAddress(DESTINATION),
      units: String(units), reason: 'Проверка', ...change }, 0n),
    sign(hash: string, key = f.device) { site.signatures.set(hash, [...site.signatures.get(hash) ?? [], signHash(key, hash)]); },
    send(id: string, won: bigint | undefined = 0n) { api.later(); return api.casino.send({ id }, won, api.actor); },
    cancel: (id: string) => api.casino.cancel({ id }, api.actor),
    /** «Execute» on the site of Safe: the signed operation goes out past the service and gets into a block before what waits in the pool. */
    async execute(hash: string, units = 100n * USD) {
      const waiting = [...f.node.pool], fee = f.node.baseFee;
      f.node.pool.clear(); f.node.baseFee = 10_000_000n;
      assert.ok(await sendRaw(f.node, f.stranger, f.safe, safeExecCall(f.node.usdc, transferCall(DESTINATION, units), site.signatures.get(hash)![0])));
      f.node.baseFee = fee;
      for (const [key, value] of waiting) f.node.pool.set(key, value);
      return f.node.mined.at(-1)!.hash;
    },
    usdc: (address: string) => f.view(selector('balanceOf(address)') + pad(address), f.node.usdc),
    free: async () => { api.later(60_000); return (await api.casino.report(0n)).networks[0]; },
    rowOf: async (id: string) => (await f.db.prepare('SELECT * FROM chain_casino_withdrawals WHERE id=?').get(id))!,
    alertCodes: async () => (await f.db.prepare('SELECT code FROM chain_alerts ORDER BY id').all()).map(r => String(r.code)).filter(code => code.startsWith('casino')),
    async step() { api.later(61_000); await api.casino.step(); },
  };
  return api;
}

test('the watch of the casino wallet knows the money the owner asked for in the cabinet, also when the site of Safe carried it out', async t => {
  const f = await stand(t), look = async () => { f.advanceClock(WALLET_WATCH_MS); await f.payouts.step(); await f.store.flush(); };
  await look();
  const asked = await f.ask();
  f.sign(asked.safeHash);
  await f.execute(asked.safeHash);
  // The cabinet has not seen it yet: the request still waits for its signature.
  assert.equal((await f.rowOf(asked.id)).state, 'signing');
  await look();
  assert.deepEqual(await f.alertCodes(), ['casino-request']);
  // The same sum to another address is not that request.
  assert.ok(await f.exec(f.node.usdc, transferCall('0x' + '9'.repeat(40), 100n * USD)));
  await look();
  assert.deepEqual(await f.alertCodes(), ['casino-request', 'casino-outflow']);
});

test('the owner takes the casino money: asked in the cabinet, signed by the phone, sent by the server, final', async t => {
  const f = await stand(t), before = await f.free();
  assert.deepEqual([before.freeUnits, before.safeUnits, before.reserveUnits, before.block, before.open], [String(FREE), String(2000n * USD), String(1000n * USD), null, null]);
  assert.equal(before.safeLink, 'local:' + checksumAddress(f.safe));
  assert.equal(before.sender!.address, checksumAddress(f.spare.address));
  const asked = await f.ask();
  assert.deepEqual([asked.state, asked.units, asked.address, asked.safeNonce, asked.replayed], ['signing', String(100n * USD), checksumAddress(DESTINATION), Number(await f.view(selector('nonce()'), f.safe)), false]);
  assert.equal(asked.safeHash, safeTransactionHash(f.node.chainId, f.safe, f.node.usdc, transferCall(DESTINATION, 100n * USD), BigInt(asked.safeNonce)));
  assert.equal((asked.file as { transactions: { data: string }[] }).transactions[0].data, transferCall(DESTINATION, 100n * USD));
  assert.deepEqual(await f.alertCodes(), ['casino-request']);
  // Nothing moves until the phone signed: not by the button and not by the worker.
  await assert.rejects(f.send(asked.id), refused(409, /Подписи пока нет/));
  await f.step();
  assert.equal(await f.usdc(DESTINATION), 0n);
  f.sign(asked.safeHash);
  const sent = await f.send(asked.id);
  assert.equal(sent.state, 'sending');
  assert.equal(f.node.pool.size, 1);
  // Pressed again meanwhile: the same transfer, nothing new.
  assert.equal((await f.send(asked.id)).txHash, sent.txHash);
  assert.equal(f.node.sent.filter(hash => hash === sent.txHash).length, 1);
  await f.node.mine(); await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'mined');
  assert.equal(await f.usdc(DESTINATION), 100n * USD);
  assert.deepEqual(await f.alertCodes(), ['casino-request']);
  f.node.finalize(); await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'done');
  assert.deepEqual(await f.alertCodes(), ['casino-request', 'casino-paid']);
  const after = await f.free();
  assert.deepEqual([after.freeUnits, after.safeUnits, after.open], [String(FREE - 100n * USD), String(1900n * USD), null]);
  const { recent, total } = await f.casino.report(0n);
  assert.deepEqual([total, recent[0].id, recent[0].state, recent[0].txHash, recent[0].actorId, recent[0].reason], [1, asked.id, 'done', sent.txHash, f.actor, 'Проверка']);
  // The player's money is where it was.
  assert.equal((await f.balance()).available, 100n * USD);
});

test('more than the casino owns is refused, when asked and again before sending', async t => {
  const f = await stand(t);
  await assert.rejects(f.ask(FREE + 10_000n), refused(409, /сейчас свободно 900,00 USDC/));
  // What the players won in the games is theirs; unknown winnings refuse everything.
  await assert.rejects(f.casino.request(f.actor, { commandId: randomUUID(), network: f.network.id, address: DESTINATION, units: String(FREE), reason: '' }, 50n * USD), refused(409, /свободно 850,00 USDC/));
  assert.equal((await f.casino.report(undefined)).networks[0].freeUnits, String(FREE), 'a service without the games counts the cashier alone');
  const all = await f.ask(FREE);
  f.sign(all.safeHash);
  // A player deposits and the casino owes 20 more by the time the owner presses the button.
  await f.wallet.creditChainDeposit(f.player, randomUUID(), 'local:0x' + '2'.repeat(64) + ':0', String(20n * USD), { currency: 'usdc' }, async () => {});
  await assert.rejects(f.send(all.id), refused(409, /сейчас свободно 880,00 USDC/));
  assert.equal((await f.rowOf(all.id)).state, 'signing');
  assert.equal(f.node.pool.size, 0);
  assert.equal(casinoFree(5n, 7n, 1n), 4n);
  assert.equal(casinoFree(5n, 2n, 3n), 0n);
});

test('the withdrawals of a network stay in its own Safe: money of another network does not pay them', async t => {
  const f = await stand(t), free = async () => (await f.free()).freeUnits;
  // Another network holds 5 000 more: the casino owns far more than this Safe has.
  f.wallet.reserve = Object.assign(Object.create(f.wallet.reserve!), { wallets: async () => 5000n * USD + await f.payouts.walletUnits(f.network, f.safe) });
  assert.equal(await free(), String(1000n * USD));
  const { id } = await f.request(80n * USD);
  assert.equal(await free(), String(920n * USD));
  await assert.rejects(f.ask(920n * USD + 10_000n), refused(409, /сейчас свободно 920,00 USDC/));
  const asked = await f.ask(920n * USD);
  assert.equal(asked.state, 'signing');
  // The money of a withdrawal that ended without a transfer is free again.
  await f.payouts.cancel(f.player, id);
  assert.equal(await free(), String(1000n * USD));
});

test('a signature of a stranger, of another transfer or with a changed amount sends nothing', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash, f.stranger);
  await assert.rejects(f.send(asked.id), refused(409, /Подписи пока нет/));
  // The phone signed another amount: its signature does not fit this hash.
  const other = safeTransactionHash(f.node.chainId, f.safe, f.node.usdc, transferCall(DESTINATION, 1n * USD), BigInt(asked.safeNonce));
  f.site.signatures.set(asked.safeHash, [signHash(f.device, other)]);
  await assert.rejects(f.send(asked.id), refused(409, /Подписи пока нет/));
  assert.equal(f.node.pool.size, 0);
  // The right one beside the wrong ones is found.
  f.sign(asked.safeHash);
  assert.equal((await f.send(asked.id)).state, 'sending');
});

test('one request at a time in a network, the same command twice is one request, and a cancelled one frees the place', async t => {
  const f = await stand(t), id = randomUUID();
  const first = await f.ask(100n * USD, { commandId: id }), again = await f.ask(100n * USD, { commandId: id });
  assert.deepEqual([first.replayed, again.replayed, again.safeHash], [false, true, first.safeHash]);
  await assert.rejects(f.ask(50n * USD, { commandId: id }), refused(409, /уже использован с другими/));
  await assert.rejects(f.ask(), refused(409, /уже есть незаконченный/));
  const both = await Promise.allSettled([f.cancel(id), f.cancel(id)]);
  assert.ok(both.every(r => r.status === 'fulfilled' && r.value.state === 'cancelled'));
  await assert.rejects(f.casino.send({ id: randomUUID() }, 0n, f.actor), refused(404, /нет/));
  const raced = await Promise.allSettled([f.ask(), f.ask()]);
  assert.deepEqual(raced.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  const open = raced.find(r => r.status === 'fulfilled')!.value;
  f.sign(open.safeHash);
  // Two tabs press the button: one transfer.
  const second = f.make();
  f.later();
  const sent = await Promise.allSettled([f.casino.send({ id: open.id }, 0n, f.actor), second.send({ id: open.id }, 0n, f.actor)]);
  assert.ok(sent.every(r => r.status === 'fulfilled' && r.value.state === 'sending'));
  assert.equal(f.node.pool.size, 1);
  await assert.rejects(f.cancel(open.id), refused(409, /уже отправлен/));
  // A cancelled request is never sent, although its signature is there.
  f.sign(first.safeHash);
  assert.equal((await f.send(id)).state, 'cancelled');
  assert.equal(f.node.pool.size, 1);
});

test('addresses of the cashier itself, wrong addresses and wrong amounts are refused', async t => {
  const f = await stand(t);
  for (const address of [f.safe, f.module, f.payer, f.node.usdc, f.node.factory, f.spare.address]) {
    await assert.rejects(f.ask(100n * USD, { address }), refused(400, /адрес самой кассы/), address);
  }
  await assert.rejects(f.ask(100n * USD, { address: '0x' + checksumAddress(DESTINATION).slice(2).replace(/[A-F]/, c => c.toLowerCase()) }), refused(400, /контрольная сумма/));
  await assert.rejects(f.ask(100n * USD, { address: '0x1234' }), refused(400, /40 символов/));
  await assert.rejects(f.ask(1n), refused(400, /до цента/));
  await assert.rejects(f.ask(0n), refused(400, /Укажи сумму/));
  await assert.rejects(f.ask(100n * USD, { network: 'other' }), refused(404, /сейчас не вывести/));
  await assert.rejects(f.ask(100n * USD, { more: 1 }), refused(400, /Укажи сумму/));
  assert.deepEqual(await f.alertCodes(), []);
});

test('«Execute» pressed on the phone: the transfer that already went through is found and never repeated', async t => {
  const f = await stand(t), asked = await f.ask();
  assert.ok(await f.exec(f.node.usdc, transferCall(DESTINATION, 100n * USD)));
  // The site does not know yet: nothing is claimed and nothing is sent.
  await assert.rejects(f.send(asked.id), refused(409, /уже выполнена, но этот ли перевод, пока не видно/));
  const hash = f.node.sent.at(-1)!;
  // A transaction that did something else is not taken for this one.
  assert.ok(await f.exec(f.node.usdc, transferCall(DESTINATION, 1n * USD)));
  f.site.executed.set(asked.safeHash, f.node.sent.at(-1)!);
  await assert.rejects(f.send(asked.id), refused(409, /пока не видно/));
  f.site.executed.set(asked.safeHash, hash);
  const seen = await f.send(asked.id);
  assert.deepEqual([seen.state, seen.txHash], ['mined', hash]);
  await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'done');
  assert.equal(await f.usdc(DESTINATION), 101n * USD);
  assert.equal(f.node.pool.size, 0);
});

test('another operation of the Safe took the number: the request cannot be sent, a new one can', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  assert.ok(await f.exec(f.node.usdc, transferCall(f.stranger.address, 1n * USD)));
  await assert.rejects(f.send(asked.id), refused(409, /уже выполнена/));
  assert.equal((await f.cancel(asked.id)).state, 'cancelled');
  const next = await f.ask();
  assert.equal(next.safeNonce, asked.safeNonce + 1);
  f.sign(next.safeHash);
  assert.equal((await f.send(next.id)).state, 'sending');
});

test('a lost answer, a restart and a dropped transaction: the same bytes go out again, once in the network', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  f.lose.replies = 2;
  const sent = await f.send(asked.id);
  assert.equal(sent.state, 'sending');
  // The nodes forgot it, and the service starts anew.
  f.node.pool.clear(); f.node.seen.delete(sent.txHash!);
  f.casino = f.make(); await f.step();
  assert.equal([...f.node.pool.values()][0]?.hash, sent.txHash);
  await f.node.mine(); await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'mined');
  // The block is replaced before it is final: the transfer is sent again.
  await f.node.reorg(); await f.step(); await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'sending');
  await f.node.mine(); f.node.finalize(); await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'done');
  assert.equal(await f.usdc(DESTINATION), 100n * USD);
});

test('a transfer the network refused, or that can never get into a block, returns to the owner and can be sent again', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  const first = await f.send(asked.id);
  // The Safe is emptied between the check and the block: the transfer fails there.
  const held = await f.usdc(f.safe);
  await f.node.mine([{ to: f.node.usdc, from: f.safe, data: transferCall(f.stranger.address, held) }]);
  await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'sending', 'a failure that is not final yet changes nothing');
  f.node.finalize(); await f.step();
  const back = await f.rowOf(asked.id);
  assert.deepEqual([back.state, back.note, back.failed_hash, back.tx_raw], ['signing', 'reverted', first.txHash, null]);
  await f.mint(held);
  const second = await f.send(asked.id);
  assert.notEqual(second.txHash, first.txHash);
  // Another transaction of the sending key took its number.
  f.node.pool.clear(); f.node.seen.delete(second.txHash!);
  await f.node.mine();
  assert.ok(await sendRaw(f.node, f.spare, f.stranger.address, '0x'));
  await f.step();
  const lost = await f.rowOf(asked.id);
  assert.deepEqual([lost.state, lost.note], ['signing', 'lost']);
  await f.send(asked.id); await f.node.mine(); f.node.finalize(); await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'done');
  assert.equal(await f.usdc(DESTINATION), 100n * USD);
});

test('money on its way out cannot be credited to a player as well', async t => {
  const f = await stand(t), asked = await f.ask(800n * USD);
  process.env.FINANCE_ADMIN_ACCOUNT_IDS = f.actor;
  t.after(() => { delete process.env.FINANCE_ADMIN_ACCOUNT_IDS; });
  f.sign(asked.safeHash);
  await f.send(asked.id);
  // 2 000 in the Safe less 800 on the way less 100 of the player: 1 100 are the casino's.
  await assert.rejects(f.wallet.adminAdjust({ id: randomUUID(), actorId: f.actor, playerId: f.player, deltaUnits: String(1101n * USD), reason: 'Проверка' }, undefined, 0n), refused(409, /свободно 1.100,00/));
  await f.node.mine(); f.node.finalize(); await f.step();
  // Seen in a block just now: a balance read right before may still show it, so for a moment less is free, never more.
  await assert.rejects(f.wallet.adminAdjust({ id: randomUUID(), actorId: f.actor, playerId: f.player, deltaUnits: String(1100n * USD), reason: 'Проверка' }, undefined, 0n), refused(409, /свободно 300,00/));
  f.later(21_000);
  await assert.rejects(f.wallet.adminAdjust({ id: randomUUID(), actorId: f.actor, playerId: f.player, deltaUnits: String(1101n * USD), reason: 'Проверка' }, undefined, 0n), refused(409, /свободно 1.100,00/));
});

test('what is missing is said plainly: no key, a halted network, no fee money, a silent site, a hurried hand', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  f.later();
  const none = f.make(null);
  assert.equal((await none.report(0n)).networks[0].block, 'key');
  await assert.rejects(none.send({ id: asked.id }, 0n, f.actor), refused(409, /нет ключа/));
  f.site.silent = 'busy';
  await assert.rejects(f.send(asked.id), refused(409, /просит подождать/));
  f.site.silent = 'down';
  await assert.rejects(f.send(asked.id), refused(409, /не ответил/));
  f.site.silent = null;
  await assert.rejects(f.casino.send({ id: asked.id }, 0n, f.actor), refused(429, /Подожди/));
  await f.db.prepare("INSERT INTO chain_networks(network,halted_reason,halted_at,halt_seq,updated_at) VALUES (?,'reorg',1,1,1)").run(f.network.id);
  assert.equal((await f.free()).block, 'halted');
  await assert.rejects(f.send(asked.id), refused(409, /Сеть остановлена/));
  await f.db.prepare('DELETE FROM chain_networks WHERE network=?').run(f.network.id);
  const poor = testKey(), hungry = f.make(poor);
  f.later();
  await assert.rejects(hungry.send({ id: asked.id }, 0n, f.actor), refused(409, /не хватает ETH/));
  const { sender } = (await hungry.report(0n)).networks[0];
  assert.ok(BigInt(sender!.wei!) < BigInt(sender!.needWei!));
  f.node.baseFee = 2_000_000_000n;
  await assert.rejects(f.send(asked.id), refused(409, /выше предела/));
  assert.equal(f.node.pool.size, 0);
  assert.throws(() => f.make({ ...f.spare, address: f.safe }), /key of its own/);
});

test('providers that differ or fall silent send nothing and claim nothing', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  const broken = { nonce: false, down: false };
  f.nodes.answer = async ({ role, method, args, real }) => {
    if (role === 'primary' || method !== 'call') return real();
    if (broken.down) throw new Error('fetch failed');
    return broken.nonce && args[1] === selector('nonce()') ? '0x' + pad(77n) : real();
  };
  broken.nonce = true;
  await assert.rejects(f.send(asked.id), refused(409, /по-разному/));
  broken.nonce = false; broken.down = true;
  await assert.rejects(f.send(asked.id), refused(409, /Сеть сейчас не отвечает/));
  const { block, freeUnits } = await f.free();
  assert.deepEqual([block, freeUnits], ['silent', null]);
  assert.equal(f.node.pool.size, 0);
  assert.equal((await f.rowOf(asked.id)).state, 'signing');
});

test('«Execute» overtook the transfer of the server: nobody says that the money stayed, and it is found instead of sent again', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  const sent = await f.send(asked.id);
  const outside = await f.execute(asked.safeHash);
  assert.equal(await f.usdc(DESTINATION), 100n * USD);
  await f.node.mine(); f.node.finalize(); await f.step();
  const back = await f.rowOf(asked.id);
  assert.deepEqual([back.state, back.note, back.failed_hash], ['signing', 'used', sent.txHash]);
  // The site has not seen it yet: the owner may cancel, and hears that the number is used.
  await assert.rejects(f.send(asked.id), refused(409, /уже выполнена/));
  f.site.silent = 'down';
  await assert.rejects(f.cancel(asked.id), refused(409, /не ответил/), 'cancelled blindly it would be asked for again');
  f.site.silent = null;
  f.site.executed.set(asked.safeHash, outside);
  // «Отменить» finds the transfer as well as the other button does.
  assert.equal((await f.cancel(asked.id)).state, 'mined');
  await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'done');
  assert.equal(await f.usdc(DESTINATION), 100n * USD);
  assert.deepEqual(await f.alertCodes(), ['casino-request', 'casino-paid']);
});

test('a request cancelled after another operation took its number says so, one cancelled before does not', async t => {
  const f = await stand(t), first = await f.ask();
  const early = await f.cancel(first.id);
  assert.deepEqual([early.state, early.note], ['cancelled', null]);
  assert.equal((await f.rowOf(first.id)).cancelled_by, f.actor);
  const second = await f.ask();
  assert.ok(await f.exec(f.node.usdc, transferCall(f.stranger.address, 1n * USD)));
  const late = await f.cancel(second.id);
  assert.deepEqual([late.state, late.note], ['cancelled', 'used']);
  assert.deepEqual(await f.alertCodes(), ['casino-request', 'casino-cancelled', 'casino-request', 'casino-cancelled']);
});

test('a transfer stuck behind the price while «Execute» went through returns to the owner, who finds it', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  const sent = await f.send(asked.id);
  f.node.baseFee = 2_000_000_000n;
  await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'sending', 'the Safe is still at the number of the request');
  const outside = await f.execute(asked.safeHash);
  assert.equal([...f.node.pool.values()][0].hash, sent.txHash, 'ours is still waiting');
  // One provider has not seen the block: nothing is concluded.
  f.nodes.answer = async ({ role, method, args, real }) => role === 'secondary' && method === 'call' && args[1] === selector('nonce()') ? '0x' + pad(BigInt(asked.safeNonce)) : real();
  await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'sending');
  f.nodes.answer = ({ real }) => real();
  await f.step();
  const back = await f.rowOf(asked.id);
  assert.deepEqual([back.state, back.note, back.failed_hash], ['signing', 'used', sent.txHash]);
  f.site.executed.set(asked.safeHash, outside);
  assert.equal((await f.send(asked.id)).state, 'mined');
  await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'done');
  assert.equal(await f.usdc(DESTINATION), 100n * USD);
});

test('our own transfer taken for a lost one is found again by its hash', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  const sent = await f.send(asked.id);
  await f.node.mine();
  // Nodes that know the block and not yet its receipts.
  f.nodes.answer = async ({ method, real }) => method === 'receipt' ? null : real();
  await f.step();
  assert.deepEqual([(await f.rowOf(asked.id)).state, (await f.rowOf(asked.id)).note], ['signing', 'used']);
  f.nodes.answer = ({ real }) => real();
  const seen = await f.send(asked.id);
  assert.deepEqual([seen.state, seen.txHash], ['mined', sent.txHash]);
});

test('a transfer nobody confirms is looked for less often, the owner hears of it once, and it still ends well', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  await f.send(asked.id);
  await f.node.mine(); f.node.finalize();
  f.nodes.answer = async ({ role, method, real }) => role === 'secondary' && method === 'receipt' ? null : real();
  const minute = async () => { f.nodes.requests = 0; for (let i = 0; i < 12; i++) { f.later(5_000); await f.casino.step(); } return f.nodes.requests; };
  const first = await minute();
  assert.equal((await f.free()).open!.late, undefined);
  for (let i = 0; i < 10; i++) await minute();
  const later = await minute();
  assert.ok(later * 4 <= first, `${first} requests in the first minute, ${later} now`);
  assert.equal((await f.rowOf(asked.id)).state, 'sending');
  assert.equal((await f.free()).open!.late, true);
  assert.deepEqual(await f.alertCodes(), ['casino-request', 'casino-slow']);
  await assert.rejects(f.cancel(asked.id), refused(409, /уже отправлен/));
  f.nodes.answer = ({ real }) => real();
  await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'done');
  // An open tab reads the network once in 15 seconds, however often the players win meanwhile.
  f.nodes.requests = 0;
  await f.free(); const once = f.nodes.requests;
  for (let i = 1; i <= 10; i++) await f.casino.report(BigInt(i));
  assert.equal(f.nodes.requests, once);
  assert.equal((await f.casino.report(10n * USD)).networks[0].freeUnits, String(FREE - 110n * USD), 'and still counts what they won just now');
});

test('the sending key is changed or taken away while a transfer is on its way: only its own key decides that it is lost', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  const sent = await f.send(asked.id), pool = [...f.node.pool];
  assert.equal((await f.rowOf(asked.id)).tx_from, f.spare.address);
  // The next key has used numbers of its own.
  f.node.pool.clear();
  assert.ok(await sendRaw(f.node, f.stranger, f.device.address, '0x'));
  for (const [key, value] of pool) f.node.pool.set(key, value);
  f.casino = f.make(f.stranger); await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'sending');
  // Without any key a transfer whose number is really gone still returns to the owner, but only when that is final.
  f.node.pool.clear(); f.node.seen.delete(sent.txHash!);
  f.casino = f.make(null);
  await f.node.mine([{ to: f.device.address, from: f.spare.address, data: '0x' }]);
  const taken = (final: boolean) => async ({ method, args, real }: Rpc) => method !== 'nonce' ? real() : args[1] !== 'finalized' || final ? 1_000_000n : 0n;
  f.nodes.answer = taken(false); await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'sending', 'taken in a block that may still go away');
  f.nodes.answer = taken(true); await f.step();
  assert.deepEqual([(await f.rowOf(asked.id)).state, (await f.rowOf(asked.id)).note], ['signing', 'lost']);
});

test('the same command twice at once is one request, a second press during a slow first one sees its transfer', async t => {
  const f = await stand(t), id = randomUUID();
  const twice = await Promise.all([f.ask(500n * USD, { commandId: id }), f.ask(500n * USD, { commandId: id })]);
  assert.deepEqual([twice.map(r => r.id), twice.map(r => r.replayed).sort()], [[id, id], [false, true]]);
  f.sign(twice[0].safeHash);
  // The second press has checked everything and counts the money while the first one sends.
  const second = f.make(f.spare, f.slowly(() => f.send(id)));
  f.later();
  const seen = await second.send({ id }, 0n, f.actor);
  assert.deepEqual([seen.state, seen.txHash], ['sending', (await f.rowOf(id)).tx_hash]);
  assert.equal(f.node.pool.size, 1);
  assert.equal((await f.rowOf(id)).sent_by, f.actor);
});

test('a node that hangs does not hold the tab: the network is said to be silent, and answers again later', async t => {
  const f = await stand(t);
  let hang = true;
  f.nodes.answer = rpc => hang && rpc.role === 'primary' ? new Promise(() => {}) : rpc.real();
  f.payouts.answerMs = 50;
  const silent = await f.free();
  assert.deepEqual([silent.block, silent.freeUnits, silent.sender], ['silent', null, { address: checksumAddress(f.spare.address), wei: null, needWei: null }]);
  hang = false; f.payouts.answerMs = 8_000;
  const back = await f.free();
  assert.deepEqual([back.block, back.freeUnits], [null, String(FREE)]);
  assert.ok(BigInt(back.sender!.wei!) > 0n);
});

test('cancelled while the signature is checked: nothing is sent', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  const slow = f.make(f.spare, f.slowly(() => f.cancel(asked.id)));
  f.later();
  assert.equal((await slow.send({ id: asked.id }, 0n, f.actor)).state, 'cancelled');
  assert.equal(f.node.pool.size, 0);
});

test('counting that lasts too long is refused: the players may have won meanwhile', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  const slow = f.make(f.spare, f.slowly(async () => { f.later(21_000); }));
  f.later();
  await assert.rejects(slow.send({ id: asked.id }, 0n, f.actor), refused(409, /слишком долго/));
  await f.cancel(asked.id);
  await assert.rejects(slow.request(f.actor, { commandId: randomUUID(), network: f.network.id, address: DESTINATION, units: String(USD), reason: '' }, 0n), refused(409, /слишком долго/));
  assert.equal(f.node.pool.size, 0);
});

test('the settings name another Safe: a request made for the old one is not sent, a transfer in a block ends as it is', async t => {
  const f = await stand(t), asked = await f.ask(), payout = f.network.payout!, old = payout.treasury;
  f.sign(asked.safeHash);
  payout.treasury = '0x' + '9'.repeat(40);
  await assert.rejects(f.send(asked.id), refused(409, /Настройки сети изменились/));
  payout.treasury = old;
  await f.send(asked.id); await f.node.mine(); await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'mined');
  payout.treasury = '0x' + '9'.repeat(40);
  f.node.finalize(); await f.step();
  payout.treasury = old;
  assert.deepEqual([(await f.rowOf(asked.id)).state, (await f.rowOf(asked.id)).note], ['done', null]);
});

test('the key that sends is nobody else: not the key of the payouts and not an owner of the Safe', async t => {
  const f = await stand(t), asked = await f.ask();
  assert.throws(() => f.make({ ...f.spare, address: f.payer }), /key of its own/);
  f.sign(asked.safeHash);
  f.later();
  await assert.rejects(f.make(f.device).send({ id: asked.id }, 0n, f.actor), refused(409, /ключом владельца Safe/));
  assert.equal(f.node.pool.size, 0);
});

test('every answer that decides comes from both providers', async t => {
  const f = await stand(t), secondary = (method: string, data: (args: unknown[]) => boolean, value: unknown) => async (rpc: Rpc) =>
    rpc.role === 'secondary' && rpc.method === method && data(rpc.args) ? value : rpc.real();
  // The Safe itself counts another hash than this service.
  f.nodes.answer = async ({ method, args, real }) => method === 'call' && String(args[1]).length > 600 ? '0x' + pad(5n) : real();
  await assert.rejects(f.ask(), refused(409, /Хеш операции не совпал/));
  assert.equal((await f.db.prepare('SELECT count(*) AS n FROM chain_casino_withdrawals').get())!.n, 0);
  f.nodes.answer = ({ real }) => real();
  const asked = await f.ask();
  f.sign(asked.safeHash);
  // The trial of the transfer: the second provider says that the Safe would not make it.
  f.nodes.answer = secondary('call', args => args[2] === f.spare.address, '0x' + pad(0n));
  await assert.rejects(f.send(asked.id), refused(409, /Safe не принимает/));
  // The number of the next transaction of the key.
  f.nodes.answer = secondary('nonce', () => true, 7n);
  await assert.rejects(f.send(asked.id), refused(409, /Прошлая отправка с этого ключа/));
  assert.equal(f.node.pool.size, 0);
  // The block of a transfer carried out from outside.
  f.site.executed.set(asked.safeHash, await f.execute(asked.safeHash));
  f.nodes.answer = secondary('receipt', () => true, null);
  await assert.rejects(f.send(asked.id), refused(409, /пока не видно/));
  f.nodes.answer = ({ real }) => real();
  assert.equal((await f.send(asked.id)).state, 'mined');
});

test('money of the players is in the games and what they won there is not known: nothing is asked and nothing is sent', async t => {
  const f = await stand(t), asked = await f.ask();
  f.sign(asked.safeHash);
  await f.db.prepare(`INSERT INTO crypto_ledger(account_id,operation_id,entry_key,available_delta,reserved_delta,counterparty_delta,balance_units,reserved_units,created_at)
    VALUES (?,?,?,?,0,?,?,0,1)`).run(f.player, randomUUID(), 'to-games:' + randomUUID(), String(-40n * USD), String(40n * USD), String(60n * USD));
  f.later();
  await assert.rejects(f.casino.send({ id: asked.id }, undefined, f.actor), refused(409, /Выигрыши игроков в играх сейчас не проверить/));
  const { block, freeUnits } = (await f.casino.report(undefined)).networks[0];
  assert.deepEqual([block, freeUnits], ['games', null]);
  assert.equal(f.node.pool.size, 0);
});

test('the payment service answers only the owner, by the signed admin route, with exactly the fields it knows', async t => {
  const f = await stand(t), secret = 'a'.repeat(64), previous = process.env.FINANCE_ADMIN_ACCOUNT_IDS;
  process.env.FINANCE_ADMIN_ACCOUNT_IDS = f.actor;
  t.after(() => { if (previous === undefined) delete process.env.FINANCE_ADMIN_ACCOUNT_IDS; else process.env.FINANCE_ADMIN_ACCOUNT_IDS = previous; });
  const serve = (casino?: ChainCasino) => {
    const server = createPaymentApp(f.wallet, secret, f.store, undefined, f.payouts, undefined, casino).listen(0, '127.0.0.1');
    t.after(() => { server.closeAllConnections(); return new Promise<void>(done => server.close(() => done())); });
    return async (action: string, value: unknown, actorId = f.actor, signed = true) => {
      if (!server.listening) await new Promise(done => server.once('listening', done));
      const path = '/internal/admin/' + action, body = JSON.stringify({ actorId, value }), at = String(Date.now());
      const response = await fetch('http://127.0.0.1:' + (server.address() as AddressInfo).port + path, { method: 'POST', body, headers: { 'Content-Type': 'application/json',
        'X-Royal-Payments-Timestamp': at, 'X-Royal-Payments-Signature': serviceSignature(signed ? secret : 'b'.repeat(64), 'request', at, 'POST', path, body) } });
      return { status: response.status, body: await response.json().catch(() => null) as any };
    };
  };
  const ask = serve(f.casino), bare = serve();
  assert.equal((await ask('chain-casino', {}, f.actor, false)).status, 401);
  assert.equal((await ask('chain-casino', {}, f.player)).status, 403);
  assert.equal((await bare('chain-casino', {})).status, 503);
  assert.equal((await ask('chain-casino', { gamesWonUnits: '50000000' })).body.networks[0].freeUnits, String(850n * USD), 'what the games know arrives');
  for (const value of [{ x: 1 }, [], null, { gamesWonUnits: 5 }]) assert.equal((await ask('chain-casino', value)).status, 400, JSON.stringify(value));
  const command = { commandId: randomUUID(), network: f.network.id, address: DESTINATION, units: String(20n * USD), reason: '' };
  assert.equal((await ask('chain-casino-request', command, f.player)).status, 403);
  const asked = await ask('chain-casino-request', { ...command, gamesWonUnits: '0' });
  assert.deepEqual([asked.status, asked.body.state, asked.body.replayed], [200, 'signing', false]);
  assert.equal((await ask('chain-casino-send', { id: command.commandId, address: DESTINATION })).status, 400, 'the address of a request never changes');
  f.sign(asked.body.safeHash); f.later();
  assert.equal((await ask('chain-casino-send', { id: command.commandId }, f.player)).status, 403);
  assert.equal((await ask('chain-casino-send', { id: command.commandId, gamesWonUnits: '0' })).body.state, 'sending');
  assert.equal((await ask('chain-casino-cancel', { id: command.commandId })).status, 409);
});

test('the sending key comes from a closed file only', async t => {
  const f = await stand(t), directory = mkdtempSync(join(tmpdir(), 'royal-casino-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'sender.key'), secret = Buffer.from(f.spareSecret).toString('hex');
  assert.equal((await createChainCasino(f.store, f.wallet, f.payouts, {}).report(0n)).networks[0].sender, null);
  assert.throws(() => createChainCasino(f.store, f.wallet, f.payouts, { CHAIN_GATEWAY_SAFE_SENDER_KEY: secret }), /Use CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE/);
  assert.throws(() => createChainCasino(f.store, f.wallet, f.payouts, { CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE: file }), /CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE not found/);
  writeFileSync(file, secret + '\n', { mode: 0o644 });
  assert.throws(() => createChainCasino(f.store, f.wallet, f.payouts, { CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE: file }), /readable by the service only/);
  rmSync(file); writeFileSync(file, secret + '\n', { mode: 0o400 });
  const signer = loadSafeSenderKey(file);
  assert.equal(signer.address, f.spare.address);
  assert.ok(!JSON.stringify(signer).includes(secret) && !String(signer).includes(secret));
  assert.equal((await createChainCasino(f.store, f.wallet, f.payouts, { CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE: file }).report(0n)).networks[0].sender!.address, checksumAddress(f.spare.address));
});

test('Base itself: nothing is asked or sent while payouts there are closed by the switch', async t => {
  const f = await stand(t, { base: { open: false } });
  assert.equal((await f.free()).block, 'closed');
  assert.equal((await f.free()).test, undefined);
  await assert.rejects(f.ask(), refused(409, /недоступен/));
  // Asked while the switch was open, closed before the phone signed.
  Object.assign(f.config, { mainnetPayouts: true });
  const asked = await f.ask();
  Object.assign(f.config, { mainnetPayouts: false });
  f.sign(asked.safeHash);
  await assert.rejects(f.send(asked.id), refused(409, /недоступен/));
  assert.equal(f.node.pool.size, 0);
});

for (const id of ['bnb', 'polygon'] as const) test(`${id}: the owner takes the casino money in the real USDT, named with its coin and its fee coin`, async t => {
  const f = await stand(t, { usdt: id }), unit = 10n ** BigInt(f.network.tokens[0].decimals), native = id === 'bnb' ? 'BNB' : 'POL';
  const before = await f.free();
  assert.deepEqual([before.token, before.native, before.freeUnits, before.safeUnits, before.reserveUnits, before.block, before.test], ['USDT', native, String(FREE), String(2000n * USD), String(1000n * USD), null, undefined]);
  await assert.rejects(f.ask(FREE + 10_000n), refused(409, /сейчас свободно 900,00 USDT/));
  const asked = await f.ask(100_500_000n), call = transferCall(DESTINATION, 1005n * unit / 10n);
  assert.deepEqual([asked.token, asked.safeHash], ['USDT', safeTransactionHash(f.node.chainId, f.safe, f.node.usdc, call, BigInt(asked.safeNonce))]);
  const file = asked.file as { chainId: string; meta: { description: string }; transactions: { to: string; data: string }[] };
  assert.deepEqual([file.chainId, file.transactions[0].to.toLowerCase(), file.transactions[0].data], [String(f.node.chainId), f.node.usdc, call]);
  assert.match(file.meta.description, /^100,50 USDT на 0x/);
  f.sign(asked.safeHash);
  assert.equal((await f.send(asked.id)).state, 'sending');
  await f.node.mine(); f.node.finalize(); await f.step(); await f.step();
  assert.equal((await f.rowOf(asked.id)).state, 'done');
  assert.equal(await f.usdc(DESTINATION), 1005n * unit / 10n);
  assert.deepEqual((await f.db.prepare("SELECT params FROM chain_alerts WHERE code LIKE 'casino%' ORDER BY id").all()).map(r => JSON.parse(String(r.params)).token), ['USDT', 'USDT']);
  // The fee is paid in the coin of the network, and the refusal names it.
  await f.node.evm.stateManager.modifyAccountFields(A(f.spare.address), { balance: 1n });
  const next = await f.ask(10n * USD);
  f.sign(next.safeHash);
  await assert.rejects(f.send(next.id), refused(409, new RegExp(`не хватает ${native} на комиссию`)));
});

test('the site of Safe is known for every production network that has one, and Polygon has two names there', () => {
  const names = SAFE_NETWORKS.map(id => [id, safeSite({ id } as never)?.prefix]);
  assert.deepEqual(names, [['base', 'base'], ['ethereum', 'eth'], ['optimism', 'oeth'], ['bnb', 'bnb'], ['polygon', 'matic'], ['arbitrum', 'arb1'], ['avalanche', 'avax']]);
  assert.deepEqual([safeSite({ id: 'base-sepolia' } as never)?.prefix, safeSite({ id: 'polygon-amoy' } as never)], ['basesep', null]);
});
