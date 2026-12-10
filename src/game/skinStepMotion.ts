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
  const highest = Math.round(bottom - figure * .3), lowest = Math.round(bottom - figure * .08);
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
    // The longest gap between the legs, tolerating one closed row. Rounded shoe soles open a
    // short false gap at the very bottom, and touching shoes close it, so the run need not start there.
    let best = { length: 0, top: -1 }, length = 0, runTop = -1, misses = 0;
    for (let y = bottom; y >= highest; y--) {
      if (open(y)) { if (!length) misses = 0; length += 1 + misses; misses = 0; runTop = y; }
      else if (length && ++misses > 1) { length = 0; misses = 0; }
      if (length > best.length) best = { length, top: runTop };
    }
    if (best.length >= Math.max(2, figure * .05)) return fraction(Math.min(lowest, Math.max(highest, best.top - 1)), split, true);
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

/**
 * Front and back walking poses drawn by the image model are used only when their feet stay where
 * the standing feet are: spread legs or feet thrown aside (the 30 November 2026 failure) reach
 * beyond the standing feet. A high knee leaves only the planted foot in the band, which is fine:
 * the 10 December marching soldier lifts each knee to the belt. Values are fractions of the
 * standing feet width.
 */
export const FRONT_STEP_FEET = { margin: .2, minWidth: .3 } as const;
function feetBand(alpha: (x: number, y: number) => number, width: number, height: number) {
  let top = height, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha(x, y) >= OPAQUE) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
  if (bottom < 0 || bottom - top < height * .2) return null;
  // The lowest tenth of the figure: both feet of a standing pose, the planted foot of a step.
  let left = width, right = -1;
  for (let y = bottom - Math.max(2, Math.round((bottom - top) * .1)); y <= bottom; y++) for (let x = 0; x < width; x++) if (alpha(x, y) >= OPAQUE) {
    left = Math.min(left, x); right = Math.max(right, x);
  }
  return right < left ? null : { left, right, width: right - left + 1 };
}
export function frontStepsUsable(cells: ((x: number, y: number) => number)[], width: number, height: number) {
  const [standing, ...steps] = cells.map(alpha => feetBand(alpha, width, height));
  if (!standing) return false;
  const margin = standing.width * FRONT_STEP_FEET.margin;
  return steps.every(step => step !== null && step.width >= standing.width * FRONT_STEP_FEET.minWidth
    && step.left >= standing.left - margin && step.right <= standing.right + margin);
}
