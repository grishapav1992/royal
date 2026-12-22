import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChainCasino, type SafeSite } from '../../server/chain-gateway/casino';
import { ChainReserve } from '../../server/chain-gateway/reserve';
import { checksumAddress } from '../../server/chain-gateway/address';
import { CryptoError } from '../../server/crypto/config';
import { SafeServiceSilent, safeTransactionHash } from '../../server/chain-gateway/safe-owner';
import { loadSafeSenderKey } from '../../server/chain-gateway/signer';
import { createChainCasino } from '../../server/payments/runtime';
import { createPaymentApp } from '../../server/payments/app';
import { serviceSignature } from '../../server/payments/protocol';
import { transferCall } from '../../server/chain-gateway/transaction';
import { casinoFree } from '../../src/shared/chainCasino';
import { pad, selector } from '../../scripts/crypto-gateway/safe-abi';
import { safePayments } from './safe-payments';
import { signHash } from './launch-fixture';
import { DESTINATION, testKey, USD } from './safe-fixture';

// «Деньги казино» on a real Safe 1.5.0 with the payout module, in a local network. The Safe holds 2 000 USDC, the player's balance is 100 and the
// module always leaves 1 000 in the Safe: 900 are free.
const FREE = 900n * USD;
const refused = (status: number, text: RegExp) => (error: unknown) => error instanceof CryptoError && error.status === status && text.test(error.message);

