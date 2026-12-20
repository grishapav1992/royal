import { expect, test } from '@playwright/test';

for (const lang of ['ru', 'en'] as const) {
  const en = lang === 'en';
  test(`no notices or guide links on the ${lang} registration page`, async ({ page }) => {
    await page.setViewportSize({ width: en ? 1280 : 320, height: 800 });
    await page.route('**/api/auth/me', route => route.fulfill({ status: 401, json: {} }));
    await page.goto('/?lang=' + lang);
    await expect(page.locator('#login-form')).toBeVisible();
    await expect(page.locator('.site-notices, .entry-footer, a[href*="legal.html"]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test(`all sections and browser navigation work in ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width: en ? 360 : 1280, height: 800 });
    await page.goto('/legal.html?lang=' + lang + '#unknown');
    const active = page.locator('nav [aria-current]');
    await expect(active).toHaveAttribute('href', '#terms');
    const ids = ['terms', 'payments', 'bonuses', 'verification', 'responsible', 'privacy', 'cookies', 'complaints', 'licence'];
    for (const id of ids) {
      const link = page.locator(`nav a[href="#${id}"]`);
      await link.click();
      await expect(active).toHaveAttribute('href', '#' + id);
      await expect(page.locator('h1')).toHaveText(await link.innerText());
      const content = page.locator('#guide-content');
      await expect(content.locator('p').first()).toBeVisible();
      await expect(content).not.toContainText(/заполнит владелец|undefined|certified by|имеет лицензию/);
      await expect(content.locator('a[href="mailto:"]')).toHaveCount(0);
      if (en) await expect(page.locator('#legal-app .page-card')).not.toContainText(/[а-яё]/i);
      if (id === 'licence') {
        await expect(content).not.toContainText(/оформляет лицензию|пока не выдана|process of obtaining|not yet been issued/);
        await expect(content.locator('a')).toHaveAttribute('href', /^https:\/\/anjouangaming\.com\/license-register\//);
      }
      if (id === 'responsible') {
        await expect(content.locator('a[href="https://gamblingtherapy.org/"]')).toBeVisible();
        await expect(content.locator('a[href="https://betblocker.org/"]')).toBeVisible();
      }
      if (id === 'payments') await expect(content).toContainText(en ? 'currently unavailable' : 'пока недоступен');
      for (const href of await content.locator('a[href^="#"]').evaluateAll(links => links.map(a => a.getAttribute('href')!))) {
        expect(ids).toContain(href.slice(1));
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.goBack();
    await expect(active).toHaveAttribute('href', '#complaints');
    await page.getByRole('combobox').selectOption(en ? 'ru' : 'en');
    await expect(page.locator('html')).toHaveAttribute('lang', en ? 'ru' : 'en');
    await expect(active).toHaveAttribute('href', '#complaints');
  });
}
