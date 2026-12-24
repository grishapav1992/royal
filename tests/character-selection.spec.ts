import { openPlayerMenu } from './entry-mode';
import { selectEntryMode } from './entry-mode';
import { test, expect, type Page } from '@playwright/test';
import { DEFAULT_APPEARANCE } from '../src/shared/appearance';
import { PLAYER_CHARACTERS } from '../src/shared/characters';

const password = 'Character-selection-123!';
const email = () => `character-selection-${crypto.randomUUID()}@example.test`;
const state = (page: Page) => page.evaluate(() => (window as any).royalDemo.getState());
const network = (page: Page) => page.evaluate(() => (window as any).royalDemo?.getNetworkState());
const savedAccount = async (page: Page) => {
  const response = await page.request.get('/api/auth/me');
  expect(response.ok()).toBe(true);
  return (await response.json()).account;
};

async function login(page: Page) {
  await page.goto('/', { waitUntil: 'commit' });
  await selectEntryMode(page);
  await expect(page.locator('#login-form')).toBeVisible({ timeout: 30000 });
  await page.getByLabel('Почта', { exact: true }).fill(email());
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.locator('#login-button').click();
  await page.locator('#entry-adult-yes').click();
  await expect(page.locator('#character-step')).toBeVisible();
}

async function expectConnected(page: Page) {
  await expect.poll(async () => (await network(page))?.status, { timeout: 30000 }).toBe('connected');
  await expect(page.locator('#join-dialog')).toBeHidden();
  await expect(page.locator('#chat-input')).toBeEnabled();
}

async function createAccount(page: Page, character: object) {
  const loginResponse = await page.request.post('/api/auth/login', { data: { email: email(), password } });
  expect(loginResponse.ok()).toBe(true);
  const characterResponse = await page.request.post('/api/auth/character', { data: character });
  expect(characterResponse.ok()).toBe(true);
  expect((await page.request.post('/api/auth/adult', { data: { confirm: true } })).ok()).toBe(true);
  await page.goto('/', { waitUntil: 'commit' });
  await selectEntryMode(page);
  await expectConnected(page);
}

async function openSettings(page: Page) {
  const profile = page.getByRole('button', { name: 'Профиль и настройки', exact: true });
  if (await profile.isVisible()) await profile.click();
  await openPlayerMenu(page);await page.getByRole('button', { name: 'Настройки игрока', exact: true }).click();
  await expect(page.locator('#name-dialog')).toBeVisible();
  await expect(page.locator('#settings-character-selection .character-choice')).toHaveCount(PLAYER_CHARACTERS.length);
  await expect(page.locator('.character-editor')).toHaveCount(0);
}

