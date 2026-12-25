import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { pad, selector } from './evm-node';
import { PostgresDatabase } from '../../server/database';
import { CryptoError } from '../../server/crypto/config';
import { CryptoStore } from '../../server/crypto/store';
import { PaymentOutbox } from '../../server/payments/outbox';
import { ChainCasino } from '../../server/chain-gateway/casino';
import type { ChainGatewayConfig, ChainNetwork } from '../../server/chain-gateway/config';
import { ChainDepositStore } from '../../server/chain-gateway/deposits';
import { depositAddressOn } from '../../server/chain-gateway/family';
import { SanctionsList } from '../../server/chain-gateway/payout-checks';
import { ChainPayouts } from '../../server/chain-gateway/payouts';
import { ChainReserve } from '../../server/chain-gateway/reserve';
import type { ChainReader } from '../../server/chain-gateway/rpc';
import { SUN, tronAddress } from '../../server/chain-gateway/tron';
import { TronClient } from '../../server/chain-gateway/tron-rpc';
import { withdrawalHash, withdrawalHashCall, withdrawalTypedData, vaultWithdrawCall } from '../../server/chain-gateway/vault-owner';
import { GAS, OWNERS, PAYER, TRX, USD, VAULT_DELAY, mintCall, ownerOrder, ownerSign, tronChain, typedHash, wallet as walletOf, withdrawalDigest, type TypedData } from './tron-fixture';

// «Деньги казино» on TRON: the owner signs typed data in the cabinet, the server checks it and sends the call of the vault. The vault, the token and
// the client are the real ones on the local node. The vault holds 2 000 USDT, the player's balance is 300 and the vault always keeps 100.
const MINUTE = 60_000, HOUR = 60 * MINUTE, START = Date.UTC(2026, 11, 25, 12), URL = 'https://tron.example/KEY', FREE = 1_600n * USD;
const SENDER = walletOf('sender of the casino money'), HOME = walletOf('home of the owner').address, STRANGER = walletOf('nobody');
const refused = (status: number, text: RegExp) => (error: unknown) => error instanceof CryptoError && error.status === status && text.test(error.message);

