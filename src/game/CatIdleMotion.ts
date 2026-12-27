import type Phaser from 'phaser';
import { isPhone } from './phoneTextures';

type IdlePose = 'sleeping' | 'seated';
const PADDING = 12;
/** Slow breathing looks the same at twelve steps a second; a phone pays for every upload. */
const STEP = isPhone() ? 1 / 12 : 1 / 30;
let nextTexture = 0;

const smooth = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

/** Deform the existing painting locally, keeping the resting paws anchored. */
export class CatIdleMotion {
  private texture: Phaser.Textures.CanvasTexture | null;
  private frames: Record<IdlePose, Phaser.Textures.Frame>;
  private cutouts: Partial<Record<IdlePose, HTMLCanvasElement>> = {};
  private pose?: IdlePose;
  private elapsed = 0;
  private drawnAt = -Infinity;

  constructor(private scene: Phaser.Scene, atlas: string) {
    const source = scene.textures.get(atlas);
    this.frames = { sleeping: source.get('16'), seated: source.get('17') };
    this.texture = scene.textures.createCanvas(
      'cat-idle-' + nextTexture++,
      Math.max(...Object.values(this.frames).map(frame => frame.cutWidth)) + PADDING * 2,
      Math.max(...Object.values(this.frames).map(frame => frame.cutHeight)) + PADDING,
    );
    if (this.texture) for (const [pose, frame] of Object.entries(this.frames)) {
      this.texture.add(pose, 0, 0, 0, frame.cutWidth + PADDING * 2, frame.cutHeight + PADDING);
    }
    scene.events.once('shutdown', () => {
      if (this.texture) scene.textures.remove(this.texture.key);
      this.texture = null;
    });
  }

  /** `seen` is false while the cat is outside the camera: every redraw is a new upload to the graphics card. */
  frame(pose: IdlePose | undefined, dt: number, seen = true) {
    if (pose !== this.pose) {
      this.pose = pose;
      this.elapsed = 0;
      this.drawnAt = -Infinity;
    }
    if (!pose || !this.texture) return;
    // Advance only while visible and animated. A resumed tab cannot skip ahead.
    this.elapsed += Math.max(0, Math.min(dt, .1));
    // A new pose is always painted, so the cat is never blank when the camera arrives.
    if (this.elapsed - this.drawnAt >= STEP && (seen || this.drawnAt < 0)) {
      this.draw(pose);
      this.drawnAt = this.elapsed;
    }
    return { key: this.texture.key, frame: pose };
  }

  /** Hundreds of strips from the full sheet took Safari over 20 ms a frame; a small copy of the pose is cheap. */
  private cutout(pose: IdlePose) {
    const made = this.cutouts[pose];
    if (made) return made;
    const frame = this.frames[pose], canvas = document.createElement('canvas');
    canvas.width = frame.cutWidth; canvas.height = frame.cutHeight;
    canvas.getContext('2d', { willReadFrequently: true })!.drawImage(frame.source.image as HTMLImageElement,
      frame.cutX, frame.cutY, frame.cutWidth, frame.cutHeight, 0, 0, frame.cutWidth, frame.cutHeight);
    return this.cutouts[pose] = canvas;
  }

  private draw(pose: IdlePose) {
    const texture = this.texture!, context = texture.getContext();
    const image = this.cutout(pose), { width, height } = image;
    context.clearRect(0, 0, texture.width, texture.height);
    if (pose === 'sleeping') {
      const breath = .5 - .5 * Math.cos(this.elapsed * Math.PI * 2 / 3.6);
      const anchor = Math.floor(height * .74);
      for (let x = 0; x < width; x++) {
        const u = x / width;
        // The sleeping face at the left and the paws below the belly stay still.
        const back = smooth((u - .3) / .22) * (1 - smooth((u - .84) / .16));
        const lift = anchor * .065 * breath * back;
        context.drawImage(image, x, 0, 1, anchor,
          PADDING + x, PADDING - lift, 1, anchor + lift);
      }
      context.drawImage(image, 0, anchor, width, height - anchor,
        PADDING, PADDING + anchor, width, height - anchor);
    } else {
      const breath = .5 - .5 * Math.cos(this.elapsed * Math.PI * 2 / 3.2);
      const cycle = this.elapsed % 9.2;
      const tilt = cycle < 2.4 ? Math.sin(cycle / 2.4 * Math.PI) ** 2 : 0;
      const direction = Math.floor(this.elapsed / 9.2) % 2 ? -1 : 1;
      const sway = Math.sin(this.elapsed * Math.PI * 2 / 5.6);
      for (let y = 0; y < height; y++) {
        const v = y / height;
        const upper = 1 - smooth((v - .38) / .4);
        const chest = smooth((v - .28) / .16) * (1 - smooth((v - .62) / .2));
        const shift = upper * (sway * 1.2 + (height * .46 - y) * .018 * tilt * direction);
        const expand = width * .018 * breath * chest;
        context.drawImage(image, 0, y, width, 1,
          PADDING + shift - expand / 2, PADDING + y, width + expand, 1);
      }
    }
    texture.refresh();
  }
}
