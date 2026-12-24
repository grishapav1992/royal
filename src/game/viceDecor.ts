import type { Vice } from './viceDealers';

/** Painted props per vice (six each) and small animated creatures drawn in code. Decoration only, never game state. */
const PROP_URLS = import.meta.glob('./vice-decor/*.webp', { eager: true, import: 'default' }) as Record<string, string>;
const propUrl = (vice: Vice, index: number) => PROP_URLS[`./vice-decor/${vice}-${index}.webp`];
export const PROP_COUNT = 6;

const propImages = new Map<string, HTMLImageElement>();
let loading: Promise<void> | undefined;
export function loadViceDecor(): Promise<void> {
  loading ??= Promise.all(Object.values(PROP_URLS).map(url => new Promise<void>(done => {
    const image = new Image(); image.decoding = 'async';
    image.onload = () => { propImages.set(url, image); done(); }; image.onerror = () => done(); image.src = url;
  }))).then(() => undefined);
  return loading;
}
export function propImage(vice: Vice, index: number): HTMLImageElement | undefined {
  const url = propUrl(vice, index); return url ? propImages.get(url) : undefined;
}

export type Critter = 'roach' | 'ant' | 'moth' | 'heart' | 'snail' | 'fly' | 'rat' | 'ember' | 'petal' | 'spider';
export const CRITTER_SIZE: Record<Critter, { w: number; h: number }> = {
  roach: { w: 16, h: 12 }, ant: { w: 9, h: 7 }, moth: { w: 14, h: 12 }, heart: { w: 10, h: 10 },
  snail: { w: 16, h: 11 }, fly: { w: 8, h: 7 }, rat: { w: 26, h: 12 }, ember: { w: 5, h: 5 }, petal: { w: 8, h: 6 }, spider: { w: 12, h: 10 },
};
const INK = '#2b2430';
const TAU = Math.PI * 2;

