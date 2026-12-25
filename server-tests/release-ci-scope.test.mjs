import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';
import {ciScope,edge,ciScopeFromGit,ciResult,qualifiedCiBase,pullRequestBase,selectGames,gameSelection,sourceOwners,policyGames,checkTools,GAME_SUITES,GATE_SUITE,QUALIFICATION_GAMES} from '../scripts/release-ci-scope.mjs';

const POLICY='scripts/game-math/rtp-policy.json',policy=JSON.parse(await readFile(POLICY,'utf8')),tools=await checkTools(process.cwd());
const select=(paths,{before=policy,after=policy,read=()=>null,registered}={})=>selectGames(paths,{before,after,tools,read,registered});
const none={everything:false,core:[],games:[],suites:[]};
async function fixture(t,name){
 const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises'),{resolve,dirname}=await import('node:path'),{git}=await import('../scripts/release.mjs');
 const parent=resolve('artifacts/work/release-ci-scope-'+name);await mkdir(parent,{recursive:true});const root=await mkdtemp(resolve(parent,'fixture-'));t.after(()=>rm(parent,{recursive:true,force:true}));
 git(root,['init','-q','-b','main']);git(root,['config','user.name','CI scope test']);git(root,['config','user.email','ci-scope@example.invalid']);
 const put=async(file,text)=>{await mkdir(dirname(resolve(root,file)),{recursive:true});await writeFile(resolve(root,file),text);};
 const commit=()=>{git(root,['add','.']);git(root,['commit','-qm','fixture']);return git(root,['rev-parse','HEAD']);};
 return {root,put,commit,git:args=>git(root,args)};
}

test('a push is compared with the newest main commit that passed, so an unfinished or failed run stays covered',async t=>{
 const f=await fixture(t,'base');
 await f.put('a','1');const first=f.commit();await f.put('a','2');const second=f.commit();await f.put('a','3');f.commit();
 const run=(head_sha,change={})=>({head_sha,status:'completed',conclusion:'success',event:'push',head_branch:'main',path:'.github/workflows/game-rtp.yml',...change});
 const base=runs=>qualifiedCiBase(f.root,'owner/repo','fixture',async()=>({ok:true,json:async()=>({workflow_runs:runs})}));
 assert.equal(await base([run(second),run(first)]),second);
 for(const change of [{status:'in_progress'},{conclusion:'failure'},{conclusion:'cancelled'},{event:'pull_request'},{path:'.github/workflows/other.yml'},{head_branch:'feature/fix'}])assert.equal(await base([run(second,change),run(first)]),first,JSON.stringify(change));
 assert.equal(await base([run('b'.repeat(40))]),null);
 assert.equal(await qualifiedCiBase(f.root,'owner/repo','',()=>{throw Error('Must not request without authentication');}),null);
 assert.equal(await qualifiedCiBase(f.root,'owner/repo','fixture',async()=>({ok:false})),null);
 assert.equal(await qualifiedCiBase(f.root,'owner/repo','fixture',async()=>{throw Error('Unavailable');}),null);
});
test('a pull request is compared with the main it was merged into, not with an older one',async t=>{
 const f=await fixture(t,'pull');
 await f.put('a','1');const old=f.commit();f.git(['switch','-qc','feature']);await f.put('b','1');f.commit();
 assert.equal(pullRequestBase(f.root,old),old);
 f.git(['switch','-q','main']);await f.put('games/other/entry.ts','1');const main=f.commit();f.git(['merge','-q','--no-ff','-m','merge','feature']);
 assert.equal(pullRequestBase(f.root,old),main);
});

test('the cent replay is required exactly when games were selected',()=>{
 for(const status of ['failure','cancelled','skipped',''])assert(!ciResult('app','success','success','skipped','success',status,'studio-heatwave'));
 assert(ciResult('app','success','success','skipped','success','success','all'));
 assert(ciResult('app','success','success','skipped','success','skipped',''));
 for(const status of ['failure','cancelled',''])assert(!ciResult('app','success','success','skipped','success',status,''));
});
test('the required result cannot pass a failed classifier, skipped required suite or unknown profile',()=>{
 assert(ciResult('app','success','success','skipped'));assert(ciResult('records','success','skipped','success'));assert(ciResult('docs','success','skipped','skipped'));
 for(const profile of ['app','records','docs','unknown'])for(const status of ['failure','cancelled','skipped',''])assert(!ciResult(profile,status,'success','success'));
 for(const status of ['failure','cancelled','skipped','']){assert(!ciResult('app','success',status,'success'));assert(!ciResult('records','success','success',status));}
 assert(!ciResult('unknown','success','success','success'));
});

