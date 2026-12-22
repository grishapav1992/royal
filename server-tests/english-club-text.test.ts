import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The language is chosen once, when the dictionary module loads, so an English page has to exist before the import.
Object.assign(globalThis, { window: {}, location: { href: 'http://localhost/?lang=en' }, localStorage: { getItem: () => null } });
const { t } = await import('../src/i18n/index');
const cards = await import('../src/ui/cardDuelEn');
const { moduleText } = await import('../src/ui/moduleText');
const russian = /[А-Яа-яЁё]/;

test('every reply of the duel server and of the cat has English text', () => {
  const left: string[] = [];
  for (const [file, pattern] of [
    ['server/pvp/store.ts', /fail\('([^']+)'/g], ['server/pvp/virtual-wallet.ts', /fail\('([^']+)'/g],
    ['server/pvp/cards.ts', /(?:fail|Error)\('([^']+)'/g], ['server/pvp/tsu-duel.ts', /(?:fail|Error)\('([^']+)'/g],
    ['server/pvp/room.ts', /(?:reject\(|Error\(|:)'([А-ЯЁ][^']+)'/g], ['src/network/PvpClient.ts', /'([А-ЯЁ][^']+)'/g],
    ['src/shared/cat.ts', /return '([^']+)'/g],
  ] as const) {
    const found = [...readFileSync(new URL('../' + file, import.meta.url), 'utf8').matchAll(pattern)].map(match => match[1]!).filter(text => russian.test(text));
    assert.ok(found.length, `${file} has no messages to check, update the pattern`);
    left.push(...found.filter(text => russian.test(t(text))));
  }
  assert.deepEqual(left, []);
});

test('a card table names cards in English and keeps player names as written', () => {
  assert.deepEqual(['В♠', 'Д♥', 'К♦', 'Т♣', '10♠'].map(cards.cardName), ['J♠', 'Q♥', 'K♦', 'A♣', '10♠']);
  assert.equal(cards.tr`Покрой <span>${'8♠'}</span>: старшей ${cards.t('пиковой')}${cards.t(' или козырем')}`, 'Beat <span>8♠</span> with a higher spade or a trump');
  assert.equal(cards.tr`<b>${'Колода'}</b><small>Колода</small>`, '<b>Колода</b><small>Deck</small>');
});

test('module text prefers its own words, then the host dictionary, and never reads slots inside values', () => {
  const { t: own, tr } = moduleText({ 'Готово': 'Ready', 'Победителю {0} из {1}': 'Winner {0} of {1}' });
  assert.equal(own('Готово'), 'Ready');
  assert.equal(own('<b title="Готово">Отмена</b>'), '<b title="Ready">Cancel</b>');
  assert.equal(tr`Победителю ${'{1}'} из ${'Аня'}`, 'Winner {1} of Аня');
});
