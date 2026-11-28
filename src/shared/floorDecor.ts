import type { Obstacle, Point } from '../game/navigation';
import type { Facing } from './movement';
import { vault } from './obstacleKinds';

/**
 * Decorative furniture of the club floors. The client draws it and the server
 * walks players, guests and guards around the same footprints.
 */
export type DecorHall = 'arcade' | 'tables' | 'github';
export type DecorKind = 'fountain' | 'high-table' | 'palm' | 'armchair' | 'gramophone' | 'music-stand' | 'rope'
  | 'cue-rack' | 'bookcase' | 'globe' | 'reading-lamp' | 'jukebox' | 'coat-rack' | 'flowerbed' | 'wicker-chair' | 'garden-table' | 'parrot-cage'
  | 'host-desk' | 'rules-board' | 'chip-table' | 'vitrine' | 'trophy'
  | 'scoreboard' | 'darts' | 'portrait' | 'card-painting';
/** `seat: false` keeps an armchair for guests only; `scale` shrinks a piece such as the garden fountain. */
export type DecorPiece = { id: string; hall: DecorHall; kind: DecorKind; x: number; y: number; facing?: Facing; seat?: false; scale?: number };
/** Pieces hung on the wall: drawn above the floor, never in the way. */
export const WALL_DECOR = new Set<DecorKind>(['scoreboard', 'darts', 'portrait', 'card-painting']);

/** First-floor foyer in the empty right part of the hall, clear of the cat corner by the sunny window. */
export const FOYER = {
  fountain: { x: 2300, y: 840 },
  area: { x: 1900, y: 480, w: 820, h: 760 },
} as const;
export const MUSIC_SALON = {
  rug: { x: 805, y: 455, w: 300, h: 150 },
  pianistSeat: { x: 805, y: 474 },
  pianistAside: { x: 700, y: 505 },
} as const;
/** Second-floor winter garden across the empty right half of the balcony. */
export const WINTER_GARDEN = { x: 2150, y: 250, w: 2960, h: 1010, fountain: { x: 2460, y: 560 } } as const;
export const READING_CHAIR = { x: 1290, y: 1050 } as const;
/** Third-floor hall of trophies to the right of the card salon. */
export const TROPHY_HALL = { x: 4210, y: 245, w: 920, h: 1060, chandelier: { x: 4625, y: 720 } } as const;
export const HOST_DESK = { x: 330, y: 340 } as const;

