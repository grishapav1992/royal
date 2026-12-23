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
import { PVP_DECLINE_PAUSE_MS, PVP_GAMES, VIRTUAL_PVP_SCOPE, isPvpSnapshotGame, validPvpRequest, type PvpGameId } from '../src/shared/pvp';

const games = Object.keys(PVP_GAMES) as PvpGameId[];
async function fixture(balances = [200, 200, 200]) {
  const db = new PostgresDatabase(':memory:'), ids = balances.map(() => randomUUID());
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  for (const id of ids) await db.prepare('INSERT INTO accounts VALUES(?)').run(id);
  const common = new DemoWalletStore(db); await common.ready;
  for (const [i, id] of ids.entries()) if (balances[i]) await common.operate(id, { id: randomUUID(), kind: 'deposit', amount: balances[i] });
  const store = new PvpStore(new VirtualPvpLedger(db, common)); await store.ready;
  let now = Date.now();
  const presence = ids.map((accountId, i) => ({ accountId, name: 'Игрок ' + i, connected: true, available: true }));
  const sync = () => store.syncRoom('hall', presence, now);
  await sync();
  return { db, ids, common, store, presence, now: () => now, sync,
    pass: async (ms: number) => { now += ms; await sync(); },
    balance: async (side: number) => (await common.snapshot(ids[side])).balance,
    send: (side: number, request: object) => store.command({ accountId: ids[side], name: 'Игрок ' + side, roomId: 'hall' }, { id: randomUUID(), ...request }, now),
    invite(side: number, target: number, gameId: PvpGameId = 'chess', stakeUnits = '100000') { return this.send(side, { action: 'invite', gameId, targetId: ids[target], stakeUnits }); } };
}

test('an offer names a game and a stake from ten cents', () => {
  const offer = { id: randomUUID(), action: 'invite', targetId: randomUUID() };
  for (const gameId of games) {
    assert(validPvpRequest({ ...offer, gameId, stakeUnits: '100000' }), gameId);
    for (const stakeUnits of ['0', '50000', '150000', '-100000', '500100000', 100000, null]) assert(!validPvpRequest({ ...offer, gameId, stakeUnits }), gameId + stakeUnits);
    if (gameId !== 'tsu-e-fa') { assert(!validPvpRequest({ ...offer, gameId })); assert(validPvpRequest({ ...offer, gameId, stakeUnits: '2500000' })); }
  }
  assert(!validPvpRequest({ ...offer, gameId: 'piano', stakeUnits: '100000' }));
});

test('no stake is taken before both games are loaded, and a ten cent match pays nineteen', async () => {
  for (const gameId of games) {
    const f = await fixture([10, 10]); try {
      const id = (await f.invite(0, 1, gameId)).active!.id;
      await f.send(1, { action: 'accept', challengeId: id });
      await f.send(0, { action: 'duel-ready', challengeId: id, termsRevision: 0 });
      assert.deepEqual([await f.balance(0), await f.balance(1)], [10, 10], gameId);
      const started = await f.send(1, { action: 'duel-ready', challengeId: id, termsRevision: 0 });
      assert.equal(started.active!.status, 'playing'); assert.equal(!!started.cards, ['durak', 'transfer-durak', 'crazy-eights'].includes(gameId));
      assert.deepEqual([await f.balance(0), await f.balance(1)], [9.9, 9.9], gameId);
      await f.send(1, { action: 'resign', challengeId: id });
      assert.deepEqual([await f.balance(0), await f.balance(1)], [10.09, 9.9], gameId);
    } finally { await f.db.close(); }
  }
});

test('a refusal pauses the sender for three minutes, only towards that player', async () => {
  const f = await fixture(); try {
    const id = (await f.invite(0, 1)).active!.id;
    await f.send(1, { action: 'cancel', challengeId: id });
    const seen = (await f.store.snapshot({ accountId: f.ids[0], name: 'Игрок 0', roomId: 'hall' }, f.now())).active!;
    assert.equal(seen.declined, true); assert.equal(await f.balance(0), 200);
    await assert.rejects(f.invite(0, 1, 'pool'), /через 3 мин/);
    const other = (await f.invite(0, 2)).active!.id; await f.send(0, { action: 'cancel', challengeId: other });
    const back = (await f.invite(1, 0)).active!.id; assert(back); await f.send(1, { action: 'cancel', challengeId: back });
    await f.pass(PVP_DECLINE_PAUSE_MS + 1000);
    assert.equal((await f.invite(0, 1)).active!.status, 'open');
  } finally { await f.db.close(); }
});

