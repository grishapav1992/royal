import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { ROYAL_STAKE_LIMIT_HEADER } from '../src/shared/gameStakes';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { MIRA_BAR_CLIENT_HEADER, MIRA_BAR_GAME, MB_RULES_VERSION, readMiraBar } from '../src/shared/miraBarRound';
import { ExpansionClient } from '../src/wallet/ExpansionClient';
import { DemoExpansionStore } from '../server/demoExpansion';
import { demoBalanceUnits, demoReservedUnits } from '../server/demoWalletAmounts';
// @ts-expect-error The seeded generator is a checked JavaScript qualification module.
import { cascadeRandom } from '../scripts/game-math/rtp-temple-cascade-model.mjs';
import { acceptMiraBarV1Round } from '../scripts/game-math/mira-bar-history';

process.env.AUTH_DB_PATH = ':memory:';
const { accounts } = await import('../server/accounts');
const { installDemoWallet } = await import('../server/demoWalletRoutes');

test.after(() => accounts.close());

// Client capability flags up to HEATWAVE (dragon path and HEATWAVE off); the Mira Bar flag follows them:
// 2 is the current host (rules 1 and 2), true an older host that only knows rules 1, false no Mira Bar at all.
const flags = [2, true, true, true, true, true, true, true, true, 2, 4, true, true, 2, 2, 2, true, false, false] as const;
const activeFlags = [true, true, true, true, true, true, true, 2, 4, true, true, 2, 2, 2, true, false, false] as const;

async function player(amount = 50) {
  const identity = await accounts.login(`mira-bar-${randomUUID()}@example.test`, 'Royal-virtual-test-2026!');
  await accounts.wallet.operate(identity.account.id, { id: randomUUID(), kind: 'deposit', amount });
  return identity;
}
const start = (stakeUnits = '10') => ({ id: randomUUID(), gameId: MIRA_BAR_GAME, action: 'start' as const, stakeUnits, stakePolicyVersion: 1 as const, settings: {} });
type Mira = boolean | 2;

test('HTTP: a published «Бар Миры» round debits ten cents once, and a repeated request replays without a second debit', async () => {
  const identity = await player();
  const headers = { Cookie: `royal_session=${identity.token}`, [WALLET_ACCOUNT_HEADER]: identity.account.id,
    'Content-Type': 'application/json', [MIRA_BAR_CLIENT_HEADER]: '2', 'X-Royal-Card-Rules': '2', [ROYAL_STAKE_LIMIT_HEADER]: '1' };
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
    const body = JSON.stringify(start());
    const res = await fetch(url, { method: 'POST', headers, body });
    assert.equal(res.status, 200);
    const reply: any = await res.json();
    assert.equal(reply.session.gameId, MIRA_BAR_GAME);
    assert.equal(reply.session.spentUnits, '10');
    assert.equal(reply.session.state, 'settled', 'the whole round, bonus included, settles in the start');
    assert.equal(reply.session.rulesVersion, MB_RULES_VERSION); assert.equal(reply.session.view.miraBar.round.version, 2);
    const after = await demoBalanceUnits(db, identity.account.id);
    assert.equal(after, before - 10 + Number(reply.session.returnedUnits));
    const again = await fetch(url, { method: 'POST', headers, body });
    assert.equal(again.status, 200);
    assert.equal(((await again.json()) as any).session.id, reply.session.id);
    assert.equal(await demoBalanceUnits(db, identity.account.id), after);
    // A page with the older host (rules 1 only) is refused a new round without a debit and does not see the rules 2 round.
    const old = { ...headers, [MIRA_BAR_CLIENT_HEADER]: '1' };
    const refused = await fetch(url, { method: 'POST', headers: old, body: JSON.stringify(start()) });
    assert.equal(refused.status, 409);
    assert.match(((await refused.json()) as any).error, /Обнови страницу для игры «Бар Миры»\. Ставка не списана\./);
    assert.equal(await demoBalanceUnits(db, identity.account.id), after);
    const replayedOld = await fetch(url, { method: 'POST', headers: old, body });
    assert.equal(replayedOld.status, 409, 'an older host cannot replay a rules 2 round');
    const listedOld: any = await (await fetch(url, { headers: old })).json();
    assert.deepEqual(listedOld.sessions.filter((x: any) => x.gameId === MIRA_BAR_GAME), []);
    const listed: any = await (await fetch(url, { headers })).json();
    assert.equal(listed.sessions.find((x: any) => x.gameId === MIRA_BAR_GAME)?.id, reply.session.id);
    assert.equal(await demoBalanceUnits(db, identity.account.id), after);
  } finally { server.close(); }
});

