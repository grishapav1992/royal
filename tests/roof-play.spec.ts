import { test, expect } from '@playwright/test';
import { state, screenPoint, tap, walk, climbToRoof, login, toStreet } from './play-helpers';

const SHOTS = process.env.STREET_PLAY_SHOTS || '';
test('roof: a bench without snowballs or fireworks', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await login(page, 'roof-play', 5);
  await toStreet(page);
  await expect(page.locator('.local-label')).toHaveAttribute('data-status', 'connected', { timeout: 25000 });
  await climbToRoof(page, info.project.name === 'mobile');
  await expect(page.locator('#roof-play-bar')).toBeHidden();
  await expect(page.locator('#roof-snow-fight, #roof-snow-pick, #roof-snow-throw, #roof-firework')).toHaveCount(0);
  // Sit on the left roof bench and stand up again.
  await walk(page, 895, 1022);
  const bench = await screenPoint(page, { x: 895, y: 950 });
  await tap(page, bench.x, bench.y);
  await expect.poll(async () => (await state(page)).seat, { timeout: 15000 }).toMatch(/^roof-bench-0-/);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-roof-bench.png` });
  await page.locator('#roof-stand').click();
  await expect.poll(async () => (await state(page)).seat).toBe('');
  await expect(page.locator('#roof-play-bar')).toBeHidden();
  expect(errors).toEqual([]);
});
