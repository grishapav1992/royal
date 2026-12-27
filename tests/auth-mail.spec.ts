import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';

let visitor = 0;
test.beforeEach(({ page }) => page.setExtraHTTPHeaders({ 'X-Forwarded-For': '198.51.100.' + ++visitor }));
const owner = async (page: Page) => { expect((await page.request.post('/api/test-owner')).status()).toBe(204); };
const codeFor = async (page: Page, email: string): Promise<string> => {
  const letter = await page.request.get('/api/test-message/' + email); const { loginCode, confirmationCode } = await letter.json(); return loginCode ?? confirmationCode;
};
/** A money action of the cabinet waits for the code of a letter. */
async function confirmAction(page: Page, shot?: string) {
  const dialog = page.locator('dialog.code-dialog'), field = dialog.getByLabel('Код из письма');
  await expect(dialog.getByRole('status')).toContainText(/Код (уже )?отправлен на твою почту/);
  await expect(field).toBeFocused();
  if (shot) await page.screenshot({ path: shot });
  const code = await codeFor(page, 'owner@example.test');
  await field.fill(code === '000000' ? '000001' : '000000'); await field.press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('Код неверный или устарел. Проверь его или запроси новый.');
  await field.fill(code); await field.press('Enter');
  await expect(dialog).toHaveCount(0);
}
/** A browser with a built-in key that recognises its owner. */
async function withKey(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal',
    hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  return { recognise: (isUserVerified: boolean) => cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified }) };
}
/** On a server with keys: the owner is signed in to the club, adds the first key and enters; returns the recovery codes. */
async function enterByKey(page: Page, shot?: (name: string) => string) {
  await owner(page); await page.request.post('/api/test-no-keys');
  await page.goto('/admin.html');
  await expect(page.getByRole('heading', { name: 'Защити кабинет' })).toBeVisible();
  await expect(page.locator('.sidebar [data-tab=promo]')).toHaveCount(0);
  await page.screenshot({ path: shot?.('access-start.png') });
  await page.getByRole('button', { name: 'Продолжить' }).click();
  await confirmAction(page, shot?.('access-letter.png'));
  await expect(page.getByLabel('Название ключа')).not.toHaveValue('');
  await page.screenshot({ path: shot?.('access-new-key.png') });
  await page.getByRole('button', { name: 'Создать ключ' }).click();
  await expect(page.locator('.key-codes li')).toHaveCount(10);
  await page.screenshot({ path: shot?.('access-codes.png') });
  const codes = await page.locator('.key-codes li').allInnerTexts();
  await page.getByRole('button', { name: 'Я сохранил коды' }).click();
  await expect(page.locator('.layout')).toBeVisible();
  return codes;
}
/** The owner is signed in to the club and enters by a code from a letter. */
async function enterCabinet(page: Page, shot?: (name: string) => string) {
  await owner(page); await page.request.post('/api/test-old-session');
  await page.goto('/admin.html');
  await expect(page.getByRole('heading', { name: 'Вход в кабинет' })).toBeVisible();
  await expect(page.locator('.sidebar [data-tab=promo]')).toHaveCount(0);
  await page.screenshot({ path: shot?.('mail-start.png') });
  await page.getByRole('button', { name: 'Получить код' }).click();
  await typeCode(page);
  await expect(page.locator('.layout')).toBeVisible();
}
async function typeCode(page: Page, shot?: string) {
  const field = page.getByLabel('Код из письма');
  await expect(field).toBeFocused(); if (shot) await page.screenshot({ path: shot });
  await field.fill(await codeFor(page, 'owner@example.test')); await page.getByRole('button', { name: 'Войти в кабинет' }).click();
}
for (const [width, height] of [[1440, 900], [375, 812], [844, 390]]) {
  test('sign up and sign in by code at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    const email = crypto.randomUUID() + '@example.test';
    const account = async () => (await (await page.request.get('/api/auth/me')).json()).account;
    await page.goto('/');
    await page.locator('#email').fill(email);
    await page.locator('#login-button').click();
    await expect(page.getByRole('heading', { name: 'Подтверди почту' })).toBeVisible();
    await expect(page.locator('.entry-code [role=status]')).toHaveText(`Код отправлен на ${email}. Проверь и папку «Спам».`);
    await expect(page.locator('#email-code')).toBeFocused();
    await expect(page.locator('#email-code-send')).toBeDisabled();
    await expect(page.locator('.entry-resend-timer')).toHaveText(/^Новый код через (1:00|0:\d\d)$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const code = await codeFor(page, email);
    expect(code).toMatch(/^\d{6}$/);
    const field = page.locator('#email-code'), alert = page.locator('.entry-code [role=alert]');
    await field.fill('12'); await field.press('Enter');
    await expect(alert).toHaveText('Введи 6 цифр из письма.');
    await field.fill(code === '000000' ? '000001' : '000000'); await field.press('Enter');
    await expect(alert).toHaveText('Код неверный или устарел. Проверь его или запроси новый.');
    await page.screenshot({ path: info.outputPath('email-code.png') });
    expect(await account()).toBeNull();
    // Going back keeps the address, and asking again within a minute returns to the same letter.
    await page.locator('.entry-back').click();
    await expect(page.locator('#email')).toHaveValue(email);
    await page.locator('#login-button').click();
    await field.fill(code); await field.press('Enter');
    await expect(page.locator('#entry-adult-yes')).toBeVisible();
    expect((await account()).email).toBe(email);
    await page.request.post('/api/auth/logout', { data: {} });
    await page.goto('/');
    // An existing account signs in the same way: the address, then a new code. Links of the former letters open nothing.
    await page.locator('#email').fill(email);
    await page.locator('#login-button').click();
    await expect(field).toBeFocused();
    await field.fill(await codeFor(page, email)); await field.press('Enter');
    await expect(page.locator('#entry-adult-yes')).toBeVisible();
    // An hour later the browser has only the refresh key, and the player notices nothing.
    const cookies = await page.context().cookies(); expect(cookies.filter(c => /^royal_(session|refresh)$/.test(c.name)).every(c => c.httpOnly)).toBe(true);
    await page.context().clearCookies({ name: 'royal_session' });
    await page.goto('/');
    await expect(page.locator('#entry-continue')).toBeVisible();
    expect((await page.context().cookies()).some(c => c.name === 'royal_session')).toBe(true);
    for (const link of ['#signup=', '#reset=']) {
      await page.goto('about:blank'); await page.goto('/mail.html' + link + 'a'.repeat(64));
      await expect(page.locator('#mail-text')).toContainText('Ссылка неполная');
    }
  });
}

