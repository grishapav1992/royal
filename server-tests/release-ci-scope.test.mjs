import test from 'node:test';import assert from 'node:assert/strict';
import {ciScope,edge,ciScopeFromGit,ciResult,qualifiedCiBase,clientBlockers,moduleReach,codeReach,confirmClient,fullOnlyEntries,FULL_ONLY_RUNS,REPLAY_RUN,GAME_SUITES,suiteReach,selectSuites,fullSuites,qualificationReach,needsQualification,qualificationNeeded} from '../scripts/release-ci-scope.mjs';

test('a release note cannot bypass a pending or unverified preceding code commit',async()=>{
 const base='a'.repeat(40),run={head_sha:base,status:'completed',conclusion:'success',event:'push',head_branch:'main',path:'.github/workflows/game-rtp.yml'};
 const response=value=>async()=>({ok:true,json:async()=>({workflow_runs:[value]})});
 assert(await qualifiedCiBase(base,'owner/repo','fixture',response(run)));
 for(const change of [{head_sha:'b'.repeat(40)},{status:'in_progress'},{conclusion:'failure'},{event:'pull_request'},{path:'.github/workflows/other.yml'},{head_branch:'feature/fix'}])assert(!await qualifiedCiBase(base,'owner/repo','fixture',response({...run,...change})));
 assert(!await qualifiedCiBase(base,'owner/repo','',()=>{throw Error('Must not request without authentication');}));
 assert(!await qualifiedCiBase(base,'owner/repo','fixture',async()=>({ok:false})));
 assert(!await qualifiedCiBase(base,'owner/repo','fixture',async()=>{throw Error('Unavailable');}));
});

test('the full profile requires the single RTP replay and the client profile does not run it',()=>{
 assert(ciResult('full','success','success','skipped','success','success'));
 for(const status of ['failure','cancelled','skipped',''])assert(!ciResult('full','success','success','skipped','success',status));
 assert(ciResult('client','success','success','skipped','success','skipped'));
});

test('the client profile requires the application and split builds and nothing else',()=>{
 assert(ciResult('client','success','success','skipped','success'));
 for(const status of ['failure','cancelled','skipped',''])for(const [app,split] of [[status,'success'],['success',status]])assert(!ciResult('client','success',app,'skipped',split));
 for(const status of ['failure','cancelled','skipped',''])assert(!ciResult('client',status,'success','skipped','success'));
});

test('the required result cannot pass a failed classifier, skipped required suite or unknown profile',()=>{
 assert(ciResult('full','success','success','skipped'));assert(ciResult('records','success','skipped','success'));assert(ciResult('docs','success','skipped','skipped'));
 for(const profile of ['full','records','docs','unknown'])for(const status of ['failure','cancelled','skipped',''])assert(!ciResult(profile,status,'success','success'));
 for(const status of ['failure','cancelled','skipped','']){assert(!ciResult('full','success',status,'success'));assert(!ciResult('records','success','success',status));}
 assert(!ciResult('unknown','success','success','success'));
});

test('a failed split release scope blocks the full profile and the skipped scope of a note stays valid',()=>{
 assert(ciResult('full','success','success','success','success'));
 for(const status of ['failure','cancelled','skipped',''])assert(!ciResult('full','success','success','success',status));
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
  assert.equal(ciScope(['deployment/Caddyfile',extra]),'full',extra);
 assert(ciResult('edge','success','skipped','success','success','skipped'));
 for(const status of ['failure','cancelled','skipped','']){
  assert(!ciResult('edge',status,'skipped','success','success','skipped'));
  assert(!ciResult('edge','success','skipped',status,'success','skipped'));
  assert(!ciResult('edge','success','skipped','success',status,'skipped'));
 }
 const split=JSON.parse(await readFile('package.json','utf8')).scripts['test:split'].split(' ');
 // A routing test outside test:split would never run.
 for(const name of tests)assert(split.includes(name),name);
 // Neither the builds nor the wallet, game and RTP suites read a routing file.
 const reach=await codeReach(process.cwd());
 for(const name of ['deployment/Caddyfile','deployment/mirror-proxy/render-config.sh'])assert(edge(name)&&!reach.has(name),name);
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
 assert.equal(await change({...routing,'package.json':manifest(longer,{dependencies:{pg:'2'}})}),'full');
 assert.equal(await change({...routing,'package.json':manifest('node evil.mjs')}),'full');
 assert.equal(await change({...routing,'package.json':'broken'}),'full');
 assert.equal(await change({...routing,'package.json':manifest(longer),'server/index.ts':'x'}),'full');
 assert.equal(await change({'package.json':manifest(longer)}),'full');
});
test('financial, game, contract, dependency, CI and unknown changes always retain full checks',()=>{
 for(const name of ['server/demoWallet.ts','server/auth.ts','server/games/math.ts','src/shared/gameStakes.ts','src/network/LobbyClient.ts','src/wallet/WalletClient.ts','src/modules/GameModuleLoader.ts','src/admin/Finance.ts','games/example/entry.ts','tests/fixtures/hall.ts','vite.config.ts','index.ts','scripts/check-game-rtp.mjs','package-lock.json','.github/workflows/game-rtp.yml','deployment/maintenance/cleanup-release-history.py','server-tests/game-wallet.test.ts','new-file','docs/proof.json','docs/game-math/qualifications/game-v1.json','docs/concepts/game/art.json','games/example/README.md'])assert.equal(ciScope(['deployment/SERVER.md',name]),'full',name);
 assert.equal(ciScope([]),'full');
});
test('missing, untrusted or unavailable Git baselines fail closed to the full matrix',()=>{
 for(const base of [undefined,'HEAD','0'.repeat(40),'a'.repeat(40),'bad\nHEAD'])assert.equal(ciScopeFromGit(process.cwd(),base),'full');
});

