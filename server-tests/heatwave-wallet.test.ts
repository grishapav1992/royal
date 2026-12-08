import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { ROYAL_STAKE_LIMIT_HEADER } from '../src/shared/gameStakes';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { HEATWAVE_CLIENT_HEADER, HEATWAVE_GAME, HW_MOVE_CONTINUE, HW_MOVE_CREW, HW_MOVE_LEAVE } from '../src/shared/heatwaveRound';
import { ExpansionClient } from '../src/wallet/ExpansionClient';
import { DemoExpansionStore } from '../server/demoExpansion';
import { demoBalanceUnits, demoReservedUnits } from '../server/demoWalletAmounts';
// @ts-expect-error The seeded generator is a checked JavaScript qualification module.
import { cascadeRandom } from '../scripts/game-math/rtp-temple-cascade-model.mjs';

process.env.AUTH_DB_PATH = ':memory:';
const { accounts } = await import('../server/accounts');
const { installDemoWallet } = await import('../server/demoWalletRoutes');

test.after(() => accounts.close());

const flags = [2, true, true, true, true, true, true, true, true, 2, 4, true, true, 2, 2, 2, true, false] as const;
const activeFlags = [true, true, true, true, true, true, true, 2, 4, true, true, 2, 2, 2, true, false] as const;

async function player() {
  const identity = await accounts.login(`heatwave-${randomUUID()}@example.test`, 'Royal-virtual-test-2026!');
  await accounts.wallet.operate(identity.account.id, { id: randomUUID(), kind: 'deposit', amount: 50 });
  return identity;
}

test('HTTP: a published HEATWAVE round debits its full price once, and a repeated request replays without a second debit', async () => {
  const identity = await player();
  const headers = { Cookie: `royal_session=${identity.token}`, [WALLET_ACCOUNT_HEADER]: identity.account.id,
    'Content-Type': 'application/json', [HEATWAVE_CLIENT_HEADER]: '1', [ROYAL_STAKE_LIMIT_HEADER]: '1' };
  const app = express();
  installDemoWallet(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const url = `http://127.0.0.1:${address.port}/api/demo-wallet/expansion`;
    const before = await demoBalanceUnits(Reflect.get(accounts.wallet.expansion, 'db'), identity.account.id);
    const body = JSON.stringify({ id: randomUUID(), gameId: HEATWAVE_GAME, action: 'start', stakeUnits: '10', stakePolicyVersion: 1, settings: { heatwave: { mode: 'normal' } } });
    const res = await fetch(url, { method: 'POST', headers, body });
    assert.equal(res.status, 200);
    const reply: any = await res.json();
    assert.equal(reply.session.gameId, HEATWAVE_GAME);
    assert.equal(reply.session.spentUnits, '10');
    const returned = reply.session.state === 'settled' ? Number(reply.session.returnedUnits) : 0;
    const after = await demoBalanceUnits(Reflect.get(accounts.wallet.expansion, 'db'), identity.account.id);
    assert.equal(after, before - 10 + returned);
    const again = await fetch(url, { method: 'POST', headers, body });
    assert.equal(again.status, 200);
    assert.equal(((await again.json()) as any).session.id, reply.session.id);
    assert.equal(await demoBalanceUnits(Reflect.get(accounts.wallet.expansion, 'db'), identity.account.id), after);
  } finally { server.close(); }
});