test('without letters left the last code stays in the field', async ({ page }) => {
  await page.goto('/');
  await page.locator('#email').fill(crypto.randomUUID() + '@example.test');
  const answer = (code: string, error: string, retry: string) => page.route('**/api/auth/login', route => route.fulfill({ status: 403,
    headers: { 'Retry-After': retry }, json: { error, code } }), { times: 1 });
  await answer('signup_code_required', 'Мы отправили код на почту. Введи его, чтобы войти.', '1');
  await page.locator('#login-button').click();
  await page.locator('#email-code').fill('123');
  await expect(page.locator('#email-code-send')).toBeEnabled();
  await answer('signup_code_kept', 'Новое письмо пока не отправить. Введи код из последнего письма.', '3000');
  await page.locator('#email-code-send').click();
  await expect(page.locator('.entry-code [role=status]')).toHaveText('Новое письмо пока не отправить. Введи код из последнего письма.');
  await expect(page.locator('#email-code')).toHaveValue('123');
  await expect(page.locator('#email-code-send')).toBeDisabled();
});

test('the sign-in dialog inside the club asks for the code too', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await owner(page);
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
    await club.locator('#login-button').click();
  };
  const step = page.locator('dialog.email-code-dialog');
  await send();
  await expect(step.locator('#email-code')).toBeFocused();
  await page.screenshot({ path: info.outputPath('club-code.png') });
  await step.locator('.entry-back').click();
  await expect(step).toHaveCount(0);
  await expect(club.locator('#login-form')).toBeVisible();
  await send();
  await step.locator('#email-code').fill(await codeFor(page, email));
  await step.locator('#email-code').press('Enter');
  await expect(step).toHaveCount(0);
  await expect(club.locator('#character-step')).toBeVisible();
  await expect(club.locator('#account-email')).toHaveText(email);
});

