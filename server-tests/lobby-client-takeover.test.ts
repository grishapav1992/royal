import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { LOBBY_PLACE_HELD, LOBBY_TAKEN_OVER } from '../src/shared/lobbyConnection';

// Bundle the browser client with only the transport replaced, preserving its
// real claim, message matching, timeout and reconnection lifecycle.
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/network/LobbyClient.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', write: false,
  define: { 'import.meta.env.VITE_SERVER_URL': '"http://127.0.0.1:2567"', 'import.meta.env.DEV': 'false' },
  plugins: [{ name: 'test-lobby-transport', setup(builder) {
    builder.onResolve({ filter: /^@colyseus\/sdk$/ }, () => ({ path: 'test-sdk', namespace: 'test-sdk' }));
    builder.onLoad({ filter: /.*/, namespace: 'test-sdk' }, () => ({ contents: `
      export class Client {}
      export class MatchMakeError extends Error { constructor(message, code) { super(message); this.code = code; } }
      export const ErrorCode = { MATCHMAKE_INVALID_ROOM_ID: 522, MATCHMAKE_EXPIRED: 524 };
    `, loader: 'js' }));
  } }],
});
const { LobbyClient } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64')) as typeof import('../src/network/LobbyClient');

class FakeRoom {
  roomId = 'hall'; sessionId = 'session'; reconnectionToken = 'hall:token';
  reconnection = { minUptime: 0, minDelay: 0, maxDelay: 0, maxRetries: 0, delay: 0, backoff: () => 0 };
  closed?: (code: number) => void;
  onMessage() {} onStateChange() {} onDrop() {} onReconnect() {} onError() {} send() {}
  onLeave(callback: (code: number) => void) { this.closed = callback; }
  async leave() {}
}
function fixture(context: TestContext, join: (options: unknown) => Promise<unknown>) {
  const statuses: string[] = [], ignore = () => {};
  const client = new LobbyClient({ npcTime: ignore, guards: ignore, guests: ignore, mira: ignore, joined: ignore, players: ignore, chat: ignore,
    history: ignore, activities: ignore, note: ignore, notice: ignore, status: status => statuses.push(status) });
  (client as any).client = { joinOrCreate: (_: string, options: unknown) => join(options), joinById: (_: string, options: unknown) => join(options) };
  context.after(() => client.leave());
  return { client, statuses };
}

test('only an entry the player asked for takes the place over', async context => {
  const sent: any[] = [];
  const { client } = fixture(context, async options => { sent.push(options); return new FakeRoom(); });
  await client.join(); client.leave();
  await client.join(undefined, false, 'account', true);
  assert.deepEqual(sent, [{ activityProtocol: 1, money: 'play' }, { activityProtocol: 1, money: 'play', takeover: true }]);
});

test('a closed place is not fought for: the tab stays out until its player asks', async context => {
  const room = new FakeRoom(); let joins = 0;
  const { client, statuses } = fixture(context, async () => { joins++; return room; });
  await client.join(); assert.equal(client.takenOver, false);
  room.closed!(LOBBY_TAKEN_OVER);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(joins, 1); assert.equal(statuses.at(-1), 'disconnected'); assert.equal(client.takenOver, true);
});

test('a tab returning to a place another device holds stops trying and never takes it over by itself', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const room = new FakeRoom(), sent: any[] = [];
  const { client, statuses } = fixture(context, async options => {
    sent.push(options); if (sent.length === 1) return room;
    throw Object.assign(new Error('held'), { code: LOBBY_PLACE_HELD });
  });
  await client.join(); room.closed!(1006);
  for (let step = 0; step < 40 && statuses.at(-1) !== 'disconnected'; step++) { await new Promise(resolve => setImmediate(resolve)); context.mock.timers.tick(1000); }
  assert.equal(statuses.at(-1), 'disconnected'); assert.equal(client.takenOver, true);
  assert.equal(sent.length, 5); assert(sent.every(options => !options.takeover));
});
