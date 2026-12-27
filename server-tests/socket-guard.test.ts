import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { defineRoom, defineServer, matchMaker, Room } from '@colyseus/core';
import WebSocket from 'ws';
import { dropUnconfirmed, GuardedWebSocketTransport, namesSeat } from '../server/socketGuard';

const SEAT = '/process/room?sessionId=seat';

/** A server whose room accepts every seat, so that a connection stays open like one of a player. */
async function server(t: TestContext, maxUnsentBytes?: number) {
  const http: Server = createServer(), transport = new GuardedWebSocketTransport({ server: http, maxPayload: 8192, pingInterval: 0 }, maxUnsentBytes);
  transport.wss.removeAllListeners('connection');
  transport.wss.on('connection', (client: WebSocket) => { client.on('error', () => {}); });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const sockets: Socket[] = [];
  t.after(() => { for (const socket of sockets) socket.destroy(); transport.shutdown(); });
  return { transport, async open(path: string) {
    const socket = connect((http.address() as AddressInfo).port, '127.0.0.1');
    sockets.push(socket);
    socket.on('error', () => {});
    socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n`
      + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
    const [head] = await once(socket, 'data') as [Buffer];
    return { socket, status: Number(head.toString().split(' ')[1]) };
  } };
}

test('a flood of pings from a client that reads nothing leaves nothing in the memory of the server', async t => {
  const { transport, open } = await server(t), { socket, status } = await open(SEAT);
  assert.equal(status, 101);
  const client = [...transport.wss.clients][0];
  let pings = 0;
  client.on('ping', () => { pings++; });
  socket.pause();
  const frames = Buffer.concat(Array(10_000).fill(Buffer.from([0x89, 0x80, 1, 2, 3, 4])));
  for (let i = 0; i < 10; i++) if (!socket.write(frames)) await once(socket, 'drain');
  while (pings < 100_000) await wait(20);
  assert.equal(client.bufferedAmount, 0);
  assert.equal(client.readyState, client.OPEN);
});

test('a connection that names no room and no seat is refused before it opens', async t => {
  const { transport, open } = await server(t);
  for (const path of ['/', '/?sessionId=seat', '/process/room', '/process/room?sessionId=', '/room?sessionId=seat']) {
    assert.equal(namesSeat(path), false, path);
    assert.equal((await open(path)).status, 401, path);
  }
  assert.equal(transport.wss.clients.size, 0);
  assert.equal(namesSeat(undefined), false);
  assert.equal(namesSeat('/abc-1/Room_2?sessionId=x&reconnectionToken=y'), true);
});

test('a client that stops reading is dropped with everything kept for it, and the others stay', async t => {
  const { transport, open } = await server(t, 256 * 1024);
  const slow = await open(SEAT), good = await open(SEAT);
  const [slowClient, goodClient] = [...transport.wss.clients];
  slow.socket.pause();
  good.socket.resume();
  const closed = once(slowClient, 'close');
  for (let i = 0; i < 200; i++) for (const client of [slowClient, goodClient]) client.send(Buffer.alloc(32 * 1024));
  await closed;
  assert.deepEqual([...transport.wss.clients], [goodClient]);
  assert.equal(goodClient.readyState, goodClient.OPEN);
});

test('a client that never confirms its join and goes on asking is dropped; one that confirms gets its answers', async t => {
  class Answers extends Room {
    override onCreate() {
      this.onMessage('ask', client => { client.send('answer', 'x'.repeat(10_000)); });
      this.clock.setInterval(() => dropUnconfirmed([...this.clients], 128 * 1024), 100);
    }
  }
  const http = createServer(), transport = new GuardedWebSocketTransport({ server: http, pingInterval: 0 });
  const game = defineServer({ transport, rooms: { answers: defineRoom(Answers) }, greet: false, gracefullyShutdown: false });
  await game.listen(0, '127.0.0.1');
  t.after(() => game.gracefullyShutdown(false));
  const JOIN = Buffer.from([10]), ASK = Buffer.concat([Buffer.from([13, 0xa3]), Buffer.from('ask')]);
  /** The page answers the first message of the room, the confirmation of its seat, with the same code. */
  const join = async (confirms: boolean) => {
    const seat = await matchMaker.joinOrCreate('answers', {});
    const socket = new WebSocket(`ws://127.0.0.1:${(http.address() as AddressInfo).port}/${seat.processId}/${seat.roomId}?sessionId=${seat.sessionId}`), heard = { bytes: 0 };
    socket.on('error', () => {});
    const [first] = await once(socket, 'message') as [Buffer];
    assert.equal(first[0], JOIN[0]);
    socket.on('message', (data: Buffer) => { heard.bytes += data.length; });
    if (confirms) socket.send(JOIN);
    return { socket, heard };
  };
  const good = await join(true), silent = await join(false), closed = once(silent.socket, 'close');
  for (let i = 0; i < 20; i++) { good.socket.send(ASK); silent.socket.send(ASK); }
  await closed;
  assert.ok(good.heard.bytes >= 200_000, String(good.heard.bytes));
  assert.deepEqual([silent.heard.bytes, good.socket.readyState], [0, WebSocket.OPEN]);
  good.socket.close();
});