async function sendInvitation(page: Page, email: string) {
  await enterCabinet(page);
  await page.locator('.sidebar [data-tab=promo]').click();
  await page.locator('details.menu summary').click(); await page.locator('[data-invite]').click();
  const form = page.locator('#issue-form');
  await form.locator('textarea').fill(email);
  await form.locator('[name=adultsOnly]').check();
  await form.locator('button').click();
  await confirmAction(page);
  await expect(page.locator('#issue-result')).toContainText('В очереди 1');
  expect((await page.request.post('/api/test-dispatch')).status()).toBe(204);
  await page.request.post('/api/auth/logout', { data: {} });
  const msg = await (await page.request.get('/api/test-message/' + email)).json();
  expect(msg.promoCode).toBe('HELLO');
  return msg;
}

// Mount the actual rewards dialog against the test server without starting a game or the club socket.
/** The rewards window without the rest of the club. */
async function mountRewards(page: Page) {
  const { account } = await (await page.request.get('/api/auth/me')).json();
  await page.evaluate(async id => {
    const path = '/src/ui/ProgressionUI.ts';
    const { ProgressionUI } = await import(path);
    document.body.innerHTML = '<div class="header-wallets"></div><div class="profile-name"></div>';
    new ProgressionUI({ setLocked() {} });
    window.dispatchEvent(new CustomEvent('royal-account', { detail: id }));
  }, account.id);
}
async function openRewards(page: Page) {
  await mountRewards(page);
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
    await page.locator('#login-button').click();
    await expect(page.locator('#email-code')).toBeVisible();
    expect((await (await page.request.get('/api/auth/me')).json()).account).toBeNull();
    await page.locator('#email-code').fill(await codeFor(page, email));
    await page.locator('#email-code-form button').click();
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

for (const [width, height] of [[1440, 900], [375, 812], [844, 390]]) {
  test('a promo code typed before the sign-in is applied after it at ' + width, async ({ page }, info) => {
    const email = crypto.randomUUID() + '@example.test', msg = await sendInvitation(page, email);
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name + '.png') });
    const alert = page.locator('#join-error'), field = page.locator('#entry-promo');
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(field).toBeHidden();
    await page.locator('#email').fill(email);
    await shot('login');
    await page.getByRole('button', { name: 'Есть промокод?' }).click();
    await expect(field).toBeFocused();
    // A word no code can have is refused before the letter is sent.
    await field.fill('привет');
    await page.locator('#login-button').click();
    await expect(alert).toHaveText('Код: от 3 до 20 латинских букв и цифр.');
    await field.fill('helo');
    await expect(alert).toBeHidden();
    await shot('login-code');
    await page.locator('#login-button').click();
    // Changing the address keeps the word.
    await page.locator('.entry-back').click();
    await expect(field).toHaveValue('helo');
    await page.locator('#login-button').click();
    await expect(page.locator('#email-code')).toBeVisible();
    await page.locator('#email-code').fill(await codeFor(page, email));
    await page.locator('#email-code-form button').click();
    // A mistake never undoes the sign-in and is corrected on the spot.
    await expect(page.getByRole('heading', { name: 'Промокод не применён' })).toBeVisible();
    await expect(alert).toHaveText('Промокод не найден. Проверь слово из письма.');
    await expect(page.locator('#entry-continue')).toHaveText('Продолжить без промокода');
    expect((await (await page.request.get('/api/auth/me')).json()).account.email).toBe(email);
    await shot('refused');
    await field.fill(' ' + msg.promoCode.toLowerCase());
    await page.getByRole('button', { name: 'Применить' }).click();
    await expect(page.getByRole('heading', { name: 'Промокод HELLO применён' })).toBeVisible();
    await expect(page.locator('.entry-login-hint')).toHaveText('Готово: 30 спинов ждут в «Моих наградах».');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot('applied');
    await page.locator('#entry-spend').click();
    await expect(page.locator('#entry-adult-yes')).toBeVisible();
    // The rewards open by themselves, and the header leads to the same field later.
    await mountRewards(page);
    const card = page.locator('.progression-grant');
    await expect(card).toContainText('30 из 30');
    await page.locator('[data-progression-close]').click();
    await page.locator('#promo-button').click();
    await expect(page.locator('[data-promo-field=rewards] input')).toBeFocused();
  });
}

