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
  test(automatic ? 'invitation link survives verification in a different browser' : 'ordinary signup waits for the copied word', async ({ browser, page }) => {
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
    await expect(page.locator('#join-error')).toContainText('Проверь почту');
    expect((await (await page.request.get('/api/auth/me')).json()).account).toBeNull();
    const verification = new URL((await (await page.request.get('/api/test-message/' + email)).json()).verificationUrl);
    const verified = await browser.newPage({ baseURL: new URL(page.url()).origin, viewport: { width: automatic ? 1440 : 375, height: 850 } });
    try {
      await verified.goto(verification.pathname + verification.hash);
      await finish(verified, email, password);
      const status = verified.locator('[role=status]');
      await expect(status).toContainText('Аккаунт создан');
      if (automatic) await expect(status).toContainText('Промокод HELLO применён');
      else await expect(status).not.toContainText('HELLO');
      await verified.goto('/');
      await verified.locator('#entry-continue').click();
      await expect(verified.locator('#entry-adult-yes')).toBeVisible();
      await verified.request.post('/api/auth/adult', { data: { confirm: true } });
      await openRewards(verified);
      const card = verified.locator('.progression-grant');
      if (!automatic) {
        await expect(verified.locator('.progression-empty')).toBeVisible();
        await expect(card).toHaveCount(0);
        const field = verified.locator('[data-promo-field=rewards]');
        await field.locator('input').fill(msg.promoCode);
        await field.locator('button').click();
        await expect(field.locator('[role=status]')).toContainText('30 спинов');
      }
      await expect(card).toHaveCount(1);
      await expect(card).toContainText('Промокод HELLO');
      await expect(card).toContainText('30 из 30');
      const response = verified.waitForResponse(r => r.url().endsWith('/api/promo/activate'));
      await verified.goto(invite.pathname + invite.hash);
      expect((await response).status()).toBe(200);
      await expect(card).toHaveCount(1);
      expect(new URL(verified.url()).hash).toBe('');
      await verified.goto('/mail.html');
      await verified.goto(invite.pathname + invite.hash);
      await expect(verified.locator('.entry-login-hint')).toContainText('Промокод HELLO применён');
      await openRewards(verified);
      await expect(card).toHaveCount(1);
    } finally { await verified.close(); }
  });
}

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
