import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pad } from './evm-node';
import { block, chance, CENT, FLOAT, MINUTE, paidOut, pay, PAYOUTS, search, USD, walletAddress, world, type Move, type Player } from './money-stand';

const SEED = Number(process.env.MONEY_PATHS_SEED ?? 20261227), PLAYERS = 20;

test('twenty players pay in and take out at once on three networks with losses and restarts: every sum reaches its own player and its own wallet', async t => {
  t.diagnostic('seed ' + SEED);
  const random = chance(SEED), w = await world(random), players: Player[] = await Promise.all(Array.from({ length: PLAYERS }, () => w.player()));
  // Everybody opens the cashier at the same moment: nobody may see the address of another player, on any network.
  const shown = await Promise.all(players.map(p => p.addresses())), owners = new Map<string, Set<number>>();
  for (const [i, s] of shown.entries()) { assert.equal(s.size, w.chains.length); for (const a of s.values()) owners.set(a, (owners.get(a) ?? new Set()).add(i)); }
  assert.ok([...owners.values()].every(o => o.size === 1), 'no address belongs to two players, on any network');
  assert.deepEqual(await Promise.all(players.map(p => p.addresses())), shown, 'and keeps it');

  // Deposits. An exchange pays many players in one transaction, some twice and some the same sum; others pay from wallets of their own.
  const expected = new Map(players.map(p => [p.id, 0n])), sent = new Map(players.map(p => [p.id, new Map<string, bigint>()])), arrived = new Map(w.chains.map(c => [c, 0n]));
  const stranger = walletAddress();
  Object.assign(w.lost, { provider: 0.06, events: 0.2, service: 0.1 });
  for (const chain of w.chains) {
    const { id } = chain.network, exchange = walletAddress(), to = (i: number) => shown[i].get(id)!;
    const units = () => random.pick([25n * USD, 25n * USD, BigInt(20 + random.below(180)) * USD, BigInt(20_000_000 + random.below(100_000_000)), BigInt(100_000 + random.below(800_000))]);
    // Tails below a millionth of a dollar exist only in the token with 18 decimals.
    const raw = (u: bigint) => u * chain.scale + (chain.scale > 1n ? BigInt(random.below(1_000_000)) : 0n);
    const batch: Move[] = players.flatMap((_, i) => Array.from({ length: 1 + random.below(2) }, () => ({ from: exchange, to: to(i), raw: raw(units()) })));
    batch.push({ ...batch[0] }, { from: exchange, to: stranger, raw: raw(77n * USD) });
    const own: Move[] = players.flatMap((_, i) => random.next() < 0.6 ? [{ from: walletAddress(), to: to(i), raw: raw(units()) }] : []);
    await w.fund(chain, exchange, batch.reduce((sum, m) => sum + m.raw, 0n));
    for (const m of own) await w.fund(chain, m.from, m.raw);
    const [batchHash, ...ownHashes] = await block(chain, w.seconds(), [batch, ...own.map(m => [m])]);
    chain.node.finalize();
    for (const [hash, moves] of [[batchHash, batch], ...own.map((m, i) => [ownHashes[i], [m]] as const)] as const) for (const m of moves) {
      const i = players.findIndex((_, n) => to(n) === m.to);
      if (i < 0) continue;
      const u = m.raw / chain.scale, mine = sent.get(players[i].id)!;
      expected.set(players[i].id, expected.get(players[i].id)! + u); mine.set(hash, (mine.get(hash) ?? 0n) + u);
      arrived.set(chain, arrived.get(chain)! + m.raw);
    }
  }
  await Promise.all(players.flatMap(p => w.chains.map(async c => assert.equal((await p.sure('/api/crypto-wallet/chain/search', { network: c.network.id })).status, 200))));
  const wanted = [...expected.values()].reduce((a, b) => a + b, 0n);
  await w.until(async () => BigInt((await w.db.prepare("SELECT coalesce(sum(units),0)::text AS units FROM chain_deposits WHERE state IN ('credited','below_minimum')").get())!.units) >= wanted, 'all deposits credited', 60);
  await w.restart();
  Object.assign(w.lost, { provider: 0, events: 0, service: 0 });
  for (let i = 0; i < 4; i++) await w.tick();
  const before = await Promise.all(players.map(p => p.money()));
  for (const [i, p] of players.entries()) {
    assert.equal(before[i].balance + before[i].pooled, expected.get(p.id), 'a player has exactly what was sent to the addresses of this player');
    assert.equal(before[i].reserved, 0n);
    const listed = new Map<string, bigint>();
    for (const d of before[i].deposits) listed.set(d.txHash, (listed.get(d.txHash) ?? 0n) + BigInt(d.units));
    assert.deepEqual([...listed].sort(), [...sent.get(p.id)!].sort(), 'the history names the transfers of this player and of nobody else');
  }
  await w.audit();

  // Withdrawals, all at once, each to a wallet of its own; the page repeats what was not answered with the same number, and twice at once.
  Object.assign(w.lost, { provider: 0.06, events: 0.2, service: 0.15 });
  let refused = 0;
  const orders = await Promise.all(players.map(async (p, i) => {
    // The network the money came by may be silent for a moment and then nothing is offered instead of another one: the page asks again.
    let offered: { id: string; offered?: false; leftUnits: string }[] = [];
    for (let ask = 0; ask < 10 && !offered.length; ask++) {
      offered = ((await p.sure('/api/crypto-wallet/chain/payouts')).body.networks as typeof offered).filter(n => n.offered !== false);
    }
    assert.ok(offered.length);
    const chain = w.of(offered[i % offered.length].id), whole = before[i].balance / CENT * CENT, most = whole < 500n * USD ? whole : 500n * USD;
    const units = i % 4 === 0 ? most : i % 4 === 1 ? 7n * USD : USD + BigInt(random.below(Number((most - USD) / CENT))) * CENT;
    const wallet = walletAddress();
    // A refusal is final: that number never pays, the money is back, and the player asks again. Asked twice at once, one number is one withdrawal.
    for (let attempt = 0; attempt < 20; attempt++) {
      const order = p.payout(chain.network.id, units, wallet);
      const answers = await Promise.all([p.sure('/api/crypto-wallet/chain/payouts', order), p.sure('/api/crypto-wallet/chain/payouts', order)]);
      const made = answers.find(a => a.status === 200);
      if (!made) { assert.deepEqual(answers.map(a => a.status), [409, 409], JSON.stringify(answers)); refused++; continue; }
      assert.deepEqual([made.body.id, made.body.units, made.body.address, made.body.network], [order.id, String(units), order.address, chain.network.id], 'the answer repeats the request');
      return { p, chain, units, to: wallet, id: order.id };
    }
    return assert.fail('no withdrawal was accepted');
  }));
  assert.equal(Number((await w.db.prepare('SELECT count(*) AS n FROM chain_payouts').get())!.n), PLAYERS, 'one withdrawal per player, however often it was sent');
  let restarted = false;
  const rounds = await w.until(async () => {
    await w.approveAll().catch(error => { if (Number(error.status) !== 503) throw error; });
    const paid = Number((await w.db.prepare("SELECT count(*) AS n FROM chain_payouts WHERE state='paid'").get())!.n);
    if (paid >= PLAYERS / 3 && !restarted) { restarted = true; await w.restart(); }
    return paid === PLAYERS;
  }, 'all withdrawals paid');
  assert.ok(restarted);
  t.diagnostic(`all paid after ${rounds} rounds; ${refused} requests were lost, refused and asked again`);
  Object.assign(w.lost, { provider: 0, events: 0, service: 0 });
  for (let i = 0; i < 8; i++) await w.tick();

  for (const chain of w.chains) {
    const mine = orders.filter(o => o.chain === chain);
    assert.deepEqual(paidOut(chain).map(x => `${x.to} ${x.raw}`).sort(), mine.map(o => `${o.to} ${o.units * chain.scale}`).sort(),
      'the casino wallet paid exactly the asked sums to exactly the named wallets, each once, and nothing else');
    for (const o of mine) assert.equal(await chain.node.tokenBalance(chain.token, o.to), o.units * chain.scale);
    assert.equal(await w.held(chain), FLOAT * chain.scale + arrived.get(chain)! - mine.reduce((sum, o) => sum + o.units * chain.scale, 0n), 'no coin is missing or left over');
  }
  for (const [i, o] of orders.entries()) {
    const now = await o.p.money();
    assert.deepEqual([now.balance + now.pooled, now.reserved], [expected.get(o.p.id)! - o.units, 0n], 'the balance went down by the withdrawal and by nothing else');
    const list = (await o.p.sure('/api/crypto-wallet/chain/payouts')).body.payouts as { id: string; units: string; state: string }[];
    assert.deepEqual(list.map(x => [x.id, x.units, x.state]), [[orders[i].id, String(o.units), 'done']]);
  }
  assert.ok((await w.db.prepare("SELECT 1 FROM chain_sweeps WHERE state='final'").all()).length > 0, 'the coins went on to the casino wallet meanwhile');
  await w.audit();
});

