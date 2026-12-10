import { test, expect, type Page } from '@playwright/test';
import { login, screenPoint, state, walk } from './play-helpers';
import { selectEntryMode } from './entry-mode';
// The salon pianist plays a programme of pieces, can be shoved off the bench and stands sad beside it.
const SHOTS = process.env.PIANIST_SHOTS || '';
const pianist = async (page: Page) => (await state(page)).floorLife?.pianist ?? {};
for (const mobile of [false, true]) test(`guest shoves the pianist off the bench on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
  test.setTimeout(150000);
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await login(page, 'pianist-push', 2);
  // Twenty seconds into the first set the pianist sits at the piano in the middle of a piece.
  await page.goto('/?lang=ru&floor-clock=20000&street-time=day');
  await selectEntryMode(page, 'club');
  await expect.poll(async () => (await state(page)).online, { timeout: 30000 }).toBe(true);
  // The title of the piece shows over the piano for a few seconds once the hall opens.
  await expect.poll(async () => (await pianist(page)).caption ?? "", { timeout: 8000 }).toMatch(/^♪ .+ · «.+»$/);
  if (!mobile) await walk(page, 805, 640, 30);
  await expect.poll(async () => (await pianist(page)).mood, { timeout: 15000 }).toBe('play');
  expect((await pianist(page)).piece).not.toBe('');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${mobile ? 'mobile' : 'desktop'}-1-playing.png` });

  // ACTIVITIES.piano.bounds; the shared module pulls in translations the test runner cannot load.
  const { x, y, w, h } = { x: 750, y: 400, w: 110, h: 60 };
  if (mobile) { await page.locator('#room-overview').click(); await page.waitForTimeout(1500); }
  const keys = page.locator('#piano-keys [data-note="60"]');
  for (let attempt = 0; attempt < 3 && !(await keys.isVisible()); attempt++) {
    const point = await screenPoint(page, { x: x + w / 2, y: y + h / 2 });
    await page.mouse.click(point.x, point.y);
    await keys.waitFor({ timeout: 10000 }).catch(async () => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${mobile ? 'mobile' : 'desktop'}-miss-${attempt}.png` }); });
  }
  await expect(keys).toBeEnabled({ timeout: 10000 });
  await expect.poll(async () => (await pianist(page)).away, { timeout: 10000 }).toBe(true);
  const shoved = await pianist(page);
  expect(['Эй! Я же играл!', 'Ну вот, опять без работы…', 'Эх… А я так хорошо начал.', 'Аккуратнее, это мой рояль…']).toContain(shoved.line);
  expect(shoved.tune).toBe(-1);
  await expect.poll(async () => (await pianist(page)).mood, { timeout: 10000 }).toBe('sad');
  const sad = await state(page);
  expect(sad.floorLife.staff.pianist).toMatchObject({ tag: 'sad', facing: 'right', mode: 'idle' });
  // The guest's own notes still sound while the pianist stands aside.
  await page.keyboard.down('a');
  await expect.poll(() => page.evaluate(() => (window as any).royalDemo.getActivities().notes)).toContain(60);
  await page.keyboard.up('a');
  if (SHOTS) {
    const png = await page.locator('#game canvas').evaluate(canvas => new Promise<string>(resolve => requestAnimationFrame(() => resolve((canvas as HTMLCanvasElement).toDataURL('image/png')))));
    const { writeFile } = await import('node:fs/promises');
    await writeFile(`${SHOTS}/${mobile ? 'mobile' : 'desktop'}-2-sad-canvas.png`, Buffer.from(png.split(',')[1]!, 'base64'));
    await page.screenshot({ path: `${SHOTS}/${mobile ? 'mobile' : 'desktop'}-2-sad.png` });
  }

  await page.locator('#shared-close').click();
  await expect.poll(async () => (await pianist(page)).away, { timeout: 10000 }).toBe(false);
  await expect.poll(async () => (await pianist(page)).mood, { timeout: 10000 }).toBe('play');
  expect((await state(page)).floorLife.staff.pianist.tag).toBe('play');
  // Step off the piano entry: the server keeps a closed page's guest standing there for reconnection.
  await page.keyboard.down('s'); await page.waitForTimeout(800); await page.keyboard.up('s');
  expect(errors).toEqual([]);
});
