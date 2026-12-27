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

test('the owner changes the assistant, its hints, limits and operators', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await enter(page, 'owner'); await page.locator('nav [data-section="support"]').click(); await expect(page.locator('.tabs .support-count')).toBeVisible();
  await page.locator('.tabs').getByRole('button', { name: 'Настройки' }).click(); await expect(page.getByRole('heading', { name: 'Помощник включён' })).toBeVisible();
  // The same edit is checked before it is saved.
  const hints = page.getByRole('textbox', { name: 'Подсказки помощнику' }), save = page.locator('[data-hints] .primary'), badge = page.locator('.support-title .badge'), text = `Оператор отвечает по будням. ${Date.now()}`;
  const kept = await hints.inputValue(); await expect(save).toBeDisabled(); await hints.fill(text); await expect(badge).toHaveText('Правка не сохранена'); await expect(page.locator('[data-size]')).toHaveText(`${text.length} из 2000`);
  await page.getByRole('button', { name: 'Когда ответит оператор?' }).click();
  await expect(page.locator('.support-answer')).toHaveCount(2); await expect(page.locator('.support-answer.is-own')).toContainText(text); await expect(page.locator('.support-answer').first()).not.toContainText(text);
  await page.getByLabel('Вопрос от имени игрока').fill('Промокод не принимается'); await page.getByRole('button', { name: 'Спросить' }).click(); await expect(page.locator('.support-answer .badge').first()).toHaveText('Предлагает оператора');
  await fits(page);
  // Another part of the cabinet and back: the edit is still there.
  await page.locator('nav [data-section="games"]').click(); await page.locator('nav [data-section="support"]').click(); await page.locator('.tabs').getByRole('button', { name: 'Настройки' }).click(); await expect(hints).toHaveValue(text);
  await page.getByRole('button', { name: 'Отменить правку' }).click(); await expect(hints).toHaveValue(kept);
  await hints.fill(text); await save.click(); await expect(badge).toHaveText('Сохранено, уже действует'); await page.reload(); await expect(hints).toHaveValue(text);
  // Limits.
  const one = page.getByLabel('От одного игрока в сутки'), all = page.getByLabel('От всех игроков в сутки'), limits = page.locator('[data-limits]');
  await one.fill('2000'); await expect(limits.locator('.critical')).toBeVisible(); await expect(limits.locator('.primary')).toBeDisabled();
  // What is typed and not saved is still on the screen after another part of the cabinet.
  await one.fill('24'); await all.fill('900'); await page.locator('.tabs [data-tab="support"]').click(); await expect(page.locator('.desk')).toBeVisible(); await page.locator('.tabs [data-tab="support-settings"]').click(); await expect(one).toHaveValue('24'); await expect(all).toHaveValue('900');
  await expect(page.locator('[data-newcomers]')).toContainText('не больше 8'); await limits.locator('.primary').click(); await expect(limits.locator('.positive')).toHaveText('Сохранено, уже действует'); await expect(page.locator('.support-used')).toContainText('из 900');
  await one.fill('30'); await all.fill('1000'); await limits.locator('.primary').click(); await expect(page.locator('.support-used')).toContainText(/из 1\s000/);
  // Operators.
  await page.getByLabel('Почта сотрудника на сайте').fill('player1@support-stand.test'); await page.getByRole('button', { name: 'Добавить' }).click(); await expect(page.locator('.support-staff')).toContainText('player1@support-stand.test'); await expect(page.getByLabel('Почта сотрудника на сайте')).toHaveValue('');
  await page.getByRole('button', { name: 'Убрать оператора Gleb' }).click(); await expect(page.locator('.support-staff')).not.toContainText('player1@');
  await expect(page.locator('body')).not.toContainText('\u2014');
  await page.setViewportSize({ width: 390, height: 844 }); await fits(page);
  // The journal names what was done.
  await page.goto('/admin.html#audit'); await page.reload(); await expect(page.locator('#results')).toContainText('Убран оператор поддержки'); await expect(page.locator('#results')).toContainText('Изменены лимиты помощника');
  expect(errors).toEqual([]);
});

test('an operator has no settings, and a player without the assistant gets a ticket at once', async ({ page, browser }) => {
  await enter(page, 'operator'); await expect(page.locator('#tabs')).toBeHidden(); await page.goto('/admin.html#support-settings'); await page.reload(); await expect(page.locator('.desk')).toBeVisible(); await expect(page.locator('.support-settings')).toHaveCount(0);
  const owner = await (await browser.newContext()).newPage(), power = owner.getByRole('switch', { name: 'Помощник отвечает игрокам' });
  await enter(owner, 'owner'); await owner.goto('/admin.html#support-settings'); await owner.reload(); await expect(power).toHaveAttribute('aria-checked', 'true'); await power.click(); await expect(owner.getByRole('heading', { name: 'Помощник выключен' })).toBeVisible();
  try {
    const player = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage(), name = 'visitor' + Date.now();
    await player.route('**/chat-check.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><button class="profile-toggle">Профиль</button><script type="module">import { SupportChat } from "/src/ui/SupportChat.ts"; new SupportChat(); window.ready = true;</script>' }));
    await player.goto('/chat-check.html'); await player.waitForFunction('window.ready');
    const first = player.waitForResponse(response => response.url().endsWith('/api/support/unread'));
    await player.evaluate(async email => {
      const { account } = await (await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) })).json();
      window.dispatchEvent(new CustomEvent('royal-account', { detail: account.id }));
    }, name + '@support-stand.test');
    await (await first).finished(); await player.locator('.support-toggle').click();
    await expect(player.locator('.support-log')).toContainText('Сейчас на вопросы отвечает оператор'); await expect(player.locator('#support-subtitle')).toHaveText('Отвечает оператор'); await expect(player.locator('.support-chips')).toHaveCount(0);
    await player.getByLabel('Сообщение в поддержку').fill('Почему не зачислили деньги?'); await player.getByRole('button', { name: 'Отправить', exact: true }).click();
    await expect(player.locator('.support-card')).toContainText(/Заявка № \d+ создана/); await expect(player.getByLabel('Сообщение в поддержку')).toHaveAttribute('placeholder', 'Добавить к заявке'); await expect(player.locator('.support-log')).toContainText('Сейчас на вопросы отвечает оператор');
    if (process.env.SUPPORT_SHOTS) await player.screenshot({ path: process.env.SUPPORT_SHOTS + '/player-off.png' });
  } finally { await power.click(); await expect(owner.getByRole('heading', { name: 'Помощник включён' })).toBeVisible(); }
});
