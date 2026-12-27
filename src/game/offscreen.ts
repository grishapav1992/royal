import Phaser from 'phaser';
import { unparkTexture } from './phoneTextures';

type Box = { left: number; top: number; right: number; bottom: number };
type Placed = Phaser.GameObjects.Image & { lineWidth?: number; isStroked?: boolean };
/** Rounding, texture filtering and the last step of the camera stay inside this margin. */
const MARGIN = 12;
const FLAT = new Set(['Image', 'Sprite', 'Text', 'RenderTexture', 'TileSprite', 'Ellipse', 'Rectangle', 'Arc']);
/** Values after each command of `Graphics.commandBuffer`, by the number of the command in Phaser 3.90. */
const ARGUMENTS: Record<number, number> = { 0: 7, 1: 0, 2: 0, 3: 4, 4: 2, 5: 2, 6: 3, 7: 2, 8: 0, 9: 0, 10: 6, 11: 6, 21: 5, 22: 6 };
const ARC = 0, RECT = 3, LINE_TO = 4, MOVE_TO = 5, LINE_STYLE = 6, FILL_TRIANGLE = 10, STROKE_TRIANGLE = 11, GRADIENT_LINE_STYLE = 22;
/** Phaser cuts every arc into a hundred lines, even the corner of a small box or a snowflake. */
const DEVIATION = .05, STEP = .01, FEWEST = 20;
const TURN = Math.PI * 2;
const lines = (radius: number, angle: number) => radius <= DEVIATION ? 1 : Math.min(100, Math.max(1, Math.ceil(Math.abs(angle) / (2 * Math.acos(1 - DEVIATION / radius)))));
const box: Box = { left: 0, top: 0, right: 0, bottom: 0 };

