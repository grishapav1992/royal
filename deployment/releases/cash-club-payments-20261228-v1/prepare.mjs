// Package the payment service that tells the games what part of the deposits may still disappear, from the reviewed production projection.
// Usage: node deployment/releases/cash-club-payments-20261228-v1/prepare.mjs <before.json> <empty-destination>
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundle, checkLive, hash, project } from '../cashier-payments-20261223-v1/prepare.mjs';

export const NAME = 'cash-club-payments-20261228-v1';
/** The payment program that runs now (cashier-self-repair-20261228-v1). */
export const BASE_BUNDLE = 'c3a06e458c1d55047ac070e6d5664d33f1e125839379602d6e53d3461c934412';
const FOLDER = 'deployment/releases/' + NAME;
const HELPERS = { 'install.py': FOLDER + '/install.py', 'scope.json': FOLDER + '/scope.json',
  'runtime-inventory.cjs': 'deployment/releases/nowpayments-sandbox-20261027-v1/runtime-inventory.cjs',
  'quiesce.cjs': 'deployment/releases/nowpayments-sandbox-20261027-v1/quiesce.cjs',
  'financial_gate.py': 'deployment/releases/nowpayments-sandbox-20261027-v1/financial_gate.py' };
const lf = bytes => Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));

export function projectSources(root, sourceCommit) {
  const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 256 * 1024 ** 2 });
  const projectionBytes = git('show', sourceCommit + ':' + FOLDER + '/payments-projection.json');
  const projection = JSON.parse(projectionBytes), scope = JSON.parse(git('show', sourceCommit + ':' + FOLDER + '/scope.json'));
  const target = {}, known = new Set();
  const safe = name => { if (posix.normalize(name) !== name || name.startsWith('.') || name.includes('..')) throw Error('Unsafe projection path: ' + name); };
  for (const [name, row] of Object.entries(projection.files)) {
    safe(name); if (row.path !== name) throw Error('Unsafe projection path: ' + name);
    if (!known.has(row.commit)) { git('merge-base', '--is-ancestor', row.commit, sourceCommit); known.add(row.commit); }
    target[name] = project(row, lf(git('show', row.commit + ':' + row.path)));
    const expected = scope.changed[name] ?? scope.buildInputs[name];
    if (expected && expected !== row.sha256) throw Error('Scope differs from the projection: ' + name);
  }
  for (const name of [...Object.keys(scope.changed), ...Object.keys(scope.buildInputs)]) if (!target[name]) throw Error('Scope names a file outside the projection: ' + name);
  if (Object.keys(scope.bases).join() !== Object.keys(scope.changed).join()) throw Error('Every changed file needs its reviewed base');
  return { projectionBytes, projection, scope, target };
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
  await mkdir(output, { recursive: false });
  await writeFile(resolve(output, 'payments.js'), candidate.bytes);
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
    changed: scope.changed, bases: scope.bases, before, helpers };
  await writeFile(resolve(output, 'install-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { sourceCommit, payments: manifest.payments, changed: Object.keys(scope.changed).length, inputs: candidate.inputs.length };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 4) throw Error('Specify the reviewed snapshot and a new task-owned payload directory');
  console.log(JSON.stringify(await prepare(process.cwd(), resolve(process.argv[2]), resolve(process.argv[3]))));
}
