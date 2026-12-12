import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { LocalDriver } from '@colyseus/core';
import { LobbyRoom } from '../server/LobbyRoom';
import { Player } from '../server/state';
import { MovementInputs } from '../server/movementInputs';
import { accounts } from '../server/accounts';
import { chatSpam } from '../server/chatSpam';
import { chatLanguageWindow } from '../server/chatLanguageWindow';
import { casinoChat, casinoSummary } from '../server/casinoChat';
import { ROOM_CHAT_PROTOCOL, ROOM_ONLY_CHAT_PROTOCOL } from '../src/shared/chat';
import type { HallId } from '../src/shared/world';

type Packet = { type: string; value: any };

function lobby(context: TestContext, roomId: string) {
  const room = new LobbyRoom(), handlers = new Map<string, (client: any, value?: unknown) => any>();
  Object.defineProperty(room, 'roomId', { value: roomId });
  context.mock.method(room, 'onMessage', (type: string, handler: any) => { handlers.set(type, handler); });
  context.mock.method(room, 'setPatchRate', () => {});
  context.mock.method(room, 'setSimulationInterval', () => {});
  context.mock.method(room, 'broadcast', () => {});
  context.mock.method(room.clock, 'setInterval', () => ({ clear() {} }));
  room.onCreate();
  context.after(async () => { await room.onDispose(); room.clock.clear(); });
  const join = (name: string, hall: HallId = 'arcade', version: number = ROOM_CHAT_PROTOCOL) => {
    const id = roomId + ':' + name, received: Packet[] = [];
    const client: any = { sessionId: id, auth: { account: { id: name, name, skin: 0, appearance: null }, hash: id },
      send(type: string, value: unknown) { received.push({ type, value }); }, leave() {} };
    const player = new Player(); player.name = name; player.hall = hall;
    room.clients.push(client);
    room.state.players.set(id, player);
    (room as any).controls.set(id, { dx: 0, dy: 0, at: 0, path: [], lastTarget: 0, chatRevision: 0, inputs: new MovementInputs(), predicted: false });
    (room as any).access.set(id, { active: true, pendingEject: false, revision: 0, profileRevision: { name: 0, skin: 0, appearance: 0 }, drinking: { soberAt: 0, lastDrink: '', lastDrinkAt: 0 } });
    (room as any).updateChatVisit(id, hall);
    handlers.get('history')!(client, { version });
    context.after(() => { chatSpam.clear(name); chatLanguageWindow.clear(name); casinoChat.forget(name); });
    const visit = () => received.filter(packet => packet.type === 'chat-visit').at(-1)?.value;
    const send = (text: string, channel?: 'room' | 'casino') => {
      const id = randomUUID();
      return { id, done: handlers.get('chat')!(client, { id, text, visitId: visit()?.id, ...(channel ? { channel } : {}) }) as Promise<void> };
    };
    const raw = (payload: unknown) => handlers.get('chat')!(client, payload) as Promise<void>;
    const chats = () => received.filter(packet => packet.type === 'chat').map(packet => packet.value);
    const result = (requestId: string) => received.filter(packet => packet.type === 'chat-result' && packet.value.id === requestId).at(-1)?.value;
    const history = () => { handlers.get('history')!(client, { version }); return received.filter(packet => packet.type === 'history').at(-1)!.value; };
    return { client, player, received, send, raw, chats, result, history, visit };
  };
  return { room, join };
}

function approveSessions(context: TestContext) {
  context.mock.method(accounts, 'active', async () => true);
  context.mock.method(accounts.clubSanctions, 'recordViolation', async () => { throw new Error('No sanctions expected'); });
}

test('a casino message reaches players in every room and keeps where the author stood', async context => {
  approveSessions(context);
  const first = lobby(context, 'room-casino-a'), second = lobby(context, 'room-casino-b');
  const author = first.join('casino-author', 'tables'), neighbour = first.join('casino-neighbour', 'arcade');
  const remote = second.join('casino-remote', 'github'), outside = second.join('casino-outside', 'street');
  const message = author.send('Кто на рулетке?', 'casino');
  await message.done;
  assert.equal(author.result(message.id)?.status, 'published');
  const number = (first.room as any).roomNumber;
  for (const reader of [author, neighbour, remote]) {
    const received = reader.chats().find(item => item.requestId === message.id);
    assert(received, 'every room receives the casino message');
    assert.equal(received.channel, 'casino');
    assert.deepEqual(received.place, { roomId: 'room-casino-a', room: number, hall: 'tables' });
    assert.equal(received.visitId, reader.visit().id, 'each reader gets the message on their own chat visit');
  }
  assert.equal(outside.chats().length, 0, 'players outside chat locations receive nothing');
  const latecomer = second.join('casino-latecomer', 'arcade');
  assert(latecomer.history().some((item: any) => item.requestId === message.id && item.channel === 'casino'),
    'a player who arrives later sees recent casino messages at once');
});

