import { test, expect, type Page } from '@playwright/test';
import { login, screenPoint, state, walk } from './play-helpers';
import { selectEntryMode } from './entry-mode';
import { DANCE_PIECES, PIANIST_SET_MS, REPERTOIRE, programme } from '../src/game/pianistRepertoire';
import { pianistNight } from '../src/game/pianistNight';
// First-floor scenes: the doorman, the waiter's glasses, the wet-floor sign, the gramophone, tips, the bow and the dancers.
const SHOTS = process.env.FLOOR_SHOTS || '';
const scenes = async (page: Page) => (await state(page)).floorLife?.scenes ?? {};
const pianist = async (page: Page) => (await state(page)).floorLife?.pianist ?? {};
async function open(page: Page, clock: number) {
  await page.goto(`/?lang=ru&floor-clock=${Math.round(clock)}&street-time=day`);
  await selectEntryMode(page, 'club');
  await expect.poll(async () => (await state(page)).online, { timeout: 30000 }).toBe(true);
  await expect.poll(async () => (await scenes(page)).period ?? 0, { timeout: 10000 }).toBeGreaterThan(PIANIST_SET_MS);
}
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

test('first-floor staff, guests and the salon come alive', async ({ page }) => {
  test.setTimeout(300000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await login(page, 'floor1-life', 3);
  await open(page, 3000);
  const { period, periods } = await scenes(page);

  // The waiter leaves a glass at his first table, and the doorman greets the first visitor from the street.
  await expect.poll(async () => (await scenes(page)).glasses, { timeout: 25000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await scenes(page)).greetings, { timeout: 30000 }).toBeGreaterThan(0);

  // The cleaner's sign stands beside her while she mops, and she grumbles at a guest running over the wet floor.
  await open(page, periods.cleaner - 22000);
  // Between the two lounges, clear of the sofas, then along the bottom wall.
  for (const [x, y] of [[540, 820], [550, 1100], [400, 1180]] as const) await walk(page, x, y, 30);
  await expect.poll(async () => (await scenes(page)).sign, { timeout: 30000 }).toBe(true);
  await shot(page, '1-cleaner-sign');
  await walk(page, 322, 1240, 12);
  await expect.poll(async () => (await scenes(page)).grumbles, { timeout: 10000 }).toBeGreaterThan(0);
  expect(['Осторожно, тут мокро!', 'Я же только помыла!', 'Ну куда по мокрому…']).toContain((await scenes(page)).lines.cleaner);
  await shot(page, '2-cleaner-grumble');

  // While the pianist rests the gramophone plays, and a coin in his hat earns a thank-you: a break he spends by the piano.
  let restSet = 1; while (pianistNight(restSet).break !== 'rest') restSet++;
  await open(page, restSet * period + PIANIST_SET_MS + 6000);
  await expect.poll(async () => (await pianist(page)).mood, { timeout: 15000 }).toBe('rest');
  await expect.poll(async () => (await scenes(page)).gramophone, { timeout: 10000 }).not.toBe('');
  for (const [x, y] of [[550, 1100], [540, 820], [760, 580]] as const) await walk(page, x, y, 30);
  const hat = await screenPoint(page, { x: 726, y: 500 });
  await page.mouse.click(hat.x, hat.y);
  await expect.poll(async () => (await scenes(page)).tips, { timeout: 5000 }).toBe(1);
  await expect.poll(async () => (await pianist(page)).line, { timeout: 5000 }).toMatch(/Спасибо|благодарю/);
  await shot(page, '3-gramophone-tip');

  // After a piece he stands and bows, and the guest beside the salon applauds.
  const first = programme(0)[0]!, end = first.start + REPERTOIRE[first.piece]!.ms;
  await open(page, end - 9000);
  await expect.poll(async () => (await scenes(page)).bows, { timeout: 30000 }).toBeGreaterThan(0);
  expect((await scenes(page)).clappers).toBeGreaterThan(0);
  await shot(page, '4-bow');

  // A couple dances while a piece in three plays.
  let dance = 0;
  for (let set = 0; set < 40 && !dance; set++) for (const entry of programme(set)) if (DANCE_PIECES.has(REPERTOIRE[entry.piece]!.id)) { dance = set * period + entry.start + 5000; break; }
  expect(dance).toBeGreaterThan(0);
  await open(page, dance);
  await expect.poll(async () => (await scenes(page)).dancers, { timeout: 15000 }).toBeGreaterThan(.5);
  await walk(page, 560, 820, 30);
  await shot(page, '5-dancers');
  // Step away from the salon so the next run starts clean.
  expect(errors).toEqual([]);
});