test('a withdrawn offer or a match played since does not pause anyone', async () => {
  const f = await fixture(); try {
    const first = (await f.invite(0, 1)).active!.id; await f.send(0, { action: 'cancel', challengeId: first });
    const second = (await f.invite(0, 1)).active!; assert.equal(second.declined, undefined);
    await f.send(1, { action: 'cancel', challengeId: second.id });
    await f.pass(1000);
    const played = (await f.invite(1, 0)).active!.id; await f.send(0, { action: 'accept', challengeId: played });
    for (const side of [0, 1]) await f.send(side, { action: 'duel-ready', challengeId: played, termsRevision: 0 });
    await f.pass(1000); await f.send(0, { action: 'resign', challengeId: played });
    assert.equal((await f.invite(0, 1)).active!.status, 'open');
  } finally { await f.db.close(); }
});

test('two players pressing the same rematch meet in one match', async () => {
  const f = await fixture(); try {
    const id = (await f.invite(0, 1)).active!.id, answer = (await f.invite(1, 0)).active!;
    assert.equal(answer.id, id); assert.equal(answer.status, 'arriving');
  } finally { await f.db.close(); }
});

test('accepting another offer withdraws the unanswered one', async () => {
  const f = await fixture(); try {
    const own = (await f.invite(0, 1)).active!.id, offer = (await f.invite(2, 0, 'pool')).active!.id;
    assert.equal((await f.send(0, { action: 'accept', challengeId: offer })).active!.id, offer);
    assert.equal((await f.store.roomMatches('hall')).some(c => c.id === own), false);
  } finally { await f.db.close(); }
});

test('an offer above either balance is refused before anyone waits', async () => {
  const f = await fixture([200, 0]); try {
    await assert.rejects(f.invite(1, 0), /play_insufficient_balance/);
    const id = (await f.invite(0, 1)).active!.id;
    await assert.rejects(f.send(1, { action: 'accept', challengeId: id }), /play_insufficient_balance/);
    assert.equal((await f.store.roomMatches('hall'))[0].status, 'open');
  } finally { await f.db.close(); }
});

test('chess and pool open across the hall, on another floor and away from the shared table', async () => {
  const f = await fixture(); try {
    const people = f.ids.map((accountId, i) => ({ accountId, sessionId: 's' + i, name: 'Игрок ' + i, hall: 'arcade', x: i * 900, y: 500, connected: true, available: true }));
    const visitors = new Map(people.map(p => [p.sessionId, { ...p, playing: false, activity: '', ears: false, seat: p.sessionId === 's1' ? 'sofa' : '', action: 'idle', facing: 'down', moving: false }]));
    const direct: string[] = [], replies = new Map<string, any>();
    const activities = new Activities(id => visitors.get(id), () => {}, () => {}, () => {}, undefined, undefined, undefined, id => { direct.push(id); });
    const room = new PvpRoom({ roomId: () => 'hall', activities, people: () => people, send: (id, type, value) => replies.set(id, { type, value }) }, virtualPvpCommand(f.store));
    const command = async (side: number, request: object) => { await room.command('s' + side, { id: randomUUID(), walletScope: VIRTUAL_PVP_SCOPE, ...request }); return replies.get('s' + side); };
    for (const gameId of ['chess', 'pool', 'hockey'] as const) {
      people[1].hall = 'arcade';
      const id = (await command(0, { action: 'invite', gameId, targetId: f.ids[1], stakeUnits: '100000' })).value.active.id;
      people[1].hall = 'street';
      await command(1, { action: 'accept', challengeId: id });
      for (const side of [0, 1]) await command(side, { action: 'duel-ready', challengeId: id, termsRevision: 0 });
      assert.deepEqual([...activities.wagers.keys()], [gameId + ':' + id]);
      assert.equal(visitors.get('s1')!.activity, gameId);
      const hall = gameId === 'chess' ? activities.chess.state : activities.tables.find(t => t.state.id === gameId)!.state;
      assert.deepEqual(hall.players, [], 'the hall table stays free'); assert(direct.includes('s0') && direct.includes('s1'));
      await command(0, { action: 'resign', challengeId: id });
      assert.equal(activities.wagers.size, 0); assert.equal(visitors.get('s1')!.playing, false);
    }
    people[1].hall = 'street';
    const far = await command(0, { action: 'invite', gameId: 'chess', targetId: f.ids[1], stakeUnits: '100000' });
    assert.equal(far.value.rejected, true); assert.match(far.value.error, /этаж/);
    // An offer at a table belongs to its floor and goes away with its author.
    const upstairs = await command(0, { action: 'invite', gameId: 'chess', targetId: null, stakeUnits: '100000' });
    assert.equal(upstairs.value.rejected, true); assert.match(upstairs.value.error, /этаж/);
    for (const leave of [{ hall: 'arcade' }, { hall: 'tables', busy: true }]) {
      people[0].hall = 'tables'; (people[0] as { busy?: boolean }).busy = false;
      assert.equal((await command(0, { action: 'invite', gameId: 'chess', targetId: null, stakeUnits: '100000' })).value.active.status, 'open');
      Object.assign(people[0], leave); await (room as unknown as { sync(): Promise<void> }).sync();
      assert.equal((await f.store.roomMatches('hall')).length, 0);
    }
    assert(games.some(isPvpSnapshotGame)); room.stop();
  } finally { await f.db.close(); }
});