test('signing in goes on without the promo code', async ({ page }) => {
  const email = crypto.randomUUID() + '@example.test';
  await page.goto('/');
  await page.locator('#email').fill(email);
  await page.getByRole('button', { name: 'Есть промокод?' }).click();
  await page.locator('#entry-promo').fill('HELLO');
  await page.locator('#login-button').click();
  await expect(page.locator('#email-code')).toBeVisible();
  await page.locator('#email-code').fill(await codeFor(page, email));
  await page.route('**/api/promo/redeem', route => route.abort('failed'), { times: 1 });
  await page.locator('#email-code-form button').click();
  await expect(page.locator('#join-error')).toHaveText('Ответ сервера не получен. Проверь соединение и введи код ещё раз.');
  await page.locator('#entry-continue').click();
  await expect(page.locator('#entry-adult-yes')).toBeVisible();
});

test('a code whose answer was lost is found among the rewards', async ({ page }, info) => {
  const email = crypto.randomUUID() + '@example.test', msg = await sendInvitation(page, email);
  const alert = page.locator('#join-error'), apply = page.getByRole('button', { name: 'Применить' });
  const applied = page.getByRole('heading', { name: 'Промокод HELLO применён' }), hint = page.locator('.entry-login-hint');
  const lost = 'Ответ сервера не получен. Проверь соединение и введи код ещё раз.', redeem = '**/api/promo/redeem';
  const signIn = async () => {
    await page.goto('/');
    await page.locator('#email').fill(email);
    await page.getByRole('button', { name: 'Есть промокод?' }).click();
    await page.locator('#entry-promo').fill(msg.promoCode);
    await page.locator('#login-button').click();
    await expect(page.locator('#email-code')).toBeVisible();
    await page.locator('#email-code').fill(await codeFor(page, email));
    await page.locator('#email-code-form button').click();
  };
  // The request never reached the server: nothing is promised.
  await page.route(redeem, route => route.abort('failed'), { times: 1 });
  await signIn();
  await expect(alert).toHaveText(lost);
  // The server applied the code, then the connection was gone for the answer and for the check.
  let checks = 0;
  await page.route(redeem, async route => { expect((await route.fetch()).status()).toBe(200); await route.abort('failed'); }, { times: 1 });
  await page.route('**/api/promo', route => { checks++; return route.abort('failed'); }, { times: 2 });
  await apply.click();
  await expect.poll(() => checks).toBe(1);
  await expect(apply).toBeEnabled();
  await expect(alert).toHaveText(lost);
  // "Already used" without a check is not repeated to the player as a loss.
  await apply.click();
  await expect.poll(() => checks).toBe(2);
  await expect(apply).toBeEnabled();
  await expect(alert).toHaveText(lost);
  await apply.click();
  await expect(applied).toBeVisible();
  await expect(hint).toHaveText('Готово: 30 спинов ждут в «Моих наградах».');
  await expect(page.locator('#entry-spend')).toBeEnabled();
  await page.screenshot({ path: info.outputPath('found.png') });
  // Only the answer is lost: the gift is shown at once.
  await page.context().clearCookies();
  await page.route(redeem, async route => { await route.fetch(); await route.abort('failed'); }, { times: 1 });
  await signIn();
  await expect(applied).toBeVisible();
  // A code played to the end is used, whatever happened to the answers before.
  expect((await page.request.post('/api/test-spend')).status()).toBe(204);
  await page.context().clearCookies();
  await signIn();
  await expect(alert).toHaveText('Этот промокод уже использован.');
});

