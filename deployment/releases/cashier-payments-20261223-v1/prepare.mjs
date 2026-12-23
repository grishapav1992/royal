// Package the payment service of the own cashier from the reviewed production projection. The gateway stays switched off.
// Usage: node deployment/releases/cashier-payments-20261223-v1/prepare.mjs <before.json> <empty-destination>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BLOCK } from '../trybit-payments-20261211-v1/prepare.mjs';

export const NAME = 'cashier-payments-20261223-v1';
/** The payment program that runs now (trybit-payments-20261211-v1). */
export const BASE_BUNDLE = '5156e445f048b92e8f2c0493eb37806a745ba22e64d5315edd42615290f979b4';
const FOLDER = 'deployment/releases/' + NAME;
const HELPERS = { 'install.py': FOLDER + '/install.py', 'scope.json': FOLDER + '/scope.json',
  'runtime-inventory.cjs': 'deployment/releases/nowpayments-sandbox-20261027-v1/runtime-inventory.cjs',
  'quiesce.cjs': 'deployment/releases/nowpayments-sandbox-20261027-v1/quiesce.cjs',
  'financial_gate.py': 'deployment/releases/nowpayments-sandbox-20261027-v1/financial_gate.py' };
/** The image keeps its dependencies: the elliptic curves of the gateway are bundled into the program. */
const PACKAGES = /^node_modules\/@noble\/(?:curves|hashes)\//;
export const hash = value => createHash('sha256').update(value).digest('hex');
const lf = bytes => Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));

export function project(row, bytes) {
  if (hash(bytes) !== row.baseSha256) throw Error('Projection base differs: ' + row.path);
  let text = bytes.toString('utf8');
  for (const patch of row.patches ?? []) {
    if (text.split(patch.from).length !== 2) throw Error('Projection patch is not unique: ' + row.path);
    text = text.replace(patch.from, () => patch.to);
  }
  if (hash(text) !== row.sha256) throw Error('Projection result differs: ' + row.path);
  return Buffer.from(text);
}

/** Trybit leaves: its callback route goes, everything else of the live file stays. */
export function caddy(live) {
  if (live.split(BLOCK).length !== 2) throw Error('Unexpected live Caddy configuration');
  const result = live.replace(BLOCK, () => '');
  if (result.includes('/api/trybit/')) throw Error('A Trybit route is left');
  return result;
}

export async function bundle(root, files) {
  const tree = await mkdtemp(resolve(tmpdir(), 'cashier-payments-'));
  try {
    for (const [name, bytes] of Object.entries(files)) {
      await mkdir(dirname(resolve(tree, name)), { recursive: true });
      await writeFile(resolve(tree, name), bytes);
    }
    await symlink(resolve(root, 'node_modules'), resolve(tree, 'node_modules'), 'dir');
    const { build } = await import(pathToFileURL(resolve(root, 'node_modules/esbuild/lib/main.js')).href);
    const result = await build({ absWorkingDir: tree, entryPoints: ['server/payments/index.ts'], bundle: true, platform: 'node', preserveSymlinks: true,
      external: ['express', 'pg'], format: 'esm', write: false, metafile: true, logLevel: 'error', outfile: 'dist-server/payments.js' });
    if (result.outputFiles.length !== 1) throw Error('Unexpected payment outputs');
    const inputs = Object.keys(result.metafile.inputs).sort(), packages = {};
    for (const input of inputs) {
      if (PACKAGES.test(input)) packages[input] = hash(await readFile(resolve(root, input)));
      else if (!files[input]) throw Error('Unreviewed payment input: ' + input);
    }
    const unused = Object.keys(files).filter(name => !inputs.includes(name) && name !== 'package.json' && name !== 'tsconfig.json');
    if (unused.length) throw Error('Reviewed input is not used: ' + unused.join());
    const imports = Object.values(result.metafile.outputs).flatMap(output => output.imports.filter(item => item.external).map(item => item.path));
    return { bytes: Buffer.from(result.outputFiles[0].contents), inputs, packages, imports: [...new Set(imports)].sort() };
  } finally { await rm(tree, { recursive: true, force: true }); }
}

