/**
 * Procedural steps for a generated standing figure, the fallback when a row's drawn walking poses
 * cannot be used (image models sometimes cross or splay front and back legs): the leg area is
 * measured once per sheet and each leg is lifted in turn while walking.
 *
 * Every value is a fraction of the measured cell, so the result applies at any resolution.
 */
export type StandingLegs = {
  /** Top of the leg area (the hips) and the bottom of the feet. */
  top: number; bottom: number;
  /** Horizontal extent of the legs, and the line between them. */
  left: number; right: number; split: number;
  /** True when a transparent gap separates the legs; false for skirts, robes and coats. */
  parted: boolean;
  feet?: [Footprint, Footprint];
};
export type Footprint = { left: number; width: number };

const OPAQUE = 64;

/** Measure the legs of one standing pose. `alpha(x, y)` reads the cell's alpha channel. */
export function measureStandingLegs(alpha: (x: number, y: number) => number, width: number, height: number): StandingLegs | null {
  let left = width, right = -1, top = height, bottom = -1, count = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha(x, y) >= OPAQUE) {
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); count++;
  }
  const figure = bottom - top + 1;
  if (count < 40 || figure < height * .2) return null;
  // The feet set the horizontal extent of the legs, so hands hanging beside them stay still.
  const feetRows = Math.max(2, Math.round(figure * .03));
  let legLeft = width, legRight = -1;
  for (let y = bottom - feetRows + 1; y <= bottom; y++) for (let x = left; x <= right; x++) if (alpha(x, y) >= OPAQUE) {
    legLeft = Math.min(legLeft, x); legRight = Math.max(legRight, x);
  }
  if (legRight - legLeft < 2) return null;
  // Give even short boots enough of the shin to lift without flattening the shoe.
  const highest = Math.round(bottom - figure * .3), lowest = Math.round(bottom - figure * .12);
  // A gap row has transparent pixels between opaque ones inside the leg extent.
  const gaps = (y: number) => {
    let first = -1, last = -1;
    for (let x = legLeft; x <= legRight; x++) if (alpha(x, y) >= OPAQUE) { if (first < 0) first = x; last = x; }
    const result: number[] = [];
    for (let x = first + 1; x < last; x++) if (alpha(x, y) < OPAQUE) result.push(x);
    return result;
  };
  const samples: number[] = [];
  for (let y = bottom; y >= Math.round(bottom - figure * .12); y--) samples.push(...gaps(y));
  const centre = (legLeft + legRight) / 2;
  const near = samples.filter(x => Math.abs(x - centre) <= (legRight - legLeft) * .3).sort((a, b) => a - b);
  const footprint = (start: number, end: number): Footprint => {
    let lo = end + 1, hi = start - 1;
    for (let y = bottom - feetRows + 1; y <= bottom; y++) for (let x = start; x <= end; x++) {
      if (alpha(x, y) >= OPAQUE) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
    }
    return { left: lo / width, width: Math.max(0, hi - lo + 1) / width };
  };
  const fraction = (legTop: number, split: number, parted: boolean): StandingLegs => {
    const legs: StandingLegs = {
      top: legTop / height, bottom: (bottom + 1) / height,
      left: Math.max(0, legLeft - 1) / width, right: Math.min(width, legRight + 2) / width,
      split: (split + .5) / width, parted,
    };
    if (parted) {
      const a = footprint(legLeft, split), b = footprint(split + 1, legRight);
      const size = Math.max(a.width, b.width), gap = b.left - a.left - a.width;
      // Widely spaced wheels, very wide tyres and a cane beside a boot are not a pair of feet.
      if (size > 0 && gap <= size * 1.25 && size * width <= 2 * (bottom + 1 - legTop)
        && Math.min(a.width, b.width) >= size * .45) legs.feet = [a, b];
    }
    return legs;
  };
  if (near.length) {
    const split = near[Math.floor(near.length / 2)];
    const open = (y: number) => gaps(y).some(x => Math.abs(x - split) <= 1);
    // The longest gap between the legs, tolerating one closed row. Touching shoes can close it.
    let best = { length: 0, top: -1 }, length = 0, runTop = -1, misses = 0;
    for (let y = bottom; y >= highest; y--) {
      if (open(y)) { if (!length) misses = 0; length += 1 + misses; misses = 0; runTop = y; }
      else if (length && ++misses > 1) { length = 0; misses = 0; }
      if (length > best.length) best = { length, top: runTop };
    }
    // On touching trouser legs the only separation can be a small notch between the soles.
    const soleNotch = open(bottom) && Math.abs(split - centre) <= (legRight - legLeft) * .08;
    if (soleNotch || best.length >= Math.max(2, figure * .05)) return fraction(Math.min(lowest, Math.max(highest, best.top - 1)), split, true);
  }
  // A skirt or robe swings as one piece across its full width, so its edges never tear.
  const hemTop = Math.round(bottom - figure * .16);
  for (let y = hemTop; y <= bottom; y++) for (let x = left; x <= right; x++) if (alpha(x, y) >= OPAQUE) {
    legLeft = Math.min(legLeft, x); legRight = Math.max(legRight, x);
  }
  return fraction(hemTop, Math.round(centre), false);
}