test('a failed split release scope blocks the application profile and the skipped scope of a note stays valid',()=>{
 assert(ciResult('app','success','success','success','success'));
 for(const status of ['failure','cancelled','skipped',''])assert(!ciResult('app','success','success','success',status));
 assert(ciResult('records','success','skipped','success','skipped'));
 assert(ciResult('docs','success','skipped','skipped','skipped'));
});

test('ordinary notes and deployment records do not rebuild application or games',()=>{
 assert.equal(ciScope(['deployment/SERVER.md','docs/release-process.md','AGENTS.md']),'docs');
 assert.equal(ciScope(['docs/game-layout/heatwave-redesign/mockup/Main.dc.html','docs/game-layout/norse-concept/generation/bridge.json']),'docs');
 assert.equal(ciScope(['deployment/SERVER.md','deployment/releases/fix-v1/verification.json','deployment/releases/fix-v1/README.md']),'records');
});
test('server routing runs the split and release tool tests without the application suites and the RTP replay',async()=>{
 const {readFile,readdir}=await import('node:fs/promises');
 const tests=(await readdir('server-tests')).map(name=>'server-tests/'+name).filter(edge);
 for(const name of ['admin-path','client-ip-forwarding','mirror-previous-assets','mirror-publication-record'])assert(tests.includes(`server-tests/${name}.test.mjs`),name);
 const routing=['deployment/Caddyfile','deployment/Caddyfile.api','deployment/mirror-proxy/render-config.sh','deployment/mirror-proxy/publish-mirror.sh','deployment/mirror-proxy/domains.txt','deployment/mirror-proxy/README.md',...tests];
 for(const name of routing)assert.equal(ciScope([name]),'edge',name);
 assert.equal(ciScope([...routing,'deployment/SERVER.md','docs/split-deploy.md','deployment/releases/fix-v1/verification.json']),'edge');
 // One file of any other kind brings the full profile back.
 for(const extra of ['compose.yaml','compose.backend.yaml','compose.payments.yaml','.env.example','package.json','server/index.ts','server/admin/routes.ts','src/admin/main.ts','src/game/FloorLife.ts','scripts/build-application.mjs','server-tests/split-deploy.test.ts','games/example/entry.ts','deployment/maintenance/automatic-retention.py','deployment/finance/compose.mainnet.yaml','deployment/mirror-proxy/nested/run.sh','.github/workflows/mirror-publish.yml'])
  assert.equal(ciScope(['deployment/Caddyfile',extra]),'app',extra);
 assert(ciResult('edge','success','skipped','success','success','skipped'));
 for(const status of ['failure','cancelled','skipped','']){
  assert(!ciResult('edge',status,'skipped','success','success','skipped'));
  assert(!ciResult('edge','success','skipped',status,'success','skipped'));
  assert(!ciResult('edge','success','skipped','success',status,'skipped'));
 }
 const split=JSON.parse(await readFile('package.json','utf8')).scripts['test:split'].split(' ');
 // A routing test outside test:split would never run.
 for(const name of tests)assert(split.includes(name),name);
 for(const name of ['deployment/Caddyfile','deployment/mirror-proxy/render-config.sh'])assert(edge(name),name);
});
test('package.json joins a routing change only when nothing but the split test list differs',async t=>{
 const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises'),{resolve,dirname}=await import('node:path'),{git}=await import('../scripts/release.mjs');
 const parent=resolve('artifacts/work/release-ci-scope-edge');await mkdir(parent,{recursive:true});const root=await mkdtemp(resolve(parent,'fixture-'));t.after(()=>rm(parent,{recursive:true,force:true}));
 git(root,['init','-q']);git(root,['config','user.name','CI scope test']);git(root,['config','user.email','ci-scope@example.invalid']);
 const put=async(name,text)=>{await mkdir(dirname(resolve(root,name)),{recursive:true});await writeFile(resolve(root,name),text);};
 const commit=()=>{git(root,['add','.']);git(root,['commit','-qm','fixture']);return git(root,['rev-parse','HEAD']);};
 const list='node --import tsx --test server-tests/cors.test.ts',manifest=(split,extra={})=>JSON.stringify({dependencies:{pg:'1'},...extra,scripts:{build:'x','test:split':split}});
 await put('package.json',manifest(list));await put('deployment/Caddyfile','one');const base=commit();
 const change=async(files)=>{git(root,['reset','-q','--hard',base]);for(const [name,text] of Object.entries(files))await put(name,text);commit();return ciScopeFromGit(root,base);};
 const longer=list+' server-tests/mirror-new.test.mjs',routing={'deployment/Caddyfile':'two','server-tests/mirror-new.test.mjs':'x'};
 assert.equal(await change({...routing,'package.json':manifest(longer)}),'edge');
 assert.equal(await change({...routing,'package.json':manifest(longer,{dependencies:{pg:'2'}})}),'app');
 assert.equal(await change({...routing,'package.json':manifest('node evil.mjs')}),'app');
 assert.equal(await change({...routing,'package.json':'broken'}),'app');
 assert.equal(await change({...routing,'package.json':manifest(longer),'server/index.ts':'x'}),'app');
 assert.equal(await change({'package.json':manifest(longer)}),'app');
});
test('financial, game, contract, dependency, CI and unknown changes always check the application',()=>{
 for(const name of ['server/demoWallet.ts','server/auth.ts','server/games/math.ts','src/shared/gameStakes.ts','src/network/LobbyClient.ts','src/wallet/WalletClient.ts','src/modules/GameModuleLoader.ts','src/admin/Finance.ts','games/example/entry.ts','tests/fixtures/hall.ts','vite.config.ts','index.ts','scripts/check-game-rtp.mjs','package-lock.json','.github/workflows/game-rtp.yml','deployment/maintenance/cleanup-release-history.py','server-tests/game-wallet.test.ts','new-file','docs/proof.json','docs/game-math/qualifications/game-v1.json','docs/concepts/game/art.json','games/example/README.md'])assert.equal(ciScope(['deployment/SERVER.md',name]),'app',name);
 assert.equal(ciScope([]),'app');
});
test('missing, untrusted or unavailable Git baselines still check the application',()=>{
 for(const base of [undefined,'HEAD','0'.repeat(40),'a'.repeat(40),'bad\nHEAD'])assert.equal(ciScopeFromGit(process.cwd(),base),'app');
});

