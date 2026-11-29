import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STREET, STREET_OBSTACLES } from '../src/shared/street';
import { SEATS, DRINKS, ALL_DRINKS, hallObstacles } from '../src/shared/world';
import { findPath, walkable } from '../src/game/navigation';
import { StreetLife } from '../src/game/StreetLife';
import * as streetPlay from '../src/shared/streetPlay';
import {
  STREET_KIOSK, KIOSK_DRINK_IDS, SNOW_ROLL_MAX, SNOWMAN_LIMIT, SNOWMAN_COMPLETE_MS,
  atStreetKiosk, placeSnowball, snowRollRadius, streetEvening,
} from '../src/shared/streetPlay';
import { StreetSnow } from '../server/streetSnow';
import { LobbyState, Player } from '../server/state';
import { LobbyRoom } from '../server/LobbyRoom';
import { accounts } from '../server/accounts';

const benchSeats = SEATS.filter(seat => seat.hall === 'street');

test('kiosk and bench seats are reachable from the street entrance', () => {
  const obstacles = hallObstacles('street');
  assert.equal(benchSeats.length, 6);
  for (const target of [STREET_KIOSK.approach, ...benchSeats.map(s => s.entry)]) {
    assert(walkable(target.x, target.y, obstacles, 12), JSON.stringify(target));
    assert(findPath(STREET.spawn, target, obstacles).length, JSON.stringify(target));
  }
  assert(atStreetKiosk({ hall: 'street', ...STREET_KIOSK.approach }));
  assert(!atStreetKiosk({ hall: 'arcade', ...STREET_KIOSK.approach }));
  assert(!walkable(STREET_KIOSK.x, STREET_KIOSK.y - 30, obstacles));
  for (const seat of benchSeats) assert(Math.hypot(seat.x - seat.entry.x, seat.y - seat.entry.y) <= 60);
});

test('decorative pedestrians never walk through the kiosk', () => {
  const life = new StreetLife(), o = STREET_KIOSK.obstacle;
  for (let i = 0; i < 4000; i++) {
    for (const p of life.advance(100).pedestrians) assert(!(p.x > o.x - 8 && p.x < o.x + o.w + 8 && p.y > o.y - 8 && p.y < o.y + o.h + 8), JSON.stringify(p));
  }
});

test('kiosk drinks stay off Mira\'s bar menu and persist as known drinks', () => {
  for (const id of KIOSK_DRINK_IDS) assert(ALL_DRINKS.some(d => d.id === id), id);
  assert(!DRINKS.some(d => d.id === 'cocoa' || d.id === 'mulled-wine'));
  assert.equal(ALL_DRINKS.find(d => d.id === 'cocoa')!.strength, 0);
  assert(ALL_DRINKS.find(d => d.id === 'mulled-wine')!.strength > 0);
});

test('rolled snow balls grow to a limit', () => {
  assert.equal(snowRollRadius(0), 10);
  assert(snowRollRadius(400) > 20 && snowRollRadius(400) < SNOW_ROLL_MAX);
  assert.equal(snowRollRadius(100000), SNOW_ROLL_MAX);
});

test('snowman placement stacks smaller balls, refuses blocking spots and keeps the limit', () => {
  const spot = { x: 1545, y: 1112 };
  assert.equal(placeSnowball(spot, 30, [], STREET_OBSTACLES).kind, 'new');
  assert.equal(placeSnowball(spot, 14, [], STREET_OBSTACLES).kind, 'refused');
  assert.equal(placeSnowball({ x: 840, y: 1000 }, 30, [], STREET_OBSTACLES).kind, 'refused', 'the entrance stays clear');
  assert.equal(placeSnowball({ x: 1180, y: 1120 }, 30, [], STREET_OBSTACLES).kind, 'refused', 'not on a bench');
  assert.equal(placeSnowball({ x: 1500, y: 700 }, 30, [], STREET_OBSTACLES).kind, 'refused', 'only on the front snow');
  const base = { id: 'a', ...spot, parts: [30], builder: 'A', complete: false, meltAt: 0 };
  assert.deepEqual(placeSnowball({ x: spot.x + 10, y: spot.y }, 22, [base], STREET_OBSTACLES), { kind: 'stack', id: 'a' });
  assert.equal(placeSnowball({ x: spot.x + 10, y: spot.y }, 29, [base], STREET_OBSTACLES).kind, 'refused');
  assert.equal(placeSnowball({ x: spot.x, y: spot.y }, 12, [{ ...base, parts: [30, 22, 16], complete: true }], STREET_OBSTACLES).kind, 'refused');
  const many = Array.from({ length: SNOWMAN_LIMIT }, (_, i) => ({ ...base, id: 'm' + i, x: 400 + i * 120, y: 1150 }));
  assert.equal(placeSnowball({ x: 2000, y: 1010 }, 30, many, STREET_OBSTACLES).kind, 'refused');
});

