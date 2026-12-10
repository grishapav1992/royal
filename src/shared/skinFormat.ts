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
/** Only for ride, drive and hover outfits: the character with its animal, vehicle or floating object. */
export const MOUNT_SHEET = { width: 1536, height: 1024, rows: 4, columns: 3, cellWidth: 512, cellHeight: 256,
  poses: ['idle', 'moveA', 'moveB'] } as const;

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

/**
 * The body-sheet pose and motion for one atlas frame. A walking frame is never a still copy of
 * the standing figure: front and back rows, and profile rows whose drawn step failed alignment,
 * move the standing figure's legs instead.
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
  const profile = facing === 'left' || facing === 'right';
  if (profile && drawnStepUsable) return { pose: ([0, 1, 1, 0, 2, 2] as const)[frame], step: 'drawn', lift: still, bounce: 0, sway: 0 };
  const left = LEFT_LIFT[frame], right = RIGHT_LIFT[frame];
  // The body leans a little over the planted foot.
  return { pose: 0, step: 'procedural', lift: { left, right }, bounce: 0, sway: (right - left) * .03 };
}
