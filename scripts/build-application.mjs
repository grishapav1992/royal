import { spawn } from 'node:child_process';
import { mkdir, writeFile, rename, readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { readHostProjection, buildProjectedHost, buildProjectedBackend } from './build-host-projection.mjs';

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * A release scope fixes which artifacts one independently deployable part owns.
 * `application` keeps the monolithic release. `frontend` builds only the client,
 * `backend` builds the server programs and the game module packages, and
 * `modules` builds a chosen set of game packages for an independent module release.
 */
export const RELEASE_SCOPES = ['application', 'frontend', 'backend', 'modules'];

/** The build parts a scope covers: `host` is the client bundle, `server` the server programs. */
export function scopeIncludes(scope, part) {
  if (!RELEASE_SCOPES.includes(scope)) throw Error('Unknown release scope: ' + scope);
  if (scope === 'modules') return part === 'modules';
  if (scope === 'frontend') return part === 'host';
  if (scope === 'backend') return part === 'modules' || part === 'server';
  return true;
}

/** The build report of a scope keeps its own file so two split parts never overwrite each other. */
export function scopeReportName(scope) {
  return scope === 'application' || scope === 'modules' ? 'application-report.json' : scope + '-report.json';
}

export async function saveJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const next = path + '.pending-' + randomUUID();
  await writeFile(next, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  await rename(next, path);
}

export async function run(command, args, root = projectRoot) {
  await new Promise((accept, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? accept() : reject(Error(`${command} failed (${signal ?? code})`)));
  });
}

export async function buildServer(root, input, output) {
  const result = await build({ absWorkingDir: root, entryPoints: [input], bundle: true,
    platform: 'node', packages: 'external', format: 'esm', outfile: 'dist-server/' + output,
    metafile: output === 'payments.js' });
  if (result.metafile) await saveJson(resolve(root, 'dist-server/payments-meta.json'), result.metafile);
}

