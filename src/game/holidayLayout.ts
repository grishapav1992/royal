import { FOYER } from '../shared/floorDecor';
import type { Point } from './navigation';

export { HOLIDAY_FOYER } from '../shared/floorDecor';
// The display replaces only the artwork, so both versions use the same solid base and velvet rope.
export const TREE = FOYER.fountain;
export const TREE_VIEW = { x: TREE.x, y: TREE.y + 160 };
export const CHESTS = [-100, -50, 0, 50, 100].map((dx, index) => ({
  id: `holiday-chest-${index}`,
  color: ['#e53642', '#298d94', '#c33569', '#3876cb', '#e53642'][index],
  x: TREE.x + dx,
  y: TREE.y + 26 - (dx / 20) ** 2,
  entry: { x: TREE.x + dx, y: TREE.y + 142 },
}));
export type HolidayChest = typeof CHESTS[number];

export function nearbyChest(player: Point) {
  if (player.y < TREE.y + 32 || player.y > TREE.y + 190) return;
  const nearest = CHESTS.reduce((a, b) => Math.abs(player.x - a.x) <= Math.abs(player.x - b.x) ? a : b);
  return Math.abs(player.x - nearest.x) <= 46 ? nearest : undefined;
}
