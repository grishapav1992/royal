import type Phaser from 'phaser';
import { drawAvatar, type AvatarDrawingParts } from './avatarArt';
import { CLOTHING_COLORS, SKIN_COLORS, appearanceKey, parseAppearance, type Appearance } from '../shared/appearance';
import type { Facing } from '../shared/movement';
import { drawProfileArm, profileArmPose, profileBodyPose } from './profileWalk';
import { frontalArmPose, frontalBodyPose } from './frontalWalk';
import { CHARACTER_WALK_FRAMES, CHARACTER_WALK_FRAME_RATE } from './characterAnimation';
import { restCanvas } from './phoneTextures';

/** What a member of the club staff holds. The item is drawn in the same frame as the hand that holds it. */
export type StaffProp = 'tray-drinks' | 'tray-flutes' | 'can' | 'mop';
/** Frames 0-5 walk, 6 stands still, 7-12 loop the work at a stop (watering, mopping). */
export const STAFF_WORK_FRAME = 7, STAFF_FRAMES = 13;

type P = { x: number; y: number };
type ArmPose = { shoulder: P; elbow: P; wrist: P; hand: P };
const ink = '#39332c';
const at = (x: number, y: number): P => ({ x, y });
const lift = (pose: ArmPose, dy: number, dx = 0): ArmPose => ({
  shoulder: pose.shoulder, elbow: { x: pose.elbow.x + dx * .5, y: pose.elbow.y + dy * .4 },
  wrist: { x: pose.wrist.x + dx, y: pose.wrist.y + dy }, hand: { x: pose.hand.x + dx, y: pose.hand.y + dy },
});
function shade(hex: string, amount: number) {
  const value = parseInt(hex.slice(1), 16);
  return '#' + [16, 8, 0].map(shift => Math.max(0, Math.min(255, ((value >> shift) & 255) + amount)).toString(16).padStart(2, '0')).join('');
}

function painter(c: CanvasRenderingContext2D) {
  const fill = (color: string, edge = .65) => { c.fillStyle = color; c.fill(); if (edge) { c.strokeStyle = ink; c.lineWidth = edge; c.stroke(); } };
  return {
    fill,
    oval: (x: number, y: number, rx: number, ry: number, color: string, edge = .65) => { c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); fill(color, edge); },
    box: (x: number, y: number, w: number, h: number, color: string, r = 1) => { c.beginPath(); c.roundRect(x, y, w, h, r); fill(color); },
    shape: (points: number[][], color: string, edge = .65) => { c.beginPath(); points.forEach(([x, y], i) => i ? c.lineTo(x!, y!) : c.moveTo(x!, y!)); c.closePath(); fill(color, edge); },
    stroke: (points: P[], color: string, width: number, outline = true) => {
      c.lineCap = c.lineJoin = 'round';
      const trace = () => { c.beginPath(); points.forEach((p, i) => i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)); };
      if (outline) { trace(); c.strokeStyle = ink; c.lineWidth = width + 1.3; c.stroke(); }
      trace(); c.strokeStyle = color; c.lineWidth = width; c.stroke();
    },
  };
}

/** A round tray carried flat on the palm, with its drinks. */
function drawTray(c: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, items: 'drinks' | 'flutes') {
  const p = painter(c);
  p.oval(x, y + 1.4, rx, ry, '#7b7a80');
  p.oval(x, y, rx, ry, '#e3e1d9');
  p.oval(x, y - .3, rx - 2.2, Math.max(.8, ry - 1.4), '#f1efe8', 0);
  const base = y - ry * .2;
  if (items === 'flutes') {
    for (const dx of [-rx * .5, 0, rx * .5]) {
      p.box(x + dx - .4, base - 4, .8, 4, '#f4f1e4', 0);
      p.shape([[x + dx - 1.7, base - 12], [x + dx + 1.7, base - 12], [x + dx + 1.1, base - 4], [x + dx - 1.1, base - 4]], '#f3dc8a', .5);
      p.box(x + dx - 1.1, base - 12, .7, 6, '#fffbe8', 0);
    }
    return;
  }
  // A cocktail glass and a tumbler of juice.
  const g = x - rx * .4, t = x + rx * .4;
  p.box(g - .4, base - 4, .8, 4, '#f4f1e4', 0);
  p.shape([[g - 4, base - 10], [g + 4, base - 10], [g, base - 4]], '#d6ed88', .5);
  p.box(t - 2.4, base - 8, 4.8, 8, '#e7bb5b', .8);
  p.box(t - 1.8, base - 7.5, 1, 6.5, '#fff1c8', 0);
}