test('the real Git diff distinguishes records and treats moving executable code as an application change',async t=>{
 const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises'),{resolve,dirname}=await import('node:path'),{git}=await import('../scripts/release.mjs');
 const parent=resolve('artifacts/work/release-ci-scope-tests');await mkdir(parent,{recursive:true});const root=await mkdtemp(resolve(parent,'fixture-'));t.after(()=>rm(parent,{recursive:true,force:true}));
 git(root,['init','-q']);git(root,['config','user.name','CI scope test']);git(root,['config','user.email','ci-scope@example.invalid']);
 const put=async(name,text)=>{await mkdir(dirname(resolve(root,name)),{recursive:true});await writeFile(resolve(root,name),text);};
 const commit=()=>{git(root,['add','.']);git(root,['commit','-qm','fixture']);return git(root,['rev-parse','HEAD']);};
 await put('server/value.ts','export const value=1;');let base=commit();await put('deployment/SERVER.md','release record');commit();assert.equal(ciScopeFromGit(root,base),'docs');
 base=git(root,['rev-parse','HEAD']);await put('deployment/releases/test-v1/verification.json','{}');commit();assert.equal(ciScopeFromGit(root,base),'records');
 base=git(root,['rev-parse','HEAD']);git(root,['mv','server/value.ts','README.md']);commit();assert.equal(ciScopeFromGit(root,base),'app');
});