test('leaving the account and entering the club exclude each other', async ({ page }) => {
  const email = crypto.randomUUID() + '@example.test', msg = await sendInvitation(page, email);
  const invite = new URL(msg.promoActivationUrl);
  await page.goto(invite.pathname + invite.hash);
  await page.locator('#email').fill(email);
  await page.locator('#login-button').click();
  await expect(page.locator('#email-code')).toBeVisible();
  await page.locator('#email-code').fill(await codeFor(page, email));
  await page.locator('#email-code-form button').click();
  const spend = page.locator('#entry-spend'), go = page.locator('#entry-continue'), other = page.locator('.entry-switch-account');
  await expect(spend).toBeEnabled();
  await page.request.post('/api/auth/adult', { data: { confirm: true } });
  // A sign-out that fails gives every way on back.
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/auth/logout', async route => { await held; await route.abort('failed'); }, { times: 1 });
  await other.click();
  for (const button of [spend, go, other]) await expect(button).toBeDisabled();
  release();
  for (const button of [spend, go, other]) await expect(button).toBeEnabled();
  await expect(page.locator('#join-error')).toBeVisible();
  // The entry waits for the letters settings here, and the account cannot be left meanwhile.
  let answer = () => {};
  const waiting = new Promise<void>(resolve => { answer = resolve; });
  await page.route(/\/api\/mail(\/|$)/, async route => { await waiting; await route.continue(); });
  await page.goto('/mail.html');
  await page.goto(invite.pathname + invite.hash);
  await expect(spend).toBeEnabled();
  await spend.click();
  for (const button of [spend, go, other]) await expect(button).toBeDisabled();
  answer();
});