async function stand(t: TestContext, o: { threshold?: number; senderSun?: bigint } = {}) {
  const chain = await tronChain({ start: START, funded: [[PAYER.address, 5_000n * TRX], [SENDER.address, o.senderSun ?? 1_000n * TRX]], threshold: o.threshold }), { node, usdt, vault, factory } = chain;
  const db = new PostgresDatabase(':memory:');
  t.after(async () => { await db.dropSchema().catch(() => {}); await db.close(); });
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  const outbox = new PaymentOutbox(db, 'http://127.0.0.1:9/internal/payments/events', 'b'.repeat(64)), lines: string[] = [];
  let clock = START;
  const wallet = new CryptoStore(db, outbox.ready, () => clock, change => outbox.record(change), true);
  const network: ChainNetwork = { id: 'tron-nile', name: 'TRON', chainId: node.chainId, factory, treasury: vault, blockSeconds: 3, maxBlockRange: 5000, lookbackSeconds: 3600,
    tokens: [{ symbol: 'USDT', contract: usdt, decimals: 6, currency: 'USD', blacklist: 'usdt' }], primaryRpc: URL, secondaryRpc: URL, dailyRequestBudget: { primary: 1_000_000, secondary: 1_000_000 },
    depositRisk: { mode: 'testnet-skip', holdScore: 71 }, payout: { enabled: true, treasury: vault, minUnits: USD, maxUnits: 500n * USD, playerDailyUnits: 1000n * USD, casinoDailyUnits: 2000n * USD,
      autoApproveUnits: 0n, riskReviewScore: 70, risk: 'testnet-skip', txType: 'tron', maxFeeWei: 210n * SUN, minTipWei: 0n, lowGasWei: 100n * TRX * SUN, symbol: 'TRX', safe: { module: vault, delay: VAULT_DELAY } } };
  const config: ChainGatewayConfig = { enabled: true, minDepositUnits: USD, gasPayer: GAS.address, networks: [network], playerDailyWithdrawals: 3 };
  const refuse = new Proxy({}, { get: () => () => { throw new Error('nothing is scanned here'); } }) as ChainReader;
  const lag = { primary: 0n, secondary: 0n }, lose = { count: 0 };
  const client = (role: 'primary' | 'secondary') => new TronClient(URL, { fetcher: node.fetcher(() => lag[role], () => lose.count > 0 && lose.count-- > 0) });
  const clients = { primary: client('primary'), secondary: client('secondary') };
  const store = new ChainDepositStore(wallet, config, () => ({ primary: refuse, secondary: refuse }), () => clock, line => lines.push(line));
  await store.ready;
  const payouts = new ChainPayouts(store, wallet, config, () => clients, PAYER.signer, { sanctions: new SanctionsList(undefined, () => clock), risk: null }, () => clock, line => lines.push(line));
  wallet.reserve = new ChainReserve(db, config, (net, at) => payouts.walletUnits(net, at), () => clock);
  const player = randomUUID(), actor = randomUUID();
  await db.prepare('INSERT INTO accounts VALUES (?)').run(player);
  await wallet.creditChainDeposit(player, randomUUID(), 'tron-nile:0x' + '1'.repeat(64) + ':0', String(300n * USD), { currency: 'usdt' }, async () => {});
  const f = {
    ...chain, db, wallet, network, lines, lag, lose, player, actor, payouts,
    get now() { return clock; }, advance(ms: number) { clock += ms; },
    make: (signer: typeof SENDER.signer | null = SENDER.signer) => new ChainCasino(store, wallet, payouts, signer, undefined, () => clock, line => lines.push(line)),
    casino: undefined as unknown as ChainCasino,
    block: (calls: Parameters<typeof node.mine>[0] = []) => node.mine(calls, Math.floor(clock / 1000)),
    async tick(ms = MINUTE) { clock += ms; await f.casino.step(); await f.block(); node.finalize(); },
    async drive(steps = 4, ms?: number) { for (let i = 0; i < steps; i++) await f.tick(ms); },
    ask: (units = 123_450_000n, change: Record<string, unknown> = {}) => f.casino.request(actor, { commandId: randomUUID(), network: 'tron-nile', address: tronAddress(HOME), units: String(units), reason: '', ...change }, 0n),
    /** What the wallet of the first `count` owners answers for a request, each signature by itself. */
    signs: (asked: { typedData?: unknown }, key = OWNERS[0].key) => sign(typedHash(asked.typedData as TypedData), key),
    async send(id: string, signature?: string) { clock += 5_000; return f.casino.send({ id, ...(signature ? { signature } : {}) }, 0n, actor); },
    row: async (id: string) => (await db.prepare('SELECT * FROM chain_casino_withdrawals WHERE id=?').get(id))!,
    home: async () => node.tokenBalance(usdt, HOME),
    orders: async () => BigInt((await node.simulate(PAYER.address, vault, selector('orders()'))).value),
    /** An order of the owners past the cabinet, which takes the next number. */
    order: async (data: string) => { await f.block([await ownerOrder(node, vault, vault, data, BigInt(Math.floor(clock / 1000)) + 600n, o.threshold)]); node.finalize(); },
    free: async () => { clock += 20_000; return (await f.casino.report(0n)).networks[0]; },
    codes: async () => (await db.prepare('SELECT code FROM chain_alerts ORDER BY id').all()).map(r => String(r.code)).filter(code => code.startsWith('casino')),
  };
  f.casino = f.make();
  await f.block([mintCall(usdt, vault, 2_000n * USD)]);
  node.finalize();
  return f;
}

const sign = (digest: Uint8Array, key: Uint8Array) => {
  const [v, ...rs] = secp256k1.sign(digest, key, { prehash: false, format: 'recovered' });
  return '0x' + Buffer.from([...rs, 27 + v]).toString('hex');
};

