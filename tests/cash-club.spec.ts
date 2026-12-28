import { test, expect, type Browser, type BrowserContextOptions, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { selectEntryMode } from './entry-mode';

// Players with the money of the cashier in the real hall (scripts/pvp-local.ts with PVP_CASH=1): a game for money, the gifts, the fine.
const base = 'http://127.0.0.1:5197', shots = 'artifacts/cash-club';
test.beforeAll(() => mkdir(shots, { recursive: true }));

async function player(browser: Browser, name: 'a' | 'b' | 'c', options: BrowserContextOptions = {}) {
  const context = await browser.newContext(options), page = await context.newPage(), errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  expect((await context.request.post(base + '/api/auth/login', { data: { email: `pvp-local-${name}@example.test`, password: 'Test-password-42!' } })).ok()).toBe(true);
  expect((await context.request.post(base + '/api/auth/adult', { data: { confirm: true } })).ok()).toBe(true);
  await page.goto(base + '/?mode=club'); await selectEntryMode(page, 'club');
  await expect(async () => {
    // The place of the last test is held for a while after its window was closed.
    const here = page.getByRole('button', { name: 'Войти здесь' });
    if (await here.isVisible()) await here.click();
    expect(await page.evaluate(() => (window as any).royalDemo?.getNetworkState()?.status)).toBe('connected');
  }).toPass({ timeout: 60000 });
  return { page, context, errors };
}
const shown = (page: Page, text: string) => expect(page.locator('#wallet-button')).toContainText(text, { timeout: 15000 });

test('a game against another player is paid with the money of the cashier', async ({ browser }) => {
  const one = await player(browser, 'a'), two = await player(browser, 'b'), a = one.page, b = two.page;
  try {
    await shown(a, '200 USD'); await shown(b, '200 USD');
    await expect.poll(() => a.evaluate(() => (window as any).royalDemo.getState().remotePositions.length), { timeout: 20000 }).toBe(1);
    await a.keyboard.press('e'); await a.locator('[data-player-game="chess"]').click();
    await a.locator('#player-actions [data-own]').click();
    await a.locator('#player-actions input[name="own"]').fill('60'); await a.locator('#player-actions form button').click();
    await expect(a.locator('#player-actions [data-own-note]')).toHaveText('Нужна сумма от 0,10 до 50 USD с шагом 0,10.');
    await a.screenshot({ path: shots + '/stake-too-large.png' });
    await a.keyboard.press('Escape'); await expect(a.locator('#player-actions')).toBeHidden();
    await a.keyboard.press('e'); await a.locator('[data-player-game="tsu-e-fa"]').click(); await a.locator('[data-player-stake="5000000"]').click();
    await expect(b.locator('#pvp-incoming')).toContainText('Ставка 5 USD, победителю 9,50 USD.');
    await b.locator('#pvp-incoming [data-accept]').click();
    for (const wins of [1, 2]) {
      const sign = (page: Page, choice: string) => page.locator(`.td-choices [data-choice="${choice}"]`);
      await expect(sign(a, 'paper')).toBeEnabled({ timeout: 40000 }); await sign(a, 'paper').click();
      await expect(sign(b, 'rock')).toBeEnabled(); await sign(b, 'rock').click();
      await expect(a.locator('.td-score')).toHaveText(`${wins} : 0`, { timeout: 15000 });
    }
    await expect(a.locator('#pvp-dialog').getByRole('button', { name: 'Ещё раз за' })).toBeVisible({ timeout: 15000 });
    await a.screenshot({ path: shots + '/won.png' }); await b.screenshot({ path: shots + '/lost.png' });
    expect(await a.locator('#pvp-dialog').innerText()).not.toMatch(/USDT|Nile/);
    await shown(a, '204,5'); await shown(b, '195 USD');
  } finally { await one.context.close(); await two.context.close(); }
  expect([...one.errors, ...two.errors]).toEqual([]);
});

for (const [name, who, options] of [['desktop', 'a', {}], ['phone', 'b', { viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true }]] as const) {
  test('the chest, its code and free spins pay to the balance of the cashier, ' + name, async ({ browser }) => {
    const { page, context, errors } = await player(browser, who, options), phone = name === 'phone';
    try {
      await page.waitForFunction(() => (window as any).royalDemo?.isWorldLoaded?.(), undefined, { timeout: 30000 });
      if (phone) { await page.locator('.phone-floor').tap(); await page.locator('.phone-sheet').getByText('К новогодней ёлке').tap(); }
      else await page.locator('#holiday-tree-shortcut').click();
      const chest = page.locator('#holiday-chest');
      // The walk comes first: a key pressed on the way opens whatever stands there.
      const place = () => page.evaluate(() => { const s = (window as any).royalDemo.getState(); return `${s.x} ${s.y}`; });
      const start = await place(); let last = start;
      await expect.poll(async () => { const now = await place(), stands = now === last && now !== start; last = now; return stands; }, { timeout: 25000, intervals: [700] }).toBe(true);
      await expect(async () => {
        if (phone) await page.locator('.phone-action').tap(); else await page.keyboard.press('e');
        await expect(chest).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 25000 });
      await chest.getByRole('button', { name: 'Открыть бесплатно' }).click();
      await expect(chest).toContainText('STAND'); await page.screenshot({ path: `${shots}/${name}-chest.png` });
      await chest.getByRole('button', { name: 'Применить' }).click();
      await expect(chest.getByRole('button', { name: 'Готово' })).toBeVisible(); await page.screenshot({ path: `${shots}/${name}-code.png` });
      await chest.getByRole('button', { name: 'Готово' }).click(); await expect(chest).toBeHidden();

      await page.evaluate(() => document.querySelector<HTMLButtonElement>('#progression-button')!.click());
      const rewards = page.locator('#progression-dialog'); await rewards.locator('[data-progression-tab="rewards"]').click();
      await expect(rewards.locator('[data-progression-grant]')).toHaveCount(3); await page.screenshot({ path: `${shots}/${name}-rewards.png` });
      const pack = (text: string) => rewards.locator('[data-progression-grants] article').filter({ hasText: text });
      const shownNow = async () => Number((await page.locator('#wallet-button').innerText()).replace(/[^\d,]/g, '').replace(',', '.'));
      const before = await shownNow(), small = pack('Промокод STAND');
      await small.locator('[data-progression-game]').selectOption('royal-coins'); await small.locator('[data-progression-grant]').click();
      const result = rewards.locator('[data-progression-result]'); await expect(result).toBeVisible();
      const won = Number((await result.locator('.progression-payout').innerText()).replace(' USD', '').replace(',', '.'));
      await expect(small).toContainText('Осталось: 9 из 10');
      await expect.poll(async () => Math.round(100 * (await shownNow() - before))).toBe(Math.round(100 * won));
      await page.screenshot({ path: `${shots}/${name}-spin.png` });
      // Its largest win does not fit the daily sum of the gifts: nothing is drawn, nothing is lost.
      const large = pack('5 спинов по 5 USD');
      await large.locator('[data-progression-game]').selectOption('royal-coins'); await large.locator('[data-progression-grant]').click();
      await expect(rewards.locator('[data-progression-error]')).toHaveText('Выигрыш такого вращения может быть больше суточного предела подарков клуба. Вращения сохранены, напиши в поддержку.');
      await expect(rewards.locator('[data-progression-error]')).toBeInViewport();
      await expect(large).toContainText('Осталось: 5 из 5'); await page.screenshot({ path: `${shots}/${name}-refused.png` });
      expect(await rewards.innerText()).not.toMatch(/USDT|Nile/);
    } finally { await context.close(); }
    expect(errors).toEqual([]);
  });
}

test('the club fine is paid with the money of the cashier', async ({ browser }) => {
  const { page, context, errors } = await player(browser, 'c');
  try {
    await page.locator('#club-fine-open').click();
    await expect(page.locator('#club-fine-quote')).toContainText('10 USD'); await page.screenshot({ path: shots + '/fine.png' });
    await page.locator('#club-fine-pay').click();
    await shown(page, '190 USD'); await page.screenshot({ path: shots + '/fine-paid.png' });
    await expect(page.locator('#club-fine-open')).toBeHidden();
  } finally { await context.close(); }
  expect(errors).toEqual([]);
});
