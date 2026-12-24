import {execFileSync} from 'node:child_process';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const note=name=>name==='AGENTS.md'||name==='README.md'||name==='deployment/SERVER.md'||/^docs\/.+\.md$/.test(name)||/^docs\/game-layout\/.+/.test(name)||/^deployment\/releases\/[a-zA-Z0-9_.-]+\/README\.md$/.test(name);
const record=name=>/^deployment\/releases\/[a-zA-Z0-9_.-]+\/verification\.json$/.test(name);
// Game rules, stakes, wallet, transport, module host contract and administration always take the full profile.
const protectedClient=name=>/^src\/(?:shared|wallet|modules|network|admin)\//.test(name);
const client=name=>(/^src\/.+/.test(name)&&!protectedClient(name))||/^public\/.+/.test(name)||name==='index.html'||/^tests\/[^/]+\.ts$/.test(name);

// Request routing of the servers: the Caddy files, the mirror scripts and their own tests. No build, game, wallet or
// server code reads them. Compose files and environment templates stay outside: they carry payment settings.
// A new routing test is named server-tests/mirror-<subject>.test.mjs and listed in test:split.
const edgeTest=name=>/^server-tests\/(?:admin-path|client-ip-forwarding|mirror-[\w-]+)\.test\.mjs$/.test(name);
export const edge=name=>/^deployment\/Caddyfile(?:\.[a-z]+)?$/.test(name)||/^deployment\/mirror-proxy\/[\w.-]+$/.test(name)||edgeTest(name);

// The path classification. A 'client' result is only a candidate: clientBlockers() decides it after the module build.
export function ciScope(paths){
 if(!paths.length)return 'full';
 if(paths.every(note))return 'docs';
 if(paths.every(name=>note(name)||record(name)))return 'records';
 if(paths.every(name=>note(name)||record(name)||edge(name)))return 'edge';
 if(paths.every(name=>note(name)||client(name)))return 'client';
 return 'full';
}
function changedPaths(root,base){
 if(!/^[a-f0-9]{40}$/.test(base??'')||/^0+$/.test(base))return null;
 const git=args=>execFileSync(process.env.ROYAL_GIT_BINARY||'git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']});
 try{git(['merge-base','--is-ancestor',base,'HEAD']);return git(['diff','--name-only','--no-renames','-z',base,'HEAD']).split('\0').filter(Boolean);}
 catch{return null;}
}
// package.json belongs to a routing change only when nothing but the list of the split tests differs.
function onlySplitTests(root,base){
 try{
  const [before,after]=[base,'HEAD'].map(commit=>{
   const data=JSON.parse(execFileSync(process.env.ROYAL_GIT_BINARY||'git',['show',commit+':package.json'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}));
   if(typeof data.scripts?.['test:split']!=='string'||!data.scripts['test:split'].startsWith('node --import tsx --test server-tests/'))throw Error('No split tests');
   delete data.scripts['test:split'];return JSON.stringify(data);
  });
  return before===after;
 }catch{return false;}
}
export function ciScopeFromGit(root,base){
 const paths=changedPaths(root,base);
 if(!paths)return 'full';
 const rest=paths.filter(name=>name!=='package.json');
 if(rest.length<paths.length&&ciScope(rest)==='edge'&&onlySplitTests(root,base))return 'edge';
 return ciScope(paths);
}

