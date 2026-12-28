/**
 * Every active game explains itself in three or four short lines, in the real host with the chat open.
 * Needs the stand from scripts/game-layout-preview.ts. See docs/layout-sweep.md.
 */
import {expect, type Frame, type Page} from '@playwright/test';
import {test} from './themed-room';
import {selectEntryMode} from './entry-mode';
import {enterGameHall} from './game-layout-host';
import {appendFile, mkdir} from 'node:fs/promises';
import {ROYAL_PLATFORM_GAMES} from '../src/shared/arcadeCatalog';
import {ACTIVE_CARD_GAME_IDS} from '../src/shared/cardTables';

const out = (process.env.LAYOUT_ARTIFACTS_DIR || 'artifacts/work/short-rules') + (process.env.LAYOUT_LANG === 'en' ? '/shots-en' : '/shots');
const english = process.env.LAYOUT_LANG === 'en';
const LOADERS = '.np-load, .vp-load, .gn-load, .panda-load, [data-asset-state="loading"], [data-loading="true"]';
const INTRO = '[data-cc-action="enter"], [data-lg-dialog-action="enter"], [data-vp="enter"]';
/** Forest Heart keeps its own illustrated steps. */
const STEPS = '.short-rules, .fh-steps', MORE = '.short-rules-more, .fh-full-rules';
/** Some games live in a frame of their own inside the host window. */
async function surface(page: Page): Promise<Page | Frame> {
 const frame = page.locator('#mini-game iframe');
 return await frame.count() ? (await (await frame.first().elementHandle())!.contentFrame())! : page;
}
const games = process.env.LAYOUT_GAMES?.split(',') ?? [...ROYAL_PLATFORM_GAMES, ...ACTIVE_CARD_GAME_IDS];

const isTable = (id: string) => (ACTIVE_CARD_GAME_IDS as readonly string[]).includes(id);
async function check(page: Page, id: string) {
 const card = isTable(id);
 if (card) {
  await expect.poll(async () => { if (await page.locator('#mini-dialog').isVisible()) await page.locator('#mini-dialog .mini-top [data-close]').click({timeout: 3000}).catch(() => {}); return page.locator('#mini-dialog').isVisible(); }, {timeout: 20000}).toBe(false);
  if (await page.evaluate(() => (window as any).royalDemo.getState().hall) !== 'github') for (const floor of ['tables', 'github']) {
   // A lift call can get lost right after a game closes: press again.
   await expect(async () => {
    const at = () => page.evaluate(() => (window as any).royalDemo.getState().hall);
    if (await at() !== floor) await page.locator(`[data-floor-target="${floor}"]`).click({timeout: 3000});
    await expect.poll(at, {timeout: 15000}).toBe(floor);
   }).toPass({timeout: 60000});
  }
  if (!await page.locator('#card-tables-catalog').isVisible()) await page.locator('#games-tab').click();
  await page.locator(`[data-card-table="${id}"]`).click();
  await expect(page.locator('#mini-dialog')).toHaveAttribute('data-game', id, {timeout: 60000});
 } else {
  if (await page.locator('#mini-dialog').getAttribute('data-game') !== 'royal-catalog') await page.locator('#studio-game-list').click();
  await page.locator(`[data-platform-game="${id}"]`).click();
 }
 const game = page.locator('#mini-game');
 if (!card) await expect(game).toHaveAttribute('data-game-module-id', id, {timeout: 40000});
 await expect.poll(async () => { const at = await surface(page); return at.locator(at === page ? '#mini-game button' : 'button').count(); }, {timeout: 40000}).toBeGreaterThan(0);
 const view = await surface(page), framed = view !== page, inside = (selector: string) => framed ? view.locator(selector) : game.locator(selector);
 await expect(inside(LOADERS).locator('visible=true')).toHaveCount(0, {timeout: 30000});
 const intro = inside(INTRO).locator('visible=true');
 if (await intro.count()) { await expect(intro.first()).toBeEnabled({timeout: 20000}); await intro.first().click(); }
 // The rules button sits in a settings panel in some games, so it is pressed without looking for the panel first.
 const open = () => expect.poll(() => view.evaluate(steps => {
  const root = document.querySelector('#mini-dialog') ?? document.body, shown = () => [...root.querySelectorAll<HTMLElement>(steps)].some(e => e.checkVisibility());
  if (shown()) return true;
  const panel = root.querySelector<HTMLElement>('.game-options-trigger');
  if (panel?.checkVisibility() && panel.getAttribute('aria-expanded') !== 'true') { panel.click(); if (shown()) return true; }
  const rules = [...root.querySelectorAll<HTMLElement>('button, summary')].filter(e => !e.closest('.short-rules-more') && ([...e.attributes].some(a => a.name.startsWith('data-') && /^(info|rules|paytable|open:info|dialog:info)$/.test(a.value)) || e.hasAttribute('data-rules') || /правил|об игре|rules|about/i.test((e.getAttribute('aria-label') ?? '') + e.textContent)));
  for (const button of rules) { button.click(); if (shown()) return true; }
  return shown();
 }, STEPS), {timeout: 20000}).toBe(true);
 const steps = inside(STEPS).locator('visible=true').first();
 // A table can redraw itself once its saved state arrives, which folds the rules again.
 const shown = () => expect(async () => { await open(); await expect(steps.locator('li').nth(2)).toBeVisible({timeout: 1500}); await steps.evaluate(e => e.scrollIntoView({block: 'center'})); }).toPass({timeout: 25000});
 await shown();
 const lines = await steps.locator('li').allTextContents();
 expect(lines.length).toBeGreaterThanOrEqual(3); expect(lines.length).toBeLessThanOrEqual(5);
 for (const line of lines) expect(line.split(/\s+/).length, line).toBeLessThanOrEqual(24);
 for (const [width, height] of [[1440, 900], [393, 660]]) {
  await page.setViewportSize({width, height}); await page.waitForTimeout(400);
  await shown(); // the phone layout can fold the panel that holds the rules
  const box = (await steps.boundingBox({timeout: 3000}).catch(async () => { await shown(); return steps.boundingBox(); }))!;
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  await page.screenshot({path: `${out}/${id}-${width}.jpg`, type: 'jpeg', quality: 70});
 }
 const more = inside(MORE).locator('visible=true').first();
 if (await more.count()) {
  await more.locator('summary').click(); await expect(more.locator('p').first()).toBeVisible();
  await more.scrollIntoViewIfNeeded(); await page.screenshot({path: `${out}/${id}-393-more.jpg`, type: 'jpeg', quality: 70});
 }
 // The whole rules panel, folded part included, speaks one language.
 const panel = await steps.evaluate(e => { const box = e.closest<HTMLElement>('dialog, [role=dialog], .cc-dialog, .lg-dialog, .ce-dialog, details:not(.short-rules-more), section') ?? e.parentElement!; return box.innerText.replace(/\n{2,}/g, '\n'); });
 await mkdir(out, {recursive: true}); await appendFile(`${out}/texts.txt`, `\n=== ${id}\n${panel}\n`);
 if (english) expect(panel.match(/[^\n]*[А-Яа-яЁё][^\n]*/g) ?? []).toEqual([]);
}