test('a change outside the games checks no game',()=>{
 for(const paths of [
  ['server/admin/routes.ts','src/admin/main.ts','src/shared/financeAdmin.ts','server/cash/play.ts','src/shared/chainCasino.ts'],
  ['server/authRoutes.ts','server/mail/authCodes.ts','src/ui/LoginForm.ts','tests/forest-heart.spec.ts','server-tests/rounding-finding.json','server/accounts.ts','server/database.ts'],
  ['server/chain-gateway/payouts.ts','server/payments/runtime.ts','.env.example','package.json','package-lock.json','vite.config.ts'],
  ['src/game/RoomScene.ts','src/shared/world.ts','public/assets/hall-tables/chair-v1.webp','src/style.css'],
  ['.github/workflows/game-rtp.yml','scripts/release-ci-scope.mjs','src/modules/GameModuleCatalog.ts'],
 ])assert.deepEqual(select(paths),none,paths.join());
});
test('a change of one game checks that game only',()=>{
 for(const [paths,games,suites] of [
  [['games/heatwave/HeatwaveGame.tsx'],[],[]],
  [['games/flooded-temple/assets/a.webp'],[],['temple']],
  [['src/shared/heatwaveMath.ts'],['studio-heatwave'],[]],
  [['server/games/floodedTempleCascade.ts'],['studio-flooded-temple'],['temple']],
  // The shared stake sampler imports these files, so many proofs list them. They still hold the rules of one game.
  [['src/shared/forestHeartMath.ts'],['studio-forest-heart'],['forest-heart']],
  [['src/shared/neopolisMath.ts'],['studio-neopolis'],['slot-balance']],
  [['server/caribbeanCrew.ts','src/style.css'],[],['caribbean']],
 ])assert.deepEqual(select(paths),{everything:false,core:[],games,suites},paths.join());
});
test('a change of the common mathematics or the checking tools checks every game',()=>{
 const suites=[GATE_SUITE,...Object.keys(GAME_SUITES)];
 for(const name of ['src/shared/gameStakes.ts','src/shared/roundPrecision.ts','server/demoExpansion.ts','server/demoWallet.ts','src/wallet/WalletClient.ts','scripts/game-math/rtp-gate.mjs','scripts/game-math/rtp-stakes.mjs','scripts/check-game-rtp.mjs','scripts/qualify-game-rtp.mjs','scripts/game-math/rtp-legacy-baseline.json'])
  assert.deepEqual(select(['server/admin/routes.ts',name]),{everything:true,core:[name],games:policyGames(policy),suites},name);
});
test('a new game checks only itself although it registers in the common files',()=>{
 const registered=name=>['server/demoExpansion.ts','src/shared/gameStakes.ts','scripts/game-math/rtp-stakes.mjs','src/shared/arcadeCatalog.ts','scripts/qualify-game-rtp.mjs'].includes(name)?new Set(['studio-heatwave']):null;
 const before=structuredClone(policy);for(const part of ['profiles','stakePolicies'])delete before[part]['studio-heatwave'];
 assert.deepEqual(select([POLICY,'src/shared/heatwaveMath.ts','server/demoExpansion.ts','src/shared/gameStakes.ts','scripts/game-math/rtp-stakes.mjs','src/shared/arcadeCatalog.ts','scripts/qualify-game-rtp.mjs','server-tests/game-stakes-admission.test.mjs'],{before,registered}),{everything:false,core:[],games:['studio-heatwave'],suites:[]});
 // Opening it later is one more registration of the same game.
 assert.deepEqual(select(['src/shared/arcadeCatalog.ts','server-tests/game-stakes-admission.test.mjs'],{registered}),{everything:false,core:[],games:['studio-heatwave'],suites:[]});
 // A shared change that is not a registration is a change of the common mathematics, with or without a new game.
 const mixed=select(['server/demoExpansion.ts','server/demoWallet.ts'],{before,registered});assert(mixed.everything);assert.deepEqual(mixed.core,['server/demoWallet.ts']);
});
test('a changed policy or proof result selects its game and refreshed source hashes do not',()=>{
 const after=structuredClone(policy);after.profiles['royal-roulette'].tolerance=.5;
 assert.deepEqual(select([POLICY],{after}).games,['royal-roulette']);
 const listed=structuredClone(policy);listed.profiles['royal-roulette'].sources.push('src/new.ts');
 assert.deepEqual(select([POLICY],{after:listed}).games,[]);
 const name=policy.profiles['royal-coins'].proof,read=result=>(side)=>JSON.stringify({results:side==='before'?1:result,sourceHashes:{a:side},policySha256:side,startedAt:side,completedAt:side});
 assert.deepEqual(select([name,'server/accounts.ts'],{read:read(1)}).games,[]);
 assert.deepEqual(select([name,'server/accounts.ts'],{read:read(2)}).games,['royal-coins']);
 assert.deepEqual(select([name],{read:side=>side==='after'?'{}':null}).games,['royal-coins']);
});
test('a missing or unreadable base checks every game',async()=>{
 for(const base of [undefined,null,'0'.repeat(40),'a'.repeat(40)]){const result=await gameSelection(process.cwd(),base);assert(result.everything);assert.deepEqual(result.games,policyGames(policy));assert(result.suites.includes(GATE_SUITE));}
});
test('the suites and the qualification matrix name registered games',()=>{
 const games=policyGames(policy);
 for(const game of [...QUALIFICATION_GAMES,...Object.values(GAME_SUITES).flatMap(suite=>suite.games)])assert(games.includes(game),game);
 const core=[...sourceOwners(policy)].filter(([,owners])=>owners.size>=10).map(([name])=>name);
 for(const name of core)assert(!/heartMath|neopolis|dracona|afterglow/i.test(name),name);
});

