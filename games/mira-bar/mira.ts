// Mira at the bar: portrait frames, canned lines for confirmed game events and canned chat
// replies. Lines never urge the player to bet; the outcome is decided by the server.
import type { Outfit } from './story';
import { MIRA_BAR_LINES, type MiraBarLineKind } from '../../src/shared/miraBarLines';

export const FACES = ['base', 'blink', 'talkA', 'talkB', 'smile', 'smirk', 'wink', 'brow', 'laugh', 'freeLaugh', 'cold', 'eyeroll',
  'freeHips', 'think', 'freeThink', 'sympathy', 'freeSympathy', 'surprise', 'freeSurprise'] as const;
export type Face = typeof FACES[number];
/** Faces with a different body pose: these cross-fade instead of switching instantly. */
export const POSES: ReadonlySet<Face> = new Set<Face>(['cold', 'freeLaugh', 'freeHips', 'freeThink', 'freeSympathy', 'freeSurprise']);
/** Action frames painted in every outfit, two per action where the action has a second beat. */
export const ACTS = ['wipeA', 'wipeB', 'sipA', 'sipB', 'hairA', 'hairB', 'leanA', 'leanB', 'lookA', 'lookB',
  'shakeA', 'shakeB', 'pourA', 'pourB', 'bell', 'clapA', 'clapB', 'kiss'] as const;
/** Frames that exist in one outfit only: the outfit changes of the shift and the lingerie poses. */
const OWN = {
  dress: ['apronA'], noapron: ['apronB', 'lowerA'], lowered: ['lowerB'],
  lingerie: ['dropA', 'dropB', 'stretch', 'stocking', 'shoulder', 'wag', 'pinup', 'shy', 'cover'],
} as const satisfies Record<Outfit, readonly string[]>;
/** Anything the portrait can show: a face, an action or an outfit's own frame. */
export type Shot = Face | typeof ACTS[number] | typeof OWN[Outfit][number];
export const SHOTS_OF: Record<Outfit, readonly Shot[]> = {
  dress: [...FACES, ...ACTS, ...OWN.dress], noapron: [...FACES, ...ACTS, ...OWN.noapron],
  lowered: [...FACES, ...ACTS, ...OWN.lowered],
  // The provider refused the first leaning frame in lingerie, so there she props her cheek in one frame.
  lingerie: [...FACES, ...ACTS.filter(shot => shot !== 'leanA'), ...OWN.lingerie],
};
export const frameArt = (outfit: Outfit, shot: Shot) => `/assets/mira-bar/frames/${outfit}-${shot}.webp`;

/** A short action: frames shown one after another and switched sharply. A step may name its own outfit. */
export type Beat = Readonly<{ shot: Shot; ms: number; outfit?: Outfit }>;
export type Move = readonly Beat[];
const beats = (...steps: (readonly [Shot, number] | readonly [Shot, number, Outfit])[]): Move =>
  steps.map(([shot, ms, outfit]) => (outfit ? { shot, ms, outfit } : { shot, ms }));
const times = (n: number, move: Move): Move => Array.from({ length: n }, () => move).flat();

/** What Mira does by herself between spins. In lingerie she also has poses of her own. */
const IDLE_COMMON: readonly Move[] = [
  beats(['wipeA', 900], ['wipeB', 1100], ['wipeA', 700], ['wipeB', 900]),
  beats(['sipA', 1300], ['sipB', 1200]),
  beats(['hairA', 700], ['hairB', 1300]),
  beats(['lookA', 1100], ['lookB', 1300]),
];
const IDLE: readonly Move[] = [...IDLE_COMMON, beats(['leanA', 1500], ['leanB', 1000], ['leanA', 900])];
const IDLE_LINGERIE: readonly Move[] = [
  beats(['leanB', 2200]),
  beats(['stretch', 1900]), beats(['stocking', 2000]), beats(['shoulder', 1800]),
  beats(['wag', 1500]), beats(['pinup', 2000]), beats(['shy', 1600]),
];
export const idleMove = (outfit: Outfit): Move => pick(outfit === 'lingerie' ? [...IDLE_COMMON, ...IDLE_LINGERIE, ...IDLE_LINGERIE] : IDLE);

/** Actions for confirmed game events. */
export const EVENT_MOVES = {
  shake: times(3, beats(['shakeA', 200], ['shakeB', 200])),
  order: beats(['pourA', 900], ['pourB', 1200]),
  bonus: beats(['bell', 260], ['base', 140], ['bell', 260], ['base', 140], ['bell', 700]),
  big: beats(['clapA', 300], ['clapB', 600], ['clapA', 300], ['clapB', 900]),
  kiss: beats(['kiss', 1400]),
} as const;

