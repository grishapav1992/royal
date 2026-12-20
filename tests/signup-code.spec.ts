import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const folder = 'artifacts/work/signup-code', password = 'RoyalCode2026!';
const address = () => `signup-${crypto.randomUUID()}@example.test`;
async function letters(email: string) {
  const lines = (await readFile(folder + '/outbox.jsonl', 'utf8').catch(() => '')).split('\n').filter(Boolean);
  return lines.map(line => JSON.parse(line) as { to: string; subject: string; text: string }).filter(letter => letter.to === email);
}
const codeIn = (letter: { text: string }) => /^\d{6}$/m.exec(letter.text)![0];
async function signIn(page: Page, email: string, secret = password) {
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(secret);
  await page.locator('#login-button').click();
}
async function register(page: Page, email: string) {
  await signIn(page, email);
  await expect(page.locator('#signup-code')).toBeFocused();
  await page.locator('#signup-code').fill(codeIn((await letters(email))[0]));
  await page.locator('#signup-code-form button').click();
  await expect(page.locator('#entry-adult-yes')).toBeVisible();
}
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('a new player confirms the email with six digits, an existing one signs in by password', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const email = address();
  await page.goto('/');
  await signIn(page, email);
  await expect(page.getByRole('heading', { name: 'Подтверди почту' })).toBeVisible();
  await expect(page.locator('.signup-code [role="status"]')).toHaveText(`Код отправлен на ${email}. Проверь и папку «Спам».`);
  await expect(page.locator('#signup-code-send')).toBeDisabled();
  await expect(page.locator('.entry-resend-timer')).toHaveText(/^Новый код через (1:00|0:\d\d)$/);
  await page.screenshot({ path: folder + '/desktop.png' });
  const sent = await letters(email);
  expect(sent).toHaveLength(1);
  expect(sent[0].subject).toBe('Код для регистрации в «Рояле»');
  const code = codeIn(sent[0]);
  await page.locator('#signup-code').fill('12');
  await page.locator('#signup-code').press('Enter');
  await expect(page.locator('.signup-code [role="alert"]')).toHaveText('Введи 6 цифр из письма.');
  await page.locator('#signup-code').fill(code === '000000' ? '000001' : '000000');
  await page.locator('#signup-code').press('Enter');
  await expect(page.locator('.signup-code [role="alert"]')).toHaveText('Код неверный или устарел. Проверь его или запроси новый.');
  await page.screenshot({ path: folder + '/desktop-wrong.png' });
  // Going back keeps the address, and asking again within a minute returns to the same letter.
  await page.locator('.entry-back').click();
  await expect(page.locator('#email')).toHaveValue(email);
  await signIn(page, email);
  await expect(page.locator('#signup-code')).toBeVisible();
  expect(await letters(email)).toHaveLength(1);
  await page.locator('#signup-code').fill(code);
  await page.locator('#signup-code').press('Enter');
  await expect(page.locator('#entry-adult-yes')).toBeVisible();
  await page.reload();
  await expect(page.locator('.entry-account-text span')).toHaveText(email);
  await page.locator('.entry-switch-account').click();
  await signIn(page, email);
  await expect(page.locator('#entry-adult-yes')).toBeVisible();
  expect(await letters(email)).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('a new letter can be requested when the minute is over', async ({ page }) => {
  await page.clock.install();
  await page.goto('/');
  await signIn(page, address());
  await expect(page.locator('#signup-code-send')).toBeDisabled();
  await page.clock.fastForward(61_000);
  await expect(page.locator('#signup-code-send')).toBeEnabled();
  await expect(page.locator('.entry-resend-timer')).toHaveText('');
  // The server keeps real time, so its answer about the next letter is given here.
  let answer = { status: 403, headers: { 'Retry-After': '60' }, json: { error: 'Мы отправили код на почту. Введи его, чтобы создать аккаунт.', code: 'signup_code_required' } };
  await page.route('**/api/auth/login', route => route.fulfill(answer));
  await page.locator('#signup-code-send').click();
  // The button is also off while the request runs: the countdown shows that the answer has arrived.
  await expect(page.locator('.entry-resend-timer')).toHaveText(/^Новый код через (1:00|0:\d\d)$/);
  await expect(page.locator('.signup-code [role="alert"]')).toBeHidden();
  await page.clock.fastForward(61_000);
  answer = { status: 429, headers: { 'Retry-After': '1500' }, json: { error: 'На эту почту отправлено слишком много кодов. Попробуй позже.', code: 'signup_code_limited' } };
  await page.locator('#signup-code-send').click();
  await expect(page.locator('.signup-code [role="alert"]')).toHaveText('На эту почту отправлено слишком много кодов. Попробуй позже.');
  await expect(page.locator('.entry-resend-timer')).toHaveText(/^Новый код через 2[45]:\d\d$/);
});

for (const [name, viewport] of [['phone', { width: 375, height: 667 }], ['landscape', { width: 740, height: 360 }]] as const) {
  test(`the code step fits a ${name} screen in English`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport, isMobile: true, hasTouch: true, locale: 'en-US' });
    const page = await context.newPage(), email = address();
    await page.goto('/?lang=en');
    await signIn(page, email);
    await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible();
    await expect(page.locator('.signup-code')).not.toContainText(/[а-яё]/i);
    expect(await noSideScroll(page)).toBe(true);
    await page.screenshot({ path: `${folder}/${name}.png`, fullPage: true });
    const [letter] = await letters(email);
    expect(letter.subject).toBe('Your Royal sign-up code');
    await page.locator('#signup-code').fill(codeIn(letter));
    await page.locator('#signup-code-form button').tap();
    await expect(page.locator('#entry-adult-yes')).toBeVisible();
    await context.close();
  });
}

