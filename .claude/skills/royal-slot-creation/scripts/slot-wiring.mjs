#!/usr/bin/env node
// Read-only checklist: which pieces of a new slot exist and where it is wired in.
// Follows the layout of the newest slots (thunder-hall, mira-bar, heatwave).
//
//   node .claude/skills/royal-slot-creation/scripts/slot-wiring.mjs --slug thunder-hall [--id studio-thunder-hall]
//
// Exit code 0 always: this is a map of the work, not a gate. "НЕТ" marks a missing piece,
// "?" marks something to look at by hand.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const slug = option('--slug');
if (!slug || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) { console.error('Usage: slot-wiring.mjs --slug <kebab-slug> [--id <gameId>]'); process.exit(2); }
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
process.chdir(root);

const stem = slug.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());           // thunder-hall -> thunderHall
const flat = s => s.toLowerCase().replace(/[-_]/g, '');
const has = file => existsSync(resolve(root, file));
const read = file => has(file) ? readFileSync(resolve(root, file), 'utf8') : '';
const modulePackage = (() => { try { return JSON.parse(read(`games/${slug}/package.json`)); } catch { return undefined; } })();
const id = option('--id') ?? modulePackage?.gameId ?? `studio-${slug}`;
const math = read(`src/shared/${stem}Math.ts`);
const constant = math.match(new RegExp(`export const (\\w+)\\s*=\\s*'${id}'`))?.[1];
// A file "mentions" the game by id, by its constant or by importing the game's shared files.
// Only exact names count, so a short slug like "dragon" does not match dragonPath.
const stemImport = new RegExp(`/${stem}(Math|Round|Transport|Calibration|Lines)?['".]`);   // import path of a game file
// The module identity constant in GameModuleCatalog.ts (THUNDER_HALL for THUNDER_GAME) is how the host catalogue refers to it.
const moduleConstant = constant ? read('src/modules/GameModuleCatalog.ts').match(new RegExp(`export const (\\w+)\\s*=\\s*\\{\\s*gameId:\\s*${constant}\\b`))?.[1] : undefined;
const named = name => name && new RegExp(`\\b${name}\\b`);
const mentions = file => { const t = read(file); return t.includes(`'${id}'`) || [named(constant), named(moduleConstant), stemImport].some(re => re && re.test(t)); };

const rows = [];
const row = (layer, ok, what, hint = '') => rows.push({ layer, mark: ok === true ? 'есть' : ok === false ? 'НЕТ' : '?', what, hint });
const file = (layer, path, hint) => row(layer, has(path), path, hint);
const wired = (layer, path, hint) => row(layer, has(path) && mentions(path), (has(path) ? 'игра подключена: ' : 'нет файла: ') + path, hint);

// 1. Mathematics
file('математика', `src/shared/${stem}Math.ts`, 'правила без импортов, константа id и RULES_VERSION');
row('математика', Boolean(constant), `константа id в ${stem}Math.ts`, constant ? constant : `export const <NAME>_GAME = '${id}' as const`);
file('математика', `docs/game-math/${slug}.md`, 'метод, RTP по режимам, предел выигрыша, что точное, что оценка');
row('математика', has(`scripts/game-math/${slug}-model.mjs`) && has(`scripts/game-math/${slug}-sim.mjs`), `scripts/game-math/${slug}-model.mjs и -sim.mjs`, 'модель и независимая проверка со своими seed');
file('математика', `server-tests/${slug}-math.test.mjs`);

