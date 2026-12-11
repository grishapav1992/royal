import { PIANIST_SET_MS, REPERTOIRE, pianistBowAt, pianistPieceAt, programme } from './pianistRepertoire';

/**
 * The pianist's evening, set by set. Every guest computes the same evening from the wall clock:
 * what he does in each break, how much he has had to drink, and the set where he drinks too much,
 * falls asleep on the keys and is sick beside the piano.
 */
export type PianistBreak = 'rest' | 'stretch' | 'street' | 'smoke' | 'toilet' | 'bar';
export type PianistBlackout = {
  /** The piece he falls asleep in, and the moments inside the set (ms from its start). */
  piece: number; sleepAt: number; wakeAt: number;
};
export type PianistNight = { set: number; drunk: number; break: PianistBreak; blackout?: PianistBlackout };

/** Drinks it takes before he passes out at the piano. */
export const BLACKOUT_DRINKS = 3;
/** From waking up to the end of the set: rise, stagger aside, be sick, stand and apologise. */
export const WAKE_MS = 26000;
/** Moments of the waking scene, counted from `wakeAt`. */
export const WAKE_PHASES = { rise: 2200, stagger: 5600, sick: 12500 } as const;

function random(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Sober he mostly rests or steps out; once he has started drinking, the bar pulls harder. */
const WEIGHTS: Record<'sober' | 'drinking', [PianistBreak, number][]> = {
  sober: [['rest', 20], ['stretch', 12], ['street', 16], ['smoke', 12], ['toilet', 12], ['bar', 28]],
  drinking: [['rest', 8], ['stretch', 3], ['street', 7], ['smoke', 6], ['toilet', 10], ['bar', 66]],
};
function chooseBreak(set: number, drunk: number): PianistBreak {
  const table = WEIGHTS[drunk ? 'drinking' : 'sober'], total = table.reduce((sum, [, w]) => sum + w, 0);
  let roll = random(set * 7919 + 5)() * total;
  for (const [kind, weight] of table) { roll -= weight; if (roll < 0) return kind; }
  return 'rest';
}
/** He falls asleep part way through a piece that starts after the first third of the set. */
function blackoutOf(set: number): PianistBlackout | undefined {
  const list = programme(set), wakeAt = PIANIST_SET_MS - WAKE_MS;
  const entry = list.find(item => item.start >= PIANIST_SET_MS / 3 && item.start + REPERTOIRE[item.piece]!.ms * .55 < wakeAt - 25000)
    ?? list.find(item => item.start + REPERTOIRE[item.piece]!.ms * .55 < wakeAt - 25000);
  if (!entry) return undefined;
  return { piece: entry.piece, sleepAt: Math.round(entry.start + REPERTOIRE[entry.piece]!.ms * (.45 + random(set * 31 + 3)() * .2)), wakeAt };
}

const nights = new Map<number, PianistNight>();
/** Sets in one evening; each evening he starts sober, so every guest replays it from the same first set. */
export const EVENING_SETS = 12;
export function pianistNight(set: number): PianistNight {
  const cached = nights.get(set);
  if (cached) return cached;
  let drunk = 0;
  for (let s = set - ((set % EVENING_SETS) + EVENING_SETS) % EVENING_SETS; ; s++) {
    const blackout = drunk >= BLACKOUT_DRINKS ? blackoutOf(s) : undefined;
    // After passing out he goes out for fresh air, not back to the bar.
    const night: PianistNight = { set: s, drunk, break: blackout ? 'street' : chooseBreak(s, drunk), blackout };
    if (s === set) {
      if (nights.size > 16) nights.clear();
      nights.set(set, night);
      return night;
    }
    drunk = blackout ? 0 : night.break === 'bar' ? Math.min(BLACKOUT_DRINKS, drunk + 1) : Math.max(0, drunk - 1);
  }
}

/** Chance that a note goes wrong at each level of drink. */
const SLIP = [0, .07, .17, .3];
/** One played note when he is drunk: a wrong key, a skipped one, or a late one; the same for every guest. */
export function drunkSlip(set: number, piece: number, event: number, drunk: number): { shift: number; skip: boolean; delay: number } {
  if (drunk <= 0) return { shift: 0, skip: false, delay: 0 };
  const next = random(set * 104729 + piece * 7907 + event * 31 + 17), roll = next(), p = SLIP[Math.min(3, drunk)]!;
  const shift = roll < p ? (next() < .5 ? -1 : 1) * (next() < .7 ? 1 : 2) : 0;
  return { shift, skip: roll >= p && roll < p * 1.35, delay: next() * .12 * drunk };
}

/** The piece he actually plays: none once he has fallen asleep on the keys. */
export function playedPieceAt(wallNow: number, period: number) {
  const due = pianistPieceAt(wallNow, period);
  if (!due) return null;
  const blackout = pianistNight(due.set).blackout;
  return blackout && wallNow - due.set * period >= blackout.sleepAt ? null : due;
}
/** The bow after a piece, except for the piece he falls asleep in and anything after it. */
export function playedBowAt(wallNow: number, period: number) {
  const bow = pianistBowAt(wallNow, period);
  if (!bow) return null;
  const set = Math.floor(wallNow / period), blackout = pianistNight(set).blackout;
  return blackout && bow.end - set * period >= blackout.sleepAt ? null : bow;
}
export type BlackoutPhase = 'fall' | 'sleep' | 'rise' | 'stagger' | 'sick' | 'sorry';
/** Where he is in the blackout scene at a moment of the set, with progress 0..1 through that phase. */
export function blackoutPhaseAt(wallNow: number, period: number): { phase: BlackoutPhase; k: number; at: number; blackout: PianistBlackout; set: number } | null {
  const set = Math.floor(wallNow / period), t = wallNow - set * period, blackout = pianistNight(set).blackout;
  if (!blackout || t < blackout.sleepAt || t >= PIANIST_SET_MS) return null;
  const { rise, stagger, sick } = WAKE_PHASES, w = blackout.wakeAt;
  const marks: [BlackoutPhase, number, number][] = [
    ['fall', blackout.sleepAt, blackout.sleepAt + 1400], ['sleep', blackout.sleepAt + 1400, w],
    ['rise', w, w + rise], ['stagger', w + rise, w + stagger], ['sick', w + stagger, w + sick], ['sorry', w + sick, PIANIST_SET_MS],
  ];
  for (const [phase, from, to] of marks) if (t < to) return { phase, k: Math.max(0, (t - from) / Math.max(1, to - from)), at: set * period + from, blackout, set };
  return null;
}
