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
const rested = new WeakSet<HTMLCanvasElement>();
const sizeOf = (image: Picture) => image instanceof HTMLImageElement ? [image.naturalWidth, image.naturalHeight] as const : [image.width, image.height] as const;
const isPicture = (value: unknown): value is Picture => value instanceof HTMLImageElement || value instanceof HTMLCanvasElement;

function smaller(image: Picture) {
  const [width, height] = sizeOf(image), copy = document.createElement('canvas');
  copy.width = Math.max(1, Math.round(width * SCALE)); copy.height = Math.max(1, Math.round(height * SCALE));
  const context = copy.getContext('2d')!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, copy.width, copy.height);
  return copy;
}
/** Safari keeps the memory of a canvas until it is collected; an empty one gives it back at once. */
const release = (canvas: HTMLCanvasElement) => { canvas.width = 0; canvas.height = 0; };

const saving = new WeakSet<Phaser.Game>();
export function savePhoneMemory(game: Phaser.Game) {
  if (saving.has(game) || !isPhone()) return;
  const gl = (game.renderer as Phaser.Renderer.WebGL.WebGLRenderer).gl as WebGLRenderingContext | null;
  if (!gl) return;
  saving.add(game);
  const upload = gl.texImage2D.bind(gl) as (...args: unknown[]) => void;
  const drawnBefore = new WeakSet<HTMLCanvasElement>();
  // Phaser uploads through this call again after the browser restores a lost context.
  gl.texImage2D = ((...args: unknown[]) => {
    const image = args.at(-1);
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
/** Call before drawing on an atlas again. Its content is gone, so the caller repaints all of it. */
export function wakeCanvas(texture: Phaser.Textures.CanvasTexture) {
  if (!rested.delete(texture.canvas)) return;
  texture.canvas.width = texture.width; texture.canvas.height = texture.height;
}
