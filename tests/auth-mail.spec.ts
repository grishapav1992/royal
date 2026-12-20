import { test, expect, type Page } from '@playwright/test';

const password = 'Test-Only-42!', replacement = 'New-Test-43!';
async function finish(page: Page, email: string, value: string) {
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(value);
  await page.locator('#repeat').fill(value);
  await page.locator('form button').click();
}
for (const [width, height] of [[1440, 900], [375, 812], [844, 390]]) {
  test('verify and reset by link at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const email = crypto.randomUUID() + '@example.test';
    const letter = async () => (await page.request.get('/api/test-message/' + email)).json();
    const account = async () => (await (await page.request.get('/api/auth/me')).json()).account;
    const open = async (target: string) => {
      const url = new URL(target);
      expect(url.origin).toBe('https://royal-park.top');
      await page.goto(url.pathname + url.hash);
      await expect(page.locator('.account-link')).toBeVisible();
      expect(new URL(page.url()).hash).toBe('');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    };
    await page.goto('/');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(password);
    await page.locator('#login-button').click();
    await expect(page.locator('#join-error')).toContainText('Проверь почту');
    const signup = (await letter()).verificationUrl;
    await open(signup);
    expect(await account()).toBeNull();
    await finish(page, email, password);
    await expect(page.locator('[role=status]')).toContainText('Аккаунт создан');
    expect((await account()).email).toBe(email);
    await page.goto('/');
    await page.locator('#entry-continue').click();
    await expect(page.locator('#entry-adult-yes')).toBeVisible();
    await page.request.post('/api/auth/logout', { data: {} });
    await page.goto('/');
    await page.locator('#email').fill(email);
    await page.locator('.login-recovery-link').click();
    await expect(page.locator('#recovery-address')).toContainText('10 минут');
    await expect(page.locator('#recovery-code')).toBeHidden();
    await expect(page.locator('#recovery-send')).toBeDisabled();
    const reset = (await letter()).passwordResetUrl;
    await open(reset);
    await finish(page, email, replacement);
    await expect(page.locator('[role=status]')).toContainText('Пароль изменён');
    await open(reset);
    await finish(page, email, password);
    await expect(page.locator('[role=alert]')).toContainText('недействительна');
    const result = await page.request.post('/api/auth/login', { data: { email, password: replacement } });
    expect(result.status()).toBe(200);
  });
}
