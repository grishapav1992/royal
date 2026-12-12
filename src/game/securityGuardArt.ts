import type Phaser from 'phaser';
import type { Facing } from '../shared/movement';
import { BACKUP_GUARDS, type BackupGuard } from '../shared/securityRoom';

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
type Frame = { index: number; flip: boolean };
function frameIn(cells: readonly string[], facing: Facing, frame: number): Frame {
  const view: View = facing === 'down' ? 'front' : facing === 'up' ? 'back' : 'side';
  let pose = FRAMES[frame] ?? 'stand';
  if (view === 'back') pose = BACK_FALLBACK[pose] ?? pose;
  const index = cells.indexOf(`${view}-${pose}`);
  return { index: index >= 0 ? index : cells.indexOf(`${view}-stand`), flip: facing === 'left' };
}
export const houseGuardFrame = (facing: Facing, frame: number) => frameIn(GUARD_CELLS, facing, frame);

export function preloadHouseGuard(scene: Phaser.Scene) {
  scene.load.spritesheet(HOUSE_GUARD_TEXTURE, HOUSE_GUARD_SHEET, { frameWidth: HOUSE_GUARD_CELL.width, frameHeight: HOUSE_GUARD_CELL.height });
}

// The radio backups that step out of the guard room: one painted sheet each, same cell size and order rules.
// They never chat at the bar or point, so those poses fall back to standing.
const BACKUP_POSES = ['stand','walkA','walkB','grab','carryA','carryB','throwA','throwB','look','inspect','blink','glanceL','glanceR','watch','fist1','fist2'] as const;
const BACKUP_BACK_POSES = ['stand','walkA','walkB','grab','carryA','carryB','throwA','throwB','look','inspect','fist1','fist2'] as const;
export const BACKUP_CELLS: readonly string[] = [
  ...BACKUP_POSES.map(pose => `front-${pose}`),
  ...BACKUP_POSES.map(pose => `side-${pose}`),
  ...BACKUP_BACK_POSES.map(pose => `back-${pose}`),
];
/** Feet row of a cell and display scale: each figure keeps its own build (the bodyguard is the tallest). */
export const BACKUP_ART: Record<BackupGuard, { texture: string; sheet: string; originY: number; scale: number }> = {
  polyclinic: { texture: 'security-backup-polyclinic-v1', sheet: '/assets/security/polyclinic-v1.webp', originY: 324 / 336, scale: 100 / 261 },
  bodyguard: { texture: 'security-backup-bodyguard-v1', sheet: '/assets/security/bodyguard-v1.webp', originY: 324 / 336, scale: 112 / 261 },
  vakhtyorsha: { texture: 'security-backup-vakhtyorsha-v1', sheet: '/assets/security/vakhtyorsha-v1.webp', originY: 324 / 336, scale: 92 / 261 },
};
export const backupGuardFrame = (facing: Facing, frame: number) => frameIn(BACKUP_CELLS, facing, frame);

export function preloadBackupGuards(scene: Phaser.Scene) {
  for (const look of BACKUP_GUARDS) {
    const art = BACKUP_ART[look];
    scene.load.spritesheet(art.texture, art.sheet, { frameWidth: HOUSE_GUARD_CELL.width, frameHeight: HOUSE_GUARD_CELL.height });
  }
}
