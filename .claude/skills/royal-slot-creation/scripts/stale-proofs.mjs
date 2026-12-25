#!/usr/bin/env node
// Lists RTP proofs that no longer match their sources or policy entries and prints the
// qualify:rtp commands in a safe order: rules proofs first, then the stake policies that
// read them. Read-only unless --extract-samples is given (then it only writes sample files
// into the named folder). Never edits proofs, hashes or rtp-policy.json.
//
//   node .claude/skills/royal-slot-creation/scripts/stale-proofs.mjs [--extract-samples artifacts/work/<task>/samples] [--json]
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name), v = i < 0 ? undefined : args[i + 1]; if (i >= 0 && (!v || v.startsWith('--'))) { console.error(name + ' needs a folder'); process.exit(2); } return v; };
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
process.chdir(root);

const sha = value => createHash('sha256').update(value).digest('hex');
// Same canonical text hash as scripts/game-math/rtp-gate.mjs sourceDigest.
const fileHash = file => sha(readFileSync(resolve(root, file)).toString('utf8').replace(/\r\n/g, '\n'));
const readJson = file => JSON.parse(readFileSync(resolve(root, file), 'utf8'));
const registry = readJson('scripts/game-math/rtp-policy.json');
// Registrations of other games in shared files (npm run register:game) keep a proof valid, exactly as in the gate.
const { verifiedRegistrations, registeredInputs } = await import(pathToFileURL(resolve(root, 'scripts/game-math/game-registrations.mjs')));
const accepted = await verifiedRegistrations(root);

// Reference proofs read by stake policies (rtp-stakes.mjs `refs`).
const refsText = readFileSync(resolve(root, 'scripts/game-math/rtp-stakes.mjs'), 'utf8').match(/const refs=\{([\s\S]*?)\};/);
const refs = Object.fromEntries([...(refsText?.[1] ?? '').matchAll(/'([^']+)':'([^']+)'/g)].map(m => [m[1], m[2]]));

const items = [];
for (const [id, policy] of Object.entries(registry.profiles ?? {})) {
  const stake = registry.stakePolicies?.[id];
  // New slots keep one identical entry for both; the stake run regenerates that single proof.
  if (stake && JSON.stringify(stake) === JSON.stringify(policy)) continue;
  items.push({ id, kind: 'rules', rules: policy.rulesVersion, current: true, policy });
}
for (const [id, versions] of Object.entries(registry.versionProfiles ?? {}))
  for (const [n, policy] of Object.entries(versions)) items.push({ id, kind: 'rules', rules: Number(n), current: false, policy });
for (const [id, policy] of Object.entries(registry.stakePolicies ?? {})) items.push({ id, kind: 'stake', policy });

function inspect(item) {
  const p = item.policy, reasons = [];
  const files = [...p.sources, p.qualificationSource ?? (item.kind === 'rules' ? 'scripts/game-math/rtp-simulation.mjs' : undefined)].filter(Boolean);
  if (!p.proof || !existsSync(resolve(root, p.proof))) return { ...item, files, reasons: ['нет файла доказательства ' + p.proof], changed: [] };
  const proof = readJson(p.proof), recorded = proof.sourceHashes ?? {}, changed = [];
  for (const file of files) {
    let now; try { now = fileHash(file); } catch { reasons.push('нет исходника ' + file); continue; }
    if (recorded[file] !== registeredInputs(item.id, { sourceHashes: { [file]: now } }, proof, accepted).sourceHashes[file]) changed.push(file);
  }
  for (const file of Object.keys(recorded)) if (!files.includes(file)) changed.push(file + ' (убран из sources)');
  if (changed.length) reasons.push('изменились исходники: ' + changed.length);
  if (proof.policySha256 !== sha(JSON.stringify(p))) reasons.push('изменена запись политики в rtp-policy.json');
  if (item.kind === 'stake' && refs[item.id]) {
    const ref = refs[item.id], recordedRef = proof.evidence?.reference?.sha256;
    if (recordedRef && existsSync(resolve(root, ref)) && recordedRef !== fileHash(ref)) reasons.push('изменилось опорное доказательство ' + ref);
  }
  const minutes = proof.startedAt && proof.completedAt ? (Date.parse(proof.completedAt) - Date.parse(proof.startedAt)) / 60000 : undefined;
  return { ...item, files, reasons, changed, proof, minutes };
}

const checked = items.map(inspect);
// A stake policy is also stale when its reference proof is about to be regenerated.
const rulesProofsToRedo = new Set(checked.filter(x => x.kind === 'rules' && x.reasons.length).map(x => x.policy.proof));
for (const x of checked) if (x.kind === 'stake' && refs[x.id] && rulesProofsToRedo.has(refs[x.id]) && !x.reasons.some(r => r.startsWith('изменилось опорное')))
  x.reasons.push('опорное доказательство ' + refs[x.id] + ' будет пересчитано на шаге 1');

