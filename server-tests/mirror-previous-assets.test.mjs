import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const script = resolve('deployment/mirror-proxy/publish-mirror.sh');

/** A mirror folder whose edge and network checks always answer as a healthy mirror does. */
function mirror() {
  const root = mkdtempSync(join(tmpdir(), 'mirror-publish-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(root, 'render-config.sh'), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(root, 'domains.txt'), 'royal-park.top\n');
  writeFileSync(join(bin, 'curl'), `#!/bin/sh
case "$*" in
  *evil.example.com*) printf 403 ;;
  *api/auth/login*) printf 400 ;;
  *127.0.0.1/admin|*127.0.0.1/admin.html) printf 404 ;;
  *) printf 200 ;;
esac
`);
  writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
  for (const file of ['render-config.sh', 'bin/curl', 'bin/sleep']) chmodSync(join(root, file), 0o755);
  mkdirSync(join(root, '.incoming'));
  return { root, bin };
}

function files(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => relative(dir, join(entry.parentPath, entry.name))).sort();
}

function publish({ root, bin }, commit, bundle) {
  const stage = mkdtempSync(join(tmpdir(), 'mirror-bundle-'));
  const manifest = { files: {} };
  for (const [name, text] of Object.entries(bundle)) {
    const path = join(stage, 'dist', name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
    manifest.files['dist/' + name] = createHash('sha256').update(text).digest('hex');
  }
  execFileSync('tar', ['czf', join(root, '.incoming/bundle.tar.gz'), '-C', stage, 'dist']);
  writeFileSync(join(root, '.incoming/manifest.json'), JSON.stringify(manifest));
  rmSync(stage, { recursive: true, force: true });
  return execFileSync('bash', [script, '.incoming/bundle.tar.gz', '.incoming/manifest.json', commit], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ROYAL_MIRROR_ROOT: root, ROYAL_API_HOST: 'backend.example' },
  });
}

const build = (tag, extra = {}) => ({
  'index.html': `<script type="module" src="/assets/main-${tag}.js"></script>`,
  [`assets/main-${tag}.js`]: `main ${tag}`,
  [`assets/GameHostRuntime-${tag}.js`]: `runtime ${tag}`,
  [`assets/main-${tag}.css`]: `css ${tag}`,
  'assets/cover.webp': `cover ${tag}`,
  ...extra,
});

test('a publication keeps the scripts and styles of exactly one previous build', () => {
  const site = mirror();
  try {
    publish(site, 'first', build('AAAAAAAA', { 'assets/retired-AAAAAAAA.webp': 'old art' }));
    const dist = join(site.root, 'dist');
    assert.ok(existsSync(join(site.root, 'live-manifest.json')));

    const second = publish(site, 'second', build('BBBBBBBB'));
    assert.match(second, /перенесено файлов прежней сборки: 3 \(манифест прежней сборки\)/);
    assert.deepEqual(files(dist), [
      'assets/GameHostRuntime-AAAAAAAA.js', 'assets/GameHostRuntime-BBBBBBBB.js', 'assets/cover.webp',
      'assets/main-AAAAAAAA.css', 'assets/main-AAAAAAAA.js', 'assets/main-BBBBBBBB.css', 'assets/main-BBBBBBBB.js', 'index.html',
    ]);
    // The new bundle always wins: a shared name keeps the new bytes, and only code and styles carry over.
    assert.equal(readFileSync(join(dist, 'assets/cover.webp'), 'utf8'), 'cover BBBBBBBB');
    assert.equal(readFileSync(join(dist, 'index.html'), 'utf8'), build('BBBBBBBB')['index.html']);

    publish(site, 'third', build('CCCCCCCC'));
    assert.deepEqual(files(dist), [
      'assets/GameHostRuntime-BBBBBBBB.js', 'assets/GameHostRuntime-CCCCCCCC.js', 'assets/cover.webp',
      'assets/main-BBBBBBBB.css', 'assets/main-BBBBBBBB.js', 'assets/main-CCCCCCCC.css', 'assets/main-CCCCCCCC.js', 'index.html',
    ]);
    assert.equal(readFileSync(join(site.root, 'deployed-commit'), 'utf8'), 'third\n');
  } finally {
    rmSync(site.root, { recursive: true, force: true });
  }
});

test('the first publication with carrying keeps the scripts of the bundle that is live without a manifest', () => {
  const site = mirror();
  try {
    publish(site, 'first', build('AAAAAAAA'));
    rmSync(join(site.root, 'live-manifest.json'));
    const output = publish(site, 'second', build('BBBBBBBB'));
    assert.match(output, /перенесено файлов прежней сборки: 3 \(каталог прежней сборки\)/);
    assert.ok(existsSync(join(site.root, 'dist/assets/GameHostRuntime-AAAAAAAA.js')));
  } finally {
    rmSync(site.root, { recursive: true, force: true });
  }
});
