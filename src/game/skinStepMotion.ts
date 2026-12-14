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
};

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
  const fraction = (legTop: number, split: number, parted: boolean): StandingLegs => ({
    top: legTop / height, bottom: (bottom + 1) / height,
    left: Math.max(0, legLeft - 1) / width, right: Math.min(width, legRight + 2) / width,
    split: (split + .5) / width, parted,
  });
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

/** Both steps must be usable as a pair. A repeated high knee can look fine in isolation. */
export function frontStepsUsable(cells: CellAlpha[], width: number, height: number) {
  if (cells.length !== 3) return false;
  const standing = feetBand(cells[0], width, height);
  if (!standing) return false;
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
  return supportSide(cells[1]) * supportSide(cells[2]) === -1;
}
