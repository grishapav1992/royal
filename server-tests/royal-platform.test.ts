import test from 'node:test';
import assert from 'node:assert/strict';
import { CABINETS, cabinetsInHall } from '../src/shared/cabinets';
import { ARCADE_GITHUB_GAMES, ARCADE_CABINET_SPECS, ROYAL_COLLECTION_GAMES, ROYAL_PLATFORM_GAMES, collectionGames, isCollectionGame, isUnpublishedArcadeGame } from '../src/shared/arcadeCatalog';
import { BOUNDS } from '../src/shared/clubGeometry';
import { CLUB_ZONES } from '../src/shared/clubLayout';
import { cabinetSeat } from '../src/shared/cabinetSeating';
import { gameModuleContract, DRAGON_PATH, HEATWAVE, MIRA_BAR, THUNDER_HALL, DEAD_OR_GOLD } from '../src/modules/GameModuleCatalog';
import { isExpansionGame } from '../src/shared/casinoExpansion';
import { usesGameStakes } from '../src/shared/gameStakes';

test('thirteen collection seats keep Royal and GitHub separate on the common USDT wallet', () => {
  const cabinets=cabinetsInHall('arcade');
  assert.equal(cabinets.length,13);
  assert.equal(new Set(CABINETS.map(c=>c.id)).size,CABINETS.length);
  for(const [collection,count] of Object.entries({royal:13,github:0,casinoapipro:0,luelon:0})) {
    assert.equal(cabinets.filter(c=>c.collection===collection).length,count);
  }
  for(const c of cabinets){
    assert.ok(gameModuleContract(c.defaultGameId??c.id));
    assert.equal(c.demo,c.collection==='luelon');
    assert.equal(c.provider,c.collection==='casinoapipro');
  }
  assert.equal(new Set(cabinets.map(c=>`${cabinetSeat(c).x},${cabinetSeat(c).y}`)).size,13);
  assert.ok(CABINETS.filter(c=>c.hall==='github').every(c=>!c.collection&&!c.defaultGameId));
});

test('the source collections are disjoint, complete and prohibit cross-collection launches',()=>{
  assert.deepEqual([...ROYAL_COLLECTION_GAMES,...ARCADE_GITHUB_GAMES].sort(),[...ROYAL_PLATFORM_GAMES].sort());
  assert.equal(new Set(ROYAL_PLATFORM_GAMES).size,ROYAL_PLATFORM_GAMES.length);
  assert.equal(ARCADE_GITHUB_GAMES.length,0);
  assert.equal(ROYAL_PLATFORM_GAMES.includes('studio-neopolis'),true);
  assert.deepEqual(collectionGames('casinoapipro'),[]);
  for(const source of ['royal','github','casinoapipro'] as const){
    for(const id of collectionGames(source)) {
      assert.ok(gameModuleContract(id));assert.ok(isCollectionGame(source,id));
      for(const other of ['royal','github','casinoapipro'] as const)if(source!==other)assert.equal(isCollectionGame(other,id),false);
    }
    for(const id of ['luelon','variant-double-mines','github-blackjack','hockey'])assert.equal(isCollectionGame(source,id),false);
  }
});

test('Путь дракона зарегистрирован для виртуальных ставок только в Royal', () => {
  const id = DRAGON_PATH.gameId;
  assert.equal(collectionGames('royal').filter(game => game === id).length, 1);
  assert.equal(isCollectionGame('github', id), false);
  assert.equal(isCollectionGame('casinoapipro', id), false);
  assert.equal(usesGameStakes(id), true);
  assert.equal(isExpansionGame(id), true);
  assert.ok(gameModuleContract(id));
});

test('HEATWAVE is a virtual-stake choice only in the Royal collection and no longer closed', () => {
  const id = HEATWAVE.gameId;
  assert.equal(collectionGames('royal').filter(game => game === id).length, 1);
  assert.equal(isCollectionGame('github', id), false);
  assert.equal(isCollectionGame('casinoapipro', id), false);
  assert.equal(isUnpublishedArcadeGame(id), false);
  assert.equal(isUnpublishedArcadeGame('flag-tote'), true);
  assert.equal(usesGameStakes(id), true);
  assert.equal(isExpansionGame(id), true);
  assert.ok(gameModuleContract(id));
});

test('«Бар Миры» is a virtual-stake choice only in the Royal collection and open to new rounds', () => {
  const id = MIRA_BAR.gameId;
  assert.equal(collectionGames('royal').filter(game => game === id).length, 1);
  assert.equal(isCollectionGame('github', id), false);
  assert.equal(isCollectionGame('casinoapipro', id), false);
  assert.equal(isUnpublishedArcadeGame(id), false);
  assert.equal(usesGameStakes(id), true);
  assert.equal(isExpansionGame(id), true);
  assert.ok(gameModuleContract(id));
});

test('«Чертог грома» is a virtual-stake choice only in the Royal collection and open to new rounds', () => {
  const id = THUNDER_HALL.gameId;
  assert.equal(collectionGames('royal').filter(game => game === id).length, 1);
  assert.equal(isCollectionGame('github', id), false);
  assert.equal(isCollectionGame('casinoapipro', id), false);
  assert.equal(isUnpublishedArcadeGame(id), false);
  assert.equal(usesGameStakes(id), true);
  assert.equal(isExpansionGame(id), true);
  assert.ok(gameModuleContract(id));
});

test('DEAD OR GOLD opens only in Royal, with the shared wallet and no extra seat', () => {
  const id = DEAD_OR_GOLD.gameId;
  assert.equal(collectionGames('royal').filter(game => game === id).length, 1);
  assert.equal(isCollectionGame('github',id), false);
  assert.equal(isCollectionGame('casinoapipro',id), false);
  assert.equal(isUnpublishedArcadeGame(id), false);
  assert.equal(isUnpublishedArcadeGame('flag-tote'), true);
  assert.equal(usesGameStakes(id), true);
  assert.equal(isExpansionGame(id), true);
  assert.equal(gameModuleContract(id)?.slug, 'dead-or-gold');
  assert(!ARCADE_CABINET_SPECS.some(seat => seat.id === id || seat.defaultGameId === id));
});

test('Royal cabinets keep their row placement and all entries remain inside the hall',()=>{
  const zone=CLUB_ZONES.arcade.find(z=>z.name==='ROYAL · НАШИ ИГРЫ')!;assert.ok(zone);
  for(const spec of ARCADE_CABINET_SPECS.filter(c=>c.collection==='royal')) {
    const cabinet=cabinetsInHall('arcade').find(c=>c.id===spec.id)!;
    const {entry}=cabinetSeat(cabinet);
    assert.ok(spec.x-49>zone.x&&spec.x+49<zone.x+zone.w);
    assert.ok(spec.y-142>zone.y&&entry.y<=BOUNDS.bottom);
    if(spec.id==='original-jackie-chan')assert.ok(spec.y>zone.y+zone.h);
    else assert.ok(entry.y<zone.y+zone.h);
  }
});
