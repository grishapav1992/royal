import { test, expect, type Page } from '@playwright/test';
import { state, overview, login, walk, screenPoint } from './play-helpers';
import { selectEntryMode } from './entry-mode';
import { HOLIDAY_FOYER } from '../src/game/holidayLayout';
// Living floors: furniture, staff, Moscow-time windows and clocks in the connected host.
const SHOTS = process.env.STREET_PLAY_SHOTS || '';
test.use({ deviceScaleFactor: 2 });
const life = async (page: Page) => (await state(page)).floorLife;
async function reopen(page: Page, query: string) {
  await page.goto('/?lang=ru&' + query);
  await selectEntryMode(page, 'club');
  await expect.poll(async () => (await state(page)).online, { timeout: 30000 }).toBe(true);
}
test('floor 1 life', async ({ page }, info) => {
  test.skip(!!process.env.FLOOR && process.env.FLOOR !== '1', 'floor 1 only');
  test.setTimeout(400000);
  const errors: string[] = []; page.on('pageerror', e => { errors.push(e.message); console.log('PAGEERROR', e.message); });
  const p = info.project.name, mobile = p === 'mobile';
  await login(page, 'floors-survey', 3);
  await reopen(page, 'floor-clock=20000&street-time=day');
  await overview(page, false);
  const s = await life(page);
  expect(Object.keys(s.staff).sort()).toEqual(['cleaner', 'dancer-0', 'dancer-1', 'doorman', 'pianist', 'visitor-0', 'visitor-1', 'waiter']);
  expect(s.evening).toBe(0);
  expect(s.clock).toMatch(/^\d\d:\d\d$/);
  await walk(page, 805, 650, 30);
  await page.waitForTimeout(3000);
  const salon = await life(page);
  expect(salon.staff.pianist.tag).toBe('play');
  expect(salon.notes).toBeGreaterThan(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f1-salon.png` });
  if (!mobile) {
    await overview(page, true); await page.waitForTimeout(1200);
    if (SHOTS) await page.locator('#game canvas').screenshot({ path: `${SHOTS}/${p}-f1-overview-day.png` });
    await overview(page, false);
    await walk(page, 1300, 1230, 30); await walk(page, 2300, 1010, 30);
    await page.waitForTimeout(1500);
    if (HOLIDAY_FOYER) {
      expect((await life(page)).drops).toBe(0);
      await page.keyboard.press('e');
      const chest = page.locator('#holiday-chest');
      await expect(chest).toBeVisible();
      await expect(chest).toContainText('Бесплатная попытка сохранена.');
      await chest.locator('[data-close]').click();
    } else expect((await life(page)).drops).toBeGreaterThan(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f1-foyer.png` });
    await reopen(page, 'street-time=evening');
    await overview(page, true); await page.waitForTimeout(2500);
    expect((await life(page)).evening).toBe(1);
    if (SHOTS) await page.locator('#game canvas').screenshot({ path: `${SHOTS}/${p}-f1-overview-evening.png` });
  }
    expect(errors).toEqual([]);
});

