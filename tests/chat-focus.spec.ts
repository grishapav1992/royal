import { test, expect, type Page } from '@playwright/test';
import { openRoomChat, roomState, selectEntryMode } from './entry-mode';

const position = async (page: Page) => { const s = await roomState(page); return { x: s.x as number, y: s.y as number }; };
const distance = async (page: Page, from: { x: number; y: number }) => { const p = await position(page); return Math.hypot(p.x - from.x, p.y - from.y); };
const settle = (page: Page) => expect.poll(async () => (await roomState(page)).moving, { timeout: 10000 }).toBe(false);

async function worldPoint(page: Page, x: number, y: number) {
  const box = (await page.locator('#game canvas').boundingBox())!, { view } = await roomState(page);
  return { x: box.x + (x - view.x) * view.zoom * box.width / view.width, y: box.y + (y - view.y) * view.zoom * box.height / view.height };
}

/** One click on the free floor, whichever of the two points is farther from the player. */
async function walkByClick(page: Page, reason: string) {
  await settle(page);
  const from = await position(page), x = Math.abs(from.x - 420) > Math.abs(from.x - 560) ? 420 : 560;
  const point = await worldPoint(page, x, 570);
  await page.mouse.click(point.x, point.y);
  await expect.soft.poll(() => distance(page, from), { message: reason, timeout: 4000 }).toBeGreaterThan(30);
}

test('the character obeys again after any chat control was used', async ({ page, baseURL }) => {
  const headers = { Origin: baseURL! };
  const login = await page.request.post('/api/auth/login', { data: { email: `chat-focus-${crypto.randomUUID()}@example.test`, password: 'Local-chat-focus-123!' }, headers });
  expect(login.ok(), await login.text()).toBe(true);
  await page.request.post('/api/auth/adult', { data: { confirm: true }, headers });
  await page.request.post('/api/auth/character', { data: { skin: 0 }, headers });
  await page.goto('/?mode=club&lang=ru', { waitUntil: 'domcontentloaded' });
  await selectEntryMode(page);
  await page.waitForFunction(() => (window as any).royalDemo?.isWorldLoaded?.(), undefined, { timeout: 60000 });
  await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 40000 });
  await expect.poll(async () => (await roomState(page)).locked, { timeout: 40000 }).toBe(false);
  await openRoomChat(page);
  const input = page.locator('#chat-input'), tab = page.locator('[data-chat-tab="casino"]');

  await test.step('a clicked chat tab, then the floor', async () => {
    await tab.click();
    await walkByClick(page, 'floor click after a chat tab');
  });
  await test.step('a clicked chat tab, then the keyboard', async () => {
    await tab.click(); await settle(page);
    const from = await position(page), key = from.x > 490 ? 'a' : 'd';
    await page.keyboard.down(key);
    await expect.soft.poll(() => distance(page, from), { message: 'keyboard after a chat tab', timeout: 4000 }).toBeGreaterThan(30);
    await page.keyboard.up(key);
  });
  await test.step('typing never moves the character, the floor returns control', async () => {
    await settle(page); await input.click();
    const from = await position(page);
    await page.keyboard.type('wasd dd', { delay: 60 });
    expect(await input.inputValue()).toBe('wasd dd');
    expect(await distance(page, from)).toBeLessThan(2);
    await walkByClick(page, 'floor click after typing');
    await expect(input).not.toBeFocused(); await expect(input).toHaveValue('wasd dd');
    await input.fill('');
  });
  await test.step('the sticker panel, then the floor', async () => {
    await page.locator('#chat-media-toggle').click();
    await page.locator('[data-chat-pack="duck"]').click();
    await walkByClick(page, 'floor click after the sticker panel');
    await expect(page.locator('#chat-media-panel')).toBeHidden();
  });
  await test.step('a field disabled while focused, then the floor', async () => {
    // Browsers may drop the focus of a disabled field without a blur event.
    await input.click();
    await input.evaluate((element: HTMLInputElement) => { element.disabled = true; });
    await page.waitForTimeout(100);
    await input.evaluate((element: HTMLInputElement) => { element.disabled = false; });
    await walkByClick(page, 'floor click after a disabled field');
  });
  await test.step('Space still presses a chat button reached from the keyboard', async () => {
    await settle(page); await input.click();
    for (let i = 0; i < 12 && !(await tab.evaluate(element => element === document.activeElement)); i++) await page.keyboard.press('Shift+Tab');
    await expect(tab).toBeFocused();
    await openRoomChat(page); await page.keyboard.press('Space');
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  });
});
