// Package the return of the original Mortal Kombat package for publish.py.
// Usage: node deployment/releases/mk-restore-20261129-v1/prepare.mjs <before.json> <helpers.json> <helpers-dir-name> <empty-destination>
// helpers.json holds the SHA-256 of snapshot.py, snapshot-base.py and image_metadata.py in that server folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const name = 'mk-restore-20261129-v1';
const folder = 'deployment/releases/' + name;
const [beforeFile, helpersFile, helpersDir, destination] = process.argv.slice(2);
assert(destination && /^[a-z0-9-]+$/.test(helpersDir), 'Usage: prepare.mjs <before.json> <helpers.json> <helpers-dir-name> <out>');
const git = (...args) => execFileSync(process.env.ROYAL_GIT_BINARY || 'git', args, { maxBuffer: 64 * 1024 ** 2 });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const ORIGINAL = '636003b635b5f5c69806ceb8ad95edd1d4014fbd';
const VERSION = '1.0.0-4842dcd3532d';
// Reviewed on the server: the retained original manifest, the original pointer bytes recorded in the module
// history before Night Fight, and the live standard publisher.
const MANIFEST = '6cc8801906741cc4504176c37e0861ca0d812b56ec6de19c7fe315f3a2be56e8';
const POINTER_AFTER = '5f52a6ce2a6d56409e74e41072e43daf69318b933908453ac1e1f4b9f418ae5a';
const PUBLISHER = 'bc5589c8f96e452841d4fbeb8661783194f29cee5b8b32bb72b18a108c471a7a';
const restoredNames = ['CombatUI.ts', 'combat.css', 'package.json', 'tsconfig.json'].map(file => 'games/mortal-kombat/' + file);
const removed = ['games/mortal-kombat/arena.ts'];

assert.equal(git('status', '--porcelain').toString().trim(), '');
const sourceCommit = git('rev-parse', 'HEAD').toString().trim();
git('merge-base', '--is-ancestor', sourceCommit, 'origin/main');
const before = JSON.parse(readFileSync(beforeFile));
const helpers = JSON.parse(readFileSync(helpersFile));
assert.deepEqual(Object.keys(helpers).sort(), ['image_metadata.py', 'snapshot-base.py', 'snapshot.py']);
assert(before.container.health === 'healthy' && before.container.image === before.preparedImage);
assert(!existsSync(resolve(destination)), 'Payload already exists');

const restored = {};
const write = (file, bytes) => { const target = resolve(destination, file); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, bytes, { flag: 'wx' }); return digest(bytes); };
for (const file of restoredNames) {
  const bytes = git('show', sourceCommit + ':' + file);
  assert.equal(digest(bytes), digest(git('show', ORIGINAL + ':' + file)), 'Main differs from the original source: ' + file);
  assert.notEqual(digest(bytes), before.source[file], 'Source already restored: ' + file);
  restored[file] = write('source/' + file, bytes);
}
for (const file of removed) {
  assert(before.source[file], 'Production has no ' + file);
  assert.throws(() => git('cat-file', '-e', sourceCommit + ':' + file), 'Main still has ' + file);
}
const operator = {
  release: name, sourceCommit, version: VERSION, manifestSha256: MANIFEST,
  pointerBeforeSha256: before.moduleFiles['/opt/royal-game-modules/mortal-kombat/active.json'], pointerAfterSha256: POINTER_AFTER,
  publisherSha256: PUBLISHER, helpersDir: '/opt/royal-releases/' + helpersDir, helpers,
  restored, removed: Object.fromEntries(removed.map(file => [file, before.source[file]])),
  liveBefore: Object.fromEntries([...restoredNames, ...removed].map(file => [file, before.source[file]])),
  wrapperSha256: write('publish.py', git('show', sourceCommit + ':' + folder + '/publish.py')),
  beforeSha256: write('before.json', readFileSync(beforeFile)),
};
write('operator.json', JSON.stringify(operator, null, 2) + '\n');
console.log(JSON.stringify({ release: name, sourceCommit, restored: Object.keys(restored).length, removed: removed.length }));