test('wallet: one debit, the whole round in the start, idempotent replay, restart recovery and one settlement', async () => {
  const expansion = accounts.wallet.expansion;
  const db = Reflect.get(expansion, 'db');
  const originalDraw = Reflect.get(expansion, 'draw');
  const seeded = cascadeRandom(20261208);
  let draws = 0;
  Reflect.set(expansion, 'draw', (max: number) => { draws++; return seeded(max); });
  const client = new ExpansionClient(2), checked = (s: unknown) => Reflect.get(client, 'checkedSession').call(client, s);
  const operate = (account: string, op: unknown, miraBar: Mira = 2) => expansion.operate(account, op, ...flags as any, miraBar);
  const active = (account: string, miraBar: Mira = 2) => expansion.active(account, ...activeFlags as any, miraBar);
  try {
    let id = (await player(1000)).account.id;
    let bonusRounds = 0, rounds = 0;
    for (const stake of ['10', '37', '100', '10000']) {
      const before = await demoBalanceUnits(db, id), op = start(stake);
      const { stakePolicyVersion: _p, ...legacy } = op;
      await assert.rejects(operate(id, legacy), { status: 409 });
      await assert.rejects(operate(id, op, false), { status: 409 });
      // An older host that only replays rules 1 is refused a new rules 2 round before any draw.
      const count = draws;
      await assert.rejects(operate(id, op, true), { status: 409, message: /Бар Миры/ });
      assert.equal(draws, count);
      await assert.rejects(operate(id, { ...op, settings: { buy: true } }), { status: 400 });
      assert.equal(await demoBalanceUnits(db, id), before);
    }
    await assert.rejects(operate(id, start('10001')), { status: 400 });
    await assert.rejects(operate(id, start('9')), { status: 400 });
    // Play until the sample holds bonus rounds; every round must settle in its start.
    // A fresh player every 100 rounds stays under the per-minute move limit.
    while (bonusRounds < 2) {
      assert(rounds++ < 3000, 'the seeded sample must reach the bonus');
      if (rounds % 100 === 0) id = (await player(1000)).account.id;
      const stake = String(10 + (rounds * 131) % 200), op = start(stake);
      const before = await demoBalanceUnits(db, id);
      const reply: any = await operate(id, op);
      const s = reply.session;
      assert(checked(s), 'the real client accepts the settled session');
      assert.equal(s.state, 'settled'); assert.deepEqual(s.view.actions, []);
      assert(s.precision, 'the settled round carries its final precision receipt');
      assert.equal(s.spentUnits, stake); assert.equal(s.stakeUnits, stake);
      assert.equal(s.rulesVersion, MB_RULES_VERSION); assert.equal(s.view.miraBar.round.version, MB_RULES_VERSION);
      assert.equal(await demoBalanceUnits(db, id), before - Number(stake) + Number(s.returnedUnits));
      assert.equal(await demoReservedUnits(db, id), 0);
      const replay = readMiraBar(s.view.miraBar.round);
      assert(BigInt(s.returnedUnits) >= BigInt(replay.baseCreditUnits));
      if (replay.play.bonus) {
        bonusRounds++;
        const count = draws, again: any = await operate(id, op);
        assert(again.replayed); assert.equal(draws, count); assert.deepEqual(again.session, s);
        assert.equal(await demoBalanceUnits(db, id), before - Number(stake) + Number(s.returnedUnits));
        assert.deepEqual((await active(id, false)).sessions.filter((x: any) => x.gameId === MIRA_BAR_GAME), []);
        assert.deepEqual((await active(id, true)).sessions.filter((x: any) => x.gameId === MIRA_BAR_GAME), [], 'an older host never receives a rules 2 round');
        await assert.rejects(operate(id, op, true), { status: 409 });
        // A fresh store over the same database recovers the same saved round.
        const restarted = new DemoExpansionStore(db, (a: string) => accounts.wallet.snapshot(a), Promise.resolve(), async () => {}, Reflect.get(expansion, 'draw'), () => Date.now(), undefined, () => 2);
        await restarted.ready;
        const recovered: any = await restarted.active(id, ...activeFlags as any, 2);
        assert.deepEqual(recovered.sessions.find((x: any) => x.id === op.id), s);
        // The round has no moves: a move is malformed, and nothing is drawn or paid.
        const settledDraws = draws, balance = await demoBalanceUnits(db, id);
        await assert.rejects(operate(id, { id: randomUUID(), gameId: MIRA_BAR_GAME, action: 'move', sessionId: op.id, move: 'mira-bar-spin', revision: 1 }), { status: 400 });
        assert.equal(draws, settledDraws); assert.equal(await demoBalanceUnits(db, id), balance);
        const entries = await db.prepare("SELECT entry_type,count(*) AS n FROM demo_ledger WHERE account_id=? AND operation_id=? GROUP BY entry_type").all(id, op.id);
        assert.equal(Number(entries.find((e: any) => e.entry_type === 'bet')!.n), 1);
        assert(Number(entries.find((e: any) => e.entry_type === 'win')?.n ?? 0) <= 1);
      }
    }
  } finally { Reflect.set(expansion, 'draw', originalDraw); }
});