export async function buildRelease({ root = projectRoot, scope = null, modules = null, hostProjection = null, backendProjection = null, moduleProjection = null } = {}) {
  const releaseScope = scope ?? (modules ? 'modules' : 'application');
  if (!RELEASE_SCOPES.includes(releaseScope)) throw Error('Unknown release scope: ' + releaseScope);
  if (moduleProjection && (releaseScope !== 'modules' || !modules)) throw Error('Module projection requires a modules-only release');
  if (releaseScope === 'modules' && !modules) throw Error('A modules release requires an explicit module selection');
  if (releaseScope !== 'modules' && modules) throw Error('A module selection requires a modules release');
  if (hostProjection && releaseScope !== 'application') throw Error('A host projection requires an application release');
  if (backendProjection && !scopeIncludes(releaseScope, 'server')) throw Error('A backend projection requires an application release or backend scope');
  const report = { format: 1, startedAt: new Date().toISOString(), scope: releaseScope, steps: [] };
  const started = performance.now();
  const step = async (name, action) => {
    const start = performance.now();
    const row = { name, passed: false };
    report.steps.push(row);
    try { await action(); row.passed = true; }
    finally { row.durationMs = Math.round(performance.now() - start); }
  };
  try {
    const node = args => () => run(process.execPath, args, root);
    await step('rtp', node(['scripts/check-game-rtp.mjs']));
    await step('typecheck', node(['node_modules/typescript/bin/tsc', '--noEmit']));
    const projectedHost = hostProjection && await readHostProjection(root, hostProjection, { strictOrigins: true });
    const applicationGames = projectedHost?.metadata.applicationModuleGames;
    if (applicationGames !== undefined) {
      if (!Array.isArray(applicationGames) || !applicationGames.length || new Set(applicationGames).size !== applicationGames.length
          || applicationGames.some(game => typeof game !== 'string' || !/^[a-z0-9-]+$/.test(game)) || projectedHost.metadata.moduleGames) {
        throw Error('Invalid application module selection');
      }
    }
    const selectedGames = modules ?? applicationGames;
    if (scopeIncludes(releaseScope, 'modules')) {
      await step('modules', node(['scripts/build-game-module.mjs', ...(selectedGames ? ['--games', ...selectedGames] : ['--all']),...(moduleProjection?['--source-projection',moduleProjection]:[])]));
      if(moduleProjection)report.moduleProjection=JSON.parse(await readFile(resolve(root,'module-build/source-projection-report.json'),'utf8'));
      if(projectedHost){const games=projectedHost.metadata.moduleGames;
        if(games){if(!Array.isArray(games)||!games.length||!games.every(n=>/^[a-z0-9-]+$/.test(n)))throw Error('Invalid projected module selection');
          const initialModules=JSON.parse(await readFile(resolve(root,'module-build/build-report.json'),'utf8'));
          await step('projected-modules',node(['scripts/build-game-module.mjs','--games',...games,'--source-projection',hostProjection]));
          report.moduleProjection=JSON.parse(await readFile(resolve(root,'module-build/source-projection-report.json'),'utf8'));
          const projectedModules=JSON.parse(await readFile(resolve(root,'module-build/build-report.json'),'utf8'));
          const replacements=new Map(projectedModules.games.map(game=>[game.gameId,game]));
          const mergedGames=initialModules.games.map(game=>replacements.get(game.gameId)??game);
          if(replacements.size!==games.length||mergedGames.length!==initialModules.games.length)throw Error('Projected module inventory changed');
          const sumMetric = name => (initialModules.timings?.[name] ?? 0) + (projectedModules.timings?.[name] ?? 0);
          const writeStatuses = new Set([...Object.keys(initialModules.cache?.writes ?? {}), ...Object.keys(projectedModules.cache?.writes ?? {})]);
          await saveJson(resolve(root,'module-build/build-report.json'),{...initialModules,durationMs:initialModules.durationMs+projectedModules.durationMs,
            timings:{rtpDurationMs:sumMetric('rtpDurationMs'),packagesDurationMs:sumMetric('packagesDurationMs')},
            cache:{sharedEnabled:!!(initialModules.cache?.sharedEnabled||projectedModules.cache?.sharedEnabled),
              localHits:(initialModules.cache?.localHits??0)+(projectedModules.cache?.localHits??0),sharedHits:(initialModules.cache?.sharedHits??0)+(projectedModules.cache?.sharedHits??0),
              writes:Object.fromEntries([...writeStatuses].map(name=>[name,(initialModules.cache?.writes?.[name]??0)+(projectedModules.cache?.writes?.[name]??0)]))},
            games:mergedGames,built:mergedGames.filter(game=>!game.reused).length,reused:mergedGames.filter(game=>game.reused).length});}}
    }
    if (scopeIncludes(releaseScope, 'host')) {
      await step('host', hostProjection ? async () => { report.hostProjection = await buildProjectedHost(root, hostProjection); }
        : node(['node_modules/vite/bin/vite.js', 'build']));
      // The client bundle carries the address of the backend it was built for.
      report.apiOrigin = (process.env.VITE_API_ORIGIN ?? '').trim();
    }
    if (scopeIncludes(releaseScope, 'server')) {
      for (const [name, input, output] of [
        ['backend', 'server/index.ts', 'index.js'],
        ['reconciliation', 'scripts/crypto-reconcile.ts', 'crypto-reconcile.js'],
        ['payments', 'server/payments/index.ts', 'payments.js'],
        ['payout-signer', 'server/payout-signer/index.ts', 'payout-signer.js'],
      ]) await step(name, name === 'backend' && backendProjection
        ? async () => { report.backendProjection = await buildProjectedBackend(root, backendProjection); }
        : () => buildServer(root, input, output));
    }
    report.passed = true;
    return report;
  } finally {
    report.passed ??= false;
    report.durationMs = Math.round(performance.now() - started);
    await saveJson(resolve(root, 'module-build/' + scopeReportName(releaseScope)), report);
    const hostProjection = report.hostProjection && { config: report.hostProjection.config, sha256: report.hostProjection.sha256,
      productionCommit: report.hostProjection.productionCommit, inputCount: Object.keys(report.hostProjection.inputs).length };
    const backendProjection = report.backendProjection && { config: report.backendProjection.config, sha256: report.backendProjection.sha256,
      productionCommit: report.backendProjection.productionCommit, inputCount: Object.keys(report.backendProjection.inputs).length,
      graphSha256:report.backendProjection.graphSha256, output:report.backendProjection.output };
    console.log(JSON.stringify({ applicationBuild: { ...report, ...(hostProjection ? { hostProjection } : {}), ...(backendProjection ? { backendProjection } : {}) } }));
  }
}

/** The monolithic application build keeps its historical entry point. */
export async function buildApplication(options = {}) {
  return buildRelease(options);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  let scope = null;
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--scope' && process.argv[i + 1]) {
      scope = process.argv[++i];
      if (!RELEASE_SCOPES.includes(scope)) throw Error('Unknown release scope: ' + scope);
    } else throw Error('Unexpected build option: ' + process.argv[i]);
  }
  await buildRelease(scope ? { scope } : {});
}
