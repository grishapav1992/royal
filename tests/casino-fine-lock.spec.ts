import { test, expect, type Page } from '@playwright/test';
import { selectEntryMode } from './entry-mode';

async function register(page: Page) {
  const login = await page.request.post('/api/auth/login', { data: { email: `casino-fine-${crypto.randomUUID()}@example.test`, password: 'Royal-test-123!' } });
  expect(login.ok()).toBe(true);
  expect((await page.request.post('/api/auth/character', { data: { skin: 4, name: 'Тест штрафа' } })).ok()).toBe(true);
}

test('an active club fine closes the casino view until the player returns to the club', async ({ page }) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await register(page);
  await page.goto('/?mode=casino&lang=ru');
  await selectEntryMode(page, 'casino');
  const lock = page.locator('.casino-fine-lock');
  await expect(page.locator('#casino-catalog')).toBeVisible();
  await expect(lock).toBeHidden();

  const chatToggle = page.locator('.casino-chat-toggle');
  if (await chatToggle.isVisible()) await chatToggle.click();
  const input = page.locator('#chat-input');
  await expect(input).toBeEnabled({ timeout: 30000 });
  const spam = 'Синтетическое объявление казино';
  for (let count = 0; count < 3; count++) {
    await expect(input).toBeEnabled({ timeout: 30000 });
    await input.fill(spam); await input.press('Enter');
    await page.waitForTimeout(400);
  }

  await expect(lock).toBeVisible({ timeout: 30000 });
  await expect(lock).toContainText('Казино закрыто на время штрафа');
  await expect(lock.locator('.casino-fine-lock-time')).toContainText('До окончания штрафа');
  await expect(page.locator('#casino-catalog')).toBeHidden();
  await expect(page.locator('#mini-dialog')).not.toHaveAttribute('open');

  // The avatar stays in the club while the casino view is shown, so the guard still escorts it to the street.
  await expect.poll(async () => {
    const state = await page.evaluate(() => (window as any).royalDemo?.getState());
    return state?.hall === 'street' && !state.security;
  }, { timeout: 45000 }).toBe(true);
  await expect(lock).toBeVisible();
  await lock.locator('[data-fine-lock="pay"]').click();
  await expect(page.locator('#club-fine-dialog')).toBeVisible();
  await page.locator('#club-fine-close').click();

  await lock.locator('[data-fine-lock="club"]').click();
  await expect.poll(() => page.evaluate(() => (window as any).royalDemo?.getEntryMode()), { timeout: 60000 }).toBe('club');
  await expect(page.locator('.room-panel')).toBeVisible();

  await page.locator('[data-view-mode="casino"]').click();
  await expect.poll(() => page.evaluate(() => (window as any).royalDemo?.getEntryMode()), { timeout: 20000 }).toBe('casino');
  await expect(lock).toBeVisible();
  await expect(page.locator('#casino-catalog')).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(lock.locator('[data-fine-lock="club"]')).toBeInViewport();
  expect(errors).toEqual([]);
});