test('what the wallet of the owner signs, our digest and that of the vault are the same', async t => {
  const f = await stand(t);
  for (const units of [10_000n, 1_000_000n, 123_450_000n, 1_999_990_000n]) {
    const w = { chainId: f.node.chainId, vault: f.vault, recipient: HOME, units, number: await f.orders(), deadline: BigInt(START / 1000) + 600n };
    const hash = withdrawalHash(w), data = withdrawalTypedData(w);
    assert.equal(hash, '0x' + Buffer.from(typedHash(JSON.parse(JSON.stringify(data)))).toString('hex'));
    assert.equal(hash, '0x' + Buffer.from(withdrawalDigest(f.node.chainId, f.vault, HOME, units / USD, units % USD / 10_000n, w.number, w.deadline)).toString('hex'));
    assert.equal(hash, (await f.node.simulate(PAYER.address, f.vault, withdrawalHashCall(w))).value);
    assert.equal(data.message.recipient, tronAddress(HOME));
  }
  for (const units of [0n, -10_000n, 1n, 10_001n]) assert.throws(() => withdrawalHash({ chainId: f.node.chainId, vault: f.vault, recipient: HOME, units, number: 0n, deadline: 1n }), /Invalid vault withdrawal amount/);
});

test('the owner takes the casino money on TRON: asked, signed in the cabinet, sent by the server, final', async t => {
  const f = await stand(t), before = await f.free();
  assert.deepEqual([before.freeUnits, before.safeUnits, before.reserveUnits, before.block, before.vault, before.safeLink, before.safe, before.tokenAddress, before.native],
    [String(FREE), String(2_000n * USD), String(100n * USD), null, true, null, tronAddress(f.vault), tronAddress(f.usdt), 'TRX']);
  assert.equal(before.sender!.address, tronAddress(SENDER.address));
  assert.ok(BigInt(before.sender!.needWei!) > 20n * TRX * SUN && BigInt(before.sender!.needWei!) < 60n * TRX * SUN, before.sender!.needWei!);
  const asked = await f.ask();
  assert.deepEqual([asked.state, asked.units, asked.address, asked.safeNonce, asked.file, asked.signedBy], ['signing', '123450000', tronAddress(HOME), 0, undefined, 0]);
  assert.deepEqual((asked.typedData as TypedData).message, { recipient: tronAddress(HOME), dollars: '123', cents: '45', number: '0', deadline: String(START / 1000 + 20 + 24 * 3600) });
  await assert.rejects(f.send(asked.id), refused(409, /Подписи пока нет. Открой эту страницу в браузере своего кошелька/));
  await f.tick();
  assert.equal(await f.home(), 0n);
  const coin = await f.node.balance(SENDER.address), sent = await f.send(asked.id, f.signs(asked));
  assert.equal(sent.state, 'sending');
  assert.equal((await f.send(asked.id, f.signs(asked))).txHash, sent.txHash, 'pressed again: the same transfer');
  await f.block();
  await f.tick();
  assert.equal(await f.home(), 123_450_000n);
  await f.drive(2);
  assert.deepEqual([(await f.row(asked.id)).state, await f.orders()], ['done', 1n], f.lines.join('\n'));
  assert.ok(coin > await f.node.balance(SENDER.address), 'the sender paid the fee');
  const after = await f.free(), { recent } = await f.casino.report(0n);
  assert.deepEqual([after.freeUnits, after.open], [String(FREE - 123_450_000n), null]);
  assert.deepEqual([recent[0].address, recent[0].state, recent[0].txHash, recent[0].typedData], [tronAddress(HOME), 'done', sent.txHash, undefined]);
  assert.deepEqual(await f.codes(), ['casino-request', 'casino-paid']);
});

