import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { HEATWAVE_EN } from '../games/heatwave/en.ts';

const cyrillic = /[А-Яа-яЁё]/;
const placeholders = text => [...text.matchAll(/\{(\d+)\}/g)].map(m => m[1]).sort().join(',');

test('HEATWAVE: every Russian string of the module has an English translation', async () => {
  const missing = [];
  for (const file of ['games/heatwave/HeatwaveGame.tsx', 'games/heatwave/story.ts']) {
    const source = (await readFile(file, 'utf8')).split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
    for (const [, literal] of source.matchAll(/'([^'\n]*)'/g)) if (cyrillic.test(literal) && !Object.hasOwn(HEATWAVE_EN, literal)) missing.push(literal);
    for (const [, template] of source.matchAll(/tr`([^`]*)`/g)) {
      let index = 0;
      const key = template.replace(/\$\{[^}]*\}/g, () => `{${index++}}`);
      if (!Object.hasOwn(HEATWAVE_EN, key)) missing.push(key);
    }
  }
  assert.deepEqual(missing, []);
});

test('HEATWAVE: translations keep their placeholders and contain no Russian text or em dash', () => {
  for (const [key, value] of Object.entries(HEATWAVE_EN)) {
    assert.equal(placeholders(value), placeholders(key), key);
    assert.equal(cyrillic.test(value), false, key);
    assert.equal(value.includes('—'), false, key);
  }
});
