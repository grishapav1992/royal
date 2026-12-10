import type { Facing } from './movement';

/**
 * One contract for every generated outfit: which sheets exist, which poses they hold and how
 * each in-game animation is produced from them. Renderers, the generator and tests read this
 * file instead of assuming a layout of their own. See docs/skin-studio.md, "Animation contract".
 */
export const SKIN_FACINGS: readonly Facing[] = ['down', 'left', 'right', 'up'];
export const SKIN_LOCOMOTIONS = ['walk', 'ride', 'drive', 'hover'] as const;
export type SkinLocomotion = typeof SKIN_LOCOMOTIONS[number];

/** Always present: the character on foot. Rows follow SKIN_FACINGS. */
export const BODY_SHEET = { width: 1024, height: 1536, rows: 4, columns: 4, cellWidth: 256, cellHeight: 384,
  poses: ['stand', 'stepA', 'stepB', 'sit'] } as const;
/**
 * Only for ride, drive and hover outfits: the character with its animal, vehicle or floating object.
 * The provider draws 1536 by 1024 (MOUNT_SOURCE); the server stores it normalized to 512 by 512
 * cells. A rider with its animal is taller than a figure on foot: the 10 December trial drew a
 * cowboy on a horse whose rider head came out at three quarters of the walking head when the group
 * had the walking height, so the group may be up to 496 points tall against the body's 352.
 */
export const MOUNT_SOURCE = { width: 1536, height: 1024, cellWidth: 512, cellHeight: 256 } as const;
export const MOUNT_SHEET = { width: 1536, height: 2048, rows: 4, columns: 3, cellWidth: 512, cellHeight: 512,
  poses: ['idle', 'moveA', 'moveB'] } as const;
/** Bottom line of every normalized body figure, in output pixels of a 384-pixel-tall cell. */
export const SKIN_BASELINE = 368;
/** Bottom line of every travelling group, 16 points above its 512-pixel cell bottom like the body. */
export const MOUNT_BASELINE = 496;

/**
 * Travel options open by player level and accumulate. Walking is always available; the others
 * only come with free level-reward generations, never with a paid order.
 */
export const LOCOMOTION_UNLOCK_LEVEL: Record<SkinLocomotion, number> = { walk: 1, ride: 10, drive: 20, hover: 30 };
export const isSkinLocomotion = (value: unknown): value is SkinLocomotion => SKIN_LOCOMOTIONS.includes(value as SkinLocomotion);
export const mounted = (locomotion: SkinLocomotion) => locomotion !== 'walk';
export const LOCOMOTION_NAMES: Record<SkinLocomotion, string> = { walk: 'Пешком', ride: 'Верхом', drive: 'На колёсах', hover: 'Полёт' };

/** Every animation a player character may play. Nothing else is drawn for any outfit. */
export const SKIN_ANIMATIONS = ['idle', 'walk', 'sit', 'drink', 'sitdrink', 'game', 'win', 'lose', 'slide'] as const;
export type SkinAnimation = typeof SKIN_ANIMATIONS[number];
/** Where an animation comes from while the outfit is travelling on foot or on its mount. */
export const SKIN_ANIMATION_SOURCE: Record<SkinAnimation, { walk: 'body'; mounted: 'body' | 'mount' }> = {
  idle: { walk: 'body', mounted: 'mount' }, walk: { walk: 'body', mounted: 'mount' },
  // Seats, drinks, cabinets and slides always show the character on foot: it dismounts first.
  sit: { walk: 'body', mounted: 'body' }, drink: { walk: 'body', mounted: 'body' }, sitdrink: { walk: 'body', mounted: 'body' },
  game: { walk: 'body', mounted: 'body' }, win: { walk: 'body', mounted: 'body' }, lose: { walk: 'body', mounted: 'body' },
  slide: { walk: 'body', mounted: 'body' },
};

export type SkinManifest = { format: 1 | 2; locomotion: SkinLocomotion };
export function skinManifest(value: unknown): SkinManifest | null {
  const row = value as SkinManifest;
  return row && Object.keys(row).sort().join(',') === 'format,locomotion' && (row.format === 1 || row.format === 2)
    && isSkinLocomotion(row.locomotion) && (row.format === 2 || row.locomotion === 'walk') ? { format: row.format, locomotion: row.locomotion } : null;
}
/** Every outfit created before the manifest existed: one body sheet, travelling on foot. */
export const LEGACY_SKIN_MANIFEST: SkinManifest = Object.freeze({ format: 1, locomotion: 'walk' });