test('a signature of a stranger, of another request or of other words sends nothing; a wallet that writes 0 or 1 at the end is understood', async t => {
  const f = await stand(t), asked = await f.ask(), good = f.signs(asked), data = asked.typedData as TypedData;
  const other = (change: Record<string, string>) => sign(typedHash({ ...data, message: { ...data.message, ...change } }), OWNERS[0].key);
  for (const [name, signature] of Object.entries({ stranger: f.signs(asked, STRANGER.key), sum: other({ dollars: '1230' }), recipient: other({ recipient: tronAddress(STRANGER.address) }), number: other({ number: '1' }),
    deadline: other({ deadline: String(BigInt(data.message.deadline) + 1n) }), network: sign(typedHash({ ...data, domain: { ...data.domain, salt: '0x' + pad(728126428n) } }), OWNERS[0].key),
    cut: good.slice(0, -2), 'eth_sign form': good.slice(0, -2) + '1f', nothing: '0x' + '0'.repeat(128) + '1b' })) {
    await assert.rejects(f.send(asked.id, signature), refused(409, /Это подпись не владельца кошелька казино или не этой заявки/), name);
  }
  assert.deepEqual([(await f.row(asked.id)).signatures, (await f.row(asked.id)).state], [null, 'signing']);
  const v = parseInt(good.slice(-2), 16) - 27;
  assert.equal((await f.send(asked.id, good.slice(0, -2) + '0' + v)).state, 'sending');
  await f.drive(3);
  assert.equal(await f.home(), 123_450_000n);
});

test('two owners sign one after the other, each on a phone of their own; the first signature waits in the request', async t => {
  const f = await stand(t, { threshold: 2 }), asked = await f.ask();
  await assert.rejects(f.send(asked.id, f.signs(asked, OWNERS[1].key)), refused(409, /подписей 1 из 2/));
  // The button with a signature asks no service, so it may be pressed again at once; without one it waits.
  await assert.rejects(f.casino.send({ id: asked.id, signature: f.signs(asked, OWNERS[1].key) }, 0n, f.actor), refused(409, /подписей 1 из 2/));
  await assert.rejects(f.casino.send({ id: asked.id }, 0n, f.actor), refused(429, /Подожди несколько секунд/));
  assert.equal((await f.free()).open!.signedBy, 1);
  f.casino = f.make();
  const sent = await f.send(asked.id, f.signs(asked, OWNERS[0].key));
  assert.equal(sent.state, 'sending');
  await f.drive(3);
  assert.deepEqual([await f.home(), (await f.row(asked.id)).state], [123_450_000n, 'done'], f.lines.join('\n'));
});

test('addresses, sums and what the casino does not own are refused in the words of TRON', async t => {
  const f = await stand(t);
  await assert.rejects(f.ask(undefined, { address: HOME }), refused(400, /начинается с T и содержит 34 символа/));
  const good = tronAddress(HOME), deposit = depositAddressOn(f.network, f.player, 0);
  await f.db.prepare(`INSERT INTO chain_addresses(network,account_id,address,created_at) VALUES ('tron-nile',?,?,0)`).run(f.player, deposit);
  await assert.rejects(f.ask(undefined, { address: good.slice(0, 10) + (good[10] === 'a' ? 'b' : 'a') + good.slice(11) }), refused(400, /контрольная сумма/));
  for (const own of [f.vault, f.usdt, f.factory, PAYER.address, SENDER.address, GAS.address, deposit]) {
    await assert.rejects(f.ask(undefined, { address: tronAddress(own) }), refused(400, /адрес самой кассы/), own);
  }
  await assert.rejects(f.ask(FREE + 10_000n), refused(409, /сейчас свободно 1.600,00 USDT\. Остальное в кошельке казино/));
  await assert.rejects(f.casino.request(f.actor, { commandId: randomUUID(), network: 'tron-nile', address: good, units: String(FREE), reason: '' }, 1n), refused(409, /сейчас свободно/));
  assert.deepEqual([(await f.casino.report(0n)).total, await f.codes()], [0, []]);
});

