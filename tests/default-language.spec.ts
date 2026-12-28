import { test, expect, type Page } from '@playwright/test';

const KEY = 'royal-language-choice', RUSSIAN = /[А-Яа-яЁё]/;
const saved = (page: Page) => page.evaluate(key => localStorage.getItem(key), KEY);
/** The switcher names Russian in Russian; everything else on the page belongs to the chosen language. */
const texts = (page: Page) => page.evaluate(() => {
  const copy = document.body.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.language-switcher, script, style').forEach(node => node.remove());
  return copy.textContent!;
});

test('a new visitor gets English, and only a choice is remembered', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.entry-page')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('Royal • Arcade Club');
  expect(await texts(page)).not.toMatch(RUSSIAN);
  expect(await saved(page)).toBeNull();

  await page.locator('.language-switcher select').selectOption('ru');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  expect(await saved(page)).toBe('ru');

  await page.locator('.language-switcher select').selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('a visitor whose browser kept the former default gets English', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('royal-language', 'ru'));
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('a link to the Russian site is remembered', async ({ page }) => {
  await page.goto('/?lang=ru');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
});

test('the rules and the letters pages open in English', async ({ page }) => {
  for (const path of ['/legal.html', '/mail.html']) {
    await page.goto(path);
    await expect(page.locator('h1')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    expect(await texts(page), path).not.toMatch(RUSSIAN);
  }
});

test('the cabinet stays Russian and does not change the language of the site', async ({ page }) => {
  for (const path of ['/admin.html', '/admin.html?lang=en']) {
    await page.goto(path);
    await expect(page.locator('h1').first()).toHaveText(RUSSIAN);
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
    await expect(page).toHaveTitle(/Рояль$/);
    expect(await saved(page)).toBeNull();
  }
});