/** A green watering can held by the top handle; `tip` tilts it forward to pour. */
function drawCan(c: CanvasRenderingContext2D, hand: P, tip: number, pour: number, mirror = false) {
  const p = painter(c);
  c.save(); c.translate(hand.x, hand.y); if (mirror) c.scale(-1, 1); c.rotate(tip);
  // The handle arches over the can and passes through the closed hand.
  c.beginPath(); c.moveTo(-5, 4); c.quadraticCurveTo(0, -3, 5, 4); c.strokeStyle = ink; c.lineWidth = 2.6; c.stroke(); c.strokeStyle = '#3f7a4c'; c.lineWidth = 1.5; c.stroke();
  p.stroke([at(5, 8), at(13, 2.5)], '#4f8a5a', 1.8);
  p.shape([[12, 1], [15.5, -1], [16, 3.2], [13.5, 4.4]], '#5f9a68', .55);
  p.box(-6.5, 3.5, 13, 9.5, '#4f8a5a', 2);
  p.box(-5.5, 4.5, 3, 7.5, '#78b07f', 1);
  c.restore();
  if (pour < 0) return;
  // Water leaves the rose and falls to the bed.
  const rose = { x: hand.x + (mirror ? -1 : 1) * (Math.cos(tip) * 15.5 - Math.sin(tip) * 1.5), y: hand.y + Math.sin(tip) * 15.5 + Math.cos(tip) * 1.5 };
  for (let i = 0; i < 5; i++) {
    const t = (pour + i / 5) % 1, x = rose.x + (mirror ? -1 : 1) * (t * 1.5) + (i % 2 ? .7 : -.7), y = rose.y + 2 + t * 22;
    p.oval(x, y, .9, 1.4, '#a9dcea', 0);
  }
}

/** A mop bucket on castors with a wringer on top. */
function drawBucket(c: CanvasRenderingContext2D, x: number, y: number, w = 15) {
  const p = painter(c), h = w * .62;
  p.oval(x - w * .32, y, 1.7, 1.7, '#2c2d33'); p.oval(x + w * .32, y, 1.7, 1.7, '#2c2d33');
  p.shape([[x - w / 2, y - h - 1.5], [x + w / 2, y - h - 1.5], [x + w / 2 - 1.5, y - 1.5], [x - w / 2 + 1.5, y - 1.5]], '#3a6a8a');
  p.oval(x, y - h - 1.5, w / 2, 1.8, '#7fb3cc');
  p.box(x - w * .3, y - h - 5, w * .45, 3.6, '#9aa0a6', .8);
  p.box(x - w / 2 + 2, y - h + .5, 2, h - 3, '#5b8eab', 0);
}

function drawMopHead(c: CanvasRenderingContext2D, x: number, y: number) {
  const p = painter(c);
  p.oval(x, y - 1, 7.5, 2.4, '#dedad0');
  for (const dx of [-5, -2.5, 0, 2.5, 5]) p.stroke([at(x + dx, y - 1), at(x + dx * 1.15, y + 1.4)], '#c9c4b8', .9, false);
}