export const FLOOR_DECOR: readonly DecorPiece[] = [
  // Floor 1: foyer and music salon.
  { id: 'foyer-fountain', hall: 'arcade', kind: 'fountain', ...FOYER.fountain },
  { id: 'foyer-table-0', hall: 'arcade', kind: 'high-table', x: 2040, y: 640 },
  { id: 'foyer-table-1', hall: 'arcade', kind: 'high-table', x: 2560, y: 640 },
  { id: 'foyer-table-2', hall: 'arcade', kind: 'high-table', x: 2040, y: 1030 },
  { id: 'foyer-table-3', hall: 'arcade', kind: 'high-table', x: 2560, y: 1030 },
  { id: 'foyer-palm-0', hall: 'arcade', kind: 'palm', x: 1990, y: 860 },
  { id: 'foyer-palm-1', hall: 'arcade', kind: 'palm', x: 2610, y: 860 },
  { id: 'foyer-rope-0', hall: 'arcade', kind: 'rope', x: 2300, y: 950 },
  { id: 'music-chair-0', hall: 'arcade', kind: 'armchair', x: 680, y: 570, facing: 'right' },
  { id: 'music-chair-1', hall: 'arcade', kind: 'armchair', x: 935, y: 570, facing: 'left' },
  { id: 'music-gramophone', hall: 'arcade', kind: 'gramophone', x: 965, y: 380 },
  { id: 'music-stand', hall: 'arcade', kind: 'music-stand', x: 670, y: 380 },
  // Floor 2: billiards, library, small things by the walls.
  { id: 'billiard-cues', hall: 'tables', kind: 'cue-rack', x: 380, y: 410 },
  { id: 'billiard-score', hall: 'tables', kind: 'scoreboard', x: 720, y: 58 },
  { id: 'library-case-0', hall: 'tables', kind: 'bookcase', x: 1310, y: 800 },
  { id: 'library-case-1', hall: 'tables', kind: 'bookcase', x: 1420, y: 800 },
  { id: 'library-globe', hall: 'tables', kind: 'globe', x: 1925, y: 1095 },
  { id: 'library-chair', hall: 'tables', kind: 'armchair', ...READING_CHAIR, facing: 'right', seat: false },
  { id: 'library-lamp', hall: 'tables', kind: 'reading-lamp', x: 1252, y: 1018 },
  { id: 'rest-jukebox', hall: 'tables', kind: 'jukebox', x: 1945, y: 305 },
  { id: 'entry-coats', hall: 'tables', kind: 'coat-rack', x: 1000, y: 262 },
  { id: 'rest-darts', hall: 'tables', kind: 'darts', x: 1580, y: 40 },
  // Floor 2: winter garden.
  { id: 'garden-fountain', hall: 'tables', kind: 'fountain', ...WINTER_GARDEN.fountain, scale: .7 },
  { id: 'garden-bed-0', hall: 'tables', kind: 'flowerbed', x: 2340, y: 960 },
  { id: 'garden-bed-1', hall: 'tables', kind: 'flowerbed', x: 2580, y: 960 },
  { id: 'garden-bed-2', hall: 'tables', kind: 'flowerbed', x: 4830, y: 520 },
  { id: 'garden-table-0', hall: 'tables', kind: 'garden-table', x: 3300, y: 520 },
  { id: 'garden-chair-0', hall: 'tables', kind: 'wicker-chair', x: 3226, y: 520, facing: 'right' },
  { id: 'garden-chair-1', hall: 'tables', kind: 'wicker-chair', x: 3374, y: 520, facing: 'left' },
  { id: 'garden-table-1', hall: 'tables', kind: 'garden-table', x: 4450, y: 1000 },
  { id: 'garden-chair-2', hall: 'tables', kind: 'wicker-chair', x: 4376, y: 1000, facing: 'right' },
  { id: 'garden-chair-3', hall: 'tables', kind: 'wicker-chair', x: 4524, y: 1000, facing: 'left' },
  { id: 'garden-parrot', hall: 'tables', kind: 'parrot-cage', x: 3560, y: 470 },
  { id: 'garden-palm-0', hall: 'tables', kind: 'palm', x: 2300, y: 420 },
  { id: 'garden-palm-1', hall: 'tables', kind: 'palm', x: 3060, y: 880 },
  { id: 'garden-palm-2', hall: 'tables', kind: 'palm', x: 3660, y: 880 },
  { id: 'garden-palm-3', hall: 'tables', kind: 'palm', x: 4020, y: 800 },
  { id: 'garden-palm-4', hall: 'tables', kind: 'palm', x: 4380, y: 560 },
  { id: 'garden-palm-5', hall: 'tables', kind: 'palm', x: 4720, y: 900 },
  { id: 'garden-palm-6', hall: 'tables', kind: 'palm', x: 5000, y: 1120 },
  { id: 'garden-bed-3', hall: 'tables', kind: 'flowerbed', x: 3200, y: 1130 },
  { id: 'garden-bed-4', hall: 'tables', kind: 'flowerbed', x: 3940, y: 1130 },
  { id: 'garden-bed-5', hall: 'tables', kind: 'flowerbed', x: 4020, y: 380 },
  { id: 'garden-palm-7', hall: 'tables', kind: 'palm', x: 3360, y: 1110 },
  { id: 'garden-palm-8', hall: 'tables', kind: 'palm', x: 2860, y: 330 },
  { id: 'garden-palm-9', hall: 'tables', kind: 'palm', x: 4980, y: 380 },
  { id: 'garden-lamp-0', hall: 'tables', kind: 'reading-lamp', x: 3150, y: 470 },
  { id: 'garden-lamp-1', hall: 'tables', kind: 'reading-lamp', x: 4600, y: 960 },
  // Floor 3: welcome desk, salon furniture and the hall of trophies.
  { id: 'host-desk', hall: 'github', kind: 'host-desk', ...HOST_DESK },
  { id: 'host-rules', hall: 'github', kind: 'rules-board', x: 560, y: 330 },
  { id: 'host-coats', hall: 'github', kind: 'coat-rack', x: 770, y: 290 },
  { id: 'salon-rope-0', hall: 'github', kind: 'rope', x: 2300, y: 640 },
  { id: 'salon-rope-1', hall: 'github', kind: 'rope', x: 3700, y: 640 },
  { id: 'salon-chips-0', hall: 'github', kind: 'chip-table', x: 1350, y: 560 },
  { id: 'salon-chips-1', hall: 'github', kind: 'chip-table', x: 2350, y: 470 },
  { id: 'salon-chips-2', hall: 'github', kind: 'chip-table', x: 3000, y: 560 },
  { id: 'salon-chips-3', hall: 'github', kind: 'chip-table', x: 3880, y: 520 },
  { id: 'salon-chips-4', hall: 'github', kind: 'chip-table', x: 2200, y: 1060 },
  { id: 'salon-chips-5', hall: 'github', kind: 'chip-table', x: 3650, y: 1080 },
  { id: 'trophy-case-0', hall: 'github', kind: 'vitrine', x: 4400, y: 480 },
  { id: 'trophy-case-1', hall: 'github', kind: 'vitrine', x: 4850, y: 480 },
  { id: 'trophy-case-2', hall: 'github', kind: 'vitrine', x: 4400, y: 960 },
  { id: 'trophy-case-3', hall: 'github', kind: 'vitrine', x: 4850, y: 960 },
  { id: 'trophy-cup', hall: 'github', kind: 'trophy', ...TROPHY_HALL.chandelier },
  { id: 'trophy-rope', hall: 'github', kind: 'rope', x: 4625, y: 870 },
  { id: 'trophy-palm-0', hall: 'github', kind: 'palm', x: 4290, y: 730 },
  { id: 'trophy-palm-1', hall: 'github', kind: 'palm', x: 4960, y: 730 },
  { id: 'trophy-portrait-0', hall: 'github', kind: 'portrait', x: 4280, y: 40 },
  { id: 'trophy-portrait-1', hall: 'github', kind: 'portrait', x: 4580, y: 40 },
  { id: 'trophy-portrait-2', hall: 'github', kind: 'portrait', x: 4880, y: 40 },
  { id: 'salon-painting-0', hall: 'github', kind: 'card-painting', x: 1580, y: 40 },
  { id: 'salon-painting-1', hall: 'github', kind: 'card-painting', x: 2180, y: 40 },
  { id: 'salon-painting-2', hall: 'github', kind: 'card-painting', x: 3680, y: 40 },
  { id: 'salon-painting-3', hall: 'github', kind: 'card-painting', x: 3980, y: 40 },
];

