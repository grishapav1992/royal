import {JACKIE_GAME} from './jackieChan';
import { t as translateText, language } from '../i18n/index';
export type Cabinet = { id: string; name: string; subtitle: string; x: number; y: number; color: number; playable: boolean; hall?: 'arcade' | 'tables' | 'github'; wallet?: boolean; github?: boolean; defaultGameId?: string; collection?: CabinetCollection };

import { PENALTY_GAME } from './crLeo';
import { CARIBBEAN_GAME } from './caribbeanTreasures';
import { STUDIO_INFO } from './studioGames';
import { ACTIVE_CARD_GAME_IDS, CARD_GAME_NAMES, isCardGame, cardTableBounds } from './cardTables';
import type { Obstacle } from '../game/navigation';
import { LUELON_NEW_ZONE } from './clubLayout';
import {ACTIVE_STUDIO_GAMES, ARCADE_CABINET_SPECS, type CabinetCollection} from './arcadeCatalog';
// Shared positions keep rendering, collisions and server play status aligned.
export const CABINETS: Cabinet[] = [
  { id: 'royal-plinko', name: language === 'en' ? 'Veil of Night · Plinko' : 'Завеса ночи · Plinko', subtitle: language === 'en' ? 'Night magic · 12 rows · Three risks' : 'Магия ночи · 12 рядов · Три риска', x: 1890, y: 320, color: 0xeb91af, playable: true, wallet: true },
  {id:'github-crash', name:'LAST EXIT', subtitle:language==='en'?'Car chase · Take the exit':'Погоня · Успей уйти', x:0,y:0,color:0xd3b477,playable:true,hall:'arcade',github:true},
];

CABINETS.push({id:JACKIE_GAME,name:translateText('Гонконгский воин'),subtitle:translateText('Кунг-фу кино · Коллекция костюмов'),x:1560,y:1050,color:0xd9a356,playable:true,wallet:true,hall:'arcade'});
CABINETS.push({id:PENALTY_GAME,name:'CR vs. Leo',subtitle:translateText('Серия ударов · Пенальти и штрафные'),x:1380,y:1050,color:0xdce6ca,playable:true,wallet:true,hall:'arcade'});

const annexGames = [
  { id:'variant-triple-poker', name:translateText('Три карты: комбинация'), subtitle:translateText('Пара, флеш или стрит · Один расклад'), color:0xd6aaef },
  { id:'variant-blackjack-target', name:translateText('21: тройной расклад'), subtitle:translateText('Три карты · Выбери сумму'), color:0xf3ca77 },
];
CABINETS.push(...annexGames.map((game,index):Cabinet=>({...game,x:2250+index%3*180,y:410+Math.floor(index/3)*520,playable:true,wallet:true,hall:'arcade'})));

const studioOrder = ACTIVE_STUDIO_GAMES.filter(id=>id!=='studio-last-convoy');
const studioRows = [300,470,640,980,1150];
CABINETS.push(...studioOrder.map((id,index):Cabinet=>({id,name:id==='studio-velvet-reign'?'Velvet Reign':id==='studio-cosmic-escape'?'Cosmic Escape':id==='studio-caramel-carnival'?'Caramel Carnival':STUDIO_INFO[id].name,subtitle:id==='studio-caramel-carnival'?translateText('8+ в любом месте · Билеты и фестиваль'):STUDIO_INFO[id].subtitle,x:id==='studio-velvet-reign'?LUELON_NEW_ZONE.velvet.x:id==='studio-cosmic-escape'?LUELON_NEW_ZONE.cosmic.x:id==='studio-caramel-carnival'?LUELON_NEW_ZONE.caramel.x:3000+index%7*180,y:id==='studio-velvet-reign'?LUELON_NEW_ZONE.velvet.y:id==='studio-cosmic-escape'?LUELON_NEW_ZONE.cosmic.y:id==='studio-caramel-carnival'?LUELON_NEW_ZONE.caramel.y:studioRows[Math.floor(index/7)],color:STUDIO_INFO[id].color,playable:true,wallet:true,hall:'arcade'})));