// One sign-in serves a whole group: entering the hall takes longer than reading the rules.
const GROUPS = Number(process.env.LAYOUT_GROUPS || 4);
test.describe.configure({mode: 'parallel'});
for (let group = 0; group < GROUPS; group++) {
 const own = games.filter((_, index) => index % GROUPS === group)
  .sort((a, b) => Number(isTable(a)) - Number(isTable(b))); // the catalogue of slots is out of reach from the card floor
 if (own.length) test(`short rules: ${own.join(', ')}`, async ({page, roomPath}) => {
  test.setTimeout(240000);
  await enterGameHall(page, roomPath);
  if (english) {
   await page.evaluate(() => localStorage.setItem('royal-language-choice', 'en')); await page.reload(); await selectEntryMode(page);
   await expect.poll(() => page.evaluate(() => { try { return (window as any).royalDemo.getState().online; } catch { return false; } }), {timeout: 60000}).toBe(true);
   await expect(page.locator('html')).toHaveAttribute('lang', 'en');
   await expect(async () => { if (!await page.locator('#mini-dialog').isVisible()) { await page.locator('#games-tab').click({timeout: 3000}); if (!await page.locator('#mini-dialog').isVisible()) await page.locator('[data-cabinet="studio-cosmic-escape"]').click({timeout: 3000}); } await expect(page.locator('.royal-platform')).toBeVisible({timeout: 2000}); }).toPass({timeout: 60000});
  }
  const failures: string[] = [];
  for (const id of own) {
   await page.setViewportSize({width: 1440, height: 900});
   try { await check(page, id); } catch (error) { failures.push(`${id}: ${(error as Error).message.slice(0, 400)}`); await page.screenshot({path: `${out}/${id}-failed.jpg`, type: 'jpeg', quality: 60}); }
   if (await page.locator('#mini-dialog').isVisible()) await page.locator('#mini-dialog').evaluate(dialog => { for (const open of dialog.querySelectorAll('dialog[open]')) (open as HTMLDialogElement).close(); });
  }
  expect(failures).toEqual([]);
 });
}
