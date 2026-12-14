import { expect, type Page } from '@playwright/test';

export async function login(page: Page) {
  await page.goto('/');
  await page.getByLabel('Почта', { exact: true }).fill(`cashier-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Пароль', { exact: true }).fill('Cashier-test-password-42!');
  await page.getByRole('button', { name: 'Войти и открыть игры', exact: true }).click();
  // Only a freshly registered synthetic adult account on the local fixture.
  await page.getByRole('button', { name: 'Да, мне есть 18', exact: true }).click();
  await expect(page.locator('#crypto-wallet-button')).toBeAttached({ timeout: 20000 });
}
