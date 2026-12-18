import { skinAssetUrl, skinManifestUrl, skinMountUrl } from '../shared/skinAssetUrl';
import type { Facing } from '../shared/movement';
import { alignSkinWalkingPoses, type SkinPoseAlignment } from './skinPoseAlignment';
import { bodyClip, BODY_SHEET, GAIT_MOTION, MOUNT_SHEET, mountClip, skinManifest, type SkinGait, type SkinLocomotion, type SkinManifest } from '../shared/skinFormat';
import { cellAlpha, frontStepPlan, HEM_SWING, measureStandingLegs, STEP_LIFT, type Footprint, type StandingLegs, type StepPlan } from './skinStepMotion';

const sheets = new Map<string, HTMLImageElement>();
const alignments = new Map<string, SkinPoseAlignment[]>();
const drinkers = new Map<string, (SipAnchors | null)[]>();
const legs = new Map<string, (StandingLegs | null)[]>();
const frontSteps = new Map<string, StepPlan[]>();
const requests = new Map<string, Promise<HTMLImageElement>>();
/** Ride, drive and hover sheets of the loaded outfits; a walking outfit has none. */
const mounts = new Map<string, { locomotion: SkinLocomotion; image: HTMLImageElement }>();
/** Gait of each loaded outfit from its manifest; an outfit without one walks normally. */
const gaits = new Map<string, SkinGait>();
/** The manifest is read beside the body sheet; a slow or failed answer never holds the outfit back. */
function loadManifest(id: string): Promise<SkinManifest | null> {
  const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), 4000));
  const request = fetch(skinManifestUrl(id), { credentials: 'same-origin' })
    .then(async response => response.ok ? skinManifest(await response.json()) : null).catch(() => null);
  return Promise.race([request, timeout]);
}
export function loadSkinSheet(id: string) {
  if (sheets.has(id)) return Promise.resolve(sheets.get(id)!);
  const pending = requests.get(id); if (pending) return pending;
  const manifest = loadManifest(id);
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image(); img.decoding = 'async';
    img.onload = () => void manifest.then(found => {
      if (found?.gait) gaits.set(id, found.gait); else gaits.delete(id);
      if (img.naturalWidth !== 1024 || img.naturalHeight !== 1536) { reject(new Error('Invalid skin atlas')); return; }
      try {
        const thumbnail = document.createElement('canvas'); thumbnail.width = 128; thumbnail.height = 192;
        const context = thumbnail.getContext('2d', { willReadFrequently: true })!;
        context.drawImage(img, 0, 0, 128, 192);
        const pixels = context.getImageData(0, 0, 128, 192).data;
        const aligned = alignSkinWalkingPoses(pixels);
        alignments.set(id, aligned);
        drinkers.set(id, [0, 1, 2, 3].flatMap(row => [0, 3].map(pose => sipAnchors(pixels, row, pose))));
        const measured = measureSheet(img, aligned); legs.set(id, measured.legs); frontSteps.set(id, measured.steps);
      } catch (error) { reject(error); return; }
      sheets.set(id, img);
      if (sheets.size > 48) { const oldest = sheets.keys().next().value!; sheets.delete(oldest); alignments.delete(oldest); drinkers.delete(oldest); legs.delete(oldest); frontSteps.delete(oldest); mounts.delete(oldest); gaits.delete(oldest); }
      window.dispatchEvent(new CustomEvent('royal-skin-loaded', { detail: id })); resolve(img);
      if (found && found.locomotion !== 'walk') void loadMountSheet(id, found.locomotion);
    });
    img.onerror = () => reject(new Error('Skin artwork unavailable'));
    img.src = skinAssetUrl(id);
  }).finally(() => requests.delete(id));
  requests.set(id, promise); return promise;
}
export function hasSkinSheet(id: string) { return sheets.has(id); }

