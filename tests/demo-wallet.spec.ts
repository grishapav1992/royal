import { revealHeaderItem } from './entry-mode';
import { test, expect } from '@playwright/test';
import { login } from './cashier-login';

for (const width of [1440, 390]) test('virtual EUR wallet cannot issue a test deposit at ' + width, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await login(page);
  await revealHeaderItem(page, '#wallet-button'); await page.locator('#wallet-button').click();
  await expect(page.locator('#wallet-title')).toHaveText('Тестовый баланс');
  await expect(page.locator('#wallet-dialog')).toContainText('EUR · Демо');
  await expect(page.locator('#wallet-dialog')).not.toContainText(/Sandbox|NOWPayments|USDT/);
  await expect(page.locator('#wallet-deposit, #wallet-amount, #nowpayments-sandbox, #sandbox-deposit')).toHaveCount(0);
  await expect(page.locator('#wallet-dialog [data-promo-field]')).toBeVisible();
  expect(await page.locator('#wallet-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test('the public wallet refuses new direct top-ups without changing the balance', async ({ page, request }) => {
  expect((await request.get('/api/demo-wallet')).status()).toBe(401);
  await login(page);
  const outcome = await page.evaluate(async () => {
    const { account } = await (await fetch('/api/auth/me')).json();
    const headers = { 'Content-Type': 'application/json', 'X-Royal-Account-Id': account.id };
    const before = await (await fetch('/api/demo-wallet', { headers })).json();
    const response = await fetch('/api/demo-wallet/operations', { method: 'POST', headers,
      body: JSON.stringify({ id: crypto.randomUUID(), kind: 'deposit', amount: 1000 }) });
    const sandbox = await fetch('/api/nowpayments-sandbox/deposits', { method: 'POST', headers, body: '{}' });
    const after = await (await fetch('/api/demo-wallet', { headers })).json();
    return { before, after, sandbox: sandbox.status, status: response.status };
  });
  expect(outcome.sandbox).toBe(410);
  expect(outcome.status).toBe(410); expect(outcome.after).toEqual(outcome.before);
});