test('an offer at a table takes no stake, waits ten minutes and starts for whoever sits down', async () => {
  for (const gameId of games) {
    const f = await fixture([10, 10, 10]); try {
      const offer = { action: 'invite', gameId, targetId: null, stakeUnits: '100000' };
      const mine = (await f.send(0, offer)).active!;
      assert.equal(mine.status, 'open'); assert.equal(mine.targetId, null); assert.equal(await f.balance(0), 10, gameId);
      await f.pass(500_000 / 50);
      const seen = await f.store.snapshot({ accountId: f.ids[1], name: 'Игрок 1', roomId: 'hall' }, f.now());
      assert(seen.challenges.some(c => c.id === mine.id)); assert.equal(seen.people.find(p => p.accountId === f.ids[0])!.available, true);
      const taken = (await f.send(1, { action: 'accept', challengeId: mine.id })).active!; assert.equal(taken.status, 'arriving');
      await assert.rejects(f.send(2, { action: 'accept', challengeId: mine.id }), /уже занят|недоступен/);
      for (const side of [0, 1]) await f.send(side, { action: 'duel-ready', challengeId: mine.id, termsRevision: 0 });
      assert.deepEqual([await f.balance(0), await f.balance(1), await f.balance(2)], [9.9, 9.9, 10], gameId);
      await f.send(1, { action: 'resign', challengeId: mine.id });
      assert.deepEqual([await f.balance(0), await f.balance(1)], [10.09, 9.9], gameId);
    } finally { await f.db.close(); }
  }
});

test('equal offers at one table meet, different games and stakes do not', async () => {
  const f = await fixture(); try {
    const table = (side: number, gameId: PvpGameId, stakeUnits: string) => f.send(side, { action: 'invite', gameId, targetId: null, stakeUnits });
    const first = (await table(0, 'chess', '100000')).active!;
    assert.equal((await table(1, 'chess', '1000000')).active!.status, 'open');
    assert.equal((await table(1, 'pool', '100000')).active!.status, 'open');
    // The new offer replaced the previous one of the same player.
    assert.equal((await f.store.roomMatches('hall')).filter(c => c.creatorId === f.ids[1]).length, 1);
    const met = (await table(1, 'chess', '100000')).active!;
    assert.equal(met.id, first.id); assert.equal(met.status, 'arriving');
    assert.equal((await f.store.roomMatches('hall')).length, 1);
  } finally { await f.db.close(); }
});

test('an invitation to the player at the table with the same terms sits down at once', async () => {
  const f = await fixture(); try {
    const waiting = (await f.send(0, { action: 'invite', gameId: 'pool', targetId: null, stakeUnits: '100000' })).active!;
    const other = (await f.invite(1, 0, 'pool', '1000000')).active!; assert.notEqual(other.id, waiting.id); assert.equal(other.status, 'open');
    await f.send(1, { action: 'cancel', challengeId: other.id });
    const met = (await f.invite(1, 0, 'pool')).active!; assert.equal(met.id, waiting.id); assert.equal(met.status, 'arriving');
  } finally { await f.db.close(); }
});

test('leaving the table withdraws only the offer that still waits there', async () => {
  const f = await fixture(); try {
    const waiting = (await f.send(0, { action: 'invite', gameId: 'chess', targetId: null, stakeUnits: '100000' })).active!;
    f.presence[0] = { ...f.presence[0], away: true } as typeof f.presence[0]; await f.sync();
    const left = (await f.store.snapshot({ accountId: f.ids[0], name: 'Игрок 0', roomId: 'hall' }, f.now())).active!;
    assert.deepEqual([left.id, left.status, left.reason], [waiting.id, 'cancelled', 'left']); assert.equal(await f.balance(0), 200);
    f.presence[0] = { ...f.presence[0], away: false } as typeof f.presence[0]; await f.sync();
    const next = (await f.send(0, { action: 'invite', gameId: 'chess', targetId: null, stakeUnits: '100000' })).active!;
    await f.send(1, { action: 'accept', challengeId: next.id });
    f.presence[0] = { ...f.presence[0], away: true } as typeof f.presence[0]; await f.sync();
    assert.equal((await f.store.roomMatches('hall'))[0]!.status, 'arriving');
  } finally { await f.db.close(); }
});

test('an offer at a table ends by itself after ten minutes', async () => {
  const f = await fixture(); try {
    await f.send(0, { action: 'invite', gameId: 'chess', targetId: null, stakeUnits: '100000' });
    for (let i = 0; i < 59; i++) await f.pass(10_000);
    assert.equal((await f.store.roomMatches('hall')).length, 1);
    await f.pass(10_000); assert.equal((await f.store.roomMatches('hall')).length, 0); assert.equal(await f.balance(0), 200);
  } finally { await f.db.close(); }
});
