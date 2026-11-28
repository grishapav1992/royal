import type { Obstacle, Point } from '../game/navigation';
import type { Facing } from './movement';
import { vault } from './obstacleKinds';

/**
 * Decorative furniture of the club floors. The client draws it and the server
 * walks players, guests and guards around the same footprints.
 */
export type DecorHall = 'arcade' | 'tables' | 'github';
export type DecorKind = 'fountain' | 'high-table' | 'palm' | 'armchair' | 'gramophone' | 'music-stand' | 'rope';
export type DecorPiece = { id: string; hall: DecorHall; kind: DecorKind; x: number; y: number; facing?: Facing };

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

export const FLOOR_DECOR: readonly DecorPiece[] = [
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
];

/** Footprints on the floor, by kind. Low pieces can be jumped over like the lounge tables. */
export function decorBounds(piece: DecorPiece): Obstacle | null {
  const { x, y } = piece;
  switch (piece.kind) {
    case 'fountain': return { x: x - 112, y: y - 56, w: 224, h: 84 };
    case 'high-table': return vault({ x: x - 18, y: y - 16, w: 36, h: 18 });
    case 'palm': return vault({ x: x - 20, y: y - 26, w: 40, h: 24 });
    case 'armchair': return vault({ x: x - 24, y: y - 30, w: 48, h: 28 });
    case 'gramophone': return vault({ x: x - 20, y: y - 20, w: 40, h: 22 });
    case 'music-stand': return vault({ x: x - 10, y: y - 10, w: 20, h: 12 });
    case 'rope': return vault({ x: x - 92, y: y - 8, w: 184, h: 12 });
  }
}
export const floorDecor = (hall: string) => FLOOR_DECOR.filter(piece => piece.hall === hall);
export const floorDecorObstacles = (hall: string): Obstacle[] =>
  floorDecor(hall).map(decorBounds).filter((bounds): bounds is Obstacle => Boolean(bounds));

/** Armchairs players and guests can sit in, in the music salon. */
export const DECOR_SEATS = FLOOR_DECOR.filter(piece => piece.kind === 'armchair').map(piece => ({
  id: piece.id, hall: piece.hall, x: piece.x, y: piece.y + 4,
  entry: { x: piece.x, y: piece.y + 30 }, facing: piece.facing ?? 'down' as Facing,
}));

/** Places where ambient guests linger in the foyer. */
export const FOYER_GUEST_SPOTS: readonly (Point & { id: string; facing: Facing; drink: boolean })[] = [
  { id: 'foyer-fountain-front', x: 2300, y: 900, facing: 'up', drink: false },
  { id: 'foyer-fountain-side', x: 2160, y: 870, facing: 'right', drink: false },
  { id: 'foyer-table-0', x: 2040, y: 664, facing: 'up', drink: true },
  { id: 'foyer-table-3', x: 2560, y: 1054, facing: 'up', drink: true },
];
