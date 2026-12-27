import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, rm, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { installClientRedirect } from '../server/clientRedirect.ts';
import { readRuntimeConfig, servesClient } from '../server/runtimeConfig.ts';
import { releaseFiles, verifyRelease, releasePlan, git, scopeOutputPrefixes, scopeManifestName, scopeReceiptName, scopeTimingsName } from '../scripts/release.mjs';
import { scopeIncludes, RELEASE_SCOPES } from '../scripts/build-application.mjs';
import { digest } from '../scripts/module-build-cache.mjs';

const parent = resolve('artifacts/work/split-deploy-tests');
await mkdir(parent, { recursive: true });
await writeFile(resolve(parent, 'owner.json'), JSON.stringify({ owner: 'split deploy tests', purpose: 'Small synthetic fixtures', cleanupCondition: 'Remove after test process exits' }));
test.after(async () => { await rm(parent, { recursive: true, force: true }); });

test('the runtime configuration keeps the monolithic defaults and validates the split values', () => {
  const defaults = readRuntimeConfig({});
  assert.equal(defaults.serveMode, 'all');
  assert.equal(defaults.trustProxyHops, 1);
  assert.equal(defaults.requireHttpsRedirect, true);
  assert.equal(servesClient(defaults), true);

  const api = readRuntimeConfig({ ROYAL_SERVE_MODE: 'api', PUBLIC_ORIGIN: 'https://play.example.com' });
  assert.equal(api.serveMode, 'api');
  assert.equal(api.requireHttpsRedirect, false);
  assert.equal(servesClient(api), false);
  assert.equal(api.publicOrigin, 'https://play.example.com');

  assert.equal(readRuntimeConfig({ ROYAL_SERVE_MODE: 'api', PUBLIC_ORIGIN: 'https://play.example.com', ROYAL_REQUIRE_HTTPS_REDIRECT: 'true' }).requireHttpsRedirect, true);
  assert.equal(readRuntimeConfig({ ROYAL_REQUIRE_HTTPS_REDIRECT: 'false' }).requireHttpsRedirect, false);
  assert.equal(readRuntimeConfig({ ROYAL_TRUST_PROXY_HOPS: '2' }).trustProxyHops, 2);
  assert.equal(readRuntimeConfig({ ROYAL_TRUST_PROXY_HOPS: '0' }).trustProxyHops, 0);

  assert.throws(() => readRuntimeConfig({ ROYAL_SERVE_MODE: 'client' }), /ROYAL_SERVE_MODE/);
  assert.throws(() => readRuntimeConfig({ ROYAL_SERVE_MODE: 'api' }), /PUBLIC_ORIGIN/);
  assert.throws(() => readRuntimeConfig({ ROYAL_TRUST_PROXY_HOPS: 'two' }), /ROYAL_TRUST_PROXY_HOPS/);
  assert.throws(() => readRuntimeConfig({ ROYAL_TRUST_PROXY_HOPS: '11' }), /ROYAL_TRUST_PROXY_HOPS/);
  assert.throws(() => readRuntimeConfig({ ROYAL_REQUIRE_HTTPS_REDIRECT: 'sometimes' }), /ROYAL_REQUIRE_HTTPS_REDIRECT/);
});

test('the old address leads to the site of the letters and keeps the API and the packages', async t => {
  const ask = async (site: string | undefined, path: string, own = 'https://old.example.com') => {
    const app = express();
    installClientRedirect(app, site, own);
    app.use((req, res) => { res.status(200).send('own ' + req.path); });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const res = await fetch('http://127.0.0.1:' + (server.address() as { port: number }).port + path, { redirect: 'manual' });
    return [res.status, res.headers.get('location'), res.headers.get('cache-control')];
  };
  const site = 'https://royal-park.top';
  for (const [path, target] of [['/', '/'], ['/?mode=club&lang=en', '/?mode=club&lang=en'], ['/index.html?room=a', '/?room=a'],
    ['/INDEX.HTML/', '/'], ['/legal.html/', '/legal.html'], ['/mail.html', '/mail.html'], ['/legal.html?lang=en', '/legal.html?lang=en']])
    assert.deepEqual(await ask(site, path!), [302, site + target, 'no-store']);
  for (const path of ['/admin', '/admin.html', '/healthz', '/api/auth/me', '/api/admin/session', '/admin/other', '/game-modules/royal-roulette/active.json', '/assets/main.js', '/team/', '//evil.example'])
    assert.deepEqual(await ask(site, path), [200, null, null]);
  // Without the mail site, or when the client already lives here, the pages are served as before.
  for (const same of [undefined, 'https://old.example.com']) assert.deepEqual(await ask(same, '/'), [200, null, null]);
  assert.deepEqual(await ask('https://old.example.com', '/', 'https://old.example.com/'), [200, null, null], 'the same address written with a slash');
});

