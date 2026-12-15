import test from 'node:test';
import assert from 'node:assert/strict';
import {collectionGames,isCollectionGame,ARCADE_CABINET_SPECS,isRetiredArcadeGame} from '../src/shared/arcadeCatalog';
import {CABINETS,GAME_CABINETS} from '../src/shared/cabinets';
import {gameModuleContract} from '../src/modules/GameModuleCatalog';
import {build} from 'esbuild';

test('European roulette opens from Royal seats as its existing independent wallet module',async()=>{
 assert.equal(collectionGames('royal').filter(id=>id==='royal-roulette').length,1);
 assert(!isCollectionGame('github','royal-roulette'));assert(!isRetiredArcadeGame('royal-roulette'));
 const game=GAME_CABINETS.find(game=>game.id==='royal-roulette');assert(game?.wallet);assert(!game?.demo);
 assert.deepEqual(gameModuleContract('royal-roulette'),{gameId:'royal-roulette',slug:'royal-roulette',apiVersion:1,rulesVersion:1,progressVersion:1});
 const seats=CABINETS.filter(c=>c.hall==='arcade').map(c=>c.id).sort();
 assert.deepEqual(seats,ARCADE_CABINET_SPECS.map(c=>c.id).sort());
 assert.equal(new Set(seats).size,seats.length);assert(!seats.includes('royal-roulette'));
 const bundle = await build({entryPoints:['src/ui/RoyalCatalogArtwork.ts'],bundle:true,format:'esm',
   write:false,loader:{'.webp':'dataurl'},logLevel:'silent'});
 const {royalCatalogArtwork} = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
 assert.equal(royalCatalogArtwork('royal-roulette'),'/assets/royal-roulette/cover.svg');
});