/** Draws one creature centred at the origin, facing +x. Frame 0 or 1 alternates legs or wings. */
export function drawCritter(c: CanvasRenderingContext2D, kind: Critter, frame: number) {
  c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
  const oval = (x: number, y: number, rx: number, ry: number, fill: string, edge = .7) => {
    c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, TAU); c.fillStyle = fill; c.fill(); if (edge) { c.strokeStyle = INK; c.lineWidth = edge; c.stroke(); }
  };
  const line = (x: number, y: number, ex: number, ey: number, color = INK, width = .8) => { c.beginPath(); c.moveTo(x, y); c.lineTo(ex, ey); c.strokeStyle = color; c.lineWidth = width; c.stroke(); };
  const swing = frame ? 1 : -1;
  if (kind === 'roach') {
    for (const [x, s] of [[-2, 1], [1, -1], [4, 1]] as const) for (const side of [-1, 1]) line(x, 0, x + swing * s * side * 2 - 1, side * 5.5);
    line(6, -1, 9.5, -4.5); line(6, 1, 9.5, 4.5);
    oval(-.5, 0, 6, 3.6, '#7a4321'); oval(5.5, 0, 2, 2, '#4b2a17'); line(-4, 0, 3, 0, '#a76a3d', .6);
  } else if (kind === 'ant') {
    for (const x of [-1, 1]) for (const side of [-1, 1]) line(x, 0, x + swing * side * 1.4, side * 3);
    oval(-3, 0, 1.8, 1.4, '#1f1a20', 0); oval(0, 0, 1.2, 1, '#1f1a20', 0); oval(2.6, 0, 1.4, 1.2, '#1f1a20', 0); line(3.6, -.6, 4.6, -2.2); line(3.6, .6, 4.6, 2.2);
  } else if (kind === 'moth') {
    const open = frame ? 1 : .45;
    for (const side of [-1, 1]) { oval(-1, side * 3 * open, 4.6, 3.2 * open, '#f4a6c6'); oval(-1, side * 3 * open, 2, 1.2 * open, '#e2638f', 0); }
    oval(0, 0, 3, 1.2, '#5b3a47'); line(2.5, -.5, 5, -2.5); line(2.5, .5, 5, 2.5);
  } else if (kind === 'heart') {
    c.beginPath(); c.moveTo(0, 3); c.bezierCurveTo(-6, -2, -3, -7, 0, -3.5); c.bezierCurveTo(3, -7, 6, -2, 0, 3); c.closePath();
    c.fillStyle = frame ? '#ff9cbc' : '#ef5d8c'; c.fill(); c.strokeStyle = INK; c.lineWidth = .8; c.stroke();
  } else if (kind === 'snail') {
    const stretch = frame ? 1.5 : 0;
    c.beginPath(); c.moveTo(-6, 3.5); c.quadraticCurveTo(0, 2, 6 + stretch, 2.5); c.quadraticCurveTo(8 + stretch, 1, 6.5 + stretch, -.5); c.lineTo(-5, 1.5); c.closePath();
    c.fillStyle = '#b9c79a'; c.fill(); c.strokeStyle = INK; c.lineWidth = .7; c.stroke();
    line(6 + stretch, -.5, 7.5 + stretch, -4); line(5 + stretch, -.3, 5.5 + stretch, -3.6);
    oval(-1, -1.5, 4.4, 4, '#c98b5b'); c.beginPath(); c.arc(-1, -1.5, 2.2, 0, Math.PI * 1.5); c.strokeStyle = '#7c4f33'; c.lineWidth = .8; c.stroke();
  } else if (kind === 'fly') {
    oval(-.5, frame ? -2.6 : -1.8, 2.4, 1.4, '#dfeaf2cc', .5); oval(-.5, frame ? 2.6 : 1.8, 2.4, 1.4, '#dfeaf2cc', .5); oval(0, 0, 2.2, 1.6, '#262126', 0); oval(1.8, 0, 1, 1, '#a33', 0);
  } else if (kind === 'rat') {
    c.beginPath(); c.moveTo(-8, 1); c.quadraticCurveTo(-13, 5 * swing, -12.5, -3); c.strokeStyle = '#d98f9b'; c.lineWidth = 1; c.stroke();
    for (const x of [-4, 3]) for (const side of [-1, 1]) line(x, 2, x + swing * side * 1.8, 5, '#6a6870', 1.2);
    oval(-1.5, 0, 7.5, 4, '#8f8c96'); oval(6, -.5, 3.6, 2.8, '#9b98a2'); oval(4.5, -3, 1.6, 1.6, '#e7a9b1');
    oval(9.4, 0, .9, .9, '#d98f9b', 0); oval(7.2, -1.2, .6, .6, INK, 0);
  } else if (kind === 'petal') {
    c.beginPath(); c.moveTo(-3.5, 0); c.quadraticCurveTo(-1, -3, 3.5, -1); c.quadraticCurveTo(1, 3, -3.5, 0); c.closePath();
    c.fillStyle = frame ? '#d8324f' : '#b81f3c'; c.fill(); c.strokeStyle = '#6d1023'; c.lineWidth = .5; c.stroke();
  } else if (kind === 'spider') {
    for (const side of [-1, 1]) for (let n = 0; n < 4; n++) { const a = -.9 + n * .6, kick = swing * (n % 2 ? 1 : -1) * .25; line(0, 0, side * Math.cos(a + kick) * 5.5, Math.sin(a + kick) * 4.5, INK, .7); }
    oval(0, 1, 2.6, 2.8, '#1f1a20', 0); oval(0, -1.8, 1.6, 1.4, '#2c262e', 0); oval(-.6, -2, .35, .35, '#f2f2f2', 0); oval(.6, -2, .35, .35, '#f2f2f2', 0);
  } else {
    oval(0, 0, 2, 2, frame ? '#ffd166' : '#ff8a3d', 0); oval(0, 0, 1, 1, '#fff3c4', 0);
  }
  c.restore();
}

/** Floor layout around a table centre: prop index, offset, size in pixels and angle in degrees. */
export const FLOOR_PROPS: Record<Vice, { prop: number; x: number; y: number; size: number; angle: number }[]> = {
  gluttony: [{ prop: 4, x: -136, y: -8, size: 34, angle: -8 }, { prop: 1, x: 132, y: -14, size: 24, angle: 18 }, { prop: 2, x: -122, y: 30, size: 22, angle: 0 },
    { prop: 3, x: 112, y: 28, size: 22, angle: -30 }, { prop: 5, x: 30, y: 52, size: 26, angle: 10 }, { prop: 6, x: 86, y: 60, size: 22, angle: 40 }],
  lust: [{ prop: 2, x: -136, y: -10, size: 34, angle: 0 }, { prop: 1, x: 130, y: -12, size: 26, angle: 0 }, { prop: 3, x: 114, y: 28, size: 24, angle: -12 },
    { prop: 4, x: -122, y: 30, size: 28, angle: 6 }, { prop: 6, x: 34, y: 52, size: 24, angle: 8 }, { prop: 5, x: 88, y: 60, size: 16, angle: -30 }],
  sloth: [{ prop: 1, x: -136, y: -8, size: 32, angle: -6 }, { prop: 2, x: 132, y: -10, size: 34, angle: 4 }, { prop: 3, x: -122, y: 32, size: 24, angle: 0 },
    { prop: 5, x: 112, y: 30, size: 28, angle: 14 }, { prop: 4, x: 32, y: 52, size: 24, angle: -4 }, { prop: 6, x: -150, y: -40, size: 30, angle: 0 }],
  wrath: [{ prop: 1, x: -138, y: -10, size: 38, angle: -14 }, { prop: 4, x: 132, y: -12, size: 30, angle: 70 }, { prop: 2, x: -120, y: 32, size: 26, angle: 0 },
    { prop: 3, x: 112, y: 30, size: 24, angle: 0 }, { prop: 5, x: 28, y: 52, size: 30, angle: 0 }, { prop: 6, x: 86, y: 62, size: 30, angle: 0 }],
};

