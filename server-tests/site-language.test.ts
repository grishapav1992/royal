import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveLanguage, LANGUAGE_KEY } from '../src/i18n/index';

const site = 'https://royal.example/';

test('the site opens in English until the player chooses Russian', () => {
  assert.equal(resolveLanguage(site), 'en');
  assert.equal(resolveLanguage(site, null), 'en');
  assert.equal(resolveLanguage(site, 'de'), 'en');
  assert.equal(resolveLanguage(site, 'ru'), 'ru');
  assert.equal(resolveLanguage(site + '?lang=en', 'ru'), 'en');
  assert.equal(resolveLanguage(site + '?lang=ru', 'en'), 'ru');
  assert.equal(resolveLanguage(site + '?lang=de', 'ru'), 'ru');
});

test('the value that every visit used to write does not count as a choice', () => {
  assert.notEqual(LANGUAGE_KEY, 'royal-language');
});

test('the pages of the players are marked English and the cabinet stays Russian', async () => {
  for (const page of ['index.html', 'legal.html', 'mail.html']) {
    const html = await readFile(page, 'utf8');
    assert.match(html, /<html lang="en">/, page);
    assert.doesNotMatch(html, /[А-Яа-яЁё]/, page);
  }
  assert.match(await readFile('admin.html', 'utf8'), /<html lang="ru" data-language="ru">/);
});
