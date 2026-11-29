// Package the verified floor 2 table redesign (air hockey, pool, chess, the shared piano view and Tsu-e-fa)
// for the five-package installer. The installer is taken from the tool commit, which may equal the source commit.
// Usage:
// node deployment/releases/floor2-tables-20261129-v1/prepare.mjs <before.json> <prior-manifest-dir> <helpers.json> <browser-report.json> <out-dir> <tool-commit>
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {verifyRelease,assertClean} from '../../../scripts/release.mjs';
import {readHostProjection} from '../../../scripts/build-host-projection.mjs';

const folder='deployment/releases/floor2-tables-20261129-v1';
const projection=folder+'/module-projection.json';
const games=['hockey','pool','chess','piano','tsu-e-fa'];
// Four shared view files are new on the server. The receipt lists every source that differs from the host release.
const created=['src/ui/balcony-match.css','src/ui/chess-club.css','src/ui/floor2En.ts','src/ui/poolColors.ts'];
const sources=[...created,'src/ui/ActivityGameView.ts','src/ui/ChessBoard.ts','src/ui/TableRenderer.ts',
 'games/tsu-e-fa/TsuDuelUI.ts','games/tsu-e-fa/tsu-duel.css'];
const git=process.env.ROYAL_GIT_BINARY||'git';
const [beforeFile,priorDir,helpersFile,reportFile,outDir,toolRef]=process.argv.slice(2);
assert(toolRef,'Usage: prepare.mjs <before.json> <prior-manifest-dir> <helpers.json> <browser-report.json> <out-dir> <tool-commit>');
assertClean(process.cwd());
const release=await verifyRelease(process.cwd());
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const before=JSON.parse(fs.readFileSync(beforeFile)),helpers=JSON.parse(fs.readFileSync(helpersFile));
assert.deepEqual(Object.keys(helpers).sort(),['image_metadata.py','snapshot-base.py','snapshot.py']);
const toolCommit=execFileSync(git,['rev-parse','--verify',toolRef+'^{commit}'],{encoding:'utf8'}).trim();
execFileSync(git,['merge-base','--is-ancestor',toolCommit,'origin/main']);
execFileSync(git,['merge-base','--is-ancestor',release.sourceCommit,'origin/main']);
assert.equal(release.scope,'modules');assert.deepEqual(release.modules,games);
assert.equal(release.baseCommit,before.sourceCommit,'Release targets another production baseline');
const reader=await readHostProjection(process.cwd(),projection,{strictOrigins:true});

assert(!fs.existsSync(outDir));fs.mkdirSync(outDir,{recursive:true});
const put=(name,bytes)=>{
 assert(!path.isAbsolute(name)&&!name.split('/').some(p=>p==='..'||p.startsWith('.env')));
 const target=path.join(outDir,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes,{flag:'wx'});return hash(bytes);
};
const wrapper=execFileSync(git,['show',toolCommit+':'+folder+'/publish.py']);
const publisher=execFileSync(git,['show',release.sourceCommit+':scripts/game-module-release.py']);
put('before.json',fs.readFileSync(beforeFile));put('publish.py',wrapper);
put('release-manifest.json',fs.readFileSync('module-build/release-manifest.json'));
// The prepared manifest also protects the unfinished delivery during retention.
put('install-manifest.json',fs.readFileSync('module-build/release-manifest.json'));
put('release-github.json',fs.readFileSync('module-build/release-github.json'));
const receipt=JSON.parse(fs.readFileSync('module-build/release-github.json'));assert.equal(receipt.sourceCommit,release.sourceCommit);

const source={};
for(const name of sources){
 const bytes=reader.read(name),digest=hash(bytes);
 assert.equal(release.moduleProjection.inputs[name],digest,'Source absent from the compiled modules: '+name);
 source[name]=put('source/'+name,bytes);
}
assert(created.every(name=>!before.source[name]),'A new view file already exists in production');
assert(sources.filter(name=>!created.includes(name)).every(name=>before.source[name]&&before.source[name]!==source[name]),'A listed source is not a production change');

const report=JSON.parse(fs.readFileSync(reportFile));
assert.equal(report.connectedHostPassed,true);assert.equal(report.recoveryPassed,true);
const browserReportSha256=put('browser-validation.json',fs.readFileSync(reportFile));
assert.deepEqual(release.packages.map(row=>row.gameId),games);
const packages={},proof={sourceCommit:release.sourceCommit,games:{}};
for(const row of release.packages){
 const game=row.gameId,pointer=JSON.parse(fs.readFileSync(row.pointer));
 const manifestPath=pointer.manifest.replace('/game-modules/','module-dist/'),manifestBytes=fs.readFileSync(manifestPath),manifest=JSON.parse(manifestBytes);
 const priorBytes=fs.readFileSync(path.join(priorDir,game+'.json')),prior=JSON.parse(priorBytes);
 assert.equal(hash(priorBytes),before.moduleFiles['/opt/royal-game-modules/'+game+'/versions/'+prior.version+'/manifest.json'],'Prior manifest is not the installed one: '+game);
 assert.notEqual(prior.version,manifest.version);
 assert.deepEqual(Object.fromEntries(['apiVersion','rulesVersion','progressVersion'].map(k=>[k,manifest[k]])),before.moduleHost.games[game]);
 const files={'manifest.json':hash(manifestBytes),...manifest.files};
 for(const [name,digest]of Object.entries(files)){
  const from=path.join(path.dirname(manifestPath),name);assert.equal(hash(fs.readFileSync(from)),digest);
  assert.equal(release.files[path.dirname(manifestPath).replaceAll('\\','/')+'/'+name],digest);
  const target=path.join(outDir,'packages',game,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.linkSync(from,target);
 }
 const checked=report.games?.[game];
 assert(checked&&checked.version===manifest.version&&checked.moduleManifestSha256===files['manifest.json'],'Browser report misses the package: '+game);
 packages[game]={version:manifest.version,files,pointerSha256:release.files[row.pointer],
  beforePointerSha256:before.moduleFiles['/opt/royal-game-modules/'+game+'/active.json'],priorVersion:prior.version};
 proof.games[game]={passed:true,kind:'verified-floor2-tables',beforeManifest:hash(priorBytes),afterManifest:files['manifest.json'],
  beforeEntry:prior.files[prior.entry],afterEntry:manifest.files[manifest.entry],browserReportSha256};
}
const programProofSha256=put('program-proof.json',JSON.stringify(proof,null,2)+'\n');
const operator={sourceCommit:release.sourceCommit,wrapperSourceCommit:toolCommit,packages,
 beforeSha256:hash(fs.readFileSync(beforeFile)),source,helpers,wrapperSha256:hash(wrapper),publisherSha256:hash(publisher),
 releaseManifestSha256:hash(fs.readFileSync('module-build/release-manifest.json')),receiptSha256:hash(fs.readFileSync('module-build/release-github.json')),
 programProofSha256};
put('operator.json',JSON.stringify(operator,null,2)+'\n');
console.log(JSON.stringify({sourceCommit:release.sourceCommit,toolCommit,versions:Object.fromEntries(games.map(g=>[g,packages[g].version])),outDir}));
