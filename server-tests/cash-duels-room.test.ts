import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import type { Client } from '@colyseus/core';

// The hall with the cash games switched on. No payment service answers behind this address, and none of these scenarios needs one.
process.env.CASH_GAMES_ENABLED = 'true';
process.env.PAYMENTS_SERVICE_URL = 'http://127.0.0.1:9';
process.env.PAYMENTS_REQUEST_SECRET ??= 'a'.repeat(64); process.env.PAYMENTS_EVENT_SECRET ??= 'b'.repeat(64);
const { accounts } = await import('../server/accounts');
const { cashGames } = await import('../server/cash');
const { LobbyRoom } = await import('../server/LobbyRoom');
after(async () => { await cashGames!.stop(); await accounts.close(); });

test('the hall refuses a fight dearer than the limit to a player with the money of the cashier when the stake is chosen, and passes everything else on', async context => {
  const room = new LobbyRoom(), handlers = new Map<string, (client: Client, value?: unknown) => unknown>();
  context.mock.method(room, 'onMessage', (type: string, handler: (client: Client, value?: unknown) => unknown) => { handlers.set(type, handler); });
  for (const name of ['setPatchRate', 'setSimulationInterval', 'broadcast'] as const) context.mock.method(room, name, () => {});
  context.mock.method(room.clock, 'setInterval', () => ({ clear() {} }));
  room.onCreate(); context.after(() => { room.onDispose(); room.clock.clear(); });
  const enter = async (email: string, cash: boolean) => {
    const { account, token } = await accounts.login(email, 'Test-password-42!');
    await accounts.select(account.id, 0, email.slice(0, 4));
    if (cash) await cashGames!.deposit(account.id, createHash('sha256').update(randomUUID()).digest('hex'), 200_000_000n);
    const packets: { type: string; value: unknown }[] = [];
    const client = { sessionId: randomUUID(), send(type: string, value: unknown) { packets.push({ type, value }); }, leave() {} } as unknown as Client;
    client.auth = (await accounts.session(token))!; room.clients.push(client);
    await room.onJoin(client, { money: cash ? 'cash' : 'play' }, client.auth);
    return { packets, id: client.sessionId, tell: (money: string) => handlers.get('shown-money')!(client, money), choose: async (value: unknown) => { packets.length = 0; await handlers.get('activity')!(client, value); return packets.map(packet => packet.type); } };
  };
  const passed: unknown[] = [], activities = Reflect.get(room, 'activities') as { handle: (id: string, value: unknown) => void };
  context.mock.method(activities, 'handle', (_id: string, value: unknown) => { passed.push(value); });
  const cash = await enter('cash-room@example.test', true), play = await enter('play-room@example.test', false);
  const stake = (value: number) => ({ type: 'combat-stake', match: randomUUID(), stake: value });
  assert.deepEqual(await cash.choose(stake(100)), ['notice', 'activities']);
  assert.match(String(cash.packets[0]!.value), /до 50 \$/); assert.equal(passed.length, 0);
  assert.deepEqual(await cash.choose(stake(50)), []); assert.deepEqual(await play.choose(stake(100)), []); await cash.choose(null); await cash.choose({ type: 'leave' });
  assert.equal(passed.length, 4);

  // Readiness for a fight on the test balance is not readiness to stake the money of the cashier.
  const fight = { id: randomUUID(), phase: 'waiting', stake: 10, ready: [play.id] };
  const combat = Reflect.get(activities, 'combat'); Reflect.set(activities, 'combat', { state: fight });
  passed.length = 0; play.packets.length = 0;
  await play.tell('play'); await cash.tell('cash'); assert.equal(passed.length, 0, 'nothing has changed');
  await play.tell('cash'); assert.deepEqual(passed, [{ type: 'combat-stake', match: fight.id, stake: 10 }]);
  assert.match(String(play.packets.find(packet => packet.type === 'notice')!.value), /подтверди готовность ещё раз/);
  await play.tell('cash'); assert.equal(passed.length, 1);
  fight.phase = 'playing'; await play.tell('play'); assert.equal(passed.length, 1, 'a fight that has begun goes on');
  Reflect.set(activities, 'combat', combat);
});
