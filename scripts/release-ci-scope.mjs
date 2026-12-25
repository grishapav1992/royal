import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const note=name=>name==='AGENTS.md'||name==='README.md'||name==='deployment/SERVER.md'||/^docs\/.+\.md$/.test(name)||/^docs\/game-layout\/.+/.test(name)||/^deployment\/releases\/[a-zA-Z0-9_.-]+\/README\.md$/.test(name);
const record=name=>/^deployment\/releases\/[a-zA-Z0-9_.-]+\/verification\.json$/.test(name);
// Request routing of the servers: the Caddy files, the mirror scripts and their own tests. No build, game, wallet or
// server code reads them. Compose files and environment templates stay outside: they carry payment settings.
// A new routing test is named server-tests/mirror-<subject>.test.mjs and listed in test:split.
const edgeTest=name=>/^server-tests\/(?:admin-path|client-ip-forwarding|mirror-[\w-]+)\.test\.mjs$/.test(name);
export const edge=name=>/^deployment\/Caddyfile(?:\.[a-z]+)?$/.test(name)||/^deployment\/mirror-proxy\/[\w.-]+$/.test(name)||edgeTest(name);

// The path classification. 'app' builds and checks the application; gameSelection() decides separately which games
// need their own checks, so an application change that touches no game runs none of them.
export function ciScope(paths){
 if(!paths.length)return 'app';
 if(paths.every(note))return 'docs';
 if(paths.every(name=>note(name)||record(name)))return 'records';
 if(paths.every(name=>note(name)||record(name)||edge(name)))return 'edge';
 return 'app';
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
 if(!paths)return 'app';
 const rest=paths.filter(name=>name!=='package.json');
 if(rest.length<paths.length&&ciScope(rest)==='edge'&&onlySplitTests(root,base))return 'edge';
 return ciScope(paths);
}

// Game checks follow the owner's rule of 25.12.2026: a change of one game checks that game, a new game checks only
// itself, a change of the common mathematics or its core checks every game, and any other change checks no game.
// Builds always compare every RTP proof by hash, whatever is selected here.
const POLICY='scripts/game-math/rtp-policy.json',BASELINE='scripts/game-math/rtp-legacy-baseline.json';
const CHECK_TOOLS=['scripts/check-game-rtp.mjs','scripts/qualify-game-rtp.mjs'];
// A source listed by this many games is the common core.
const CORE_GAMES=10;
// Accounts, the database and the hall are listed in some proofs because games are stored through them. They hold no
// game rules. A changed proof result still selects its game.
const general=name=>/^(?:server\/(?:accounts|activities|database|skinStudio)|scripts\/database-test)\.ts$/.test(name);
const plain=text=>text.toLowerCase().replace(/[^a-z0-9]/g,'');
const gameName=id=>plain(id.replace(/^(?:studio|original|royal|github|variant)-/,''));

// Suites of single games in game-rtp.yml. The names find the presentation files of the game, which no proof lists.
export const GAME_SUITES={
 'tsu-e-fa':{games:['tsu-e-fa'],names:['tsuefa','tsuduel','tsuaudio']},
 'forest-heart':{games:['studio-forest-heart'],names:['forestheart']},
 'wild-nudge':{games:['studio-wild-nudge'],names:['wildnudge']},
 'caribbean':{games:['studio-caribbean-treasures'],names:['caribbean']},
 'slot-balance':{games:['studio-neopolis','studio-dracona'],names:['neopolis','dracona','rebalancedslots']},
 'temple':{games:['studio-flooded-temple'],names:['floodedtemple']},
 'cosmic':{games:['studio-cosmic-escape'],names:['cosmic']},
};
// The tests of the RTP gate itself: they run with the whole core.
export const GATE_SUITE='rtp-gate';
const gateTest=name=>/^server-tests\/(?:rtp-gate|rtp-fast-gate|shared-stakes-rtp-gate|game-stakes-admission|manual-stake-workers)\.test\.mjs$/.test(name);
// Games of the long qualification workflow.
export const QUALIFICATION_GAMES=['studio-wild-nudge','studio-forest-heart','studio-flooded-temple','studio-neopolis','studio-dracona','mortal-kombat','tsu-e-fa','studio-cosmic-escape','studio-caribbean-treasures','studio-afterglow'];

