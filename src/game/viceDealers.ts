import { DEALER_PROFILES, type DealerAction } from '../shared/cardTables';
import { t as translateText } from '../i18n/index';
import EYES from './vice-dealers/eyes.json';

/** Four tables have painted "vice" dealers. Their reactions only follow confirmed table presentation events. */
export type Vice = 'gluttony' | 'lust' | 'sloth' | 'wrath';
export const VICE_BY_GAME: Readonly<Record<string, Vice>> = {
  'variant-blackjack-target': 'gluttony', 'variant-triple-poker': 'lust', 'variant-duel': 'sloth', 'variant-war': 'wrath',
};
export const viceForGame = (gameId: string): Vice | undefined => VICE_BY_GAME[gameId];
/** The window distinguishes a big win and a returned stake; the floor only knows the shared dealer actions. */
export type ViceAction = DealerAction | 'bigwin' | 'push';

/**
 * The wrath dealer is called Boris. The shared profile list is bundled into many game modules, so the host
 * renames that dealer here at start-up instead of changing the shared source.
 */
export function applyViceNames() {
  const war = DEALER_PROFILES['variant-war']; if (war) war.name = translateText('Борис');
  // Each vice gets its own felt and accent; the shared profiles stay untouched in source for the same reason.
  for (const [game, vice] of Object.entries(VICE_BY_GAME)) {
    const profile = DEALER_PROFILES[game as keyof typeof DEALER_PROFILES]; if (!profile) continue;
    profile.tableColor = VICE_STYLE[vice].felt; profile.accent = VICE_STYLE[vice].accent;
  }
}
/** Felt, accent and lamp colour per vice. */
export const VICE_STYLE: Record<Vice, { felt: string; accent: string; light: number }> = {
  gluttony: { felt: '#6b6a2e', accent: '#f0b34a', light: 0xffc56b },
  lust: { felt: '#6c2140', accent: '#ff86ad', light: 0xff5f9c },
  sloth: { felt: '#3e4b5b', accent: '#a3b9d8', light: 0x8fa9d6 },
  wrath: { felt: '#5b1e1b', accent: '#ff7347', light: 0xff5a2a },
};
applyViceNames();

/** Painted poses: the reaction pairs and two idle habits per character. */
export type Pose = 'idle' | 'idle2' | 'idle3' | 'idle4' | 'deal' | 'deal2' | 'win' | 'win2' | 'bigwin' | 'push' | 'lose' | 'lose2';
const POSE_URLS = import.meta.glob('./vice-dealers/*.webp', { eager: true, import: 'default' }) as Record<string, string>;
const poseUrl = (vice: Vice, pose: Pose) => POSE_URLS[`./vice-dealers/${vice}-${pose}.webp`];

const images = new Map<string, HTMLImageElement>();
let loading: Promise<void> | undefined;
/** Loads every pose once; a missing image falls back to the base pose of that action instead of throwing. */
export function loadViceArt(): Promise<void> {
  loading ??= Promise.all(Object.values(POSE_URLS).map(url => new Promise<void>(done => {
    const image = new Image(); image.decoding = 'async';
    image.onload = () => { images.set(url, image); done(); }; image.onerror = () => done(); image.src = url;
  }))).then(() => undefined);
  return loading;
}
const BASE_POSE: Record<Pose, Pose> = { idle: 'idle', idle2: 'idle', idle3: 'idle', idle4: 'idle', deal: 'deal', deal2: 'deal', win: 'win', win2: 'win', bigwin: 'win', push: 'idle', lose: 'lose', lose2: 'lose' };
function poseImage(vice: Vice, pose: Pose) {
  const own = poseUrl(vice, pose), base = poseUrl(vice, BASE_POSE[pose]);
  return (own && images.get(own)) || (base && images.get(base)) || undefined;
}

/**
 * Idle habits, as [pose, seconds]. Each character repeats its own loop of a resting pose and two habits;
 * wrath rests calm (idle2) and only flares up red (idle) once per loop.
 */