test('room messages stay in the room while casino messages are limited to one every five seconds', async context => {
  approveSessions(context);
  const first = lobby(context, 'room-pace-a'), second = lobby(context, 'room-pace-b');
  const author = first.join('pace-author'), remote = second.join('pace-remote');
  const local = author.send('Только для комнаты', 'room');
  await local.done;
  assert.equal(author.result(local.id)?.status, 'published');
  assert.equal(remote.chats().some(item => item.requestId === local.id), false);
  const casino = author.send('Всем привет', 'casino');
  await casino.done;
  assert.equal(author.result(casino.id)?.status, 'published');
  const again = author.send('Ещё раз всем', 'casino');
  await again.done;
  const rejected = author.result(again.id);
  assert.equal(rejected?.status, 'rejected');
  assert.match(rejected?.message, /раз в 5 секунд/);
  const roomAfter = author.send('А в комнату можно', 'room');
  await roomAfter.done;
  assert.equal(author.result(roomAfter.id)?.status, 'published');
  casinoChat.forget('pace-author');
  const later = author.send('Прошло пять секунд', 'casino');
  await later.done;
  assert.equal(author.result(later.id)?.status, 'published');
});

test('pages opened before the release keep their floor chat without the casino chat', async context => {
  approveSessions(context);
  const { join } = lobby(context, 'room-legacy');
  const legacy = join('legacy-reader', 'arcade', ROOM_ONLY_CHAT_PROTOCOL), current = join('legacy-current');
  const casino = current.send('Всем привет из новой вкладки', 'casino');
  await casino.done;
  assert.equal(current.result(casino.id)?.status, 'published');
  assert.equal(legacy.chats().some(item => item.requestId === casino.id), false, 'an old page cannot show the casino channel');
  assert.equal(legacy.history().some((item: any) => item.channel === 'casino'), false);
  assert.equal(legacy.received.some(packet => packet.type === 'casino'), false);
  const floor = legacy.send('Старая вкладка пишет в зал');
  await floor.done;
  assert.equal(legacy.result(floor.id)?.status, 'published');
  assert(current.chats().some(item => item.requestId === floor.id), 'the floor still receives an old page message');
  const blocked = legacy.send('Пробую в общий', 'casino');
  await blocked.done;
  assert.equal(legacy.result(blocked.id)?.status, 'rejected');
  assert.equal(casinoChat.read().some(item => item.requestId === blocked.id), false);
});

test('an unknown chat channel is rejected without publication', async context => {
  approveSessions(context);
  const { join } = lobby(context, 'room-channel');
  const author = join('channel-author');
  const id = randomUUID();
  await author.raw({ id, text: 'Странный канал', visitId: author.visit().id, channel: 'everyone' });
  assert.equal(author.result(id)?.status, 'rejected');
  assert.equal(author.chats().length, 0);
  assert.equal(casinoChat.read().some(item => item.requestId === id), false);
});

test('rooms are numbered from one and a closed room frees its number', async context => {
  const first = lobby(context, 'room-number-a'), second = lobby(context, 'room-number-b');
  const a = (first.room as any).roomNumber, b = (second.room as any).roomNumber;
  assert.notEqual(a, b);
  await first.room.onDispose();
  const third = lobby(context, 'room-number-c');
  assert.equal((third.room as any).roomNumber, a, 'the freed number is reused');
});

test('matchmaking fills the fullest open room first and overflows into the fullest full room', async () => {
  const pick = async (rooms: { id: string; clients: number; open: number }[]) => {
    const driver = new LocalDriver();
    for (const room of rooms) (driver as any).rooms.push({ roomId: room.id, name: 'lobby', locked: room.clients >= 35, private: false,
      clients: room.clients, metadata: { number: rooms.indexOf(room) + 1, open: room.open } });
    const found: any = await driver.findOne({ name: 'lobby', locked: false, private: false }, { open: -1, clients: -1 });
    return found?.roomId;
  };
  assert.equal(await pick([{ id: 'small', clients: 4, open: 1 }, { id: 'busy', clients: 27, open: 1 }, { id: 'full', clients: 31, open: 0 }]), 'busy');
  assert.equal(await pick([{ id: 'a', clients: 30, open: 0 }, { id: 'b', clients: 33, open: 0 }, { id: 'c', clients: 31, open: 0 }]), 'b');
  assert.equal(await pick([{ id: 'a', clients: 35, open: 0 }, { id: 'b', clients: 35, open: 0 }]), undefined, 'a new room opens only when every room is at the hard limit');
});

test('the casino summary counts everyone online and names the current room', () => {
  const summary = casinoSummary([{ id: 'x', number: 1, players: 30 }, { id: 'y', number: 2, players: 4 }], 2);
  assert.deepEqual(summary, { room: 2, online: 34, rooms: [{ id: 'x', number: 1, players: 30 }, { id: 'y', number: 2, players: 4 }] });
});
