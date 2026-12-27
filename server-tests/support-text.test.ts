import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The language is chosen once, when the dictionary module loads, so an English page has to exist before the import.
Object.assign(globalThis, { window: {}, location: { href: 'http://localhost/?lang=en' }, localStorage: { getItem: () => null } });
await import('../src/i18n/supportEn');
const { t: translateText } = await import('../src/i18n/index');
const { SUPPORT_OPERATION_NAMES, SUPPORT_STATUS_NAMES } = await import('../src/shared/support');
const russian = /[А-Яа-яЁё]/;

test('everything a player reads in the support window has English text', () => {
  const source = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  // The part for the operator is read in the cabinet, which is Russian only.
  const routes = source('server/support/routes.ts').split('// ---- The desk ----')[0]!, store = source('server/support/store.ts').split('async list(')[0]!;
  const thrown = [...(routes + store).matchAll(/AuthError\(\d+, *(?:[^'()]*\? *)?'([^']+)'(?: *: *'([^']+)')?/g)].flatMap(match => [match[1]!, match[2] ?? '']);
  const said = [...source('src/ui/SupportChat.ts').matchAll(/(?:\bt|translateText)\('([^']+)'/g)].map(match => match[1]!);
  assert.ok(thrown.length > 5 && said.length > 5, 'no messages to check, update the patterns');
  const left = [...thrown, ...said, ...Object.values(SUPPORT_OPERATION_NAMES), 'Ждёт твоего ответа', ...Object.entries(SUPPORT_STATUS_NAMES).filter(([id]) => id !== 'waiting').map(([, name]) => name)].filter(text => russian.test(text) && russian.test(translateText(text)));
  assert.deepEqual([...new Set(left)], []);
});
