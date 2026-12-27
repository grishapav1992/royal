import type Phaser from 'phaser';
import type { Facing } from '../shared/movement';
import { restCanvas } from './phoneTextures';

/**
 * The painted pianist: one sheet of 192 by 192 cells. The middle 128 by 192 of each cell has the
 * geometry of a generated outfit cell (a 32 by 48 character frame), so the floor scales him like
 * every other figure; the extra width keeps outstretched arms whole. The cells were
 * painted by a6api as edits of one base sheet; docs/game-layout/pianist-evening lists them.
 * Poses drawn facing right are mirrored here for the left.
 */
export const PIANIST_SHEET_URL = '/assets/floor-life/pianist-v1.png';
export const PIANIST_CELL = { width: 192, height: 192, body: 128, columns: 8 } as const;
/** Sprite scale that gives the painted body the width of a 32-point character frame at the floor's 1.8. */
export const PIANIST_SCALE = 32 * 1.8 / PIANIST_CELL.body;
export const PIANIST_FRAMES = [
  'down-stand', 'down-stepA', 'down-stepB', 'down-sit', 'left-stand', 'left-stepA', 'left-stepB', 'left-sit',
  'right-stand', 'right-stepA', 'right-stepB', 'right-sit', 'up-stand', 'up-stepA', 'up-stepB', 'up-sit',
  'play-1', 'play-2', 'play-3', 'play-4', 'dplay-1', 'dplay-2', 'dplay-3', 'fall',
  'sleep-1', 'sleep-2', 'bow', 'sad', 'stretch-1', 'stretch-2', 'hiccup', 'dstand-1',
  'dstand-2', 'wake-1', 'wake-2', 'sorry', 'smoke-1', 'smoke-2', 'drink-1', 'drink-2',
  'drink-3', 'sick-1', 'sick-2', 'sick-3', 'stagger-r-1', 'stagger-r-2', 'smokewalk-r-1', 'smokewalk-r-2',
  'stagger-d-1', 'stagger-d-2', 'smokewalk-d-1', 'smokewalk-d-2',
] as const;
type Cell = typeof PIANIST_FRAMES[number];
/** Poses painted facing right; the sheet holds no left copy of them. */
const MIRRORED: Cell[] = ['drink-1', 'drink-2', 'drink-3', 'sick-1', 'sick-2', 'sick-3', 'stagger-r-1', 'stagger-r-2', 'smokewalk-r-1', 'smokewalk-r-2'];

/** What the pianist does, beyond the ordinary walk, stand and sit of every figure. */
export const PIANIST_MODES = ['play', 'dplay', 'fall', 'sleep', 'bow', 'sad', 'stretch', 'hiccup', 'dstand', 'wake', 'sorry', 'smoke', 'sick', 'stagger', 'smokewalk'] as const;
export type PianistMode = typeof PIANIST_MODES[number];