test('the number, the session or the header of another player and a changed sum move no money; two players may take the same sum to one wallet', async () => {
  const w = await world(), a = await w.player(), b = await w.player(), chain = w.base, { id } = chain.network;
  await pay(w, chain, (await a.addresses()).get(id)!, 100n * USD); await pay(w, chain, (await b.addresses()).get(id)!, 60n * USD);
  await Promise.all([search(a, id), search(b, id)]);
  const total = async (p: Player) => { const m = await p.money(); return [m.balance, m.reserved]; };
  await w.until(async () => await w.credited() === 2, 'both deposits', 30);
  for (let i = 0; i < 2; i++) await w.tick();
  assert.deepEqual([await total(a), await total(b)], [[100n * USD, 0n], [60n * USD, 0n]]);

  const mine = walletAddress(), order = a.payout(id, 40n * USD, mine), thief = walletAddress();
  assert.equal((await a.call(PAYOUTS, order)).status, 200);
  const refused = async (answer: Promise<{ status: number; body: unknown }>, what: string) => { const r = await answer; assert.ok([400, 401, 404, 409].includes(r.status), `${what}: ${r.status} ${JSON.stringify(r.body)}`); };
  await refused(b.call(PAYOUTS, order), 'the request of another player sent again');
  await refused(b.call(PAYOUTS, b.payout(id, 40n * USD, thief, order.id)), 'the number of another player with a wallet of one\'s own');
  await refused(b.call(PAYOUTS, b.payout(id, 50n * USD, thief), a.id), 'one\'s own session with the header of another player');
  await refused(b.call(`${PAYOUTS}/${order.id}/cancel`, {}), 'a cancel of the withdrawal of another player');
  await refused(b.call(`${PAYOUTS}/${order.id}/void`, {}), 'a void of the withdrawal of another player');
  await refused(b.call('/api/crypto-wallet', undefined, a.id), 'the balance of another player');
  await refused(a.call(PAYOUTS, { ...order, amountUnits: String(90n * USD) }), 'the same number with another sum');
  await refused(a.call(PAYOUTS, { ...order, address: thief }), 'the same number with another wallet');
  await refused(b.call(PAYOUTS, b.payout(id, 61n * USD, thief)), 'more than the player has');
  await w.tick();
  assert.deepEqual([await total(a), await total(b)], [[60n * USD, 40n * USD], [60n * USD, 0n]]);
  assert.deepEqual((await b.sure(PAYOUTS)).body.payouts, [], 'nobody sees the withdrawals of others');

  // The same sum to one wallet, as with a common wallet of an exchange: each is paid once, neither passes for the other.
  const shared = walletAddress(), both = await Promise.all([a.call(PAYOUTS, a.payout(id, 30n * USD, shared)), b.call(PAYOUTS, b.payout(id, 30n * USD, shared))]);
  assert.deepEqual(both.map(r => r.status), [200, 200], JSON.stringify(both));
  await w.until(async () => { await w.approveAll(); return Number((await w.db.prepare("SELECT count(*) AS n FROM chain_payouts WHERE state='paid'").get())!.n) === 3; }, 'three withdrawals', 60);
  for (let i = 0; i < 5; i++) await w.tick();
  assert.deepEqual(paidOut(chain).map(x => `${x.to} ${x.raw}`).sort(), [`${mine} ${40n * USD}`, `${shared} ${30n * USD}`, `${shared} ${30n * USD}`].sort());
  assert.deepEqual([await total(a), await total(b)], [[30n * USD, 0n], [30n * USD, 0n]]);
  assert.equal(await chain.node.tokenBalance(chain.token, thief), 0n);
  await w.audit();
});