function snowRoom() {
  const state = new LobbyState(), snow = new StreetSnow(state);
  const add = (id: string, x: number, y: number) => { const p = new Player(); Object.assign(p, { hall: 'street', x, y, name: id }); state.players.set(id, p); return p; };
  return { state, snow, add };
}

test('snowball fights and roof fireworks are removed from the shared rules and player state', () => {
  for (const name of ['SNOW_DRIFTS', 'ROOF_SNOW_DRIFTS', 'MAX_SNOWBALLS', 'snowballLanding', 'nearSnowDrift', 'ROOF_FIREWORKS', 'nearFireworks', 'fireworkBurst']) assert(!(name in streetPlay), name);
  const p = new Player() as unknown as Record<string, unknown>;
  for (const field of ['snowballs', 'snowFight', 'snowHitUntil']) assert.equal(p[field], undefined, field);
  assert.equal(p.snowRoll, 0, 'snowmen keep their rolled ball');
});

test('a rolled ball grows over snow, becomes a base, stacks to a finished snowman and melts', () => {
  const { state, snow, add } = snowRoom();
  const p = add('p', 1400, 1150); p.facing = 'right';
  assert.equal(snow.roll('p', p), undefined); assert.equal(p.snowRoll, 10);
  for (let x = 1400; x <= 1900; x += 20) { p.x = x; snow.tick(0); }
  assert(p.snowRoll >= 20, String(p.snowRoll));
  p.x = 1500; p.y = 1112;
  assert.equal(snow.drop('p', p, 1000), undefined); assert.equal(state.snowmen.size, 1); assert.equal(p.snowRoll, 0);
  const id = [...state.snowmen.keys()][0], snowman = state.snowmen.get(id)!;
  const stack = (radius: number, now: number) => { snow.roll('p', p); p.snowRoll = radius; p.x = snowman.x - 34; p.y = snowman.y; return snow.drop('p', p, now); };
  assert.equal(stack(snowman.parts.split(',').map(Number)[0] - 6, 2000), undefined);
  assert.equal(snowman.complete, false);
  assert.equal(stack(12, 3000), undefined);
  assert.equal(snowman.complete, true); assert.equal(snowman.parts.split(',').length, 3); assert.equal(snowman.meltAt, 3000 + SNOWMAN_COMPLETE_MS);
  assert.match(String(stack(10, 4000)), /готов/);
  snow.tick(3000 + SNOWMAN_COMPLETE_MS); assert.equal(state.snowmen.size, 0);
  snow.roll('p', p); p.seat = 'street-bench-0-0'; snow.tick(5000); assert.equal(p.snowRoll, 0, 'sitting down crumbles the ball');
});

test('evening follows Moscow time with a half-hour transition', () => {
  const at = (h: number, m: number) => Date.UTC(2026, 10, 27, h - 3, m);
  assert.equal(streetEvening(at(12, 0)), 0);
  assert.equal(streetEvening(at(16, 45)), .5);
  assert.equal(streetEvening(at(22, 0)), 1);
  assert.equal(streetEvening(at(3, 0)), 1);
  assert.equal(streetEvening(at(8, 15)), .5);
});