const doors: Record<string, { x: number; y: number }> = { tables: { x: 900, y: 107 }, github: { x: 800, y: 107 } };
async function goTo(page: Page, hall: string) {
  for (let attempt = 0; attempt < 4 && (await state(page)).hall !== hall; attempt++) {
    if (attempt % 2 === 0) { await overview(page, true); await page.locator(`[data-floor-target="${hall}"]`).click(); }
    else { await overview(page, true); const door = await screenPoint(page, doors[hall]); await page.mouse.click(door.x, door.y); }
    try { await expect.poll(async () => (await state(page)).hall, { timeout: 25000 }).toBe(hall); } catch { /* retry */ }
  }
  await expect.poll(async () => (await state(page)).hall).toBe(hall);
}
test('floor 2 life', async ({ page }, info) => {
  test.skip(!!process.env.FLOOR && process.env.FLOOR !== '2', 'floor 2 only');
  test.setTimeout(400000);
  const errors: string[] = []; page.on('pageerror', e => { errors.push(e.message); console.log('PAGEERROR', e.message); });
  const p = info.project.name, mobile = p === 'mobile';
  await login(page, 'floors-survey2', 5);
  await reopen(page, 'floor-clock=20000&street-time=day');
  await goTo(page, 'tables');
  await overview(page, true); await page.waitForTimeout(2000);
  if (SHOTS) await page.locator('#game canvas').screenshot({ path: `${SHOTS}/${p}-f2-overview.png` });
  const s = await life(page);
  expect(s.hall).toBe('tables');
  expect(Object.keys(s.staff)).toEqual(['gardener']);
  expect(s.clock).toMatch(/^\d\d:\d\d$/);
  await overview(page, false);
  if (mobile) { await page.waitForTimeout(1500); if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f2-entry.png` }); }
  else {
    await walk(page, 900, 760, 30); await walk(page, 500, 620, 30); await page.waitForTimeout(1000);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f2-billiards.png` });
    await walk(page, 900, 760, 30); await walk(page, 1050, 780, 30); await walk(page, 1400, 1085, 30); await page.waitForTimeout(1500);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f2-library.png` });
    await walk(page, 1050, 780, 30); await walk(page, 1600, 700, 30); await walk(page, 2100, 700, 30); await walk(page, 2700, 700, 30); await page.waitForTimeout(1500);
    expect((await life(page)).drops).toBeGreaterThan(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f2-garden-a.png` });
    await walk(page, 3450, 700, 30); await page.waitForTimeout(1500);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f2-garden-b.png` });
    await walk(page, 4300, 760, 30); await page.waitForTimeout(1500);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f2-garden-c.png` });
  }
    expect(errors).toEqual([]);
});
test('floor 3 life', async ({ page }, info) => {
  test.skip(!!process.env.FLOOR && process.env.FLOOR !== '3', 'floor 3 only');
  test.setTimeout(400000);
  const errors: string[] = []; page.on('pageerror', e => { errors.push(e.message); console.log('PAGEERROR', e.message); });
  const p = info.project.name, mobile = p === 'mobile';
  await login(page, 'floors-survey3', 2);
  await reopen(page, 'floor-clock=20000&street-time=evening');
  await goTo(page, 'tables'); await goTo(page, 'github');
  await overview(page, true); await page.waitForTimeout(2000);
  if (SHOTS) await page.locator('#game canvas').screenshot({ path: `${SHOTS}/${p}-f3-overview.png` });
  const s = await life(page);
  expect(s.hall).toBe('github');
  expect(Object.keys(s.staff).sort()).toEqual(['hostess', 'sommelier']);
  await overview(page, false);
  if (mobile) { await page.waitForTimeout(1500); if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f3-entry.png` }); }
  else {
    await walk(page, 900, 760, 30); await walk(page, 500, 520, 30); await page.waitForTimeout(1200);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f3-welcome.png` });
    await walk(page, 900, 760, 30); await walk(page, 1800, 760, 30); await walk(page, 2600, 760, 30); await page.waitForTimeout(1200);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f3-salon.png` });
    await walk(page, 2850, 760, 30); await walk(page, 3250, 1010, 30); await page.waitForTimeout(1200);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${p}-f3-trophies.png` });
  }
    expect(errors).toEqual([]);
});
test('reduced motion keeps the staff still', async ({ page }, info) => {
  test.skip(!!process.env.FLOOR && process.env.FLOOR !== 'rm', 'reduced motion only');
  test.setTimeout(200000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await login(page, 'floors-still', 1);
  await overview(page, false);
  const a = await life(page); await page.waitForTimeout(3000); const b = await life(page);
  expect(b.reducedMotion).toBe(true);
  expect(b.drops).toBe(0); expect(b.notes).toBe(0);
  for (const id of Object.keys(a.staff)) { expect(b.staff[id].x).toBe(a.staff[id].x); expect(b.staff[id].y).toBe(a.staff[id].y); }
});
test('staff hold their items in hand', async ({ page }, info) => {
  test.skip(!!process.env.FLOOR && process.env.FLOOR !== 'held', 'held items only');
  test.skip(info.project.name === 'mobile', 'one desktop walk through the three floors');
  test.setTimeout(600000);
  const errors: string[] = []; page.on('pageerror', e => { errors.push(e.message); console.log('PAGEERROR', e.message); });
  const p = info.project.name;
  // Wait beside a stop until the worker arrives; take a close crop while walking in and while working there.
  const meet = async (id: string, stop: { x: number; y: number }, stand: { x: number; y: number }, mode: 'work' | 'idle', name: string) => {
    await walk(page, stand.x, stand.y, 30);
    let walked = false;
    await expect.poll(async () => {
      const pose = (await life(page)).staff[id]!, near = Math.hypot(pose.x - stop.x, pose.y - stop.y);
      if (!walked && pose.mode === 'walk' && near < 260 && SHOTS) { walked = true; await shot(pose, `${name}-walk`); }
      return pose.mode === mode && near < 4;
    }, { timeout: 240000, intervals: [400] }).toBe(true);
    await page.waitForTimeout(700);
    await shot((await life(page)).staff[id]!, name);
  };
  const shot = async (pose: { x: number; y: number }, name: string) => {
    if (!SHOTS) return;
    const at = await screenPoint(page, pose);
    await page.screenshot({ path: `${SHOTS}/${p}-held-${name}.png`, clip: { x: at.x - 110, y: at.y - 170, width: 220, height: 210 } });
  };
  await login(page, 'floors-held', 4);
  await reopen(page, 'street-time=day');
  await overview(page, false);
  const first = await life(page);
  expect(first.held).toEqual({ waiter: 'tray-drinks', cleaner: 'mop' });
  await walk(page, 805, 650, 30); await walk(page, 1300, 1230, 30); await walk(page, 2300, 1010, 30);
  await meet('waiter', { x: 2520, y: 1040 }, { x: 2440, y: 1120 }, 'idle', 'waiter');
  await meet('cleaner', { x: 2450, y: 1180 }, { x: 2360, y: 1120 }, 'work', 'cleaner');
  expect((await life(page)).staff.cleaner!.tag).toBe('mop');
  await goTo(page, 'tables'); await overview(page, false);
  expect((await life(page)).held).toEqual({ gardener: 'can' });
  await walk(page, 1600, 700, 30); await walk(page, 2100, 700, 30);
  await meet('gardener', { x: 2650, y: 960 }, { x: 2790, y: 985 }, 'work', 'gardener');
  await goTo(page, 'github'); await overview(page, false);
  expect((await life(page)).held).toEqual({ sommelier: 'tray-flutes' });
  await walk(page, 900, 760, 30);
  await meet('sommelier', { x: 900, y: 560 }, { x: 1040, y: 585 }, 'idle', 'sommelier');
  expect(errors).toEqual([]);
});