/** The outfit change of each shift step: from the old outfit into the new one. */
export const STAGE_MOVES: readonly Move[] = [
  [],
  beats(['apronA', 1000, 'dress'], ['apronB', 1200, 'noapron']),
  beats(['lowerA', 1100, 'noapron'], ['lowerB', 1200, 'lowered']),
  beats(['dropA', 1100, 'lingerie'], ['dropB', 1000, 'lingerie'], ['shy', 900, 'lingerie']),
];
/** The closing scene of a shift that reached lingerie: without the bra, her chest hidden behind her arms. */
export const FAREWELL_MOVE: Move = beats(['shy', 700, 'lingerie'], ['cover', 2600, 'lingerie']);
export const moveLength = (move: Move) => move.reduce((sum, beat) => sum + beat.ms, 0);

export type Line = Readonly<{ text: string; face: Face }>;
const pick = <T,>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];

/**
 * Each kind of line is a shuffled deck: every line is said once before any repeats, and a new
 * deck never starts with the line that ended the previous one.
 */
const decks = new Map<MiraBarLineKind, string[]>();
const lastOf = new Map<MiraBarLineKind, string>();
export function nextLine(kind: MiraBarLineKind): string {
  let deck = decks.get(kind);
  if (!deck?.length) {
    deck = MIRA_BAR_LINES[kind].map(([ru]) => ru as string);
    for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    if (deck.length > 1 && deck[deck.length - 1] === lastOf.get(kind)) [deck[0], deck[deck.length - 1]] = [deck[deck.length - 1], deck[0]];
    decks.set(kind, deck);
  }
  const text = deck.pop()!;
  lastOf.set(kind, text);
  return text;
}
const line = (kind: MiraBarLineKind, faces: readonly Face[]): Line => ({ text: nextLine(kind), face: pick(faces) });

export const greeting = (): Line => line('greeting', ['smile']);

/** Words for confirmed events of the round. */
export const EVENT_LINES = {
  shake: () => line('shake', ['smirk', 'wink']),
  bonus: () => line('bonus', ['surprise', 'freeSurprise']),
  order: () => line('order', ['smile', 'laugh', 'freeLaugh']),
  end: () => line('end', ['smile']),
  big: () => line('big', ['laugh', 'freeLaugh', 'wink']),
  win: () => line('win', ['smile', 'smirk', 'wink']),
  dry: () => line('dry', ['sympathy', 'freeSympathy']),
} as const;

/** Shift steps 1..3: Mira changes her outfit and says one of these lines. */
export const stageLine = (stage: 1 | 2 | 3): string => nextLine(stage === 1 ? 'stage1' : stage === 2 ? 'stage2' : 'stage3');

// Canned chat when the server cannot answer: the first rule whose words match the message chooses the reply and the reaction.
const CHAT: readonly { words: RegExp; faces: readonly Face[]; kind: MiraBarLineKind }[] = [
  { words: /(дур|отстан|заткн|туп|бесиш|stupid|shut up|go away|idiot|annoying|leave me)/i, faces: ['cold'], kind: 'rude' },
  { words: /(красив|мила|милая|нравишь|прекрас|симпат|глаза|улыбк|beautiful|pretty|lovely|cute|gorgeous|smile|eyes|like you)/i, faces: ['wink', 'smile', 'smirk'], kind: 'compliment' },
  { words: /(ха|шутк|смешн|лол|ахах|lol|haha|funny|joke)/i, faces: ['laugh', 'freeLaugh'], kind: 'laugh' },
  { words: /(проиграл|грустн|плохо|устал|не везёт|не везет|lost|sad|tired|unlucky|bad day)/i, faces: ['sympathy', 'freeSympathy'], kind: 'sad' },
  { words: /(ого|вау|правда|серьёзно|серьезно|wow|really|seriously|no way)/i, faces: ['surprise', 'freeSurprise'], kind: 'wow' },
  { words: /\?/, faces: ['think', 'freeThink', 'brow'], kind: 'question' },
];
const CHAT_OTHER = { faces: ['smirk', 'brow', 'eyeroll', 'freeHips'] as const, kind: 'other' as const };

export function chatReply(message: string): Line {
  const rule = CHAT.find(r => r.words.test(message)) ?? CHAT_OTHER;
  return line(rule.kind, rule.faces);
}

