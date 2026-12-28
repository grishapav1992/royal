import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { ROYAL_STAKE_LIMIT_HEADER } from '../src/shared/gameStakes';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { DEAD_OR_GOLD_CLIENT_HEADER, DEAD_OR_GOLD_GAME as gameId, DG_SHOOT } from '../src/shared/deadOrGoldRound';
import { isUnpublishedArcadeGame, isPlatformGame } from '../src/shared/arcadeCatalog';
import { ExpansionClient } from '../src/wallet/ExpansionClient';
import { DemoExpansionStore } from '../server/demoExpansion';
import { demoBalanceUnits, demoReservedUnits } from '../server/demoWalletAmounts';

process.env.AUTH_DB_PATH = ':memory:';
const { accounts } = await import('../server/accounts');
const { installDemoWallet } = await import('../server/demoWalletRoutes');
test.after(() => accounts.close());

const db = Reflect.get(accounts.wallet.expansion, 'db');
const flags = [2, true, true, true, true, true, true, true, true, 2, 4, true, true, 2, 2, 2, true, false, false, false, false] as const;
const activeFlags = [true, true, true, true, true, true, true, 2, 4, true, true, 2, 2, 2, true, false, false, false, false] as const;
const start = (mode: string, stakeUnits = '10') => ({
  id: randomUUID(), gameId, action: 'start', stakeUnits, stakePolicyVersion: 1, settings: { deadOrGold: { mode } },
});
const shot = (sessionId: string, revision: number, index: number) => ({
  id: randomUUID(), gameId, action: 'move', move: DG_SHOOT, sessionId, revision, picks: [index],
});
const client = new ExpansionClient(2);
const valid = (reply: unknown, op: unknown) => Reflect.get(client, 'valid').call(client, reply, op);
async function player() {
  const identity = await accounts.login('dg-' + randomUUID() + '@example.test', 'Royal-virtual-test-2026!');
  await accounts.wallet.operate(identity.account.id, { id: randomUUID(), kind: 'deposit', amount: 50 });
  return identity;
}
const store = (draw: (max: number) => number) => new DemoExpansionStore(
  db, id => accounts.wallet.snapshot(id), Promise.resolve(), async () => {}, draw,
);

test('Royal HTTP accepts each paid mode once, hides it from old clients and restores free shots', async () => {
  assert(!isUnpublishedArcadeGame(gameId));
  assert(isPlatformGame(gameId));
  const { account: { id }, token } = await player();
  const common = { Cookie: 'royal_session=' + token, [WALLET_ACCOUNT_HEADER]: id,
    'Content-Type': 'application/json', [ROYAL_STAKE_LIMIT_HEADER]: '1' };
  const headers = { ...common, [DEAD_OR_GOLD_CLIENT_HEADER]: '1' };
  const app = express();
  installDemoWallet(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/api/demo-wallet/expansion';
    const post = (body: unknown) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const before = await demoBalanceUnits(db, id);
    for (const mode of ['buy', 'normal']) {
      const legacy = await fetch(url, { method: 'POST', headers: common, body: JSON.stringify(start(mode)) });
      assert.equal(legacy.status, 409);
    }
    assert.equal(await demoBalanceUnits(db, id), before);
    assert.equal(await demoReservedUnits(db, id), 0);
    const op = start('buy');
    const first = await post(op);
    assert.equal(first.status, 200);
    const accepted = await first.json() as any;
    assert(valid(accepted, op));
    assert.equal(accepted.session.state, 'active');
    assert.equal(accepted.session.spentUnits, '1000');
    assert.equal(accepted.replayed, false);
    const retry = await post(op);
    assert.equal(retry.status, 200);
    const replay = await retry.json() as any;
    assert.equal(replay.replayed, true);
    assert.deepEqual(replay.session, accepted.session);
    const old = await (await fetch(url, { headers: common })).json() as any;
    assert(!old.sessions.some((s: any) => s.gameId === gameId));
    const current = await (await fetch(url, { headers })).json() as any;
    assert.deepEqual(current.sessions, [accepted.session]);
    assert.equal(await demoBalanceUnits(db, id), before - 1000);
    let session = accepted.session;
    for (let i = 0; i < 8 && session.state === 'active'; i++) {
      const move = shot(op.id, i + 1, i);
      const response = await post(move);
      assert.equal(response.status, 200);
      const reply = await response.json() as any;
      assert(valid(reply, move));
      session = reply.session;
      assert(!('engine' in session));
      if (session.state === 'active') assert.equal(await demoBalanceUnits(db, id), before - 1000);
    }
    assert.equal(session.state, 'settled');
    assert(session.view.deadOrGold.round.shots.length >= 6);
    const after = before - 1000 + Number(session.returnedUnits);
    assert.equal(await demoBalanceUnits(db, id), after);
    assert.equal(await demoReservedUnits(db, id), 0);
    const ordinary = start('normal');
    const spin = await post(ordinary);
    assert.equal(spin.status, 200);
    const result = await spin.json() as any;
    assert(valid(result, ordinary));
    assert.equal(result.session.spentUnits, '10');
    const repeated = await (await post(ordinary)).json() as any;
    assert.equal(repeated.replayed, true);
    assert.deepEqual(repeated.session, result.session);
    assert.equal(await demoBalanceUnits(db, id), after - 10 + Number(result.session.returnedUnits));
  } finally { server.close(); }
});

