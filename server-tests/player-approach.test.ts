import test from 'node:test';
import assert from 'node:assert/strict';
import { findPath, reachableBeside, walkable } from '../src/game/navigation';
import { PVP_PLAYER_DISTANCE } from '../src/shared/tsuEFa';

const from = { x: 700, y: 600 }, target = { x: 420, y: 600 };

test('the walk to a player ends below them when the spot is free', () => {
  assert.deepEqual(reachableBeside(from, target, []), { x: 420, y: 635 });
});

test('furniture below a player moves the end point aside, still within the invitation distance', () => {
  const sofa = [{ x: 340, y: 620, w: 160, h: 60 }];
  assert.deepEqual(findPath(from, { x: target.x, y: target.y + 35 }, sofa), []);
  const point = reachableBeside(from, target, sofa)!;
  assert.ok(walkable(point.x, point.y, sofa) && findPath(from, point, sofa).length);
  assert.ok(Math.hypot(point.x - target.x, point.y - target.y) < PVP_PLAYER_DISTANCE - 20);
});

test('a player closed in on every side gives no end point', () => {
  assert.equal(reachableBeside(from, target, [{ x: 250, y: 430, w: 340, h: 340 }]), undefined);
});