test('the room seats players on street benches and serves kiosk drinks only at the kiosk', async context => {
  const session = await accounts.login(`street-play-${crypto.randomUUID()}@example.test`, 'Street-play-password-42!'); await accounts.select(session.account.id, 0);
  const notices: unknown[] = [];
  const client: any = { sessionId: 'street-play-test', auth: await accounts.session(session.token), send(type: string, value: unknown) { if (type === 'notice') notices.push(value); }, leave() {} };
  const room = new LobbyRoom(), handlers = new Map<string, (client: any, data: unknown) => unknown>();
  context.mock.method(room, 'onMessage', (name: string, callback: any) => { handlers.set(name, callback); });
  context.mock.method(room, 'setPatchRate', () => {}); context.mock.method(room, 'setSimulationInterval', () => {}); context.mock.method(room, 'broadcast', () => {}); context.mock.method(room.clock, 'setInterval', () => ({ clear() {} }));
  room.onCreate(); await room.onJoin(client, {}, client.auth);
  try {
    const p = room.state.players.get(client.sessionId)!, seat = benchSeats[1];
    Object.assign(p, { hall: 'street', ...seat.entry });
    handlers.get('sit')!(client, seat.id);
    assert.equal(p.seat, seat.id); assert.equal(p.action, 'sit'); assert.deepEqual({ x: p.x, y: p.y }, { x: seat.x, y: seat.y });
    handlers.get('stand')!(client, undefined);
    assert.equal(p.seat, ''); assert.deepEqual({ x: p.x, y: p.y }, seat.entry);
    await handlers.get('drink')!(client, 'cocoa');
    assert.equal(p.action, 'idle', 'no drinks away from the kiosk');
    Object.assign(p, STREET_KIOSK.approach);
    await handlers.get('drink')!(client, 'beer');
    assert.equal(p.action, 'idle', 'bar drinks are not sold at the kiosk');
    await handlers.get('drink')!(client, 'mulled-wine');
    assert.equal(p.action, 'drink'); assert.equal(p.drink, 'mulled-wine'); assert(p.soberAt > Date.now());
    for (const removed of ['snow-fight', 'snow-pick', 'snow-throw', 'firework']) assert(!handlers.has(removed), removed);
    assert(handlers.has('snow-roll') && handlers.has('snow-drop'));
  } finally { room.onDispose(); room.clock.clear(); await accounts.logout(session.token); }
});

import { ROOF } from '../src/shared/rooftop';

test('roof benches are reachable without closing the roof loop', () => {
  const obstacles = hallObstacles('roof'), roofSeats = SEATS.filter(seat => seat.hall === 'roof');
  assert.equal(roofSeats.length, 6);
  for (const target of roofSeats.map(s => s.entry)) {
    assert(walkable(target.x, target.y, obstacles, 12), JSON.stringify(target));
    assert(findPath(ROOF.spawn, target, obstacles).length, JSON.stringify(target));
  }
  const loop = [...ROOF.loop, ROOF.loop[0]];
  for (let i = 1; i < loop.length; i++) assert(findPath(loop[i - 1], loop[i], obstacles).length, 'roof loop ' + i);
});

test('a ball can only be rolled on the street, not on the roof', () => {
  const state = new LobbyState(), snow = new StreetSnow(state), a = new Player();
  Object.assign(a, { hall: 'roof', x: 1000, y: 1100, name: 'a' }); state.players.set('a', a);
  assert.match(String(snow.roll('a', a)), /снегу перед казино/); assert.equal(a.snowRoll, 0);
});

import { TOILET } from '../src/shared/toilet';
import { toiletCubicleOpen } from '../src/shared/toilet';
import { HAND_DRYER, TOILET_SINKS, WASH_SOBER_MS, nearDryer, nearSink } from '../src/shared/toiletPlay';

test('restroom sinks and the dryer are reachable; cubicles are not seats and never lock', () => {
  const obstacles = hallObstacles('toilet');
  assert.equal(SEATS.filter(s => s.hall === 'toilet').length, 0);
  for (const target of [HAND_DRYER.approach, ...TOILET_SINKS]) {
    assert(walkable(target.x, target.y, obstacles, 12), JSON.stringify(target));
    assert(findPath(TOILET.spawn, target, obstacles).length, JSON.stringify(target));
  }
  assert(nearDryer({ hall: 'toilet', ...HAND_DRYER.approach })); assert.equal(nearSink({ hall: 'toilet', ...TOILET_SINKS[1] }), 1);
  const cubicle = TOILET.cubicles[0];
  assert(toiletCubicleOpen(cubicle.id, [{ x: cubicle.x + cubicle.w / 2, y: cubicle.y + cubicle.h - 24 }]), 'the door opens for a visitor');
});

