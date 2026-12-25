import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {applyEdits, checkPositions, compareSources, gameIdentity, REGISTRATIONS, registeredInputs, reverseEdits, verifiedRegistrations} from '../scripts/game-math/game-registrations.mjs';
import {registerGame} from '../scripts/register-game.mjs';

const own={names:new Set(['newView','newClient','applyNew','isNew','NEW_FACTOR','validNew','newRound','newMode','newRoll','NEW_RULES_VERSION','NEW_MODE','NEW_HEADER','new-kind']),
 identity:new Set(['studio-new','NEW_GAME','new-kind']),strings:new Set(['NEW_GAME','NEW_HEADER','NEW_MODE'])};
const allowed=(before,after,file='server/x.ts')=>{try{checkPositions([compareSources(file,before,after,own)]);return true;}catch{return false;}};
const pay='function pay(s,stake){const r=stake*2;if(s.id===A)return r;return stake;}',put=(from,to)=>pay.replace(from,to);

test('branches, entries and arguments that only the new game reaches are registrations',()=>{
 for(const [before,after,file] of [
  [pay,put('if(s.id===A)','if(s.id===NEW_GAME)return 5;if(s.id===A)')],
  [pay,put('s.id===A','s.id===A||s.id===NEW_GAME')],
  [pay,put('stake*2','s.id===NEW_GAME?7:stake*2')],
  ["import {a} from './x';a();","import {a} from './x';import {NEW_GAME} from './n';a();"],
  ['class C{f(a){}g(){this.f(1)}}','class C{f(a,newClient=true){}g(){this.f(1,newClient)}applyNew(){}}'],
  ['const M={a:1};','const M={a:1,[NEW_GAME]:4};'],['const S=new Set(["a"]);','const S=new Set(["a",NEW_GAME]);'],
  ['switch(x){case 1:f();break;case 2:g();}','switch(x){case 1:f();break;case NEW_GAME:h();break;case 2:g();}'],
  ['if(a)f();','const isNew=a===NEW_GAME;if(isNew)g();if(a)f();'],
  ['q=a.filter(x=>x);','q=a.filter(x=>x).filter(s=>newClient||s.id!==NEW_GAME);'],
  ['q=a&&b;','q=a&&b&&validNew(r);','src/wallet/x.ts'],
  ['q=a&&b;','if(s?.view?.newView!==undefined)return1();q=a&&b;','src/wallet/x.ts'],
  ['if(p.kind===K)f();','if(p.kind==="new-kind")g();if(p.kind===K)f();'],
  ['const H={a:1};','const H={a:1,[NEW_HEADER]:"1"};'],['f(req.get(A)==="1");const f=(a)=>a;','f(req.get(A)==="1",req.get(NEW_HEADER)==="1");const f=(a,newClient=false)=>a;'],
  ['for(const s of l){f(s);}','for(const s of l){if(s.id===NEW_GAME){for(const x of s.l)if(x)break;continue;}f(s);}'],
  ['const a:number=1;','// a note\nconst a:bigint|number = 1;'],
 ])assert(allowed(before,after,file),after);
});
test('nothing that another game could reach passes as a registration',()=>{
 for(const [before,after] of [
  [pay,put('stake*2','stake*2*NEW_FACTOR')],[pay,put('stake*2','stake*3')],[pay,put('return r;','return r+1;')],
  [pay,put('if(s.id===A)','if(s.id===NEW_GAME||true)return 5;if(s.id===A)')],[pay,put('if(s.id===A)','if(s.id!==NEW_GAME)return 5;if(s.id===A)')],
  [pay,put('if(s.id===A)','if((stake=9)&&s.id===NEW_GAME)return 5;if(s.id===A)')],[pay,put('if(s.id===A)','if(newClient)return 5;if(s.id===A)')],
  [pay,put('if(s.id===A)','if(s.id===NEW_GAME)return 5;else stake=4;if(s.id===A)')],[pay,put('s.id===A','s.id===A||s.id===B')],[pay,put('stake*2','s.id===NEW_GAME?stake*2:7')],
  ["import {a} from './x';a();","import {a} from './y';a();"],["import {a} from './x';a();","import './n';import {a} from './x';a();"],
  ['class C{f(a,b){}g(){this.f(1,2)}}','class C{f(a,b,newClient=true){}g(){this.f(1,newClient,2)}}'],['class C{f(a,b){}g(){this.f(1,2)}}','class C{f(a,newClient=true,b){}g(){this.f(1,2)}}'],['g(1);','g(1,NEW_GAME);'],
  ['class A{f(a){}}class B{f(a,b=5){}g(){this.f(1)}}','class A{f(a,newClient=true){}}class B{f(a,b=5){}g(){this.f(1,newClient)}}'],['function f(a){}f(...x);','function f(a,newClient){}f(...x,newClient);'],['q=a?.b.c;','q=(a?.b).c;'],
  ['const M={a:1};','const M={a:NEW_FACTOR};'],['const M={a:1};','const M={a:1,b:2};'],['const S=new Set(["a","b"]);','const S=new Set(["a",NEW_GAME]);'],
  ['switch(x){case 1:f();case 2:g();}','switch(x){case 1:f();case NEW_GAME:h();break;case 2:g();}'],
  ['if(a)f();','const isNew=true;if(isNew)g();if(a)f();'],['function p(a){if(a)f();}','const isNew=a===NEW_GAME;function p(a,isNew=true){if(isNew)g();if(a)f();}'],
  ['q=a&&b;','q=a&&b&&validNew(r);'],['q=a.filter(x=>x);','q=a.filter(x=>x).filter(s=>newClient);'],
  ['function p(){return stake;}','function p(){const stake=s.id===NEW_GAME;return stake;}'],['class C{a(){}}','class C{a(){}valueOf(){return 9}}'],
  ['f();g();','g();f();'],['f();','f();NEW_GAME.run();'],['for(a;;){}','for(;a;){}'],['const {a:b}=c;','const {a=b}=c;'],['q=a?.b;','q=a.b;'],['q=-a;','q=+a;'],['let q=1;','const q=1;'],['async function p(){await a();}','async function p(){a();}'],['q=`a${b}`;','q=`b${b}`;'],
  // Only the game itself is a condition: other games share version numbers, modes and missing fields.
  [pay,put('if(s.id===A)','if(s.rulesVersion===NEW_RULES_VERSION)return 5;if(s.id===A)')],[pay,put('if(s.id===A)','if(s.mode===NEW_MODE)return 5;if(s.id===A)')],[pay,put('if(s.id===A)','if(NEW_GAME===NEW_GAME)return 5;if(s.id===A)')],
  ['switch(x){case 1:f();}','switch(x){case NEW_RULES_VERSION:g();break;case 1:f();}'],['const M={1:2};','const M={1:2,[NEW_RULES_VERSION]:7};'],
  [pay,put('if(s.id===A)','const newRound=s.newView?.round;if(newRound===undefined)return 0;if(s.id===A)')],[pay,put('if(s.id===A)','if(s.newView!==undefined)return 0;if(s.id===A)')],['q=a.filter(x=>x);','q=a.filter(x=>x).filter(s=>newRound!==undefined);'],
  // Code that runs for every game may not fail, draw or change a value.
  [pay,put('if(s.id===A)','const newMode=s.settings.newView.mode;if(s.id===A)')],[pay,put('if(s.id===A)','if(s.newView.free&&s.id===NEW_GAME)return 5;if(s.id===A)')],
  ['q={a:draw(9)};','q={newRoll:draw(9),a:draw(9)};'],['function p(s,draw){return draw(9);}','function p(s,draw,newRoll=draw(9)){return draw(9);}'],
  ['q=s.won&&s.amount;','q=s.won&&s.amount&&s.id!==NEW_GAME;'],['q=s.free;','q=s.free||s.id===NEW_GAME;'],
  ['const W=[13,12,11];','const W=[NEW_FACTOR,13,12,11];'],['const W=[13,12,11];','const W=[13,12,11,NEW_FACTOR];'],['const L=[A,B];','const L=[NEW_GAME,A,B];'],
  // A branch of the new game may not reach other games through a loop or a shared value.
  ['function p(l){for(const s of l){f(s);}}','function p(l){for(const s of l){if(s.id===NEW_GAME)return 1;f(s);}}'],['for(const s of l){f(s);}','for(const s of l){if(s.id===NEW_GAME)break;f(s);}'],
  ['const W=[1];function p(s){return W[0];}','const W=[1];function p(s){if(s.id===NEW_GAME){return W.sort()[0];}return W[0];}'],['let cap=5;function p(s){return cap;}','let cap=5;function p(s){if(s.id===NEW_GAME){cap=9;}return cap;}'],['let cap=5;function p(s){return cap;}','let cap=5;function p(s){if(s.id===NEW_GAME){var cap=9;}return cap;}'],
 ])assert(!allowed(before,after),after);
});
test('recorded edits restore the previous text exactly',()=>{
 for(const [before,after] of [['a\nb\nc','a\nx\nb\nc'],['a\nb\nc','c'],['','a\nb'],['a\nb\nb\nc\n','b\na\nb\nd\nc\n'],['same','same']])assert.equal(applyEdits(after,reverseEdits(before,after)),before);
 assert.throws(()=>applyEdits('a\nb',[[1,5,[]]]),/Damaged/);
});