// Steps of game-rtp.yml that the client profile skips. All need the full profile, except test:split, which the edge
// profile runs too. The test keeps this list equal to the workflow.
export const FULL_ONLY_RUNS=[
 'npm run test:rtp-gate',
 'node --import tsx scripts/database-test.ts --import tsx --test server-tests/tsu-e-fa.test.ts server-tests/tsu-duel.test.ts server-tests/tsu-audio.test.ts server-tests/player-duel-invites.test.ts server-tests/player-menu-invites.test.ts server-tests/limited-tables.test.ts',
 'npm run test:forest-heart-math',
 'npm run test:wild-nudge-math',
 'npm run test:wild-nudge-runtime',
 'node --import tsx scripts/game-math/wild-nudge-characterize.mjs --verify',
 'npm run test:forest-heart-server',
 'npm run test:caribbean',
 'npm run test:release',
 "python3 -m unittest discover -s deployment/maintenance -p 'test_*.py'",
 "python3 -m unittest discover -s deployment/tests -p 'test_*.py'",
 'npm run test:work-sync',
 'node --import tsx scripts/database-test.ts --import tsx --test server-tests/game-wallet.test.ts server-tests/wallet-account.test.ts server-tests/round-precision.test.ts server-tests/risk-limits.test.ts',
 'npx playwright install --with-deps chromium',
 'npm run test:forest-heart-ui',
 'npm run test:slot-balance',
 'npm run test:temple',
 'node --import tsx scripts/database-test.ts --import tsx --test server-tests/cosmic-engine-audit.test.ts server-tests/cosmic-wallet-audit.test.ts server-tests/cosmic-origin-validation.test.ts server-tests/cosmic-origin-wallet.test.ts',
 'npm run test:split',
];
// The single cent-by-cent replay of the full profile, run by the rtp-replay job.
export const REPLAY_RUN='npm run check:rtp -- --full';
// Browser suites map to the files their configuration loads.
const PLAYWRIGHT_ENTRIES={'playwright.forest-heart.config.ts':['playwright.forest-heart.config.ts','tests/forest-heart.spec.ts','tests/forest-heart-audio.spec.ts','scripts/forest-heart-preview.ts']};
// Python suites test deployment/** only, which never takes the client profile.
const ignoredCommand=command=>/^npx playwright install /.test(command)||/^python3 -m unittest discover -s deployment\//.test(command);

// Files that the given workflow commands load directly: test files, scripts and browser suite entries.
async function commandEntries(root,commands){
 const scripts=JSON.parse(await readFile(resolve(root,'package.json'),'utf8')).scripts;
 const entries=new Set(),seen=new Set();
 const expand=command=>{
  if(ignoredCommand(command))return;
  for(const part of command.split('&&').map(text=>text.trim())){
   const npm=/^npm run ([\w:-]+)(?: -- [\w -]+)?$/.exec(part);
   if(npm){const name=npm[1];if(seen.has(name))continue;seen.add(name);if(!scripts[name])throw Error('Unknown npm script: '+name);expand(scripts[name]);continue;}
   const tokens=part.split(/\s+/);
   if(tokens[0]==='playwright'){
    const config=tokens.find(token=>token.startsWith('--config='))?.slice(9);
    if(!PLAYWRIGHT_ENTRIES[config])throw Error('Unmapped browser suite: '+part);
    PLAYWRIGHT_ENTRIES[config].forEach(name=>entries.add(name));continue;
   }
   if(tokens[0]!=='node')throw Error('Unmapped full-profile command: '+part);
   for(const token of tokens.slice(1)){
    if(token.startsWith('-')||token==='tsx')continue;
    if(/[*?]/.test(token)||!/^(?:server-tests|scripts|tests)\/[\w./-]+\.(?:ts|mjs|js)$/.test(token))throw Error('Unmapped full-profile argument: '+token);
    entries.add(token);
   }
  }
 };
 commands.forEach(expand);
 return [...entries].sort();
}
export const fullOnlyEntries=root=>commandEntries(root,[...FULL_ONLY_RUNS,REPLAY_RUN]);

