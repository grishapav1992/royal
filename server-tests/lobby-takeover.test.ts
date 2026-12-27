import { after, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { defineRoom, defineServer, matchMaker } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';
import { Client, type Room } from '@colyseus/sdk';
import { LobbyRoom } from '../server/LobbyRoom';
import { accounts } from '../server/accounts';
import { LOBBY_PLACE_HELD, LOBBY_PLACE_IN_MATCH, LOBBY_TAKEN_OVER } from '../src/shared/lobbyConnection';

// Pings are off: a silent connection is only noticed by the takeover itself.
const transport = new WebSocketTransport({ maxPayload: 8192, pingInterval: 0 });
const server = defineServer({ transport, rooms: { lobby: defineRoom(LobbyRoom) }, greet: false, gracefullyShutdown: false });
await accounts.ready;
await server.listen(0, '127.0.0.1');
const address = transport.server!.address();
assert(address && typeof address !== 'string');
const endpoint = 'http://127.0.0.1:' + address.port;
after(async () => { await server.gracefullyShutdown(false).catch(error => console.log('SHUT', error)); await accounts.close(); });

const takeover = { activityProtocol: 1, takeover: true };
const entry = { activityProtocol: 1 };
const until = async (check: () => boolean, message: string) => {
  const deadline = Date.now() + 5000;
  while (!check()) { assert(Date.now() < deadline, message); await new Promise(resolve => setTimeout(resolve, 10)); }
};

async function player(context: TestContext) {
  const login = await accounts.login('takeover-' + randomUUID() + '@example.test', 'Local-takeover-123!');
  await accounts.select(login.account.id, 0);
  const rooms: Room[] = [];
  context.after(async () => { await Promise.allSettled(rooms.filter(room => room.connection.isOpen).map(room => room.leave())); });
  // Every device has its own client and connection. All of them carry the session of the same account.
  const device = () => new Client(endpoint, { headers: { Cookie: 'royal_session=' + login.token } });
  const track = (room: Room) => {
    room.reconnection.enabled = false; room.onMessage('*', () => {});
    const closes: number[] = []; room.onLeave(code => closes.push(code));
    rooms.push(room); return { room, closes };
  };
  return { id: login.account.id, device, track };
}
const hall = (roomId: string) => matchMaker.getLocalRoomById(roomId) as LobbyRoom;
const socketOf = (roomId: string, session: string) => (hall(roomId).clients.find(client => client.sessionId === session) as any).ref;
const places = (roomId: string, account: string) => [...(hall(roomId) as any).playerAccounts].filter(([, id]) => id === account).map(([session]) => session as string);

test('a second device is refused until its player asks to enter there, then the first one closes for good', { timeout: 20000 }, async context => {
  const p = await player(context);
  const first = p.track(await p.device().create('lobby', entry)), roomId = first.room.roomId;
  await assert.rejects(p.device().joinById(roomId, entry), { code: LOBBY_PLACE_HELD });
  assert.deepEqual(first.closes, [], 'a plain entry never closes the other device');
  const second = p.track(await p.device().joinById(roomId, takeover));
  await until(() => first.closes.length > 0, 'the first device was not closed');
  assert.deepEqual(first.closes, [LOBBY_TAKEN_OVER]);
  assert.deepEqual(places(roomId, p.id), [second.room.sessionId]);
  assert.equal(hall(roomId).state.players.has(first.room.sessionId), false);
  await assert.rejects(p.device().reconnect(first.room.reconnectionToken), 'the closed place cannot be restored');
  await assert.rejects(p.device().joinById(roomId, entry), { code: LOBBY_PLACE_HELD });
});

test('the place kept for a lost connection is taken over without waiting for its reservation', { timeout: 20000 }, async context => {
  const p = await player(context);
  const first = p.track(await p.device().create('lobby', entry)), roomId = first.room.roomId;
  const neighbour = await player(context); neighbour.track(await neighbour.device().joinById(roomId, entry));
  socketOf(roomId, first.room.sessionId).terminate();
  await until(() => hall(roomId).state.players.get(first.room.sessionId)?.connected === false, 'the drop was not noticed');
  await assert.rejects(p.device().joinById(roomId, entry), { code: LOBBY_PLACE_HELD });
  // The library forgets this timer without stopping it. It does nothing later, but would keep the test process alive.
  const timer = (hall(roomId) as any)._reservedSeatTimeouts[first.room.sessionId];
  context.after(() => clearTimeout(timer));
  const started = Date.now(), second = p.track(await p.device().joinById(roomId, takeover));
  assert(Date.now() - started < 3000);
  assert.deepEqual(places(roomId, p.id), [second.room.sessionId]);
  assert.equal((hall(roomId) as any).keptPlaces.size, 0);
  assert.equal(places(roomId, neighbour.id).length, 1, 'other players keep their places');
});

test('a device that no longer answers is cut off', { timeout: 20000 }, async context => {
  const p = await player(context);
  const first = p.track(await p.device().create('lobby', entry)), roomId = first.room.roomId;
  const socket = socketOf(roomId, first.room.sessionId);
  // The close frame never reaches a phone without network, so nothing comes back.
  context.mock.method(socket, 'close', () => {});
  const second = p.track(await p.device().joinById(roomId, takeover));
  assert.deepEqual(places(roomId, p.id), [second.room.sessionId]);
});

test('a place in another room is taken over too', { timeout: 20000 }, async context => {
  const p = await player(context), host = await player(context);
  const first = p.track(await p.device().create('lobby', entry));
  const other = host.track(await host.device().create('lobby', entry));
  const second = p.track(await p.device().joinById(other.room.roomId, takeover));
  await until(() => first.closes.length > 0, 'the place in the first room was not closed');
  assert.deepEqual(first.closes, [LOBBY_TAKEN_OVER]);
  assert.deepEqual(places(other.room.roomId, p.id), [second.room.sessionId]);
});

test('a device that was offline cannot come back to its old room while the place is held in another one', { timeout: 20000 }, async context => {
  const p = await player(context), keeper = await player(context), host = await player(context);
  const first = p.track(await p.device().create('lobby', entry)), roomId = first.room.roomId;
  keeper.track(await keeper.device().joinById(roomId, entry));
  const other = host.track(await host.device().create('lobby', entry));
  socketOf(roomId, first.room.sessionId).terminate();
  await until(() => hall(roomId).state.players.get(first.room.sessionId)?.connected === false, 'the drop was not noticed');
  const timer = (hall(roomId) as any)._reservedSeatTimeouts[first.room.sessionId];
  context.after(() => clearTimeout(timer));
  const second = p.track(await p.device().joinById(other.room.roomId, takeover));
  await assert.rejects(p.device().joinById(roomId, entry), { code: LOBBY_PLACE_HELD });
  assert.deepEqual(places(roomId, p.id), []);
  assert.deepEqual(places(other.room.roomId, p.id), [second.room.sessionId]);
});

test('two devices asking at once never both get a place', { timeout: 20000 }, async context => {
  const p = await player(context), a = await player(context), b = await player(context);
  const rooms = [a.track(await a.device().create('lobby', entry)), b.track(await b.device().create('lobby', entry))].map(({ room }) => room.roomId);
  const results = await Promise.allSettled(rooms.map(roomId => p.device().joinById(roomId, takeover).then(room => p.track(room))));
  assert(results.some(result => result.status === 'fulfilled'));
  await until(() => rooms.flatMap(roomId => places(roomId, p.id)).length === 1, 'the account holds two places');
});

test('a match is never broken by a takeover', { timeout: 20000 }, async context => {
  const p = await player(context);
  const first = p.track(await p.device().create('lobby', entry)), roomId = first.room.roomId;
  const wagers = (hall(roomId) as any).activities.wagers as Map<string, string[]>;
  wagers.set('chess', [first.room.sessionId]);
  await assert.rejects(p.device().joinById(roomId, takeover), { code: LOBBY_PLACE_IN_MATCH });
  assert.deepEqual(first.closes, []); assert.deepEqual(places(roomId, p.id), [first.room.sessionId]);
  assert.equal(hall(roomId).state.players.get(first.room.sessionId)?.connected, true);
  wagers.delete('chess');
  const second = p.track(await p.device().joinById(roomId, takeover));
  assert.deepEqual(places(roomId, p.id), [second.room.sessionId]);
});
