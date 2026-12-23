import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../server/database';
import { DemoWalletStore } from '../server/demoWallet';
import { VirtualPvpLedger } from '../server/pvp/virtual-wallet';
import { PvpStore } from '../server/pvp/store';
import { PvpRoom } from '../server/pvp/room';
import { Activities } from '../server/activities';
import { virtualPvpCommand } from '../server/pvp/virtual-service';
import { VIRTUAL_PVP_SCOPE, type PvpGameId, type PvpSnapshot } from '../src/shared/pvp';
import { gameTable, tableEntry, tableSeat, tablesOf, tableOfSeat } from '../src/shared/gameTables';
import { activityHall } from '../src/shared/world';

async function fixture(players: number) {
  const db = new PostgresDatabase(':memory:'), ids = Array.from({ length: players }, () => randomUUID());
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  for (const id of ids) await db.prepare('INSERT INTO accounts VALUES(?)').run(id);
  const common = new DemoWalletStore(db); await common.ready;
  for (const id of ids) await common.operate(id, { id: randomUUID(), kind: 'deposit', amount: 200 });
  const store = new PvpStore(new VirtualPvpLedger(db, common)); await store.ready;
  let now = Date.now();
  const actor = (side: number, roomId = 'room') => ({ accountId: ids[side], name: 'Игрок ' + side, roomId });
  const people = (offline: number[] = [], sides = ids.map((_, i) => i)) => sides.map(side => ({ accountId: ids[side], name: 'Игрок ' + side, connected: !offline.includes(side), available: true }));
  return { db, ids, common, store, actor, people, now: () => now, close: () => db.close(),
    balance: async (side: number) => (await common.snapshot(ids[side])).balance,
    pass: async (seconds: number, offline: number[] = []) => { for (let i = 0; i < seconds; i++) { now += 1000; await store.syncRoom('room', people(offline), now); } },
    command: (side: number, request: object, roomId = 'room') => store.command(actor(side, roomId), { id: randomUUID(), ...request }, now),
    match: async (side: number) => (await store.snapshot(actor(side), now)).active!,
    start: async function (gameId: PvpGameId, a = 0, b = 1, stakeUnits = '1000000') {
      await store.syncRoom('room', people(), now);
      const id = (await this.command(a, { action: 'create', gameId, stakeUnits, targetId: null })).active!.id;
      await this.command(b, { action: 'accept', challengeId: id });
      for (const side of [a, b]) await this.command(side, { action: 'ready', challengeId: id });
      return id;
    } };
}