// 2. Round, server, wallet wiring
file('раунд и сервер', `src/shared/${stem}Round.ts`, 'запись раунда, replay, цена режима, AwardParts, заголовок клиента');
file('раунд и сервер', `src/shared/${stem}Transport.ts`, 'проверка ответа сервера и базовой сессии');
file('раунд и сервер', `server/games/${stem}.ts`, 'обёртка с node:crypto randomInt');
wired('раунд и сервер', 'server/demoExpansion.ts', 'EXPANSION_MAX, ворота заголовка 409, stakePolicyVersion, цена, apply');
wired('раунд и сервер', 'server/demoWalletRoutes.ts', 'заголовок в GET и POST, по одному булеву параметру');
wired('раунд и сервер', 'src/shared/casinoExpansion.ts', 'EXPANSION_GAMES, settings, ExpansionView, проверка действий');
wired('раунд и сервер', 'src/shared/gameStakes.ts', 'royalCasinoGames');
wired('раунд и сервер', 'src/shared/roundPrecision.ts', 'ветка expansionExactAward');
wired('раунд и сервер', 'src/wallet/ExpansionClient.ts', 'поле правил, заголовок в refresh() и send(), проверки ответа');
wired('раунд и сервер', 'src/modules/GameModuleCatalog.ts', 'идентичность модуля и GAME_MODULES');
const catalog = read('src/shared/arcadeCatalog.ts');
const hidden = (catalog.match(/isUnpublishedArcadeGame\s*=[^;]*;/)?.[0] ?? '');
const isHidden = hidden.includes(`'${id}'`) || (constant && hidden.includes(constant));
const listed = (catalog.match(/ROYAL_PLATFORM_GAMES[^;]*;/)?.[0] ?? '');
const isListed = listed.includes(`'${id}'`) || (constant && listed.includes(constant));
row('раунд и сервер', isHidden || isListed, 'скрыта до открытия (isUnpublishedArcadeGame) или открыта', isHidden ? 'скрыта: 410 до списания' : isListed ? 'открыта' : 'не скрыта и не открыта: денежный маршрут примет старт');
const expansionMax = read('server/demoExpansion.ts').match(/EXPANSION_MAX[^\n]*/)?.[0] ?? '';
row('раунд и сервер', Boolean(constant && expansionMax.includes(constant)), 'резерв в EXPANSION_MAX');

// 3. RTP and stakes
const registry = JSON.parse(read('scripts/game-math/rtp-policy.json') || '{}');
const profile = registry.profiles?.[id], stake = registry.stakePolicies?.[id];
row('RTP и ставки', Boolean(profile), `rtp-policy.json profiles["${id}"]`);
row('RTP и ставки', Boolean(stake), `rtp-policy.json stakePolicies["${id}"]`);
if (stake) {
  row('RTP и ставки', stake.ordinaryStakeBasis === 'total-round', 'ordinaryStakeBasis = total-round', 'ставка оплачивает весь раунд со всеми линиями');
  row('RTP и ставки', stake.manualStakeRange?.minimumCents === 10 && stake.manualStakeRange?.maximumCents === 10000 && stake.manualStakeRange?.stepCents === 1, 'manualStakeRange 10..10000 шаг 1');
  row('RTP и ставки', JSON.stringify(stake.stakes) === JSON.stringify([10, 20, 50, 100, 200, 500, 1000, 2000, 5000]), 'stakes = девять общих сумм');
  row('RTP и ставки', new Set([...(stake.seeds ?? []), ...(stake.calibrationSeeds ?? [])]).size === 4, 'два seed квалификации и два seed подбора, все разные');
  row('RTP и ставки', has(stake.proof ?? '-'), `доказательство ${stake.proof ?? '(не указано)'}`, `npm run qualify:rtp -- --game ${id} --stake-policy --write-proof`);
  if (profile) row('RTP и ставки', JSON.stringify(profile) === JSON.stringify(stake) ? true : undefined, 'profiles и stakePolicies совпадают', 'у новых слотов одна запись и одно доказательство');
  if ((stake.choices ?? []).length > 1) row('RTP и ставки', read('scripts/game-math/manual-stake-case.mjs').includes(`'${id}'`) ? true : undefined, 'manual-stake-case.mjs', `режимов ${stake.choices.length}: нужно, если у режима своя цена`);
}
row('RTP и ставки', read('scripts/qualify-game-rtp.mjs').includes(`'${id}'`), 'scripts/qualify-game-rtp.mjs список added');
wired('RTP и ставки', 'scripts/game-math/rtp-stakes.mjs', 'ветка kind: models, validateStakeProof, qualifyStakes');
wired('RTP и ставки', 'scripts/game-math/stake-runtime.mjs', 'runtimeRound');
wired('RTP и ставки', 'scripts/game-math/stakes-wallet.ts', 'qualifyStakeWallet');