test('rules 1: an accepted round keeps its rules, credit and receipt; it replays and stays readable for both hosts', async () => {
  const expansion = accounts.wallet.expansion;
  const db = Reflect.get(expansion, 'db');
  const originalDraw = Reflect.get(expansion, 'draw');
  const seeded = cascadeRandom(20261210);
  let draws = 0;
  const draw = (max: number) => { draws++; return seeded(max); };
  Reflect.set(expansion, 'draw', draw);
  const client = new ExpansionClient(2), checked = (s: unknown) => Reflect.get(client, 'checkedSession').call(client, s);
  const operate = (account: string, op: unknown, miraBar: Mira) => expansion.operate(account, op, ...flags as any, miraBar);
  const active = (account: string, miraBar: Mira) => expansion.active(account, ...activeFlags as any, miraBar);
  try {
    let bonuses = 0;
    for (let i = 0; i < 400 && (i < 6 || bonuses < 1); i++) {
      const id = (await player(1000)).account.id, op = start(String(10 + (i * 97) % 500));
      const before = await demoBalanceUnits(db, id);
      // The round was accepted by the rules 1 server; the current store settles and reads it.
      const result = await acceptMiraBarV1Round(expansion, db, id, op, draw, Date.now());
      if (result.play.bonus) bonuses++;
      const saved: any = (await active(id, 2)).sessions.find((x: any) => x.id === op.id);
      assert(saved && checked(saved), 'the current client accepts the rules 1 round');
      assert.equal(saved.rulesVersion, 1); assert.equal(saved.view.miraBar.round.version, 1);
      assert.equal(saved.state, 'settled'); assert(saved.precision, 'the rules 1 round carries its precision receipt');
      assert(BigInt(saved.returnedUnits) >= BigInt(result.baseCreditUnits));
      assert.equal(await demoBalanceUnits(db, id), before - Number(op.stakeUnits) + Number(saved.returnedUnits));
      // The older host still reads it, and both hosts replay the operation without drawing or paying again.
      assert.deepEqual((await active(id, true)).sessions.find((x: any) => x.id === op.id), saved);
      for (const miraBar of [2, true] as const) {
        const count = draws, again: any = await operate(id, op, miraBar);
        assert(again.replayed); assert.equal(draws, count); assert.deepEqual(again.session, saved);
      }
      assert.equal(await demoBalanceUnits(db, id), before - Number(op.stakeUnits) + Number(saved.returnedUnits));
      // A fresh store recovers it unchanged.
      const restarted = new DemoExpansionStore(db, (a: string) => accounts.wallet.snapshot(a), Promise.resolve(), async () => {}, draw, () => Date.now(), undefined, () => 2);
      await restarted.ready;
      assert.deepEqual((await restarted.active(id, ...activeFlags as any, 2)).sessions.find((x: any) => x.id === op.id), saved);
      const entries = await db.prepare("SELECT entry_type,count(*) AS n FROM demo_ledger WHERE account_id=? AND operation_id=? GROUP BY entry_type").all(id, op.id);
      assert.equal(Number(entries.find((e: any) => e.entry_type === 'bet')!.n), 1);
      assert.equal(Number(entries.find((e: any) => e.entry_type === 'win')!.n), 1);
      // The next round of the same player is a rules 2 round; the older host is refused it without a debit.
      const balance = await demoBalanceUnits(db, id), next = start('10');
      await assert.rejects(operate(id, next, true), { status: 409 });
      assert.equal(await demoBalanceUnits(db, id), balance);
      const fresh: any = await operate(id, next, 2);
      assert.equal(fresh.session.rulesVersion, 2); assert(checked(fresh.session));
      // The older host now sees no Mira Bar round (the newest is rules 2); the current host sees the newest one.
      assert.deepEqual((await active(id, true)).sessions.filter((x: any) => x.gameId === MIRA_BAR_GAME), []);
      assert.equal((await active(id, 2)).sessions.find((x: any) => x.gameId === MIRA_BAR_GAME)?.id, next.id);
    }
    assert(bonuses >= 1, 'the sample must include a rules 1 bonus');
  } finally { Reflect.set(expansion, 'draw', originalDraw); }
});
