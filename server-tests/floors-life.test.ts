import test from 'node:test';
import assert from 'node:assert/strict';
import { findPath, walkable, type Point } from '../src/game/navigation';
import { HALLS, SEATS, hallObstacles, hallLinks, type HallId } from '../src/shared/world';
import { FLOOR_DECOR, decorBounds, floorDecorObstacles, DECOR_SEATS, WALL_DECOR } from '../src/shared/floorDecor';
import { guestStops } from '../src/shared/ambientGuests';
import { CHESTS, TREE, TREE_VIEW, nearbyChest } from '../src/game/holidayLayout';
import { GUARD_STOPS } from '../server/guardRoutine';
import { CAT_HOME } from '../src/shared/catHome';
import { cabinetsInHall } from '../src/shared/cabinets';
import { ACTIVITIES, type ActivityId } from '../src/shared/activities';
import { activityHall } from '../src/shared/world';

const FLOORS: HallId[] = ['arcade', 'tables', 'github'];
const reachable = (hall: HallId, to: Point, obstacles = hallObstacles(hall)) => findPath(HALLS[hall].spawn, to, obstacles).length > 0;
// The same floor without the new furniture, to tell new dead ends from places that were already closed.
const withoutDecor = (hall: HallId) => { const decor = new Set(floorDecorObstacles(hall).map(o => [o.x, o.y, o.w, o.h].join())); return hallObstacles(hall).filter(o => !decor.has([o.x, o.y, o.w, o.h].join())); };

test('every decor footprint is part of the shared obstacles of its floor', () => {
  for (const piece of FLOOR_DECOR.filter(piece => !WALL_DECOR.has(piece.kind))) {
    const bounds = decorBounds(piece);
    if (bounds) assert.ok(hallObstacles(piece.hall).includes(bounds) || floorDecorObstacles(piece.hall).some(o => o.x === bounds.x && o.y === bounds.y), piece.id);
    assert.equal(walkable(piece.x, piece.y - 4, hallObstacles(piece.hall), 2), false, piece.id + ' should block its own spot');
  }
});

test('doors, seats, guests, guards, games and the cat stay reachable around the decor', () => {
  for (const hall of FLOORS) {
    const targets: [string, Point][] = [
      ...hallLinks(hall).map(link => ['door ' + link.target, link.door.entry] as [string, Point]),
      ...SEATS.filter(seat => (seat.hall ?? 'arcade') === hall).map(seat => ['seat ' + seat.id, seat.entry] as [string, Point]),
      ...guestStops(hall).filter(stop => !stop.seat && stop.mood !== 'playing').map(stop => ['guest ' + stop.id, stop] as [string, Point]),
      ...GUARD_STOPS[hall].map(stop => ['guard ' + stop.id, stop] as [string, Point]),
      ...(Object.keys(ACTIVITIES) as ActivityId[]).filter(id => activityHall(id) === hall).map(id => ['activity ' + id, ACTIVITIES[id].entry] as [string, Point]),
      ...cabinetsInHall(hall).map(cabinet => ['cabinet ' + cabinet.id, { x: cabinet.x, y: cabinet.y + 50 }] as [string, Point]),
      ...(hall === CAT_HOME.hall ? [['cat home', CAT_HOME.approach] as [string, Point]] : []),
    ];
    for (const [name, point] of targets) {
      if (!walkable(point.x, point.y, withoutDecor(hall)) || !reachable(hall, point, withoutDecor(hall))) continue; // already closed before the decor
      assert.ok(walkable(point.x, point.y, hallObstacles(hall)) && reachable(hall, point), `${hall}: ${name} at ${point.x},${point.y} is cut off`);
    }
  }
});

test('five holiday chests are on the fountain base and reachable from the first floor', () => {
  const obstacles = hallObstacles('arcade');
  assert.equal(CHESTS.length, 5);
  assert.equal(new Set(CHESTS.map(c => c.id)).size, 5);
  assert.ok(reachable('arcade', TREE_VIEW));
  assert.equal(nearbyChest(HALLS.arcade.spawn), undefined);
  assert.equal(nearbyChest({ x: TREE.x, y: TREE.y - 100 }), undefined);
  for (const chest of CHESTS) {
    assert.equal(walkable(chest.x, chest.y, obstacles, 1), false);
    assert.ok(walkable(chest.entry.x, chest.entry.y, obstacles, 16));
    assert.ok(reachable('arcade', chest.entry), chest.id);
    assert.equal(nearbyChest(chest.entry), chest);
  }
});

test('salon armchairs are seats you can walk up to, beside the piano', () => {
  assert.equal(DECOR_SEATS.length, 6);
  for (const seat of DECOR_SEATS) {
    const registered = SEATS.find(s => s.id === seat.id);
    assert.ok(registered, seat.id);
    assert.equal(registered.kind, 'sofa');
    assert.ok(walkable(seat.entry.x, seat.entry.y, hallObstacles(seat.hall)), seat.id + ' entry');
    assert.ok(reachable(seat.hall, seat.entry), seat.id + ' reachable');
  }
});

test('foyer guests have new places to linger that they can reach', () => {
  const ids = guestStops('arcade').map(stop => stop.id);
  for (const id of ['foyer-fountain-front', 'foyer-fountain-side', 'foyer-table-0', 'foyer-table-3', 'music-listen']) assert.ok(ids.includes(id), id);
  for (const stop of guestStops('arcade').filter(stop => stop.id.startsWith('foyer') || stop.id === 'music-listen')) {
    assert.ok(walkable(stop.x, stop.y, hallObstacles('arcade')), stop.id);
    assert.ok(reachable('arcade', stop), stop.id);
  }
});