test('a transfer left out of every block comes back to the owner after its end, and the signature kept in the request sends it again, once', async t => {
  const f = await stand(t), asked = await f.ask(), release = f.node.hold();
  await f.send(asked.id, f.signs(asked));
  const first = (await f.row(asked.id)).tx_hash;
  f.lag.secondary = 5n;
  await f.drive(12);
  assert.equal((await f.row(asked.id)).state, 'sending', 'one provider has not seen its end yet');
  f.lag.secondary = 0n;
  await f.drive(2);
  assert.deepEqual([(await f.row(asked.id)).state, (await f.row(asked.id)).note, (await f.row(asked.id)).failed_hash], ['signing', 'lost', first], f.lines.join('\n'));
  assert.ok((await f.codes()).includes('casino-slow'));
  release();
  const again = await f.send(asked.id);
  assert.notEqual(again.txHash, first);
  await f.drive(3);
  assert.deepEqual([(await f.row(asked.id)).state, await f.home(), await f.orders()], ['done', 123_450_000n, 1n], f.lines.join('\n'));
});

test('a transfer that failed in its block for want of energy: the owner hears that the network refused it, not that no block took it', async t => {
  const f = await stand(t), asked = await f.ask(), release = f.node.hold();
  await f.send(asked.id, f.signs(asked));
  const first = String((await f.row(asked.id)).tx_hash);
  // The price of energy rises before the block: the fee limit buys too little of it.
  const price = f.node.energyPrice;
  f.node.energyPrice = price * 10n;
  release();
  await f.tick();
  assert.equal((await f.node.rpc('eth_getTransactionReceipt', [first]) as { status: string }).status, '0x0');
  f.node.energyPrice = price;
  await f.drive(12);
  const row = await f.row(asked.id);
  assert.deepEqual([row.state, row.note, row.failed_hash, await f.home(), await f.orders()], ['signing', 'reverted', first, 0n, 0n], f.lines.join('\n'));
  // The number is still free: the kept signature sends the money.
  await f.send(asked.id);
  await f.drive(3);
  assert.deepEqual([(await f.row(asked.id)).state, await f.home()], ['done', 123_450_000n], f.lines.join('\n'));
});

test('lost answers of both providers and a restart: the same bytes go again', async t => {
  const f = await stand(t), asked = await f.ask();
  await f.block();
  const signature = f.signs(asked);
  const real = f.payouts.rpc(f.network);
  let lost = 2;
  for (const role of ['primary', 'secondary'] as const) {
    const send = real[role].send.bind(real[role]);
    real[role].send = async (raw, hash) => { if (lost-- > 0) { f.lose.count = 1; } return send(raw, hash); };
  }
  const sent = await f.send(asked.id, signature);
  f.casino = f.make();
  await f.drive(4);
  assert.deepEqual([(await f.row(asked.id)).state, (await f.row(asked.id)).tx_hash, await f.home()], ['done', sent.txHash, 123_450_000n], f.lines.join('\n'));
});

test('another order of the owners took the number: the request cannot be sent, a new one can', async t => {
  const f = await stand(t), asked = await f.ask();
  await f.order(selector('pause()'));
  await assert.rejects(f.send(asked.id, f.signs(asked)), refused(409, /уже выполнили другую операцию с этим номером/));
  const cancelled = await f.casino.cancel({ id: asked.id }, f.actor);
  assert.deepEqual([cancelled.state, cancelled.note], ['cancelled', 'used']);
  // The pause stops the payouts of the players, not the owners.
  const next = await f.ask();
  assert.equal(next.safeNonce, 1);
  await f.send(next.id, f.signs(next));
  await f.drive(3);
  assert.deepEqual([(await f.row(next.id)).state, await f.home()], ['done', 123_450_000n]);
});