/** Read a cell out of RGBA pixels laid out `stride` pixels wide. */
export function cellAlpha(pixels: Uint8ClampedArray, stride: number, cellX: number, cellY: number) {
  return (x: number, y: number) => pixels[((cellY + y) * stride + cellX + x) * 4 + 3];
}

/** Native lift of a fully raised leg, in character pixels (the figure is 48 tall). */
export const STEP_LIFT = 1.7;
/** Native sideways swing of a skirt hem at the top of a step. */
export const HEM_SWING = 1.2;

/** Fractions of the standing feet width, measured after pose alignment. */
export const FRONT_STEP_FEET = { margin: .2, minWidth: .3, minSupportOffset: .08 } as const;
type CellAlpha = (x: number, y: number) => number;

function feetBand(alpha: CellAlpha, width: number, height: number) {
  let top = height, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha(x, y) >= OPAQUE) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
  if (bottom < 0 || bottom - top < height * .2) return null;
  // The bottom tenth bounds the feet. Only the lowest few rows tell us which foot bears weight.
  const figure = bottom - top + 1;
  const contactRows = Math.max(2, Math.round(figure * .03));
  let left = width, right = -1, sum = 0, count = 0;
  for (let y = bottom - Math.round(figure * .1); y <= bottom; y++) for (let x = 0; x < width; x++) if (alpha(x, y) >= OPAQUE) {
    left = Math.min(left, x); right = Math.max(right, x);
    if (bottom - y < contactRows) { sum += x; count++; }
  }
  return { left, right, width: right - left + 1, support: sum / count, bottom, figure };
}

/** Opposite planted feet give -1, a repeated foot gives 1, any invalid step gives 0. */
function supportPair(cells: CellAlpha[], width: number, height: number) {
  if (cells.length !== 3) return 0;
  const standing = feetBand(cells[0], width, height);
  if (!standing) return 0;
  const centre = (standing.left + standing.right) / 2;
  const margin = standing.width * FRONT_STEP_FEET.margin;
  const supportSide = (alpha: CellAlpha) => {
    const step = feetBand(alpha, width, height);
    if (!step || step.width < standing.width * FRONT_STEP_FEET.minWidth
      || step.left < standing.left - margin || step.right > standing.right + margin) return 0;
    const offset = step.support - centre;
    if (Math.abs(offset) < standing.width * FRONT_STEP_FEET.minSupportOffset) return 0;

    // Crossed legs can still alternate contacts. Look for an X: two wide feet narrowing to
    // a single central shin above them. A high knee has just one foot in the band to begin with.
    if (step.width < standing.width * .7) return Math.sign(offset);
    // A sideways shift of two flat feet moves the contact and the entire band together.
    if (Math.abs(step.support - (step.left + step.right) / 2) < standing.width * .04) return 0;
    for (let y = step.bottom - Math.round(step.figure * .1); y >= step.bottom - Math.round(step.figure * .22); y--) {
      let left = 0, right = width - 1;
      while (left < width && alpha(left, y) < OPAQUE) left++;
      while (right >= left && alpha(right, y) < OPAQUE) right--;
      const span = right - left + 1;
      if (span > 0 && span < standing.width * .7 && span < step.width * .75
        && Math.abs((left + right) / 2 - centre) < standing.width * .15) return 0;
    }
    return Math.sign(offset);
  };
  return supportSide(cells[1]) * supportSide(cells[2]);
}

