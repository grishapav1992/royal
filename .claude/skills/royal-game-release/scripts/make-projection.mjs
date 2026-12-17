#!/usr/bin/env node
// Build the module projection for a single-game release from the projection that compiled the live package.
// Only the files you name are moved to the fix commit; every other row keeps its production origin.
// Usage:
//   node .claude/skills/royal-game-release/scripts/make-projection.mjs \
//     --from deployment/releases/<live-kit>/module-projection.json \
//     --slug <slug> --commit <fix-commit> --base <production-source-commit> \
//     --changed a.ts,b.css,package.json [--added NewFile.ts] [--asset public/assets/<slug>/x.webp] \
//     [--drop src/ui/Old.ts] [--out deployment/releases/<new-kit>/module-projection.json]
// File names in --changed/--added are relative to games/<slug>/ unless they contain a '/'.
// --drop removes a host row the game no longer imports, for example after moving a file into games/<slug>.
// Writes nothing unless --out is given; prints the projection summary and warnings either way.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const argv = process.argv.slice(2);
const opt = (name, many = false) => {
  const values = [];
  argv.forEach((a, i) => { if (a === `--${name}`) values.push(argv[i + 1]); });
  return many ? values.flatMap(v => v.split(',')).filter(Boolean) : values.at(-1);
};
const from = opt('from'), slug = opt('slug'), commitRef = opt('commit'), base = opt('base'), out = opt('out');
if (!from || !slug || !commitRef || !base) {
  console.error('Required: --from <projection> --slug <slug> --commit <fix-commit> --base <production-commit>');
  process.exit(2);
}
const git = process.env.ROYAL_GIT_BINARY || 'git';
const run = (...args) => execFileSync(git, args, {maxBuffer: 256 * 1024 * 1024});
const text = (...args) => run(...args).toString('utf8').trim();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const commit = text('rev-parse', '--verify', commitRef + '^{commit}');
const baseCommit = text('rev-parse', '--verify', base + '^{commit}');
const show = (ref, file) => run('show', `${ref}:${file}`);
const exists = (ref, file) => {
  try { run('cat-file', '-e', `${ref}:${file}`); return true; } catch { return false; }
};
const gamePath = name => (name.includes('/') ? name : `games/${slug}/${name}`);

const prior = JSON.parse(fs.readFileSync(from, 'utf8'));
const warnings = [];
const catalog = show(commit, 'src/modules/GameModuleCatalog.ts').toString();
const entry = catalog.split('\n').find(line => line.includes(`slug: '${slug}'`));
if (!entry) throw new Error(`No slug '${slug}' in GameModuleCatalog.ts at ${commit}`);
const gameId = entry.match(/gameId: '([^']+)'/)[1];