// Game suites of the full profile. A suite runs only when a changed file reaches the code its tests load.
export const GAME_SUITES={
 'tsu-e-fa':[FULL_ONLY_RUNS[1]],
 'forest-heart':['npm run test:forest-heart-math','npm run test:forest-heart-server'],
 'forest-heart-ui':['npx playwright install --with-deps chromium','npm run test:forest-heart-ui'],
 'wild-nudge':['npm run test:wild-nudge-math','npm run test:wild-nudge-runtime','node --import tsx scripts/game-math/wild-nudge-characterize.mjs --verify'],
 'caribbean':['npm run test:caribbean'],
 'slot-balance':['npm run test:slot-balance'],
 'temple':['npm run test:temple'],
 'cosmic':[FULL_ONLY_RUNS[17]],
};
// The Forest Heart window test serves the whole host from index.html (src/entry.ts) and public/.
const HOST_APP_SUITES={'forest-heart-ui':['src/entry.ts']};
// Dependencies, configuration, CI and data files that code may read at run time run every suite.
const suiteGlobal=name=>/^(?:package(?:-lock)?\.json|tsconfig[\w.-]*\.json|vite[\w.-]*\.ts|\.github\/.+|scripts\/release-ci-scope\.mjs)$/.test(name)
 ||(/^(?:server|scripts|server-tests|tests)\//.test(name)&&!/\.(?:ts|tsx|mjs|js)$/.test(name));

const LOADERS=Object.fromEntries(['.css','.html','.svg','.png','.webp','.jpg','.jpeg','.avif','.gif','.mp3','.ogg','.wav','.m4a','.mp4','.woff','.woff2','.ttf','.otf','.txt','.glsl','.riv'].map(ext=>[ext,'empty']));
async function importClosure(root,entries,platform){
 const {build}=await import('esbuild');
 const result=await build({absWorkingDir:root,entryPoints:entries.map(name=>'./'+name),bundle:true,write:false,metafile:true,outdir:'ci-scope-closure',
  packages:'external',platform,format:'esm',logLevel:'silent',loader:LOADERS});
 return Object.keys(result.metafile.inputs).filter(name=>!name.startsWith('node_modules/'));
}
async function bridgeEntries(root){
 const text=await readFile(resolve(root,'scripts/build-game-module.mjs'),'utf8');
 const block=/const bridgeModules = new Map\(\[([\s\S]*?)\n\]\);/.exec(text)?.[1];
 const names=[...(block??'').matchAll(/\['(src\/[\w/]+)'/g)].map(match=>match[1]+'.ts');
 if(names.length<5)throw Error('Host bridge list was not found');
 return names;
}
async function serverEntries(root){
 const text=await readFile(resolve(root,'scripts/build-application.mjs'),'utf8');
 const names=[...text.matchAll(/\['(?:backend|reconciliation|payments|payout-signer)', '([\w/.-]+)', '[\w.-]+'\]/g)].map(match=>match[1]);
 if(names.length!==4)throw Error('Server entry list was not found');
 return names;
}
const repositoryPaths=text=>[...text.matchAll(/(?:^|[^\w./-])((?:src|public|tests)\/[\w./-]*[\w-]|index\.html)(?![\w-])/g)].map(match=>match[1]);

const reachMap=()=>{const reach=new Map();return [reach,(name,reason)=>{if(!reach.has(name))reach.set(name,reason);}];};
// Sources and media of every game module package, from module-build/ written by build-game-module.mjs --all on this commit.
export async function moduleReach(root){
 const [reach,add]=reachMap();
 const report=JSON.parse(await readFile(resolve(root,'module-build/build-report.json'),'utf8'));
 const proofs=new Map();
 for(const file of (await readdir(resolve(root,'module-build'))).filter(name=>name.endsWith('-proof.json'))){
  const proof=JSON.parse(await readFile(resolve(root,'module-build',file),'utf8'));proofs.set(proof.gameId,proof);
 }
 if(!Array.isArray(report.games)||!report.games.length)throw Error('The module build report lists no games');
 for(const {gameId} of report.games){
  const proof=proofs.get(gameId);
  if(!proof?.sourceFiles||!Object.keys(proof.sourceFiles).length)throw Error('Missing module proof: '+gameId);
  for(const name of Object.keys(proof.sourceFiles))add(name,'game module '+gameId);
  for(const name of proof.assetRoots??[])add('public/assets/'+name+'/','media of game module '+gameId);
  for(const name of [...(proof.mediaReferences??[]),...(proof.dynamicMediaDirectories??[])])add('public/assets/'+name,'media of game module '+gameId);
  for(const name of proof.assetFiles??[])add(name,'asset of game module '+gameId);
 }
 return reach;
}
// Host code that modules call at run time, the server build, the full-profile tests and the RTP sources.
export async function codeReach(root){
 const [reach,add]=reachMap();
 for(const name of await importClosure(root,await bridgeEntries(root),'browser'))add(name,'host code that game modules call');
 for(const name of await importClosure(root,await serverEntries(root),'node'))add(name,'server build');
 const tests=await fullOnlyEntries(root);
 for(const name of await importClosure(root,tests,'node')){
  add(name,'full-profile test');
  // Tests may read a source as text. Build tooling under scripts/ names generic roots, and the paths in this
  // classifier's own test are classification examples, so neither counts as a read.
  if(/^(?:server-tests|tests)\//.test(name)&&name!=='server-tests/release-ci-scope.test.mjs')for(const path of repositoryPaths(await readFile(resolve(root,name),'utf8')))add(path,'read by full-profile test '+name);
 }
 for(const file of ['scripts/game-math/rtp-policy.json','scripts/game-math/rtp-legacy-baseline.json'])
  for(const match of (await readFile(resolve(root,file),'utf8')).matchAll(/"((?:src|public|tests)\/[^"]+)"/g))add(match[1],'RTP source');
 return reach;
}
// Every path the client profile must not touch, with the reason.
export async function clientReach(root){
 return new Map([...await codeReach(root),...await moduleReach(root)]);
}
// Media references can be file name prefixes such as public/assets/wild-nudge/symbol-, so they match as plain prefixes.
const reachedBy=(reach,name)=>{for(const [path,reason] of reach)if(name===path||name.startsWith(path.endsWith('/')||path.startsWith('public/')?path:path+'/'))return reason;return null;};
export function clientBlockers(paths,reach){
 const blockers=[];
 for(const name of paths){
  if(note(name))continue;
  if(!client(name)){blockers.push({name,reason:'outside the client profile'});continue;}
  const reason=reachedBy(reach,name);if(reason)blockers.push({name,reason});
 }
 return blockers;
}

// For every game suite, the paths whose change must run it.
export async function suiteReach(root){
 const reaches={};
 for(const [suite,commands] of Object.entries(GAME_SUITES)){
  const [reach,add]=reachMap();
  for(const name of await importClosure(root,await commandEntries(root,commands),'node')){
   add(name,'loaded by '+suite);
   if(/^(?:server-tests|tests)\//.test(name)&&name!=='server-tests/release-ci-scope.test.mjs')for(const path of repositoryPaths(await readFile(resolve(root,name),'utf8')))add(path,'read by '+name);
  }
  if(HOST_APP_SUITES[suite]){
   for(const name of await importClosure(root,HOST_APP_SUITES[suite],'browser'))add(name,'host served to '+suite);
   add('index.html','host served to '+suite);add('public/','host served to '+suite);
  }
  // A game package also uses media and data files of its folder that imports do not show.
  for(const name of [...reach.keys()]){const folder=/^games\/[\w-]+\//.exec(name)?.[0];if(folder)add(folder,'game folder used by '+suite);}
  reaches[suite]=reach;
 }
 return reaches;
}
export function selectSuites(paths,reaches){
 const names=Object.keys(GAME_SUITES);
 if(!paths.length||paths.some(suiteGlobal))return names;
 return names.filter(suite=>paths.some(name=>reachedBy(reaches[suite],name)));
}
// Files the RTP qualification workflow can read: imports of qualify:rtp and check:rtp, every source of the RTP
// policy and legacy baseline, and code that these files name as text (inline esbuild entries, computed imports).
export async function qualificationReach(root){
 const reached=new Set(),built=new Set(),pending=new Set(['scripts/qualify-game-rtp.mjs','scripts/check-game-rtp.mjs']);
 for(const file of ['scripts/game-math/rtp-policy.json','scripts/game-math/rtp-legacy-baseline.json'])
  for(const match of (await readFile(resolve(root,file),'utf8')).matchAll(/"((?:src|server|scripts|games)\/[^"]+)"/g))reached.add(match[1]),pending.add(match[1]);
 const code=name=>/\.(?:ts|tsx|mjs|js)$/.test(name);
 for(let round=0;pending.size;round++){
  if(round>20)throw Error('Qualification reach does not settle');
  const entries=[];
  for(const name of pending)if(code(name)&&!built.has(name)&&await readFile(resolve(root,name)).then(()=>true,()=>false)){entries.push(name);built.add(name);}
  pending.clear();
  if(!entries.length)break;
  for(const name of await importClosure(root,entries,'node')){
   reached.add(name);
   if(!code(name))continue;
   for(const match of (await readFile(resolve(root,name),'utf8')).matchAll(/(?<![\w-])((?:src|server|scripts|games)\/[\w./-]*\.(?:ts|tsx|mjs|js|json))/g)){
    reached.add(match[1]);if(!built.has(match[1]))pending.add(match[1]);
   }
  }
 }
 return reached;
}
const globRegex=pattern=>new RegExp('^'+pattern.split('**').map(part=>part.split('*').map(text=>text.replace(/[.+?^${}()|[\]\\]/g,'\\$&')).join('[^/]*')).join('.*')+'$');
// The qualification keeps its path trigger. It is skipped only when every triggering file is a src/shared file
// that the qualification cannot read.
export function needsQualification(paths,patterns,reach){
 const triggering=paths.filter(name=>patterns.some(pattern=>globRegex(pattern).test(name)));
 if(!triggering.length)return true;
 return triggering.some(name=>!name.startsWith('src/shared/')||reach.has(name));
}
export async function qualificationNeeded(root,base,event){
 if(event==='workflow_dispatch')return true;
 const paths=changedPaths(root,base);
 if(!paths)return true;
 try{
  const text=await readFile(resolve(root,'.github/workflows/game-rtp-qualification.yml'),'utf8');
  const patterns=[...new Set([...text.matchAll(/^      - '([^']+)'$/gm)].map(match=>match[1]))];
  if(patterns.length<10)throw Error('Qualification paths were not found');
  return needsQualification(paths,patterns,await qualificationReach(root));
 }catch{return true;}
}
// Suites for a full run. A missing or unqualified base, or any error, runs every suite.
export async function fullSuites(root,base,qualified){
 const paths=changedPaths(root,base);
 if(!paths||!qualified)return Object.keys(GAME_SUITES);
 try{return selectSuites(paths,await suiteReach(root));}catch{return Object.keys(GAME_SUITES);}
}
// The full profile also requires the single cent-by-cent RTP replay job.
export function ciResult(profile,scopeResult,applicationResult,recordsResult,splitResult='success',replayResult='success'){
 if(scopeResult!=='success')return false;
 if(profile==='full')return applicationResult==='success'&&splitResult==='success'&&replayResult==='success';
 if(profile==='client')return applicationResult==='success'&&splitResult==='success';
 // Server routing needs the split tests with both builds, and the tests of the release and deployment tools.
 if(profile==='edge')return splitResult==='success'&&recordsResult==='success';
 if(profile==='records')return recordsResult==='success';
 return profile==='docs'&&applicationResult==='skipped'&&recordsResult==='skipped';
}
export async function qualifiedCiBase(base,repository,token,request=fetch){
 if(!/^[a-f0-9]{40}$/.test(base??'')||!/^[-\w.]+\/[-\w.]+$/.test(repository??'')||!token)return false;
 try{
  const response=await request(`https://api.github.com/repos/${repository}/actions/workflows/game-rtp.yml/runs?status=success&event=push&per_page=100`,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(10000)});
  if(!response.ok)return false;
  const data=await response.json();return Array.isArray(data.workflow_runs)&&data.workflow_runs.some(run=>run.head_sha===base&&run.status==='completed'&&run.conclusion==='success'&&run.event==='push'&&run.head_branch==='main'&&run.path?.split('@')[0]==='.github/workflows/game-rtp.yml');
 }catch{return false;}
}
// Confirms a client candidate. Any missing input, failed module build or error keeps the full profile.
export async function confirmClient(root,base,moduleBuild){
 const paths=changedPaths(root,base);
 if(moduleBuild!=='success'||!paths||ciScope(paths)!=='client')return {profile:'full',blockers:[]};
 try{const blockers=clientBlockers(paths,await clientReach(root));return {profile:blockers.length?'full':'client',blockers};}
 catch(error){return {profile:'full',blockers:[{name:'*',reason:String(error?.message??error)}]};}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const base=process.env.RELEASE_PR_BASE||process.env.RELEASE_PUSH_BEFORE;
 if(process.argv[2]==='--result'){
  process.exitCode=ciResult(process.env.RELEASE_PROFILE,process.env.RELEASE_SCOPE_RESULT,process.env.RELEASE_APP_RESULT,process.env.RELEASE_RECORDS_RESULT,process.env.RELEASE_SPLIT_RESULT??'',process.env.RELEASE_REPLAY_RESULT??'')?0:1;
 }else if(process.argv[2]==='--confirm-client'){
  const {profile,blockers}=await confirmClient(process.cwd(),base,process.env.RELEASE_MODULE_BUILD);
  for(const {name,reason} of blockers)console.error(`full profile: ${name}: ${reason}`);
  console.log('profile='+profile);
 }else if(process.argv[2]==='--suites'){
  const qualified=await qualifiedCiBase(base,process.env.GITHUB_REPOSITORY,process.env.RELEASE_ACTIONS_TOKEN);
  const suites=await fullSuites(process.cwd(),base,qualified);
  console.error('game suites: '+(suites.join(' ')||'none'));
  console.log('suites=,'+suites.join(',')+',');
 }else if(process.argv[2]==='--qualification'){
  const needed=await qualificationNeeded(process.cwd(),base,process.env.GITHUB_EVENT_NAME);
  console.error(needed?'RTP qualification runs':'RTP qualification skipped: only src/shared files it cannot read changed');
  console.log('run='+needed);
 }else{
 let profile=ciScopeFromGit(process.cwd(),base);
 // A pending code build cannot be bypassed by immediately pushing a release note or a client change.
 if(profile!=='full'&&!await qualifiedCiBase(base,process.env.GITHUB_REPOSITORY,process.env.RELEASE_ACTIONS_TOKEN))profile='full';
 console.log('profile='+profile);
 }
}