/** One frame of a staff member: the avatar, the arms that carry and the item, in one drawing space. */
export function paintStaffFrame(c: CanvasRenderingContext2D, a: Appearance, facing: Facing, frame: number, prop: StaffProp) {
  const side = facing === 'left' || facing === 'right', back = facing === 'up';
  const walking = frame < CHARACTER_WALK_FRAMES, working = frame >= STAFF_WORK_FRAME, phase = working ? (frame - STAFF_WORK_FRAME) / 6 : 0;
  const skin = SKIN_COLORS[a.skinTone], sleeve = a.top === 5 ? '#efe0bd' : CLOTHING_COLORS[a.topColor], short = a.top === 0;
  const arm = (pose: ArmPose, far = false) => drawProfileArm(c, pose, far ? shade(sleeve, -18) : sleeve, skin, ink, short);
  const hand = (point: P) => { c.beginPath(); c.ellipse(point.x, point.y, 3.2, 3.8, 0, 0, Math.PI * 2); c.fillStyle = skin; c.fill(); c.strokeStyle = ink; c.lineWidth = .6; c.stroke(); };
  const profileBob = side ? profileBodyPose(frame).y : frontalBodyPose(frame).y;
  const avatarFrame = working ? 6 : frame;
  const parts: AvatarDrawingParts = {};

  if (prop === 'tray-drinks' || prop === 'tray-flutes') {
    const items = prop === 'tray-drinks' ? 'drinks' : 'flutes', b = walking ? profileBob : 0;
    if (side) {
      // The near hand carries the tray at chest height; the other hand rests behind the back.
      parts.ownArm = () => true;
      parts.beforeHead = c => {
        arm({ shoulder: at(29, 45 + b), elbow: at(31, 58 + b), wrist: at(40.5, 57.5 + b), hand: at(43.5, 56 + b) });
        drawTray(c, 47, 53.5 + b, 12, 2.4, items);
      };
    } else if (!back) {
      parts.ownArm = () => true;
      parts.beforeHead = c => {
        arm({ shoulder: at(47, 45 + b), elbow: at(52.5, 56 + b), wrist: at(50, 58.5 + b), hand: at(47.5, 57.5 + b) });
        drawTray(c, 46.5, 54 + b, 13, 4, items);
      };
    } else {
      // Seen from behind the tray rises beside the shoulder and the free hand rests on the back.
      parts.ownArm = () => true;
      parts.beforeBody = c => {
        arm({ shoulder: at(17, 45), elbow: at(9.5, 56), wrist: at(10.5, 51.5), hand: at(11.5, 49.5) }, true);
        drawTray(c, 12, 47, 11.5, 3.4, items);
      };
      parts.beforeHead = c => arm({ shoulder: at(47, 45 + b), elbow: at(51, 57 + b), wrist: at(43, 61 + b), hand: at(39.5, 61.5 + b) });
    }
  }

  if (prop === 'can') {
    if (side) {
      parts.ownArm = far => !far;
      parts.beforeHead = c => {
        if (working) {
          // The arm reaches forward and tips the can over the bed.
          const pose = { shoulder: at(29, 45), elbow: at(36.5, 52.5), wrist: at(43.5, 55.5), hand: at(46, 56) };
          arm(pose); drawCan(c, pose.hand, .55 + Math.sin(phase * Math.PI * 2) * .05, phase); hand(pose.hand);
          return;
        }
        const pose = lift(profileArmPose(frame, false, { x: 29, y: 47 }, 22), -4, 1);
        arm(pose); drawCan(c, pose.hand, (pose.hand.x - 30.5) * .03, -1); hand(pose.hand);
      };
    } else {
      // The can hangs from the left hand, beside the leg.
      const far = back;
      parts.ownArm = isFar => isFar === far;
      parts.beforeBody = c => {
        const pose = lift(frontalArmPose(frame, back ? -1 : 1, 45, 21, 22, back), -4);
        arm(pose); drawCan(c, pose.hand, 0, -1, back); hand(pose.hand);
      };
    }
  }

  if (prop === 'mop') {
    if (side && working) {
      // Both hands on the handle; the mop sweeps the floor in front, the bucket waits behind.
      const sweep = Math.sin(phase * Math.PI * 2) * 5, head = at(52 + sweep, 77.5);
      const near = at(41 + sweep * .25, 56), far = at(37.5 + sweep * .15, 50.5);
      parts.ownArm = () => true;
      parts.beforeBody = c => { drawBucket(c, 9, 78, 14); arm({ shoulder: at(35.5, 45), elbow: at(39, 53), wrist: at(far.x - 1, far.y + 1), hand: far }, true); };
      parts.beforeHead = c => {
        painter(c).stroke([at(far.x - (near.x - far.x) * .6, far.y - (near.y - far.y) * .6), head], '#9a7a52', 2);
        drawMopHead(c, head.x, head.y);
        arm({ shoulder: at(29, 45), elbow: at(32, 56.5), wrist: at(near.x - 2.5, near.y + .5), hand: near });
      };
    } else if (side) {
      // Walking, she pushes the bucket ahead by the mop that stands in its wringer.
      const b = walking ? profileBob : 0, top = at(39, 49 + b), near = at(42.5, 54 + b);
      parts.ownArm = () => true;
      parts.beforeBody = c => arm({ shoulder: at(35.5, 45), elbow: at(39.5, 53), wrist: at(40, 51.5), hand: at(40.5, 51) }, true);
      parts.beforeHead = c => {
        drawBucket(c, 55.5, 78, 15);
        painter(c).stroke([top, at(53, 70)], '#9a7a52', 2);
        arm({ shoulder: at(29, 45 + b), elbow: at(33, 56 + b), wrist: at(near.x - 2.5, near.y + .8), hand: near });
      };
    } else if (!back) {
      const b = walking ? frontalBodyPose(frame).y : 0;
      parts.ownArm = () => true;
      parts.beforeHead = c => {
        drawBucket(c, 32, 80, 17);
        painter(c).stroke([at(32, 50 + b), at(31, 69)], '#9a7a52', 2);
        arm({ shoulder: at(17, 45 + b), elbow: at(14.5, 55 + b), wrist: at(26.5, 56 + b), hand: at(29.5, 55 + b) }, true);
        arm({ shoulder: at(47, 45 + b), elbow: at(49.5, 56 + b), wrist: at(37.5, 59 + b), hand: at(34.5, 59 + b) });
      };
    } else {
      // From behind the bucket shows beside the right leg and the handle runs up to her hands.
      parts.ownArm = () => true;
      parts.beforeBody = c => {
        drawBucket(c, 55, 78, 14);
        painter(c).stroke([at(40, 52), at(53.5, 70)], '#9a7a52', 2);
      };
      parts.beforeHead = c => {
        arm({ shoulder: at(17, 45), elbow: at(14, 56), wrist: at(16, 60), hand: at(17, 60.5) }, true);
        arm({ shoulder: at(47, 45), elbow: at(51, 55), wrist: at(49, 59), hand: at(48, 59.5) });
      };
    }
  }
  drawAvatar(c, a, facing, avatarFrame, false, -1, parts);
}

