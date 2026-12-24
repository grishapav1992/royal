import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGameRtp } from './game-math/rtp-gate.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const result = await build({ entryPoints: [resolve(root, 'src/modules/GameModuleCatalog.ts')], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent' });
const { GAME_MODULES } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
const onProgress=process.argv.includes('--progress')?event=>console.error(JSON.stringify(event)):undefined;
// --full or ROYAL_RTP_FULL=1 recomputes every accepted cent; by default matching proofs keep their recorded replay.
const full=process.argv.includes('--full')||process.env.ROYAL_RTP_FULL==='1';
// --games a,b recomputes only the named games, --games all every game. Every other proof is still compared by hash.
const list=process.argv.indexOf('--games'),named=list<0?'all':process.argv[list+1]??'',fullGames=named==='all'?undefined:named.split(',').filter(Boolean);
if(fullGames){
 const policy=JSON.parse(await readFile(resolve(root,'scripts/game-math/rtp-policy.json'),'utf8'));
 const unknown=fullGames.filter(game=>!policy.profiles[game]&&!policy.stakePolicies?.[game]);
 if(!full||!fullGames.length||unknown.length)throw Error('--games needs --full and registered games'+(unknown.length?': '+unknown.join(', '):''));
}
console.log(JSON.stringify(await checkGameRtp(root, GAME_MODULES,undefined,{onProgress,full,fullGames})));