test('the mirror serves every page the backend host leads to it, and the redirect comes before the origin check', async () => {
  const render = await readFile('deployment/mirror-proxy/render-config.sh', 'utf8');
  const own = [...render.match(/for file in (.+); do/)![1].split(' '), ...[...render.matchAll(/handle (\/\S*) \{/g)].map(match => match[1])];
  const redirect = await readFile('server/clientRedirect.ts', 'utf8');
  const pages = [...redirect.matchAll(/'(\/[\w.]*)': '(\/[\w.]*)'/g)];
  assert.equal(pages.length, 4);
  for (const path of pages.flatMap(([, from, to]) => [from, to])) assert.ok(own.includes(path), path);
  // The publication of the mirror asks for these pages and takes nothing but 200.
  const publish = await readFile('deployment/mirror-proxy/publish-mirror.sh', 'utf8');
  for (const [, path] of publish.matchAll(/^check (\S+) 200$/gm)) assert.ok(own.includes(path) || /^\/(api|healthz|game-modules)/.test(path), path);
  // A page visit carries the session cookie and no Origin: the origin check would answer 403 to it.
  const index = await readFile('server/index.ts', 'utf8');
  assert.ok(index.indexOf('installClientRedirect(app') < index.indexOf('installCors(app'));
});

test('every scope owns a disjoint set of build parts and release outputs', () => {
  assert.deepEqual(RELEASE_SCOPES, ['application', 'frontend', 'backend', 'modules']);
  assert.equal(scopeIncludes('frontend', 'host'), true);
  assert.equal(scopeIncludes('frontend', 'server'), false);
  assert.equal(scopeIncludes('frontend', 'modules'), false);
  assert.equal(scopeIncludes('backend', 'host'), false);
  assert.equal(scopeIncludes('backend', 'server'), true);
  assert.equal(scopeIncludes('backend', 'modules'), true);
  assert.equal(scopeIncludes('application', 'host'), true);
  assert.equal(scopeIncludes('application', 'server'), true);
  assert.equal(scopeIncludes('application', 'modules'), true);
  assert.equal(scopeIncludes('modules', 'modules'), true);
  assert.equal(scopeIncludes('modules', 'host'), false);
  assert.equal(scopeIncludes('modules', 'server'), false);
  assert.throws(() => scopeIncludes('unknown', 'host'), /Unknown release scope/);

  assert.deepEqual(scopeOutputPrefixes('frontend'), ['dist/']);
  assert.deepEqual(scopeOutputPrefixes('backend'), ['dist-server/', 'module-dist/']);
  assert.deepEqual(scopeOutputPrefixes('application'), ['dist/', 'dist-server/', 'module-dist/']);
  assert.deepEqual(scopeOutputPrefixes('modules'), ['module-dist/']);

  assert.equal(scopeManifestName('application'), 'module-build/release-manifest.json');
  assert.equal(scopeManifestName('modules'), 'module-build/release-manifest.json');
  assert.equal(scopeManifestName('frontend'), 'module-build/release-manifest.frontend.json');
  assert.equal(scopeManifestName('backend'), 'module-build/release-manifest.backend.json');
  assert.equal(scopeReceiptName('frontend'), 'module-build/release-github.frontend.json');
  assert.equal(scopeReceiptName('backend'), 'module-build/release-github.backend.json');
  assert.equal(scopeTimingsName('frontend'), 'module-build/release-timings.frontend.json');
  assert.equal(scopeTimingsName('backend'), 'module-build/release-timings.backend.json');
});

async function fixture(t) {
  const root = await mkdtemp(resolve(parent, 'fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (name, data) => { await mkdir(dirname(resolve(root, name)), { recursive: true }); await writeFile(resolve(root, name), data); };
  git(root, ['init', '-q']); git(root, ['config', 'user.name', 'Split test']);
  git(root, ['config', 'user.email', 'split-test@example.invalid']);
  await put('.gitignore', 'module-build/\nmodule-dist/\ndist/\ndist-server/\n');
  await put('package.json', '{}'); await put('package-lock.json', '{}'); await put('tsconfig.json', '{}');
  git(root, ['add', '.']); git(root, ['commit', '-qm', 'baseline']);
  const base = git(root, ['rev-parse', 'HEAD']);
  return { root, put, base };
}

async function releaseFixture(t) {
  const f = await fixture(t);
  await f.put('dist/index.html', 'client');
  await f.put('dist/admin.html', 'admin');
  await f.put('dist/assets/app.js', 'bundle');
  for (const name of ['index.js', 'crypto-reconcile.js', 'payments.js', 'payments-meta.json', 'payout-signer.js']) await f.put('dist-server/' + name, name);
  await f.put('module-dist/host-contracts.json', '{}');
  const version = '1.0.0-aaaaaaaaaaaa', folder = `module-dist/test-a/versions/${version}`;
  await f.put(folder + '/manifest.json', '{}'); await f.put(folder + '/entry.js', 'entry');
  await f.put('module-dist/test-a/active.json', JSON.stringify({ manifest: `/game-modules/test-a/versions/${version}/manifest.json`, sha256: digest('{}') }));
  await f.put('module-build/build-report.json', JSON.stringify({ games: [{ gameId: 'test-a', version }] }));
  return { ...f, version, folder };
}

test('a release owns only the files of its own scope', async t => {
  const f = await releaseFixture(t);
  const frontend = await releaseFiles(f.root, null, 'frontend');
  assert.deepEqual(Object.keys(frontend.files).sort(), ['dist/admin.html', 'dist/assets/app.js', 'dist/index.html']);
  assert.equal(frontend.packages.length, 0);

  const backend = await releaseFiles(f.root, null, 'backend');
  assert.deepEqual(Object.keys(backend.files).sort(), [
    'dist-server/crypto-reconcile.js', 'dist-server/index.js', 'dist-server/payments-meta.json', 'dist-server/payments.js', 'dist-server/payout-signer.js',
    'module-dist/host-contracts.json', 'module-dist/test-a/active.json', 'module-dist/test-a/versions/' + f.version + '/entry.js',
    'module-dist/test-a/versions/' + f.version + '/manifest.json',
  ]);
  assert.deepEqual(backend.packages, [{ gameId: 'test-a', version: f.version, pointer: 'module-dist/test-a/active.json' }]);

  const application = await releaseFiles(f.root, null, 'application');
  assert.deepEqual(Object.keys(application.files).sort(), [...Object.keys(frontend.files), ...Object.keys(backend.files)].sort());

  const modules = await releaseFiles(f.root, ['test-a'], 'modules');
  assert.ok(Object.keys(modules.files).every(name => name.startsWith('module-dist/')));
  assert.equal(modules.packages.length, 1);

  await assert.rejects(releaseFiles(f.root, null, 'unknown'), /Unknown release scope/);
});

test('a frontend release cannot carry server files and a backend release cannot carry the client bundle', async t => {
  const f = await releaseFixture(t);
  const frontend = { ...releasePlan(f.root, f.base), scope: 'frontend', modules: null, build: { passed: true }, ...await releaseFiles(f.root, null, 'frontend') };
  await f.put('module-build/release-manifest.frontend.json', JSON.stringify(frontend));
  await verifyRelease(f.root, 'module-build/release-manifest.frontend.json');

  frontend.files['dist-server/index.js'] = digest('index.js');
  await f.put('module-build/release-manifest.frontend.json', JSON.stringify(frontend));
  await assert.rejects(verifyRelease(f.root, 'module-build/release-manifest.frontend.json'), /Unexpected release output/);

  const backend = { ...releasePlan(f.root, f.base), scope: 'backend', modules: null, build: { passed: true }, ...await releaseFiles(f.root, null, 'backend') };
  backend.files['dist/index.html'] = digest('client');
  await f.put('module-build/release-manifest.backend.json', JSON.stringify(backend));
  await assert.rejects(verifyRelease(f.root, 'module-build/release-manifest.backend.json'), /Unexpected release output/);
});

test('a mirror serves the bundle and the backend answers under its own domain', async () => {
  const edge = await readFile(resolve('deployment/Caddyfile.api'), 'utf8');
  assert.ok(!/payments/i.test(edge), 'Nothing of the payment service is reachable from outside');
  assert.ok(edge.includes('path_regexp'), 'The API edge must recognise the game socket path');
  assert.ok(!edge.includes('file_server'), 'The API edge must not serve the client bundle');

  const mirror = await readFile(resolve('deployment/Caddyfile.mirror'), 'utf8');
  assert.ok(mirror.includes('/game-modules/*'), 'The mirror must forward the game module resources');
  assert.ok(mirror.includes('file_server'), 'The mirror must serve the client bundle');
  assert.ok(mirror.includes('no-store'), 'The mirror must not cache the entry document');

  const mirrorCompose = await readFile(resolve('compose.mirror.yaml'), 'utf8');
  assert.ok(mirrorCompose.includes('MIRROR_DOMAIN'));
  assert.ok(mirrorCompose.includes('API_UPSTREAM'));
  assert.ok(mirrorCompose.includes('"443:443"'), 'A mirror owns the public TLS port of its own domain');
  assert.ok(!mirrorCompose.includes('2567:2567'), 'A mirror must not publish the backend port');

  const backend = await readFile(resolve('compose.backend.yaml'), 'utf8');
  assert.ok(backend.includes('ROYAL_SERVE_MODE: api'), 'The backend host runs the server without the client bundle');
  assert.ok(backend.includes('ROYAL_ALLOWED_ORIGINS'), 'The backend must declare the origins it accepts');
  assert.ok(backend.includes('ROYAL_BACKEND_BIND'), 'The backend host publishes its ports on the private interface');
  assert.ok(backend.includes('PAYMENTS_GAME_EVENTS_URL'), 'The payment service must reach the game service for signed events');
  assert.ok(backend.includes('MIRA_PROVIDER'), 'The backend host must carry the provider of the lobby NPC');
  for (const [name, text] of [['compose.yaml', await readFile(resolve('compose.yaml'), 'utf8')], ['compose.backend.yaml', backend]])
    assert.match(text, /\n  game:\n(?: {4}.*\n|\n)*? {6}ROYAL_ADMIN_KEYS: \$\{ROYAL_ADMIN_KEYS:-\}\n/, name + ' must pass the setting of the keys to the game server');
  assert.ok(backend.includes('API_DOMAIN'), 'The backend host answers under its own public domain');

  const backendImage = await readFile(resolve('Dockerfile.backend'), 'utf8');
  assert.ok(backendImage.includes('npm run build:backend'));
  assert.ok(backendImage.includes('ROYAL_SERVE_MODE=api'));
  assert.ok(!backendImage.includes('/app/dist '), 'The backend image must not carry the client bundle');

  const mirrorImage = await readFile(resolve('Dockerfile.mirror'), 'utf8');
  assert.ok(mirrorImage.includes('COPY dist /srv'));
  assert.ok(mirrorImage.includes('deployment/Caddyfile.mirror'));
});

test('the client never calls its own origin for an API path', async () => {
  const roots = ['src', 'games'];
  const files: string[] = [];
  const walk = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) files.push(path);
    }
  };
  for (const root of roots) await walk(resolve(root));
  assert.ok(files.length > 50, 'The client sources must be found');

  const offenders: string[] = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    if (/fetch\(\s*['"`]\/(api|game-modules)/.test(source)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], 'Every API call must go through apiUrl()');
});

test('a game module takes the address of the backend from the host', async () => {
  const build = await readFile(resolve('scripts/build-game-module.mjs'), 'utf8');
  assert.ok(build.includes("['src/network/apiBase', ['apiUrl', 'API_CREDENTIALS']]"),
    'A module must not bundle its own copy of the API address, because a module build has no build environment');

  const runtime = await readFile(resolve('src/modules/GameHostRuntime.ts'), 'utf8');
  assert.match(runtime, /apiUrl, API_CREDENTIALS/);

  const contract = await readFile(resolve('src/modules/GameHostContract.ts'), 'utf8');
  assert.match(contract, /readonly apiUrl: \(path: string\) => string;/);
  assert.match(contract, /readonly API_CREDENTIALS: RequestCredentials;/);
});

test('the environment contract of the split is documented', async () => {
  const env = await readFile(resolve('.env.example'), 'utf8');
  for (const name of ['ROYAL_SERVE_MODE', 'ROYAL_TRUST_PROXY_HOPS', 'ROYAL_REQUIRE_HTTPS_REDIRECT', 'ROYAL_ALLOWED_ORIGINS', 'VITE_API_ORIGIN'])
    assert.ok(env.includes(name), 'The environment contract must declare ' + name);

  const doc = await readFile(resolve('docs/split-deploy.md'), 'utf8');
  for (const name of ['ROYAL_SERVE_MODE', 'ROYAL_TRUST_PROXY_HOPS', 'ROYAL_ALLOWED_ORIGINS', 'API_UPSTREAM', 'VITE_API_ORIGIN', '--scope frontend', '--scope backend'])
    assert.ok(doc.includes(name), 'The split documentation must describe ' + name);
});
