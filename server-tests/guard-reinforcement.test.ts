import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUARD_BURST_SPEED, GUARD_CHASE_SPEED, GUARD_TIRED_AFTER_SECONDS, GUARD_TIRED_SPEED, GUARD_WARNING_SECONDS, Guards } from '../server/guards';
import { BACKUP_LINES, SECURITY_DOOR, backupGuardId } from '../src/shared/securityRoom';
import { LobbyState, Player } from '../server/state';
import { walkable } from '../src/game/navigation';
import type { SecurityDecision } from '../src/shared/security';
import { hallObstacles, PLAYER_SPRINT_SPEED } from '../src/shared/world';

type Pursuit = Parameters<Guards['pursue']>[1];
const pursuit = (id: string): Pursuit => ({ id, sanctionId: 'episode-' + id, until: 4_000_000_000_000, reason: 'spam' });

function club() {
  const state = new LobbyState();
  const captures: string[] = [];
  const guards = new Guards(state, () => {}, () => .3, () => 1, {
    marked: () => undefined,
    capture: async id => { captures.push(id); return { kind: 'ejecting', until: 4_000_000_000_000 } satisfies SecurityDecision; },
  });
  const add = (id: string, hall: string, x: number, y: number) => {
    const player = new Player(); Object.assign(player, { hall, x, y });
    assert(walkable(x, y, hallObstacles(hall)), id + ' stands on open floor');
    state.players.set(id, player); return player;
  };
  return { state, guards, captures, add };
}

/** The radio backup on duty, whichever of the guard room's three it is. */
const backupOf = (state: LobbyState) => { const id = Array.from(state.guards.keys()).find(key => key !== 'security'); return id ? state.guards.get(id) : undefined; };
const step = (guards: Guards, seconds: number) => { for (let t = 0; t < seconds - 1e-9; t += .05) guards.tick(.05); };

test('the guard shouts and pauses, then runs a little slower than a sprinting player', () => {
  assert(GUARD_CHASE_SPEED < PLAYER_SPRINT_SPEED, 'a sprinting player slowly pulls away');
  assert(GUARD_BURST_SPEED > PLAYER_SPRINT_SPEED, 'a close guard lunges faster than a sprint');
  assert(GUARD_TIRED_SPEED < GUARD_CHASE_SPEED);
  const { state, guards, add } = club();
  const guard = state.guards.get('security')!;
  add('runner', 'arcade', 1100, 640);
  assert.equal(guards.pursue('runner', pursuit('runner')), true);
  guards.tick(.05);
  assert.equal(guard.speech, 'Эй, стоять!');
  const start = { x: guard.x, y: guard.y };
  step(guards, GUARD_WARNING_SECONDS - .15);
  assert(Math.hypot(guard.x - start.x, guard.y - start.y) < 1, 'the guard holds still while shouting');
  step(guards, .3);
  const running = { x: guard.x, y: guard.y };
  guards.tick(.2);
  const speed = Math.hypot(guard.x - running.x, guard.y - running.y) / .2;
  assert(Math.abs(speed - GUARD_CHASE_SPEED) < 1, `chase speed ${speed}`);
});

test('a guard close to a player in sight lunges', () => {
  const { state, guards, add } = club();
  const guard = state.guards.get('security')!;
  Object.assign(guard, { x: 2300, y: 1150 });
  add('runner', 'arcade', 2430, 1150);
  assert.equal(guards.pursue('runner', pursuit('runner')), true);
  step(guards, GUARD_WARNING_SECONDS + .1);
  const before = { x: guard.x, y: guard.y };
  guards.tick(.05);
  const speed = Math.hypot(guard.x - before.x, guard.y - before.y) / .05;
  assert(Math.abs(speed - GUARD_BURST_SPEED) < 1, `lunge speed ${speed}`);
});

