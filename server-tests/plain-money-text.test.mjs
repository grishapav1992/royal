import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { tsImport } from 'tsx/esm/api';

// Players learn once, beside the balance and in the wallet, that the play balance cannot be withdrawn.
// Games and shared windows must not repeat it with demo, test or virtual labels, in either language.
const root = resolve(import.meta.dirname, '..');
const russian = /демо(?!н)|тестов|тест\.|виртуальн|реальн\S* ден/i;
const englishWords = /\b(?:demo\w*|test|virtual|sandbox|(?:real|play) money)\b/i;
const markup = /[{};=]|^[#./]?[\w./-]+$/;
const labelled = text => russian.test(text) || englishWords.test(text) && !markup.test(text);

// Not open to players: the unpublished totalizator and views of retired games, the provider catalogue and Nile.
// NowPaymentsSandboxUI and the Trybit test invoice must say that no money moves.
const exempt = new Set([
  'games/flag-tote/FlagToteUI.ts',
  ...['CascadeSlotUI', 'ClusterSlotUI', 'CollectSlotUI', 'DiceSlotUI', 'ElementSlotUI', 'HoldSlotUI', 'JourneySlotUI', 'LimboSlotUI', 'NeonSlotUI',
    'PlinkoSlotUI', 'StudioSlotUI', 'TargetPlinkoUI', 'ThemedGames', 'WaysSlotUI', 'WheelSpinUI', 'WheelTrailSlotUI',
    'CasinoApiProUI', 'DemoPreview', 'DemoSlot', 'NowPaymentsSandboxUI'].map(name => `src/ui/${name}.ts`),
]);
const allowed = new Set([
  'Тестовый платёж, без зачисления', 'Тестовый платёж Trybit, на баланс он не зачисляется.',
  'Не удалось подключиться к тестовым играм.', 'LUELON PLAY / ДЕМО', 'ДЕМО',
  // The cashier on the test network (docs/crypto-gateway.md, «Тестовая сеть на сервере»): real coins sent to its address are lost, so it says so.
  'cashier-warn cashier-test', 'Тестовая сеть.', 'Выводятся тестовые монеты, они ничего не стоят.',
]);

async function sources(directory) {
  const files = [];
  for (const item of await readdir(resolve(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${item.name}`;
    if (item.isDirectory()) { if (!['node_modules', 'dist', 'assets'].includes(item.name)) files.push(...await sources(path)); }
    else if (/\.tsx?$/.test(item.name) && !/\.d\.ts$/.test(item.name) && !/ \d+\.tsx?$/.test(item.name)) files.push(path);
  }
  return files;
}

function texts(name, source) {
  const found = [], file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = node => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isJsxText(node))
      for (const part of node.text.split(/[<>\n]/)) if (part.trim()) found.push({ text: part.trim(), line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    ts.forEachChild(node, visit);
  };
  visit(file); return found;
}

test('the scanner notices labels in both languages and ignores technical names', () => {
  const found = texts('x.tsx', "const a=`<p>Игра на демобаланс</p><i id=\"test\">Play with test coins</i>`,b='demo',d='тест. монеты',c=<b>Virtual stakes</b>;").map(item => item.text).filter(labelled);
  assert.deepEqual(found, ['Игра на демобаланс', 'Play with test coins', 'тест. монеты', 'Virtual stakes']);
});

test('games and shared windows carry no demo, test or virtual money labels', async () => {
  const files = [...await sources('games'), ...await sources('src/ui'), 'src/main.ts', 'src/shared/cabinets.ts', 'server/promo/notifier.ts'].filter(name => !exempt.has(name));
  assert(files.length > 150, 'The source scan lost its files');
  const problems = [];
  for (const name of files) for (const { text, line } of texts(name, await readFile(resolve(root, name), 'utf8'))) {
    if (name === 'src/shared/cabinets.ts' && /Luelon|Casino|казино-игр/.test(text)) continue;
    if (labelled(text) && !allowed.has(text)) problems.push(`${relative(root, resolve(root, name))}:${line} ${text.slice(0, 160)}`);
  }
  assert.deepEqual(problems, []);
});

test('server answers and frozen rules reach players without the labels in both languages', async () => {
  const { plainMoney } = await tsImport('../src/i18n/plainMoney.ts', import.meta.url);
  const { english } = await tsImport('../src/i18n/en.ts', import.meta.url);
  const files = ['server/demoCasino.ts', 'server/demoExpansion.ts', 'server/demoFlight.ts', 'server/demoMines.ts', 'server/demoWallet.ts', 'server/demoWalletRoutes.ts',
    'server/games/afterglow.ts', 'server/games/dracona.ts', 'server/games/lastConvoy.ts', 'server/games/nitroRun.ts', 'src/wallet/WalletClient.ts',
    'src/shared/nitroRun.ts', 'src/shared/memeOverload.ts', 'src/shared/afterglow.ts', 'src/shared/dracona.ts'];
  let checked = 0;
  for (const name of files) for (const { text } of texts(name, await readFile(resolve(root, name), 'utf8'))) {
    if (!russian.test(text)) continue;
    checked++;
    const shown = plainMoney(text);
    assert(!russian.test(shown), `${name}: ${shown}`);
    assert(!/ {2}| [.,]/.test(shown), `${name}: ${shown}`);
    if (Object.hasOwn(english, text)) assert(!englishWords.test(english[text]), `${name}: ${english[text]}`);
  }
  assert(checked >= 18, `Only ${checked} stored phrases were checked`);
});