/** The outfit's gait from its manifest, or the normal walk. */
export function skinGait(id: string): SkinGait { return gaits.get(id) ?? 'normal'; }
/** Steps per distance of the outfit's gait; the hall and the fitting room keep the same speed. */
export function skinCadence(id: string) { return GAIT_MOTION[skinGait(id)].cadence; }

/**
 * The travelling sheet arrives after the body sheet, so an outfit first walks and then mounts.
 * Without it (an old outfit, a failed request) the outfit simply keeps walking.
 */
async function loadMountSheet(id: string, locomotion: SkinLocomotion) {
  try {
    const image = new Image(); image.decoding = 'async'; image.src = skinMountUrl(id);
    await image.decode();
    if (image.naturalWidth !== MOUNT_SHEET.width || image.naturalHeight !== MOUNT_SHEET.height || !sheets.has(id)) return;
    mounts.set(id, { locomotion, image });
    window.dispatchEvent(new CustomEvent('royal-skin-mount-loaded', { detail: id }));
  } catch { /* The outfit keeps walking. */ }
}
/** The outfit's travel option once its sheet is drawn, otherwise walking. */
export function skinLocomotion(id: string): SkinLocomotion { return mounts.get(id)?.locomotion ?? 'walk'; }

/**
 * A travelling frame in a 64 by 64 cell: twice as wide and a third taller than a 32 by 48 body
 * cell at the same scale. Feet, hooves or wheels end 2 points above the bottom, like a body frame.
 */
export function drawGeneratedMount(c: CanvasRenderingContext2D, id: string, facing: Facing, frame: number) {
  const mount = mounts.get(id); if (!mount) return false;
  const row = ['down', 'left', 'right', 'up'].indexOf(facing), clip = mountClip(mount.locomotion, frame);
  const w = MOUNT_SHEET.cellWidth / 8, h = MOUNT_SHEET.cellHeight / 8;
  c.save(); c.beginPath(); c.rect(0, 0, w, h); c.clip();
  c.translate(w / 2, h - 2 + clip.bounce); c.rotate(clip.sway);
  c.drawImage(mount.image, clip.pose * MOUNT_SHEET.cellWidth, row * MOUNT_SHEET.cellHeight, MOUNT_SHEET.cellWidth, MOUNT_SHEET.cellHeight, -w / 2, -(h - 2), w, h);
  c.restore();
  return true;
}

function drawAlignedPose(c: CanvasRenderingContext2D, image: HTMLImageElement, row: number, alignment: SkinPoseAlignment) {
  c.translate(alignment.x - (alignment.mirrored ? alignment.scale : 0), alignment.y);
  c.scale(alignment.mirrored ? -alignment.scale : alignment.scale, alignment.scale);
  c.drawImage(image, alignment.pose * 256, row * 384, 256, 384, -16, -47 / alignment.scale, 32, 48);
}

/** Measure the same aligned steps the player sees, including any flipped pose, once per sheet. */
function measureSheet(img: HTMLImageElement, aligned: SkinPoseAlignment[]) {
  const w = BODY_SHEET.cellWidth / 2, h = BODY_SHEET.cellHeight / 2;
  const canvas = document.createElement('canvas'); canvas.width = w * 3; canvas.height = h * 4;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(img, 0, 0, BODY_SHEET.cellWidth, BODY_SHEET.height, 0, 0, w, h * 4);
  for (const row of [0, 3]) for (const pose of [1, 2]) {
    context.save();
    context.translate(pose * w, row * h);
    context.beginPath(); context.rect(0, 0, w, h); context.clip();
    context.scale(w / 32, h / 48); context.translate(16, 47);
    drawAlignedPose(context, img, row, aligned[row * 4 + pose]);
    context.restore();
  }
  const pixels = context.getImageData(0, 0, w * 3, h * 4).data;
  return { legs: [0, 1, 2, 3].map(row => measureStandingLegs(cellAlpha(pixels, w * 3, 0, row * h), w, h)),
    steps: [0, 1, 2, 3].map((row): StepPlan => row === 1 || row === 2 ? 'drawn' : frontStepPlan(pixels, row, w, h)) };
}