test('a provider that names another player or another sum credits nobody, and one that hides a payout never gets it paid again', async () => {
  const w = await world(), a = await w.player(), b = await w.player(), [wrong, right] = [await a.addresses(), await b.addresses()], paid = 120n * USD;
  const swap = (log: { topics: string[] }) => { const chain = w.chains.find(c => log.topics[2] === '0x' + pad(right.get(c.network.id)!)); return chain ? { ...log, topics: [...log.topics.slice(0, 2), '0x' + pad(wrong.get(chain.network.id)!)] } : log; };
  const more = (log: { topics: string[]; data: string }) => ({ ...log, data: '0x' + pad(BigInt(log.data) * 10n) });
  const state = async () => (await w.db.prepare('SELECT network,halted_reason,halt_seq FROM chain_networks ORDER BY network').all()).map(r => ({ network: String(r.network), reason: r.halted_reason as string | null, seq: Number(r.halt_seq) }));
  // The provider that finds a transfer lies on the first two networks, the one that confirms it on the third.
  w.lies.primary = (method, body) => method === 'eth_getLogs' && Array.isArray(body.result) ? { ...body, result: body.result.map((log: any) => log.address === w.base.token ? swap(log) : log.address === w.bnb.token ? more(log) : log) } : body;
  w.lies.secondary = (method, body) => method === 'eth_getTransactionReceipt' && body.result ? { ...body, result: { ...body.result, logs: body.result.logs.map((log: any) => log.address === w.tron.token ? swap(log) : log) } } : body;
  for (const chain of w.chains) await pay(w, chain, right.get(chain.network.id)!, paid);
  await Promise.all(w.chains.flatMap(c => [search(a, c.network.id), search(b, c.network.id)]));
  for (let i = 0; i < 12; i++) await w.tick();
  assert.deepEqual([(await a.money()).balance, (await b.money()).balance], [0n, 0n], 'two providers that disagree credit nobody');
  assert.ok((await state()).every(n => n.reason?.startsWith('providers disagree')), JSON.stringify(await state()));

  // The truth again: the owner lets the networks go on, and the money is the player's it was sent to.
  delete w.lies.primary; delete w.lies.secondary;
  for (const n of await state()) await w.service.deposits.resumeHalt(randomUUID(), { commandId: randomUUID(), network: n.network, haltSeq: n.seq, reason: 'Проверено владельцем' });
  for (let i = 0; i < 6; i++) await w.tick();
  assert.deepEqual((await state()).map(n => n.reason), [null, null, null], 'one decision of the owner is enough');
  assert.deepEqual([(await a.money()).balance, (await b.money()).balance], [0n, 3n * paid]);

  // A payout the second provider denies: it stays unfinished, and the wallet is paid once.
  const wallet = walletAddress(), chain = w.base;
  assert.equal((await b.call(PAYOUTS, b.payout(chain.network.id, 50n * USD, wallet))).status, 200);
  w.lies.secondary = (method, body) => method === 'eth_getTransactionReceipt' || method === 'eth_getTransactionByHash' ? { ...body, result: null } : method === 'eth_getLogs' ? { ...body, result: [] } : body;
  for (let i = 0; i < 30; i++) { await w.approveAll(); await w.tick(); }
  await w.restart();
  for (let i = 0; i < 30; i++) await w.tick(10 * MINUTE);
  assert.deepEqual(paidOut(chain), [{ to: wallet, raw: 50n * USD }], 'paid once');
  assert.notEqual((await w.db.prepare('SELECT state FROM chain_payouts').get())!.state, 'paid');
  assert.deepEqual([(await b.money()).balance, (await b.money()).reserved], [3n * paid - 50n * USD, 50n * USD], 'nothing returns to the balance while it is not clear');
  delete w.lies.secondary;
  await w.until(async () => (await w.db.prepare('SELECT state FROM chain_payouts').get())!.state === 'paid', 'the payout ends', 60);
  for (let i = 0; i < 2; i++) await w.tick();
  assert.deepEqual([paidOut(chain).length, (await b.money()).balance, (await b.money()).reserved], [1, 3n * paid - 50n * USD, 0n]);
  await w.audit();
});