CABINETS.push({id:'studio-last-convoy',name:translateText('Последний конвой'),subtitle:translateText('Каскады · Баррикады · Эвакуация'),x:4520,y:410,color:0x9ec6a0,playable:true,wallet:true,hall:'arcade'});
CABINETS.push({id:'flag-battle',name:translateText('Флажочки'),subtitle:translateText('12 / 24 / 48 стран · Один победитель'),x:1380,y:1050,color:0x78e5bc,playable:true,wallet:true,hall:'arcade'});
CABINETS.push({id:'studio-forest-heart',name:language==='en'?'Forest Heart':'Сердце леса',subtitle:language==='en'?'Living roots · One free turn · Four bonus pulses':'Живые корни · Один поворот · Четыре бонусных импульса',x:0,y:0,color:0x87d7bc,playable:true,wallet:true,hall:'arcade'});

// Every card variation has its own table and dealer on the card floor.
CABINETS.push(
  {id:'variant-duel',name:CARD_GAME_NAMES['variant-duel'],subtitle:translateText('Две карты · Выбери расстояние между рангами'),x:0,y:0,color:0x8ecba2,playable:true,wallet:true,hall:'github'},
  {id:'variant-war',name:CARD_GAME_NAMES['variant-war'],subtitle:translateText('Два фронта · Щит или атака'),x:0,y:0,color:0xc6a0ed,playable:true,wallet:true,hall:'github'},
);
export const CARD_DEALER_ROW = { y: 1040, xs: [1230, 1670, 2110, 2550] } as const;
ACTIVE_CARD_GAME_IDS.forEach((id,active)=>{
  const cabinet=CABINETS.find(item=>item.id===id)!;
  cabinet.hall='github';
  cabinet.x=CARD_DEALER_ROW.xs[active]!;cabinet.y=CARD_DEALER_ROW.y;
});

// A collection entry uses the existing Royal seats and the shared wallet.
CABINETS.push({id:'studio-wild-nudge',name:'Star Spin',subtitle:language==='en'?'Light or Dark side · Companions · Dovetail WILD':'Свет или Тьма · Коллекция героинь · Доводка WILD',x:0,y:0,color:0x83edff,playable:true,wallet:true,hall:'arcade'});
CABINETS.push({id:'studio-flooded-temple',name:language==='en'?'Flooded Temple':'Затопленный храм',subtitle:language==='en'?'5 × 3 · Cascades · Free spins':'5 × 3 · Каскады · Бесплатные вращения',x:0,y:0,color:0x58d2cd,playable:true,wallet:true,hall:'arcade'});
CABINETS.push({id:CARIBBEAN_GAME,name:'Карибские сокровища',subtitle:'Гигантские символы · Капитанский залп · Две тактики',x:0,y:0,color:0xd7a04a,playable:true,wallet:true,hall:'arcade'});

// Keep game descriptions available even when their game has no dedicated physical seat.
CABINETS.push({id:'royal-roulette',name:translateText('Рулетка'),subtitle:translateText('Европейская рулетка · Одно зеро'),x:0,y:0,color:0xd7b472,playable:true,wallet:true,hall:'arcade'});
export const GAME_CABINETS: readonly Cabinet[] = CABINETS.map(c=>({...c}));
for (let index = CABINETS.length - 1; index >= 0; index--) {
  if ((CABINETS[index].hall ?? 'arcade') === 'arcade') CABINETS.splice(index, 1);
}
let seat = 0;
for (const spec of ARCADE_CABINET_SPECS) {
  if (spec.collection !== 'royal') throw Error('Unsupported game collection');
  const number=++seat;
  const definition=GAME_CABINETS.find(c=>c.id===(spec.defaultGameId??spec.id))!;
  CABINETS.push({...definition,...spec,collection:spec.collection,hall:'arcade',playable:true,
    name:'Royal '+String(number).padStart(2,'0'),
    subtitle:translateText('Выбери игру в каталоге'),
  });
}

export const cabinetHall = (cabinet: Cabinet): 'arcade' | 'tables' | 'github' => cabinet.hall ?? 'arcade';
export const cabinetsInHall = (hall: string): Cabinet[] => CABINETS.filter(cabinet => cabinetHall(cabinet) === hall);
export const cabinetBounds = (cabinet: Cabinet): Obstacle => isCardGame(cabinet.id) ? cardTableBounds(cabinet) : {x:cabinet.x-47,y:cabinet.y-51,w:94,h:51};
