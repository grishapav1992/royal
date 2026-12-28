import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

const folder = resolve('deployment/mirror-proxy'), sha = text => createHash('sha256').update(text).digest('hex');
const put = (path, text, mode) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); if (mode) chmodSync(path, mode); };
const files = dir => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  .map(entry => join(entry.parentPath, entry.name)).sort().map(path => [relative(dir, path), readFileSync(path, 'utf8')]));

/** A mirror folder with a healthy edge, and the publication steps of the workflow against it. */
function site(t) {
  const root = mkdtempSync(join(tmpdir(), 'mirror-changed-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  put(join(root, 'render-config.sh'), '#!/bin/sh\nexit 0\n', 0o755);
  put(join(root, 'domains.txt'), 'royal-park.top\n');
  put(join(root, 'bin/sleep'), '#!/bin/sh\nexit 0\n', 0o755);
  put(join(root, 'bin/curl'), `#!/bin/sh
case "$*" in
  *evil.example.com*) printf 403 ;;
  *api/auth/login*) printf 400 ;;
  *127.0.0.1/admin|*127.0.0.1/admin.html) printf 404 ;;
  *) printf 200 ;;
esac
`, 0o755);
  const dist = join(root, 'dist'), incoming = join(root, '.incoming');
  const listing = () => { try { return Object.entries(files(dist)).map(([name, text]) => `${sha(text)}  dist/${name}\n`).join(''); } catch { return ''; } };
  return { root, dist, listing, publish(commit, bundle, { live = listing(), before = () => {} } = {}) {
    const stage = join(root, 'stage');
    rmSync(stage, { recursive: true, force: true });
    for (const [name, text] of Object.entries(bundle)) put(join(stage, 'dist', name), text);
    put(join(incoming, 'manifest.json'), JSON.stringify({ files: Object.fromEntries(Object.entries(bundle).map(([name, text]) => ['dist/' + name, sha(text)])) }));
    put(join(root, 'live.sha256'), live);
    const packed = execFileSync(process.execPath, [join(folder, 'pack-bundle.mjs'), stage, join(incoming, 'manifest.json'), join(root, 'live.sha256'), join(incoming, 'bundle.tar.gz')], { encoding: 'utf8' });
    const sent = execFileSync('tar', ['tzf', join(incoming, 'bundle.tar.gz')], { encoding: 'utf8' }).split('\n').filter(Boolean).sort();
    before();
    const run = spawnSync('bash', [join(folder, 'publish-mirror.sh'), '.incoming/bundle.tar.gz', '.incoming/manifest.json', commit], { cwd: root, encoding: 'utf8',
      env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, ROYAL_MIRROR_ROOT: root, ROYAL_API_HOST: 'backend.example' } });
    return { packed, sent, status: run.status, output: run.stdout + run.stderr };
  } };
}
const first = { 'index.html': 'page 1', 'assets/main-A.js': 'main 1', 'assets/cover.webp': 'cover', 'assets/art/with space.webp': 'art', 'assets/gone.webp': 'gone' };
const second = { 'index.html': 'page 2', 'assets/main-B.js': 'main 2', 'assets/cover.webp': 'cover', 'assets/art/with space.webp': 'art' };

test('only new and changed files travel, and the site is the same as after a full upload', t => {
  const mirror = site(t);
  const full = mirror.publish('first', first);
  assert.equal(full.status, 0, full.output); assert.equal(full.sent.length, 5); assert.match(full.packed, /5 из 5/);
  const next = mirror.publish('second', second);
  assert.equal(next.status, 0, next.output);
  assert.deepEqual(next.sent, ['dist/assets/main-B.js', 'dist/index.html']);
  assert.match(next.output, /взято без загрузки: 2/); assert.match(next.output, /сверено файлов: 4/);
  // The script of the previous build stays for open tabs, its picture does not.
  assert.deepEqual(files(mirror.dist), { ...second, 'assets/main-A.js': 'main 1' });
  assert.equal(readFileSync(join(mirror.root, 'deployed-commit'), 'utf8'), 'second\n');
});

test('a repeated publication of the same build sends nothing and still succeeds', t => {
  const mirror = site(t); mirror.publish('first', first);
  const again = mirror.publish('again', first);
  assert.equal(again.status, 0, again.output); assert.deepEqual(again.sent, []); assert.deepEqual(files(mirror.dist), first);
});

test('a file damaged on the mirror is sent again', t => {
  const mirror = site(t); mirror.publish('first', first);
  writeFileSync(join(mirror.dist, 'assets/cover.webp'), 'damaged');
  const next = mirror.publish('second', second);
  assert.equal(next.status, 0, next.output); assert(next.sent.includes('dist/assets/cover.webp')); assert.equal(files(mirror.dist)['assets/cover.webp'], 'cover');
});

test('a file that changes or disappears after the comparison stops the publication and leaves the site', t => {
  for (const spoil of [path => writeFileSync(path, 'other'), path => rmSync(path)]) {
    const mirror = site(t); mirror.publish('first', first);
    const refused = mirror.publish('second', second, { before: () => spoil(join(mirror.dist, 'assets/cover.webp')) });
    assert.notEqual(refused.status, 0); assert.match(refused.output, /assets\/cover\.webp \((?:хеш не совпал|нет файла)\)/);
    assert.equal(files(mirror.dist)['index.html'], 'page 1'); assert.equal(readFileSync(join(mirror.root, 'deployed-commit'), 'utf8'), 'first\n');
    // The next attempt compares anew and repairs the site.
    const repaired = mirror.publish('second', second); assert.equal(repaired.status, 0, repaired.output);
  }
});

test('an unreadable answer of the mirror means a full upload', t => {
  const mirror = site(t); mirror.publish('first', first);
  const next = mirror.publish('second', second, { live: '\\' + 'a'.repeat(64) + '  dist/odd\\nname\nnot a line\n' });
  assert.equal(next.status, 0, next.output); assert.equal(next.sent.length, 4);
});

test('the workflow compares with the mirror before it packs, and never uploads an unchecked archive', () => {
  const flow = readFileSync('.github/workflows/mirror-publish.yml', 'utf8'), at = text => { assert(flow.includes(text), text); return flow.indexOf(text); };
  const pack = at('pack-bundle.mjs . module-build/release-manifest.frontend.json');
  assert(at('sha256sum; fi\' > "$RUNNER_TEMP/live.sha256"') < pack); assert(pack < at('"$RUNNER_TEMP/bundle.tar.gz" \\\n            module-build/release-manifest'));
});

test('no workflow stores a build on GitHub: the storage of a private repository is small', () => {
  for (const name of readdirSync('.github/workflows')) assert.doesNotMatch(readFileSync('.github/workflows/' + name, 'utf8'), /(?:upload|download)-artifact/, name);
});