const policyEntries=policy=>[
 ...Object.entries(policy.profiles??{}).map(([game,entry])=>[game,'profile',entry]),
 ...Object.entries(policy.versionProfiles??{}).flatMap(([game,versions])=>Object.entries(versions).map(([version,entry])=>[game,'rules '+version,entry])),
 ...Object.entries(policy.stakePolicies??{}).map(([game,entry])=>[game,'stakes',entry]),
];
export const policyGames=policy=>[...new Set(policyEntries(policy).map(([game])=>game))].sort();
// Source file -> games whose proofs list it. A file named after one of these games belongs to that game alone: the
// shared sampler imports the rules of several games, so all its proofs list them.
export function sourceOwners(policy){
 const owners=new Map();
 for(const [game,,entry] of policyEntries(policy))for(const name of [...(entry.sources??[]),entry.qualificationSource].filter(Boolean)){
  if(!owners.has(name))owners.set(name,new Set());owners.get(name).add(game);
 }
 for(const [name,games] of owners){
  const base=plain(name.split('/').at(-1).replace(/\.\w+$/,'')),named=[...games].filter(game=>base.includes(gameName(game)));
  if(named.length)owners.set(name,new Set(named));
 }
 return owners;
}
// What a proof states, without the hashes of its inputs and the time of the run.
const proofResult=text=>text==null?null:JSON.stringify(JSON.parse(text),(key,value)=>['sourceHashes','policySha256','startedAt','completedAt','durationMs'].includes(key)?undefined:value);
// The pure decision. read(side,name) returns the text of a file before or after the change, or null.
// registered(name) returns the games whose recorded registrations are the whole change of a shared file, or null.
export function selectGames(paths,{before,after,tools,read,registered=()=>null}){
 const all=policyGames(after),known=new Set(policyGames(before)),added=all.filter(game=>!known.has(game));
 const owners=sourceOwners(after),previous=sourceOwners(before),games=new Set(added),core=[];let registrations=0;
 for(const name of paths){
  if(general(name)||name===POLICY)continue;
  if(name===BASELINE){core.push(name);continue;}
  const listed=owners.get(name)??previous.get(name);
  // A new game registers itself in files that several games share. The gate proves that such a recorded change runs
  // for that game only, so it checks that game only. Any other change of the same files counts as usual.
  const own=listed?.size>1||tools.has(name)?registered(name):null;
  if(own){registrations++;for(const game of own)games.add(game);}
  else if(listed?.size>=CORE_GAMES||(!listed&&tools.has(name)))core.push(name);
  else for(const game of listed??[])games.add(game);
 }
 const text=policy=>new Map(policyEntries(policy).map(([game,kind,entry])=>[game+' '+kind,JSON.stringify({...entry,sources:undefined})]));
 const old=text(before);
 for(const [game,kind,entry] of policyEntries(after)){
  // A changed list of source files alone does not change the rules.
  if(old.get(game+' '+kind)!==JSON.stringify({...entry,sources:undefined}))games.add(game);
  // A proof whose results are the same only refreshed its source hashes.
  if(entry.proof&&paths.includes(entry.proof)&&proofResult(read('before',entry.proof))!==proofResult(read('after',entry.proof)))games.add(game);
 }
 const everything=core.length>0;
 const selected=everything?all:[...games].filter(game=>all.includes(game)).sort();
 const code=paths.filter(name=>/^(?:games|server|server-tests|src|scripts|public)\//.test(name)&&!general(name)).map(plain);
 const suites=Object.entries(GAME_SUITES).filter(([,suite])=>everything||suite.games.some(game=>selected.includes(game))||code.some(name=>suite.names.some(part=>name.includes(part)))).map(([name])=>name);
 // The admission test names every game and always runs, so a registration may extend it.
 if(everything||paths.some(name=>gateTest(name)&&!(name==='server-tests/game-stakes-admission.test.mjs'&&(added.length||registrations))))suites.unshift(GATE_SUITE);
 return {everything,core,games:selected,suites};
}

async function importClosure(root,entries){
 const {build}=await import('esbuild');
 const result=await build({absWorkingDir:root,entryPoints:entries.map(name=>'./'+name),bundle:true,write:false,metafile:true,outdir:'ci-scope-closure',packages:'external',platform:'node',format:'esm',logLevel:'silent'});
 return Object.keys(result.metafile.inputs).filter(name=>!name.startsWith('node_modules/'));
}
// The checking tools: scripts that every recomputation runs. A tool of one game is listed by that game's policy.
export const checkTools=async root=>new Set((await importClosure(root,CHECK_TOOLS)).filter(name=>name.startsWith('scripts/')));
export async function gameSelection(root,base){
 const read=(side,name)=>{try{return execFileSync(process.env.ROYAL_GIT_BINARY||'git',['show',(side==='before'?base:'HEAD')+':'+name],{cwd:root,encoding:'utf8',maxBuffer:1<<28,stdio:['ignore','pipe','ignore']});}catch{return null;}};
 const after=JSON.parse(await readFile(resolve(root,POLICY),'utf8')),every=reason=>({everything:true,core:[reason],games:policyGames(after),suites:[GATE_SUITE,...Object.keys(GAME_SUITES)]});
 const paths=changedPaths(root,base);
 if(!paths)return every('no readable base commit');
 try{
  const {canonical,readRegistrations,registrationSteps}=await import('./game-math/game-registrations.mjs'),records=await readRegistrations(root);
  const hash=(side,name)=>{const text=read(side,name);return text==null?null:createHash('sha256').update(canonical(text)).digest('hex');};
  const registered=name=>{
   const from=hash('before',name),to=hash('after',name),steps=from&&to?registrationSteps(records,name,to):[],end=steps.findIndex(step=>step.files[name].before===from);
   return end<0?null:new Set(steps.slice(0,end+1).map(step=>step.game));
  };
  return selectGames(paths,{before:JSON.parse(read('before',POLICY)),after,tools:await checkTools(root),read,registered});
 }
 catch(error){return every(String(error?.message??error));}
}
// The replay of accepted cents is required exactly when a game was selected for it.
export function ciResult(profile,scopeResult,applicationResult,recordsResult,splitResult='success',replayResult='success',games='all'){
 if(scopeResult!=='success')return false;
 if(profile==='app')return applicationResult==='success'&&splitResult==='success'&&(games?replayResult==='success':replayResult==='skipped');
 // Server routing needs the split tests with both builds, and the tests of the release and deployment tools.
 if(profile==='edge')return splitResult==='success'&&recordsResult==='success';
 if(profile==='records')return recordsResult==='success';
 return profile==='docs'&&applicationResult==='skipped'&&recordsResult==='skipped';
}
// The newest commit of main below HEAD that passed this workflow. A push is compared with it, so a commit whose run
// failed, was cancelled or is still going stays covered by the next run and nobody has to wait for it.
export async function qualifiedCiBase(root,repository,token,request=fetch){
 if(!/^[-\w.]+\/[-\w.]+$/.test(repository??'')||!token)return null;
 try{
  const response=await request(`https://api.github.com/repos/${repository}/actions/workflows/game-rtp.yml/runs?status=success&event=push&branch=main&per_page=100`,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(10000)});
  if(!response.ok)return null;
  const data=await response.json(),git=args=>execFileSync(process.env.ROYAL_GIT_BINARY||'git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  const passed=new Set((data.workflow_runs??[]).filter(run=>run.status==='completed'&&run.conclusion==='success'&&run.event==='push'&&run.head_branch==='main'&&run.path?.split('@')[0]==='.github/workflows/game-rtp.yml').map(run=>run.head_sha));
  return git(['rev-list','--first-parent','--max-count=500','HEAD^']).split('\n').find(commit=>passed.has(commit))??null;
 }catch{return null;}
}
// A pull request is compared with the main commit GitHub merged it into, so changes of other branches never count.
export function pullRequestBase(root,fallback){
 try{return execFileSync(process.env.ROYAL_GIT_BINARY||'git',['rev-parse','--verify','--quiet','HEAD^2^{commit}'],{cwd:root,stdio:['ignore','pipe','ignore']})&&execFileSync(process.env.ROYAL_GIT_BINARY||'git',['rev-parse','HEAD^1'],{cwd:root,encoding:'utf8'}).trim();}
 catch{return fallback;}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const env=process.env,root=process.cwd();
 if(process.argv[2]==='--result'){
  process.exitCode=ciResult(env.RELEASE_PROFILE,env.RELEASE_SCOPE_RESULT,env.RELEASE_APP_RESULT,env.RELEASE_RECORDS_RESULT,env.RELEASE_SPLIT_RESULT??'',env.RELEASE_REPLAY_RESULT??'',env.RELEASE_GAMES??'')?0:1;
 }else{
  const manual=env.GITHUB_EVENT_NAME==='workflow_dispatch';
  const base=manual?null:env.RELEASE_PR_BASE?pullRequestBase(root,env.RELEASE_PR_BASE):await qualifiedCiBase(root,env.GITHUB_REPOSITORY,env.RELEASE_ACTIONS_TOKEN);
  const profile=ciScopeFromGit(root,base);
  const selection=profile==='app'?await gameSelection(root,base):{everything:false,core:[],games:[],suites:[]};
  console.error('compared with: '+(base??'nothing, every check runs'));
  console.error('games: '+(selection.everything?'all, because of '+selection.core.join(', '):selection.games.join(', ')||'none'));
  console.error('game suites: '+(selection.suites.join(', ')||'none'));
  if(process.argv[2]==='--qualification')console.log('games='+JSON.stringify(QUALIFICATION_GAMES.filter(game=>selection.games.includes(game))));
  else console.log(['profile='+profile,'games='+(selection.everything?'all':selection.games.join(',')),'suites=,'+selection.suites.join(',')+','].join('\n'));
 }
}
