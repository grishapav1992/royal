#!/usr/bin/env node
// Write prepare.mjs and publish.py of a single-game release kit from the skill templates.
// The receipt lists every compiled game source of the new projection: created (no live row),
// changed (bytes differ from the live row) and unchanged (same bytes).
// Usage:
//   node .claude/skills/royal-game-release/scripts/new-kit.mjs \
//     --name <topic>-YYYYMMDD-v1 --title "the Star Spin loading card" \
//     --prior deployment/releases/<live-kit>/module-projection.json \
//     --helpers <bare server folder name that holds snapshot.py> [--before before.json] [--exclude tsconfig.json]
// --title is a noun phrase starting with "the": it is inserted into "Publish <title> without restarting...".
// --before checks the receipt against a production snapshot, so a server-disk mismatch shows up now, not in prepare.mjs.
// The new projection must already be at deployment/releases/<name>/module-projection.json. Runs from anywhere in the repo.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const argv = process.argv.slice(2);
const opt = name => { const i = argv.lastIndexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const many = name => argv.flatMap((a, i) => (a === `--${name}` ? argv[i + 1].split(',') : [])).filter(Boolean);
const name = opt('name'), title = opt('title'), priorFile = opt('prior'), helpers = opt('helpers');
if (!name || !title || !priorFile || !helpers) {
  console.error('Required: --name --title --prior --helpers');
  process.exit(2);
}
if (helpers.includes('/')) throw new Error('--helpers is the bare folder name under /opt/royal-releases, for example promo-codes-20261214-v1');
if (!/^the /.test(title)) throw new Error('--title must be a noun phrase starting with "the", for example "the Star Spin loading card"');
const git = process.env.ROYAL_GIT_BINARY || 'git';
const fromCwd = file => file && path.resolve(process.cwd(), file);
const priorPath = fromCwd(priorFile), beforePath = fromCwd(opt('before'));
process.chdir(execFileSync(git, ['rev-parse', '--show-toplevel'], {encoding: 'utf8'}).trim());
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*-\d{8}-v\d+$/.test(name)) throw new Error(`Release name must look like topic-YYYYMMDD-v1: ${name}`);
if (/[\u2014"\\]/.test(title)) throw new Error('Title must not contain an em dash, quotes or backslashes');
const folder = path.join('deployment/releases', name);
const projection = JSON.parse(fs.readFileSync(path.join(folder, 'module-projection.json'), 'utf8'));
const prior = JSON.parse(fs.readFileSync(priorPath, 'utf8'));
if (projection.moduleGames?.length !== 1) throw new Error('The new projection must select exactly one game');
const slug = projection.moduleGames[0];
// Read the catalog the package is compiled with: the projection row, not the working tree.
const catalogRow = projection.files['src/modules/GameModuleCatalog.ts'];
const catalogText = catalogRow && !catalogRow.patches?.length
  ? execFileSync(git, ['show', `${catalogRow.commit}:src/modules/GameModuleCatalog.ts`], {encoding: 'utf8'})
  : fs.readFileSync('src/modules/GameModuleCatalog.ts', 'utf8');
const catalog = catalogText.split('\n').find(l => l.includes(`slug: '${slug}'`));
// Some catalogue entries name the id through a constant; then the single reviewed contract of the projection names the game.
const contractIds = Object.keys(projection.moduleContracts || {});
const gameId = catalog.match(/gameId: '([^']+)'/)?.[1] ?? (contractIds.length === 1 ? contractIds[0] : undefined);
if (!gameId) throw new Error(`No game id for '${slug}' in the catalogue row or moduleContracts`);
const contract = projection.moduleContracts?.[gameId] || Object.fromEntries(
  ['apiVersion', 'rulesVersion', 'progressVersion'].map(k => [k, +catalog.match(new RegExp(`${k}: (\\d+)`))[1]]));

// --prior must be the projection given to make-projection.mjs as --from: host rows stay equal.
const hostDiff = Object.keys(projection.files).filter(f => !f.startsWith(`games/${slug}/`) && JSON.stringify(prior.files[f]) !== JSON.stringify(projection.files[f]));
if (hostDiff.length) throw new Error(`--prior differs from the new projection in host rows (${hostDiff.slice(0, 5).join(', ')}): pass the same projection that make-projection.mjs used as --from`);
if (!/^[A-Za-z0-9 .,'()&+-]+$/.test(title)) throw new Error('--title may use letters, digits, spaces and . , \' ( ) & + - only');
const exclude = new Set(many('exclude'));
const prefix = `games/${slug}/`;
const created = [], changed = [], unchanged = [];
for (const [file, row] of Object.entries(projection.files)) {
  if (!file.startsWith(prefix)) continue;
  const short = file.slice(prefix.length);
  if (exclude.has(short)) continue;
  const live = prior.files[file];
  if (!live) created.push(short);
  else if (live.sha256 !== row.sha256) changed.push(short);
  else unchanged.push(short);
}
if (!changed.length && !created.length) throw new Error('Nothing changed for this game between the two projections');
if (beforePath) {
  const before = JSON.parse(fs.readFileSync(beforePath, 'utf8')), live = before.source || {}, problems = [];
  for (const short of unchanged) {
    const file = prefix + short;
    if (live[file] !== projection.files[file].sha256) problems.push(`${file}: production disk bytes differ from the projection row (exclude it with --exclude ${short} if the old kits of this game excluded it, otherwise the projection is not built from the live package)`);
  }
  for (const short of changed) if (live[prefix + short] === projection.files[prefix + short].sha256) problems.push(`${prefix + short}: production already has these bytes`);
  for (const short of created) if (live[prefix + short]) problems.push(`${prefix + short}: production already has this file`);
  if (problems.length) throw new Error('Receipt does not fit the production snapshot:\n' + problems.join('\n'));
}

const js = list => '[' + list.map(x => `'${x}'`).join(',') + ']';
const py = list => list.map(x => `    '${x}',\n`).join('');
const sourcesBlock = (created.length
  ? `NEW_SOURCES = {f'games/{SLUG}/{name}' for name in (\n${py(created)})}\n`
  : 'NEW_SOURCES = set()\n')
  + `SOURCES = NEW_SOURCES | {f'games/{SLUG}/{name}' for name in (\n${py([...changed, ...unchanged].sort())})}`;
const pyContract = `{'apiVersion': ${contract.apiVersion}, 'rulesVersion': ${contract.rulesVersion}, 'progressVersion': ${contract.progressVersion}}`;
const fill = text => text
  .replaceAll('__TITLE__', title).replaceAll('__NAME__', name).replaceAll('__SLUG__', slug).replaceAll('__GAME__', gameId)
  .replaceAll('__HELPERS__', helpers).replaceAll('__CONTRACT__', pyContract).replaceAll('__SOURCES_BLOCK__', sourcesBlock)
  .replaceAll('__PYNAME__', name.replace(/-\d{8}-v\d+$/, '').replaceAll('-', '_'))
  .replaceAll('__CREATED__', js(created)).replaceAll('__CHANGED__', js(changed)).replaceAll('__UNCHANGED__', js(unchanged));

const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), '../assets');
for (const [template, target] of [['prepare.template.mjs', 'prepare.mjs'], ['publish.template.py', 'publish.py']]) {
  const text = fill(fs.readFileSync(path.join(assets, template), 'utf8'));
  if (/__[A-Z]+__/.test(text)) throw new Error(`Unfilled placeholder in ${target}`);
  fs.writeFileSync(path.join(folder, target), text, {flag: 'wx'});
}
console.log(JSON.stringify({folder, slug, gameId, contract, helpers, created, changed, unchanged,
  receiptSources: created.length + changed.length + unchanged.length, excluded: [...exclude]}, null, 2));
