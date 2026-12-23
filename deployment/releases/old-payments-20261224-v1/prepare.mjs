// Package the payment service without Telegram Stars and NOWPayments with real money from the reviewed production projection.
// Usage: node deployment/releases/old-payments-20261224-v1/prepare.mjs <before.json> <empty-destination>
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundle, checkLive as checkSources, hash, project } from '../cashier-payments-20261223-v1/prepare.mjs';

export const NAME = 'old-payments-20261224-v1';
/** The payment program that runs now (cashier-payments-20261223-v1). */
export const BASE_BUNDLE = '92be7e807d659fe6130b2a108c111e6be3efcf1365097ea639018164285a145b';
const FOLDER = 'deployment/releases/' + NAME;
const HELPERS = { 'install.py': FOLDER + '/install.py', 'scope.json': FOLDER + '/scope.json',
  'runtime-inventory.cjs': 'deployment/releases/nowpayments-sandbox-20261027-v1/runtime-inventory.cjs',
  'quiesce.cjs': 'deployment/releases/nowpayments-sandbox-20261027-v1/quiesce.cjs',
  'financial_gate.py': 'deployment/releases/nowpayments-sandbox-20261027-v1/financial_gate.py' };
const PROXY = `        reverse_proxy payments:2570 {
            header_up X-Forwarded-For {client_ip}
            header_up X-Forwarded-Proto {scheme}
            header_up X-Forwarded-Host {host}
        }
    }
`;
/** Both public routes of the payment service: the providers that called them are gone. */
export const BLOCK = `    handle /api/crypto-wallet/ipn {\n${PROXY}    handle /api/telegram-stars/* {\n${PROXY}`;
const lf = bytes => Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));

export function caddy(live) {
  if (live.split(BLOCK).length !== 2) throw Error('Unexpected live Caddy configuration');
  const result = live.replace(BLOCK, () => '');
  if (result.includes('payments:')) throw Error('A public route to the payment service is left');
  return result;
}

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
  for (const name of Object.keys(scope.removed)) { safe(name); if (target[name] || !name.startsWith('server/')) throw Error('A source in use would be removed: ' + name); }
  return { projectionBytes, projection, scope, target };
}

/** Compares the reviewed bases with the sources the server really has. */
export function checkLive(sourceLF, sources) {
  checkSources(sourceLF, sources);
  for (const [name, base] of Object.entries(sources.scope.removed)) if (sourceLF[name] !== base) throw Error('Live source differs from the reviewed base: ' + name);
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
    changed: scope.changed, bases: scope.bases, removed: scope.removed, caddy: hash(caddy(before.caddy)), before, helpers };
  await writeFile(resolve(output, 'install-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { sourceCommit, payments: manifest.payments, changed: Object.keys(scope.changed).length, removed: Object.keys(scope.removed).length, inputs: candidate.inputs.length };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 4) throw Error('Specify the reviewed snapshot and a new task-owned payload directory');
  console.log(JSON.stringify(await prepare(process.cwd(), resolve(process.argv[2]), resolve(process.argv[3]))));
}
