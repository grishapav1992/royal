import { openPlayerMenu, selectEntryMode } from './entry-mode';
import { test, expect, type Page } from '@playwright/test';

const password = 'Royal-name-123!';
const takenMessage = 'Это имя уже занято. Выбери другое.';
const net = (page: Page) => page.evaluate(() => (window as any).royalDemo?.getNetworkState());
const state = (page: Page) => page.evaluate(() => (window as any).royalDemo.getState());

async function enter(page: Page, name?: string, url = '/') {
  await page.bringToFront();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  if (name) await selectEntryMode(page);
  await page.locator('#email').fill('name-' + crypto.randomUUID() + '@example.test');
  await page.locator('#password').fill(password);
  await page.locator('#login-button').click();
  await page.locator('#entry-adult-yes').click();
  if (name) {
    const availability = page.waitForResponse(response => response.url().endsWith('/api/auth/name-availability'));
    await page.locator('#game-name').fill(name);
    expect((await availability).ok()).toBe(true);
    await expect(page.locator('#game-name-status')).toHaveText('Имя свободно');
    await page.locator('#join-button').click();
  }
  await expect.poll(async () => (await net(page))?.status, { timeout: 30000 }).toBe('connected');
}

async function settings(page: Page) {
  await openPlayerMenu(page);
  await page.locator('#player-settings-button').click();
  await expect(page.locator('#name-dialog')).toBeVisible();
  return page.locator('#new-game-name');
}

test('unique club names persist and change live for other players and chat', async ({ browser }) => {
  test.setTimeout(110000);
  const ca = await browser.newContext(), cb = await browser.newContext();
  try {
    const a = await ca.newPage(), b = await cb.newPage();
    await enter(a, 'Moon_Cat7');
    await enter(b, 'Observer7', '/?room=' + (await net(a)).roomId);
    await expect(b.locator('#people-list')).toContainText('Moon_Cat7');
    const before = await state(a), initialNet = await net(a);
    await a.bringToFront();
    const input = await settings(a);
    await input.fill('');
    await input.pressSequentially('wasd');
    expect((await state(a)).x).toBeCloseTo(before.x, 0);
    expect((await state(a)).y).toBeCloseTo(before.y, 0);
    const save = a.locator('#name-form [type=submit]');
    await input.fill('x'.repeat(17));
    await save.click();
    await expect(a.locator('#name-error')).toContainText('16');
    await input.fill('<b>Маша ★</b>');
    await expect(a.locator('#new-game-name-status')).toContainText('английской');
    await input.fill('Secur1ty_07');
    await expect(a.locator('#new-game-name-status')).toHaveText(takenMessage);
    await save.click();
    await expect(a.locator('#name-error')).toHaveText(takenMessage);
    await input.fill('OBSERVER7');
    await expect(a.locator('#new-game-name-status')).toBeVisible();
    await expect(a.locator('#new-game-name-status')).toHaveText(takenMessage);
    await a.locator('#settings-character-selection [data-skin="7"]').click();
    await save.click();
    await expect(a.locator('#name-error')).toBeVisible();
    await expect(a.locator('#name-error')).toHaveText(takenMessage);
    await expect(b.locator('#people-list')).toContainText('Moon_Cat7');
    expect((await state(a)).skin).toBe(before.skin);
    await input.fill('Star-Fox7');
    await save.click();
    await expect(a.locator('#name-dialog')).toBeHidden();
    await expect.poll(async () => (await state(a)).skin).toBe(7);
    await expect.poll(async () => (await state(b)).remotePositions.find((p: any) => p.id === initialNet.selfId)?.skin).toBe(7);
    expect((await net(a)).selfId).toBe(initialNet.selfId);
    await expect(b.locator('#people-list')).toContainText('Star-Fox7');
    await a.locator('#chat-input').fill('Проверка нового имени');
    await a.locator('#chat-input').press('Enter');
    await b.bringToFront();
    await expect(b.locator('.chat-message').filter({ hasText: 'Проверка нового имени' }).locator('.chat-author')).toHaveText('Star-Fox7');
    await a.bringToFront();
    await a.reload({ waitUntil: 'domcontentloaded' });
    await selectEntryMode(a);
    await expect.poll(async () => (await net(a))?.status, { timeout: 30000 }).toBe('connected');
    await expect(a.locator('.profile-name')).toContainText('Star-Fox7');
    expect((await state(a)).skin).toBe(7);
    expect((await ca.request.post('/api/auth/profile', { data: { name: '' } })).status()).toBe(400);
    expect((await ca.request.post('/api/auth/profile', { headers: { Origin: 'https://other.example' }, data: { name: 'Other' } })).status()).toBe(403);
    await ca.request.post('/api/auth/logout');
    for (const path of ['profile', 'name-availability']) {
      expect((await ca.request.post('/api/auth/' + path, { data: { name: 'Other' } })).status()).toBe(401);
    }
  } finally { await ca.close(); await cb.close(); }
});