type Clip = { frames: (facing: Facing) => string[]; rate: number; repeat?: number };
const DIRECTIONS: Facing[] = ['down', 'left', 'right', 'up'];
const side = (facing: Facing, name: string) => facing === 'left' ? `${name}~left` : name;
/** The walk alternates the two drawn steps with the standing pose between them. */
const stride = (a: string, b: string, still: string): string[] => [a, still, b, still];
const CLIPS: Record<string, Clip> = {
  walk: { frames: f => stride(`${f}-stepA`, `${f}-stepB`, `${f}-stand`), rate: 6 },
  idle: { frames: f => [`${f}-stand`], rate: 1 },
  sit: { frames: f => [`${f}-sit`], rate: 1 },
  game: { frames: () => ['play-1', 'play-2', 'play-1', 'play-3'], rate: 3 },
  // Hands travel along the keys, and every few bars a flourish.
  play: { frames: () => ['play-1', 'play-2', 'play-1', 'play-3', 'play-2', 'play-1', 'play-3', 'play-4'], rate: 3 },
  dplay: { frames: () => ['dplay-1', 'dplay-2', 'dplay-1', 'dplay-3'], rate: 1.6 },
  fall: { frames: () => ['fall'], rate: 1 },
  sleep: { frames: () => ['sleep-1', 'sleep-2'], rate: .55 },
  bow: { frames: () => ['bow'], rate: 1 },
  sad: { frames: () => ['sad'], rate: 1 },
  stretch: { frames: () => ['stretch-1', 'stretch-2'], rate: .8 },
  hiccup: { frames: () => ['hiccup'], rate: 1 },
  dstand: { frames: () => ['dstand-1', 'dstand-2'], rate: .9 },
  wake: { frames: () => ['wake-2', 'wake-1'], rate: .6 },
  sorry: { frames: () => ['sorry'], rate: 1 },
  smoke: { frames: () => ['smoke-1', 'smoke-2'], rate: .45 },
  drink: { frames: f => ['drink-1', 'drink-1', 'drink-2', 'drink-2', 'drink-3', 'drink-1'].map(name => side(f, name)), rate: .7 },
  sick: { frames: f => ['sick-1', 'sick-2', 'sick-2', 'sick-1', 'sick-2', 'sick-3'].map(name => side(f, name)), rate: 1.1 },
  stagger: { frames: f => f === 'up' ? stride('up-stepA', 'up-stepB', 'up-stand')
    : f === 'down' ? stride('stagger-d-1', 'stagger-d-2', 'dstand-1')
    : stride(side(f, 'stagger-r-1'), side(f, 'stagger-r-2'), `${f}-stand`), rate: 4 },
  smokewalk: { frames: f => f === 'up' ? stride('up-stepA', 'up-stepB', 'up-stand')
    : f === 'down' ? stride('smokewalk-d-1', 'smokewalk-d-2', 'smoke-1')
    : stride(side(f, 'smokewalk-r-1'), side(f, 'smokewalk-r-2'), `${f}-stand`), rate: 6 },
};

export const PIANIST_TEXTURE = 'pianist-painted-v1';

/** Builds the pianist atlas and its animations once the sheet has loaded. */
export function createPianistTexture(scene: Phaser.Scene, sheet: HTMLImageElement | HTMLCanvasElement) {
  if (scene.textures.exists(PIANIST_TEXTURE)) return PIANIST_TEXTURE;
  const { width: w, height: h, columns } = PIANIST_CELL;
  const rows = Math.ceil(PIANIST_FRAMES.length / columns), mirrorRows = Math.ceil(MIRRORED.length / columns);
  const texture = scene.textures.createCanvas(PIANIST_TEXTURE, columns * w, (rows + mirrorRows) * h)!, c = texture.context;
  c.drawImage(sheet, 0, 0);
  PIANIST_FRAMES.forEach((name, i) => texture.add(name, 0, (i % columns) * w, Math.floor(i / columns) * h, w, h));
  MIRRORED.forEach((name, i) => {
    const source = PIANIST_FRAMES.indexOf(name), x = (i % columns) * w, y = (rows + Math.floor(i / columns)) * h;
    c.save(); c.translate(x + w, y); c.scale(-1, 1);
    c.drawImage(sheet, (source % columns) * w, Math.floor(source / columns) * h, w, h, 0, 0, w, h);
    c.restore();
    texture.add(`${name}~left`, 0, x, y, w, h);
  });
  texture.refresh();
  restCanvas(texture);
  for (const [mode, clip] of Object.entries(CLIPS)) for (const facing of DIRECTIONS) {
    const key = `${PIANIST_TEXTURE}-${mode}-${facing}`;
    if (!scene.anims.exists(key)) scene.anims.create({ key, frames: clip.frames(facing).map(frame => ({ key: PIANIST_TEXTURE, frame })), frameRate: clip.rate, repeat: clip.repeat ?? -1 });
  }
  return PIANIST_TEXTURE;
}

/** Loads the sheet without holding the floor back: the code-drawn pianist plays until it arrives. */
export function loadPianistTexture(scene: Phaser.Scene, ready: (key: string) => void) {
  if (scene.textures.exists(PIANIST_TEXTURE)) { ready(PIANIST_TEXTURE); return; }
  const image = new Image(); image.decoding = 'async';
  image.onload = () => { if (scene.sys?.isActive() !== false && scene.textures) ready(createPianistTexture(scene, image)); };
  image.src = PIANIST_SHEET_URL;
}