/** Creature positions around a table centre at time `t` seconds; each entry is drawn with `drawCritter`. */
/** `thread`, when set, is the y where a hanging creature's silk starts (window only). */
export type CritterPose = { kind: Critter; x: number; y: number; angle: number; frame: number; alpha: number; scale: number; thread?: number };
const loopPath = (t: number, period: number, rx: number, ry: number, cx = 0, cy = 0, phase = 0) => {
  const a = TAU * (t / period + phase); return { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, angle: a + Math.PI / 2 };
};
export function floorCritters(vice: Vice, t: number): CritterPose[] {
  const list: CritterPose[] = []; const step = (rate: number) => Math.floor(t * rate) % 2;
  if (vice === 'gluttony') {
    for (let n = 0; n < 3; n++) {
      // Cockroaches scurry between the food with short stops.
      const wobble = Math.sin(t * 3 + n) * 6, p = loopPath(t, 9 + n * 2, 34 + n * 10, 14 + n * 4, n === 1 ? 110 : -118, n === 2 ? 34 : -14, n * .3);
      const moving = Math.sin(t * 1.3 + n * 2) > -.4;
      list.push({ kind: 'roach', x: p.x + wobble * .3, y: p.y + wobble * .2, angle: p.angle, frame: moving ? step(14) : 0, alpha: 1, scale: 1 });
    }
    for (let n = 0; n < 6; n++) {
      // An ant trail runs from the doughnut to the table leg and back.
      const u = ((t * .08 + n / 6) % 1), back = u > .5, k = back ? (1 - u) * 2 : u * 2;
      list.push({ kind: 'ant', x: 30 - 98 * k, y: 52 - 18 * k + (back ? 3 : -3), angle: Math.atan2(-18, -98) + (back ? Math.PI : 0), frame: step(10), alpha: 1, scale: 1 });
    }
  } else if (vice === 'lust') {
    for (let n = 0; n < 2; n++) {
      const a = t * .9 + n * Math.PI, x = -128 + Math.sin(a) * 26, y = -52 + Math.sin(a * 2) * 12 - n * 6;
      list.push({ kind: 'moth', x, y, angle: Math.cos(a) * .4, frame: step(12), alpha: 1, scale: 1 });
    }
    for (let n = 0; n < 4; n++) {
      const u = (t * .3 + n / 4) % 1;
      list.push({ kind: 'heart', x: -124 + Math.sin(u * 9 + n) * 6, y: -44 - u * 46, angle: 0, frame: n % 2, alpha: 1 - u, scale: .7 + u * .5 });
    }
  } else if (vice === 'sloth') {
    // The snail needs about a minute to cross the rug.
    const u = (t / 70) % 1, x = -126 + 252 * u;
    list.push({ kind: 'snail', x, y: 64 + Math.sin(u * 7) * 3, angle: 0, frame: step(1.2), alpha: 1, scale: 1 });
    for (let n = 0; n < 3; n++) {
      const a = t * (3.4 + n) + n * 2;
      list.push({ kind: 'fly', x: 108 + Math.cos(a) * (10 + n * 3) + Math.sin(a * 3.1) * 3, y: 20 + Math.sin(a * 1.3) * 7 - n * 3, angle: a, frame: step(30), alpha: 1, scale: 1 });
    }
  } else {
    // The rat dashes under the table, pauses, then runs back.
    const u = (t / 7) % 1, run = u < .2 ? u / .2 : u < .5 ? 1 : u < .7 ? 1 - (u - .5) / .2 : 0, back = u >= .5;
    list.push({ kind: 'rat', x: -150 + 300 * run, y: 70, angle: back ? Math.PI : 0, frame: (u < .2 || (u >= .5 && u < .7)) ? step(14) : 0, alpha: 1, scale: 1 });
    for (let n = 0; n < 5; n++) {
      const v = (t * .5 + n / 5) % 1;
      list.push({ kind: 'ember', x: 28 + Math.sin(v * 8 + n * 2) * 6, y: 46 - v * 34, angle: 0, frame: n % 2, alpha: 1 - v, scale: 1 - v * .5 });
    }
  }
  if (vice === 'gluttony') for (let n = 0; n < 3; n++) {
    // Flies circle the pizza box.
    const a = t * (3 + n * .7) + n * 2;
    list.push({ kind: 'fly', x: -136 + Math.cos(a) * (9 + n * 3), y: -26 + Math.sin(a * 1.4) * 5 - n * 2, angle: a, frame: step(30), alpha: 1, scale: 1 });
  }
  if (vice === 'lust') for (let n = 0; n < 5; n++) {
    // Rose petals drift slowly across the floor in front of the table.
    const u = (t * .035 + n / 5) % 1;
    list.push({ kind: 'petal', x: -110 + 220 * u, y: 46 + Math.sin(u * 9 + n) * 8 + n * 3, angle: t * .6 + n, frame: n % 2, alpha: Math.sin(Math.PI * u), scale: 1 });
  }
  return list;
}