/** Native drawing coordinates match the existing 32 by 48 character atlas. */
export function drawGeneratedSkin(c: CanvasRenderingContext2D, id: string, facing: Facing, frame: number, seated = false, sip = -1, liquid = DEFAULT_LIQUID) {
  const image = sheets.get(id); if (!image) return false;
  const row = ['down', 'left', 'right', 'up'].indexOf(facing);
  // A step that could not be aligned, or front and back feet that spread or cross, step in code.
  const aligned = alignments.get(id);
  const plan = frontSteps.get(id)?.[row];
  const drawnStepUsable = plan !== 'procedural' && (!aligned || [1, 2].every(pose => aligned[row * 4 + pose]?.pose === pose));
  // A sip keeps the plain pose so the drawn arm meets the cup.
  const clip = bodyClip(facing, frame, seated, drawnStepUsable, sip >= 0 ? 'normal' : skinGait(id));
  const measured = clip.step === 'procedural' ? legs.get(id)?.[row] ?? null : null;
  // Without measurable legs the figure still rises and rocks: walking is never a still frame.
  const rock = clip.step === 'procedural' && !measured;
  const lift = Math.max(clip.lift.left, clip.lift.right);
  const bounce = clip.bounce + (rock ? -lift * .9 : measured && !measured.parted ? -lift * .6 : 0);
  const sway = clip.sway + (rock ? (clip.lift.right - clip.lift.left) * .045 : 0);
  c.save(); c.beginPath(); c.rect(0, -8, 32, 48); c.clip();
  c.translate(16, 39 + bounce); c.rotate(sway);
  // A crouching gait presses the figure down from its feet.
  if (clip.crouch) c.scale(1, 1 - clip.crouch);
  const alignment = clip.step === 'drawn' ? aligned?.[row * 4 + clip.pose] : undefined;
  if (alignment && clip.pose === 2 && typeof plan === 'object') {
    const seam = plan.seam * 48 - 47;
    c.save(); c.beginPath(); c.rect(-16, -47, 32, seam + 47 + .2); c.clip();
    drawAlignedPose(c, image, row, alignment);
    c.restore(); c.beginPath(); c.rect(-16, seam, 32, 1 - seam); c.clip();
    c.translate(2 * (plan.axis * 32 - 16), 0); c.scale(-1, 1);
    drawAlignedPose(c, image, row, alignment);
  } else if (alignment) drawAlignedPose(c, image, row, alignment);
  else if (measured) drawSteppingFigure(c, image, row, measured, clip.lift.left, clip.lift.right);
  else c.drawImage(image, clip.pose * 256, row * 384, 256, 384, -16, -47, 32, 48);
  c.restore();
  if (sip >= 0 && facing !== 'up') drawSipArm(c, drinkers.get(id)?.[row * 2 + (seated ? 1 : 0)] ?? null, facing, sip, liquid);
  return true;
}

/**
 * The standing figure with its leg area redrawn: parted legs lift in turn from the hips,
 * a skirt or robe swings its hem. The pieces overlap at the hips so no seam shows.
 */
