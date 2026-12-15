import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';

// The archive is bound to the historical commit, not the current runtime.
// Never regenerate the manifest from an evolving checkout.
assert(process.argv.includes('--check'), 'The first-floor archive is read-only. Use --check.');
const manifestPath = 'docs/game-math/github-games/manifest.json';
const manifest = JSON.parse(readFileSync(manifestPath,'utf8'));
const archiveRecord = '4acf61c22337d2d576e86f97a53bca61a58b0c1d';
const saved = execFileSync('git', ['cat-file','blob',archiveRecord + ':' + manifestPath], {encoding:'utf8'});
assert.deepEqual(manifest, JSON.parse(saved), 'Archived game list or source index changed.');
assert.equal(manifest.sourceCommit, 'cd9d390984499626934b88c7b5acd80e1bf681c3');
assert.equal(Object.keys(manifest.sources).length, 73);
for (const [file, digest] of Object.entries(manifest.sources)) {
  const blob = execFileSync('git', ['cat-file','blob',manifest.sourceCommit + ':' + file]);
  assert.equal(createHash('sha256').update(blob).digest('hex'), digest, file);
}
console.log('Verified 73 historical source files at ' + manifest.sourceCommit);