const IDLE_LOOP: Record<Vice, [Pose, number][]> = {
  gluttony: [['idle', 3.6], ['idle2', 2.2], ['idle', 3.2], ['idle3', 2.4], ['idle', 3], ['idle4', 2.2]],
  lust: [['idle', 3.4], ['idle3', 2.6], ['idle', 3], ['idle2', 1.8], ['idle', 2.8], ['idle4', 2.4]],
  sloth: [['idle', 5], ['idle2', 2.4], ['idle', 4], ['idle3', 3.4], ['idle', 3], ['idle4', 2.6]],
  wrath: [['idle2', 4.2], ['idle3', 2.6], ['idle2', 3.2], ['idle', 1.6], ['idle2', 3], ['idle4', 2]],
};
const loopLength = (vice: Vice) => IDLE_LOOP[vice].reduce((sum, [, length]) => sum + length, 0);
/** After this long a reaction settles back into the idle habits; the table action itself is unchanged. */
export const REACTION_SECONDS = 8;
type Beat = { pose: Pose; t: number };
function idleBeat(vice: Vice, t: number): Beat {
  const length = loopLength(vice); let rest = ((t % length) + length) % length;
  for (const [pose, span] of IDLE_LOOP[vice]) { if (rest < span) return { pose, t: rest }; rest -= span; }
  return { pose: IDLE_LOOP[vice][0]![0], t: 0 };
}
/** Which painted pose shows at `t` seconds after the action began, and how long it has shown. */
export function viceBeat(vice: Vice, action: ViceAction, t: number, idleOffset = 0): Beat {
  if (action === 'idle') return idleBeat(vice, t + idleOffset);
  if (action === 'deal') return t < .42 ? { pose: 'deal', t } : { pose: 'deal2', t: t - .42 };
  // A returned stake gets one unimpressed look, never a celebration.
  if (action === 'push') return t < 2.6 ? { pose: 'push', t } : idleBeat(vice, t - 2.6 + idleOffset);
  if (t >= REACTION_SECONDS) return idleBeat(vice, t - REACTION_SECONDS + idleOffset);
  const first: Pose = action === 'bigwin' ? 'bigwin' : action === 'win' ? 'win' : 'lose', second: Pose = action === 'lose' ? 'lose2' : 'win2';
  if (action === 'bigwin' && t < 2.6) return { pose: 'bigwin', t };
  if (t < 1.8) return { pose: first, t };
  const rest = t - 1.8, turn = Math.floor(rest / 2.2);
  return { pose: turn % 2 ? first : second, t: rest - turn * 2.2 };
}

/** Points on the painted figures, in the 88 by 108 dealer box. */
type Anchors = { eyes: [number, number][]; mouth: [number, number]; ears: [number, number][]; hand: [number, number]; top: number };
export const VICE_ANCHORS: Record<Vice, Anchors> = {
  gluttony: { eyes: [[35, 37], [53, 37]], mouth: [44, 50], ears: [[14, 38], [74, 38]], hand: [62, 66], top: 18 },
  lust: { eyes: [[37, 38], [51, 38]], mouth: [44, 50], ears: [[24, 40], [64, 40]], hand: [20, 60], top: 20 },
  sloth: { eyes: [[36, 50], [52, 50]], mouth: [47, 64], ears: [[14, 46], [74, 46]], hand: [62, 70], top: 26 },
  wrath: { eyes: [[35, 38], [53, 38]], mouth: [44, 52], ears: [[12, 38], [76, 38]], hand: [44, 70], top: 18 },
};
/** Poses are 352 by 320 with the figure 296 high and the waist on the bottom edge. */
const FIGURE = { x: -2.2, y: 12, w: 92.4, h: 84, pivotX: 44, pivotY: 96 } as const;