/** Footprints on the floor, by kind. Low pieces can be jumped over like the lounge tables. */
export function decorBounds(piece: DecorPiece): Obstacle | null {
  const { x, y } = piece, k = piece.scale ?? 1;
  switch (piece.kind) {
    case 'fountain': return { x: x - 112 * k, y: y - 56 * k, w: 224 * k, h: 84 * k };
    case 'high-table': return vault({ x: x - 18, y: y - 16, w: 36, h: 18 });
    case 'palm': return vault({ x: x - 20, y: y - 26, w: 40, h: 24 });
    case 'armchair': case 'wicker-chair': return vault({ x: x - 24, y: y - 30, w: 48, h: 28 });
    case 'gramophone': return vault({ x: x - 20, y: y - 20, w: 40, h: 22 });
    case 'music-stand': case 'reading-lamp': case 'coat-rack': return vault({ x: x - 12, y: y - 10, w: 24, h: 12 });
    case 'rope': return vault({ x: x - 92, y: y - 8, w: 184, h: 12 });
    case 'cue-rack': return vault({ x: x - 18, y: y - 12, w: 36, h: 14 });
    case 'bookcase': return { x: x - 50, y: y - 26, w: 100, h: 28 };
    case 'globe': return vault({ x: x - 18, y: y - 14, w: 36, h: 16 });
    case 'jukebox': return { x: x - 28, y: y - 22, w: 56, h: 24 };
    case 'flowerbed': return vault({ x: x - 52, y: y - 20, w: 104, h: 24 });
    case 'garden-table': return vault({ x: x - 26, y: y - 14, w: 52, h: 16 });
    case 'parrot-cage': return vault({ x: x - 20, y: y - 12, w: 40, h: 14 });
    case 'host-desk': return { x: x - 64, y: y - 22, w: 128, h: 26 };
    case 'rules-board': return vault({ x: x - 22, y: y - 10, w: 44, h: 12 });
    case 'chip-table': return vault({ x: x - 20, y: y - 14, w: 40, h: 16 });
    case 'vitrine': return { x: x - 56, y: y - 26, w: 112, h: 28 };
    case 'trophy': return vault({ x: x - 26, y: y - 16, w: 52, h: 18 });
    case 'scoreboard': case 'darts': case 'portrait': case 'card-painting': return null;
  }
}
export const floorDecor = (hall: string) => FLOOR_DECOR.filter(piece => piece.hall === hall);
export const floorDecorObstacles = (hall: string): Obstacle[] =>
  floorDecor(hall).map(decorBounds).filter((bounds): bounds is Obstacle => Boolean(bounds));