export function projectSources(root, sourceCommit) {
  const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 ** 2 });
  const projectionBytes = git('show', sourceCommit + ':' + FOLDER + '/payments-projection.json');
  const projection = JSON.parse(projectionBytes), scope = JSON.parse(git('show', sourceCommit + ':' + FOLDER + '/scope.json'));
  const target = {}, known = new Set();
  for (const [name, row] of Object.entries(projection.files)) {
    if (row.path !== name || posix.normalize(name) !== name || name.startsWith('.') || name.includes('..')) throw Error('Unsafe projection path: ' + name);
    if (!known.has(row.commit)) { git('merge-base', '--is-ancestor', row.commit, sourceCommit); known.add(row.commit); }
    target[name] = project(row, lf(git('show', row.commit + ':' + row.path)));
    const expected = scope.changed[name] ?? scope.buildInputs[name];
    if (expected && expected !== row.sha256) throw Error('Scope differs from the projection: ' + name);
  }
  for (const name of [...Object.keys(scope.changed), ...Object.keys(scope.buildInputs)]) if (!target[name]) throw Error('Scope names a file outside the projection: ' + name);
  if (Object.keys(scope.bases).join() !== Object.keys(scope.changed).join()) throw Error('Every changed file needs its reviewed base');
  return { projectionBytes, projection, scope, target };
}

/** Compares the reviewed bases with the sources the server really has. */
export function checkLive(sourceLF, { projection, scope }) {
  for (const [name, row] of Object.entries(projection.files)) {
    const live = sourceLF[name] ?? null;
    if (name in scope.changed) { if (live !== scope.bases[name]) throw Error('Live source differs from the reviewed base: ' + name); }
    else if (!(name in scope.buildInputs) && live !== row.sha256) throw Error('Unreviewed difference from the live source: ' + name);
  }
}

export async function prepare(root, beforeFile, output) {
  const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 ** 2 });
  if (git('status', '--porcelain').length) throw Error('Prepare from a clean committed checkout');
  const sourceCommit = git('rev-parse', 'HEAD').toString().trim();
  git('fetch', '-q', 'origin', 'main');
  git('merge-base', '--is-ancestor', sourceCommit, 'origin/main');
  const before = JSON.parse(await readFile(beforeFile)), sources = projectSources(root, sourceCommit), { projectionBytes, projection, scope, target } = sources;
  if (before.programs['royal-payments-1']['dist-server/payments.js'] !== BASE_BUNDLE) throw Error('Another payment program runs now');
  checkLive(before.sourceLF, sources);
  const candidate = await bundle(root, target);
  if (hash(before.caddy) !== before.source['deployment/Caddyfile']) throw Error('Captured Caddy text differs from its fingerprint');
  await mkdir(output, { recursive: false });
  await writeFile(resolve(output, 'payments.js'), candidate.bytes);
  await writeFile(resolve(output, 'Caddyfile'), caddy(before.caddy));
  for (const name of Object.keys(scope.changed)) {
    await mkdir(dirname(resolve(output, 'source', name)), { recursive: true });
    await writeFile(resolve(output, 'source', name), target[name]);
  }
  const helpers = {};
  for (const [name, path] of Object.entries(HELPERS)) {
    const bytes = git('show', sourceCommit + ':' + path);
    await writeFile(resolve(output, name), bytes); helpers[name] = hash(bytes);
  }
  await copyFile(beforeFile, resolve(output, 'before.json'));
  await writeFile(resolve(output, 'installer-github.json'), JSON.stringify({ repository: 'https://github.com/grishapav1992/royal', sourceCommit,
    onOriginMain: true, originMain: git('rev-parse', 'origin/main').toString().trim(), projectionSha256: hash(projectionBytes) }, null, 2) + '\n');
  const manifest = { format: 1, release: NAME, sourceCommit, projectionSha256: hash(projectionBytes), productionCommit: projection.productionCommit,
    baseBundle: BASE_BUNDLE, payments: hash(candidate.bytes), inputs: candidate.inputs, bundledPackages: candidate.packages, externalImports: candidate.imports,
    changed: scope.changed, bases: scope.bases, caddy: hash(caddy(before.caddy)), before, helpers };
  await writeFile(resolve(output, 'install-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { sourceCommit, payments: manifest.payments, changed: Object.keys(scope.changed).length, inputs: candidate.inputs.length };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 4) throw Error('Specify the reviewed snapshot and a new task-owned payload directory');
  console.log(JSON.stringify(await prepare(process.cwd(), resolve(process.argv[2]), resolve(process.argv[3]))));
}
