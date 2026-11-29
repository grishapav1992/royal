import test from 'node:test';
import assert from 'node:assert/strict';
import {projectedModuleContract} from '../scripts/module-source-projection.mjs';
const current={slug:'girlhub',gameId:'studio-afterglow',apiVersion:1,rulesVersion:2,progressVersion:4};
const previous={...current,progressVersion:3},contract={apiVersion:1,rulesVersion:2,progressVersion:3};
test('an unchanged contract needs no compatibility override',()=>assert.deepEqual(projectedModuleContract(current,current),current));
test('an older progress contract must be explicitly pinned to production',()=>{
 assert.deepEqual(projectedModuleContract(current,previous,{[current.gameId]:contract}),previous);
 for(const target of [undefined,{}, {[current.gameId]:{...contract,progressVersion:2}}, {[current.gameId]:{...contract,extra:true}}])assert.throws(()=>projectedModuleContract(current,previous,target));
});
test('compatibility projection cannot change identity, API, rules or advance progress',()=>{
 for(const patch of [{slug:'other'},{gameId:'other'},{apiVersion:2},{rulesVersion:1},{progressVersion:5},{progressVersion:0}])assert.throws(()=>projectedModuleContract(current,{...previous,...patch},{[current.gameId]:contract}));
});
test('the projected catalogue reads its shared imports only from the reviewed projection',async()=>{
 const {moduleProjectionCatalog}=await import('../scripts/module-source-projection.mjs');
 const files={
  'src/modules/GameModuleCatalog.ts':"import { DRAGON } from '../shared/dragonPathProtocol.ts';\nexport const GAME_MODULES=[{gameId:DRAGON,slug:'dragon'}] as const;\n",
  'src/shared/dragonPathProtocol.ts':"import type { Win } from './dragonPathMath.ts';\nexport const DRAGON='panda-dragon-preview';\nexport type W=Win;\n",
 };
 const reader=listed=>({read:name=>{assert(Object.hasOwn(listed,name),'Unreviewed projected host input: '+name);return Buffer.from(listed[name]);}});
 assert.deepEqual(await moduleProjectionCatalog(reader(files)),[{gameId:'panda-dragon-preview',slug:'dragon'}]);
 await assert.rejects(moduleProjectionCatalog(reader({'src/modules/GameModuleCatalog.ts':files['src/modules/GameModuleCatalog.ts']})),/Unreviewed projected host input/);
 for(const source of ["import 'node:fs';export const GAME_MODULES=[];","import {x} from '../ui/Thing.ts';export const GAME_MODULES=[x];"])
  await assert.rejects(moduleProjectionCatalog(reader({'src/modules/GameModuleCatalog.ts':source,'src/ui/Thing.ts':'export const x=1;'})),/imports code/);
});