function drawSteppingFigure(c: CanvasRenderingContext2D, image: HTMLImageElement, row: number, l: StandingLegs, liftLeft: number, liftRight: number) {
  const SW = BODY_SHEET.cellWidth, SH = BODY_SHEET.cellHeight, sy = row * SH;
  const X = (f: number) => -16 + 32 * f, Y = (f: number) => -47 + 48 * f;
  const overlap = .6 / 48;
  // Upper body: everything outside the leg rectangle.
  c.save(); c.beginPath(); c.rect(-16, -47, 32, 48);
  c.rect(X(l.left), Y(l.top + overlap), X(l.right) - X(l.left), Y(l.bottom) - Y(l.top + overlap) + 1);
  c.clip('evenodd'); c.drawImage(image, 0, sy, SW, SH, -16, -47, 32, 48); c.restore();
  const piece = (from: number, to: number, lift: number, skew = 0) => {
    const sx = SW * from, sw = SW * (to - from), top = sy + SH * l.top, sh = SH * (l.bottom - l.top);
    const dx = X(from), dy = Y(l.top), dw = X(to) - X(from), dh = Y(l.bottom) - Y(l.top);
    c.save();
    if (skew) c.transform(1, 0, skew / dh, 1, -skew / dh * dy, 0);
    c.drawImage(image, sx, top, sw, sh, dx, dy, dw, dh - lift);
    c.restore();
  };
  if (l.feet && (row === 0 || row === 3)) {
    const leg = (foot: Footprint, from: number, to: number, lift: number) => {
      if (!lift || foot.width * 32 < 1.5) return piece(from, to, lift * STEP_LIFT);
      const shin = (l.bottom - l.top) * 48;
      const rise = lift * Math.min(STEP_LIFT, shin * .35);
      const length = Math.min(5.2, foot.width * 32 * .86, shin * .8) * lift;
      // The shin ends behind the sole, which turns towards the viewer as the foot rolls.
      piece(from, to, rise + length * .6);
      drawSole(c, image, row, foot, l.bottom, rise, length);
    };
    leg(l.feet[0], l.left, l.split, liftLeft);
    leg(l.feet[1], l.split, l.right, liftRight);
  } else if (l.parted) {
    piece(l.left, l.split, liftLeft * STEP_LIFT);
    piece(l.split, l.right, liftRight * STEP_LIFT);
  } else piece(l.left, l.right, 0, (liftRight - liftLeft) * HEM_SWING);
}

/** Project the rounded toe and narrower heel in opposite directions for the two views.
 * The standing boot supplies its own colour. At contact the original shoe is fully visible. */
function drawSole(c: CanvasRenderingContext2D, image: HTMLImageElement, row: number, foot: Footprint,
  bottom: number, rise: number, length: number) {
  const width = 32 * foot.width, middle = foot.left + foot.width / 2;
  const sw = BODY_SHEET.cellWidth, sh = BODY_SHEET.cellHeight;
  const surface = (y: number, height: number) => c.drawImage(image,
    (middle - foot.width * .22) * sw, (row + bottom) * sh - 9, foot.width * sw * .44, 5,
    -width / 2, y, width, height);
  c.save();
  c.translate(32 * middle - 16, bottom * 48 - 47 - rise - length / 2);
  // The toe cap (or heel counter from behind) remains visible above the turning sole.
  const cap = Math.min(1, width * .23);
  c.save();
  c.beginPath(); c.ellipse(0, -length * .24, width * .48, length * .26 + cap, 0, 0, Math.PI * 2);
  c.clip(); surface(-length / 2 - cap, length * .52 + cap);
  c.restore();
  if (row === 3) c.scale(1, -1);
  c.beginPath();
  c.moveTo(0, -length / 2);
  c.bezierCurveTo(width * .53, -length / 2, width * .49, -length * .2, width * .43, length * .14);
  c.bezierCurveTo(width * .4, length * .46, width * .31, length / 2, 0, length / 2);
  c.bezierCurveTo(-width * .31, length / 2, -width * .4, length * .46, -width * .43, length * .14);
  c.bezierCurveTo(-width * .49, -length * .2, -width * .53, -length / 2, 0, -length / 2);
  c.closePath();
  c.save(); c.clip();
  surface(-length / 2, length);
  c.fillStyle = 'rgba(24,16,20,.36)'; c.fill();
  c.fillStyle = 'rgba(255,255,255,.1)'; c.fillRect(-width / 2, -length / 2, width, length * .64);
  c.fillStyle = 'rgba(0,0,0,.52)'; c.fillRect(-width / 2, length * .14, width, .22);
  c.restore();
  c.strokeStyle = 'rgba(12,9,12,.8)'; c.lineWidth = .23; c.stroke();
  c.restore();
}

