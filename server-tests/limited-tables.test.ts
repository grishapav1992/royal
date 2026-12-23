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
import { VIRTUAL_PVP_SCOPE, isInstantPvp, matchSeat, validPvpRequest, type PvpSnapshot, type PvpTable } from '../src/shared/pvp';
import { GAME_TABLES, gameTable, tableArea, tableEntry, tableOfSeat, tableSeat, tableSolid, tablesOf, type TableGameId } from '../src/shared/gameTables';
import { HALLS, SEATS, hallObstacles } from '../src/shared/world';
import { findPath, walkable } from '../src/game/navigation';
import { Referee, resultSpot, watchSpot } from '../src/game/Referee';
import { NPC_IDS } from '../src/game/npcArt';
import { TableStatus } from '../src/game/tableStatus';

async function club(players: number) {
  const db = new PostgresDatabase(':memory:'), ids = Array.from({ length: players }, () => randomUUID());
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  for (const id of ids) await db.prepare('INSERT INTO accounts VALUES(?)').run(id);
  const common = new DemoWalletStore(db); await common.ready;
  for (const id of ids) await common.operate(id, { id: randomUUID(), kind: 'deposit', amount: 100 });
  const store = new PvpStore(new VirtualPvpLedger(db, common)); await store.ready;
  const real = Date.now; let now = real(); Date.now = () => now;
  const people = ids.map(() => ({ hall: 'arcade', x: 1000, y: 640, playing: false, connected: true, activity: '', ears: false, seat: '', action: 'idle', facing: 'down', moving: false }));
  const sent = new Map<string, PvpSnapshot>(), errors: string[] = [], late: string[][] = [];
  const activities = new Activities(id => people[Number(id)], () => {}, () => {}, () => {}, () => now, undefined, undefined, () => {});
  const room = new PvpRoom({ roomId: () => 'room', activities,
    people: () => people.map((p, i) => ({ sessionId: String(i), accountId: ids[i]!, name: 'Игрок ' + i, hall: p.hall, x: p.x, y: p.y, connected: p.connected, available: !p.playing, busy: p.playing, seat: p.seat })),
    seat: (id, seat) => { const at = tableOfSeat(seat)!, { x, y } = tableSeat(at.table, at.side); Object.assign(people[Number(id)]!, { seat, x, y, hall: 'tables' }); },
    stand: id => { people[Number(id)]!.seat = ''; },
    send: (id, type, value) => { if (type === 'pvp') sent.set(id, value as PvpSnapshot); else if (type === 'pvp-result') errors.push((value as { error: string }).error); else if (type === 'table-late' && id === '0') late.push(value as string[]); } }, virtualPvpCommand(store));
  const tick = async () => { room.tick(); await (room as unknown as { queue: Promise<unknown> }).queue; };
  await tick();
  const c = { ids, people, store, room, activities, errors, late, tick,
    /** One command. Returns the error of a refused one, or an empty text. */
    async command(side: number, request: object) { const before = errors.length; await room.command(String(side), { id: randomUUID(), walletScope: VIRTUAL_PVP_SCOPE, ...request }); return errors[before] ?? ''; },
    at(side: number, point: { x: number; y: number }, hall = 'tables') { Object.assign(people[side]!, { hall, x: point.x, y: point.y, seat: '' }); },
    async active(side: number) { return (await store.snapshot({ accountId: ids[side]!, name: '', roomId: 'room' }, now)).active!; },
    async tables(side = 0) { return (await store.snapshot({ accountId: ids[side]!, name: '', roomId: 'room' }, now)).tables!; },
    balance: async (side: number) => (await common.snapshot(ids[side]!)).balance,
    async pass(seconds: number) { for (let i = 0; i < seconds; i++) { now += 1000; await tick(); } },
    wait(side: number, table: string, stakeUnits = '1000000') { c.at(side, tableEntry(gameTable(table)!)); return c.command(side, { action: 'invite', gameId: gameTable(table)!.game, targetId: null, stakeUnits, table }); },
    invite(a: number, b: number, gameId: string, stakeUnits = '1000000') { return c.command(a, { action: 'invite', gameId, targetId: ids[b], stakeUnits }); },
    async walk(side: number) { c.at(side, matchSeat(await c.active(side), ids[side]!)!.entry); },
    async ready(side: number) { const match = await c.active(side); return c.command(side, { action: 'duel-ready', challengeId: match.id, termsRevision: 0 }); },
    async sit(side: number) { await c.walk(side); return c.ready(side); },
    async pair(a: number, b: number, gameId: TableGameId) {
      assert.equal(await c.invite(a, b, gameId), ''); const { id } = await c.active(a);
      const refused = await c.command(b, { action: 'accept', challengeId: id }); return { id, refused };
    },
    async close() { room.stop(); Date.now = real; await db.close(); } };
  return c;
}

