import { test, expect, type Page } from '@playwright/test';
import { login, state, walk } from './play-helpers';
import { selectEntryMode } from './entry-mode';
import { PIANIST_SET_MS, REPERTOIRE, programme } from '../src/game/pianistRepertoire';
import { pianistNight, sickRoute, wakePhases, type PianistBreak } from '../src/game/pianistNight';
// The pianist's evening: drunk playing, a blackout on the keys, being sick, and his breaks at the bar and outside.
const SHOTS = process.env.FLOOR_SHOTS || '';
const floor = async (page: Page) => (await state(page)).floorLife ?? {};
async function open(page: Page, clock: number) {
  await page.goto(`/?lang=ru&floor-clock=${Math.round(clock)}&street-time=day`);
  await selectEntryMode(page, 'club');
  await expect.poll(async () => (await state(page)).online, { timeout: 30000 }).toBe(true);
  await expect.poll(async () => (await floor(page)).scenes?.period ?? 0, { timeout: 10000 }).toBeGreaterThan(PIANIST_SET_MS);
}
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const findSet = (test: (set: number) => boolean) => { for (let set = 1; set < 4000; set++) if (test(set)) return set; throw Error('no such set'); };

test('the pianist drinks, plays out of tune, passes out on the keys and is sick', async ({ page }) => {
  test.setTimeout(300000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await login(page, 'pianist-evening', 3);
  await open(page, 3000);
  const period: number = (await floor(page)).scenes.period;
  // Stand below the salon, where the piano, the bar and the sick spot are all in view.
  for (const point of [{ x: 550, y: 1100 }, { x: 540, y: 820 }, { x: 640, y: 700 }]) await walk(page, point.x, point.y);

  // Drunk at the piano: a set after two drinks, in the middle of a piece.
  const drunkSet = findSet(set => pianistNight(set).drunk === 2 && !pianistNight(set).blackout);
  const piece = programme(drunkSet)[1]!;
  await open(page, drunkSet * period + piece.start + REPERTOIRE[piece.piece]!.ms / 2);
  await expect.poll(async () => (await floor(page)).pianist?.activity).toBe('play');
  expect((await floor(page)).pianist.drunk).toBe(2);
  // The painted sheet has arrived: he slumps over the keys in drawn drunk poses.
  expect((await floor(page)).pianist.painted).toBe(true);
  expect((await floor(page)).staff.pianist.mode).toBe('dplay');
  await page.waitForTimeout(1500); await shot(page, 'pianist-drunk-play');

  // Too many drinks: asleep on the keys, then up, sick somewhere in the salon, and sorry.
  const blackoutSet = findSet(set => !!pianistNight(set).blackout);
  const blackout = pianistNight(blackoutSet).blackout!, base = blackoutSet * period;
  await open(page, base + blackout.sleepAt - 2500);
  await expect.poll(async () => (await floor(page)).pianist?.activity, { timeout: 15000 }).toBe('sleep');
  expect((await floor(page)).pianist.tune, 'the music stops').toBe(-1);
  await expect.poll(async () => (await floor(page)).staff.pianist.mode).toBe('sleep');
  await page.waitForTimeout(2500); await shot(page, 'pianist-asleep');
  await open(page, base + blackout.wakeAt - 1000);
  await expect.poll(async () => (await floor(page)).pianist?.activity, { timeout: 10000 }).toBe('rise');
  await expect.poll(async () => (await floor(page)).pianist?.line ?? '').not.toBe('');
  await expect.poll(async () => (await floor(page)).pianist?.activity, { timeout: 15000 }).toBe('sick');
  await expect.poll(async () => (await floor(page)).scenes?.puddle, { timeout: 5000 }).toBe(true);
  expect((await floor(page)).staff.pianist.mode).toBe('sick');
  expect((await floor(page)).staff.pianist.facing).toBe(sickRoute(blackout.spot).facing);
  await page.waitForTimeout(1200); await shot(page, `pianist-sick-${sickRoute(blackout.spot).id}`);
  await expect.poll(async () => (await floor(page)).pianist?.activity, { timeout: 15000 }).toBe('sorry');

  // Another evening, another place, bent over the other way: the same drawn heave, mirrored.
  const otherSet = findSet(set => !!pianistNight(set).blackout && sickRoute(pianistNight(set).blackout!.spot).facing !== sickRoute(blackout.spot).facing);
  const other = pianistNight(otherSet).blackout!, route = sickRoute(other.spot);
  await open(page, otherSet * period + other.wakeAt + wakePhases(other).stagger + 300);
  await expect.poll(async () => (await floor(page)).staff.pianist.mode, { timeout: 10000 }).toBe('sick');
  const bent = (await floor(page)).staff.pianist;
  expect(bent.facing).toBe(route.facing);
  expect(Math.hypot(bent.x - route.at.x, bent.y - route.at.y), 'he is sick on this evening\'s spot').toBeLessThan(2);
  await page.waitForTimeout(1500); await shot(page, `pianist-sick-${route.id}`);

  // His breaks: a drink at the bar, a smoke outside, a trip upstairs.
  const breakSet = (kind: PianistBreak) => findSet(set => pianistNight(set).break === kind && !pianistNight(set).blackout);
  await open(page, breakSet('bar') * period + PIANIST_SET_MS + 20000);
  await expect.poll(async () => (await floor(page)).pianist?.activity, { timeout: 10000 }).toBe('bar');
  expect((await floor(page)).staff.pianist.mode).toBe('drink');
  await expect.poll(async () => (await floor(page)).scenes?.drinks).toBeGreaterThan(0);
  await page.waitForTimeout(800); await shot(page, 'pianist-bar');

  const street = breakSet('street') * period + PIANIST_SET_MS;
  await open(page, street + 40000);
  await expect.poll(async () => (await floor(page)).pianist?.alpha, { timeout: 10000 }).toBe(0);
  expect((await floor(page)).pianist.activity).toBe('street');
  await expect.poll(async () => (await floor(page)).scenes?.smokes, { timeout: 25000 }).toBeGreaterThan(0);
  await page.waitForTimeout(9000);
  expect(['smoke', 'smokewalk']).toContain((await floor(page)).staff.pianist.mode);
  await shot(page, 'pianist-back-from-smoke');

  await open(page, breakSet('toilet') * period + PIANIST_SET_MS + 25000);
  await expect.poll(async () => (await floor(page)).pianist?.activity, { timeout: 10000 }).toBe('toilet');
  await expect.poll(async () => (await floor(page)).pianist?.alpha, { timeout: 10000 }).toBe(0);
  expect(errors).toEqual([]);
});