/** Armchairs and garden chairs players can sit in. */
export const DECOR_SEATS = FLOOR_DECOR.filter(piece => (piece.kind === 'armchair' || piece.kind === 'wicker-chair') && piece.seat !== false).map(piece => ({
  id: piece.id, hall: piece.hall, x: piece.x, y: piece.y + 14,
  entry: { x: piece.x, y: piece.y + 36 }, facing: piece.facing ?? 'down' as Facing,
}));

type GuestSpot = Point & { id: string; facing: Facing; drink: boolean };
/** Places where ambient guests linger in the foyer. */
export const FOYER_GUEST_SPOTS: readonly GuestSpot[] = [
  { id: 'foyer-fountain-front', x: 2300, y: 900, facing: 'up', drink: false },
  { id: 'foyer-fountain-side', x: 2160, y: 870, facing: 'right', drink: false },
  { id: 'foyer-table-0', x: 2040, y: 664, facing: 'up', drink: true },
  { id: 'foyer-table-3', x: 2560, y: 1054, facing: 'up', drink: true },
];
/** Places where ambient guests linger in the winter garden. */
export const GARDEN_GUEST_SPOTS: readonly GuestSpot[] = [
  { id: 'garden-fountain-front', x: 2460, y: 620, facing: 'up', drink: false },
  { id: 'garden-parrot-front', x: 3560, y: 530, facing: 'up', drink: false },
  { id: 'garden-flowers', x: 2460, y: 1010, facing: 'up', drink: false },
  { id: 'garden-palms', x: 4560, y: 700, facing: 'left', drink: false },
];
/** Places where ambient guests linger in the hall of trophies. */
export const TROPHY_GUEST_SPOTS: readonly GuestSpot[] = [
  { id: 'trophy-front', x: 4625, y: 790, facing: 'up', drink: false },
  { id: 'trophy-case-left', x: 4400, y: 530, facing: 'up', drink: false },
  { id: 'trophy-case-right', x: 4850, y: 1010, facing: 'up', drink: false },
];