test('after a long run the guard tires and slows down for a moment', () => {
  const { state, guards, captures, add } = club();
  const guard = state.guards.get('security')!;
  Object.assign(guard, { x: 2400, y: 1150 });
  const runner = add('runner', 'arcade', 2150, 1150);
  assert.equal(guards.pursue('runner', pursuit('runner')), true);
  let tiredAt = -1, seconds = 0, slow = Infinity;
  for (let i = 0; i < 400 && tiredAt < 0; i++) {
    // The runner keeps hopping ahead along an open stretch, always in sight and never reached.
    if (Math.hypot(runner.x - guard.x, runner.y - guard.y) < 140) runner.x = guard.x + (guard.x - 1950 > 2650 - guard.x ? -230 : 230);
    const before = { x: guard.x, y: guard.y };
    guards.tick(.05); seconds += .05;
    if (guard.speech === 'Уф… стой…') { tiredAt = seconds; guards.tick(.05); slow = Math.hypot(guard.x - before.x, guard.y - before.y); }
  }
  assert.deepEqual(captures, []);
  assert(tiredAt >= GUARD_TIRED_AFTER_SECONDS, `tired after ${tiredAt}s`);
  assert(tiredAt < GUARD_TIRED_AFTER_SECONDS + GUARD_WARNING_SECONDS + .2, `tired after ${tiredAt}s`);
  const before = { x: guard.x, y: guard.y };
  guards.tick(.1);
  const speed = Math.hypot(guard.x - before.x, guard.y - before.y) / .1;
  assert(Math.abs(speed - GUARD_TIRED_SPEED) < 1 || speed < 1, `tired speed ${speed} (${slow})`);
});

test('a second violator while the house guard is busy brings the second guard by radio', () => {
  const { state, guards, add } = club();
  const house = state.guards.get('security')!;
  add('first', 'arcade', 700, 640);
  assert.equal(guards.pursue('first', pursuit('first')), true);
  guards.tick(.05);
  assert.equal(house.target, 'first');

  add('second', 'arcade', 1600, 900);
  assert.equal(guards.pursue('second', pursuit('second')), true);
  const backup = backupOf(state);
  assert(backup, 'the second guard comes on duty');
  assert.equal(backup.hall, 'arcade');
  assert.equal(house.speech, 'Вызываю подмогу.');
  for (let i = 0; i < 40 && backup.target !== 'second'; i++) guards.tick(.05);
  assert.equal(backup.target, 'second');
  assert.equal(house.target, 'first', 'the house guard keeps the first pursuit');
  assert.equal(guards.pursue('second', pursuit('second-again')), false, 'one player is pursued once');
});

test('a single violator on another floor is fetched by the house guard, without a radio call', () => {
  const { state, guards, add } = club();
  add('upstairs', 'github', 1100, 1150);
  assert.equal(guards.pursue('upstairs', pursuit('upstairs')), true);
  assert.equal(Boolean(backupOf(state)), false, 'one violator is not mass trouble');
  guards.tick(.05);
  assert.equal(state.guards.get('security')!.target, 'upstairs', 'the house guard goes upstairs himself');
});

test('three fresh violations within five minutes bring the second guard', () => {
  const { state, guards, add } = club();
  add('a', 'arcade', 700, 640); add('b', 'arcade', 1100, 640); add('c', 'tables', 900, 1100);
  guards.pursue('a', pursuit('a')); guards.tick(.05); guards.cancelPursuit('a'); guards.tick(.05);
  guards.pursue('b', pursuit('b')); guards.tick(.05); guards.cancelPursuit('b'); guards.tick(.05);
  assert.equal(Boolean(backupOf(state)), false);
  assert.equal(guards.pursue('c', pursuit('c')), true);
  assert(Boolean(backupOf(state)), 'the third violation upstairs is answered by radio');
  assert.equal(backupOf(state)!.hall, 'tables');
});

test('the second guard goes off duty after twenty seconds without work', () => {
  const { state, guards, add } = club();
  add('first', 'arcade', 700, 640);
  guards.pursue('first', pursuit('first')); guards.tick(.05);
  add('upstairs', 'tables', 900, 1100);
  guards.pursue('upstairs', pursuit('upstairs'));
  assert(Boolean(backupOf(state)), 'a second pursuit while the house guard is busy brings backup');
  for (let i = 0; i < 10; i++) guards.tick(.05);
  guards.cancelPursuit('upstairs'); guards.cancelPursuit('first');
  let seconds = 0;
  for (let i = 0; i < 1400 && Boolean(backupOf(state)); i++) { guards.tick(.05); seconds += .05; }
  assert.equal(Boolean(backupOf(state)), false, 'the second guard leaves through a door');
  assert(seconds >= 20 && seconds < 40, `left after ${seconds}s`);
  assert.equal(state.guards.size, 1);

  add('later', 'tables', 950, 1100);
  assert.equal(guards.pursue('later', pursuit('later')), true);
  assert(Boolean(backupOf(state)), 'a third violation soon after brings the second guard again');
});