test('new account selects a ready-made character and keeps it after reloading', async ({ page }) => {
  await login(page);
  const selection = page.locator('#character-selection');
  await expect(selection.locator('.character-choice')).toHaveCount(PLAYER_CHARACTERS.length);
  await expect(page.locator('.character-editor')).toHaveCount(0);
  await expect.poll(() => selection.locator('img').evaluateAll(images =>
    images.every(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0),
  )).toBe(true);
  expect(await selection.locator('.character-grid').evaluate(grid => grid.scrollWidth <= grid.clientWidth)).toBe(true);
  for (const character of PLAYER_CHARACTERS) {
    await expect(selection.getByRole('button', { name: character.name, exact: true })).toHaveAttribute('data-skin', String(character.id));
  }
  await expect(selection.locator('[data-skin="6"]')).toHaveCount(0);
  await expect(selection.getByRole('button', { name: 'Эдди', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Игровое имя', { exact: true }).fill('Gus_Club');
  await selection.getByRole('button', { name: 'Гас', exact: true }).click();
  await expect(selection.locator('[aria-pressed="true"]')).toHaveCount(1);
  const responsePromise = page.waitForResponse(response => response.url().endsWith('/api/auth/character') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Войти в зал', exact: true }).click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toEqual({ skin: 12, name: 'Gus_Club' });
  await expectConnected(page);
  await expect.poll(async () => (await state(page)).skin).toBe(12);
  expect((await state(page)).texture).toBe('avatar-player-citizen-12');
  expect((await state(page)).appearance).toBe('');
  expect(await savedAccount(page)).toMatchObject({ skin: 12, name: 'Gus_Club', appearance: null });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await selectEntryMode(page);
  await expectConnected(page);
  await expect.poll(async () => (await state(page)).skin).toBe(12);
  expect((await state(page)).texture).toBe('avatar-player-citizen-12');
  await openSettings(page);
  await expect(page.locator('#settings-character-selection').getByRole('button', { name: 'Гас', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('settings replace the fixed character live without reconnecting', async ({ page }) => {
  await createAccount(page, { skin: 1, name: 'Lizzy-1' });
  // Use the clear recovery point so passing guards cannot shift the initial position.
  await openSettings(page);
  await page.locator('#recover-player').click();
  await expect(page.locator('#name-dialog')).toBeHidden();
  const beforeNetwork = await network(page);
  const beforeState = await state(page);
  const beforePortrait = await page.locator('#player-portrait img').getAttribute('src');
  await openSettings(page);
  const selection = page.locator('#settings-character-selection');
  await expect(selection.getByRole('button', { name: 'Лиззи', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await selection.getByRole('button', { name: 'Гас', exact: true }).click();
  await page.locator('#new-game-name').fill('Gus-12');
  const responsePromise = page.waitForResponse(response => response.url().endsWith('/api/auth/character') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toEqual({ skin: 12, name: 'Gus-12' });
  await expect(page.locator('#name-dialog')).toBeHidden();
  await expect.poll(async () => (await state(page)).skin).toBe(12);
  expect((await state(page)).texture).toBe('avatar-player-citizen-12');
  expect((await state(page)).appearance).toBe('');
  expect((await network(page)).selfId).toBe(beforeNetwork.selfId);
  expect((await network(page)).roomId).toBe(beforeNetwork.roomId);
  expect((await state(page)).x).toBeCloseTo(beforeState.x, 0);
  expect((await state(page)).y).toBeCloseTo(beforeState.y, 0);
  await expect.poll(() => page.locator('#player-portrait img').getAttribute('src')).not.toBe(beforePortrait);
  expect(await savedAccount(page)).toMatchObject({ skin: 12, name: 'Gus-12', appearance: null });
  await openSettings(page);
  await expect(selection.getByRole('button', { name: 'Гас', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('renaming a legacy custom character preserves its appearance', async ({ page }) => {
  const appearance = { ...DEFAULT_APPEARANCE, body: 1, hair: 3, tattoo: 5 };
  await createAccount(page, { appearance, name: 'OldLook' });
  await expect.poll(async () => JSON.parse((await state(page)).appearance || '{}')).toEqual(appearance);
  const beforeTexture = (await state(page)).texture;
  await openSettings(page);
  await expect(page.locator('#settings-character-selection .character-choice[aria-pressed="true"]')).toHaveCount(0);
  await page.locator('#settings-character-selection').getByRole('button', { name: 'Гас', exact: true }).click();
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(page.locator('#name-dialog')).toBeHidden();
  expect(JSON.parse((await state(page)).appearance)).toEqual(appearance);
  await openSettings(page);
  await expect(page.locator('#settings-character-selection .character-choice[aria-pressed="true"]')).toHaveCount(0);
  await page.locator('#new-game-name').fill('NewName');
  const characterRequests: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/auth/character')) characterRequests.push(request.url());
  });
  const responsePromise = page.waitForResponse(response => response.url().endsWith('/api/auth/profile') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toEqual({ name: 'NewName' });
  await expect(page.locator('#name-dialog')).toBeHidden();
  expect(characterRequests).toEqual([]);
  expect(await savedAccount(page)).toMatchObject({ skin: 0, name: 'NewName', appearance });
  expect(JSON.parse((await state(page)).appearance)).toEqual(appearance);
  expect((await state(page)).texture).toBe(beforeTexture);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await selectEntryMode(page);
  await expectConnected(page);
  await expect.poll(async () => JSON.parse((await state(page)).appearance || '{}')).toEqual(appearance);
  expect((await state(page)).texture).toBe(beforeTexture);
});

test('explicitly choosing Eddie replaces a legacy custom character with skin zero', async ({ page }) => {
  const appearance = { ...DEFAULT_APPEARANCE, body: 2, top: 5, glasses: 1 };
  await createAccount(page, { appearance, name: 'CustomGuest' });
  await expect.poll(async () => (await state(page)).texture).toMatch(/^avatar-player-avatar-v1-/);
  await openSettings(page);
  const selection = page.locator('#settings-character-selection');
  await expect(selection.locator('.character-choice[aria-pressed="true"]')).toHaveCount(0);
  await selection.getByRole('button', { name: 'Эдди', exact: true }).click();
  await expect(selection.getByRole('button', { name: 'Эдди', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const responsePromise = page.waitForResponse(response => response.url().endsWith('/api/auth/character') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toEqual({ skin: 0, name: 'CustomGuest' });
  await expect(page.locator('#name-dialog')).toBeHidden();
  await expect.poll(async () => (await state(page)).texture).toBe('avatar-player-citizen-0');
  expect((await state(page)).appearance).toBe('');
  expect(await savedAccount(page)).toMatchObject({ skin: 0, name: 'CustomGuest', appearance: null });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await selectEntryMode(page);
  await expectConnected(page);
  await expect.poll(async () => (await state(page)).texture).toBe('avatar-player-citizen-0');
  expect((await state(page)).appearance).toBe('');
});