test('washing at the sink takes five minutes off the drinking timer, never below sober', async context => {
  const session = await accounts.login(`restroom-${crypto.randomUUID()}@example.test`, 'Restroom-password-42!'); await accounts.select(session.account.id, 0);
  const notices: unknown[] = [], acts: unknown[] = [];
  const client: any = { sessionId: 'restroom-test', auth: await accounts.session(session.token), send(type: string, value: unknown) { if (type === 'notice') notices.push(value); if (type === 'toilet-act') acts.push(value); }, leave() {} };
  const room = new LobbyRoom(), handlers = new Map<string, (client: any, data: unknown) => unknown>();
  context.mock.method(room, 'onMessage', (name: string, callback: any) => { handlers.set(name, callback); });
  context.mock.method(room, 'setPatchRate', () => {}); context.mock.method(room, 'setSimulationInterval', () => {}); context.mock.method(room, 'broadcast', () => {}); context.mock.method(room.clock, 'setInterval', () => ({ clear() {} }));
  room.onCreate(); await room.onJoin(client, {}, client.auth);
  (room.clients as any).push(client); // hall events go to connected clients
  try {
    const p = room.state.players.get(client.sessionId)!;
    const drunk = await accounts.drinking.consume(session.account.id, 'whisky');
    Object.assign(p, { hall: 'toilet', ...TOILET_SINKS[0] });
    await handlers.get('wash')!(client, undefined);
    const after = await accounts.drinking.read(session.account.id);
    assert(Math.abs(drunk.soberAt - WASH_SOBER_MS - after.soberAt) < 2000, `${drunk.soberAt} ${after.soberAt}`);
    assert.equal(p.soberAt, after.soberAt); assert.equal(acts.length, 1); assert.match(String(notices.at(-1)), /минус пять минут/);
    await handlers.get('wash')!(client, undefined);
    assert.equal((await accounts.drinking.read(session.account.id)).soberAt, after.soberAt, 'cooldown');
    Object.assign(p, HAND_DRYER.approach); handlers.get('dry')!(client, undefined); assert.equal(acts.length, 2);
    handlers.get('sit')!(client, 'toilet-cubicle-0'); assert.equal(p.seat, '', 'cubicles cannot be locked');
  } finally { room.onDispose(); room.clock.clear(); await accounts.logout(session.token); }
});

import { EMOTE_COOLDOWN_MS } from '../src/shared/emotes';

test('emotes: valid gestures only, a short pause, and a dance stops when the dancer walks', async context => {
  const session = await accounts.login(`emote-${crypto.randomUUID()}@example.test`, 'Emote-password-42!'); await accounts.select(session.account.id, 0);
  const client: any = { sessionId: 'emote-test', auth: await accounts.session(session.token), send() {}, leave() {} };
  const room = new LobbyRoom(), handlers = new Map<string, (client: any, data: unknown) => unknown>();
  context.mock.method(room, 'onMessage', (name: string, callback: any) => { handlers.set(name, callback); });
  context.mock.method(room, 'setPatchRate', () => {}); context.mock.method(room, 'setSimulationInterval', () => {}); context.mock.method(room, 'broadcast', () => {}); context.mock.method(room.clock, 'setInterval', () => ({ clear() {} }));
  room.onCreate(); await room.onJoin(client, {}, client.auth);
  try {
    const p = room.state.players.get(client.sessionId)!;
    handlers.get('emote')!(client, 'shout'); assert.equal(p.emote, '');
    handlers.get('emote')!(client, 'wave'); assert.equal(p.emote, 'wave'); assert(p.emoteUntil > Date.now());
    handlers.get('emote')!(client, 'clap'); assert.equal(p.emote, 'wave', 'pause between gestures');
    context.mock.timers.enable({ apis: ['Date'], now: Date.now() + EMOTE_COOLDOWN_MS + 10 });
    handlers.get('emote')!(client, 'dance'); assert.equal(p.emote, 'dance');
    p.moving = true; Reflect.get(room, 'tick').call(room, .05); assert.equal(p.emote, '', 'walking away ends the dance');
  } finally { context.mock.timers.reset(); room.onDispose(); room.clock.clear(); await accounts.logout(session.token); }
});