/** False when the drawing moves its own canvas or uses an unknown command: such a drawing is always shown. */
function measure(buffer: number[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, line = 0;
  const point = (x: number, y: number, r = 0) => {
    if (x - r < left) left = x - r; if (x + r > right) right = x + r;
    if (y - r < top) top = y - r; if (y + r > bottom) bottom = y + r;
  };
  for (let i = 0; i < buffer.length;) {
    const command = buffer[i]!, count = ARGUMENTS[command];
    if (count === undefined) return false;
    const a = buffer[i + 1]!, b = buffer[i + 2]!;
    if (command === ARC) point(a, b, Math.abs(buffer[i + 3]!));
    else if (command === RECT) { point(a, b); point(a + buffer[i + 3]!, b + buffer[i + 4]!); }
    else if (command === LINE_TO || command === MOVE_TO) point(a, b);
    else if (command === FILL_TRIANGLE || command === STROKE_TRIANGLE) for (let k = 1; k < 7; k += 2) point(buffer[i + k]!, buffer[i + k + 1]!);
    else if (command === LINE_STYLE || command === GRADIENT_LINE_STYLE) line = Math.max(line, a);
    i += count + 1;
  }
  box.left = left - line; box.top = top - line; box.right = right + line; box.bottom = bottom + line;
  return left <= right;
}

/** The farthest point of the object from its own origin; Infinity when it is not known. */
function reachOf(object: Placed): number {
  if (FLAT.has(object.type)) {
    // A circle around the origin holds the picture at any angle.
    const width = Math.abs(object.displayWidth), height = Math.abs(object.displayHeight);
    const line = object.isStroked ? (object.lineWidth ?? 0) * Math.max(Math.abs(object.scaleX), Math.abs(object.scaleY)) : 0;
    return Math.hypot(width * Math.max(Math.abs(object.originX), Math.abs(1 - object.originX)), height * Math.max(Math.abs(object.originY), Math.abs(1 - object.originY))) + line;
  }
  if (object.type === 'Graphics') {
    const buffer = commands(object);
    if (!buffer.length) return 0;
    return measure(buffer) ? Math.hypot(Math.max(Math.abs(box.left), Math.abs(box.right)) * object.scaleX, Math.max(Math.abs(box.top), Math.abs(box.bottom)) * object.scaleY) : Infinity;
  }
  if (object.type === 'Container') {
    let reach = 0;
    for (const child of children(object)) reach = Math.max(reach, Math.hypot(child.x, child.y) + reachOf(child));
    return reach * Math.max(Math.abs(object.scaleX), Math.abs(object.scaleY));
  }
  return Infinity;
}
const commands = (object: Placed) => (object as unknown as { commandBuffer: number[] }).commandBuffer;
const children = (object: Placed) => (object as unknown as Phaser.GameObjects.Container).list as Placed[];

type View = { x: number; y: number; right: number; bottom: number };
function outside(object: Placed, view: View) {
  if (object.scrollFactorX !== 1 || object.scrollFactorY !== 1) return false;
  const { x, y } = object;
  // Drawings of a whole room start at its corner, so their own box is much tighter than a circle.
  if (object.type === 'Graphics' && !object.rotation) {
    if (!measure(commands(object))) return false;
    const { scaleX, scaleY } = object, a = x + box.left * scaleX, b = x + box.right * scaleX, c = y + box.top * scaleY, d = y + box.bottom * scaleY;
    return Math.max(a, b) + MARGIN < view.x || Math.min(a, b) - MARGIN > view.right || Math.max(c, d) + MARGIN < view.y || Math.min(c, d) - MARGIN > view.bottom;
  }
  const reach = reachOf(object) + MARGIN;
  return x + reach < view.x || x - reach > view.right || y + reach < view.y || y - reach > view.bottom;
}

/** False only for an object that surely has nothing inside the rectangle. */
export const mayTouch = (object: Phaser.GameObjects.GameObject, { x, y, w, h }: { x: number; y: number; w: number; h: number }) => !outside(object as Placed, { x, y, right: x + w, bottom: y + h });

/** Replaces the arcs of a drawing with as many lines as their size needs. A drawing without arcs stays as it is. */
function flatten(object: Placed) {
  const buffer = commands(object), out: number[] = [];
  let found = false;
  for (let i = 0; i < buffer.length;) {
    const command = buffer[i]!, count = ARGUMENTS[command];
    if (count === undefined) return;
    if (command !== ARC) { for (let k = 0; k <= count; k++) out.push(buffer[i + k]!); i += count + 1; continue; }
    found = true;
    const x = buffer[i + 1]!, y = buffer[i + 2]!, radius = buffer[i + 3]!, start = buffer[i + 4]!, back = buffer[i + 6]!, overshoot = buffer[i + 7]!;
    let angle = buffer[i + 5]! - start;
    if (back) { if (angle < -TURN) angle = -TURN; else if (angle > 0) angle = -TURN + angle % TURN; }
    else if (angle > TURN) angle = TURN; else if (angle < 0) angle = TURN + angle % TURN;
    const steps = lines(Math.abs(radius) * Math.max(Math.abs(object.scaleX), Math.abs(object.scaleY)), angle);
    const point = (part: number) => out.push(LINE_TO, x + Math.cos(start + angle * part) * radius, y + Math.sin(start + angle * part) * radius);
    for (let step = 0; step < steps; step++) point(step / steps);
    if (overshoot > 0) point(1 + overshoot);
    point(1);
    i += count + 1;
  }
  if (found) (object as unknown as { commandBuffer: number[] }).commandBuffer = out;
}
function lighten(object: Placed, now: number) {
  unparkTexture(object, now);
  if (object.type === 'Graphics') flatten(object);
  else if (object.type === 'Arc') {
    const arc = object as unknown as Phaser.GameObjects.Arc;
    if (arc.iterations === STEP) arc.iterations = 1 / Math.min(99, Math.max(FEWEST, lines(arc.radius * Math.max(Math.abs(arc.scaleX), Math.abs(arc.scaleY)), TURN)));
  } else if (object.type === 'Container') for (const child of children(object)) if (child.visible) lighten(child, now);
}

/** A canvas that is repainted live is a new upload each time, so it rests outside the camera. Before its first frame the camera has no view, and everything counts as seen. */
export function nearCamera(scene: Phaser.Scene, x: number, y: number, margin: number) {
  const view = scene.cameras.main.worldView;
  return view.right <= view.x || x > view.x - margin && x < view.right + margin && y > view.y - margin && y < view.bottom + margin;
}

/**
 * Phaser draws everything on a floor, however far it is from the camera. A phone shows a tenth of the floor, but got
 * 70 000 vertices a frame for all of it: 13 frames a second, and Safari dropped the picture after a minute.
 */
export function skipOffscreen(scene: Phaser.Scene) {
  const cameras = scene.cameras as Phaser.Cameras.Scene2D.CameraManager & {
    getVisibleChildren(children: Phaser.GameObjects.GameObject[], camera: Phaser.Cameras.Scene2D.Camera): Phaser.GameObjects.GameObject[];
  };
  cameras.getVisibleChildren = (children, camera) => {
    const placed: Phaser.GameObjects.GameObject[] = [], turned = (camera as unknown as { rotation: number }).rotation !== 0, view = camera.worldView, now = performance.now();
    for (const child of children) {
      if (!child.willRender(camera) || !turned && outside(child as Placed, view)) continue;
      lighten(child as Placed, now);
      placed.push(child);
    }
    return placed;
  };
}