// 4. Client module
const dir = `games/${slug}`, moduleFiles = has(dir) ? readdirSync(resolve(root, dir), { recursive: true }).map(String).filter(f => !f.includes('node_modules')) : [];
const grep = re => moduleFiles.filter(f => /\.(ts|tsx|css|md)$/.test(f) && re.test(read(join(dir, f))));
row('модуль', Boolean(modulePackage), `${dir}/package.json`, modulePackage ? `gameId ${modulePackage.gameId}, версия ${modulePackage.version}` : 'gameId, версии, entry, assetRoots, скрипт сборки');
if (modulePackage) row('модуль', modulePackage.gameId === id, 'gameId пакета совпадает с id');
for (const f of ['tsconfig.json', 'entry.ts', 'wallet-binding.ts', 'story.ts', 'en.ts', 'README.md']) file('модуль', `${dir}/${f}`);
const loader = grep(/\.decode\(/).filter(f => /progress/i.test(read(join(dir, f))));
row('модуль', loader.length > 0, 'экран загрузки (decode картинок + полоса)', loader.join(', ') || 'образцы games/dracona/loader.ts, games/wild-nudge/StarSpinLoader.ts');
row('модуль', Array.isArray(modulePackage?.preload) ? modulePackage.preload.length <= 16 : undefined, 'preload в package.json', Array.isArray(modulePackage?.preload) ? `${modulePackage.preload.length} файлов (не больше 16)` : 'необязателен, первые картинки окна');
row('модуль', grep(/событ/i).some(f => f.endsWith('README.md')), 'карточка событий в README', 'docs/game-feedback.md');
row('модуль', grep(/gameAudio|GameAudio/).length > 0, 'звук через host.gameAudio');
row('модуль', grep(/prefers-reduced-motion|reducedMotion/).length > 0, 'уменьшенное движение');
row('модуль', grep(/manualStake|syncStakeSelect|SlotStakeControls/).length > 0, 'ручной ввод ставки и быстрые суммы');
row('модуль', grep(/Autoplay|AUTO_SPIN/).length > 0, 'автоигра 10/25/50/100', 'src/ui/slotKit/SlotAutoplay.ts, как в mira-bar');
row('модуль', grep(/setSpeed|['"]fast['"]|\.fast\b|Быстро/).length > 0, 'скорость «Обычно / Быстро»');
row('модуль', grep(/precisionBaseSession/).length > 0 ? true : undefined, 'сверка с precisionBaseSession в wallet-binding', 'для раунда целиком при старте, иначе цент доплаты блокирует игру');
file('модуль', `public/assets/${slug}`, 'картинки webp');

// 5. Tests and stands
file('проверки', `tests/fixtures/${slug}-preview.html`, 'стенд модуля с настоящими правилами и чатом');
file('проверки', `server-tests/${slug}-round.test.mjs`);
file('проверки', `server-tests/${slug}-wallet.test.ts`);
file('проверки', `server-tests/${slug}-client.test.mjs`);
const scripts = (() => { try { return JSON.parse(read('package.json')).scripts ?? {}; } catch { return {}; } })();
for (const s of ['math', 'wallet', 'client']) row('проверки', Boolean(scripts[`test:${slug}-${s}`]), `скрипт npm test:${slug}-${s}`);
row('проверки', read('server-tests/game-stakes-http.test.ts').includes(`'${id}'`), 'server-tests/game-stakes-http.test.ts');
row('проверки', read('tests/layout-sweep.spec.ts').includes(`'${id}'`), 'tests/layout-sweep.spec.ts селектор поля');

// 6. Opening (only after the owner's decision)
row('открытие', isListed && !isHidden ? true : undefined, 'игра открыта игрокам', isListed && !isHidden ? '' : 'после решения владельца');
wired('открытие', 'src/ui/RoyalPlatformCatalog.ts', 'карточка, подпись, место в featured()');
wired('открытие', 'src/ui/GameChat.ts', 'virtualStakes');
wired('открытие', 'server-tests/royal-platform.test.ts');

let layer = '';
for (const r of rows) {
  if (r.layer !== layer) { layer = r.layer; console.log(`\n${layer}`); }
  console.log(`  ${r.mark.padEnd(4)} ${r.what}${r.hint ? '  (' + r.hint + ')' : ''}`);
}
const missing = rows.filter(r => r.mark === 'НЕТ' && r.layer !== 'открытие').length;
console.log(`\n${id} (${slug}, константа ${constant ?? 'не найдена'}): не хватает ${missing}`);
