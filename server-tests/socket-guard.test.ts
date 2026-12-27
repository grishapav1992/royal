import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type WebSocket from 'ws';
import { GuardedWebSocketTransport, namesSeat } from '../server/socketGuard';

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
