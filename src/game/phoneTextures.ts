import type Phaser from 'phaser';

/**
 * A phone closes a tab that holds too much memory. The club's art takes about 1.5 GB at full size, so a phone keeps
 * large images at half size on each side. Texture frames use relative coordinates, so the layout does not change.
 */
const LARGE = 512 * 512;
/** An animated canvas is uploaded on every drawn frame, so an extra copy would cost more than it saves. */
const ANIMATED = 1024 * 1024;
const SCALE = .5;

export const isPhone = () => matchMedia('(hover: none) and (pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;

type Picture = HTMLImageElement | HTMLCanvasElement;
/** Canvases that already have the size a phone shows. */
const rested = new WeakSet<HTMLCanvasElement>();
/** Canvases with nothing on them yet: the first upload carries no picture. */
const blank = new WeakSet<HTMLCanvasElement>();
const sizeOf = (image: Picture) => image instanceof HTMLImageElement ? [image.naturalWidth, image.naturalHeight] as const : [image.width, image.height] as const;
const isPicture = (value: unknown): value is Picture => value instanceof HTMLImageElement || value instanceof HTMLCanvasElement;

function smaller(image: Picture) {
  const [width, height] = sizeOf(image), copy = document.createElement('canvas');
  copy.width = Math.max(1, Math.round(width * SCALE)); copy.height = Math.max(1, Math.round(height * SCALE));
  // Otherwise Safari keeps the copy on the graphics card as well.
  const context = copy.getContext('2d', { willReadFrequently: true })!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, copy.width, copy.height);
  return copy;
}
/** Safari keeps the memory of a canvas until it is collected; an empty one gives it back at once. */
const release = (canvas: HTMLCanvasElement) => { canvas.width = 0; canvas.height = 0; };

const saving = new WeakSet<Phaser.Game>();
const drawnBefore = new WeakSet<HTMLCanvasElement>();
export function savePhoneMemory(game: Phaser.Game) {
  if (saving.has(game) || !isPhone()) return;
  const gl = (game.renderer as Phaser.Renderer.WebGL.WebGLRenderer).gl as WebGLRenderingContext | null;
  if (!gl) return;
  saving.add(game);
  const nothing = document.createElement('canvas');
  nothing.width = nothing.height = 1; nothing.getContext('2d');
  const upload = gl.texImage2D.bind(gl) as (...args: unknown[]) => void;
  // Phaser uploads through this call again after the browser restores a lost context.
  gl.texImage2D = ((...args: unknown[]) => {
    const image = args.at(-1);
    if (args.length === 6 && image instanceof HTMLCanvasElement && blank.has(image)) return upload(...args.slice(0, -1), nothing);
    if (args.length !== 6 || !isPicture(image) || image instanceof HTMLCanvasElement && rested.has(image)) return upload(...args);
    const [width, height] = sizeOf(image);
    if (width * height <= LARGE) return upload(...args);
    if (image instanceof HTMLCanvasElement) {
      if (width * height <= ANIMATED && drawnBefore.has(image)) return upload(...args);
      drawnBefore.add(image);
    }
    const copy = smaller(image);
    upload(...args.slice(0, -1), copy);
    release(copy);
  }) as typeof gl.texImage2D;
  let checked = 0;
  game.events.on('poststep', () => {
    const now = performance.now();
    if (now - checked < CHECK) return;
    checked = now;
    trimTextures(game, now);
  });
  // Reading a pixel or a frame of a resting canvas has to follow its smaller size.
  const textures = game.textures, pixelAlpha = textures.getPixelAlpha.bind(textures), base64 = textures.getBase64.bind(textures);
  const resting = (key: string, frame?: string | number) => {
    const found = textures.getFrame(key, frame), image = found?.source.image;
    return found && image instanceof HTMLCanvasElement && rested.has(image) ? { found, image } : undefined;
  };
  textures.getPixelAlpha = (x, y, key, frame) => {
    const rest = resting(key, frame);
    if (!rest) return pixelAlpha(x, y, key, frame);
    const { found, image } = rest;
    // Trimmed frames are not used by the atlases that rest.
    if (x < 0 || y < 0 || x >= found.cutWidth || y >= found.cutHeight) return null as unknown as number;
    return image.getContext('2d')!.getImageData(Math.floor((found.cutX + x) * SCALE), Math.floor((found.cutY + y) * SCALE), 1, 1).data[3]!;
  };
  textures.getBase64 = (key, frame, type, encoderOptions) => {
    const rest = resting(key, frame);
    if (!rest) return base64(key, frame, type, encoderOptions);
    const { found, image } = rest, canvas = document.createElement('canvas');
    canvas.width = found.cutWidth; canvas.height = found.cutHeight;
    canvas.getContext('2d')!.drawImage(image, found.cutX * SCALE, found.cutY * SCALE, found.cutWidth * SCALE, found.cutHeight * SCALE, 0, 0, canvas.width, canvas.height);
    const result = canvas.toDataURL(type, encoderOptions);
    release(canvas);
    return result;
  };
}

/** Call after the last `refresh()` of an atlas that is drawn once: its canvas shrinks to what the phone shows. */
export function restCanvas(texture: Phaser.Textures.CanvasTexture) {
  const canvas = texture.canvas;
  if (!saving.has(texture.manager.game) || rested.has(canvas) || canvas.width * canvas.height <= LARGE) return;
  const copy = smaller(canvas);
  canvas.width = copy.width; canvas.height = copy.height;
  texture.context.drawImage(copy, 0, 0);
  release(copy);
  rested.add(canvas);
}
/**
 * An atlas that is drawn from code. A phone gets its canvas at the size it shows from the start: drawing it whole and
 * shrinking it afterwards took half of the time a character needs. The frames keep the full coordinates, so the caller
 * only multiplies the scale of its context by `atlasDetail`.
 */