test('a forgotten password is replaced with a code from the letter', async ({ page }) => {
  const email = address(), replacement = 'RoyalChanged2026!';
  await page.goto('/');
  await register(page, email);
  await page.request.post('/api/auth/logout', { data: {} });
  await page.reload();
  await page.locator('#email').fill(email);
  await page.locator('.login-recovery-link').click();
  await expect.poll(async () => (await letters(email)).length).toBe(2);
  const letter = (await letters(email))[1];
  expect(letter.subject).toBe('Код для смены пароля в «Рояле»');
  await page.locator('#recovery-code').fill(codeIn(letter));
  await page.locator('#recovery-code').press('Enter');
  await page.locator('#recovery-password').fill(replacement);
  await page.locator('#recovery-confirmation').fill(replacement);
  await page.locator('#recovery-confirmation').press('Enter');
  await expect(page.locator('#join-error')).toHaveText('Пароль изменён. Войди с новым паролем.');
  await page.locator('#password').fill(replacement);
  await page.locator('#login-button').click();
  await expect(page.locator('#entry-adult-yes')).toBeVisible();
});

test('the sign-in dialog inside the club asks for the code too', async ({ page }) => {
  await page.goto('/?mode=casino');
  await register(page, address());
  await page.request.post('/api/auth/adult', { data: { confirm: true } });
  await page.reload();
  await expect(page.locator('#entry-continue')).toBeVisible();
  // The session ends between the entry page and the club, so the club shows its own sign-in.
  await page.context().clearCookies();
  await page.locator('#entry-continue').click();
  const email = address();
  await expect(page.locator('dialog#join-dialog #login-form')).toBeVisible({ timeout: 40000 });
  await signIn(page, email);
  const dialog = page.locator('dialog.password-recovery');
  await expect(dialog.locator('#signup-code')).toBeFocused();
  await page.screenshot({ path: folder + '/club-dialog.png' });
  await dialog.locator('#signup-code').fill(codeIn((await letters(email))[0]));
  await dialog.locator('#signup-code').press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 40000 });
});