const TAU = Math.PI * 2;
const wave = (t: number, period: number) => Math.sin(TAU * t / period);
const ease = (t: number, length: number) => Math.min(1, Math.max(0, t / length));
const decay = (t: number, rate: number) => Math.exp(-Math.max(0, t) * rate);
const hump = (t: number, length: number) => Math.sin(Math.PI * ease(t, length));
/** Repeating 0..1 progress for particles that start every period, offset per particle. */
const cycle = (t: number, period: number, offset = 0) => (((t + offset) % period) + period) % period / period;

type Motion = { dx: number; dy: number; rotate: number; sx: number; sy: number };
/**
 * Smooth motion per pose. Every pose change starts with a short squash so the cut between paintings reads as a
 * cartoon beat. Shakes are limited to the first fraction of a second of a reaction; nothing trembles constantly.
 */
function motion(vice: Vice, pose: Pose, t: number, clock: number): Motion {
  const pop = decay(t, 14);
  const m: Motion = { dx: 0, dy: 0, rotate: 0, sx: 1 + .025 * pop, sy: 1 - .04 * pop + .012 * wave(clock, 3.2) };
  if (vice === 'gluttony') {
    if (pose === 'idle') m.sy += .014 * wave(t, .55);
    else if (pose === 'idle2') m.rotate = .02 * wave(t, 1.1);
    else if (pose === 'idle3') { m.dy = 2 * hump(t, 2.4); m.sy += .03 * hump(t - 1.4, .4); }
    else if (pose === 'deal') m.rotate = -.06 * hump(t, .42);
    else if (pose === 'deal2') m.sy += .02 * wave(t, .35);
    else if (pose === 'win') { m.dx = 1.6 * wave(t, .12) * decay(t, 2.5); m.dy = .8 * Math.abs(wave(t, 1)); }
    else if (pose === 'win2') m.dy = .6 * Math.abs(wave(t, .7));
    else if (pose === 'lose') { m.dy = -2.4 * Math.abs(wave(t, 1.1)); m.sy += .03 * Math.abs(wave(t, 1.1)); }
    else if (pose === 'idle4') { m.dy = -1.2 * hump(t, 2.2); m.rotate = -.02 * hump(t, 2.2); }
    else if (pose === 'bigwin') { m.rotate = .09 * ease(t, .35) + .015 * wave(t, .5) * decay(t, 1.5); m.dy = 1.5 * ease(t, .35); }
    else if (pose === 'push') m.rotate = .01 * wave(t, 1.3);
    else { m.sy += .03 * Math.abs(wave(t, .8)); m.dy = -.6 * Math.abs(wave(t, .8)); }
  } else if (vice === 'lust') {
    if (pose === 'idle') m.rotate = .025 * wave(clock, 3.4);
    else if (pose === 'idle2') { m.rotate = -.05 * hump(t, 1.8); m.dy = -1 * hump(t, 1.8); }
    else if (pose === 'idle3') m.rotate = .03 * wave(t, 1.3);
    else if (pose === 'deal') m.rotate = -.06 * hump(t, .42);
    else if (pose === 'deal2') { m.dy = 1.4 * ease(t, .3); m.rotate = .02; }
    else if (pose === 'win') { m.rotate = .025 * wave(t, .8); m.dy = -.8 * Math.abs(wave(t, .8)); }
    else if (pose === 'win2') m.rotate = .03 * wave(t, .5);
    else if (pose === 'lose') m.rotate = .04 * ease(t, .8) + .01 * wave(t, 2.4);
    else if (pose === 'idle4') m.rotate = .02 * wave(t, 1.2);
    else if (pose === 'bigwin') { m.dy = -1.4 * Math.abs(wave(t, .6)); m.rotate = .03 * wave(t, 1.2); }
    else if (pose === 'push') m.rotate = -.02 * ease(t, .5);
    else { m.rotate = -.05 * ease(t, .4); m.dy = -.8 * Math.abs(wave(t, .45)); }
  } else if (vice === 'sloth') {
    m.sy += .01 * wave(clock, 3.6);
    if (pose === 'idle') m.sy += .015 * wave(t, 3.4);
    else if (pose === 'idle2') { m.sy += .05 * hump(t, 2.4); m.dy = -1.2 * hump(t, 2.4); }
    else if (pose === 'idle3') { m.rotate = .045 * wave(t, 3.4); m.dy = .8 * hump(t, 3.4); }
    else if (pose === 'deal') m.dx = 1.5 * hump(t, .42);
    else if (pose === 'deal2') m.rotate = .02 * wave(t, 2);
    else if (pose === 'win') { const jump = decay(t, 5); m.dy = -6 * jump * Math.abs(Math.cos(t * 12)); }
    else if (pose === 'win2') m.dy = 1.2 * ease(t, 1);
    else if (pose === 'lose') m.sy += .05 * hump(t, 1.6);
    else if (pose === 'idle4') m.sy += .015 * wave(t, .6);
    else if (pose === 'bigwin') { const jump = decay(t, 3); m.dy = -7 * jump * Math.abs(Math.cos(t * 10)); }
    else if (pose === 'push') m.rotate = .015 * hump(t, 1.2);
    else m.rotate = .02 * wave(t, 2.2);
  } else {
    // Wrath: calm breathing at rest, a single short jolt only when he flares up or a result lands.
    if (pose === 'idle2') m.sy += .01 * wave(t, 2.2);
    else if (pose === 'idle3') m.dy = .5 * Math.abs(wave(t, 1.8));
    else if (pose === 'idle') { m.dx = 1.6 * wave(t, .07) * decay(t, 6); m.sy += .03 * hump(t, 1.6); }
    else if (pose === 'deal') { const hit = ease(t, .1), back = ease(t - .1, .3); m.dy = 3.5 * (hit - back); }
    else if (pose === 'deal2') m.dy = .8 * hump(t, .4);
    else if (pose === 'win') { m.dx = 2 * wave(t, .07) * decay(t, 4); m.sy += .02 * hump(t, 1.8); }
    else if (pose === 'win2') m.dy = -1.6 * Math.abs(wave(t, .55)) * decay(t, 1.2);
    else if (pose === 'lose') m.dy = -.6 * Math.abs(wave(t, .7));
    else if (pose === 'idle4') m.dy = t < 1.2 ? .6 * Math.abs(wave(t, .3)) : 0;
    else if (pose === 'bigwin') { m.dx = 2.4 * wave(t, .065) * decay(t, 2.5); m.sy += .03 * Math.abs(wave(t, 1)); }
    else if (pose === 'push') m.rotate = 0;
    else m.dy = -.8 * Math.abs(wave(t, .5));
  }
  return m;
}