test('six chess tables hold six pairs, the seventh is refused without a charge', async () => {
  const c = await club(14); try {
    assert.deepEqual(['chess', 'pool', 'hockey'].map(game => tablesOf(game).length), [6, 3, 2]);
    // The seventh pair agrees on a game while one table is still free, and somebody else takes that table first.
    assert.equal(await c.invite(12, 13, 'chess'), ''); const late = (await c.active(12)).id;
    for (let i = 0; i < 6; i++) assert.equal((await c.pair(i * 2, i * 2 + 1, 'chess')).refused, '');
    assert.deepEqual((await c.tables()).map(row => row.id).sort(), tablesOf('chess').map(table => table.id));
    assert.match(await c.command(13, { action: 'accept', challengeId: late }), /Все столы заняты/);
    assert.equal((await c.active(12)).status, 'open');
    assert.match(await c.invite(13, 12, 'chess', '2000000'), /Все столы заняты/);
    await c.command(12, { action: 'cancel', challengeId: late });
    assert.equal((await c.pair(12, 13, 'pool')).refused, '', 'another game has its own tables');
    for (let side = 0; side < 14; side++) assert.equal(await c.balance(side), 100);
    await c.command(0, { action: 'cancel', challengeId: (await c.active(0)).id });
    await c.command(12, { action: 'cancel', challengeId: (await c.active(12)).id });
    assert.equal((await c.pair(12, 13, 'chess')).refused, '', 'a freed table serves the next pair');
  } finally { await c.close(); }
});

test('two pairs who accept at the same moment never share the last table', async () => {
  const c = await club(8); try {
    assert.equal(await c.invite(4, 5, 'hockey'), ''); assert.equal(await c.invite(6, 7, 'hockey'), '');
    assert.equal((await c.pair(0, 1, 'hockey')).refused, '');
    const ids = [(await c.active(4)).id, (await c.active(6)).id];
    const answers = await Promise.all([c.store.command({ accountId: c.ids[5]!, name: 'a', roomId: 'room' }, { id: randomUUID(), action: 'accept', challengeId: ids[0] }),
      c.store.command({ accountId: c.ids[7]!, name: 'b', roomId: 'room' }, { id: randomUUID(), action: 'accept', challengeId: ids[1] })].map(call => call.then(() => 'table', (error: Error) => error.message)));
    assert.equal(answers.filter(answer => answer === 'table').length, 1); assert.equal(answers.filter(answer => /столы заняты/.test(answer)).length, 1);
    assert.equal(new Set((await c.tables()).map(row => row.id)).size, 2);
  } finally { await c.close(); }
});

test('the game and the stakes wait until both sit at their own table', async () => {
  for (const game of ['chess', 'pool', 'hockey'] as const) {
    const c = await club(2); try {
      const { id } = await c.pair(0, 1, game); const match = await c.active(0);
      assert.equal(match.status, 'arriving'); assert.equal(isInstantPvp(match), false); assert(gameTable(match.table));
      assert.match(await c.ready(0), /подойди к своему столу/, 'nothing starts from another floor');
      c.at(0, matchSeat(match, c.ids[0]!)!.entry, 'arcade'); assert.match(await c.ready(0), /подойди к своему столу/);
      assert.equal(await c.sit(0), ''); assert.equal(c.people[0]!.seat, `table:${match.table}:0`);
      await c.pass(5); assert.deepEqual([(await c.active(0)).status, await c.balance(0), await c.balance(1)], ['arriving', 100, 100]);
      assert.equal(await c.sit(1), ''); assert.equal(c.people[1]!.seat, `table:${match.table}:1`);
      assert.deepEqual([(await c.active(0)).status, await c.balance(0), await c.balance(1)], ['playing', 99, 99]);
      assert.deepEqual([...c.activities.wagers.keys()], [game + ':' + id]);
      await c.command(1, { action: 'resign', challengeId: id });
      assert.deepEqual([await c.balance(0), await c.balance(1)], [100.9, 99]);
      const [row] = await c.tables(1); assert.deepEqual([row!.status, row!.winner, row!.names], ['finished', 0, ['Игрок 0', 'Игрок 1']]);
      await c.pass(13); assert.deepEqual(await c.tables(1), []);
    } finally { await c.close(); }
  }
});

