import { t as translateText } from '../i18n/index';
import type { Obstacle, Point } from '../game/navigation';
import { walkable } from '../game/navigation';

/**
 * Street play: hot drinks kiosk and snowmen.
 * Everything here is free decoration and social play: no stake, wallet or reward.
 * Shared by the server, client prediction and tests.
 */

// Kiosk «Горячее» stands by the curb on the right side of the front sidewalk.
export const STREET_KIOSK = {
  x: 2190, y: 1120, width: 176,
  obstacle: { x: 2100, y: 1070, w: 180, h: 52 } as Obstacle,
  // Customers stand in front of the counter, between the kiosk and the curb.
  service: { x: 2105, y: 1130, w: 170, h: 66 } as Obstacle,
  approach: { x: 2190, y: 1166 },
  vendor: translateText('Продавщица Нина'),
} as const;
export const atStreetKiosk = (p: { hall?: string; x: number; y: number }) => p.hall === 'street'
  && p.x >= STREET_KIOSK.service.x && p.x <= STREET_KIOSK.service.x + STREET_KIOSK.service.w
  && p.y >= STREET_KIOSK.service.y && p.y <= STREET_KIOSK.service.y + STREET_KIOSK.service.h;

/** Kiosk-only drinks. Coffee is the bar's coffee; Mira's menu does not change. */
export const KIOSK_ONLY_DRINKS = [
  { id: 'cocoa', name: translateText('Какао'), description: translateText('Горячее какао с пенкой · без алкоголя'), color: '#9b6a4a', strength: 0 },
  { id: 'mulled-wine', name: translateText('Глинтвейн'), description: translateText('Горячее вино с пряностями · опьяняет'), color: '#a8433f', strength: .26 },
] as const;
export const KIOSK_DRINK_IDS = ['cocoa', 'coffee', 'mulled-wine'] as const;
export const KIOSK_LINES = [
  translateText('Какао с пенкой, кофе или глинтвейн? Скамейки рядом, садитесь греться.'),
  translateText('Глинтвейн горячий, но голову кружит не хуже вина. Какао безопаснее.'),
  translateText('Таксист Гоша берёт кофе каждые полчаса. Пассажира так и не дождался.'),
];

// The street and the roof share benches; snowmen stay a street thing.
export type SnowHall = 'street' | 'roof';
export const isSnowHall = (hall: string | undefined): hall is SnowHall => hall === 'street' || hall === 'roof';

// Snowmen: three rolled balls stacked in one place, shared by everyone in the room.
export const SNOW_ROLL_START = 10;
export const SNOW_ROLL_MAX = 38;
export const SNOW_ROLL_GROWTH = .028;
export const SNOWMAN_LIMIT = 5;
export const SNOWMAN_STACK_RADIUS = 40;
export const SNOWMAN_COMPLETE_MS = 2 * 60 * 60 * 1000;
export const SNOWMAN_IDLE_MS = 20 * 60 * 1000;
export const snowRollRadius = (distance: number) => Math.min(SNOW_ROLL_MAX, SNOW_ROLL_START + Math.max(0, distance) * SNOW_ROLL_GROWTH);
// The front sidewalk is the snowy area where balls grow and snowmen stand.
export const SNOW_FIELD = { x: 330, y: 960, w: 2160, h: 236 } as const;
const NO_SNOWMAN: Obstacle[] = [
  { x: 690, y: 920, w: 300, h: 150 },
  { x: STREET_KIOSK.obstacle.x - 30, y: STREET_KIOSK.obstacle.y - 40, w: STREET_KIOSK.obstacle.w + 60, h: 180 },
];
export const inSnowField = (p: Point) => p.x >= SNOW_FIELD.x && p.x <= SNOW_FIELD.x + SNOW_FIELD.w && p.y >= SNOW_FIELD.y && p.y <= SNOW_FIELD.y + SNOW_FIELD.h;
export function snowmanDropPoint(p: Point, facing: string): Point {
  const v = facing === 'left' ? { x: -1, y: 0 } : facing === 'right' ? { x: 1, y: 0 } : facing === 'up' ? { x: 0, y: -1 } : { x: 0, y: 1 };
  return { x: Math.round(p.x + v.x * 34), y: Math.round(p.y + v.y * 22) };
}
export type SnowmanView = { id: string; x: number; y: number; parts: number[]; builder: string; complete: boolean; meltAt: number };
export const parseSnowmanParts = (value: string) => value.split(',').map(Number).filter(n => Number.isFinite(n) && n > 0).slice(0, 3);
export type SnowmanPlacement =
  | { kind: 'stack'; id: string }
  | { kind: 'new' }
  | { kind: 'refused'; reason: string };
/** Decide where a rolled ball goes: on top of a nearby unfinished snowman or as a new base. */
export function placeSnowball(point: Point, radius: number, snowmen: readonly SnowmanView[], obstacles: readonly Obstacle[]): SnowmanPlacement {
  const near = snowmen.filter(s => Math.hypot(s.x - point.x, s.y - point.y) <= SNOWMAN_STACK_RADIUS).sort((a, b) => Math.hypot(a.x - point.x, a.y - point.y) - Math.hypot(b.x - point.x, b.y - point.y))[0];
  if (near) {
    if (near.complete || near.parts.length >= 3) return { kind: 'refused', reason: translateText('Этот снеговик уже готов. Поставь ком в другом месте.') };
    const top = near.parts[near.parts.length - 1];
    if (radius > top - 4) return { kind: 'refused', reason: translateText('Ком слишком большой для верха. Слепи поменьше или начни новый снеговик.') };
    return { kind: 'stack', id: near.id };
  }
  if (!inSnowField(point) || NO_SNOWMAN.some(o => point.x >= o.x && point.x <= o.x + o.w && point.y >= o.y && point.y <= o.y + o.h)
    || !walkable(point.x, point.y, obstacles as Obstacle[], 18)) return { kind: 'refused', reason: translateText('Здесь снеговик будет мешать проходу. Отойди в сторону.') };
  if (snowmen.some(s => Math.hypot(s.x - point.x, s.y - point.y) < 90)) return { kind: 'refused', reason: translateText('Слишком близко к другому снеговику.') };
  if (snowmen.length >= SNOWMAN_LIMIT) return { kind: 'refused', reason: translateText('На улице уже пять снеговиков. Подожди, пока какой-нибудь растает.') };
  if (radius < 20) return { kind: 'refused', reason: translateText('Для основания нужен ком побольше. Покатай его ещё.') };
  return { kind: 'new' };
}

/** Street evening by Moscow time, with a half-hour transition at each end. */
export function streetEvening(now = Date.now()): number {
  const moscow = new Date(now + 3 * 60 * 60 * 1000);
  const minutes = moscow.getUTCHours() * 60 + moscow.getUTCMinutes() + moscow.getUTCSeconds() / 60;
  const ramp = (start: number) => Math.max(0, Math.min(1, (minutes - start) / 30));
  // Darkens from 16:30 to 17:00, brightens from 08:00 to 08:30.
  if (minutes >= 16 * 60 + 30) return ramp(16 * 60 + 30);
  if (minutes < 8 * 60) return 1;
  return 1 - ramp(8 * 60);
}