/** Window band layout: prop index, horizontal fraction of the band, size and a small tilt in degrees. */
export const BAND_PROPS: Record<Vice, { prop: number; fx: number; size: number; angle: number }[]> = {
  gluttony: [{ prop: 4, fx: .1, size: 46, angle: 0 }, { prop: 1, fx: .25, size: 30, angle: 4 }, { prop: 5, fx: .74, size: 34, angle: 0 }, { prop: 6, fx: .9, size: 28, angle: -4 }],
  lust: [{ prop: 2, fx: .1, size: 48, angle: 0 }, { prop: 4, fx: .25, size: 34, angle: 0 }, { prop: 3, fx: .75, size: 30, angle: -4 }, { prop: 6, fx: .9, size: 32, angle: 0 }],
  sloth: [{ prop: 1, fx: .1, size: 44, angle: 0 }, { prop: 4, fx: .25, size: 32, angle: 0 }, { prop: 3, fx: .75, size: 30, angle: 0 }, { prop: 5, fx: .9, size: 38, angle: 0 }],
  wrath: [{ prop: 1, fx: .1, size: 52, angle: -4 }, { prop: 5, fx: .25, size: 40, angle: 0 }, { prop: 3, fx: .75, size: 30, angle: 0 }, { prop: 4, fx: .9, size: 40, angle: 0 }],
};
/**
 * The window felt is an element with fully rounded top corners, so its rail is half an ellipse: high in the
 * middle and lower towards the sides. `rail` gives the top of the rail and its slope at `x`.
 */