test('standing up before the start keeps the stakes at home, being late frees the table', async () => {
  const c = await club(2); try {
    const { id } = await c.pair(0, 1, 'chess'); await c.sit(0);
    c.at(0, { x: 1100, y: 640 });
    // The opponent sits down in the same second. The empty chair must not be charged.
    assert.equal(await c.sit(1), ''); assert.deepEqual([(await c.active(0)).status, (await c.active(0)).ready], ['arriving', [c.ids[1]]]);
    assert.deepEqual([await c.balance(0), await c.balance(1)], [100, 100]);
    assert.equal(await c.sit(0), ''); assert.equal((await c.active(0)).status, 'playing');
    await c.command(0, { action: 'resign', challengeId: id });
    assert.equal((await c.pair(1, 0, 'pool')).refused, ''); await c.sit(1); await c.pass(181);
    const late = await c.active(1); assert.deepEqual([late.status, late.reason], ['cancelled', 'expired']);
    assert.deepEqual(await c.tables(), []); assert.deepEqual([await c.balance(0), await c.balance(1)], [99, 100.9]);
  } finally { await c.close(); }
});

test('waiting at a table takes that table, sits the author down and ends when they stand up', async () => {
  const c = await club(4); try {
    assert.match(await c.command(0, { action: 'invite', gameId: 'chess', targetId: null, stakeUnits: '1000000' }), /этаж/);
    c.at(0, { x: 1100, y: 640 }); assert.match(await c.command(0, { action: 'invite', gameId: 'chess', targetId: null, stakeUnits: '1000000' }), /подойди к свободному столу/);
    assert.equal(await c.wait(0, 'chess-3'), ''); assert.equal(c.people[0]!.seat, 'table:chess-3:0');
    assert.deepEqual((await c.tables(1)).map(row => [row.id, row.status]), [['chess-3', 'open']]);
    assert.match(await c.wait(1, 'chess-3', '2000000'), /уже заняли|ещё сидят/);
    c.people[0]!.seat = ''; await c.tick(); assert.deepEqual([(await c.active(0)).status, (await c.active(0)).reason], ['cancelled', 'left']); assert.deepEqual(await c.tables(1), []);
    assert.equal(await c.wait(1, 'chess-3'), ''); const { id } = await c.active(1);
    assert.equal(await c.command(2, { action: 'accept', challengeId: id }), '');
    assert.equal((await c.active(2)).table, 'chess-3'); assert.equal(await c.ready(1), '', 'the author already sits'); assert.equal(await c.sit(2), '');
    assert.equal((await c.active(2)).status, 'playing'); assert.equal(await c.balance(1), 99);
  } finally { await c.close(); }
});

test('a stranger cannot take a seat of somebody else\'s match, two equal offers at one table become one match', async () => {
  const c = await club(3); try {
    const { id } = await c.pair(0, 1, 'chess'), match = await c.active(0), entry = matchSeat(match, c.ids[1]!)!.entry;
    for (const start of [false, true]) {
      if (start) { await c.sit(0); await c.sit(1); assert.equal((await c.active(0)).status, 'playing'); }
      c.at(2, entry); assert.notEqual(await c.command(2, { action: 'duel-ready', challengeId: id, termsRevision: 0 }), ''); assert.equal(c.people[2]!.seat, '');
    }
    await c.command(0, { action: 'resign', challengeId: id }); for (const side of [0, 1]) c.at(side, { x: 1100, y: 640 });
    assert.equal(await c.wait(0, 'chess-5'), ''); const offer = (await c.active(0)).id;
    c.at(2, matchSeat(await c.active(0), c.ids[2]!)!.entry); assert.notEqual(await c.command(2, { action: 'duel-ready', challengeId: offer, termsRevision: 0 }), ''); assert.equal(c.people[2]!.seat, '');
    assert.equal(await c.wait(1, 'chess-5'), ''); assert.deepEqual([(await c.active(1)).id, (await c.active(1)).table, (await c.active(1)).status], [offer, 'chess-5', 'arriving']);
  } finally { await c.close(); }
});