/** Atlas frame numbers shared with src/game/characters.ts. */
export const WALK_FRAMES = 6;
const GAME_FRAME = 28, WIN_FRAME = 34, LOSE_FRAME = 40;

export type BodyClip = {
  pose: 0 | 1 | 2 | 3;
  /** drawn: the sheet's own step; procedural: the standing figure's legs are moved in code. */
  step: 'none' | 'drawn' | 'procedural';
  /** How far each leg of a procedural step is lifted, 0 to 1. */
  lift: { left: number; right: number };
  bounce: number;
  sway: number;
};

const LEFT_LIFT = [0, 1, .45, 0, 0, 0], RIGHT_LIFT = [0, 0, 0, 0, 1, .45];
const DRAWN_BOB = [0, -.6, -.3, 0, -.6, -.3];

/**
 * The body-sheet pose and motion for one atlas frame. Every direction uses the sheet's own walking
 * poses when they are usable; a row whose drawn steps failed alignment, or whose front or back
 * feet spread or cross, moves the standing figure's legs instead. A walking frame is never a still
 * copy of the standing figure.
 */
export function bodyClip(facing: Facing, frame: number, seated: boolean, drawnStepUsable: boolean): BodyClip {
  const walking = frame < WALK_FRAMES, gaming = frame >= GAME_FRAME;
  const winning = frame >= WIN_FRAME && frame < LOSE_FRAME, losing = frame >= LOSE_FRAME;
  const phase = frame % 6 / 6 * Math.PI * 2;
  const still = { left: 0, right: 0 };
  if (seated || gaming) return {
    pose: 3, step: 'none', lift: still,
    bounce: winning ? -Math.max(0, Math.sin(phase)) * 1.1 : 0,
    sway: losing ? Math.sin(phase) * .025 : winning ? Math.sin(phase) * .04 : 0,
  };
  if (!walking) return { pose: 0, step: 'none', lift: still, bounce: 0, sway: 0 };
  // The sheet's own steps carry the arms and the character's gait; a slight bob keeps the rhythm.
  if (drawnStepUsable) return { pose: ([0, 1, 1, 0, 2, 2] as const)[frame], step: 'drawn', lift: still, bounce: DRAWN_BOB[frame], sway: 0 };
  const left = LEFT_LIFT[frame], right = RIGHT_LIFT[frame];
  // The body leans a little over the planted foot.
  return { pose: 0, step: 'procedural', lift: { left, right }, bounce: 0, sway: (right - left) * .03 };
}

/** Atlas frames that show the outfit travelling: on a mount these come from the mount sheet. */
export const MOUNT_FRAMES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 23, 24] as const;
export const isMountFrame = (frame: number, seated: boolean, sip: number) => !seated && sip < 0 && (MOUNT_FRAMES as readonly number[]).includes(frame);

export type MountClip = { pose: 0 | 1 | 2; bounce: number; sway: number };
/**
 * Mount-sheet pose and motion for one travelling frame. A gallop hops twice a cycle, wheels
 * jitter on the floor, a floating object bobs even while it waits.
 */
export function mountClip(locomotion: SkinLocomotion, frame: number): MountClip {
  const moving = frame < WALK_FRAMES, phase = (moving ? frame : frame % 4) / (moving ? 6 : 4) * Math.PI * 2;
  if (!moving) return { pose: 0, bounce: locomotion === 'hover' ? -1.2 - Math.sin(phase) * .6 : 0, sway: 0 };
  const pose = frame < 3 ? 1 : 2;
  if (locomotion === 'ride') return { pose, bounce: -Math.abs(Math.sin(phase)) * 1.3, sway: Math.sin(phase) * .02 };
  if (locomotion === 'drive') return { pose, bounce: frame % 2 ? -.35 : 0, sway: 0 };
  return { pose, bounce: -1.2 - Math.sin(phase) * .9, sway: Math.sin(phase) * .025 };
}