export function createAtlas(scene: Phaser.Scene, key: string, width: number, height: number) {
  // Drinks and rides have small atlases, which are shown whole.
  if (!saving.has(scene.game) || width * height <= ANIMATED) return scene.textures.createCanvas(key, width, height)!;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  blank.add(canvas);
  const texture = scene.textures.addCanvas(key, canvas)!;
  canvas.width = Math.round(width * SCALE); canvas.height = Math.round(height * SCALE);
  blank.delete(canvas); rested.add(canvas);
  texture.context.imageSmoothingQuality = 'high';
  return texture;
}
export const atlasDetail = (texture: Phaser.Textures.CanvasTexture) => rested.has(texture.canvas) ? SCALE : 1;

type Card = { pixels: unknown; width: number; height: number; webGLTexture: WebGLTexture | null; drawnAt?: number; _processTexture(): void };
type Drawn = Phaser.GameObjects.GameObject & { frame?: Phaser.Textures.Frame | null; list?: Drawn[] };
/** Textures taken off the graphics card, with what to upload when one of them is needed again. */
const parked = new Map<Card, { pixels: Picture; width: number; height: number }>();
/** Smaller pictures are not worth a second upload. */
const WORTH = 128 * 128;
/** Bytes of pictures a phone may keep ready. Above it, those not drawn for a while leave the card, the oldest first. */
const BUDGET = 96 * 1024 * 1024;
const IDLE = 10_000, CHECK = 1000;

function* cards(objects: Iterable<Phaser.GameObjects.GameObject>): Generator<Card> {
  for (const object of objects as Iterable<Drawn>) {
    const card = object.frame?.source?.glTexture as unknown as Card | undefined;
    if (card) yield card;
    if (object.type === 'Container' && object.list) yield* cards(object.list);
  }
}
/** Every named picture on the graphics card. Safari on a phone drops the whole club when they are too many. */
function* loaded(game: Phaser.Game): Generator<Card> {
  for (const texture of Object.values(game.textures.list)) for (const source of texture.source) {
    const card = source.glTexture as unknown as Card | null;
    if (card && isPicture(card.pixels) && card.width * card.height >= WORTH) yield card;
  }
}
function bytes({ pixels, width, height }: Card) {
  const canvas = pixels instanceof HTMLCanvasElement ? pixels : undefined;
  if (canvas && rested.has(canvas)) return canvas.width * canvas.height * 4;
  const whole = width * height <= LARGE || canvas && width * height <= ANIMATED && drawnBefore.has(canvas);
  return width * height * 4 * (whole ? 1 : SCALE * SCALE);
}
const lost = (game: Phaser.Game) => ((game.renderer as Phaser.Renderer.WebGL.WebGLRenderer).gl as WebGLRenderingContext).isContextLost();

/** The picture itself stays in the page, so it comes back without loading anything. */
function park(card: Card) {
  const { pixels, width, height } = card;
  if (!isPicture(pixels)) return;
  parked.set(card, { pixels, width, height });
  card.pixels = null; card.width = card.height = 1;
  card._processTexture();
}
/** On a change of floor: only what the objects outside the given floors use stays on the graphics card. */
export function parkTextures(scene: Phaser.Scene, outOfSight: ReadonlySet<Phaser.GameObjects.GameObject>) {
  if (!saving.has(scene.game) || lost(scene.game)) return;
  const needed = new Set(cards(scene.children.list.filter(object => !outOfSight.has(object))));
  for (const card of new Set(loaded(scene.game))) if (!needed.has(card)) park(card);
}
export function trimTextures(game: Phaser.Game, now: number, budget = BUDGET) {
  if (lost(game)) return;
  const all = [...new Set(loaded(game))];
  let total = all.reduce((sum, card) => sum + bytes(card), 0);
  if (total <= budget) return;
  for (const card of all.filter(card => now - (card.drawnAt ??= now) > IDLE).sort((a, b) => a.drawnAt! - b.drawnAt!)) {
    if (total <= budget) return;
    total -= bytes(card);
    park(card);
  }
}
/** Draws objects of a floor out of sight into a picture and gives their memory back. */
export function withTextures(objects: readonly Phaser.GameObjects.GameObject[], draw: () => void) {
  const back = [...new Set(cards(objects))].filter(unpark);
  try { draw(); } finally { back.forEach(park); }
}
/** Call for everything about to be drawn: a parked texture is uploaded again first. */
export function unparkTexture(object: Phaser.GameObjects.GameObject, now: number) {
  const card = (object as Drawn).frame?.source?.glTexture as unknown as Card | undefined;
  if (!card) return;
  card.drawnAt = now;
  if (parked.size) unpark(card);
}
/** Whether the picture had to be uploaded again. */
function unpark(card: Card) {
  const kept = parked.get(card);
  if (!kept) return false;
  parked.delete(card);
  // Repainted meanwhile: the new picture is already there.
  if (card.pixels) return false;
  if (kept.pixels instanceof HTMLCanvasElement) drawnBefore.delete(kept.pixels);
  Object.assign(card, kept);
  card._processTexture();
  return true;
}