test('the policy kind and the constants of a game are read from its own sources and a shared kind protects its other games',async t=>{
 const f=await project(t),kinds={'studio-old':'shared-kind','studio-ember':'shared-kind','studio-frost':'frost-kind'};
 const write=()=>f.put('scripts/game-math/rtp-policy.json',JSON.stringify({profiles:Object.fromEntries(Object.entries(kinds).map(([id,kind])=>[id,{kind,sources:['server/run.ts','server/'+id.slice(7)+'.ts']}]))}));
 await f.put('server/ember.ts',"export const EMBER_GAME='studio-ember';\nexport const EMBER_RULES_VERSION=1;\nexport const EMBER_HEADER:string='x-ember';\n");await f.put('server/frost.ts',"export const FROST_GAME='studio-frost';\n");await write();
 const base=f.commit(),policy=JSON.parse(await readFile(resolve(f.root,'scripts/game-math/rtp-policy.json'),'utf8')),ember=await gameIdentity(f.root,policy,'studio-ember');
 assert.deepEqual([...ember.identity],['studio-ember','EMBER_GAME']);assert.deepEqual([...ember.strings],['EMBER_GAME','EMBER_HEADER']);assert.deepEqual([...ember.sharing],['studio-old']);
 const run=await readFile(resolve(f.root,'server/run.ts'),'utf8'),kind=name=>run.replace('  return 0;',`  if(op.kind==='${name}')return 9;\n  return 0;`);
 await f.put('server/run.ts',kind('shared-kind'));await assert.rejects(f.register('studio-ember',base),/recompute/);
 await f.put('server/run.ts',kind('frost-kind'));await f.register('studio-frost',base);
 const now=await f.inputs(),old={sourceHashes:{'server/run.ts':hash(run)}},of=async()=>registeredInputs('studio-old',now,old,await verifiedRegistrations(f.root)).sourceHashes['server/run.ts'];
 assert.equal(await of(),hash(run));kinds['studio-old']='frost-kind';await write();assert.equal(await of(),now.sourceHashes['server/run.ts'],'A game that took the kind over needs its own proof');
 // A copy made by the file system must not stop a build.
 await writeFile(resolve(f.root,REGISTRATIONS,'studio-frost-01 2.json'),'{');await verifiedRegistrations(f.root);
});
const hash=text=>createHash('sha256').update(text).digest('hex');
async function project(t){
 const parent=resolve('artifacts/work/game-registrations-test');await mkdir(parent,{recursive:true});const root=await mkdtemp(resolve(parent,'fixture-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const put=async(name,text)=>{await mkdir(dirname(resolve(root,name)),{recursive:true});await writeFile(resolve(root,name),text);};
 const git=args=>execFileSync(process.env.ROYAL_GIT_BINARY||'git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
 const commit=()=>{git(['add','.']);git(['commit','-qm','fixture']);return git(['rev-parse','HEAD']);};
 const policy=games=>put('scripts/game-math/rtp-policy.json',JSON.stringify({profiles:Object.fromEntries(games.map(([id,file])=>[id,{sources:['server/run.ts','server/call.ts',file]}])),stakePolicies:{}}));
 git(['init','-q','-b','main']);
 const run='export class Store{\n play(op:any,oldClient=true){\n  if(op.gameId===OLD_GAME)return op.stake*2;\n  return 0;\n }\n}\n',call='export const start=(store:any,op:any)=>store.play(op,true);\n';
 await put('server/run.ts',"import {OLD_GAME} from './old';\n"+run);await put('server/call.ts',call);await put('server/old.ts',"export const OLD_GAME='studio-old';\n");await policy([['studio-old','server/old.ts']]);
 const add=async(id,word,file)=>{
  const text=await readFile(resolve(root,'server/run.ts'),'utf8'),calls=await readFile(resolve(root,'server/call.ts'),'utf8'),client=word.toLowerCase()+'Client';
  await put(file,`export const ${word}_GAME='${id}';\n`);
  await put('server/run.ts',`import {${word}_GAME} from './${word.toLowerCase()}';\n`+text.replace('=true){',`=true,${client}=true){`).replace('  return 0;',`  if(op.gameId===${word}_GAME&&${client})return op.stake*3;\n  return 0;`));
  await put('server/call.ts',calls.replace('true);',`true,${client});`).replace(/^/,`const ${client}=true;\n`));
 };
 const inputs=async()=>({sourceHashes:Object.fromEntries(await Promise.all(['server/run.ts','server/call.ts'].map(async name=>[name,hash(await readFile(resolve(root,name),'utf8'))])))});
 return {root,put,git,commit,policy,add,inputs,register:(game,base)=>registerGame(root,game,{base,tools:[]})};
}
test('two new games in a row keep the older proofs valid, and each keeps its own proof strict',async t=>{
 const f=await project(t),base=f.commit(),old=await f.inputs();
 await f.policy([['studio-old','server/old.ts'],['studio-ember','server/ember.ts']]);await f.add('studio-ember','EMBER','server/ember.ts');
 assert.deepEqual(registeredInputs('studio-old',await f.inputs(),old,await verifiedRegistrations(f.root)),await f.inputs(),'Nothing is accepted without a record');
 const first=await f.register('studio-ember',base);assert.equal(first.record,REGISTRATIONS+'/studio-ember-01.json');assert.deepEqual(first.files,['server/call.ts','server/run.ts']);
 const ember=await f.inputs(),next=f.commit();
 await f.policy([['studio-old','server/old.ts'],['studio-ember','server/ember.ts'],['studio-frost','server/frost.ts']]);await f.add('studio-frost','FROST','server/frost.ts');await f.register('studio-frost',next);
 const accepted=await verifiedRegistrations(f.root),now=await f.inputs(),frost=now;
 assert.deepEqual(registeredInputs('studio-old',now,old,accepted),old);assert.deepEqual(registeredInputs('studio-ember',now,ember,accepted),ember);assert.deepEqual(registeredInputs('studio-frost',now,frost,accepted),frost);
 // Its own change always needs its own qualification.
 assert.deepEqual(registeredInputs('studio-ember',now,old,accepted),now);assert.deepEqual(registeredInputs('studio-frost',now,ember,accepted),now);
 // Any other recorded hash stays stale.
 assert.deepEqual(registeredInputs('studio-old',now,{sourceHashes:{'server/run.ts':'0'.repeat(64)}},accepted),now);
});
test('a common change is refused, also when it is hidden in a record, and a later one retires the record',async t=>{
 const f=await project(t),base=f.commit(),old=await f.inputs(),games=[['studio-old','server/old.ts'],['studio-ember','server/ember.ts']];
 await f.policy(games);await f.add('studio-ember','EMBER','server/ember.ts');
 const good=await readFile(resolve(f.root,'server/run.ts'),'utf8');
 await f.put('server/run.ts',good.replace('op.stake*2','op.stake*2.1'));await assert.rejects(f.register('studio-ember',base),/recompute the proofs of every game/);
 await f.put('server/run.ts',good);await f.register('studio-ember',base);
 const file=resolve(f.root,REGISTRATIONS,'studio-ember-01.json'),record=JSON.parse(await readFile(file,'utf8'));
 const save=async edit=>{const copy=structuredClone(record);await edit(copy);await writeFile(file,JSON.stringify(copy));};
 await save(copy=>{copy.files['server/run.ts'].edits[0][2]=['// other'];});await assert.rejects(verifiedRegistrations(f.root),/do not restore/);
 // A forged record with matching hashes still has to pass the comparison.
 const forged=good.replace('op.stake*2','op.stake*2.1'),before=f.git(['show',base+':server/run.ts'])+'\n';await f.put('server/run.ts',forged);
 await save(copy=>{copy.files['server/run.ts']={before:hash(before),after:hash(forged),edits:reverseEdits(before,forged)};});await assert.rejects(verifiedRegistrations(f.root),/recompute the proofs of every game/);
 // After a real common change every proof is made again; the outdated record neither helps nor blocks.
 await save(()=>{});await f.put('server/run.ts',good.replace('op.stake*2','op.stake*2.1'));
 const now=await f.inputs(),accepted=await verifiedRegistrations(f.root);
 assert.deepEqual(registeredInputs('studio-old',now,old,accepted),now);assert.deepEqual(registeredInputs('studio-old',now,now,accepted),now);
});