test('an order that overtook a transfer in the pool: the money stays and the owner hears it', async t => {
  const f = await stand(t), asked = await f.ask(), release = f.node.hold();
  await f.send(asked.id, f.signs(asked));
  await f.order(selector('pause()'));
  release();
  await f.drive(3);
  const row = await f.row(asked.id);
  assert.deepEqual([row.state, row.note, await f.home()], ['signing', 'used', 0n], f.lines.join('\n'));
  await assert.rejects(f.send(asked.id), refused(409, /с этим номером уже выполнена.+может быть и этот самый перевод/));
  assert.equal((await f.casino.cancel({ id: asked.id }, f.actor)).state, 'cancelled');
});

test('a transfer that ended without a block is carried by somebody else, who has seen its signature: nobody says that the money stayed', async t => {
  const f = await stand(t), asked = await f.ask(), release = f.node.hold(), signature = f.signs(asked);
  await f.send(asked.id, signature);
  await f.drive(14);
  assert.deepEqual([(await f.row(asked.id)).state, (await f.row(asked.id)).note], ['signing', 'lost']);
  release();
  const w = { chainId: f.node.chainId, vault: f.vault, recipient: HOME, units: 123_450_000n, number: 0n, deadline: BigInt((asked.typedData as TypedData).message.deadline) };
  await f.block([{ to: f.vault, data: vaultWithdrawCall(w, signature) }]);
  f.node.finalize();
  assert.equal(await f.home(), 123_450_000n);
  await assert.rejects(f.send(asked.id), refused(409, /может быть и этот самый перевод.+новую создавай, только если этого перевода там нет/));
  const cancelled = await f.casino.cancel({ id: asked.id }, f.actor);
  assert.deepEqual([cancelled.state, cancelled.note], ['cancelled', 'used']);
});

test('a signature holds for a day; a day later nothing is sent and the request is cancelled', async t => {
  const f = await stand(t), asked = await f.ask(), until = Number((asked.typedData as TypedData).message.deadline) * 1000 - 10 * MINUTE;
  assert.equal(asked.signUntil, until);
  f.advance(24 * HOUR - 9 * MINUTE);
  await f.block();
  // The cabinet is not given anything to sign that could not be sent any more.
  const over = (await f.free()).open!;
  assert.deepEqual([over.state, over.signUntil, over.typedData, over.signedBy], ['signing', until, undefined, undefined]);
  await assert.rejects(f.send(asked.id, f.signs(asked)), refused(409, /Срок подписи вышел/));
  assert.equal((await f.casino.cancel({ id: asked.id }, f.actor)).note, null);
  const w = { chainId: f.node.chainId, vault: f.vault, recipient: HOME, units: 123_450_000n, number: 0n, deadline: BigInt((asked.typedData as TypedData).message.deadline) };
  f.advance(10 * MINUTE);
  await f.block();
  await assert.rejects(f.node.rpc('eth_call', [{ from: SENDER.address, to: f.vault, data: vaultWithdrawCall(w, '0x' + ownerSign(typedHash(asked.typedData as TypedData))) }, 'latest']) as Promise<unknown>, /REVERT/);
});

test('no coin on the sending key, dear energy and no key: said plainly, nothing is saved as sent', async t => {
  const f = await stand(t, { senderSun: 2n * TRX }), asked = await f.ask();
  await assert.rejects(f.send(asked.id, f.signs(asked)), (error: unknown) => refused(409, /не хватает TRX на комиссию: есть 2,000000/)(error) && (error as Error).message.includes(tronAddress(SENDER.address)));
  assert.equal((await f.row(asked.id)).state, 'signing');
  await f.block();
  f.node.energyPrice = 211n;
  await assert.rejects(f.send(asked.id), refused(409, /Комиссия сети сейчас выше предела/));
  f.node.energyPrice = 100n;
  f.node.staked.set(SENDER.address, 500_000n);
  await f.block();
  assert.equal((await f.send(asked.id)).state, 'sending', 'the signature was kept, and staked energy pays');
  f.casino = f.make(null);
  assert.equal((await f.free()).block, 'key');
});