export function frontStepsUsable(cells: CellAlpha[], width: number, height: number) {
  return supportPair(cells, width, height) === -1;
}

/** Reflection axis and join height are fractions of the aligned cell. */
export type StepPlan = 'drawn' | 'procedural' | { axis: number; seam: number };

/** Reuse the drawn soles of two good poses that both lift the same foot. Match a
 * symmetric join at the waist or, for swinging arms, higher up on the torso. */
export function frontStepPlan(pixels: Uint8ClampedArray, row: number, w: number, h: number): StepPlan {
  const stride = 3 * w, offset = row * h;
  const cells = [0, 1, 2].map(pose => cellAlpha(pixels, stride, pose * w, offset));
  const pair = supportPair(cells, w, h);
  if (pair === -1) return 'drawn';
  if (!pair) return 'procedural';
  const feet = feetBand(cells[0], w, h)!;
  const centre = feet.left + feet.right;
  // Compare the two sides at the join and avoid swapping mismatched boots.
  const difference = (pose: number, y: number, axis: number, radius = w) => {
    const start = ((offset + y) * stride + pose * w) * 4;
    let error = 0, count = 0;
    // axis is twice the centre in pixel indices, so axis - x is the opposing pixel.
    for (let x = Math.round(axis / 2 - radius); x * 2 < axis; x++) {
      const a = start + x * 4, b = start + (axis - x) * 4;
      const left = x >= 0 && x < w && pixels[a + 3] >= OPAQUE, right = axis - x < w && pixels[b + 3] >= OPAQUE;
      if (!left && !right) continue;
      count++;
      if (!left || !right) error += 255;
      else error += Math.max(Math.abs(pixels[a] - pixels[b]), Math.abs(pixels[a + 1] - pixels[b + 1]), Math.abs(pixels[a + 2] - pixels[b + 2]));
    }
    return count ? error / count : 255;
  };
  if (difference(0, feet.bottom - Math.round(feet.figure * .025), centre) > 60) return 'procedural';
  let bestAxis = centre, seam = -1, score = 30;
  const shift = Math.round(feet.width * .1);
  for (let axis = centre - shift; axis <= centre + shift; axis++) {
    let markings = 0;
    for (let y = feet.bottom - Math.round(feet.figure * .24); y >= feet.bottom - Math.round(feet.figure * .49); y--) {
      // Avoid reversing prominent asymmetric markings in the middle of the shirt.
      if (y < feet.bottom - feet.figure * .32 && difference(2, y, axis, feet.width * .28) > 45) markings++;
      if (markings > 3) break;
      const cost = difference(2, y, axis) + difference(2, y - 1, axis) + Math.abs(axis - centre) * 2;
      if (cost < score) {
        score = cost;
        bestAxis = axis; seam = y;
      }
    }
  }
  if (seam < 0) return 'procedural';
  const reflected = (x: number, y: number) => {
    const source = y < seam ? x : bestAxis - x;
    return source < 0 || source >= w ? 0 : cells[2](source, y);
  };
  if (!frontStepsUsable([cells[0], cells[1], reflected], w, h)) return 'procedural';
  return { axis: (bestAxis + 1) / (2 * w), seam: seam / h };
}