test('a rematch keeps the table and the sides, players who only sit free the table after a minute', async () => {
  const c = await club(4); try {
    const { id } = await c.pair(0, 1, 'hockey'); await c.sit(0); await c.sit(1); const { table } = await c.active(0);
    await c.command(0, { action: 'resign', challengeId: id }); const seats = c.people.slice(0, 2).map(p => p.seat);
    // The other player proposes this time, so the creator now sits on the second side.
    await c.pair(1, 0, 'hockey'); const again = await c.active(0); assert.deepEqual([again.table, again.flip], [table, true]);
    assert.deepEqual([0, 1].map(side => matchSeat(again, c.ids[side]!)!.id), seats);
    assert.equal(await c.ready(0), ''); assert.equal(await c.ready(1), ''); assert.equal((await c.active(0)).status, 'playing');
    assert.deepEqual((await c.tables(2))[0]!.names, ['Игрок 0', 'Игрок 1'], 'names stay in the order of the seats');
    await c.pass(2); await c.command(1, { action: 'resign', challengeId: again.id }); assert.equal((await c.tables(2))[0]!.winner, 0);
    // They still sit there, so another pair gets the second table.
    await c.pair(2, 3, 'hockey'); assert.notEqual((await c.active(2)).table, table);
    await c.pass(58); assert.deepEqual(c.people.slice(0, 2).map(p => p.seat), seats); await c.pass(4);
    assert.deepEqual(c.people.slice(0, 2).map(p => p.seat), ['', '']);
  } finally { await c.close(); }
});

test('a player who comes back in a new tab is brought to the table of the running match', async () => {
  const c = await club(2); try {
    await c.pair(0, 1, 'pool'); await c.sit(0); await c.sit(1); const { table } = await c.active(0);
    Object.assign(c.people[0]!, { hall: 'arcade', x: 500, y: 600, seat: '' }); await c.tick();
    assert.deepEqual([c.people[0]!.hall, c.people[0]!.seat], ['tables', `table:${table}:0`]); assert.equal((await c.active(0)).status, 'playing');
    await c.pass(45); assert.deepEqual(c.late.at(-1), [table], 'the referee learns whose time runs out');
  } finally { await c.close(); }
});

test('a request names only a table of its own game, and old pages cannot start a match without one', async () => {
  const offer = { id: randomUUID(), action: 'invite', gameId: 'chess', targetId: null, stakeUnits: '100000' };
  assert(validPvpRequest({ ...offer, table: 'chess-6' }));
  for (const bad of [{ table: 'chess-7' }, { table: 'pool-1' }, { table: 3 }, { table: 'chess-1', targetId: randomUUID() }, { table: 'chess-1', gameId: 'tsu-e-fa' }]) assert(!validPvpRequest({ ...offer, ...bad }), JSON.stringify(bad));
  const c = await club(2); try {
    c.at(0, tableEntry(gameTable('chess-1')!));
    assert.match(await c.command(0, { action: 'create', gameId: 'chess', stakeUnits: '1000000', targetId: null }), /Обнови страницу/); assert.equal(await c.balance(0), 100);
    c.at(1, { x: 1000, y: 640 }); assert.equal(await c.invite(0, 1, 'tsu-e-fa'), ''); assert.equal((await c.active(0)).table, undefined, 'a duel by hand needs no table');
  } finally { await c.close(); }
});

