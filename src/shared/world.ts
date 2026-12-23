import type { ChatChannel, ChatPlace } from './chat';
import { t as translateText } from '../i18n/index';
import { clubObstacles, LOUNGES } from './clubLayout';
import type { Obstacle } from '../game/navigation';
import type { Facing, MovementInput } from './movement';
import { BAR_SOLID, BAR_SERVICE, barPoint, PLANTS, plantBounds } from './furniture';
import { ACTIVITIES } from './activities';
import { CABINETS, cabinetsInHall, cabinetBounds } from './cabinets';
import { isCardGame } from './cardTables';
import { vault, under } from './obstacleKinds';
import { CARD_FLOOR_CLOSED } from './clubGeometry';
import type { GameReaction } from './cabinetSeating';
import type { CatAction } from './cat';
import type { MiraAttention } from './miraRoutine';
import { CAT_CARE } from './catCare';
import { STREET, STREET_DOOR, CASINO_EXIT, STREET_OBSTACLES } from './street';
import { ROOF, ROOF_OBSTACLES, ROOF_STAIRS, ROOF_STAIR_RETURN, STREET_ROOF_STAIRS } from './rooftop';
import { TOILET,TOILET_OBSTACLES,ROOF_TOILET,TOILET_WINDOW,TOILET_HALL_DOOR,CARD_TOILET_DOOR } from './toilet';
import {STAIR_WINDOW,atStairWindow,atCardWindow} from './stairWindow';
import { KIOSK_ONLY_DRINKS } from './streetPlay';
import { TOILET_CUBICLE_SEATS } from './toiletPlay';
import { DECOR_SEATS, floorDecorObstacles } from './floorDecor';
import { GAME_TABLES, tableSeat, tableSolid } from './gameTables';
export const PLAYER_SPEED = 155;
export const PLAYER_SPRINT_SPEED = PLAYER_SPEED * 1.75;
export const ROOM_CAPACITY = 30;
// New players fill rooms to ROOM_CAPACITY first; only when every room is full do they overflow up to this hard limit.
export const ROOM_OVERFLOW_CAPACITY = 35;
export const NPC_SPAWNS = [[350,300],[875,610],[365,531],[711,563],[100,350]] as const;
export type Seat = { hall?: HallId; id: string; kind: 'sofa' | 'bar' | 'bench' | 'cubicle' | 'table'; x: number; y: number; entry: { x: number; y: number }; facing: Facing };
export const SEATS: readonly Seat[] = [
  ...[49,134,214].map((x,i)=>({id:'bar-'+i,hall:'arcade' as const,kind:'bar' as const,...barPoint(x,211),entry:barPoint(x,253),facing:'up' as const})),
  ...LOUNGES.filter(lounge=>lounge.hall==='arcade').map((lounge,i)=>({id:i===0?'arcade-lounge':'arcade-lounge-'+(i+1),hall:lounge.hall,kind:'sofa' as const,x:lounge.x-30,y:lounge.y+10,entry:{x:lounge.x-30,y:lounge.y+40},facing:'down' as const})),
  ...(['tables','github'] as const).map(hall=>({id:hall+'-lounge',hall,kind:'sofa' as const,x:320,y:910,entry:{x:320,y:950},facing:'down' as const})),
  // Salon armchairs face the piano from both sides.
  ...DECOR_SEATS.map(seat=>({...seat,kind:'sofa' as const})),
  // Free restroom cubicles: the visitor sits in front of the bowl, the door closes for others.
  ...TOILET_CUBICLE_SEATS.map(seat=>({id:seat.id,hall:'toilet' as const,kind:'cubicle' as const,x:seat.x,y:seat.y,entry:seat.entry,facing:'down' as const})),
  // Two places at every game table. Only a match takes them, see server/pvp/room.ts.
  ...GAME_TABLES.flatMap(table=>([0,1] as const).map(side=>({...tableSeat(table,side),hall:'tables' as const,kind:'table' as const}))),
  // Roof benches seat three as well, in front of their backrest.
  ...ROOF.benches.flatMap((bench,b)=>[-55,0,55].map((dx,i)=>({id:`roof-bench-${b}-${i}`,hall:'roof' as const,kind:'bench' as const,x:bench.x+bench.w/2+dx,y:bench.y+bench.h-20,entry:{x:bench.x+bench.w/2+dx,y:bench.y+bench.h+40},facing:'down' as const}))),
  // Front street benches seat three; the seat sits in front of the backrest, the entry on the sidewalk.
  ...STREET.benches.filter(b=>b.y>500).flatMap((bench,b)=>[-40,0,40].map((dx,i)=>({id:`street-bench-${b}-${i}`,hall:'street' as const,kind:'bench' as const,x:bench.x+dx,y:bench.y-6,entry:{x:bench.x+dx,y:bench.y+40},facing:'down' as const}))),
];
export const BAR_APPROACH = barPoint(125,241);
export const ROOM_OBSTACLES: Obstacle[] = [
  ...CABINETS.map(cabinetBounds),
  ...PLANTS.map(plantBounds),
  BAR_SOLID,
  ACTIVITIES.hockey.bounds, ACTIVITIES.piano.bounds,
  ...SEATS.filter(s => s.kind === 'bar').map(s => ({x:s.x-18,y:s.y-15,w:36,h:30})),
];
export type HallId = 'arcade' | 'tables' | 'github' | 'street' | 'roof' | 'toilet';
export const HALLS = {
  arcade: { floor:1, name: translateText('Казино и бар'), number: '01', spawn: { x: 540, y: 590 } },
  tables: { floor:2, name: translateText('Игры на двоих'), number: '02', spawn: { x: 540, y: 590 } },
  github: { floor:3, name: translateText('Карточный салон'), number: '03', spawn: { x: 540, y: 590 } },
  roof: { floor:0, name: translateText('Крыша казино'), number: 'R', spawn: ROOF.spawn },
  toilet: { floor:0, name: translateText('Туалет'), number:'WC',spawn:TOILET.spawn },
  street: { floor:0, name: translateText('Улица казино'), number: '↗', spawn: STREET.spawn },
} as const;
export const HALL_DOORS = {
  street: STREET_DOOR,
  roof: ROOF_STAIRS,
  toilet: TOILET_WINDOW,
  arcade: { entry: { x: 900, y: 240 }, arrival: { x: 900, y: 290 }, facing: 'down', click: { x: 900, y: 107 }, left: 860, right: 940, top: 225, bottom: 247 },
  tables: { entry: { x: 900, y: 1300 }, arrival: { x: 900, y: 1250 }, facing: 'up', click: { x: 900, y: 1307 }, left: 860, right: 940, top: 1293, bottom: 1310 },
  github: { entry: { x: 900, y: 1300 }, arrival: { x: 900, y: 1250 }, facing: 'up', click: { x: 900, y: 1307 }, left: 860, right: 940, top: 1293, bottom: 1310 },
} as const;
export type HallDoor = typeof HALL_DOORS[HallId];
export const GITHUB_ROOM_DOOR = { entry: { x: 800, y: 240 }, arrival: { x: 800, y: 290 }, facing: 'down', click: { x: 800, y: 107 }, left: 760, right: 840, top: 225, bottom: 247 } as const;
export type ConnectedHallDoor = HallDoor | typeof GITHUB_ROOM_DOOR | typeof CASINO_EXIT | typeof STREET_ROOF_STAIRS | typeof ROOF_TOILET | typeof TOILET_HALL_DOOR | typeof CARD_TOILET_DOOR;
export type HallLink = { target: HallId; door: ConnectedHallDoor; arrival: ConnectedHallDoor };
export function hallLinks(hall: HallId): HallLink[] {
  if (hall === 'roof') return [{ target: 'street', door: ROOF_STAIRS, arrival: STREET_ROOF_STAIRS },{target:'toilet',door:ROOF_TOILET,arrival:TOILET_WINDOW}];
  if (hall === 'toilet') return [{target:'roof',door:TOILET_WINDOW,arrival:ROOF_TOILET},{target:'github',door:TOILET_HALL_DOOR,arrival:CARD_TOILET_DOOR}];
  if (hall === 'street') return [
    { target: 'arcade', door: STREET_DOOR, arrival: CASINO_EXIT },
    { target: 'roof', door: STREET_ROOF_STAIRS, arrival: ROOF_STAIRS },
  ];
  if (hall === 'arcade') return [
    { target: 'tables', door: HALL_DOORS.arcade, arrival: HALL_DOORS.tables },
    { target: 'street', door: CASINO_EXIT, arrival: STREET_DOOR },
  ];
  if (hall === 'github') return [{ target: 'tables', door: HALL_DOORS.github, arrival: GITHUB_ROOM_DOOR },{target:'toilet',door:CARD_TOILET_DOOR,arrival:TOILET_HALL_DOOR}];
  return [
    { target: 'arcade', door: HALL_DOORS.tables, arrival: HALL_DOORS.arcade },
    { target: 'github', door: GITHUB_ROOM_DOOR, arrival: HALL_DOORS.github },
  ];
}
export const isExteriorHall = (hall: string) => hall === 'street' || hall === 'roof';
export const isCasinoFloor = (hall:string) => hall === 'arcade' || hall === 'tables' || hall === 'github';

