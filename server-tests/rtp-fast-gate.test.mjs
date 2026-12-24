import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkGameRtp} from '../scripts/game-math/rtp-gate.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const result=await build({entryPoints:[resolve(root,'src/modules/GameModuleCatalog.ts')],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});
const {GAME_MODULES}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));

test('a build checks every proof hash but keeps the recorded cent replay of unchanged games',async()=>{
  const started=performance.now(),fast=await checkGameRtp(root,GAME_MODULES,undefined,{full:false});
  assert.equal(fast.recomputedManualStakes,false);assert(fast.verified>0);assert(fast.stakePoliciesVerified>0);
  assert(performance.now()-started<60000,'The fast gate must not replay every accepted cent');
});

test('a recomputation limited to named games replays only them and still compares every proof',async()=>{
  const events=[],part=await checkGameRtp(root,GAME_MODULES,undefined,{full:true,fullGames:['royal-coins'],onProgress:event=>events.push(event)});
  const fast=await checkGameRtp(root,GAME_MODULES,undefined,{full:false});
  assert.deepEqual(part.recomputedGames,['royal-coins']);assert.equal(part.verified,fast.verified);assert.equal(part.stakePoliciesVerified,fast.stakePoliciesVerified);
  assert(events.length>0);
});