// Keep host rows and this game's rows; drop rows that belong only to other games of a multi-game kit.
const files = {};
for (const [file, row] of Object.entries(prior.files)) {
  const m = file.match(/^games\/([^/]+)\//);
  if (m && m[1] !== slug) continue;
  files[file] = {...row};
}
const changed = opt('changed', true).map(gamePath), added = opt('added', true).map(gamePath);
const sameBytes = [], missingAssets = [];
for (const file of opt('drop', true)) {
  if (!files[file]) throw new Error(`--drop ${file} has no row`);
  delete files[file];
}
for (const file of changed) {
  if (!files[file]) throw new Error(`--changed ${file} has no row in ${from}; use --added for new files`);
  if (/(^|\/)tsconfig\.json$/.test(file)) warnings.push(`${file} moved to the fix commit: the live package compiled the old row; check that the game still builds with jsx react-jsx`);
}
for (const file of added) {
  if (files[file]) throw new Error(`--added ${file} already has a row; use --changed`);
  if (!exists(commit, file)) throw new Error(`--added ${file} does not exist at ${commit}`);
}
for (const file of [...changed, ...added]) {
  const bytes = show(commit, file), digest = sha(bytes);
  const before = files[file];
  if (before && before.patches?.length) warnings.push(`${file} had patches in the prior row; they are dropped because the fix commit carries the final bytes`);
  if (before && before.sha256 === digest) sameBytes.push(file);
  files[file] = {path: file, commit, baseSha256: digest, sha256: digest};
}

// A file moved from the host into the module usually leaves a host row the game no longer imports.
for (const file of added) {
  const base = path.basename(file);
  const stale = Object.keys(files).filter(f => !f.startsWith(`games/${slug}/`) && path.basename(f) === base);
  if (stale.length) warnings.push(`${file} is new in the game and the host row(s) ${stale.join(', ')} have the same name. If the game now imports its own copy, remove the host row with --drop`);
}
// The package version must change, or the installer refuses a version collision.
const pkg = `games/${slug}/package.json`;
if (!changed.includes(pkg)) warnings.push(`${pkg} is not in --changed: a release needs a new package version`);
else {
  const version = p => JSON.parse(p).version;
  const priorRow = prior.files[pkg];
  if (priorRow && version(show(priorRow.commit, pkg)) === version(show(commit, pkg))) warnings.push(`${pkg} keeps version ${version(show(commit, pkg))}: raise it`);
}

// Report game files that differ at the fix commit but were not listed: often unpublished work in main.
const listed = new Set([...changed, ...added]);
for (const [file, row] of Object.entries(files)) {
  if (!file.startsWith(`games/${slug}/`) || listed.has(file)) continue;
  if (!exists(commit, file)) { warnings.push(`${file} no longer exists at the fix commit but keeps its live row`); continue; }
  if (sha(show(commit, file)) !== row.sha256) warnings.push(`${file} differs at the fix commit but keeps its live bytes (unpublished change in main?). Add it to --changed only if this release must ship it`);
}
const tree = text('ls-tree', '-r', '--name-only', commit, `games/${slug}/`).split('\n').filter(Boolean);
for (const file of tree) {
  const compiled = /\.(ts|tsx|css)$/.test(file) || file === `games/${slug}/package.json`;
  if (files[file] || /(^|\/)(tools|tests?)\//.test(file) || !compiled) continue;
  warnings.push(`${file} exists at the fix commit but has no row; add it with --added if the game imports it`);
}

// Media: the live package's asset hashes stay; only named assets move to the fix commit.
// A superset is harmless: the builder checks only the assets the package really uses.
const moduleAssets = {...(prior.moduleAssets || {})};
for (const file of opt('asset', true)) {
  if (!exists(commit, file)) throw new Error(`--asset ${file} does not exist at ${commit}`);
  moduleAssets[file] = sha(show(commit, file));
}
const assetTree = exists(commit, `public/assets/${slug}`) ? text('ls-tree', '-r', '--name-only', commit, `public/assets/${slug}/`).split('\n').filter(Boolean) : [];
for (const file of assetTree) {
  const digest = sha(show(commit, file));
  if (!moduleAssets[file]) missingAssets.push(file);
  else if (moduleAssets[file] !== digest && !opt('asset', true).includes(file)) warnings.push(`${file} differs from the live asset; keep the live hash unless this release changes the picture or sound (then --asset)`);
}

if (sameBytes.length) warnings.push(`Moved to the fix commit with unchanged bytes (allowed, just a new origin): ${sameBytes.join(', ')}`);
if (missingAssets.length) warnings.push(`${missingAssets.length} file(s) under public/assets/${slug} are not in moduleAssets. Usually old or unused media; add with --asset only what the package loads: ${missingAssets.slice(0, 8).join(', ')}${missingAssets.length > 8 ? ', ...' : ''}`);
const contracts = {...(prior.moduleContracts || {})};
const projection = {
  format: prior.format,
  productionCommit: baseCommit,
  moduleGames: [slug],
  moduleContracts: contracts[gameId] ? {[gameId]: contracts[gameId]} : undefined,
  moduleAssets: Object.fromEntries(Object.entries(moduleAssets).sort(([a], [b]) => a.localeCompare(b))),
  moduleDependencies: prior.moduleDependencies,
  files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))),
};
for (const key of Object.keys(projection)) if (projection[key] === undefined) delete projection[key];
if (!contracts[gameId]) warnings.push(`The prior projection has no moduleContracts entry for ${gameId}`);
if (!files['tsconfig.json']) warnings.push('No root tsconfig.json row: copy it from this game\'s previous projection (react-jsx), never from another game or the server disk');

const gameRows = Object.keys(projection.files).filter(f => f.startsWith(`games/${slug}/`));
const summary = {
  gameId, commit, productionCommit: baseCommit, from,
  rows: Object.keys(projection.files).length, gameRows: gameRows.length,
  changed, added, assets: Object.keys(projection.moduleAssets).length,
  receiptSources: gameRows,
  warnings,
};
if (out) {
  fs.mkdirSync(path.dirname(out), {recursive: true});
  fs.writeFileSync(out, JSON.stringify(projection, null, 2) + '\n', {flag: 'wx'});
  summary.written = out;
}
console.log(JSON.stringify(summary, null, 2));