async function stand(t: TestContext, options: Parameters<typeof safePayments>[2] = {}) {
  const f = await safePayments(undefined, undefined, options);
  t.after(f.close);
  let extra = 0;
  const now = () => f.clock() + extra, lines: string[] = [];
  f.wallet.reserve = new ChainReserve(f.db, f.config, (network, wallet) => f.payouts.walletUnits(network, wallet), false, now);
  /** What the services of Safe know: signatures by hash, the transaction that carried a hash out, and whether they answer. */
  const site = { signatures: new Map<string, string[]>(), executed: new Map<string, string>(), silent: null as null | 'busy' | 'down', looks: 0 };
  const look: SafeSite['look'] = async hash => {
    site.looks++;
    if (site.silent) throw new SafeServiceSilent(site.silent === 'busy');
    return { signatures: site.signatures.get(hash) ?? [], executed: site.executed.get(hash) ?? null };
  };
  const make = (signer: typeof f.spare | null = f.spare) => new ChainCasino(f.store, f.wallet, f.payouts, signer, () => ({ prefix: 'local', look }), now, line => lines.push(line));
  const api = { ...f, site, make, lines, casino: make(), actor: randomUUID(),
    later(ms = 5_000) { extra += ms; },
    ask: (units: bigint = 100n * USD, change: Record<string, unknown> = {}) => api.casino.request(api.actor, { commandId: randomUUID(), network: f.network.id, address: checksumAddress(DESTINATION),
      units: String(units), reason: 'Проверка', ...change }, 0n),
    sign(hash: string, key = f.device) { site.signatures.set(hash, [...site.signatures.get(hash) ?? [], signHash(key, hash)]); },
    send(id: string, won: bigint | undefined = 0n) { api.later(); return api.casino.send({ id }, won); },
    usdc: (address: string) => f.view(selector('balanceOf(address)') + pad(address), f.node.usdc),
    free: async () => { api.later(60_000); return (await api.casino.report(0n)).networks[0]; },
    rowOf: async (id: string) => (await f.db.prepare('SELECT * FROM chain_casino_withdrawals WHERE id=?').get(id))!,
    alertCodes: async () => (await f.db.prepare('SELECT code FROM chain_alerts ORDER BY id').all()).map(r => String(r.code)).filter(code => code.startsWith('casino')),
    async step() { api.later(61_000); await api.casino.step(); },
  };
  return api;
}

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
  const both = await Promise.allSettled([f.casino.cancel({ id }), f.casino.cancel({ id })]);
  assert.ok(both.every(r => r.status === 'fulfilled' && r.value.state === 'cancelled'));
  await assert.rejects(f.casino.send({ id: randomUUID() }, 0n), refused(404, /нет/));
  const raced = await Promise.allSettled([f.ask(), f.ask()]);
  assert.deepEqual(raced.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  const open = raced.find(r => r.status === 'fulfilled')!.value;
  f.sign(open.safeHash);
  // Two tabs press the button: one transfer.
  const second = f.make();
  f.later();
  const sent = await Promise.allSettled([f.casino.send({ id: open.id }, 0n), second.send({ id: open.id }, 0n)]);
  assert.ok(sent.every(r => r.status === 'fulfilled' && r.value.state === 'sending'));
  assert.equal(f.node.pool.size, 1);
  await assert.rejects(f.casino.cancel({ id: open.id }), refused(409, /уже отправлен/));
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
  await assert.rejects(f.ask(100n * USD, { network: 'other' }), refused(404, /не в Safe/));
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
  assert.equal((await f.casino.cancel({ id: asked.id })).state, 'cancelled');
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
  const { send: raw } = await import('./safe-fixture');
  assert.ok(await raw(f.node, f.spare, f.stranger.address, '0x'));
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
  await assert.rejects(none.send({ id: asked.id }, 0n), refused(409, /нет ключа/));
  f.site.silent = 'busy';
  await assert.rejects(f.send(asked.id), refused(409, /просит подождать/));
  f.site.silent = 'down';
  await assert.rejects(f.send(asked.id), refused(409, /не ответил/));
  f.site.silent = null;
  await assert.rejects(f.casino.send({ id: asked.id }, 0n), refused(429, /Подожди/));
  await f.db.prepare("INSERT INTO chain_networks(network,halted_reason,halted_at,halt_seq,updated_at) VALUES (?,'reorg',1,1,1)").run(f.network.id);
  assert.equal((await f.free()).block, 'halted');
  await assert.rejects(f.send(asked.id), refused(409, /Сеть остановлена/));
  await f.db.prepare('DELETE FROM chain_networks WHERE network=?').run(f.network.id);
  const poor = testKey(), hungry = f.make(poor);
  f.later();
  await assert.rejects(hungry.send({ id: asked.id }, 0n), refused(409, /не хватает ETH/));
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
  const real = f.payouts.rpc.bind(f.payouts), broken = { nonce: false, down: false };
  const rpc: typeof f.payouts.rpc = network => {
    const clients = real(network);
    return { primary: clients.primary, secondary: new Proxy(clients.secondary, { get(target, key) {
      if (key === 'call') return async (to: string, data: string, from?: string) => {
        if (broken.down) throw new Error('fetch failed');
        return broken.nonce && data === selector('nonce()') ? '0x' + pad(77n) : target.call(to, data, from);
      };
      const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
    } }) };
  };
  const payouts = new Proxy(f.payouts, { get(target, key) { if (key === 'rpc') return rpc; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } });
  f.casino = new ChainCasino(f.store, f.wallet, payouts, f.spare, () => ({ prefix: 'local', look: async () => ({ signatures: [signHash(f.device, asked.safeHash)], executed: null }) }), () => f.clock() + 1e9 + Math.random() * 1e9, () => {});
  broken.nonce = true;
  await assert.rejects(f.send(asked.id), refused(409, /по-разному/));
  broken.nonce = false; broken.down = true;
  await assert.rejects(f.send(asked.id), refused(409, /Сеть сейчас не отвечает/));
  const { block, freeUnits } = (await f.casino.report(0n)).networks[0];
  assert.deepEqual([block, freeUnits], ['silent', null]);
  assert.equal(f.node.pool.size, 0);
  assert.equal((await f.rowOf(asked.id)).state, 'signing');
});

test('the payment service answers only the owner, by the signed admin route, with exactly the fields it knows', async t => {
  const f = await stand(t), secret = 'a'.repeat(64), previous = process.env.FINANCE_ADMIN_ACCOUNT_IDS;
  process.env.FINANCE_ADMIN_ACCOUNT_IDS = f.actor;
  t.after(() => { if (previous === undefined) delete process.env.FINANCE_ADMIN_ACCOUNT_IDS; else process.env.FINANCE_ADMIN_ACCOUNT_IDS = previous; });
  const serve = (casino?: ChainCasino) => {
    const server = createPaymentApp(f.wallet, secret, undefined, f.store, undefined, f.payouts, undefined, casino).listen(0, '127.0.0.1');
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
});