test('the real Git diff distinguishes records and treats moving executable code as a full change',async t=>{
 const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises'),{resolve,dirname}=await import('node:path'),{git}=await import('../scripts/release.mjs');
 const parent=resolve('artifacts/work/release-ci-scope-tests');await mkdir(parent,{recursive:true});const root=await mkdtemp(resolve(parent,'fixture-'));t.after(()=>rm(parent,{recursive:true,force:true}));
 git(root,['init','-q']);git(root,['config','user.name','CI scope test']);git(root,['config','user.email','ci-scope@example.invalid']);
 const put=async(name,text)=>{await mkdir(dirname(resolve(root,name)),{recursive:true});await writeFile(resolve(root,name),text);};
 const commit=()=>{git(root,['add','.']);git(root,['commit','-qm','fixture']);return git(root,['rev-parse','HEAD']);};
 await put('server/value.ts','export const value=1;');let base=commit();await put('deployment/SERVER.md','release record');commit();assert.equal(ciScopeFromGit(root,base),'docs');
 base=git(root,['rev-parse','HEAD']);await put('deployment/releases/test-v1/verification.json','{}');commit();assert.equal(ciScopeFromGit(root,base),'records');
 base=git(root,['rev-parse','HEAD']);git(root,['mv','server/value.ts','README.md']);commit();assert.equal(ciScopeFromGit(root,base),'full');
});

test('hall code, media and browser tests are only client candidates, a record or protected path keeps the full profile',()=>{
 for(const paths of [['src/game/FloorLife.ts'],['src/ui/ClubMap.ts','src/style.css','public/assets/royal-bar/counter.webp'],['index.html'],['tests/floors-life.spec.ts','tests/play-helpers.ts'],['src/game/FloorLife.ts','deployment/SERVER.md','docs/game-layout/hall/mockup.html']])
  assert.equal(ciScope(paths),'client',paths.join());
 for(const extra of ['deployment/releases/hall-v1/verification.json','deployment/releases/hall-v1/prepare.mjs','src/shared/clubLayout.ts','src/network/apiBase.ts','server/LobbyRoom.ts','package.json','server-tests/hall.test.ts'])
  assert.equal(ciScope(['src/game/FloorLife.ts',extra]),'full',extra);
});

test('a client candidate touching a module, a bridge, the server, a full-profile test or a media prefix is blocked',()=>{
 const reach=new Map([['src/ui/slotKit/SlotDialog.ts','game module a'],['public/assets/wild-nudge/','media of game module b'],['public/assets/heatwave/symbol-','media of game module c'],
  ['src/i18n/en.ts','host code that game modules call'],['src/game/navigation.ts','server build'],['tests/entry-mode.ts','full-profile test'],['src/ui/importedMotion','read by full-profile test']]);
 assert.deepEqual(clientBlockers(['src/game/FloorLife.ts','public/assets/royal-bar/a.webp','deployment/SERVER.md','src/ui/slotKit/SlotDialog.tsx','src/i18n/en.ts.bak'],reach),[]);
 for(const name of ['src/ui/slotKit/SlotDialog.ts','public/assets/wild-nudge/reels/a.webp','public/assets/heatwave/symbol-7.webp','src/i18n/en.ts','src/game/navigation.ts','tests/entry-mode.ts','src/ui/importedMotion/Audio.ts'])
  assert.deepEqual(clientBlockers(['src/game/FloorLife.ts',name],reach).map(row=>row.name),[name],name);
 assert.deepEqual(clientBlockers(['src/game/FloorLife.ts','scripts/x.mjs'],new Map()).map(row=>row.reason),['outside the client profile']);
});