const DEFAULT_LIQUID = '#e7a632';
type SipAnchors = { mouth: { x: number; y: number }; shoulder: { x: number; y: number }; rest: { x: number; y: number }; sleeve: string; skin: string };

/** Find the mouth, drinking shoulder and resting hand of one prepared pose from its silhouette. */
function sipAnchors(pixels: Uint8ClampedArray, row: number, pose: number): SipAnchors | null {
  const alpha = (x: number, y: number) => pixels[((row * 48 + y) * 128 + pose * 32 + x) * 4 + 3];
  const extent = (y: number) => {
    const line = Math.max(0, Math.min(47, Math.round(y)));
    let left = -1, right = -1;
    for (let x = 0; x < 32; x++) if (alpha(x, line) > 60) { if (left < 0) left = x; right = x; }
    return left < 0 ? null : { left, right, center: (left + right) / 2 };
  };
  let top = -1, bottom = -1;
  for (let y = 0; y < 48; y++) if (extent(y)) { if (top < 0) top = y; bottom = y; }
  if (top < 0) return null;
  // The theme draws a large round head over a tiny body: the chin is where the widest head
  // row narrows again. Seated and standing poses are measured on their own silhouettes.
  const height = bottom - top;
  let widest = top, width = 0;
  for (let y = top; y <= top + height * .55; y++) { const e = extent(y); if (e && e.right - e.left > width) { width = e.right - e.left; widest = y; } }
  let chin = top + height * .47;
  for (let y = widest + 1; y <= top + height * .66; y++) { const e = extent(y); if (!e || e.right - e.left < width * .78) { chin = y; break; } }
  chin = Math.max(top + height * .3, Math.min(top + height * .62, chin));
  const mouthY = chin - (chin - top) * .2, shoulderY = chin + 2, restY = chin + (bottom - chin) * .45;
  const face = extent(mouthY), chest = extent(shoulderY + 2);
  if (!face || !chest) return null;
  const sign = row === 1 ? -1 : 1, front = row === 0;
  const mouth = front ? { x: face.center + 1.6, y: mouthY } : { x: (sign > 0 ? face.right : face.left) - sign * 1.4, y: mouthY };
  const shoulder = front ? { x: chest.right - 3, y: shoulderY } : { x: chest.center + sign * .8, y: shoulderY };
  const rest = front ? { x: chest.right - .6, y: restY } : { x: shoulder.x + sign * 1.6, y: restY };
  const color = (x: number, y: number, fallback: string) => {
    const px = Math.max(0, Math.min(31, Math.round(x))), py = Math.max(0, Math.min(47, Math.round(y)));
    const at = ((row * 48 + py) * 128 + pose * 32 + px) * 4;
    if (pixels[at + 3] < 160) return fallback;
    return '#' + [0, 1, 2].map(i => pixels[at + i].toString(16).padStart(2, '0')).join('');
  };
  const skinGuess = color(front ? face.center : mouth.x - sign * 1.5, mouthY - 1.5, '#e9b48f');
  const [r, g, b] = [1, 3, 5].map(i => Number.parseInt(skinGuess.slice(i, i + 2), 16));
  // Hair, masks or helmets over the face fall back to a neutral skin tone for the hand.
  const skin = r > 110 && r >= g && g >= b - 12 && r - b > 18 ? skinGuess : '#e9b48f';
  const sleeve = color(shoulder.x, shoulderY + 3, '#6d5a7a');
  const y = (point: { x: number; y: number }) => ({ x: point.x, y: point.y - 8 });
  return { mouth: y(mouth), shoulder: y(shoulder), rest: y(rest), sleeve, skin };
}

function shadeColor(hex: string, amount: number) {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (shift: number) => Math.max(0, Math.min(255, (value >> shift & 255) + amount));
  return '#' + [16, 8, 0].map(shift => channel(shift).toString(16).padStart(2, '0')).join('');
}