/** Player stair state is separate from the ground arrivals used by roaming actors. */
export function playerHallArrival(from:string,link:{target:HallId;arrival:{arrival:{x:number;y:number};facing:Facing}}){
  if(from==='github'&&link.target==='street')return STAIR_WINDOW.return;
  if(from==='roof'&&link.target==='street')return ROOF_STAIR_RETURN;
  return {...link.arrival.arrival,facing:link.arrival.facing,stairStep:0,stairDirection:1};
}

/** Explicit window interaction never turns ordinary stair movement into a floor change. */
export function stairWindowLink(p:{hall:string;x:number;y:number;stairStep?:number}):{target:HallId;arrival:{arrival:{x:number;y:number};facing:Facing}}|undefined{
  if(atStairWindow(p))return {target:'github',arrival:{arrival:STAIR_WINDOW.arrival,facing:'down'}};
  if(atCardWindow(p))return {target:'street',arrival:{arrival:STAIR_WINDOW.landing,facing:'down'}};
}

/** First real doorway on a shortest route, also used by security and the cat. */
export function hallLinkToward(from: HallId, target: HallId): HallLink | undefined {
  const queue = hallLinks(from).map(first => ({ hall: first.target, first }));
  const seen = new Set<HallId>([from]);
  for (let i = 0; i < queue.length; i++) {
    const step = queue[i];
    if (step.hall === target) return step.first;
    if (seen.has(step.hall)) continue;
    seen.add(step.hall);
    for (const link of hallLinks(step.hall)) if (!seen.has(link.target)) queue.push({ hall: link.target, first: step.first });
  }
}