test('phone catalogue has a valid default, localized validation and cancel preserves the name', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await enter(page, undefined, '/?lang=en');
    const input = await settings(page);
    const original = await input.inputValue();
    expect(original).toMatch(/^Player_[0-9A-F]{8}$/);
    await input.fill('Foo__Bar');
    await expect(page.locator('#new-game-name-status')).toContainText('English letter');
    await input.fill('Royal_Staff');
    await expect(page.locator('#new-game-name-status')).toHaveText('This name is taken. Choose another one.');
    await page.locator('#name-form [type=submit]').tap();
    await expect(page.locator('#name-error')).toHaveText('This name is taken. Choose another one.');
    await input.fill('Mobile_7');
    await expect(page.locator('#new-game-name-status')).toHaveText('Name available');
    expect(await page.locator('#name-dialog').evaluate(el => el.scrollWidth <= el.clientWidth && el.clientWidth <= innerWidth)).toBe(true);
    await page.locator('#cancel-name').tap();
    await expect(await settings(page)).toHaveValue(original);
    await input.fill('Mobile_7');
    await page.locator('#name-form [type=submit]').tap();
    await expect(page.locator('#name-dialog')).toBeHidden();
    expect((await (await page.request.get('/api/auth/me')).json()).account.name).toBe('Mobile_7');
  } finally { await context.close(); }
});

test('a returning player can replace the migration suggestion before entering', async ({ page }) => {
  const signup = await page.request.post('/api/auth/login', {
    data: { email: 'return-' + crypto.randomUUID() + '@example.test', password },
  });
  const { account } = await signup.json();
  // Only the review flag is simulated. Session, age confirmation, validation and rename use the real API.
  await page.route('**/api/auth/me', async route => {
    const response = await route.fetch();
    const me = await response.json();
    await route.fulfill({ response, json: { ...me, account: { ...me.account, nameReview: true } } });
  }, { times: 1 });
  await page.goto('/');
  await selectEntryMode(page, 'casino');
  await page.locator('#entry-adult-yes').click();
  const field = page.locator('#review-name');
  await expect(field).toHaveValue(account.name);
  await field.fill('A-d_m1n-123');
  await page.locator('#review-name-form button').click();
  await expect(page.locator('#join-error')).toHaveText(takenMessage);
  await field.fill('New-Ranger9');
  await page.locator('#review-name-form button').click();
  await expect.poll(async () => (await net(page))?.status, { timeout: 30000 }).toBe('connected');
  expect((await (await page.request.get('/api/auth/me')).json()).account).toMatchObject({ name: 'New-Ranger9', id: account.id });
});

test('direct API requests reject staff names without changing the account', async ({ request }) => {
  const signup = await request.post('/api/auth/login', {
    data: { email: 'reserved-' + crypto.randomUUID() + '@example.test', password },
  });
  const { account } = await signup.json();
  for (const [path, name] of [['name-availability', 'Admin123'], ['character', 'SECURITY'], ['profile', 'Supp0rt_777']]) {
    const response = await request.post('/api/auth/' + path, { data: { skin: 4, name } });
    expect(response.status()).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'name_reserved', error: takenMessage });
  }
  expect((await (await request.get('/api/auth/me')).json()).account).toEqual(account);
});