test('a player who escaped is left alone by patrols for a while, and two escapes bring the second guard', () => {
  const state = new LobbyState();
  const marked = { id: 'marked', sanctionId: 'episode-escaper', until: 4_000_000_000_000, reason: '' } as const;
  const guards = new Guards(state, () => {}, () => .3, () => 1, {
    marked: id => id === 'escaper' ? marked : undefined,
    capture: async () => null,
  });
  const guard = state.guards.get('security')!;
  const escaper = new Player(); Object.assign(escaper, { hall: 'arcade', x: 700, y: 640 }); state.players.set('escaper', escaper);
  const escape = () => {
    assert.equal(guards.pursue('escaper', marked), true);
    guards.tick(.05);
    assert.equal(guard.target, 'escaper');
    Object.assign(escaper, { x: 1100, y: 640 });
    for (let i = 0; i < 600 && guard.target; i++) guards.tick(.05);
    assert.equal(guard.target, '', 'the guard gives up');
    assert.equal(guard.speech, 'Ушёл. Ещё встретимся.');
  };
  escape();
  // Standing right in front of the returning guard: no new pursuit during the grace.
  Object.assign(escaper, { x: guard.x + 60, y: guard.y });
  guard.facing = 'right';
  for (let i = 0; i < 40; i++) guards.tick(.05);
  assert.equal(guard.target, '', 'an escaped player is not chased again at once');
  Object.assign(escaper, { x: 700, y: 640 });
  escape();
  const upstairs = new Player(); Object.assign(upstairs, { hall: 'tables', x: 900, y: 1100 }); state.players.set('upstairs', upstairs);
  escaper.hall = 'tables'; Object.assign(escaper, { x: 900, y: 1100 }); state.players.delete('upstairs');
  assert.equal(guards.pursue('escaper', marked), true);
  assert(Boolean(backupOf(state)), 'a repeat escaper upstairs is answered by radio');
});

test('on the first floor the backups step out of the guard room door in turn', () => {
  const { state, guards, add } = club();
  add('first', 'arcade', 700, 640);
  guards.pursue('first', pursuit('first')); guards.tick(.05);
  add('second', 'arcade', 1600, 900);
  assert.equal(guards.pursue('second', pursuit('second')), true);
  const backup = state.guards.get(backupGuardId('polyclinic'));
  assert(backup, 'the polyclinic guard comes first');
  assert.equal(backup.hall, SECURITY_DOOR.hall);
  assert(Math.abs(backup.x - SECURITY_DOOR.entry.x) < 30 && Math.abs(backup.y - SECURITY_DOOR.entry.y) < 30, 'he appears in the doorway');
  assert.equal(backup.phase, 'enter');
  assert.equal(backup.speech, BACKUP_LINES.polyclinic.arriving);
  assert(walkable(SECURITY_DOOR.entry.x, SECURITY_DOOR.entry.y, hallObstacles('arcade')), 'the doorway is open floor');
  assert(walkable(SECURITY_DOOR.arrival.x, SECURITY_DOOR.arrival.y, hallObstacles('arcade')));
});

test('off duty on the first floor the backup walks back into the guard room, then the next one takes a turn', () => {
  const { state, guards, add } = club();
  add('first', 'arcade', 700, 640);
  guards.pursue('first', pursuit('first')); guards.tick(.05);
  add('second', 'arcade', 1600, 900);
  guards.pursue('second', pursuit('second'));
  for (let i = 0; i < 10; i++) guards.tick(.05);
  guards.cancelPursuit('second'); guards.cancelPursuit('first');
  let last = { x: 0, y: 0, phase: '' };
  for (let i = 0; i < 1400 && backupOf(state); i++) { const b = backupOf(state)!; last = { x: b.x, y: b.y, phase: b.phase }; guards.tick(.05); }
  assert.equal(backupOf(state), undefined, 'the backup went off duty');
  assert.equal(last.phase, 'door');
  assert(Math.hypot(last.x - SECURITY_DOOR.entry.x, last.y - SECURITY_DOOR.entry.y) < 30, `he left through the guard room door at ${last.x},${last.y}`);

  add('third', 'arcade', 900, 700); add('fourth', 'arcade', 1700, 900);
  guards.pursue('third', pursuit('third')); guards.tick(.05);
  guards.pursue('fourth', pursuit('fourth'));
  assert(state.guards.get(backupGuardId('bodyguard')), 'the bodyguard has the next turn');
});
