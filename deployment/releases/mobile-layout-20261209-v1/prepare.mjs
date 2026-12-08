// Package the twelve verified phone layout updates for the twelve-package installer.
// The installer is taken from the tool commit, which may equal the source commit.
// Usage:
// node deployment/releases/mobile-layout-20261209-v1/prepare.mjs <before.json> <prior-manifest-dir> <helpers.json> <browser-report.json> <out-dir> <tool-commit>
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {verifyRelease,assertClean} from '../../../scripts/release.mjs';
import {readHostProjection} from '../../../scripts/build-host-projection.mjs';

const folder='deployment/releases/mobile-layout-20261209-v1';
const projection=folder+'/module-projection.json';
const games=['caramel-carnival','caribbean-treasures','flooded-temple','girlhub','jackie-chan','last-convoy','meme-overload','neopolis','nitro-run','panda-dragon','velvet-reign','wild-nudge'];
// No source is new. The receipt lists every compiled source of the twelve games, also the ones that keep their bytes.
// Caribbean tsconfig.json stays outside it, as in caribbean-loader-20261202-v1.
const created=[],excluded=['games/caribbean-treasures/tsconfig.json'];
// The layout work changes only these sources; every other compiled game source keeps its live bytes.
const changed=['caramel-carnival/caramel-candy.css','caramel-carnival/package.json','caribbean-treasures/CaribbeanUI.ts','caribbean-treasures/package.json',
 'flooded-temple/ebbStyles.ts','flooded-temple/package.json','girlhub/GirlhubLayout.ts','girlhub/girlhub.css','girlhub/package.json',
 'jackie-chan/JackieUI.ts','jackie-chan/jackie.css','jackie-chan/package.json','last-convoy/last-convoy.css','last-convoy/package.json',
 'meme-overload/MemeLayout.ts','meme-overload/meme-overload.css','meme-overload/package.json','neopolis/NeopolisBoss.ts','neopolis/neopolis.css','neopolis/package.json',
 'nitro-run/NitroRunLayout.ts','nitro-run/nitro-run-layout.css','nitro-run/nitro-run.css','nitro-run/package.json',
 'panda-dragon/mountPanda.tsx','panda-dragon/package.json','panda-dragon/panda.css','velvet-reign/VelvetReignUI.ts','velvet-reign/package.json','velvet-reign/velvet-reign.css',
 'wild-nudge/StarSpinLayout.ts','wild-nudge/package.json','wild-nudge/reactor.css'].map(name=>'games/'+name);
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

const sources=Object.keys(release.moduleProjection.inputs).filter(name=>games.some(slug=>name.startsWith('games/'+slug+'/'))&&!excluded.includes(name)).sort();
assert(changed.every(name=>sources.includes(name)),'A changed source is not compiled');
const source={};
for(const name of sources){
 const bytes=reader.read(name),digest=hash(bytes);
 assert.equal(release.moduleProjection.inputs[name],digest,'Source absent from the compiled modules: '+name);
 source[name]=put('source/'+name,bytes);
}
assert(created.every(name=>!before.source[name]),'A new source already exists in production');
assert(changed.every(name=>before.source[name]&&before.source[name]!==source[name]),'A changed source keeps its production bytes');
// Production keeps some sources with CRLF line ends; the projection compiles their LF bytes.
assert(sources.filter(name=>!changed.includes(name)).every(name=>before.sourceLF[name]===source[name]),'An unchanged source differs from production');

const report=JSON.parse(fs.readFileSync(reportFile));
assert.equal(report.connectedHostPassed,true);assert.equal(report.recoveryPassed,true);
const browserReportSha256=put('browser-validation.json',fs.readFileSync(reportFile));
const ids=['studio-caramel-carnival','studio-caribbean-treasures','studio-flooded-temple','studio-afterglow','original-jackie-chan','studio-last-convoy',
 'studio-meme-overload','studio-neopolis','studio-nitro-run','panda-dragon-preview','studio-velvet-reign','studio-wild-nudge'];
assert.deepEqual(release.packages.map(row=>row.gameId),ids);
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
 proof.games[game]={passed:true,kind:'verified-mobile-layout',beforeManifest:hash(priorBytes),afterManifest:files['manifest.json'],
  beforeEntry:prior.files[prior.entry],afterEntry:manifest.files[manifest.entry],browserReportSha256};
}
const programProofSha256=put('program-proof.json',JSON.stringify(proof,null,2)+'\n');
const operator={sourceCommit:release.sourceCommit,wrapperSourceCommit:toolCommit,packages,
 beforeSha256:hash(fs.readFileSync(beforeFile)),source,helpers,wrapperSha256:hash(wrapper),publisherSha256:hash(publisher),
 releaseManifestSha256:hash(fs.readFileSync('module-build/release-manifest.json')),receiptSha256:hash(fs.readFileSync('module-build/release-github.json')),
 programProofSha256};
put('operator.json',JSON.stringify(operator,null,2)+'\n');
console.log(JSON.stringify({sourceCommit:release.sourceCommit,toolCommit,versions:Object.fromEntries(ids.map(g=>[g,packages[g].version])),outDir}));