test('every table, seat and post of the referee is reachable and apart from the others', () => {
  const obstacles = hallObstacles('tables'), from = HALLS.tables.spawn, reach = (point: { x: number; y: number }, name: string) => assert(walkable(point.x, point.y, obstacles) && findPath(from, point, obstacles).length, name);
  for (const table of GAME_TABLES) {
    const solid = tableSolid(table), area = tableArea(table);
    assert(!walkable(table.x, table.y - 40, obstacles, 0), table.id + ' is solid');
    reach(tableEntry(table), table.id + ' front'); reach(watchSpot(table), table.id + ' referee'); for (const winner of [0, 1, null] as const) reach(resultSpot(table, winner), `${table.id} result ${winner}`);
    for (const side of [0, 1] as const) {
      const seat = tableSeat(table, side); reach(seat.entry, seat.id); assert(SEATS.some(item => item.id === seat.id && item.kind === 'table' && item.hall === 'tables'));
      for (const other of GAME_TABLES) if (other !== table) for (const place of [0, 1] as const) { const { entry } = tableSeat(other, place); assert(Math.hypot(entry.x - seat.entry.x, entry.y - seat.entry.y) > 65, `${seat.id} and ${other.id}`); }
    }
    for (const other of GAME_TABLES) if (other.id > table.id) { const a = area, b = tableArea(other); assert(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, table.id + ' overlaps ' + other.id); }
    assert(solid.w > 0 && solid.h > 0);
  }
});

const row = (value: Partial<PvpTable>): PvpTable => ({ id: 'chess-1', match: 'm', status: 'playing', names: ['Аня', 'Боря'], stakeUnits: '1000000', winner: null, until: 0, ...value });
test('a table is free only without a match and without somebody else on a chair', () => {
  const status = new TableStatus(); status.setRows(undefined); assert.equal(status.known, false);
  status.setRows([row({}), row({ id: 'chess-2', match: 'n', status: 'finished', winner: 1 })]);
  status.setPlayers([{ id: 'me', seat: 'table:chess-3:0' }, { id: 'other', seat: 'table:chess-4:1' }], 'me');
  assert.deepEqual(status.free('chess').map(table => table.id), ['chess-2', 'chess-3', 'chess-5', 'chess-6']); assert.equal(status.result('chess-2')!.winner, 1); assert.equal(status.free('pool').length, 3);
  // A rematch when every other table is busy: both still sit at their table, and it is free for the two of them only.
  status.setRows([row({ id: 'hockey-2', match: 'h' })]); status.setPlayers([{ id: 'me', seat: 'table:hockey-1:0' }, { id: 'other', seat: 'table:hockey-1:1' }], 'me');
  assert.equal(status.free('hockey').length, 0); assert.deepEqual(status.free('hockey', 'other').map(table => table.id), ['hockey-1']); assert.equal(status.free('hockey', 'third').length, 0);
});

test('the referee whistles for a start, points at the winner, sends an onlooker away and looks at the time', () => {
  assert(NPC_IDS.includes('judge'));
  const chain: any = new Proxy({ scene: {} }, { get: (target: any, key) => key === 'scene' ? target.scene : () => chain }), stage: any = { add: { ellipse: () => chain, sprite: () => chain }, textures: { exists: () => true } };
  const judge = new Referee(stage, () => false); let now = 1_000_000;
  const seen = new Set<string>(), run = (seconds: number, rows: PvpTable[], late: string[] = [], players: any[] = []) => { seen.clear(); for (let i = 0; i < seconds * 20; i++) { now += 50; judge.update(50, { rows, late, players, now }); const s = judge.getState(); if (!s.moving) seen.add(s.act + ':' + s.facing); assert(walkable(s.x, s.y, hallObstacles('tables'), 11), `${s.x},${s.y}`); } };
  run(5, []); run(15, [row({})]); assert(seen.has('whistle:down')); run(20, [row({})]); assert(seen.has('watch:left'));
  run(24, [row({})], ['chess-1']); assert(seen.has('clock:down'));
  const seat = tableSeat(gameTable('chess-1')!, 0); run(14, [row({})], [], [{ id: 'x', x: seat.x - 10, y: seat.y + 50, seat: '' }]); assert([...seen].some(act => act.startsWith('stop')));
  run(12, [row({ status: 'finished', winner: 1 })]); assert(seen.has('winner:left'), [...seen].join()); run(8, [row({ match: 'z', status: 'playing' })]); run(20, [row({ match: 'z', status: 'finished', winner: 0 })]); assert(seen.has('winner:right'));
  // A result that was already on the sign when the player came in is not announced again.
  const second = new Referee(stage, () => true); second.update(50, { rows: [row({ status: 'finished', winner: 0 })], late: [], players: [], now }); assert.notEqual(second.getState().act, 'winner');
});
