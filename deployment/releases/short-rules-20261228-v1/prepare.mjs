// Package the short game rules of the thirty active games for the set installer.
// The installer is taken from the tool commit, which may equal the source commit.
// Usage:
// node deployment/releases/short-rules-20261228-v1/prepare.mjs <before.json> <prior-manifest-dir> <helpers.json> <browser-report.json> <out-dir> <tool-commit>
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {verifyRelease,assertClean} from '../../../scripts/release.mjs';
import {readHostProjection} from '../../../scripts/build-host-projection.mjs';

const folder='deployment/releases/short-rules-20261228-v1';
const projection=folder+'/module-projection.json';
const games=['caramel-carnival',
 'cosmic-escape',
 'girlhub',
 'last-convoy',
 'meme-overload',
 'nitro-run',
 'velvet-reign',
 'cr-vs-leo',
 'flag-battle',
 'flooded-temple',
 'wild-nudge',
 'last-exit',
 'royal-roulette',
 'neopolis',
 'forest-heart',
 'jackie-chan',
 'royal-plinko',
 'caribbean-treasures',
 'dracona',
 'thunder-hall',
 'mira-bar',
 'heatwave',
 'panda-dragon',
 'durak',
 'crazy-eights',
 'transfer-durak',
 'variant-war',
 'variant-duel',
 'variant-blackjack-target',
 'variant-triple-poker'],
 ids=['studio-caramel-carnival',
 'studio-cosmic-escape',
 'studio-afterglow',
 'studio-last-convoy',
 'studio-meme-overload',
 'studio-nitro-run',
 'studio-velvet-reign',
 'original-cr-vs-leo',
 'flag-battle',
 'studio-flooded-temple',
 'studio-wild-nudge',
 'github-crash',
 'royal-roulette',
 'studio-neopolis',
 'studio-forest-heart',
 'original-jackie-chan',
 'royal-plinko',
 'studio-caribbean-treasures',
 'studio-dracona',
 'studio-thunder-hall',
 'studio-mira-bar',
 'studio-heatwave',
 'panda-dragon-preview',
 'durak',
 'crazy-eights',
 'transfer-durak',
 'variant-war',
 'variant-duel',
 'variant-blackjack-target',
 'variant-triple-poker'];
// Three shared files are new. The receipt lists every compiled source of the games, also the ones that keep their bytes.
// These tsconfig files stay outside it: the live packages were compiled from other copies than the ones the host keeps.
const created=['src/ui/short-rules.css',
 'src/ui/shortRules.ts',
 'src/ui/shortRulesStyles.ts'],
 excluded=['games/caribbean-treasures/tsconfig.json',
 'games/cosmic-escape/tsconfig.json'];
const changed=['games/caramel-carnival/CaramelCarnivalUI.ts',
 'games/caramel-carnival/package.json',
 'games/caribbean-treasures/CaribbeanUI.ts',
 'games/caribbean-treasures/package.json',
 'games/cosmic-escape/CosmicEscapeUI.ts',
 'games/cosmic-escape/package.json',
 'games/cr-vs-leo/CrLeoUI.ts',
 'games/cr-vs-leo/package.json',
 'games/crazy-eights/package.json',
 'games/dracona/DraconaUI.ts',
 'games/dracona/entry.ts',
 'games/dracona/package.json',
 'games/dracona/text.ts',
 'games/durak/package.json',
 'games/flag-battle/FlagBattleUI.ts',
 'games/flag-battle/package.json',
 'games/flooded-temple/CascadeUI.ts',
 'games/flooded-temple/entry.ts',
 'games/flooded-temple/package.json',
 'games/flooded-temple/priorityStyles.ts',
 'games/forest-heart/ForestHeartUI.ts',
 'games/forest-heart/copy.ts',
 'games/forest-heart/package.json',
 'games/forest-heart/styles.ts',
 'games/girlhub/AfterglowUI.ts',
 'games/girlhub/package.json',
 'games/heatwave/HeatwaveGame.tsx',
 'games/heatwave/en.ts',
 'games/heatwave/entry.ts',
 'games/heatwave/package.json',
 'games/jackie-chan/JackieUI.ts',
 'games/jackie-chan/package.json',
 'games/last-convoy/LastConvoyUI.ts',
 'games/last-convoy/package.json',
 'games/last-exit/layout.ts',
 'games/last-exit/package.json',
 'games/last-exit/text.ts',
 'games/meme-overload/MemeOverloadUI.ts',
 'games/meme-overload/package.json',
 'games/mira-bar/MiraBarGame.tsx',
 'games/mira-bar/en.ts',
 'games/mira-bar/entry.ts',
 'games/mira-bar/package.json',
 'games/neopolis/NeopolisUI.ts',
 'games/neopolis/copy.ts',
 'games/neopolis/package.json',
 'games/nitro-run/NitroRunUI.ts',
 'games/nitro-run/package.json',
 'games/panda-dragon/GameInfo.tsx',
 'games/panda-dragon/entry.ts',
 'games/panda-dragon/package.json',
 'games/royal-plinko/package.json',
 'games/royal-roulette/RoyalRoulette.ts',
 'games/royal-roulette/package.json',
 'games/thunder-hall/ThunderHallGame.tsx',
 'games/thunder-hall/en.ts',
 'games/thunder-hall/entry.ts',
 'games/thunder-hall/package.json',
 'games/transfer-durak/package.json',
 'games/variant-blackjack-target/package.json',
 'games/variant-duel/package.json',
 'games/variant-triple-poker/package.json',
 'games/variant-war/package.json',
 'games/velvet-reign/VelvetReignUI.ts',
 'games/velvet-reign/package.json',
 'games/wild-nudge/GalacticReactorUI.ts',
 'games/wild-nudge/package.json',
 'src/ui/CardDuelView.ts',
 'src/ui/CardTableView.ts',
 'src/ui/VolcanicPlinkoUI.ts',
 'src/ui/cardDuelEn.ts',
 'src/ui/stakeRules.ts'];
