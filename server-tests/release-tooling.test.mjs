import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, rm, mkdtemp, symlink } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { resolve, dirname } from 'node:path';
import { moduleFingerprinter, cachedModule, digest, inventory, regularPath } from '../scripts/module-build-cache.mjs';
import { releasePlan, assertClean, git, releaseFiles, verifyRelease, prepareRelease } from '../scripts/release.mjs';
import { buildServer } from '../scripts/build-application.mjs';

const parent = resolve('artifacts/work/release-tooling-tests');
await mkdir(parent, { recursive: true });
await writeFile(resolve(parent, 'owner.json'), JSON.stringify({ owner: 'release-tooling tests', purpose: 'Small synthetic fixtures', cleanupCondition: 'Remove after test process exits' }));
test.after(async () => { await rm(parent, { recursive: true }); });
async function fixture(t) {
  const root = await mkdtemp(resolve(parent, 'fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (name, data) => { await mkdir(dirname(resolve(root, name)), { recursive: true }); await writeFile(resolve(root, name), data); };
  await put('package.json', '{}'); await put('package-lock.json', '{}'); await put('tsconfig.json', '{}');
  await put('src/ui/A.ts', 'export const value = 1;'); await put('src/ui/B.ts', 'export const value = 2;');
  await put('public/assets/a/one.webp', 'image');
  const contract = { slug: 'a', gameId: 'test-a', apiVersion: 1, rulesVersion: 1, progressVersion: 1 };
  const config = { version: '1.0.0', assetRoots: ['a'] };
  return { root, put, contract, config, fingerprint: () => moduleFingerprinter(root, { esbuildVersion: 'test' }) };
}

test('cache invalidates dependent source, new resolution candidates, added media, config and toolchain', async t => {
  const f = await fixture(t), hash = () => f.fingerprint()(f.config, f.contract, ['src/ui/A.ts']);
  const first = await hash();
  await f.put('src/ui/B.ts', 'unrelated edit'); assert.equal(await hash(), first);
  await f.put('src/ui/A.ts', 'dependent edit'); assert.notEqual(await hash(), first);
  const second = await hash();
  await f.put('src/ui/A/index.ts', 'new resolution candidate'); assert.notEqual(await hash(), second);
  const third = await hash();
  await f.put('public/assets/a/two.webp', 'added media'); assert.notEqual(await hash(), third);
  const fourth = await hash();
  await f.put('tsconfig.json', '{"compilerOptions":{}}'); assert.notEqual(await hash(), fourth);
  assert.notEqual(await moduleFingerprinter(f.root, { esbuildVersion: 'new' })(f.config, f.contract, ['src/ui/A.ts']), await hash());
});

test('missing source and symlinked source or media cannot produce a cache hit', async t => {
  const f = await fixture(t), hash = () => f.fingerprint()(f.config, f.contract, ['src/ui/A.ts']);
  const first = await hash();
  await rm(resolve(f.root, 'src/ui/A.ts')); assert.notEqual(await hash(), first);
  await symlink(resolve(f.root, 'src/ui/B.ts'), resolve(f.root, 'src/ui/A.ts'));
  await assert.rejects(hash(), /symlink/);
  await rm(resolve(f.root, 'src/ui/A.ts')); await f.put('src/ui/A.ts', 'source');
  await symlink(resolve(f.root, 'src/ui/B.ts'), resolve(f.root, 'public/assets/a/escape.webp'));
  await assert.rejects(hash(), /symlink/);
});

test('cache validates every immutable output, rejects extras and restores a pointer without rebuilding', async t => {
  const f = await fixture(t), version = '1.0.0-aaaaaaaaaaaa';
  const folder = `module-dist/test-a/versions/${version}`;
  await f.put(folder + '/entry.js', 'entry'); await f.put(folder + '/manifest.json', '{}');
  const proof = { gameId: f.contract.gameId, version, files: 1, sourceFiles: { 'src/ui/A.ts': digest('export const value = 1;') },
    cache: { format: 1, fingerprint: await f.fingerprint()(f.config, f.contract, ['src/ui/A.ts']),
      outputs: await inventory(resolve(f.root, folder)) } };
  await f.put('module-build/a-proof.json', JSON.stringify(proof));
  const hit = await cachedModule(f.root, f.config, f.contract, f.fingerprint());
  assert.equal(hit.pointer.sha256, digest('{}'));
  await f.put(folder + '/extra.js', 'extra');
  await assert.rejects(cachedModule(f.root, f.config, f.contract, f.fingerprint()), /damaged/);
  await rm(resolve(f.root, folder + '/extra.js')); await f.put(folder + '/entry.js', 'corrupt');
  await assert.rejects(cachedModule(f.root, f.config, f.contract, f.fingerprint()), /damaged/);
});

test('path guards reject escaping paths and output symlinks', async t => {
  const f = await fixture(t);
  for (const path of ['../outside', '/etc/passwd', 'src/../package.json', 'src\\ui\\A.ts']) {
    await assert.rejects(regularPath(f.root, path), /Unsafe/);
  }
  await symlink(resolve(f.root, 'src/ui/A.ts'), resolve(f.root, 'src/link'));
  await assert.rejects(inventory(resolve(f.root, 'src')), /symlink/);
});

async function committedFixture(t) {
  const f = await fixture(t);
  git(f.root, ['init', '-q']); git(f.root, ['config', 'user.name', 'Release test']);
  git(f.root, ['config', 'user.email', 'release-test@example.invalid']);
  await f.put('.gitignore', 'module-build/\nmodule-dist/\ndist/\ndist-server/\n');
  git(f.root, ['add', '.']); git(f.root, ['commit', '-qm', 'baseline']);
  const base = git(f.root, ['rev-parse', 'HEAD']);
  await f.put('src/ui/A.ts', 'changed source');
  git(f.root, ['add', '.']); git(f.root, ['commit', '-qm', 'source change']);
  return { ...f, base };
}

test('release plan requires an explicit ancestor and catches unfinished tracked and untracked work', async t => {
  const f = await committedFixture(t);
  assert.throws(() => releasePlan(f.root), /--base/);
  assert.deepEqual(releasePlan(f.root, f.base).changed, ['src/ui/A.ts']);
  assertClean(f.root);
  await f.put('src/ui/A.ts', 'unfinished'); assert.throws(() => assertClean(f.root), /clean checkout/);
  git(f.root, ['checkout', '--', 'src/ui/A.ts']);
  await f.put('new.ts', 'untracked'); assert.throws(() => assertClean(f.root), /clean checkout/);
});

test('release verification rejects source drift, changed output and unexpected package files', async t => {
  const f = await committedFixture(t), version = '1.0.0-aaaaaaaaaaaa';
  const folder = `module-dist/test-a/versions/${version}`;
  await f.put(folder + '/manifest.json', '{}'); await f.put(folder + '/entry.js', 'entry');
  await f.put('module-dist/test-a/active.json', JSON.stringify({ manifest: `/game-modules/test-a/versions/${version}/manifest.json`, sha256: digest('{}') }));
  await f.put('module-build/build-report.json', JSON.stringify({ games: [{ gameId: 'test-a', version }] }));
  const manifest = { ...releasePlan(f.root, f.base), scope: 'modules', modules: ['a'], build: { passed: true },
    ...await releaseFiles(f.root, ['a']) };
  await f.put('module-build/release-manifest.json', JSON.stringify(manifest));
  await verifyRelease(f.root);
  await f.put(folder + '/entry.js', 'corrupt'); await assert.rejects(verifyRelease(f.root), /output changed/);
  await f.put(folder + '/entry.js', 'entry'); await f.put(folder + '/extra.js', 'extra');
  await assert.rejects(verifyRelease(f.root), /inventory changed/);
  await rm(resolve(f.root, folder + '/extra.js')); await f.put('src/ui/A.ts', 'unfinished');
  await assert.rejects(verifyRelease(f.root), /clean checkout/);
});

test('failed preflight removes a stale successful manifest and releases its own lock', async t => {
  const f = await committedFixture(t);
  await f.put('module-build/release-manifest.json', '{"passed":true}');
  await f.put('unfinished.ts', 'work');
  await assert.rejects(prepareRelease(f.root, { base: f.base, local: true }), /clean checkout/);
  await assert.rejects(readFile(resolve(f.root, 'module-build/release-manifest.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(resolve(f.root, 'module-build/release.lock/owner.json')), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(resolve(f.root, 'module-build/release-timings.json'))).passed, false);
});

test('a concurrent preparation cannot remove another preparation lock or its manifest', async t => {
  const f = await committedFixture(t);
  await f.put('module-build/release.lock/owner.json', '{"pid":123}');
  await f.put('module-build/release-manifest.json', 'other preparation');
  await assert.rejects(prepareRelease(f.root, { base: f.base, local: true }), { code: 'EEXIST' });
  assert.equal(await readFile(resolve(f.root, 'module-build/release-manifest.json'), 'utf8'), 'other preparation');
});

test('application release includes payment build metadata and rejects missing or changed metadata', async t => {
  const f = await committedFixture(t);
  await f.put('server/payments/index.ts', 'import pg from "pg"; import {value} from "./value"; console.log(pg, value);');
  await f.put('server/payments/value.ts', 'export const value = 7;');
  git(f.root, ['add', '.']); git(f.root, ['commit', '-qm', 'payment source']);
  await buildServer(f.root, 'server/payments/index.ts', 'payments.js');
  const metadataPath = 'dist-server/payments-meta.json';
  const metadataBytes = await readFile(resolve(f.root, metadataPath), 'utf8'), metadata = JSON.parse(metadataBytes);
  assert.deepEqual(Object.keys(metadata.inputs).sort(), ['server/payments/index.ts', 'server/payments/value.ts']);
  assert(metadata.outputs['dist-server/payments.js'].imports.some(row => row.path === 'pg' && row.external));
  await f.put('dist-server/index.js', 'backend'); await f.put('dist-server/crypto-reconcile.js', 'reconcile'); await f.put('dist-server/payout-signer.js', 'signer');
  await f.put('dist/admin.html', 'admin'); await f.put('module-dist/host-contracts.json', '{}');
  const version = '1.0.0-aaaaaaaaaaaa', folder = `module-dist/test-a/versions/${version}`;
  await f.put(folder + '/manifest.json', '{}'); await f.put(folder + '/entry.js', 'entry');
  await f.put('module-dist/test-a/active.json', JSON.stringify({manifest: `/game-modules/test-a/versions/${version}/manifest.json`, sha256: digest('{}')}));
  await f.put('module-build/build-report.json', JSON.stringify({games: [{gameId: 'test-a', version}]}));
  const manifest = {...releasePlan(f.root, f.base), scope: 'application', modules: null, build: {passed: true}, ...await releaseFiles(f.root)};
  assert.equal(manifest.files[metadataPath], digest(metadataBytes));
  await f.put('module-build/release-manifest.json', JSON.stringify(manifest)); await verifyRelease(f.root);
  await f.put(metadataPath, '{}'); await assert.rejects(verifyRelease(f.root), /output changed/);
  await rm(resolve(f.root, metadataPath)); await assert.rejects(verifyRelease(f.root), /ENOENT/);
  await f.put(metadataPath, metadataBytes); await verifyRelease(f.root);
  const workflow = await readFile(resolve('.github/workflows/game-rtp.yml'), 'utf8');
  assert(workflow.split(/\r?\n/).some(line => line.trim() === metadataPath));
});

async function reusableRelease(t){
 const f=await committedFixture(t),version='1.0.0-aaaaaaaaaaaa',folder=`module-dist/test-a/versions/${version}`;
 await f.put(folder+'/manifest.json','{}');await f.put(folder+'/entry.js','entry');
 await f.put('module-dist/test-a/active.json',JSON.stringify({manifest:`/game-modules/test-a/versions/${version}/manifest.json`,sha256:digest('{}')}));
 await f.put('module-build/build-report.json',JSON.stringify({games:[{gameId:'test-a',version}]}));
 const manifest={...releasePlan(f.root,f.base),scope:'modules',modules:['a'],build:{passed:true},...await releaseFiles(f.root,['a'])};
 await f.put('module-build/release-manifest.json',JSON.stringify(manifest));return{...f,manifest,folder};
}
test('preparing the identical verified selection reuses bytes without running another build',async t=>{
 const f=await reusableRelease(t),result=await prepareRelease(f.root,{base:f.base,local:true,modules:['a']});
 assert.equal(result.reused,true);assert.equal(result.sourceCommit,f.manifest.sourceCommit);
 const timings=JSON.parse(await readFile(resolve(f.root,'module-build/release-timings.json')));assert.equal(timings.reused,true);assert.deepEqual(timings.steps.map(s=>s.name),['reuse-verified-build']);
 assert.equal(await readFile(resolve(f.root,f.folder+'/entry.js'),'utf8'),'entry');
});
test('a damaged reusable build fails and invalidates stale success evidence',async t=>{
 const f=await reusableRelease(t);await f.put(f.folder+'/entry.js','damaged');await f.put('module-build/release-github.json','stale');
 await assert.rejects(prepareRelease(f.root,{base:f.base,local:true,modules:['a']}),/output changed/);
 for(const name of ['release-manifest.json','release-github.json'])await assert.rejects(readFile(resolve(f.root,'module-build',name)),{code:'ENOENT'});
});
test('GitHub verification performs one full pass after fetch and binds the exact manifest',async t=>{
 const f=await reusableRelease(t),remote=await mkdtemp(resolve(parent,'remote-'));t.after(()=>rm(remote,{recursive:true,force:true}));git(remote,['init','--bare','-q']);
 git(f.root,['remote','add','origin',remote]);git(f.root,['push','-q','origin','HEAD:main']);
 const {verifyGithub}=await import('../scripts/release.mjs');
 // Observe real Git without executing a POSIX shebang file on Windows.
 const binary=process.env.ROYAL_GIT_BINARY||'git',calls=[],originalSpawn=childProcess.spawn,originalExec=childProcess.execFileSync;
 let mutate=false;
 childProcess.execFileSync=function(file,args,options){if(file===binary)calls.push([...args]);return originalExec(file,args,options);};
 childProcess.spawn=function(file,args,options){
  if(file===binary)calls.push([...args]);
  const child=originalSpawn(file,args,options);
  if(file===binary&&args[0]==='fetch'&&mutate)child.once('exit',code=>{if(code===0)writeFileSync(resolve(f.root,f.folder+'/entry.js'),'changed during fetch');});
  return child;
 };
 syncBuiltinESMExports();
 try{
  const receipt=await verifyGithub(f.root);assert.equal(receipt.manifestSha256,digest(await readFile(resolve(f.root,'module-build/release-manifest.json'))));assert.equal(receipt.sourceCommit,f.manifest.sourceCommit);
  assert.equal(calls.filter(a=>a.join(' ')==='rev-parse HEAD^{tree}').length,1);
  mutate=true;await assert.rejects(verifyGithub(f.root),/output changed/);await assert.rejects(readFile(resolve(f.root,'module-build/release-github.json')),{code:'ENOENT'});
 }finally{childProcess.spawn=originalSpawn;childProcess.execFileSync=originalExec;syncBuiltinESMExports();}
});
