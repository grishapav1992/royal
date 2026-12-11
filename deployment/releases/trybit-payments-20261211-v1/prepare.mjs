// Package the Trybit payment service from the reviewed production projection.
// Usage: node deployment/releases/trybit-payments-20261211-v1/prepare.mjs <before.json> <empty-destination>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const NAME = 'trybit-payments-20261211-v1';
export const SCOPE = new Set(['server/crypto/store.ts', 'server/payments/app.ts', 'server/payments/index.ts',
  'server/payments/runtime.ts', 'server/payments/workers.ts', 'server/payments/trybit-provider.ts', 'server/payments/trybit.ts']);
// The running payment program, built from the projection without any patch or added file.
export const BASE_BUNDLE = '11c7a567eb8c66a8917f300edbc4e613c8e1e111b42f95cf8509f7bf016b5baf';
export const BLOCK = '    handle /api/trybit/callback {\n        reverse_proxy payments:2570 {\n            header_up X-Forwarded-For {client_ip}\n'
  + '            header_up X-Forwarded-Proto {scheme}\n            header_up X-Forwarded-Host {host}\n        }\n    }\n';
const ANCHOR = '    handle {\n        reverse_proxy game:2567 {\n';
const FOLDER = 'deployment/releases/' + NAME;
const HELPERS = { 'install.py': FOLDER + '/install.py', 'runtime-inventory.cjs': 'deployment/releases/nowpayments-sandbox-20261027-v1/runtime-inventory.cjs',
  'quiesce.cjs': 'deployment/releases/nowpayments-sandbox-20261027-v1/quiesce.cjs', 'financial_gate.py': 'deployment/releases/nowpayments-sandbox-20261027-v1/financial_gate.py' };
export const hash = value => createHash('sha256').update(value).digest('hex');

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

export function caddy(live) {
  if (live.includes('/api/trybit/') || live.split(ANCHOR).length !== 2) throw Error('Unexpected live Caddy configuration');
  return live.replace(ANCHOR, () => BLOCK + ANCHOR);
}

export async function bundle(root, files) {
  const tree = await mkdtemp(resolve(tmpdir(), 'trybit-payments-'));
  try {
    for (const [name, bytes] of Object.entries(files)) {
      await mkdir(dirname(resolve(tree, name)), { recursive: true });
      await writeFile(resolve(tree, name), bytes);
    }
    await symlink(resolve(root, 'node_modules'), resolve(tree, 'node_modules'), 'dir');
    const { build } = await import(pathToFileURL(resolve(root, 'node_modules/esbuild/lib/main.js')).href);
    const result = await build({ absWorkingDir: tree, entryPoints: ['server/payments/index.ts'], bundle: true, platform: 'node',
      packages: 'external', format: 'esm', write: false, metafile: true, logLevel: 'error', outfile: 'dist-server/payments.js' });
    if (result.outputFiles.length !== 1) throw Error('Unexpected payment outputs');
    for (const input of Object.keys(result.metafile.inputs)) if (!files[input]) throw Error('Unreviewed payment input: ' + input);
    const imports = Object.values(result.metafile.outputs).flatMap(output => output.imports.filter(item => item.external).map(item => item.path));
    return { bytes: Buffer.from(result.outputFiles[0].contents), inputs: Object.keys(result.metafile.inputs).sort(), imports: [...new Set(imports)].sort() };
  } finally { await rm(tree, { recursive: true, force: true }); }
}

export function projectSources(root, sourceCommit) {
  const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 ** 2 });
  const projectionBytes = git('show', sourceCommit + ':' + FOLDER + '/payments-projection.json');
  const projection = JSON.parse(projectionBytes);
  const base = {}, target = {}, changed = {}, bases = {};
  for (const [name, row] of Object.entries(projection.files)) {
    if (row.path !== name || posix.normalize(name) !== name || name.startsWith('.') || name.includes('..')) throw Error('Unsafe projection path: ' + name);
    const bytes = git('show', row.commit + ':' + row.path);
    target[name] = project(row, bytes);
    const added = row.commit !== projection.productionCommit;
    if (!added) base[name] = bytes;
    if (added || row.patches) {
      if (!SCOPE.has(name)) throw Error('Unrelated payment source changed: ' + name);
      if (added && git('show', sourceCommit + ':' + name).compare(target[name]) !== 0) throw Error('Added source differs from main: ' + name);
      changed[name] = row.sha256; bases[name] = added ? null : row.baseSha256;
    }
  }
  return { projectionBytes, projection, base, target, changed, bases };
}

export async function prepare(root, beforeFile, output) {
  const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 ** 2 });
  if (git('status', '--porcelain').length) throw Error('Prepare from a clean committed checkout');
  const sourceCommit = git('rev-parse', 'HEAD').toString().trim();
  git('fetch', '-q', 'origin', 'main');
  execFileSync('git', ['merge-base', '--is-ancestor', sourceCommit, 'origin/main'], { cwd: root });
  const before = JSON.parse(await readFile(beforeFile));
  const { projectionBytes, projection, base, target, changed, bases } = projectSources(root, sourceCommit);
  if (Object.keys(changed).sort().join() !== [...SCOPE].sort().join()) throw Error('Payment change scope differs');
  const old = await bundle(root, base), candidate = await bundle(root, target);
  if (hash(old.bytes) !== BASE_BUNDLE) throw Error('The projection does not reproduce the running payment program');
  if (before.programs['royal-payments-1']['dist-server/payments.js'] !== BASE_BUNDLE) throw Error('Production payment program differs from the projection base');
  if (candidate.imports.join() !== old.imports.join()) throw Error('Trybit must not add an external dependency');
  for (const [name, value] of Object.entries(bases)) {
    if (value === null ? name in before.sourceLF : before.sourceLF[name] !== value) throw Error('Live source differs from the projection base: ' + name);
  }
  const live = before.caddy;
  if (hash(live) !== before.source['deployment/Caddyfile']) throw Error('Captured Caddy text differs from its fingerprint');
  await mkdir(output, { recursive: false });
  await writeFile(resolve(output, 'payments.js'), candidate.bytes);
  await writeFile(resolve(output, 'Caddyfile'), caddy(live));
  for (const name of Object.keys(changed)) {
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
    baseBundle: BASE_BUNDLE, payments: hash(candidate.bytes), inputs: candidate.inputs, externalImports: candidate.imports,
    changed, bases, caddy: hash(caddy(live)), before, helpers };
  await writeFile(resolve(output, 'install-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { sourceCommit, payments: manifest.payments, changed: Object.keys(changed), inputs: candidate.inputs.length };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 4) throw Error('Specify the reviewed snapshot and a new task-owned payload directory');
  console.log(JSON.stringify(await prepare(process.cwd(), resolve(process.argv[2]), resolve(process.argv[3]))));
}
