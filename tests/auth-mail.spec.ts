import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';

const password = 'Test-Only-42!', replacement = 'New-Test-43!';
async function finish(page: Page, email: string, value: string) {
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(value);
  await page.locator('#repeat').fill(value);
  await page.locator('form button').click();
}
for (const [width, height] of [[1440, 900], [375, 812], [844, 390]]) {
  test('sign up by code and reset by link at ' + width, async ({ page }, info) => {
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
    await expect(page.getByRole('heading', { name: 'Подтверди почту' })).toBeVisible();
    await expect(page.locator('.signup-code [role=status]')).toHaveText(`Код отправлен на ${email}. Проверь и папку «Спам».`);
    await expect(page.locator('#signup-code')).toBeFocused();
    await expect(page.locator('#signup-code-send')).toBeDisabled();
    await expect(page.locator('.entry-resend-timer')).toHaveText(/^Новый код через (1:00|0:\d\d)$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const code = (await letter()).loginCode;
    expect(code).toMatch(/^\d{6}$/);
    const field = page.locator('#signup-code'), alert = page.locator('.signup-code [role=alert]');
    await field.fill('12'); await field.press('Enter');
    await expect(alert).toHaveText('Введи 6 цифр из письма.');
    await field.fill(code === '000000' ? '000001' : '000000'); await field.press('Enter');
    await expect(alert).toHaveText('Код неверный или устарел. Проверь его или запроси новый.');
    await page.screenshot({ path: info.outputPath('signup-code.png') });
    expect(await account()).toBeNull();
    // Going back keeps the address, and asking again within a minute returns to the same letter.
    await page.locator('.entry-back').click();
    await expect(page.locator('#email')).toHaveValue(email);
    await page.locator('#password').fill(password);
    await page.locator('#login-button').click();
    await field.fill(code); await field.press('Enter');
    await expect(page.locator('#entry-adult-yes')).toBeVisible();
    expect((await account()).email).toBe(email);
    await page.request.post('/api/auth/logout', { data: {} });
    await page.goto('/');
    await page.locator('#email').fill(email);
    await page.locator('.login-recovery-link').click();
    await expect(page.locator('#recovery-address')).toContainText('10 минут');
    await expect(page.locator('#recovery-code')).toBeHidden();
    await expect(page.locator('#recovery-send')).toBeDisabled();
    const reset = (await letter()).passwordResetUrl;
    // A link of the earlier registration by letter opens nothing any more.
    await page.goto('/mail.html#signup=' + 'a'.repeat(64));
    await expect(page.locator('#mail-text')).toContainText('Ссылка неполная');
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

test('without letters left the last code stays in the field', async ({ page }) => {
  await page.goto('/');
  await page.locator('#email').fill(crypto.randomUUID() + '@example.test');
  await page.locator('#password').fill(password);
  const answer = (code: string, error: string, retry: string) => page.route('**/api/auth/login', route => route.fulfill({ status: 403,
    headers: { 'Retry-After': retry }, json: { error, code } }), { times: 1 });
  await answer('signup_code_required', 'Мы отправили код на почту. Введи его, чтобы создать аккаунт.', '1');
  await page.locator('#login-button').click();
  await page.locator('#signup-code').fill('123');
  await expect(page.locator('#signup-code-send')).toBeEnabled();
  await answer('signup_code_kept', 'Новое письмо пока не отправить. Введи код из последнего письма.', '3000');
  await page.locator('#signup-code-send').click();
  await expect(page.locator('.signup-code [role=status]')).toHaveText('Новое письмо пока не отправить. Введи код из последнего письма.');
  await expect(page.locator('#signup-code')).toHaveValue('123');
  await expect(page.locator('#signup-code-send')).toBeDisabled();
});

test('the sign-in dialog inside the club asks for the code too', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  expect((await page.request.post('/api/auth/login', { data: { email: 'owner@example.test', password } })).status()).toBe(200);
  await page.request.post('/api/auth/adult', { data: { confirm: true } });
  await page.goto('/?mode=club');
  await expect(page.locator('#entry-continue')).toBeVisible();
  // The session ends between the entry page and the club, so the club shows its own sign-in.
  await page.context().clearCookies();
  await page.locator('#entry-continue').click();
  const club = page.locator('dialog#join-dialog'), email = crypto.randomUUID() + '@example.test';
  await expect(club.locator('#login-form')).toBeVisible({ timeout: 30000 });
  const send = async () => {
    await club.locator('#email').fill(email);
    await club.locator('#password').fill(password);
    await club.locator('#login-button').click();
  };
  const step = page.locator('dialog.password-recovery');
  await send();
  await expect(step.locator('#signup-code')).toBeFocused();
  await page.screenshot({ path: info.outputPath('club-code.png') });
  await step.locator('.entry-back').click();
  await expect(step).toHaveCount(0);
  await expect(club.locator('#login-form')).toBeVisible();
  await send();
  await step.locator('#signup-code').fill((await (await page.request.get('/api/test-message/' + email)).json()).loginCode);
  await step.locator('#signup-code').press('Enter');
  await expect(step).toHaveCount(0);
  await expect(club.locator('#character-step')).toBeVisible();
  await expect(club.locator('#account-email')).toHaveText(email);
});

async function sendInvitation(page: Page, email: string) {
  const owner = await page.request.post('/api/auth/login', { data: { email: 'owner@example.test', password } });
  expect(owner.status()).toBe(200);
  await page.goto('/admin.html');
  await page.locator('[data-tab=promo]').click();
  await page.locator('[data-invite]').click();
  const form = page.locator('#issue-form');
  await form.locator('textarea').fill(email);
  await form.locator('[name=adultsOnly]').check();
  await form.locator('[name=password]').fill(password);
  await form.locator('button').click();
  await expect(page.locator('#issue-result')).toContainText('В очереди 1');
  expect((await page.request.post('/api/test-dispatch')).status()).toBe(204);
  await page.request.post('/api/auth/logout', { data: {} });
  const msg = await (await page.request.get('/api/test-message/' + email)).json();
  expect(msg.promoCode).toBe('HELLO');
  return msg;
}

// Mount the actual rewards dialog against the test server without starting a game or the club socket.
async function openRewards(page: Page) {
  const { account } = await (await page.request.get('/api/auth/me')).json();
  await page.evaluate(async id => {
    const path = '/src/ui/ProgressionUI.ts';
    const { ProgressionUI } = await import(path);
    document.body.innerHTML = '<div class="profile-name"></div>';
    new ProgressionUI({ setLocked() {} });
    window.dispatchEvent(new CustomEvent('royal-account', { detail: id }));
  }, account.id);
  await page.locator('#progression-button').click();
  await page.locator('[data-progression-tab=rewards]').click();
}

for (const automatic of [true, false]) {
  test(automatic ? 'an invitation link gives the spins after the code' : 'ordinary signup waits for the copied word', async ({ page }) => {
    const email = crypto.randomUUID() + '@example.test';
    const msg = await sendInvitation(page, email);
    const invite = new URL(msg.promoActivationUrl);
    expect(invite.origin).toBe('https://royal-park.top');
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(automatic ? invite.pathname + invite.hash : '/');
    await expect(page.locator('#email')).toBeVisible();
    if (automatic) {
      expect(new URL(page.url()).hash).toBe('');
      await page.reload();
      await expect(page.locator('.entry-login-hint')).toContainText('почту из приглашения');
    }
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(password);
    await page.locator('#login-button').click();
    await expect(page.locator('#signup-code')).toBeVisible();
    expect((await (await page.request.get('/api/auth/me')).json()).account).toBeNull();
    await page.locator('#signup-code').fill((await (await page.request.get('/api/test-message/' + email)).json()).loginCode);
    await page.locator('#signup-code-form button').click();
    if (automatic) {
      await expect(page.locator('.entry-login-hint')).toContainText('Промокод HELLO применён');
      await page.locator('#entry-continue').click();
    }
    await expect(page.locator('#entry-adult-yes')).toBeVisible();
    await page.request.post('/api/auth/adult', { data: { confirm: true } });
    await openRewards(page);
    const card = page.locator('.progression-grant');
    if (!automatic) {
      await expect(page.locator('.progression-empty')).toBeVisible();
      await expect(card).toHaveCount(0);
      const field = page.locator('[data-promo-field=rewards]');
      await field.locator('input').fill(msg.promoCode);
      await field.locator('button').click();
      await expect(field.locator('[role=status]')).toContainText('30 спинов');
    }
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('Промокод HELLO');
    await expect(card).toContainText('30 из 30');
    const response = page.waitForResponse(r => r.url().endsWith('/api/promo/activate'));
    await page.goto(invite.pathname + invite.hash);
    expect((await response).status()).toBe(200);
    await expect(page.locator('.invitation-notice')).toHaveText('Промокод HELLO применён. В «Моих наградах» доступно 30 фриспинов.');
    await expect(page.locator('.invitation-notice')).toBeInViewport({ ratio: 1 });
    await expect(card).toHaveCount(1);
    expect(new URL(page.url()).hash).toBe('');
    await page.goto('/mail.html');
    await page.goto(invite.pathname + invite.hash);
    await expect(page.locator('.entry-login-hint')).toContainText('Промокод HELLO применён');
    await openRewards(page);
    await expect(card).toHaveCount(1);
  });
}

test('a used invitation says so, and a foreign one is answered once', async ({ page }, info) => {
  const email = crypto.randomUUID() + '@example.test', msg = await sendInvitation(page, email);
  const invite = new URL(msg.promoActivationUrl), path = invite.pathname + invite.hash;
  const signIn = async (address: string) => {
    await page.locator('#email').fill(address);
    await page.locator('#password').fill(password);
    await page.locator('#login-button').click();
    await expect(page.locator('#signup-code')).toBeVisible();
    await page.locator('#signup-code').fill((await (await page.request.get('/api/test-message/' + address)).json()).loginCode);
    await page.locator('#signup-code-form button').click();
  };
  const hint = page.locator('.entry-login-hint'), notice = page.locator('.invitation-notice');
  const refusal = 'Не удалось применить промокод. Войди с почтой из приглашения и введи код в «Моих наградах».';
  const later = 'Сейчас не получилось применить приглашение. Обнови страницу или открой ссылку из письма чуть позже.';
  // Another mailbox: refused on the entry page, not repeated after a reload, refused aloud in the open club.
  await page.goto(path);
  await signIn(crypto.randomUUID() + '@example.test');
  await expect(hint).toHaveText(refusal);
  await page.reload();
  await expect(hint).toHaveText('Вход уже выполнен. Выбери режим и продолжай.');
  await openRewards(page);
  // No connection, an ended session and a paused code say nothing about the invitation: the link stays for another try.
  const stored = () => page.evaluate(() => sessionStorage.getItem('royal-promo-invitation'));
  for (const status of [0, 401, 503]) {
    await page.route('**/api/promo/activate', route => status ? route.fulfill({ status, json: { error: 'x' } }) : route.abort('failed'), { times: 1 });
    await page.goto(path);
    await expect(notice).toHaveText(later);
    expect(await stored()).not.toBeNull();
    await notice.evaluate(node => { node.textContent = ''; });
  }
  await page.goto(path);
  await expect(notice).toHaveText(refusal);
  expect(await stored()).toBeNull();
  await expect(notice).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('notice.png') });
  await page.goto('/');
  await expect(hint).toHaveText('Вход уже выполнен. Выбери режим и продолжай.');
  // The right mailbox, then the same letter after all spins have been played.
  await page.goto('/mail.html');
  await page.goto(path);
  await expect(hint).toHaveText(refusal);
  await page.locator('.entry-switch-account').click();
  // The sign-in got no answer about the link: the page says so and tries again after a reload.
  await page.route('**/api/auth/login', async route => {
    const answer = await route.fetch(), { reward: _, ...body } = await answer.json();
    await route.fulfill({ response: answer, json: body });
  });
  await signIn(email);
  await expect(hint).toHaveText(later);
  await page.unroute('**/api/auth/login');
  await page.reload();
  await expect(hint).toContainText('Промокод HELLO применён. В «Моих наградах» доступно 30');
  expect((await page.request.post('/api/test-spend')).status()).toBe(204);
  await page.goto('/mail.html');
  await page.goto(path);
  await expect(hint).toHaveText('Приглашение уже использовано: все фриспины по промокоду HELLO сыграны.');
});

test('previewing the opt-out link does not unsubscribe', async ({ page }) => {
  const msg = await sendInvitation(page, crypto.randomUUID() + '@example.test');
  const stop = new URL(msg.unsubscribeUrl);
  const calls: string[] = [];
  page.on('request', request => { if (request.url().endsWith('/promo-invitations/unsubscribe')) calls.push(request.method()); });
  await page.goto(stop.pathname + stop.hash);
  await expect(page.locator('#mail-action')).toBeVisible();
  expect(calls).toEqual([]);
  await page.locator('#mail-action').click();
  await expect(page.locator('#mail-text')).toContainText('отключены');
  expect(calls).toEqual(['POST']);
});

test('owner uploads a list, starts the scheduled mailing and pauses it', async ({ page }, info) => {
  expect((await page.request.post('/api/auth/login', { data: { email: 'owner@example.test', password } })).status()).toBe(200);
  await page.goto('/admin.html');
  await page.locator('[data-tab=promo]').click();
  const open = () => page.locator('[data-mailing]').click(), row = page.locator('[data-campaign-row]');
  await open();
  const time = new Date(Date.now() + 2 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
  const list = page.locator('#recipients-form'), start = page.locator('#mailing-form');
  await list.locator('textarea').fill('player@example.test;завтра');
  await list.locator('button').click();
  await expect(list.locator('[role=alert]')).toContainText('Строка 1');
  await list.locator('textarea').fill('');
  await list.locator('[name=file]').setInputFiles({ name: 'users.csv', mimeType: 'text/csv',
    buffer: Buffer.from(`email;created_at\n${randomUUID()}@example.test;${time}\n${randomUUID()}@example.test;${time}\n`) });
  await list.locator('button').click();
  await expect(row).toContainText('Рассылка не запущена · Ждут 2');
  await open();
  await expect(start.locator('[name=limit]')).toHaveValue('5');
  await page.screenshot({ path: info.outputPath('mailing.png') });
  await start.locator('[name=adultsOnly]').check();
  await start.locator('[name=password]').fill(password);
  await start.locator('button').click();
  await expect(row).toContainText('Рассылка идёт · Ждут 2 · На сегодня 0 из 5');
  await open();
  await page.locator('#mailing-pause').click();
  await expect(row).toContainText('Рассылка на паузе');
});
