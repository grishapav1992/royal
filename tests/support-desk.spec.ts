import { expect, test, type Page } from '@playwright/test';

// The stand of scripts/support-stand.ts: invented tickets on an isolated database.
const enter = async (page: Page, name: string) => {
  await page.goto('/admin.html', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Почта', { exact: true }).fill(`${name}@support-stand.test`); await page.getByRole('button', { name: 'Получить код' }).click();
  await expect(page.locator('.topbar h1')).toBeVisible();
};
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

test('an operator sees only the tickets, reads a screenshot, answers and closes a ticket', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const asked: string[] = []; page.on('request', request => asked.push(new URL(request.url()).pathname));
  await enter(page, 'operator');
  await expect(page.locator('.sidebar [data-section]')).toHaveText([/^Поддержка/]);
  await page.locator('[data-ticket="1001"]').click();
  await expect(page.locator('.desk-picture img')).toHaveJSProperty('complete', true); await expect(page.locator('.desk-picture img')).toHaveAttribute('src', /^blob:/);
  await expect(page.locator('.desk-why')).toContainText('Почему передано: спор о деньгах');
  await expect(page.locator('.desk-person')).toContainText('Только просмотр'); await expect(page.locator('.desk-person')).not.toContainText('@');
  // The list asks for news every ten seconds; the answer being typed stays.
  const field = page.getByLabel('Ответ игроку'), text = `Нашли перевод ${Date.now()}`; await field.fill(text);
  await page.waitForResponse(response => response.url().includes('watch=1') && response.url().includes('/tickets/1001'), { timeout: 20_000 });
  await expect(field).toHaveValue(text); await expect(field).toBeFocused();
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(page.locator('.desk-line.is-operator').last()).toContainText(text); await expect(field).toHaveValue('');
  await expect(page.getByLabel('Статус')).toHaveValue('waiting');
  await page.getByLabel('Статус').selectOption('solved'); await expect(page.locator('.desk-note').last()).toContainText('Заявка решена');
  await page.getByRole('button', { name: 'Решённые' }).click(); await expect(page.locator('[data-ticket="1001"]')).toBeVisible();
  await fits(page); await expect(page.locator('body')).not.toContainText('\u2014');
  // The figures and the networks are not even asked for.
  expect(asked.filter(path => /\/api\/admin\/(report|chain|risk|audit)/.test(path))).toEqual([]); expect(errors).toEqual([]);
  await page.goto('/admin.html#players'); await page.reload(); await expect(page.locator('.topbar h1')).toHaveText('Поддержка');
});

test('the owner opens the section from the menu of a phone and goes back to the list', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await enter(page, 'owner');
  await page.locator('[data-more-menu]').click(); await page.locator('#more [data-section="support"]').click();
  await expect(page.locator('.desk-list li')).toHaveCount(6); await fits(page);
  await page.locator('[data-ticket="1002"]').click(); await expect(page.getByRole('heading', { name: 'Заявка № 1002' })).toBeVisible();
  await expect(page.locator('.desk-filters')).toBeHidden();
  await expect(page.locator('.desk-list')).toBeHidden(); await expect(page.locator('.desk-person')).toContainText('@'); await fits(page);
  await expect(page.getByRole('button', { name: 'Отправить', exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'К списку заявок' }).click(); await expect(page.locator('.desk-list')).toBeVisible(); await expect(page.locator('.desk-talk')).toBeHidden();
});

test('the operator answers a player who keeps writing and stops the flood', async ({ page }) => {
  await enter(page, 'operator'); await page.locator('[data-ticket="1004"]').click(); await expect(page.getByRole('heading', { name: 'Заявка № 1004' })).toBeVisible();
  const force = page.getByRole('button', { name: 'Отправить всё равно' }), text = `Ответ ${Date.now()}`; await expect(force).toBeHidden();
  // The player writes between the reading and the answer: the server says so once.
  await page.route('**/tickets/1004/reply', route => route.fulfill({ status: 409, json: { error: 'Игрок написал ещё.', code: 'support_newer' } }), { times: 1 });
  await page.getByLabel('Ответ игроку').fill(text); await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(force).toBeVisible(); await force.click();
  await expect(page.locator('.desk-line.is-operator').last()).toContainText(text); await expect(force).toBeHidden();
  await page.getByRole('button', { name: 'Ограничить на сутки' }).click(); await expect(page.locator('.desk-person')).toContainText('Остановлены до');
  await fits(page); await page.getByRole('button', { name: 'Снять ограничение' }).click(); await expect(page.getByRole('button', { name: 'Ограничить на сутки' })).toBeVisible();
});

test('a filter of another section does not touch the ticket that was open', async ({ page }) => {
  const changed: string[] = []; page.on('request', request => { if (request.method() === 'POST' && request.url().includes('/support/')) changed.push(request.url()); });
  await enter(page, 'owner'); await page.locator('nav [data-section="support"]').click(); await expect(page.locator('.desk-head h2')).toBeVisible();
  await page.locator('nav [data-section="promo"]').click(); const status = page.locator('#content select[name="status"]').first(); await expect(status).toBeAttached();
  // Without codes the filter is hidden, so the choice is made by an event.
  await status.evaluate((el: HTMLSelectElement) => { el.value = 'new'; el.dispatchEvent(new Event('change', { bubbles: true })); }); await page.waitForTimeout(300);
  expect(changed).toEqual([]);
});
