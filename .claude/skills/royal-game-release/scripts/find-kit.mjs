#!/usr/bin/env node
// Find the release kits of one game module and show what the next kit should start from.
// Read-only. With --live it also reads the production pointer and snapshot helper folders over SSH.
// Usage: node .claude/skills/royal-game-release/scripts/find-kit.mjs <slug> [--live] [--all]
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

const args = process.argv.slice(2);
const slug = args.find(a => !a.startsWith('--'));
const live = args.includes('--live'), all = args.includes('--all');
if (!slug) {
  console.error('Usage: find-kit.mjs <slug> [--live] [--all]');
  process.exit(2);
}
const git = process.env.ROYAL_GIT_BINARY || 'git';
const root = execFileSync(git, ['rev-parse', '--show-toplevel'], {encoding: 'utf8'}).trim();
const releases = path.join(root, 'deployment/releases');

const catalog = fs.readFileSync(path.join(root, 'src/modules/GameModuleCatalog.ts'), 'utf8');
const entry = catalog.split('\n').find(line => line.includes(`slug: '${slug}'`));
if (!entry) {
  console.error(`No module with slug '${slug}' in src/modules/GameModuleCatalog.ts`);
  process.exit(1);
}
const field = name => (entry.match(new RegExp(`${name}: '?([^',}]+)'?`)) || [])[1];
const gameId = field('gameId');
const contract = {apiVersion: +field('apiVersion'), rulesVersion: +field('rulesVersion'), progressVersion: +field('progressVersion')};

const order = name => {
  const m = name.match(/-(\d{8})-v(\d+)$/);
  return m ? m[1] + String(m[2]).padStart(3, '0') : '00000000000';
};
const readJson = file => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};
const installedVersion = (v, id) => {
  if (!v) return null;
  if (v.browserReport?.games?.[id]?.version) return v.browserReport.games[id].version;
  if (v.module?.gameId === id && v.module.version) return v.module.version;
  const row = (v.modules || []).find(m => m.gameId === id);
  if (row?.version) return row.version;
  if (v.module?.version && !Array.isArray(v.modules)) return v.module.version;
  return null;
};
const pyList = (text, name) => {
  const m = text.match(new RegExp(`^${name} = (?:\\w+ \\| )?\\{[^(]*\\(([\\s\\S]*?)\\)\\}`, 'm'));
  return m ? [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]) : null;
};

const kits = [];
for (const name of fs.readdirSync(releases)) {
  const projection = readJson(path.join(releases, name, 'module-projection.json'));
  if (!projection?.moduleGames?.includes(slug)) continue;
  const verification = readJson(path.join(releases, name, 'verification.json'));
  const publishFile = path.join(releases, name, 'publish.py');
  const publish = fs.existsSync(publishFile) ? fs.readFileSync(publishFile, 'utf8') : '';
  const helpers = (publish.match(/^HELPERS = ROOT\.parent \/ '([^']+)'/m) || [])[1] || null;
  const newSources = pyList(publish, 'NEW_SOURCES') || [];
  const sources = pyList(publish, 'SOURCES') || [];
  const gameRows = Object.keys(projection.files || {}).filter(p => p.startsWith(`games/${slug}/`));
  kits.push({
    name,
    published: verification?.published === true,
    version: installedVersion(verification, gameId),
    sourceCommit: verification?.sourceCommit || null,
    productionCommit: projection.productionCommit,
    games: projection.moduleGames,
    helpers,
    receiptSources: sources.length + newSources.length || null,
    projectionGameRows: gameRows.length,
    hasTsconfigRow: gameRows.includes(`games/${slug}/tsconfig.json`),
    rootTsconfig: projection.files?.['tsconfig.json']?.commit || null,
    moduleDependencies: Object.keys(projection.moduleDependencies || {}),
  });
}
kits.sort((a, b) => order(b.name).localeCompare(order(a.name)));

const out = {slug, gameId, catalogContract: contract, kits: all ? kits : kits.slice(0, 4)};
const describe = (kit, why) => kit
  ? {kit: `deployment/releases/${kit.name}`, projection: `deployment/releases/${kit.name}/module-projection.json`,
     installedVersion: kit.version, productionCommit: kit.productionCommit, why,
     note: kit.games.length > 1
       ? 'Multi-game kit: use its projection as --from for make-projection.mjs, the rows of the other games are dropped.'
       : 'Its projection compiled the package with installedVersion: use it as --from and --prior.'}
  : null;
let liveVersion = null;

if (live) {
  const ssh = ['-i', path.join(process.env.HOME, '.ssh/royal_server_ed25519'), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', 'root@45.192.12.242'];
  const run = command => execFileSync('ssh', [...ssh, command], {encoding: 'utf8', timeout: 60000}).trim();
  try {
    const pointer = JSON.parse(run(`cat /opt/royal-game-modules/${gameId}/active.json`));
    liveVersion = (pointer.manifest || '').split('/')[4] || null;
    out.live = {version: liveVersion, pointerSha256OfManifest: pointer.sha256};
  } catch (error) {
    out.live = {error: 'Could not read the production pointer: ' + error.message.split('\n')[0]};
  }
  try {
    const paths = run('ls -1t /opt/royal-releases/*/snapshot.py 2>/dev/null | head -5').split('\n').filter(Boolean);
    // publish.py wants the bare folder name: HELPERS = ROOT.parent / '<folder>'.
    out.live = {...out.live, helpersFolders: paths.map(p => p.split('/').at(-2)), newestHelpers: paths[0]?.split('/').at(-2) || null};
  } catch (error) {
    out.live = {...out.live, helpersError: error.message.split('\n')[0]};
  }
}

const latest = kits.find(k => k.published);
if (liveVersion) {
  const match = kits.find(k => k.version === liveVersion);
  out.startFrom = describe(match, 'its recorded version equals the live pointer')
    || {kit: null, installedVersion: liveVersion,
        note: `No kit records ${liveVersion}. A full host release or another set built it: search deployment/SERVER.md for the version and take that release's projection (or rebuild the rows from its host projection).`};
} else {
  out.startFrom = describe(latest, 'newest published kit; not confirmed against production, run with --live')
    || {kit: null, note: 'No published module-only kit. Search deployment/SERVER.md for the live version.'};
}
console.log(JSON.stringify(out, null, 2));