test('module reach reads every built module and fails closed on a missing proof',async t=>{
 const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises'),{resolve}=await import('node:path');
 const parent=resolve('artifacts/work/release-ci-scope-modules');await mkdir(parent,{recursive:true});t.after(()=>rm(parent,{recursive:true,force:true}));
 const root=await mkdtemp(resolve(parent,'fixture-'));await mkdir(resolve(root,'module-build'));
 const save=(name,value)=>writeFile(resolve(root,'module-build',name),JSON.stringify(value));
 await save('build-report.json',{games:[{gameId:'studio-a'},{gameId:'studio-b'}]});
 await save('a-proof.json',{gameId:'studio-a',sourceFiles:{'games/a/entry.ts':'x','src/ui/ActivityGameView.ts':'y'},assetRoots:['a'],mediaReferences:['b/symbol-'],assetFiles:[]});
 await assert.rejects(moduleReach(root),/Missing module proof: studio-b/);
 await save('b-proof.json',{gameId:'studio-b',sourceFiles:{'src/i18n/en.ts':'z'}});
 const reach=await moduleReach(root);
 for(const name of ['src/ui/ActivityGameView.ts','src/i18n/en.ts','public/assets/a/','public/assets/b/symbol-'])assert(reach.has(name),name);
 await save('build-report.json',{games:[]});await assert.rejects(moduleReach(root),/lists no games/);
});

test('the real host bridges, server build, full-profile tests and RTP sources are reached',async()=>{
 const reach=await codeReach(process.cwd());
 assert.match(reach.get('src/i18n/en.ts'),/host code that game modules call|server build/);
 assert.equal(reach.get('src/game/GameAudio.ts'),'host code that game modules call');
 assert(reach.has('src/game/navigation.ts'));
 for(const name of ['tests/forest-heart.spec.ts','tests/entry-mode.ts','server-tests/game-wallet.test.ts','scripts/forest-heart-preview.ts'])assert(reach.has(name),name);
 assert.equal(reach.get('src/ui/volcanicPlinkoModel.ts')?.startsWith('RTP source')||reach.has('src/ui/volcanicPlinkoModel.ts'),true);
});

