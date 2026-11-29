import { test, expect } from '@playwright/test';
import { state, walk, overview, climbToRoof, login, toStreet } from './play-helpers';
import { HAND_DRYER, TOILET_SINKS } from '../src/shared/toiletPlay';
import { ROOF_TOILET, toiletCubicleStanding } from '../src/shared/toilet';

const SHOTS = process.env.STREET_PLAY_SHOTS || '';
test('restroom: wash and hand dryer, without selfie or cubicle locking', async ({ page }, info) => {
  test.setTimeout(420000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await login(page, 'toilet-play', 8);
  // Main's route between floors can stall on desktop, so this check goes the outdoor way:
  // the fire escape, the roof and the service window.
  await toStreet(page);
  await climbToRoof(page, info.project.name === 'mobile');
  await walk(page, 1000, 700); await walk(page, ROOF_TOILET.arrival.x, ROOF_TOILET.arrival.y);
  await walk(page, ROOF_TOILET.entry.x, ROOF_TOILET.entry.y, 40).catch(() => {});
  await expect.poll(async () => (await state(page)).hall, { timeout: 20000 }).toBe('toilet');
  await overview(page, false);
  await expect(page.locator('#chat-input')).toBeAttached();
  // Wash at the first sink; the mirror selfie is gone.
  await walk(page, TOILET_SINKS[0].x, TOILET_SINKS[0].y);
  await expect(page.locator('#toilet-wash')).toBeVisible();
  await page.locator('#toilet-wash').click();
  await expect.poll(async () => (await state(page)).toilet.play.effects).toContain('wash');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-toilet-wash.png` });
  await expect(page.locator('#toilet-selfie-button, #toilet-selfie')).toHaveCount(0);
  // Dry hands at the wall dryer. On a phone the jump buttons cover the dryer approach,
  // so the walk stops a little higher, still within reach of the dryer.
  await walk(page, HAND_DRYER.approach.x + 16, HAND_DRYER.approach.y - 40);
  await page.locator('#toilet-dry').click();
  await expect.poll(async () => (await state(page)).toilet.play.effects).toContain('dry');
  // A free cubicle only opens its door; there is nothing to lock.
  const cubicle = toiletCubicleStanding[0];
  await walk(page, cubicle.x, cubicle.y);
  await expect.poll(async () => (await state(page)).toilet.openDoors[cubicle.id]).toBe(true);
  await expect(page.locator('#toilet-lock, #toilet-leave')).toHaveCount(0);
  await expect(page.locator('#toilet-play-bar')).toBeHidden();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-toilet-cubicle.png` });
  expect(errors).toEqual([]);
});