// Frozen legacy sources: a change needs a profile covering the file (rtp-gate changedLegacyProfiles).
const baseline = readJson('scripts/game-math/rtp-legacy-baseline.json'), legacy = [];
for (const [file, hash] of Object.entries(baseline.sourceHashes ?? {})) {
  let now; try { now = fileHash(file); } catch { now = 'нет файла'; }
  if (now === hash) continue;
  legacy.push({ file, covering: Object.entries(registry.profiles).filter(([, p]) => p.sources.includes(file)).map(([id]) => id) });
}

const stale = checked.filter(x => x.reasons.length);
const rulesStep = stale.filter(x => x.kind === 'rules').sort((a, b) => Number(b.current) - Number(a.current) || a.id.localeCompare(b.id));
const stakeStep = stale.filter(x => x.kind === 'stake').sort((a, b) => (a.id === 'studio-afterglow') - (b.id === 'studio-afterglow') || a.id.localeCompare(b.id));

const extractDir = option('--extract-samples');
function sampleDir(x) {
  if (x.policy.kind !== 'sampled-slots') return undefined;
  const samples = x.proof?.evidence?.samples;
  if (!extractDir) return '<папка с выборками>';
  if (!Array.isArray(samples)) return '<в прежнем доказательстве нет evidence.samples>';
  const dir = join(extractDir, x.id);
  mkdirSync(resolve(root, dir), { recursive: true });
  for (const sample of samples) writeFileSync(resolve(root, dir, `${x.policy.samplerGame}-${sample.choice}.json`), JSON.stringify(sample));
  return dir;
}
const command = x => x.kind === 'rules'
  ? `npm run qualify:rtp -- --game ${x.id} --rules ${x.rules} --write-proof`
  : `npm run qualify:rtp -- --game ${x.id} --stake-policy --write-proof` + (x.policy.kind === 'sampled-slots' ? ` --sample-dir ${sampleDir(x)}` : '');
const notes = x => {
  const out = [];
  if (x.id === 'studio-caribbean-treasures' && x.kind === 'rules') {
    out.push('сначала просмотреть изменения и обновить CARIBBEAN_REVIEWED_SOURCES в scripts/game-math/rtp-caribbean.mjs (пометка Reviewed); ставки Карибских считать только после правил 1');
    const block = readFileSync(resolve(root, 'scripts/game-math/rtp-caribbean.mjs'), 'utf8').match(/CARIBBEAN_REVIEWED_SOURCES\s*=\s*(\{[\s\S]*?\})/)?.[1];
    let reviewed = {}; try { reviewed = JSON.parse(block); } catch {}
    for (const [file, hash] of Object.entries(reviewed)) { const now = fileHash(file); if (now !== hash) out.push(`после просмотра: "${file}": "${now}"`); }
  }
  if (x.id === 'studio-afterglow' && x.kind === 'stake') out.push('нужен свежий ' + x.policy.compatibilityEvidence + ' (его monetarySourceHashes проверяет только qualify и check:rtp --full): порядок в references/math.md, раздел «GIRLHUB»; сборка и тест совместимости ещё около 15 минут');
  if (x.policy.kind === 'sampled-slots' && !extractDir) out.push('выборки брать из evidence.samples прежнего доказательства: запусти скрипт с --extract-samples artifacts/work/<задача>/samples');
  return out;
};

if (args.includes('--json')) {
  console.log(JSON.stringify({ stale: stale.map(({ proof, policy, ...x }) => ({ ...x, proof: policy.proof, command: command(x) })), legacy }, null, 2));
  process.exit(0);
}
const total = stale.reduce((s, x) => s + (x.minutes ?? 1.5), 0);
console.log(`Проверено доказательств: ${checked.length}, устарело: ${stale.length}` + (stale.length ? `; чистое время qualify этих доказательств в прошлый раз ${Math.round(total)} мин, по часам с подготовкой выходит в полтора-два раза больше (10.12 пересчёт 36 доказательств шёл 69 минут)` : ''));
const uncovered = legacy.filter(l => !l.covering.length);
if (uncovered.length) {
  console.log('\nИзменены замороженные исходники rtp-legacy-baseline.json без профиля квалификации (check:rtp упадёт; базу не расширять, нужен профиль):');
  for (const l of uncovered) console.log('  ' + l.file);
}
const print = (title, list) => {
  if (!list.length) return;
  console.log('\n' + title);
  for (const x of list) {
    console.log(`  ${command(x)}`);
    console.log(`      ${x.id}${x.kind === 'rules' ? ' правила ' + x.rules : ''}: ${x.reasons.join('; ')}` + (x.minutes ? `; прошлый раз ${x.minutes.toFixed(1)} мин` : ''));
    if (x.changed.length) console.log('      файлы: ' + x.changed.slice(0, 6).join(', ') + (x.changed.length > 6 ? ` и ещё ${x.changed.length - 6}` : ''));
    for (const n of notes(x)) console.log('      ! ' + n);
  }
};
print('Шаг 1. Доказательства правил (на них опираются политики ставок):', rulesStep);
print('Шаг 2. Политики ставок:', stakeStep);
if (stale.length) console.log('\nШаг 3. npm run check:rtp && npm run test:rtp-gate\nПо одному запуску за раз, без параллельной нагрузки. Доказательства и хеши руками не править.');
