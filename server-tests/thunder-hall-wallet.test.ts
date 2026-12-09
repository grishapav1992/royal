import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { ROYAL_STAKE_LIMIT_HEADER } from '../src/shared/gameStakes';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { THUNDER_CLIENT_HEADER, THUNDER_GAME } from '../src/shared/thunderHallRound';
import { ExpansionClient } from '../src/wallet/ExpansionClient';
import { DemoExpansionStore } from '../server/demoExpansion';
import { demoBalanceUnits, demoReservedUnits } from '../server/demoWalletAmounts';
// @ts-expect-error The seeded generator is a checked JavaScript qualification module.
import { cascadeRandom } from '../scripts/game-math/rtp-temple-cascade-model.mjs';

process.env.AUTH_DB_PATH = ':memory:';
const { accounts } = await import('../server/accounts');
const { installDemoWallet } = await import('../server/demoWalletRoutes');

test.after(() => accounts.close());

// Positional client flags of DemoExpansionStore up to HEATWAVE; «Чертог грома» comes next.
const flags = [2, true, true, true, true, true, true, true, true, 2, 4, true, true, 2, 2, 2, true, false, false, false] as const; // dragon path, HEATWAVE, «Бар Миры»
const activeFlags = [true, true, true, true, true, true, true, 2, 4, true, true, 2, 2, 2, true, false, false, false] as const;

async function player() {
  const identity = await accounts.login(`thunder-${randomUUID()}@example.test`, 'Royal-thunder-test-2026!');
  await accounts.wallet.operate(identity.account.id, { id: randomUUID(), kind: 'deposit', amount: 50 });
  return identity;
}

test('HTTP: a published «Чертог грома» round debits its price once, and a repeated request replays without a second debit', async () => {
  const identity = await player();
  const headers = { Cookie: `royal_session=${identity.token}`, [WALLET_ACCOUNT_HEADER]: identity.account.id,
    'Content-Type': 'application/json', [THUNDER_CLIENT_HEADER]: '1', [ROYAL_STAKE_LIMIT_HEADER]: '1' };
  const app = express();
  installDemoWallet(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/api/demo-wallet/expansion`;
    const db = Reflect.get(accounts.wallet.expansion, 'db');
    const before = await demoBalanceUnits(db, identity.account.id);
    const body = JSON.stringify({ id: randomUUID(), gameId: THUNDER_GAME, action: 'start', stakeUnits: '10', stakePolicyVersion: 1, settings: { thunderHall: { mode: 'normal' } } });
    const res = await fetch(url, { method: 'POST', headers, body });
    assert.equal(res.status, 200);
    const reply: any = await res.json();
    assert.equal(reply.session.gameId, THUNDER_GAME);
    assert.equal(reply.session.spentUnits, '10');
    assert.equal(reply.session.state, 'settled', 'the whole round, free spins included, settles in the start');
    const after = await demoBalanceUnits(db, identity.account.id);
    assert.equal(after, before - 10 + Number(reply.session.returnedUnits));
    const again = await fetch(url, { method: 'POST', headers, body });
    assert.equal(again.status, 200);
    assert.equal(((await again.json()) as any).session.id, reply.session.id);
    assert.equal(await demoBalanceUnits(db, identity.account.id), after);
  } finally { server.close(); }
});

test('wallet: one debit for the full price, the whole round settled at start, idempotent replay and restart recovery', async () => {
  const expansion = accounts.wallet.expansion;
  const db = Reflect.get(expansion, 'db');
  const originalDraw = Reflect.get(expansion, 'draw');
  const seeded = cascadeRandom(20261209);
  let draws = 0;
  Reflect.set(expansion, 'draw', (max: number) => { draws++; return seeded(max); });
  const client = new ExpansionClient(2), checked = (s: unknown) => Reflect.get(client, 'checkedSession').call(client, s);
  const operate = (account: string, op: unknown, thunder = true) => expansion.operate(account, op, ...flags as any, thunder);
  const active = (account: string, thunder = true) => expansion.active(account, ...activeFlags as any, thunder);
  try {
    for (const [mode, stake, price] of [['buy', '10', 1000], ['double', '13', 17], ['double', '10', 13], ['normal', '10', 10], ['normal', '37', 37]] as const) {
      const { account } = await player(), id = account.id;
      const before = await demoBalanceUnits(db, id);
      const start = { id: randomUUID(), gameId: THUNDER_GAME, action: 'start', stakeUnits: stake, stakePolicyVersion: 1, settings: { thunderHall: { mode } } };
      const { stakePolicyVersion: _p, ...legacy } = start;
      await assert.rejects(operate(id, legacy), { status: 409 });
      await assert.rejects(operate(id, start, false), { status: 409 });
      await assert.rejects(operate(id, { ...start, stakeUnits: '10001' }), { status: 400 });
      await assert.rejects(operate(id, { ...start, settings: { thunderHall: { mode: 'free' } } }), { status: 400 });
      assert.equal(await demoBalanceUnits(db, id), before);
      const reply: any = await operate(id, start);
      const s = reply.session;
      assert(checked(s), 'the real client accepts the settled session');
      assert.equal(s.state, 'settled');
      assert(s.precision, 'the settled round carries its final precision receipt');
      assert.equal(s.spentUnits, String(price));
      assert.equal(s.stakeUnits, stake);
      assert.equal(s.view.thunderHall.round.mode, mode);
      assert.deepEqual(s.view.actions, []);
      assert.equal(await demoBalanceUnits(db, id), before - price + Number(s.returnedUnits));
      assert.equal(await demoReservedUnits(db, id), 0);
      const count = draws, again: any = await operate(id, start);
      assert(again.replayed); assert.equal(draws, count); assert.deepEqual(again.session, s);
      assert.equal(await demoBalanceUnits(db, id), before - price + Number(s.returnedUnits));
      assert.deepEqual((await active(id, false)).sessions.filter((x: any) => x.gameId === THUNDER_GAME), []);
      // A fresh store over the same database recovers the same settled round.
      const restarted = new DemoExpansionStore(db, (a: string) => accounts.wallet.snapshot(a), Promise.resolve(), async () => {}, Reflect.get(expansion, 'draw'), () => Date.now(), undefined, () => 2);
      await restarted.ready;
      const recovered: any = await restarted.active(id, ...activeFlags as any, true);
      assert.deepEqual(recovered.sessions.find((x: any) => x.id === start.id), s);
      // No move exists for this game: nothing more can be debited or drawn.
      await assert.rejects(operate(id, { id: randomUUID(), gameId: THUNDER_GAME, action: 'move', sessionId: start.id, move: 'thunder-spin', revision: 1 }), { status: 400 });
      assert.equal(draws, count);
      // A tampered saved view is refused by the real client.
      assert.equal(checked({ ...s, returnedUnits: String(Number(s.returnedUnits) + 1) }), false);
    }
  } finally { Reflect.set(expansion, 'draw', originalDraw); }
});