test('reject invalid prices, incompatible clients and insufficient funds before drawing', async () => {
  const { account: { id } } = await player();
  const wallet = store(() => { throw Error('A rejected start drew a result'); });
  const op = start('buy');
  await assert.rejects(wallet.operate(id, op, ...flags, false), { status: 409 });
  const { stakePolicyVersion, ...legacy } = op;
  await assert.rejects(wallet.operate(id, legacy, ...flags, true), { status: 409 });
  for (const bad of [start('buy', '9'), start('normal', '10001'), start('double'), { ...op, priceUnits: '10' }]) {
    await assert.rejects(wallet.operate(id, bad, ...flags, true), { status: 400 });
  }
  await assert.rejects(wallet.operate(id, start('buy', '51'), ...flags, true), { status: 409 });
  assert.equal(await demoBalanceUnits(db, id), 5000);
  assert.equal(await demoReservedUnits(db, id), 0);
});

test('ten-cent gallery and fractional manual stake settle once, retaining the original precision ticket', async () => {
  const { account: { id } } = await player();
  let calls = 0;
  const wallet = store(() => { calls++; return 0; });
  for (const cents of [10, 11]) {
    const op = start('normal', String(cents));
    const before = await demoBalanceUnits(db, id);
    const accepted = await wallet.operate(id, op, ...flags, true);
    assert(valid(accepted, op));
    assert.equal(accepted.session.state, 'settled');
    assert.equal(accepted.session.spentUnits, String(cents));
    if (cents === 11) assert.notEqual(accepted.session.precision?.denominator, '1');
    const after = before - cents + Number(accepted.session.returnedUnits);
    assert.equal(await demoBalanceUnits(db, id), after);
    const mark = calls;
    const retry = await wallet.operate(id, op, ...flags, true);
    assert.deepEqual(retry.session, accepted.session);
    assert.equal(calls, mark);
    assert.equal(await demoBalanceUnits(db, id), after);
    const invalid = structuredClone(retry);
    invalid.session.returnedUnits = '12345';
    assert(!valid(invalid, op));
  }
});
test('restart and racing retries preserve the hidden layout, one debit, one capped payout and no extra shots', async () => {
  const { account: { id } } = await player();
  const other = (await player()).account.id;
  for (const mode of ['buy', 'normal']) {
    const before = await demoBalanceUnits(db, id), price = mode === 'buy' ? 1000 : 10;
    const tape = mode === 'buy' ? [] : [0, 0, 0, 0, 0, 99, 0, 999];
    let calls = 0;
    let wallet = store(n => { calls++; return tape.shift() ?? n - 1; });
    const run = (op: unknown) => wallet.operate(id, op, ...flags, true);
    const op = start(mode);
    const [a, b] = await Promise.all([run(op), run(op)]);
    assert.notEqual(a.replayed, b.replayed);
    assert.deepEqual(a.session, b.session);
    assert(valid(a, op) && valid(b, op));
    const mark = calls;
    assert.equal(a.session.state, 'active');
    assert.equal(a.session.returnedUnits, '0');
    assert.equal(await demoReservedUnits(db, id), 100000);
    assert.equal(await demoBalanceUnits(db, id), before - price);
    assert(!JSON.stringify(a).includes('"engine"'));
    assert(!JSON.stringify(a).includes('"deck"'));
    assert.deepEqual(a.session.view.deadOrGold?.round.shots, []);
    if (mode === 'buy') assert.deepEqual(a.session.view.deadOrGold?.round.draws, []);
    await assert.rejects(run({ ...op, stakeUnits: '20' }), { status: 409 });
    await assert.rejects(run(start(mode)), { status: 409 });
    await assert.rejects(wallet.operate(other, shot(op.id, 1, 0), ...flags, true), { status: 404 });
    assert.equal(calls, mark);
    let last = a;
    const picks = [10, 11, 6, 0, 1, 7, 8, 9];
    const prizes = ['cartridge', 'cartridge', 1250, 1, 2, 'double', 'double', 'double'];
    for (const [i, index] of picks.entries()) {
      wallet = store(() => { throw Error('A free shot or retry redrew a settled outcome'); });
      const reopen = await wallet.active(id, ...activeFlags, true);
      assert.deepEqual(reopen.sessions.find(s => s.id === op.id), last.session);
      assert.equal(await demoBalanceUnits(db, id), before - price);
      assert.equal(last.session.precision, undefined);
      const move = shot(op.id, i + 1, index);
      await assert.rejects(run({ ...move, revision: i === 0 ? 2 : i }), { status: 409 });
      if (i > 0) await assert.rejects(run(shot(op.id, i + 1, picks[0])), { status: 409 });
      const [x, y] = await Promise.all([run(move), run(move)]);
      assert.notEqual(x.replayed, y.replayed);
      assert.deepEqual(x.session, y.session);
      assert(valid(x, move) && valid(y, move));
      assert.deepEqual(x.session.view.deadOrGold?.round.shots[i], { index, prize: prizes[i] });
      assert.equal(x.session.spentUnits, String(price));
      assert.equal(x.session.view.deadOrGold?.remaining, Math.min(6, 7 - i));
      last = x;
    }
    assert.equal(last.session.state, 'settled');
    assert.equal(last.session.returnedUnits, '100000');
    assert.equal(await demoReservedUnits(db, id), 0);
    assert.equal(await demoBalanceUnits(db, id), before - price + 100000);
    await assert.rejects(run(shot(op.id, 8, 4)), { status: 409 });
    const retry = await run(op);
    assert(valid(retry, op));
    assert.deepEqual(retry.session, last.session);
    const rows = await db.prepare('SELECT entry_type FROM demo_ledger WHERE account_id=? AND operation_id IN (SELECT id FROM demo_casino_requests WHERE account_id=? AND session_id=?)').all(id, id, op.id);
    assert.deepEqual(rows.map((r: any) => r.entry_type).sort(), ['bet', 'win']);
  }
});