test('a used invitation says so, and a foreign one is answered once', async ({ page }, info) => {
  const email = crypto.randomUUID() + '@example.test', msg = await sendInvitation(page, email);
  const invite = new URL(msg.promoActivationUrl), path = invite.pathname + invite.hash;
  const signIn = async (address: string) => {
    await page.locator('#email').fill(address);
    await page.locator('#login-button').click();
    await expect(page.locator('#email-code')).toBeVisible();
    await page.locator('#email-code').fill(await codeFor(page, address));
    await page.locator('#email-code-form button').click();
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
  await enterCabinet(page, name => info.outputPath(name));
  await page.locator('.sidebar [data-tab=promo]').click();
  const open = async () => { await page.locator('details.menu summary').click(); await page.locator('[data-mailing]').click(); }, row = page.locator('[data-campaign-row]');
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
  await expect(row).toContainText('Рассылка не запущена, ждут 2');
  await open();
  await expect(start.locator('[name=limit]')).toHaveValue('5');
  await page.screenshot({ path: info.outputPath('mailing.png') });
  await start.locator('[name=adultsOnly]').check();
  await start.locator('button').click();
  const dialog = page.locator('dialog.code-dialog');
  await expect(dialog.getByRole('heading', { name: 'Подтверди действие' })).toBeVisible();
  // The letter about money has a subject of its own, and a closed question keeps the code that came.
  await expect(dialog.getByRole('status')).toContainText('Код отправлен на твою почту'); await expect(dialog.getByRole('status')).toContainText('Тема письма: withdrawal confirmation code.');
  await dialog.getByRole('button', { name: 'Отмена' }).click(); await expect(dialog).toHaveCount(0);
  await start.locator('button').click(); await expect(dialog.getByRole('status')).toContainText('Код уже отправлен на твою почту.');
  await confirmAction(page, info.outputPath('cabinet-money.png'));
  await expect(dialog).toHaveCount(0);
  await expect(row).toContainText('Рассылка идёт, ждут 2, сегодня 0 из 5');
  await open();
  await page.locator('#mailing-pause').click();
  await expect(row).toContainText('Рассылка на паузе');
});

test('the owner enters the cabinet by a code from a letter', async ({ page }, info) => {
  const shot = (name: string) => info.outputPath(name), menu = page.locator('.sidebar [data-tab=promo]');
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  // Signed out: one letter opens both the club and the cabinet.
  await page.goto('/admin.html');
  await page.getByLabel('Почта').fill('owner@example.test'); await page.getByRole('button', { name: 'Получить код' }).click();
  await typeCode(page);
  await expect(menu).toBeVisible();
  // There is nothing about keys to set up, and an old link to that tab opens the first page.
  await page.locator('.sidebar [data-section=settings]').click();
  await expect(page.locator('#tabs button')).toHaveText(['Лимиты', 'Сети', 'Журнал действий']);
  await page.goto('/admin.html#access'); await page.reload(); await expect(page.locator('.topbar h1')).toHaveText('Главная');
  // Half an hour without a request closes it. No letter goes out before the press, and the code brings back the same section.
  await page.locator('.sidebar [data-section=settings]').click(); await page.locator('#tabs [data-tab=audit]').click();
  await expect(page.locator('#results')).toContainText('Вход по коду из письма');
  await page.request.post('/api/test-idle'); await page.request.post('/api/test-old-session');
  const letters: string[] = []; page.on('request', request => { if (request.url().endsWith('/confirm/code')) letters.push(request.url()); });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator('#refresh').click();
  await expect(page.locator('.entry-step')).toContainText('30 минут не было действий. Пришлём код на твою почту.');
  await expect(page.locator('#results')).toHaveCount(0); expect(letters).toHaveLength(0); expect(await fits()).toBe(true);
  await page.screenshot({ path: shot('mail-idle-phone.png') });
  await page.getByRole('button', { name: 'Получить код' }).click();
  await page.getByLabel('Код из письма').fill('000000'); await page.getByLabel('Код из письма').press('Enter');
  await expect(page.getByRole('alert')).toHaveText('Код неверный или устарел. Проверь его или запроси новый.');
  expect(await fits()).toBe(true); await typeCode(page, shot('mail-code-phone.png'));
  await expect(page.locator('#results')).toContainText('Вход в кабинет');
  await page.request.post('/api/test-idle'); await page.request.post('/api/test-old-session'); await page.locator('#refresh').click();
  await page.getByRole('button', { name: 'Получить код' }).click();
  // A phone reloads the page while its owner reads the letter, or the owner steps back: the code that came still fits.
  await expect(page.getByLabel('Код из письма')).toBeFocused(); await page.reload();
  await expect(page.getByRole('status')).toHaveText('Код уже отправлен на твою почту. Введи его или запроси новый.');
  await expect(page.getByRole('button', { name: /^Новый код через 0:/ })).toBeDisabled(); await page.screenshot({ path: shot('mail-return-phone.png') });
  await page.getByRole('button', { name: 'Назад' }).click(); await page.screenshot({ path: shot('mail-back-phone.png') });
  await page.getByRole('button', { name: 'У меня уже есть код' }).click(); await typeCode(page);
  await expect(page.locator('.layout')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0); expect(letters).toHaveLength(2);
});

test.describe('a server that asks for keys', () => {
  test.use({ baseURL: 'http://localhost:5197' });

  test('a session of the club is not enough for the cabinet: the owner enters by a key', async ({ page }, info) => {
    const shot = (name: string) => info.outputPath(name), device = await withKey(page);
    const codes = await enterByKey(page, shot);
    // The key is on this device: a new visit in the same session goes straight in, a new session asks for the key.
    await page.reload(); await expect(page.locator('.sidebar [data-tab=promo]')).toBeVisible();
    await page.request.post('/api/auth/logout', { data: {} });
    await page.goto('/admin.html');
    await page.getByLabel('Почта').fill('owner@example.test');
    await page.getByRole('button', { name: 'Получить код' }).click();
    await expect(page.getByLabel('Код из письма')).toBeFocused();
    await page.getByLabel('Код из письма').fill(await codeFor(page, 'owner@example.test'));
    await page.getByRole('button', { name: 'Войти в кабинет' }).click();
    const enter = page.getByRole('button', { name: 'Войти по ключу' });
    await expect(enter).toBeVisible(); await expect(page.locator('.sidebar [data-tab=promo]')).toHaveCount(0);
    await page.screenshot({ path: shot('access-enter.png') });
    await device.recognise(false); await enter.click();
    await expect(page.getByRole('alert')).toHaveText('Не получилось: запрос отменён или время вышло. Попробуй ещё раз.');
    await device.recognise(true); await enter.click();
    await expect(page.locator('.sidebar [data-tab=promo]')).toBeVisible();
    // Half an hour without a request closes the cabinet and brings the owner back to the same section.
    await page.locator('.sidebar [data-section=settings]').click(); await page.locator('#tabs [data-tab=access]').click();
    await expect(page.locator('.key-row')).toHaveCount(1); await expect(page.locator('.access-codes')).toContainText('Осталось 10 из 10');
    await page.screenshot({ path: shot('access-settings.png') });
    await page.request.post('/api/test-idle');
    await page.locator('#refresh').click();
    await expect(page.locator('.entry-step')).toContainText('30 минут не было действий');
    await expect(page.locator('.key-row')).toHaveCount(0);
    await enter.click(); await expect(page.locator('.key-row')).toHaveCount(1);
    // Without the device one recovery code opens the cabinet once.
    await page.request.post('/api/test-idle'); await page.locator('#refresh').click();
    for (const spent of [false, true]) {
      await page.getByRole('button', { name: 'Ввести запасной код' }).click();
      await page.getByLabel('Запасной код').fill(codes[0].toLowerCase());
      if (!spent) await page.screenshot({ path: shot('access-recovery.png') });
      await page.getByRole('button', { name: 'Продолжить' }).click();
      if (spent) { await expect(page.getByRole('alert')).toHaveText('Запасной код не подошёл. Каждый код работает один раз.'); break; }
      await page.getByRole('button', { name: 'Позже' }).click();
      await expect(page.locator('.access-codes')).toContainText('Осталось 9 из 10');
      await page.request.post('/api/test-idle'); await page.locator('#refresh').click();
    }
    await page.getByRole('button', { name: 'Войти по ключу' }).click(); await enter.click();
    // New codes need a proof of their own, and the journal keeps every change.
    await page.getByRole('button', { name: 'Создать новые' }).click();
    await page.getByRole('button', { name: 'Подтвердить ключом' }).click();
    await expect(page.locator('#modal .key-codes li')).toHaveCount(10);
    expect(await page.locator('#modal .key-codes li').allInnerTexts()).not.toContain(codes[1]);
    await page.locator('#modal').getByRole('button', { name: 'Я сохранил коды' }).click();
    await expect(page.locator('.access-codes')).toContainText('Осталось 10 из 10');
    await page.locator('#tabs [data-tab=audit]').click();
    for (const action of ['Добавлен ключ входа', 'Вход по запасному коду', 'Новые запасные коды']) await expect(page.locator('#results')).toContainText(action);
  });

  test('the entry of the cabinet fits a phone', async ({ page }, info) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await withKey(page); await enterByKey(page, name => info.outputPath(name));
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    await page.locator('[data-more-menu]').click(); await page.locator('#more [data-section=settings]').click();
    await page.locator('#tabs [data-tab=access]').click();
    await expect(page.locator('.key-row')).toHaveCount(1); expect(await fits()).toBe(true);
    await page.screenshot({ path: info.outputPath('access-settings.png'), fullPage: true });
    // Half an hour later without a connection the figures leave the screen too.
    await page.route('**/api/admin/access', route => route.abort());
    await page.evaluate(() => { const later = Date.now() + 31 * 60000; Date.now = () => later; document.dispatchEvent(new Event('visibilitychange')); });
    await expect(page.locator('.key-row')).toHaveCount(0); await expect(page.getByRole('alert')).toContainText('Ответ сервера не получен');
    await page.unroute('**/api/admin/access'); await page.request.post('/api/test-idle'); await page.reload();
    await expect(page.getByRole('button', { name: 'Войти по ключу' })).toBeVisible(); expect(await fits()).toBe(true);
    await page.screenshot({ path: info.outputPath('access-enter.png') });
  });
});
