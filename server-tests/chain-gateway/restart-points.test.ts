import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { FLOAT, chance, paidOut, pay, PAYOUTS, search, USD, walletAddress, world, type Player } from './money-stand';

// The payment service ends itself when it hangs (server/payments/repair.ts), and Docker starts it again: that may happen between any two of its
// steps. Here it dies at every point where it changes something: right before and right after each kind of saved write, each transaction and
// event sent, and each signature made, on each network, while players take money out, coins are swept and the owner takes the casino's money.
// What the chains hold then is read from the chains: every payout went out once, whatever was lost.

test('a service that dies anywhere, before or after anything it saves, signs or sends, pays every withdrawal once', async t => {
  const died = new Map<string, number>(); let on = false;
  // Each point kills once: the next life goes on past it, up to the first one nobody has died at yet.
  const w = await world(chance(1), (point, moment) => {
    const name = `${moment} ${point}`;
    if (!on || died.has(name)) return false;
    died.set(name, died.size); return true;
  });
  on = true;
  const orders: { chain: typeof w.base; to: string; units: bigint }[] = [], arrived = new Map(w.chains.map(c => [c, 0n])), players: { p: Player; left: bigint }[] = [];
  const count = async (sql: string) => Number((await w.db.prepare(sql).get())!.n);
  let rounds = 0;
  // New work until a whole round of it finds no new point to die at.
  for (let before = -1; before < died.size; rounds++) {
    assert.ok(rounds < 12, 'new points do not end');
    before = died.size;
    const made = await Promise.all(w.chains.map(async chain => {
      const p = await w.player(), { id } = chain.network, sum = 150n * USD, units = BigInt(20 + rounds) * USD;
      await pay(w, chain, (await p.addresses()).get(id)!, sum);
      arrived.set(chain, arrived.get(chain)! + sum * chain.scale);
      await search(p, id);
      return { p, chain, sum, units };
    }));
    const paid = await count("SELECT count(*) AS n FROM chain_payouts WHERE state='paid'"), taken = await count("SELECT count(*) AS n FROM chain_casino_withdrawals WHERE state='done'");
    await w.until(async () => await w.credited() === players.length + 3 && await count('SELECT count(*) AS n FROM crypto_wallets WHERE balance_units>0') === 0
      && await count('SELECT count(*) AS n FROM payment_outbox WHERE delivered_at IS NULL') === 0, 'the deposits are in the games', 100);
    for (const { p, sum } of made) assert.equal((await p.money()).balance, sum);
    for (const { p, chain, units, sum } of made) {
      const to = walletAddress(), order = p.payout(chain.network.id, units, to), answer = await p.sure(PAYOUTS, order);
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      orders.push({ chain, to, units }); players.push({ p, left: sum - units });
    }
    // Every second time the networks are jammed: transfers wait, are replaced by dearer ones, and on TRON end without a block.
    if (rounds % 2) w.jam(12);
    for (const chain of w.chains) {
      const to = walletAddress(), units = BigInt(100 + rounds) * USD;
      await w.askOut(chain, units, to);
      orders.push({ chain, to, units });
    }
    await w.until(async () => {
      await w.approveAll(); await w.sendOut();
      return await count("SELECT count(*) AS n FROM chain_payouts WHERE state='paid'") === paid + 3 && await count("SELECT count(*) AS n FROM chain_casino_withdrawals WHERE state='done'") === taken + 3
        && await count("SELECT count(*) AS n FROM chain_sweeps WHERE state='open'") === 0;
    }, 'everything of the round is paid', 200);
  }
  on = false;
  for (let i = 0; i < 6; i++) await w.tick();
  t.diagnostic(`${died.size} deaths in ${rounds} rounds`);
  if (process.env.RESTART_POINTS_LIST) writeFileSync(process.env.RESTART_POINTS_LIST, [...died.keys()].join('\n') + '\n');
  // The points where money could be sent twice or lost, on every network: a payout and its replacement, a sweep and the casino's money are
  // saved with their signatures, sent, and found in a block.
  for (const { network: { id } } of w.chains) for (const [what, point] of Object.entries({
    'a signed payout is saved': "UPDATE chain_payouts SET state='sending'", 'one more transfer of a payout is saved': 'save INSERT INTO chain_payout_txs', 'a payout is in a block': "UPDATE chain_payouts SET state='sent'",
    'a payout is final': 'UPDATE chain_payouts SET state=$1,final_hash', 'a signed sweep is saved': 'INSERT INTO chain_sweeps', 'a sweep is final': "UPDATE chain_sweeps SET state='final'",
    'the signed money of the casino is saved': "UPDATE chain_casino_withdrawals SET state='sending'", 'the money of the casino is final': "UPDATE chain_casino_withdrawals SET state='done'", 'a payout is sent': 'send payout', 'its sending is noted': 'UPDATE chain_payout_txs SET sends', 'a payout is taken by the network': 'UPDATE chain_payout_txs SET accepted_at',
    'a sweep is sent': 'send sweep', 'the money of the casino is sent': 'send casino',
  })) for (const moment of ['before', 'after']) assert.ok([...died.keys()].some(name => name.startsWith(moment + ' ') && name.includes(point) && name.includes(`[${id}]`)), `nobody died ${moment}: ${what} on ${id}`);

  assert.deepEqual([...died.keys()].filter(name => name.includes('send unsaved')), [], 'nothing is sent before it is saved');

  for (const chain of w.chains) {
    const mine = orders.filter(o => o.chain === chain);
    assert.deepEqual(paidOut(chain).map(x => `${x.to} ${x.raw}`).sort(), mine.map(o => `${o.to} ${o.units * chain.scale}`).sort(), 'each sum went out once, and nothing else');
    assert.equal(await w.held(chain), FLOAT * chain.scale + arrived.get(chain)! - mine.reduce((sum, o) => sum + o.units * chain.scale, 0n), 'no coin is missing or left over');
  }
  for (const { p, left } of players) { const m = await p.money(); assert.deepEqual([m.balance, m.reserved], [left, 0n]); }
  assert.ok(await count("SELECT count(*) AS n FROM chain_sweeps WHERE state='final'") >= rounds * 3, 'the coins went on to the casino wallet');
  await w.audit();
});