test('repeated drops share one minute of absence, so a losing player cannot stall chess', async () => {
  const c = await fixture(2); try {
    await c.start('chess');
    for (let i = 0; i < 2; i++) { await c.pass(25, [1]); await c.pass(2); assert.equal((await c.match(0)).status, 'playing'); }
    await c.pass(15, [1]);
    const match = await c.match(0);
    assert.deepEqual([match.status, match.reason, match.winnerId], ['finished', 'disconnect', c.ids[0]]);
  } finally { await c.close(); }
});
test('a card player who drops near the deadline keeps the remaining turn time, and the opponent waits', async () => {
  const c = await fixture(2); try {
    const id = await c.start('durak'), view = (await c.store.snapshot(c.actor(0), c.now())).cards!, turn = view.actor;
    await c.pass(55);
    await c.pass(40, [turn]);
    assert.equal((await c.match(0)).status, 'playing');
    const away = (await c.store.snapshot(c.actor(1 - turn), c.now())).cards!;
    await assert.rejects(c.command(1 - turn, { action: 'move', challengeId: id, revision: away.revision, move: { kind: 'take' } }), /приостановлена/);
    await c.pass(3); assert.equal((await c.match(0)).status, 'playing');
    await c.pass(5);
    const match = await c.match(0); assert.deepEqual([match.reason, match.winnerId], ['timeout', c.ids[1 - turn]]);
  } finally { await c.close(); }
});
test('the longer absence loses even if the opponent blinks at the end; one shared outage refunds both', async () => {
  const c = await fixture(4); try {
    await c.start('chess', 0, 1); await c.start('pool', 2, 3);
    await c.pass(40, [1]); await c.pass(18, [1, 2, 3]); await c.pass(4, [0, 1, 2, 3]);
    let match = await c.match(0); assert.deepEqual([match.status, match.winnerId], ['finished', c.ids[0]]);
    await c.pass(40, [0, 1, 2, 3]);
    match = await c.match(2); assert.deepEqual([match.status, match.reason, match.winnerId], ['cancelled', 'server', null]);
    assert.equal(await c.balance(2), 200); assert.equal(await c.balance(3), 200);
  } finally { await c.close(); }
});
test('entering another room returns an unstarted stake at once and allows a new challenge', async () => {
  const c = await fixture(2); try {
    await c.store.syncRoom('room', c.people(), c.now());
    await c.command(0, { action: 'create', gameId: 'chess', stakeUnits: '1000000', targetId: null });
    assert.equal(await c.balance(0), 199);
    await c.store.syncRoom('room', c.people([], [1]), c.now() + 1000);
    await c.store.syncRoom('second', c.people([], [0]), c.now() + 1000);
    assert.equal(await c.balance(0), 200);
    assert.equal((await c.command(0, { action: 'create', gameId: 'pool', stakeUnits: '1000000', targetId: null }, 'second')).active!.status, 'open');
  } finally { await c.close(); }
});
test('an unchanged hall sends nothing; a balance change reaches only its owner', async () => {
  const c = await fixture(3); try {
    const sync = (seconds: number, refresh = false) => c.store.syncRoom('room', c.people(), c.now() + seconds * 1000, { changedOnly: true, refresh });
    assert.equal((await sync(0)).length, 3); assert.equal((await sync(1)).length, 0); assert.equal((await sync(2, true)).length, 3);
    await c.common.operate(c.ids[1], { id: randomUUID(), kind: 'deposit', amount: 5 });
    const changed = await sync(3); assert.deepEqual(changed.map(row => row.accountId), [c.ids[1]]);
    assert.equal(changed[0].snapshot.wallet.balanceUnits, '205000000');
    assert.equal((await sync(31)).length, 3);
    await c.command(0, { action: 'create', gameId: 'chess', stakeUnits: '1000000', targetId: null });
    assert.equal((await sync(32)).length, 3);
  } finally { await c.close(); }
});