export type Rail = { width: number; top: number; height: number };
export function railAt(rail: Rail, x: number) {
  const rx = rail.width / 2, ry = rail.height / 2, u = Math.max(-.999, Math.min(.999, (x - rx) / rx)), root = Math.sqrt(1 - u * u);
  return { y: rail.top + ry * (1 - root), slope: Math.atan((ry / rx) * u / root) };
}
/** Creatures on the window rail, in band pixels. Walkers follow the rail, fliers hover above it. */
export function bandCritters(vice: Vice, t: number, rail: Rail): CritterPose[] {
  const list: CritterPose[] = []; const step = (rate: number) => Math.floor(t * rate) % 2, w = rail.width;
  const walk = (kind: Critter, x: number, back: boolean, lift: number, scale: number, frame: number) => {
    const r = railAt(rail, x); list.push({ kind, x, y: r.y + lift, angle: r.slope + (back ? Math.PI : 0), frame, alpha: 1, scale });
  };
  if (vice === 'gluttony') {
    for (let n = 0; n < 2; n++) {
      const run = t * (.05 + n * .02) + n * .5, u = run % 1, back = Math.floor(run % 2) === 1;
      walk('roach', back ? w * (1 - u) : w * u, back, 4 + n * 2, 1.3, step(14));
    }
    for (let n = 0; n < 5; n++) { const u = (t * .04 + n * .035) % 1; walk('ant', w * .25 - u * w * .2, true, 3, 1.2, step(10)); }
  } else if (vice === 'lust') {
    const base = railAt(rail, w * .1).y;
    for (let n = 0; n < 2; n++) { const a = t * .9 + n * Math.PI; list.push({ kind: 'moth', x: w * .1 + Math.sin(a) * 30, y: base - 44 + Math.sin(a * 2) * 10, angle: Math.cos(a) * .4, frame: step(12), alpha: 1, scale: 1.3 }); }
    for (let n = 0; n < 3; n++) { const u = (t * .3 + n / 3) % 1; list.push({ kind: 'heart', x: w * .1 + Math.sin(u * 9 + n) * 6, y: base - 40 - u * 46, angle: 0, frame: n % 2, alpha: 1 - u, scale: .9 + u * .6 }); }
  } else if (vice === 'sloth') {
    walk('snail', w * (.15 + .7 * ((t / 90) % 1)), false, 3, 1.4, step(1.2));
    const base = railAt(rail, w * .9).y;
    for (let n = 0; n < 3; n++) { const a = t * (3.4 + n) + n * 2; list.push({ kind: 'fly', x: w * .9 + Math.cos(a) * (12 + n * 4) + Math.sin(a * 3.1) * 3, y: base - 40 + Math.sin(a * 1.3) * 8, angle: a, frame: step(30), alpha: 1, scale: 1.3 }); }
  } else {
    const u = (t / 7) % 1, run = u < .2 ? u / .2 : u < .5 ? 1 : u < .7 ? 1 - (u - .5) / .2 : 0, back = u >= .5;
    walk('rat', w * (.04 + .92 * run), back, 4, 1.3, (u < .2 || (u >= .5 && u < .7)) ? step(14) : 0);
    const base = railAt(rail, w * .25).y;
    for (let n = 0; n < 4; n++) { const v = (t * .5 + n / 4) % 1; list.push({ kind: 'ember', x: w * .25 + Math.sin(v * 8 + n * 2) * 6, y: base - 2 - v * 30, angle: 0, frame: n % 2, alpha: 1 - v, scale: 1.2 - v * .5 }); }
  }
  if (vice === 'gluttony') { const base = railAt(rail, w * .1).y; for (let n = 0; n < 3; n++) { const a = t * (3 + n * .7) + n * 2; list.push({ kind: 'fly', x: w * .1 + Math.cos(a) * (12 + n * 4), y: base - 30 + Math.sin(a * 1.4) * 6 - n * 3, angle: a, frame: step(30), alpha: 1, scale: 1.3 }); } }
  if (vice === 'lust') for (let n = 0; n < 6; n++) {
    // Petals fall from above and fade as they reach the rail.
    const u = (t * .09 + n / 6) % 1, x = w * (.06 + n * .17) + Math.sin(t * .8 + n * 2) * 14, floor = railAt(rail, x).y + 2;
    list.push({ kind: 'petal', x, y: floor * u, angle: t * 1.6 + n, frame: Math.floor(t * 3 + n) % 2, alpha: Math.min(1, (1 - u) * 4, u * 6), scale: 1.4 });
  }
  if (vice === 'sloth') {
    // A spider lowers itself on a thread from the ceiling, waits, and climbs back up.
    const u = (t / 16) % 1, drop = u < .3 ? u / .3 : u < .7 ? 1 : 1 - (u - .7) / .3, x = w * .66;
    list.push({ kind: 'spider', x, y: 6 + drop * 46 + Math.sin(t * 1.3) * 1.5, angle: 0, frame: drop === 1 ? step(2) : step(8), alpha: 1, scale: 1.4, thread: 0 });
  }
  return list;
}

/** Paints the window band decoration: props stand on the rail with a contact shadow, creatures move along it. */
export function drawBandDecor(c: CanvasRenderingContext2D, vice: Vice, t: number, rail: Rail, reduced: boolean) {
  for (const item of BAND_PROPS[vice]) {
    const image = propImage(vice, item.prop); if (!image) continue;
    const x = rail.width * item.fx, r = railAt(rail, x), base = r.y + 7;
    const scale = item.size / Math.max(image.width, image.height), iw = image.width * scale, ih = image.height * scale;
    c.save(); c.translate(x, base); c.rotate(r.slope);
    c.beginPath(); c.ellipse(0, 0, iw * .42, 3, 0, 0, Math.PI * 2); c.fillStyle = 'rgba(20, 14, 24, .35)'; c.fill();
    c.rotate(item.angle * Math.PI / 180); c.drawImage(image, -iw / 2, -ih + 1, iw, ih); c.restore();
  }
  if (reduced) return;
  for (const p of bandCritters(vice, t, rail)) {
    if (p.thread !== undefined) { c.save(); c.strokeStyle = 'rgba(235, 235, 245, .55)'; c.lineWidth = .7; c.beginPath(); c.moveTo(p.x, p.thread); c.lineTo(p.x, p.y - 4); c.stroke(); c.restore(); }
    c.save(); c.globalAlpha = p.alpha; c.translate(p.x, p.y); c.rotate(p.angle); c.scale(p.scale, p.scale); drawCritter(c, p.kind, p.frame); c.restore();
  }
}