test('wallet: one debit for the full price, free continuations, idempotent replay, restart recovery and one settlement', async () => {
  const expansion = accounts.wallet.expansion;
  const db = Reflect.get(expansion, 'db');
  const originalDraw = Reflect.get(expansion, 'draw');
  const seeded = cascadeRandom(20261206);
  let draws = 0;
  Reflect.set(expansion, 'draw', (max: number) => { draws++; return seeded(max); });
  const client = new ExpansionClient(2), checked = (s: unknown) => Reflect.get(client, 'checkedSession').call(client, s);
  const operate = (account: string, op: unknown, heatwave = true) => expansion.operate(account, op, ...flags as any, heatwave);
  const active = (account: string, heatwave = true) => expansion.active(account, ...activeFlags as any, heatwave);
  try {
    for (const [mode, stake, price] of [['heist', '10', 700], ['bank', '23', 920], ['hot', '11', 17], ['normal', '10', 10]] as const) {
      const { account } = await player(), id = account.id, other = await player();
      const before = await demoBalanceUnits(db, id);
      const start = { id: randomUUID(), gameId: HEATWAVE_GAME, action: 'start', stakeUnits: stake, stakePolicyVersion: 1, settings: { heatwave: { mode } } };
      const { stakePolicyVersion: _p, ...legacy } = start;
      await assert.rejects(operate(id, legacy), { status: 409 });
      await assert.rejects(operate(id, start, false), { status: 409 });
      await assert.rejects(operate(id, { ...start, stakeUnits: '10001' }), { status: 400 });
      await assert.rejects(operate(id, { ...start, settings: { heatwave: { mode: 'turbo' } } }), { status: 400 });
      assert.equal(await demoBalanceUnits(db, id), before);
      let reply: any = await operate(id, start);
      assert(checked(reply.session), 'the real client accepts the started session');
      assert.equal(reply.session.spentUnits, String(price));
      assert.equal(reply.session.stakeUnits, stake);
      const settledAtOnce = reply.session.state === 'settled' ? Number(reply.session.returnedUnits) : 0;
      assert.equal(await demoBalanceUnits(db, id), before - price + settledAtOnce);
      const count = draws, again: any = await operate(id, start);
      assert(again.replayed); assert.equal(draws, count); assert.deepEqual(again.session, reply.session);
      assert.equal(await demoBalanceUnits(db, id), before - price + settledAtOnce);
      assert.deepEqual((await active(id, false)).sessions.filter((s: any) => s.gameId === HEATWAVE_GAME), []);
      // A fresh store over the same database recovers the same saved round.
      const restarted = new DemoExpansionStore(db, (a: string) => accounts.wallet.snapshot(a), Promise.resolve(), async () => {}, Reflect.get(expansion, 'draw'), () => Date.now(), undefined, () => 2);
      await restarted.ready;
      const recovered: any = await restarted.active(id, ...activeFlags as any, true);
      assert.deepEqual(recovered.sessions.find((s: any) => s.id === start.id), reply.session);
      let steps = 0;
      while (reply.session.state === 'active') {
        assert(steps++ < 10);
        assert.equal(reply.session.precision, undefined, 'no future precision ticket is exposed');
        const v = reply.session.view.heatwave, prior = await demoBalanceUnits(db, id);
        const move = v.phase === 'crew'
          ? { id: randomUUID(), gameId: HEATWAVE_GAME, action: 'move', sessionId: start.id, move: HW_MOVE_CREW, revision: v.revision, picks: [steps % 6] }
          : { id: randomUUID(), gameId: HEATWAVE_GAME, action: 'move', sessionId: start.id, move: steps % 2 ? HW_MOVE_CONTINUE : HW_MOVE_LEAVE, revision: v.revision };
        await assert.rejects(operate(other.account.id, move), { status: 404 });
        await assert.rejects(operate(id, { ...move, id: randomUUID(), revision: v.revision + 1 }), { status: 409 });
        reply = await operate(id, move);
        assert(checked(reply.session));
        const repeated: any = await operate(id, move);
        assert(repeated.replayed); assert.deepEqual(repeated.session, reply.session);
        if (reply.session.state === 'active') assert.equal(await demoBalanceUnits(db, id), prior, 'continuations are free');
      }
      const s = reply.session;
      assert(s.precision, 'the settled round carries its final precision receipt');
      assert.equal(s.spentUnits, String(price));
      assert.equal(await demoBalanceUnits(db, id), before - price + Number(s.returnedUnits));
      assert.equal(await demoReservedUnits(db, id), 0);
      const settledDraws = draws;
      await assert.rejects(operate(id, { id: randomUUID(), gameId: HEATWAVE_GAME, action: 'move', sessionId: start.id, move: HW_MOVE_LEAVE, revision: s.view.heatwave.revision }), { status: 409 });
      assert.equal(draws, settledDraws);
    }
  } finally { Reflect.set(expansion, 'draw', originalDraw); }
});