test('the workflow gates every game check by its selection and runs the general checks always',async()=>{
 const lines=(await readFile('.github/workflows/game-rtp.yml','utf8')).split('\n'),text=lines.join('\n');
 const always=[],suites={};let job='',gate='';
 for(const line of lines){
  const head=/^  ([\w-]+):$/.exec(line);if(head){job=head[1];gate='';continue;}
  if(!['application-checks','split-checks'].includes(job))continue;
  const condition=/^      - if: (.+)$/.exec(line);
  if(condition){gate=/^contains\(needs\.scope\.outputs\.suites, ',([\w-]+),'\)$/.exec(condition[1])?.[1];assert(gate,line);continue;}
  const run=/^(?:      - |        )run: (.+)$/.exec(line);
  if(run){if(gate)(suites[gate]??=[]).push(run[1]);else always.push(run[1]);}
  if(run||/^      - /.test(line))gate='';
 }
 assert.deepEqual(Object.keys(suites).sort(),[GATE_SUITE,...Object.keys(GAME_SUITES)].sort());
 for(const command of ['npm run test:release','npm run test:split','npm run test:work-sync'])assert(always.includes(command),command);
 assert(always.some(command=>command.includes('server-tests/game-wallet.test.ts')&&command.includes('server-tests/risk-limits.test.ts')));
 assert(!always.some(command=>/check:rtp|qualify:rtp|rtp-gate|math|playwright|forest-heart|temple|caribbean|cosmic|slot-balance/.test(command)));
 const condition=name=>new RegExp(`\\n  ${name}:\\n    needs: scope\\n    if: (.+)\\n`).exec(text)?.[1];
 assert.equal(condition('application-checks'),"needs.scope.outputs.profile == 'app'");
 assert.equal(condition('split-checks'),"needs.scope.outputs.profile == 'app' || needs.scope.outputs.profile == 'edge'");
 assert.equal(condition('release-records'),"needs.scope.outputs.profile == 'records' || needs.scope.outputs.profile == 'edge'");
 assert.equal(condition('rtp-replay'),"needs.scope.outputs.games != ''");
 assert.match(text,/run: npm run check:rtp -- --full --games "\$GAMES"\n/);
 assert.equal(text.match(/^      ROYAL_RTP_FULL: '0'$/gm)?.length,2);
 assert.match(text,/RELEASE_GAMES: \$\{\{ needs\.scope\.outputs\.games \}\}/);
 // Runs of different main commits neither queue nor cancel each other.
 assert.match(text,/group: release-build-\$\{\{ github\.event\.pull_request\.number \|\| github\.run_id \}\}/);
});
test('the qualification workflow wakes for every rule file of its games',async()=>{
 const text=await readFile('.github/workflows/game-rtp-qualification.yml','utf8');
 assert.match(text,/  qualify:\n    needs: scope\n    if: needs\.scope\.outputs\.games != '\[\]'\n/);
 assert.match(text,/game: \$\{\{ fromJSON\(needs\.scope\.outputs\.games\) \}\}/);
 const patterns=[...new Set([...text.matchAll(/^      - '([^']+)'$/gm)].map(match=>match[1]))].map(pattern=>new RegExp('^'+pattern.split('**').map(part=>part.split('*').map(value=>value.replace(/[.+?^${}()|[\]\\]/g,'\\$&')).join('[^/]*')).join('.*')+'$'));
 const missing=[...sourceOwners(policy)].filter(([name,games])=>[...games].some(game=>QUALIFICATION_GAMES.includes(game))&&/^(?:src|server|scripts)\//.test(name)&&select([name]).games.length&&!patterns.some(pattern=>pattern.test(name))).map(([name])=>name);
 assert.deepEqual(missing,[]);
});