export function hallLinkAt(p: { x: number; y: number; hall: string }): HallLink | undefined {
  if (!Object.hasOwn(HALLS, p.hall)) return;
  return hallLinks(p.hall as HallId).find(({ door }) => p.x >= door.left && p.x <= door.right && p.y >= door.top && p.y <= door.bottom);
}
export const inHallDoor = (p: {x:number;y:number;hall:string}) => {
  return Boolean(hallLinkAt(p));
};
export const otherHall = (hall:string): HallId => hall==='toilet'?'roof':hall==='roof'?'street':hall==='arcade'||hall==='github'?'tables':'arcade';
export const activityHall = (id: string): HallId => id === 'piano' ? 'arcade' : ['durak','transfer-durak','crazy-eights'].includes(id) ? 'github' : 'tables';
export const hallObstacles = (hall?: string): Obstacle[] => hall === 'toilet' ? TOILET_OBSTACLES : hall === 'roof' ? ROOF_OBSTACLES : hall === 'street' ? STREET_OBSTACLES : hall === 'arcade' ? ARCADE_OBSTACLES : hall === 'tables' ? TABLE_OBSTACLES : hall === 'github' ? GITHUB_OBSTACLES : ROOM_OBSTACLES;
// Jumps clear cabinets and low furniture, slides pass under game tables. See obstacleKinds.
const cabinetObstacle = (cabinet: typeof CABINETS[number]) => (isCardGame(cabinet.id) ? under : vault)(cabinetBounds(cabinet));
const GITHUB_OBSTACLES = [{...CARD_FLOOR_CLOSED}, ...clubObstacles('github'), ...floorDecorObstacles('github'), ...cabinetsInHall('github').map(cabinetObstacle), under(ACTIVITIES.durak.bounds), under(ACTIVITIES['transfer-durak'].bounds), under(ACTIVITIES['crazy-eights'].bounds)];
const ARCADE_OBSTACLES = [
  ...clubObstacles('arcade'),
  ...cabinetsInHall('arcade').map(cabinetObstacle),
  BAR_SOLID, ACTIVITIES.piano.bounds, vault(CAT_CARE.scratcher.bounds),
  ...floorDecorObstacles('arcade'),
];
const TABLE_OBSTACLES = [
  ...clubObstacles('tables'),
  ...cabinetsInHall('tables').map(cabinetObstacle),
  ...GAME_TABLES.map(table=>under(tableSolid(table))), vault(ACTIVITIES['mortal-kombat'].bounds), under(ACTIVITIES['tsu-e-fa'].bounds), ...PLANTS.map(plant=>vault(plantBounds(plant))),
  ...floorDecorObstacles('tables'),
];
export const DRINKS = [
  { id: 'lemonade', name: translateText('Лимонад'), description: translateText('Лимон, мята и пузырьки · без алкоголя'), color: '#d6ed88', strength: 0 },
  { id: 'coffee', name: translateText('Кофе'), description: translateText('Горячий кофе · без алкоголя'), color: '#d5af8a', strength: 0 },
  { id: 'berry', name: translateText('Ягодный микс'), description: translateText('Ягодный напиток со льдом · без алкоголя'), color: '#e39bb8', strength: 0 },
  { id: 'beer', name: translateText('Пиво'), description: translateText('Холодное светлое · лёгкое опьянение'), color: '#e7bb5b', strength: .18 },
  { id: 'wine', name: translateText('Вино'), description: translateText('Красное сухое · средняя крепость'), color: '#b74f71', strength: .26 },
  { id: 'whisky', name: translateText('Виски'), description: translateText('Янтарный виски со льдом · крепкий'), color: '#ce884a', strength: .38 },
  { id: 'cocktail', name: translateText('Коктейль «Рояль»'), description: translateText('Цитрус, ром и лёд · средняя крепость'), color: '#cc81b4', strength: .30 },
] as const;
export const ALL_DRINKS = [...DRINKS, ...KIOSK_ONLY_DRINKS] as const;
export const atBar = (p: { x: number; y: number }) => p.x >= BAR_SERVICE.x && p.x <= BAR_SERVICE.x+BAR_SERVICE.w && p.y >= BAR_SERVICE.y && p.y <= BAR_SERVICE.y+BAR_SERVICE.h;
export type PlayerAction = 'idle' | 'sit' | 'drink';
export type PlayerView = { leapDebt?: number; leapSerial?: number; leapKind?: string; leapFromX?: number; leapFromY?: number; emote?: string; emoteUntil?: number; snowballs?: number; snowFight?: boolean; snowHitUntil?: number; snowRoll?: number; stairStep?: number;stairDirection?:number; security?: string; level?: number; id: string; hall: HallId; hallRevision: number; name: string; x: number; y: number; skin: number; appearance?: string; facing: 'up' | 'down' | 'left' | 'right'; moving: boolean; connected: boolean; playing: boolean; cabinet?: string; gameReaction?: string; gameReactionUntil?: number; activity?: string; ears?: boolean; seat: string; action: PlayerAction; drink: string; actionUntil: number; soberAt: number; inputSeq: number };
export type ChatMessage = { id: string; senderId: string; name: string; text: string; time: number; system?: boolean; requestId?: string; visitId?: number; channel?: ChatChannel; place?: ChatPlace };
export type NetworkCommands = { street?: (type: string, value?: unknown) => boolean; recover?: () => Promise<boolean>; miraAttention?: (phase: MiraAttention) => void; stairWindow?: () => void; elevator?: (target: HallId) => Promise<boolean>; cat?: (action: CatAction) => void; inputs: (inputs: MovementInput[]) => void; move: (x: number, y: number) => void; target: (x: number, y: number) => void; stop: () => void; sit: (seat: string) => void; stand: () => void; drink: (drink: string) => void; cabinetPlay?: (id: string) => Promise<boolean>; cabinetLeave?: () => void; cabinetReaction?: (id: string, reaction: GameReaction) => void };