test('the classifier knows every step the full profile alone runs and the workflow gates exactly those steps',async()=>{
 const {readFile}=await import('node:fs/promises');
 const lines=(await readFile('.github/workflows/game-rtp.yml','utf8')).split('\n');
 const gated=[],kept=[],suiteOf={};let job='',gate=null;
 for(const line of lines){
  const head=/^  ([\w-]+):$/.exec(line);if(head){job=head[1];continue;}
  if(!['application-checks','split-checks'].includes(job))continue;
  // The edge profile shares only the split tests.
  const shared=line==="      - if: needs.scope.outputs.profile == 'full' || needs.scope.outputs.profile == 'edge'"&&job==='split-checks';
  if(shared){gate='edge';continue;}
  const condition=/^      - if: needs\.scope\.outputs\.profile == 'full'(?: && contains\(needs\.scope\.outputs\.suites, ',([\w-]+),'\))?$/.exec(line);
  if(condition){gate=condition[1]??'';continue;}
  const run=/^(?:      - |        )run: (.+)$/.exec(line);
  if(run){if(gate===null)kept.push(run[1]);else{gated.push(run[1]);suiteOf[run[1]]=gate;}gate=null;continue;}
  if(/^      - /.test(line))gate=null;
 }
 assert.deepEqual(gated,FULL_ONLY_RUNS);
 // Each game suite step is gated by its own suite name and every other full-only step runs on every full run.
 const expected=Object.fromEntries(FULL_ONLY_RUNS.map(command=>[command,Object.entries(GAME_SUITES).find(([,commands])=>commands.includes(command))?.[0]??(command==='npm run test:split'?'edge':'')]));
 assert.deepEqual(suiteOf,expected);
 assert.deepEqual(Object.values(GAME_SUITES).flat().filter(command=>!FULL_ONLY_RUNS.includes(command)),[]);
 for(const always of ['npm run test:rtp-gate','npm run test:release','npm run test:work-sync'])assert.equal(suiteOf[always],'',always);
 // The client profile keeps the module compatibility suite and no other test.
 const compatibility='node --import tsx --test server-tests/independent-modules.test.ts server-tests/module-resource-fingerprint.test.mjs';
 assert(kept.includes(compatibility));
 for(const command of kept.filter(command=>command!==compatibility))assert(!/test:|--test |playwright|unittest/.test(command),'An ungated test runs in the client profile: '+command);
 const text=lines.join('\n');
 const condition=name=>new RegExp(`\\n  ${name}:\\n    needs: scope\\n    if: (.+)\\n`).exec(text)?.[1];
 const profiles=names=>names.map(name=>`needs.scope.outputs.profile == '${name}'`).join(' || ');
 assert.equal(condition('application-checks'),profiles(['full','client']));
 assert.equal(condition('split-checks'),profiles(['full','client','edge']));
 assert.equal(condition('release-records'),profiles(['records','edge']));
 // Builds check proofs by hash; the full profile replays every cent once in its own job.
 assert.equal(text.match(/^      ROYAL_RTP_FULL: '0'$/gm)?.length,2);
 assert.doesNotMatch(text,/ROYAL_RTP_FULL: '1'|ROYAL_RTP_FULL: \$\{\{/);
 const replay=text.slice(text.indexOf('\n  rtp-replay:\n'),text.indexOf('\n  rtp-gate:\n'));
 assert.match(replay,/needs: scope\n    if: needs\.scope\.outputs\.profile == 'full'\n/);
 assert.equal(replay.match(/run: (.+)/g)?.map(line=>line.slice(5)).join('|'),'npm ci|'+REPLAY_RUN);
 assert.match(text,/needs: \[scope, application-checks, release-records, split-checks, rtp-replay\]/);
 assert.match(text,/RELEASE_REPLAY_RESULT: \$\{\{ needs\.rtp-replay\.result \}\}/);
 const entries=await fullOnlyEntries(process.cwd());
 for(const name of ['server-tests/rtp-gate.test.mjs','server-tests/cors.test.ts','tests/forest-heart.spec.ts','server-tests/release-ci-scope.test.mjs'])assert(entries.includes(name),name);
});

test('every path that triggers the RTP recomputation workflow keeps the full profile',async()=>{
 const {readFile}=await import('node:fs/promises');
 const text=await readFile('.github/workflows/game-rtp-qualification.yml','utf8');
 const patterns=[...new Set([...text.matchAll(/^      - '([^']+)'$/gm)].map(match=>match[1]))];
 assert(patterns.length>20);
 for(const pattern of patterns){const sample=pattern.replace('**','deep/file.ts').replaceAll('*','x');assert.equal(ciScope(['src/game/FloorLife.ts',sample]),'full',sample);}
});

test('a client candidate without a successful module build or with an unreadable reach keeps the full profile',async t=>{
 const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises'),{resolve,dirname}=await import('node:path'),{git}=await import('../scripts/release.mjs');
 const parent=resolve('artifacts/work/release-ci-scope-confirm');await mkdir(parent,{recursive:true});const root=await mkdtemp(resolve(parent,'fixture-'));t.after(()=>rm(parent,{recursive:true,force:true}));
 git(root,['init','-q']);git(root,['config','user.name','CI scope test']);git(root,['config','user.email','ci-scope@example.invalid']);
 const put=async(name,text)=>{await mkdir(dirname(resolve(root,name)),{recursive:true});await writeFile(resolve(root,name),text);};
 const commit=()=>{git(root,['add','.']);git(root,['commit','-qm','fixture']);return git(root,['rev-parse','HEAD']);};
 await put('src/game/hall.ts','export const hall=1;');const base=commit();await put('src/game/hall.ts','export const hall=2;');commit();
 assert.equal(ciScopeFromGit(root,base),'client');
 for(const outcome of ['failure','skipped','cancelled','',undefined])assert.equal((await confirmClient(root,base,outcome)).profile,'full');
 const unreadable=await confirmClient(root,base,'success');
 assert.equal(unreadable.profile,'full');assert.equal(unreadable.blockers[0].name,'*');
 assert.equal((await confirmClient(root,'0'.repeat(40),'success')).profile,'full');
});

test('a full run starts only the game suites its change reaches and starts all of them on doubt',()=>{
 const all=Object.keys(GAME_SUITES),reach=Object.fromEntries(all.map(suite=>[suite,new Map()]));
 reach.temple.set('games/flooded-temple/','game folder used by temple');reach.temple.set('server/games/floodedTemple.ts','loaded by temple');
 reach['forest-heart-ui'].set('public/','host served to forest-heart-ui');reach['forest-heart-ui'].set('src/game/FloorLife.ts','host served to forest-heart-ui');
 assert.deepEqual(selectSuites(['games/flooded-temple/assets/a.webp'],reach),['temple']);
 assert.deepEqual(selectSuites(['server/games/floodedTemple.ts','src/game/FloorLife.ts'],reach),['forest-heart-ui','temple']);
 assert.deepEqual(selectSuites(['games/heatwave/HeatwaveGame.tsx','deployment/releases/x/prepare.mjs'],reach),[]);
 for(const name of ['package.json','package-lock.json','tsconfig.json','vite.config.ts','.github/workflows/game-rtp.yml','scripts/release-ci-scope.mjs','server/migrations/001.sql','scripts/game-math/data.json','server-tests/fixtures/round.json','tests/fixtures/a.png'])
  assert.deepEqual(selectSuites(['games/heatwave/HeatwaveGame.tsx',name],reach),all,name);
 assert.deepEqual(selectSuites([],reach),all);
});

test('the real suites load their own game code and the window suite serves the whole host',async()=>{
 const reach=await suiteReach(process.cwd());
 assert.deepEqual(Object.keys(reach),Object.keys(GAME_SUITES));
 for(const [suite,name] of [['forest-heart','server/games/forestHeart.ts'],['temple','server-tests/flooded-temple-math.test.ts'],['caribbean','games/caribbean-treasures/'],['forest-heart-ui','src/entry.ts'],['forest-heart-ui','index.html'],['forest-heart-ui','tests/entry-mode.ts'],['tsu-e-fa','server-tests/tsu-e-fa.test.ts'],['cosmic','server-tests/cosmic-engine-audit.test.ts']])
  assert(reach[suite].has(name),suite+': '+name);
});

test('a full run without a qualified base or without a readable diff starts every game suite',async()=>{
 const all=Object.keys(GAME_SUITES);
 assert.deepEqual(await fullSuites(process.cwd(),'0'.repeat(40),true),all);
 assert.deepEqual(await fullSuites(process.cwd(),'a'.repeat(40),true),all);
 const {git}=await import('../scripts/release.mjs');const head=git(process.cwd(),['rev-parse','HEAD']);
 assert.deepEqual(await fullSuites(process.cwd(),head,false),all);
});

test('the RTP qualification is skipped only when every triggering file is a src/shared file it cannot read',()=>{
 const patterns=['src/shared/**','server/combat*.ts','games/*/package.json','scripts/release-ci-scope.mjs'],reach=new Set(['src/shared/gameStakes.ts','src/shared/data.json']);
 assert.equal(needsQualification(['src/shared/movement.ts','src/game/FloorLife.ts','docs/a.md'],patterns,reach),false);
 for(const name of ['src/shared/gameStakes.ts','src/shared/data.json','server/combatRoom.ts','games/heatwave/package.json','scripts/release-ci-scope.mjs'])
  assert.equal(needsQualification(['src/shared/movement.ts',name],patterns,reach),true,name);
 assert.equal(needsQualification(['src/game/FloorLife.ts'],patterns,reach),true);
});

test('the real qualification reach follows imports, policy sources and code named as text',async()=>{
 const reach=await qualificationReach(process.cwd());
 for(const name of ['scripts/qualify-game-rtp.mjs','src/shared/gameStakes.ts','scripts/game-math/stake-runtime.mjs','server/games/floodedTempleCascade.ts','src/modules/GameModuleCatalog.ts','src/ui/volcanicPlinkoModel.ts'])assert(reach.has(name),name);
});

test('a manual run, a missing base or an unreadable diff always runs the RTP qualification',async()=>{
 assert.equal(await qualificationNeeded(process.cwd(),'0'.repeat(40),'workflow_dispatch'),true);
 for(const base of [undefined,'0'.repeat(40),'a'.repeat(40)])assert.equal(await qualificationNeeded(process.cwd(),base,'pull_request'),true);
 const text=(await import('node:fs')).readFileSync('.github/workflows/game-rtp-qualification.yml','utf8');
 assert.match(text,/  qualify:\n    needs: scope\n    if: needs\.scope\.outputs\.run != 'false'\n/);
 assert.equal(text.match(/^      - 'scripts\/release-ci-scope\.mjs'$/gm)?.length,2);
});
