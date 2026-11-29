import { test, expect, type Page } from '@playwright/test';
import { state, screenPoint, walk, overview, login } from './play-helpers';

// Spots from the shared obstacle map: a low cabinet on the first floor and a game table on the second.
const JUMP = { hall: 'arcade', start: { x: 350, y: 948 }, behind: 870 };
const SLIDE = { hall: 'tables', start: { x: 1549, y: 930 }, behind: 853 };
const doors: Record<string, { x: number; y: number }> = { tables: { x: 900, y: 107 } };

async function goTo(page: Page, hall: string) {
  for (let attempt = 0; attempt < 4 && (await state(page)).hall !== hall; attempt++) {
    if (attempt % 2 === 0) { await overview(page, true); await page.locator(`[data-floor-target="${hall}"]`).click(); }
    else { await overview(page, true); const door = await screenPoint(page, doors[hall]); await page.mouse.click(door.x, door.y); }
    try { await expect.poll(async () => (await state(page)).hall, { timeout: 25000 }).toBe(hall); } catch { /* the route stalled; try the door */ }
  }
  await expect.poll(async () => (await state(page)).hall).toBe(hall);
  await overview(page, false);
}
/** Stand just below the obstacle and face it: the last step of the walk points up. */
async function faceUp(page: Page, point: { x: number; y: number }) {
  await walk(page, point.x, point.y + 50);
  await walk(page, point.x, point.y, 6);
  await expect.poll(async () => (await state(page)).facing).toBe('up');
  await expect.poll(async () => (await state(page)).moving).toBe(false);
}
async function leap(page: Page, kind: 'jump' | 'slide', mobile: boolean) {
  if (mobile) { await page.locator(`[data-leap="${kind}"]`).tap(); return; }
  await page.locator('#game').focus();
  await page.keyboard.press(kind === 'jump' ? 'Space' : 'Shift+KeyC');
}
async function crossed(page: Page, behind: number) {
  // The client lands at once; the server must accept the same landing, and it must stay there.
  await expect.poll(async () => { const s = await state(page); return Math.max(s.y, s.serverY ?? 1e9); }, { timeout: 8000 }).toBeLessThan(behind);
  await page.waitForTimeout(1500);
  const s = await state(page);
  expect(s.y).toBeLessThan(behind); expect(s.serverY).toBeLessThan(behind);
}

test('players jump over low cabinets and slide under game tables', async ({ page }, info) => {
  test.setTimeout(300000);
  const mobile = info.project.name === 'mobile';
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await login(page, 'leap-play', 3);
  await overview(page, false);
  const buttons = page.locator('#leap-controls');
  if (mobile) {
    await expect(buttons).toBeVisible();
    // On phones the buttons sit on the bottom strip beside the emotes, clear of the floor above them.
    const bar = (await buttons.boundingBox())!, emotes = (await page.locator('#emote-toggle').boundingBox())!;
    expect(Math.abs(bar.y + bar.height - (emotes.y + emotes.height))).toBeLessThan(4);
  } else await expect(buttons).toBeHidden();
  expect((await state(page)).hall).toBe(JUMP.hall);
  await faceUp(page, JUMP.start);
  await leap(page, 'jump', mobile);
  await crossed(page, JUMP.behind);
  await goTo(page, SLIDE.hall);
  await faceUp(page, SLIDE.start);
  await leap(page, 'slide', mobile);
  await crossed(page, SLIDE.behind);
  expect(errors).toEqual([]);
});