async function hall(game: 'pool' | 'chess' | 'hockey', players: number) {
  const c = await fixture(players), real = Date.now; let now = real(); Date.now = () => now;
  const visitors = c.ids.map((_, i) => ({ hall: activityHall(game) as string, x: 1100, y: 640, playing: false, connected: true, activity: '', ears: false, seat: '', action: 'idle', facing: 'down', moving: false }));
  const direct: { id: string; value: any }[] = [], sent = new Map<string, PvpSnapshot>(), errors: string[] = [];
  const activities = new Activities(id => visitors[Number(id)], () => {}, () => {}, () => {}, () => now, undefined, undefined, (id, _type, value) => direct.push({ id, value: structuredClone(value) }));
  const room = new PvpRoom({ roomId: () => 'room', activities, people: () => visitors.map((p, i) => ({ sessionId: String(i), accountId: c.ids[i], name: 'Игрок ' + i, hall: p.hall, x: p.x, y: p.y, connected: p.connected, available: !p.playing, seat: p.seat })),
    seat: (id, seat) => { const at = tableOfSeat(seat)!, { x, y } = tableSeat(at.table, at.side); Object.assign(visitors[Number(id)], { seat, x, y, hall: 'tables' }); },
    stand: id => { visitors[Number(id)].seat = ''; },
    send: (id, type, value) => { if (type === 'pvp') sent.set(id, value as PvpSnapshot); else if (type === 'pvp-result') errors.push((value as { error: string }).error); } }, virtualPvpCommand(c.store));
  const tick = async () => { room.tick(); await (room as unknown as { queue: Promise<unknown> }).queue; };
  const command = async (side: number, request: object) => { await room.command(String(side), { id: randomUUID(), walletScope: VIRTUAL_PVP_SCOPE, ...request }); return sent.get(String(side))!; };
  await tick();
  return { ...c, visitors, activities, room, direct, errors, tick, command, active: async (side: number) => (await c.store.snapshot(c.actor(side), now)).active!,
    pass: async (seconds: number) => { for (let i = 0; i < seconds; i++) { now += 1000; await tick(); } },
    start: async (a: number, b: number) => {
      const table = tablesOf(game)[Math.floor(a / 2)]!; Object.assign(visitors[a], tableEntry(table));
      const id = (await command(a, { action: 'invite', gameId: game, stakeUnits: '1000000', targetId: null, table: table.id })).active!.id;
      const { table: held } = (await command(b, { action: 'accept', challengeId: id })).active!; assert.equal(held, table.id);
      Object.assign(visitors[b], tableSeat(gameTable(held)!, 1).entry);
      for (const side of [a, b]) await command(side, { action: 'duel-ready', challengeId: id, termsRevision: 0 });
      return id;
    }, close: async () => { room.stop(); Date.now = real; await c.close(); } };
}
test('dropping during the opponent\'s pool turn neither wins nor consumes the shot clock', async () => {
  const c = await hall('pool', 2); try {
    await c.start(0, 1); await c.pass(10);
    c.visitors[1].connected = false; c.room.dropped('1'); await c.pass(52);
    c.visitors[1].connected = true; await c.pass(5);
    assert.equal((await c.active(0)).status, 'playing');
    await c.pass(50);
    const match = await c.active(0); assert.deepEqual([match.status, match.winnerId], ['finished', c.ids[1]]);
  } finally { await c.close(); }
});
test('two pairs play chess at the same time on separate boards and settle separately', async () => {
  const c = await hall('chess', 4); try {
    const first = await c.start(0, 1), second = await c.start(2, 3);
    assert.deepEqual(c.errors, []); assert.deepEqual([...c.activities.wagers.keys()], ['chess:' + first, 'chess:' + second]);
    c.direct.length = 0;
    c.activities.handle('2', { type: 'chess-move', from: 'e2', to: 'e4' });
    assert.deepEqual(c.direct.map(row => row.id), ['2', '3']); assert.equal(c.direct[0].value.chess.last.to, 'e4');
    assert.equal(c.activities.snapshot('3').chess.last!.to, 'e4'); assert.equal(c.activities.snapshot('0').chess.last, null);
    // Neither pair plays on the shared board of the hall any more.
    for (const id of ['0', '2']) assert.equal(c.activities.updateFor(id, { patch: true, chess: { check: false } }), undefined);
    c.activities.handle('3', { type: 'chess-resign' }); await c.pass(2);
    assert.equal((await c.active(2)).winnerId, c.ids[2]); assert.equal((await c.active(0)).status, 'playing');
    assert.deepEqual([...c.activities.wagers.keys()], ['chess:' + first]); assert.equal(c.visitors[2].playing, false);
    await c.command(0, { action: 'resign', challengeId: first });
    assert.equal(await c.balance(1), 200.9); assert.equal(await c.balance(2), 200.9);
  } finally { await c.close(); }
});
test('a new offer is accepted right after the previous match', async () => {
  const c = await hall('chess', 2); try {
    const id = await c.start(0, 1); await c.pass(3);
    await c.command(0, { action: 'resign', challengeId: id });
    await c.command(0, { action: 'invite', gameId: 'pool', stakeUnits: '1000000', targetId: c.ids[1] });
    assert.deepEqual(c.errors, []); assert.equal((await c.active(0)).status, 'open');
  } finally { await c.close(); }
});
test('two hockey tables and a second pool table run their own physics', async () => {
  for (const game of ['hockey', 'pool'] as const) {
    const c = await hall(game, 4); try {
      await c.start(0, 1); const second = await c.start(2, 3), index = game === 'hockey' ? 0 : 1;
      if (game === 'hockey') c.activities.handle('2', { type: 'paddle', x: 200, y: 100 }); else c.activities.handle('2', { type: 'shot', angle: 0, power: 600 });
      for (let i = 0; i < 10; i++) c.activities.tick(1 / 20);
      const [hallTable, own] = ['0', '2'].map(id => c.activities.snapshot(id).tables[index]);
      if (game === 'hockey') assert.notDeepEqual(own.paddles[0], hallTable.paddles[0]); else assert.deepEqual([own.moving, hallTable.moving], [true, false]);
      assert.deepEqual(own.players, ['2', '3']); assert.deepEqual(hallTable.players, ['0', '1']);
      c.visitors[3].connected = false; const frozen = JSON.stringify(own);
      c.activities.tick(1 / 20); assert.equal(JSON.stringify(c.activities.wagerState(game + ':' + second, game)), frozen);
    } finally { await c.close(); }
  }
});
test('two pairs play cards at once', async () => {
  const c = await fixture(4); try {
    await c.start('durak', 0, 1); await c.start('durak', 2, 3);
    assert.equal((await c.match(0)).status, 'playing'); assert.equal((await c.match(2)).status, 'playing');
  } finally { await c.close(); }
});
