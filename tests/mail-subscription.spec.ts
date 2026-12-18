import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const proof = 'artifacts/work/mail-subscription';
const password = 'EntryLocal2026!';
type Letter = { to: string; subject: string; text: string };
async function letters(to: string): Promise<Letter[]> {
  const text = await readFile(proof + '/outbox.jsonl', 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as Letter).filter(letter => letter.to === to);
}
const link = (letter: Letter, name: string) => new RegExp(`\\S+/mail\\.html#${name}=[a-f0-9]{64}`).exec(letter.text)![0];
const address = () => `mail-${crypto.randomUUID()}@example.test`;
const state = async (page: Page) => (await (await page.request.get('/api/mail/subscription')).json()).state;
async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.locator('#email').fill(email); await page.locator('#password').fill(password);
  await page.locator('#login-button').click();
}
const entered = (page: Page) => expect(page.locator('.entry-page')).toHaveCount(0, { timeout: 40000 });

test('a new player agrees at sign-up, confirms from the letter, sees it in settings and unsubscribes', async ({ page, browser }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const email = address();
  await signIn(page, email);
  const choice = page.locator('#entry-letters');
  await expect(choice).toBeVisible(); await expect(choice).not.toBeChecked();
  await page.screenshot({ path: proof + '/age-desktop.png' });
  await choice.check();
  await page.locator('#entry-adult-yes').click();
  await expect(page.locator('#join-title')).toHaveText('Проверь почту');
  await page.screenshot({ path: proof + '/check-mail-desktop.png' });
  expect(await letters(email)).toHaveLength(1);

  // The letter is opened on another device, without a session.
  const other = await browser.newContext({ viewport: { width: 390, height: 844 } }), mail = await other.newPage();
  await mail.goto(link((await letters(email))[0], 'confirm'));
  await expect(mail.locator('#mail-action')).toBeVisible();
  expect(mail.url()).not.toContain('confirm=');
  expect(await state(page)).toBe('pending');
  await mail.screenshot({ path: proof + '/confirm-phone.png' });
  await mail.locator('#mail-action').click();
  await expect(mail.locator('#mail-text')).toHaveText('Почта подтверждена. Спасибо!');
  expect(await state(page)).toBe('confirmed');

  await page.locator('#entry-letters-done').click(); await entered(page);
  await page.getByRole('button', { name: 'Профиль и настройки' }).click({ timeout: 40000 });
  await page.locator('#player-settings-button').click();
  await expect(page.locator('#mail-consent')).toBeChecked();
  await expect(page.locator('.mail-settings-status')).toHaveText('Подписка включена.');
  await page.locator('.mail-settings').scrollIntoViewIfNeeded();
  await page.screenshot({ path: proof + '/settings-desktop.png' });
  await page.locator('#mail-consent').uncheck();
  await expect(page.locator('.mail-settings-status')).toHaveText('Письма отключены.');
  expect(await state(page)).toBe('unsubscribed');
  await mail.goto('/mail.html');
  await expect(mail.locator('#mail-action')).toHaveCount(0);
  await other.close();
  expect(errors).toEqual([]);
});

test('an existing player is asked once; a refusal is kept and sends nothing', async ({ page }) => {
  const email = address();
  await page.request.post('/api/auth/login', { data: { email, password } });
  await page.request.post('/api/auth/adult', { data: { confirm: true } });
  await page.goto('/');
  await page.locator('#entry-continue').click();
  await expect(page.locator('#join-title')).toHaveText('Присылать тебе письма?');
  await page.screenshot({ path: proof + '/ask-desktop.png' });
  await page.locator('#entry-letters-no').click(); await entered(page);
  expect(await state(page)).toBe('declined'); expect(await letters(email)).toHaveLength(0);
  await page.goto('/');
  await page.locator('#entry-continue').click(); await entered(page);
});

test('an unticked box opens the game without a letter, and a broken mail route does not stop the player', async ({ page }) => {
  const email = address();
  await signIn(page, email);
  await page.locator('#entry-adult-yes').click(); await entered(page);
  expect(await state(page)).toBe('declined'); expect(await letters(email)).toHaveLength(0);
  await page.request.post('/api/auth/logout', { data: {} });
  await page.route('**/api/mail/**', route => route.abort());
  await signIn(page, address());
  await expect(page.locator('#entry-adult-yes')).toBeVisible(); await expect(page.locator('#entry-letters')).toHaveCount(0);
  await page.locator('#entry-adult-yes').click(); await entered(page);
});

for (const [name, width, height] of [['phone', 390, 844], ['small-phone', 320, 568], ['landscape', 844, 390]] as const)
  test(`the age step with the letters choice fits ${name}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/?lang=en');
    await page.locator('#email').fill(address()); await page.locator('#password').fill(password); await page.locator('#login-button').click();
    await expect(page.locator('#entry-letters')).toBeVisible();
    await page.locator('#entry-letters').scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await expect(page.locator('.entry-letters')).not.toContainText(/[А-Яа-я]/);
    await page.screenshot({ path: `${proof}/age-${name}.png`, fullPage: true });
  });

test('the rules page is a marked draft until the owner fills it in', async ({ page }) => {
  await page.goto('/legal.html');
  await expect(page.locator('.page-draft')).toBeVisible();
  await page.screenshot({ path: proof + '/legal.png', fullPage: true });
  await page.goto('/'); await expect(page.locator('.entry-footer')).toHaveCount(0);
});