const DIRECTIONS: Facing[] = ['down', 'left', 'right', 'up'];
/** One atlas per worker: body, hands and the carried item share the frame, as the tourist's camera does. */
export function createStaffTexture(scene: Phaser.Scene, serialized: string, prop: StaffProp) {
  const appearance = parseAppearance(serialized); if (!appearance) throw Error('Staff outfit is invalid');
  const key = `staff-${prop}-${appearanceKey(appearance)}`;
  if (scene.textures.exists(key)) return key;
  const width = 96, height = 144;
  const texture = scene.textures.createCanvas(key, STAFF_FRAMES * width, DIRECTIONS.length * height)!, c = texture.context;
  DIRECTIONS.forEach((facing, row) => {
    for (let frame = 0; frame < STAFF_FRAMES; frame++) {
      const x = frame * width, y = row * height;
      c.save(); c.translate(x, y); c.scale(3, 3); c.translate(0, 8); paintStaffFrame(c, appearance, facing, frame, prop); c.restore();
      texture.add(`${facing}-${frame}`, 0, x, y, width, height);
    }
    const frames = (start: number, count: number) => Array.from({ length: count }, (_, i) => ({ key, frame: `${facing}-${start + i}` }));
    const animate = (config: Phaser.Types.Animations.Animation) => { if (!scene.anims.exists(config.key!)) scene.anims.create(config); };
    animate({ key: `${key}-walk-${facing}`, frames: frames(0, CHARACTER_WALK_FRAMES), frameRate: CHARACTER_WALK_FRAME_RATE, repeat: -1 });
    animate({ key: `${key}-idle-${facing}`, frames: frames(6, 1), frameRate: 1, repeat: -1 });
    animate({ key: `${key}-work-${facing}`, frames: frames(STAFF_WORK_FRAME, 6), frameRate: 6, repeat: -1 });
  });
  texture.refresh();
  restCanvas(texture);
  return key;
}
