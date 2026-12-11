import type Phaser from 'phaser';
import type { Facing } from '../shared/movement';

// The painted house guard: public/assets/security/house-guard-v2.webp, made as described in docs/game-layout/house-guard/README.md.
// Cells of 288 by 336 pixels, eight to a row, in the order of GUARD_CELLS. The left profile is the right one flipped.
export const HOUSE_GUARD_TEXTURE = 'security-house-guard-v2';
export const HOUSE_GUARD_SHEET = '/assets/security/house-guard-v2.webp';
export const HOUSE_GUARD_CELL = { width: 288, height: 336 } as const;
// The feet stand on row 324 of a cell; the figure from hair to feet is 261 pixels tall.
export const HOUSE_GUARD_ORIGIN_Y = 324 / 336;
export const HOUSE_GUARD_SCALE = 106 / 261;

const POSES = ['stand','walkA','walkB','point','grab','carryA','carryB','throwA','throwB','talk1','talk2','look','inspect','blink','glanceL','glanceR','watch','fist1','fist2'] as const;
const BACK_POSES = ['stand','walkA','walkB','point','grab','carryA','carryB','throwA','throwB','talk1','look','inspect','fist1','fist2'] as const;
type Pose = typeof POSES[number];
type View = 'front' | 'side' | 'back';
export const GUARD_CELLS: readonly string[] = [
  ...POSES.map(pose => `front-${pose}`),
  ...POSES.map(pose => `side-${pose}`),
  ...BACK_POSES.map(pose => `back-${pose}`),
];

// The 28 animation frames of SecurityGuard, as painted poses. Faces are not seen from behind, so the back keeps standing.
const FRAMES: readonly Pose[] = [
  'stand','walkA','walkA','stand','walkB','walkB', // 0-5 walking
  'stand','point','grab','grab','throwA','throwB', // 6 standing, 7 pointing, 8-9 lifting, 10-11 throwing
  'grab','carryA','carryA','grab','carryB','carryB', // 12-17 carrying
  'talk1','talk2','look','inspect','blink','glanceL','glanceR','watch','fist1','fist2', // 18-27
];
const BACK_FALLBACK: Partial<Record<Pose, Pose>> = { talk2: 'talk1', blink: 'stand', glanceL: 'stand', glanceR: 'stand', watch: 'stand' };

export function houseGuardFrame(facing: Facing, frame: number): { index: number; flip: boolean } {
  const view: View = facing === 'down' ? 'front' : facing === 'up' ? 'back' : 'side';
  let pose = FRAMES[frame] ?? 'stand';
  if (view === 'back') pose = BACK_FALLBACK[pose] ?? pose;
  return { index: GUARD_CELLS.indexOf(`${view}-${pose}`), flip: facing === 'left' };
}

export function preloadHouseGuard(scene: Phaser.Scene) {
  scene.load.spritesheet(HOUSE_GUARD_TEXTURE, HOUSE_GUARD_SHEET, { frameWidth: HOUSE_GUARD_CELL.width, frameHeight: HOUSE_GUARD_CELL.height });
}
