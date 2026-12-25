import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {REGISTRATIONS, applyEdits, canonical, checkPositions, compareSources, gameIdentity, readRegistrations, reverseEdits, sourceWords, verifiedRegistrations} from './game-math/game-registrations.mjs';
import {checkTools, sourceOwners} from './release-ci-scope.mjs';

// npm run register:game -- --game studio-new-slot [--base <commit>]
// Records what a new game wrote into the shared sources, so the proofs of the other games stay valid without a
// recomputation. Fails when the change is not limited to the new game: then every game has to be recomputed.
const POLICY='scripts/game-math/rtp-policy.json',digest=text=>createHash('sha256').update(text).digest('hex');
export async function registerGame(root,game,{base,write=true,tools}={}){
 const git=args=>execFileSync(process.env.ROYAL_GIT_BINARY||'git',args,{cwd:root,encoding:'utf8',maxBuffer:1<<28,stdio:['ignore','pipe','ignore']});
 const policy=JSON.parse(await readFile(resolve(root,POLICY),'utf8'));
 if(!policy.profiles?.[game]&&!policy.stakePolicies?.[game])throw Error('Add '+game+' to '+POLICY+' first');
 base=git(['rev-parse',base??git(['merge-base','HEAD','origin/main']).trim()]).trim();
 const known=new Set(git(['ls-tree','-r','--name-only','-z',base]).split('\0')),old=name=>canonical(Buffer.from(git(['show',base+':'+name])));
 const now=async name=>canonical(await readFile(resolve(root,name)));
 const owners=sourceOwners(policy),shared=new Set([...owners].filter(([,games])=>[...games].some(id=>id!==game)).map(([name])=>name));
 for(const name of tools??await checkTools(root))if(!owners.has(name))shared.add(name);
 const changed=[];
 for(const name of [...shared].sort())if(known.has(name)&&/\.(?:ts|mjs|js)$/.test(name)&&await now(name)!==old(name))changed.push(name);
 // The names the change brings: what the own files export and new names with the title of the game in them.
 const own=await gameIdentity(root,policy,game),title=game.replace(/^(?:studio|original|royal|github|variant)-/,'').split('-'),stem=title.find(part=>part.length>=4)??title.join('');
 const words=name=>name.replace(/([a-z\d])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z\d]+/);
 const before=new Map(changed.map(name=>[name,sourceWords(name,old(name))])),files={},names=new Set(),compared=[];
 const kinds=own.sharing.size?[]:[...own.kinds];for(const kind of kinds)names.add(kind);
 for(const name of changed)for(const word of sourceWords(name,await now(name)))
  if((own.exported.has(word)||words(word).includes(stem))&&![...before.values()].some(list=>list.has(word)))names.add(word);
 const records=await readRegistrations(root),published=new Set(git(['ls-tree','-r','--name-only',base,'--',REGISTRATIONS]).split('\n').filter(Boolean).map(name=>name.split('/').at(-1)));
 for(const name of changed){
  const previous=old(name),text=await now(name),edits=reverseEdits(previous,text);
  if(applyEdits(text,edits)!==previous)throw Error('The recorded edits do not restore '+name);
  compared.push(compareSources(name,previous,text,{names:new Set([...names].filter(word=>!before.get(name).has(word))),identity:new Set([...own.identity,...kinds]),strings:own.strings}));
  files[name]={before:digest(previous),after:digest(text),edits};
 }
 checkPositions(compared);
 if(!changed.length)return {game,base,files:[],record:null};
 const unpublished=records.filter(record=>record.game===game&&!published.has(record.file)).map(record=>record.number);
 const number=unpublished[0]??Math.max(0,...records.filter(record=>record.game===game).map(record=>record.number))+1;
 if(unpublished.length>1)throw Error('Keep one unpublished registration of '+game);
 const file=game+'-'+String(number).padStart(2,'0')+'.json';
 if(write){
  await mkdir(resolve(root,REGISTRATIONS),{recursive:true});
  await writeFile(resolve(root,REGISTRATIONS,file),JSON.stringify({schemaVersion:1,game,names:[...names].sort(),files},null,1)+'\n');
  await verifiedRegistrations(root);
 }
 return {game,base,record:REGISTRATIONS+'/'+file,files:changed};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const option=name=>{const at=process.argv.indexOf(name);return at<0?undefined:process.argv[at+1];},game=option('--game');
 if(!game)throw Error('Use --game <id> [--base <commit>]');
 console.log(JSON.stringify(await registerGame(fileURLToPath(new URL('../',import.meta.url)),game,{base:option('--base')}),null,1));
}