/** A bent arm carries the cup from the hip to the mouth and back over the intact body artwork. */
function drawSipArm(c: CanvasRenderingContext2D, anchors: SipAnchors | null, facing: Facing, sip: number, liquid: string) {
  const sign = facing === 'left' ? -1 : 1;
  const a = anchors ?? {
    mouth: { x: facing === 'down' ? 17.6 : 16 + sign * 6.5, y: 2 }, shoulder: { x: facing === 'down' ? 21.5 : 16 + sign, y: 6 },
    rest: { x: facing === 'down' ? 23 : 16 + sign * 2.6, y: 19 }, sleeve: '#6d5a7a', skin: '#e9b48f',
  };
  const lift = [0, .4, 1, 1, .4, 0][sip % 6];
  const ease = lift * lift * (3 - 2 * lift);
  // The rim reaches the lips: the cup sits just under and in front of the mouth when raised.
  const cupTop = facing === 'down' ? { x: a.mouth.x + .6, y: a.mouth.y + 1.2 } : { x: a.mouth.x + sign * .4, y: a.mouth.y + .2 };
  const hand = { x: a.rest.x + (cupTop.x - a.rest.x) * ease, y: a.rest.y + (cupTop.y + 3.2 - a.rest.y) * ease };
  const elbow = { x: a.shoulder.x + (facing === 'down' ? 1.6 : sign * (1.2 - ease * 2.2)), y: a.shoulder.y + (a.rest.y - a.shoulder.y) * (.62 - ease * .08) };
  const ink = '#2f2430';
  const limb = (from: { x: number; y: number }, to: { x: number; y: number }, width: number, color: string) => {
    c.beginPath(); c.moveTo(from.x, from.y); c.lineTo(to.x, to.y);
    c.lineCap = 'round'; c.strokeStyle = ink; c.lineWidth = width + .7; c.stroke();
    c.strokeStyle = color; c.lineWidth = width; c.stroke();
  };
  c.save();
  // Between sips the drawn arm already hangs at the side: only the cup rests in that hand.
  if (ease > .05) {
    limb(a.shoulder, elbow, 2.5, a.sleeve);
    limb(elbow, { x: hand.x - sign * .3, y: hand.y + .4 }, 2.1, shadeColor(a.sleeve, 10));
  }
  // Cup: glass, the drink's own colour, a light rim, tipped toward the mouth at the top of the sip.
  c.translate(hand.x, hand.y); c.rotate(ease * (facing === 'down' ? -.35 : -sign * .55));
  c.lineWidth = .45; c.strokeStyle = '#3c2f2a';
  c.beginPath(); c.moveTo(-1.9, -3.4); c.lineTo(1.9, -3.4); c.lineTo(1.5, 1.4); c.lineTo(-1.5, 1.4); c.closePath();
  c.fillStyle = 'rgba(240,236,226,.92)'; c.fill(); c.stroke();
  c.beginPath(); c.moveTo(-1.75, -1.9); c.lineTo(1.75, -1.9); c.lineTo(1.45, 1.1); c.lineTo(-1.45, 1.1); c.closePath();
  c.fillStyle = liquid; c.fill();
  c.fillStyle = 'rgba(255,255,255,.55)'; c.fillRect(-1.2, -1.6, .6, 2.2);
  c.beginPath(); c.ellipse(0, -3.4, 1.9, .5, 0, 0, Math.PI * 2); c.fillStyle = '#fbf6e8'; c.fill(); c.stroke();
  // Fingers wrap the near side of the cup.
  c.beginPath(); c.ellipse(facing === 'down' ? 1.5 : -sign * 1.5, -.6, 1.15, 1.5, 0, 0, Math.PI * 2); c.fillStyle = a.skin; c.fill();
  c.strokeStyle = ink; c.lineWidth = .4; c.stroke();
  c.restore();
}