const shared=['src/ui/CardDuelView.ts',
 'src/ui/CardTableView.ts',
 'src/ui/VolcanicPlinkoUI.ts',
 'src/ui/cardDuelEn.ts',
 'src/ui/stakeRules.ts',
 'src/ui/short-rules.css',
 'src/ui/shortRules.ts',
 'src/ui/shortRulesStyles.ts'];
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

const sources=Object.keys(release.moduleProjection.inputs).filter(name=>!excluded.includes(name)&&(shared.includes(name)||games.some(slug=>name.startsWith('games/'+slug+'/')))).sort();
assert([...changed,...created].every(name=>sources.includes(name)),'A changed source is not compiled');
const source={};
for(const name of sources){
 const bytes=reader.read(name),digest=hash(bytes);
 assert.equal(release.moduleProjection.inputs[name],digest,'Source absent from the compiled modules: '+name);
 source[name]=put('source/'+name,bytes);
}
assert(created.every(name=>!before.source[name]),'A new source already exists in production');
assert(changed.every(name=>before.source[name]&&before.source[name]!==source[name]),'A changed source keeps its production bytes');
// Production keeps some sources with CRLF line ends; the projection compiles their LF bytes.
assert(sources.filter(name=>!changed.includes(name)&&!created.includes(name)).every(name=>before.sourceLF[name]===source[name]),'An unchanged source differs from production');

const report=JSON.parse(fs.readFileSync(reportFile));
assert.equal(report.connectedHostPassed,true);assert.equal(report.recoveryPassed,true);
const browserReportSha256=put('browser-validation.json',fs.readFileSync(reportFile));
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
 proof.games[game]={passed:true,kind:'verified-short-rules',beforeManifest:hash(priorBytes),afterManifest:files['manifest.json'],
  beforeEntry:prior.files[prior.entry],afterEntry:manifest.files[manifest.entry],browserReportSha256};
}
const programProofSha256=put('program-proof.json',JSON.stringify(proof,null,2)+'\n');
const operator={sourceCommit:release.sourceCommit,wrapperSourceCommit:toolCommit,packages,
 beforeSha256:hash(fs.readFileSync(beforeFile)),source,helpers,wrapperSha256:hash(wrapper),publisherSha256:hash(publisher),
 releaseManifestSha256:hash(fs.readFileSync('module-build/release-manifest.json')),receiptSha256:hash(fs.readFileSync('module-build/release-github.json')),
 programProofSha256};
put('operator.json',JSON.stringify(operator,null,2)+'\n');
console.log(JSON.stringify({sourceCommit:release.sourceCommit,toolCommit,versions:Object.fromEntries(ids.map(g=>[g,packages[g].version])),outDir}));
