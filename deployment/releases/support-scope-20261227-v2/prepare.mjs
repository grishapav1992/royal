// Package the game server whose assistant offers an operator only for a problem of the player. The mirror bundle follows; modules and payment programs stay.
// The server image is built on a verified one-layer copy of the running image, see flatten.py and flat.json.
// Usage: node deployment/releases/support-scope-20261227-v2/prepare.mjs <before.json> <empty-destination>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { readHostProjection } from '../../../scripts/build-host-projection.mjs';

const name = 'support-scope-20261227-v2';
const folder = 'deployment/releases/' + name;
const [snapshotFile, destination] = process.argv.slice(2);
assert(snapshotFile && destination, 'Specify the production snapshot and an empty destination');
const out = resolve(destination);
const root = process.cwd();
const git = (...args) => execFileSync(process.env.ROYAL_GIT_BINARY || 'git', args, { maxBuffer: 64 * 1024 ** 2 });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const before = JSON.parse(readFileSync(snapshotFile));
const manifestBytes = readFileSync('module-build/release-manifest.backend.json');
const receiptBytes = readFileSync('module-build/release-github.backend.json');
const release = JSON.parse(manifestBytes);
const receipt = JSON.parse(receiptBytes);
const committed = file => git('show', release.sourceCommit + ':' + file);
const scope = JSON.parse(committed(folder + '/scope.json'));

assert.equal(git('status', '--porcelain').toString().trim(), '');
assert.equal(git('rev-parse', 'HEAD').toString().trim(), release.sourceCommit);
assert.equal(receipt.sourceCommit, release.sourceCommit);
assert.equal(receipt.manifestSha256, digest(manifestBytes));
for (const commit of [release.sourceCommit, receipt.remoteMain]) git('merge-base', '--is-ancestor', commit, 'origin/main');
assert(release.clean && release.build.passed && release.scope === 'backend' && receipt.scope === 'backend' && !release.hostProjection);
assert.equal(release.baseCommit, before.sourceCommit);
assert(before.container.health === 'healthy' && before.container.image === before.preparedImage);
assert.deepEqual(before.program, before.preparedProgram);

// Every projected input is either a reviewed change of this release or the production text.
const sources = new Map();
{
  const changed = scope.backend;
  const allowed = { ...scope.backendPreserved, ...scope.backendBuildInputs };
  const projection = release.backendProjection;
  const reader = await readHostProjection(root, projection.config, { strictOrigins: true });
  assert.equal(reader.sha256, projection.sha256);
  assert.equal(projection.productionCommit, before.sourceCommit);
  for (const [file, hash] of Object.entries(changed)) {
    assert.equal(projection.inputs[file], hash, 'Missing release input: ' + file);
    assert(![before.source[file], before.sourceLF[file]].includes(hash), 'Source already published: ' + file);
    sources.set(file, reader.read(file));
  }
  for (const [file, hash] of Object.entries(projection.inputs)) {
    assert([changed[file], allowed[file], before.source[file], before.sourceLF[file]].includes(hash), 'Unreviewed production input: ' + file);
  }
}

assert(!Object.keys(release.files).some(file => file.startsWith('dist/')), 'Unexpected client bundle');
assert.deepEqual(scope.sourceUpdates, {});
assert(!existsSync(out), 'Payload already exists');
mkdirSync(resolve(out, 'server-delta'), { recursive: true });
function write(file, bytes) {
  assert(!isAbsolute(file) && !file.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.env')));
  const target = resolve(out, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes, { flag: 'wx' });
  return digest(bytes);
}
const expected = { ...scope.sourceUpdates, ...scope.backend };
const changed = {};
for (const [file, bytes] of sources) {
  changed[file] = write('source/' + file, bytes);
  assert.equal(changed[file], expected[file]);
}
const delta = {};
mkdirSync(resolve(out, 'dist-delta'));
const backend = readFileSync('dist-server/index.js');
assert.equal(digest(backend), release.files['dist-server/index.js']);
assert.equal(digest(backend), release.backendProjection.output.sha256);
assert.notEqual(digest(backend), before.program['dist-server/index.js']);
const serverDelta = { 'index.js': write('server-delta/index.js', backend) };

const references = {
  'production-guard.py': 'deployment/releases/skin-offers-20261105-v2/deploy.py',
  'engine-build.py': 'deployment/releases/shared-stakes-20261101-v1/engine_build.py',
  'overlay-base.py': 'deployment/releases/cat-purr-hall-only-20261030-v1/deploy.py',
  'snapshot-base.py': 'deployment/releases/universal-spins-20261031-v1/snapshot.py',
  'runtime-inventory.cjs': 'deployment/releases/cat-purr-hall-only-20261030-v1/runtime-inventory.cjs',
  'quiesce.cjs': 'deployment/releases/heatwave-20261208-v1/quiesce.cjs',
  'quiesce-base.cjs': 'deployment/releases/cat-purr-hall-only-20261030-v1/quiesce.cjs',
  'financial_gate.py': 'deployment/releases/cat-purr-hall-only-20261030-v1/financial_gate.py',
  'image_metadata.py': 'deployment/releases/remove-reward-games-catalog-20261031-v1/image_metadata.py',
  'scope.json': folder + '/scope.json',
  'flatten.py': folder + '/flatten.py',
  'flat.json': folder + '/flat.json',
};
assert.equal(JSON.parse(committed(folder + '/flat.json')).parent, before.preparedImage, 'The one-layer copy belongs to another image');
const support = Object.fromEntries(Object.entries(references).map(([file, source]) => [file, write(file, committed(source))]));
const manifest = {
  release: name, sourceCommit: release.sourceCommit, baseCommit: before.sourceCommit, before,
  changed, delta, serverDelta, support, activeGames: scope.activeBefore, addedGames: [], restoredGames: [],
  helperSha256: write('deploy.py', committed(folder + '/deploy.py')),
  snapshotSha256: write('snapshot.py', committed('deployment/releases/mira-walk-24-20261107-v1/snapshot.py')),
  releaseManifestSha256: write('release-manifest.json', manifestBytes),
  receiptSha256: write('release-github.json', receiptBytes),
};
write('install-manifest.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ release: name, sourceFiles: Object.keys(changed).length, clientFiles: Object.keys(delta).length, backendFiles: 1 }));