const INK = '#2b2430';
function blob(c: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, fill: string, alpha = 1, edge = 0) {
  c.save(); c.globalAlpha *= alpha; c.beginPath(); c.ellipse(x, y, Math.max(.01, rx), Math.max(.01, ry), 0, 0, TAU); c.fillStyle = fill; c.fill();
  if (edge) { c.strokeStyle = INK; c.lineWidth = edge; c.stroke(); } c.restore();
}
function heart(c: CanvasRenderingContext2D, x: number, y: number, size: number, fill: string, alpha = 1) {
  c.save(); c.globalAlpha *= alpha; c.translate(x, y); c.scale(size / 10, size / 10);
  c.beginPath(); c.moveTo(0, 3); c.bezierCurveTo(-6, -2, -3, -7, 0, -3.5); c.bezierCurveTo(3, -7, 6, -2, 0, 3); c.closePath();
  c.fillStyle = fill; c.fill(); c.strokeStyle = INK; c.lineWidth = .9; c.stroke(); c.restore();
}
function puff(c: CanvasRenderingContext2D, x: number, y: number, size: number, alpha: number) {
  blob(c, x, y, size, size * .8, '#d9d4d6', alpha, .5); blob(c, x + size * .6, y - size * .3, size * .7, size * .6, '#ebe7e8', alpha, .5);
}
function glyph(c: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, fill: string, alpha = 1) {
  c.save(); c.globalAlpha *= alpha; c.font = `bold ${size}px Arial, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.lineWidth = Math.max(1, size / 6); c.strokeStyle = INK; c.strokeText(text, x, y); c.fillStyle = fill; c.fillText(text, x, y); c.restore();
}
/** The cartoon anger mark: four bent strokes around a point. */
function angerMark(c: CanvasRenderingContext2D, x: number, y: number, size: number, alpha: number) {
  c.save(); c.globalAlpha *= alpha; c.translate(x, y); c.strokeStyle = '#e0303a'; c.lineWidth = size / 4; c.lineCap = 'round';
  for (let n = 0; n < 4; n++) { c.rotate(Math.PI / 2); c.beginPath(); c.moveTo(size * .25, size * .9); c.quadraticCurveTo(size * .25, size * .25, size * .9, size * .25); c.stroke(); }
  c.restore();
}
function steam(c: CanvasRenderingContext2D, a: Anchors, t: number, strength: number, period: number) {
  for (const [x, y] of a.ears) for (let n = 0; n < 2; n++) {
    const p = cycle(t, period, n * period / 2), side = x < 44 ? -1 : 1;
    puff(c, x + side * (2 + p * 12 * strength), y - 2 - p * 10 * strength, (2.2 + p * 4) * strength, (1 - p) * .9);
  }
}

/** A wavy smell line rising from food. */
function scent(c: CanvasRenderingContext2D, x: number, y: number, alpha: number) {
  c.save(); c.globalAlpha *= alpha; c.strokeStyle = '#f6e6b8'; c.lineWidth = 1.1; c.lineCap = 'round'; c.beginPath(); c.moveTo(x, y + 8);
  c.bezierCurveTo(x - 3, y + 5, x + 3, y + 3, x, y); c.bezierCurveTo(x - 3, y - 3, x + 3, y - 5, x, y - 8); c.stroke(); c.restore();
}
/** Painted eye ovals of the poses where the eyes are open, in pose pixels (352 by 320). */
const OPEN_EYES = EYES as unknown as Record<string, { eyes: [number, number, number, number][]; skin: string }>;
/** A blink of about 0.16 s every few seconds: skin-coloured lids close over the painted eyes and open again. */
function blink(c: CanvasRenderingContext2D, vice: Vice, pose: Pose, clock: number) {
  const marks = OPEN_EYES[vice + '-' + pose]; if (!marks) return;
  const p = cycle(clock, 3.9), shut = p < .042 ? Math.sin(Math.PI * p / .042) : 0; if (shut <= 0) return;
  const k = FIGURE.w / 352;
  for (const [x, y, w, h] of marks.eyes) {
    const cx = FIGURE.x + (x + w / 2) * k, cy = FIGURE.y + (y + h / 2) * k, rx = w * k / 2 + .4, ry = h * k / 2 + .4;
    c.save(); c.beginPath(); c.ellipse(cx, cy, rx, ry, 0, 0, TAU); c.clip();
    c.fillStyle = marks.skin; c.fillRect(cx - rx - 1, cy - ry - 1, rx * 2 + 2, (ry * 2 + 2) * shut); c.restore();
    c.save(); c.strokeStyle = INK; c.lineWidth = .7; c.beginPath(); c.ellipse(cx, cy, rx - .3, ry - .3, 0, 0, TAU); c.stroke();
    if (shut > .8) { c.beginPath(); c.moveTo(cx - rx * .7, cy + ry * .1); c.quadraticCurveTo(cx, cy + ry * .45, cx + rx * .7, cy + ry * .1); c.stroke(); }
    c.restore();
  }
}

/** Effects that belong to each character and pose, drawn over the figure. */
function effects(c: CanvasRenderingContext2D, vice: Vice, pose: Pose, t: number) {
  const a = VICE_ANCHORS[vice];
  if (vice === 'gluttony') {
    const crumbs = pose === 'lose' ? 6 : pose === 'deal2' ? 4 : pose === 'idle' ? 2 : 0;
    for (let n = 0; n < crumbs; n++) {
      const p = cycle(t, pose === 'deal2' ? .7 : 1.2, n * .37), dir = (n % 2 ? 1 : -1) * (2 + n);
      blob(c, a.mouth[0] + dir * p * (pose === 'deal2' ? 6 : 3), a.mouth[1] + 4 + p * p * 26, 1.3, 1.1, n % 3 ? '#b0763f' : '#e57fae', 1 - p, .3);
    }
    if (pose === 'win') for (const [x, y] of a.eyes) for (let n = 0; n < 2; n++) {
      const p = cycle(t, .6, n * .3); blob(c, x + (x < 44 ? -3 : 3) - p * (x < 44 ? 4 : -4), y + 6 + p * 22, 1.8, 2.4, '#8fd0ef', 1 - p * .8, .4);
    }
    if (pose === 'win2') { const p = cycle(t, 1.1); blob(c, a.eyes[0]![0] - 2, a.eyes[0]![1] + 7 + p * 16, 1.6, 2.2, '#8fd0ef', 1 - p, .4); }
    if (pose === 'lose2') { const p = cycle(t, 2.2); if (p < .5) glyph(c, '*', a.mouth[0] + 14 + p * 10, a.mouth[1] - 6 - p * 10, 9, '#ffe9a8', 1 - p * 2); }
    if (pose === 'idle3') { const p = ease(t - 1.3, .6); if (p > 0 && p < 1) for (let n = 0; n < 4; n++) blob(c, a.mouth[0] + (n - 1.5) * 5 * p, a.mouth[1] + 6 + p * 14, 1.2, 1, '#c98a49', 1 - p, .3); }
    if (pose === 'idle4') for (let n = 0; n < 3; n++) { const p = cycle(t, 1.1, n * .35); scent(c, 30 + n * 14, 30 - p * 16, 1 - p); }
    if (pose === 'bigwin') { for (const [x, y] of a.eyes) for (let n = 0; n < 3; n++) { const p = cycle(t, .45, n * .15), side = x < 44 ? -1 : 1; blob(c, x + side * (4 + p * 14), y + 2 + p * 18 - Math.sin(Math.PI * p) * 8, 1.8, 2.4, '#8fd0ef', 1 - p, .4); } }
    if (pose === 'push') glyph(c, '…', 66, 22, 12, '#f2e8d0', .5 + .5 * ease(t, .5));
  } else if (vice === 'lust') {
    if (pose === 'idle') { const p = cycle(t, 2.4); heart(c, a.hand[0] + 4 + wave(t, .8) * 2, a.hand[1] - 6 - p * 26, 6 + p * 3, '#ef5d8c', 1 - p); }
    if (pose === 'idle2') { const p = ease(t - .4, 1.3); if (p > 0 && p < 1) heart(c, a.mouth[0] - 6 - p * 14, a.mouth[1] - 2 - p * 8, 5 + p * 12, '#ef5d8c', 1 - p * p); }
    if (pose === 'idle3') for (let n = 0; n < 2; n++) { const p = cycle(t, 1.3, n * .65); glyph(c, '✦', 26 + n * 36, 28 - p * 6, 5 + p * 2, '#fff1a8', Math.sin(Math.PI * p)); }
    if (pose === 'deal') { const p = ease(t, .42); heart(c, a.mouth[0] + 10 + p * 18, a.mouth[1] - 4 - p * 20, 6 + p * 5, '#ef5d8c', 1 - p); }
    if (pose === 'idle4') { const p = cycle(t, 1.2); glyph(c, '✦', 58, 44 - p * 6, 5 + p * 2, '#fff1a8', Math.sin(Math.PI * p)); }
    if (pose === 'bigwin') for (let n = 0; n < 9; n++) { const p = cycle(t, 1.2, n * .13), angle = (n / 9) * TAU; heart(c, 44 + Math.cos(angle) * (10 + p * 34), 40 + Math.sin(angle) * (8 + p * 26), 4 + p * 4, n % 2 ? '#ef5d8c' : '#ff9cbc', 1 - p); }
    if (pose === 'win' || pose === 'win2') {
      for (const [x, y] of a.eyes) blob(c, x + (x < 44 ? -5 : 5), y + 8, 5, 2.6, '#f27da4', .35 + .2 * (1 + wave(t, .9)) / 2);
      for (let n = 0; n < 5; n++) { const p = cycle(t, 1.5, n * .3), angle = -Math.PI / 2 + (n - 2) * .55; heart(c, 44 + Math.cos(angle) * (14 + p * 30), 30 + Math.sin(angle) * (12 + p * 24), 5 + p * 3, n % 2 ? '#ef5d8c' : '#ff9cbc', 1 - p); }
    }
    if (pose === 'lose' || pose === 'lose2') for (let n = 0; n < 4; n++) {
      const p = cycle(t, 1.2, n * .3), x = pose === 'lose2' ? 30 : a.hand[0], y = pose === 'lose2' ? 26 : a.hand[1] - 8;
      blob(c, x + wave(t + n, .5) * 1.2, y - p * 18, 1.4 + p, 1.4 + p, '#fff6c9', 1 - p, .4);
    }
  } else if (vice === 'sloth') {
    const zs = pose === 'idle' || pose === 'idle3' || pose === 'lose2' || (pose === 'lose' && t > 1.2);
    if (zs) for (let n = 0; n < 3; n++) { const p = cycle(t, 2.4, n * .8); glyph(c, 'Z', 62 + p * 18 + wave(t + n, 1.2) * 2, 30 - p * 26, 6 + p * 6, '#dfe8ff', 1 - p); }
    if (pose === 'idle') { const p = cycle(t, 2.4, .4); blob(c, a.mouth[0], a.mouth[1] + 4 + p * p * 18, 1.6, 1.6 + p * 1.6, '#9fd3ec', 1 - p, .4); }
    if (pose === 'idle3') { const size = 2 + 3 * (1 + wave(t, 1.7)) / 2; blob(c, 40, 48, size, size, '#d8f1ff', .75, .4); }
    if (pose === 'win') { const pop = Math.min(1, t * 5); glyph(c, '!', 44, a.top + 1 - pop * 6, 8 + pop * 8, '#ffd166', pop); }
    if (pose === 'bigwin') { const pop = Math.min(1, t * 5); glyph(c, '!!', 44, a.top - pop * 7, 9 + pop * 9, '#ffd166', pop); }
    if (pose === 'push') { const p = cycle(t, 2.4); glyph(c, 'z', 64 + p * 10, 26 - p * 14, 6 + p * 4, '#dfe8ff', 1 - p); }
    if (pose === 'win2') {
      blob(c, 38, 10, 9, 5, '#9aa3ad', .95, .5); blob(c, 48, 8, 8, 5.5, '#aab2bb', .95, .5);
      for (let n = 0; n < 4; n++) { const p = cycle(t, .7, n * .18); blob(c, 33 + n * 6, 15 + p * 14, .9, 1.6, '#8fd0ef', 1 - p, .3); }
    }
  } else {
    if (pose === 'idle') steam(c, a, t, 1.4, .8);
    if (pose === 'idle3') angerMark(c, 60, 22, 4.5, .55 + .45 * Math.abs(wave(t, .9)));
    if (pose === 'deal') steam(c, a, t, 1.1, 1);
    if (pose === 'deal2') angerMark(c, 62, 20, 4.5, 1);
    if (pose === 'win') steam(c, a, t, 1.8, .6);
    if (pose === 'win2') steam(c, a, t, 2.1, .5);
    if (pose === 'bigwin') { steam(c, a, t, 2.6, .45); angerMark(c, 64, 18, 6, 1); angerMark(c, 26, 22, 5, .8); }
    if (pose === 'push') glyph(c, '?', 66, 20, 12, '#f2e8d0', ease(t, .4));
    if (pose === 'idle4' && t < 1.2) for (let n = 0; n < 3; n++) { const p = cycle(t, .3, n * .1); glyph(c, '✦', 36 + n * 8, 64 - p * 8, 4 + p * 2, '#fff1a8', 1 - p); }
    if (pose === 'deal' && t < .4) { const p = ease(t, .4); for (const side of [-1, 1]) { c.save(); c.globalAlpha = 1 - p; c.strokeStyle = '#ffd166'; c.lineWidth = 1.4; c.beginPath(); c.moveTo(a.hand[0] + side * 10, a.hand[1] + 6); c.lineTo(a.hand[0] + side * (16 + p * 8), a.hand[1] + 2 - p * 6); c.stroke(); c.restore(); } }
    if (pose === 'lose' || pose === 'lose2') for (let n = 0; n < 2; n++) { const p = cycle(t, 1.2, n * .6); glyph(c, '✦', a.eyes[n]![0] + (n ? 8 : -8), a.eyes[n]![1] - 8 - p * 4, 5 + p * 3, '#fff1a8', Math.sin(Math.PI * p)); }
  }
}

function paintPose(c: CanvasRenderingContext2D, vice: Vice, beat: Beat, clock: number, reduced: boolean, alpha = 1): boolean {
  const image = poseImage(vice, beat.pose); if (!image) return false;
  const m = reduced ? { dx: 0, dy: 0, rotate: 0, sx: 1, sy: 1 } : motion(vice, beat.pose, beat.t, clock);
  c.save(); c.globalAlpha *= alpha; c.translate(FIGURE.pivotX + m.dx, FIGURE.pivotY + m.dy); c.rotate(m.rotate); c.scale(m.sx, m.sy); c.translate(-FIGURE.pivotX, -FIGURE.pivotY);
  c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
  c.drawImage(image, FIGURE.x, FIGURE.y, FIGURE.w, FIGURE.h);
  if (!reduced) { blink(c, vice, beat.pose, clock); effects(c, vice, beat.pose, beat.t); }
  c.restore();
  return true;
}
/** Pose changes dissolve over this many seconds instead of cutting. */
const BLEND = .14;

/**
 * Draws one vice dealer at `t` seconds since its action began. `idleOffset` desynchronises the idle habits
 * between tables. `reduced` shows the resting pose of the action without motion, blinking or particles.
 * Returns false while the painting is not loaded yet, so callers can repaint after `loadViceArt` resolves.
 */
export function drawVice(c: CanvasRenderingContext2D, vice: Vice, action: ViceAction, t: number, reduced = false, idleOffset = 0): boolean {
  const rest: Pose = action === 'idle' && vice === 'wrath' ? 'idle2' : action;
  const beat = reduced ? { pose: rest, t: 0 } : viceBeat(vice, action, t, idleOffset), clock = t + idleOffset;
  if (!poseImage(vice, beat.pose)) { void loadViceArt(); return false; }
  const previous = !reduced && beat.t < BLEND && t - beat.t > .01 ? viceBeat(vice, action, t - beat.t - .001, idleOffset) : undefined;
  if (previous && previous.pose !== beat.pose) {
    paintPose(c, vice, beat, clock, false, Math.min(1, .35 + beat.t / BLEND));
    paintPose(c, vice, previous, clock, false, 1 - beat.t / BLEND);
  } else paintPose(c, vice, beat, clock, reduced);
  return true;
}
