import { test, expect, type Page } from '@playwright/test';

const opened = async (page: Page) => {
  await page.waitForFunction(() => (window as any).royalDemo?.isWorldLoaded?.(), null, { timeout: 30_000 });
  await expect(page.locator('#loading')).toHaveCount(0);
};
const watch = (page: Page) => { const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); return errors; };
const FILE = '**/royal-bar/v3/mira-walk-24.webp';

test('a dead connection is reported and «Повторить» opens the club', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = watch(page);
  let asked = 0, dead = true;
  await page.route(FILE, route => { asked++; return dead ? undefined : route.continue(); });
  await page.goto('/?offline=1&mode=club');
  await expect(page.locator('#loading')).toContainText(/Открываем клуб: \d+%/);
  await expect(page.locator('#loading')).toContainText('Связь прерывается', { timeout: 20_000 });
  const retry = page.locator('#loading').getByRole('button', { name: 'Повторить', exact: true });
  await expect(retry).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#loading')).toContainText('связь обрывается');
  expect(asked, 'a silent file is requested again once').toBe(2);
  dead = false;
  await retry.click();
  await opened(page);
  await expect(page.locator('#game canvas')).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).royalDemo.getState().mira.artVersion)).toBe(4);
  expect(errors).toEqual([]);
});

test('a file the server does not have leaves the club open', async ({ page }) => {
  const errors = watch(page);
  await page.route('**/assets/jackie-chan/cover.webp', route => route.fulfill({ status: 404, body: '' }));
  await page.goto('/?offline=1&mode=club');
  await opened(page);
  expect(errors).toEqual([]);
});

test('lost graphics are explained, and the club comes back or can be restarted', async ({ page }) => {
  const errors = watch(page);
  await page.goto('/?offline=1&mode=club');
  await opened(page);
  const context = (action: 'loseContext' | 'restoreContext') => page.evaluate(action => {
    const gl = document.querySelector<HTMLCanvasElement>('#game canvas')!.getContext('webgl')!;
    ((window as any).__graphics ??= gl.getExtension('WEBGL_lose_context'))[action]();
  }, action);
  const notice = page.locator('#graphics-lost');
  await context('loseContext');
  await expect(notice).toContainText('Графика пропала');
  await context('restoreContext');
  await expect(notice).toHaveCount(0);
  await page.waitForTimeout(500);
  await context('loseContext');
  const restart = notice.getByRole('button', { name: 'Перезапустить клуб', exact: true });
  await expect(restart).toBeVisible({ timeout: 10_000 });
  await Promise.all([page.waitForEvent('load'), restart.click()]);
  await opened(page);
  expect(errors).toEqual([]);
});
