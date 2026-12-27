/**
 * Layout sweep: every active game, a matrix of real phone, tablet and desktop
 * viewports (including mobile browser toolbars), the same generic rules everywhere.
 * Writes screenshots and JSON for scripts/layout-sweep-report.mjs. See docs/layout-sweep.md.
 */
import {expect, type Frame, type Page} from '@playwright/test';
import {mkdir, writeFile} from 'node:fs/promises';
import {test} from './themed-room';
import {enterGameHall} from './game-layout-host';
import {sweepDocument, type SweepIssue} from './layout-sweep-checks';
import {ROYAL_PLATFORM_GAMES} from '../src/shared/arcadeCatalog';

const out = process.env.LAYOUT_ARTIFACTS_DIR || 'artifacts/work/layout-sweep';
const browser = process.env.LAYOUT_BROWSER || 'chromium';

/** CSS-pixel areas that browsers actually give a page, not device screen sizes. */
export const SWEEP_SIZES: {label: string; width: number; height: number}[] = [
 {label: 'iPhone SE, Safari', width: 375, height: 553},
 {label: 'iPhone 13–16, Safari', width: 390, height: 664},
 {label: 'iPhone 15/16, Safari', width: 393, height: 660},
 {label: 'iPhone 15/16, без панелей', width: 393, height: 852},
 {label: 'iPhone 16 Pro Max, Safari', width: 440, height: 760},
 {label: 'iPhone 16 Pro Max, без панелей', width: 440, height: 956},
 {label: 'Android, Chrome', width: 412, height: 780},
 {label: 'Маленький Android', width: 360, height: 640},
 {label: 'Самый узкий', width: 320, height: 568},
 {label: 'iPhone SE, лёжа', width: 667, height: 320},
 {label: 'iPhone 15/16, лёжа в Safari', width: 844, height: 350},
 {label: 'iPhone 16 Pro Max, лёжа в Safari', width: 956, height: 380},
 {label: 'Планшет', width: 768, height: 1024},
 {label: 'Планшет лёжа', width: 1024, height: 768},
 {label: 'Ноутбук', width: 1280, height: 720},
 {label: 'Компьютер', width: 1440, height: 900},
];

/** Only what is needed to know the game has loaded; the rules themselves are generic. */
const READY: Record<string, string> = {
 'studio-cosmic-escape': '.lg-board', 'studio-velvet-reign': '.lg-board',
 'studio-caramel-carnival': '.cc-board', 'studio-last-convoy': '.cc-board', 'studio-nitro-run': '.cc-board',
 'studio-afterglow': '.cc-board', 'studio-meme-overload': '.cc-board',
 'studio-neopolis': '.np-board', 'studio-dracona': '.board', 'studio-forest-heart': '.fh-board',
 'studio-flooded-temple': '.ebb-grid, .ft-reels', 'studio-caribbean-treasures': '.ct-board',
 'royal-plinko': '.vp-board', 'github-crash': '.le-stage', 'original-cr-vs-leo': '.cl-stage',
 'original-jackie-chan': '.jc-stage', 'royal-roulette': '.rr-wheel', 'flag-battle': '.fb-stage',
 'studio-wild-nudge': '.gn-board', 'panda-dragon-preview': '.panda-board', 'studio-heatwave': '.hw-reels',
 'studio-mira-bar': '.mb-reels', 'studio-thunder-hall': '.th-board', 'studio-dead-or-gold': '.dg-board, .dg-vault',
};
const LOADERS = '.np-load, .vp-load, .gn-load, .panda-load, [data-asset-state="loading"], [data-loading="true"]';
const INTRO = '[data-cc-action="enter"], [data-lg-dialog-action="enter"], [data-vp="enter"]';
/** Decorative or third-party areas that are not part of the layout under test. */
const IGNORE = ['.sr-only', '.visually-hidden', '[aria-hidden="true"] canvas'];

/** Like chooseGame in game-layout-host, without its expectation that no mode badge is shown. */
async function openGame(page: Page, id: string) {
 if (await page.locator('#mini-dialog').getAttribute('data-game') !== 'royal-catalog') await page.locator('#studio-game-list').click();
 await page.locator(`[data-platform-game="${id}"]`).click();
 await expect(page.locator('#mini-game')).toHaveAttribute('data-game-module-id', id);
}
async function gameSurface(page: Page): Promise<Frame | null> {
 const iframe = page.locator('#mini-game iframe');
 if (!await iframe.count()) return null;
 return (await (await iframe.first().elementHandle())!.contentFrame());
}
async function settle(page: Page, frame: Frame | null) {
 for (const target of frame ? [page, frame] : [page]) {
  await target.evaluate(() => Promise.all([document.fonts?.ready, new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))]));
 }
 await page.waitForTimeout(450); // let size transitions finish
}

const games = process.env.LAYOUT_GAMES?.split(',') ?? [...ROYAL_PLATFORM_GAMES];
const only = process.env.LAYOUT_SIZES?.split(',');
const sizes = only ? SWEEP_SIZES.filter(s => only.includes(`${s.width}x${s.height}`)) : SWEEP_SIZES;

for (const id of games) test(`layout sweep: ${id}`, async ({page, roomPath}) => {
 test.setTimeout(240000);
 const dir = `${out}/${browser}`; await mkdir(dir, {recursive: true});
 await enterGameHall(page, roomPath);
 await page.setViewportSize({width: 1440, height: 900});
 await openGame(page, id);
 await expect.poll(async () => !!await gameSurface(page) || await page.locator(`#mini-game ${READY[id] ?? '*'}`).count() > 0, {timeout: 40000}).toBe(true);
 let frame = await gameSurface(page);
 const view = frame ?? page;
 await expect(view.locator(READY[id] ?? 'body').first()).toBeVisible({timeout: 40000});
 await expect(view.locator(LOADERS).locator('visible=true')).toHaveCount(0, {timeout: 40000});
 const intro = view.locator(INTRO).locator('visible=true');
 if (await intro.count()) { await expect(intro.first()).toBeEnabled({timeout: 20000}); await intro.first().click(); }

 const rows: unknown[] = [];
 for (const size of sizes) {
  await page.setViewportSize({width: size.width, height: size.height});
  frame = await gameSurface(page); await settle(page, frame);
  const phone = Math.min(size.width, size.height) <= 500;
  const issues: SweepIssue[] = await page.evaluate(sweepDocument, {scope: '#mini-dialog', phone, ignore: IGNORE});
  let field = null;
  if (frame) {
   const offset = (await page.locator('#mini-game iframe').first().boundingBox())!;
   const inner: SweepIssue[] = await frame.evaluate(sweepDocument, {scope: 'body', phone, ignore: IGNORE});
   for (const issue of inner) issues.push({...issue, boxes: issue.boxes.map(b => ({...b, x: Math.round(b.x + offset.x), y: Math.round(b.y + offset.y)}))});
  }
  // The largest visible match is the field; games keep smaller copies (previews, hidden layers) under the same class.
  const fieldBox = await (frame ?? page).locator(`${frame ? '' : '#mini-game '}${READY[id] ?? 'body'}`).evaluateAll(list => list
   .map(e => e.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0)
   .sort((a, b) => b.width * b.height - a.width * a.height).map(r => ({x: r.x, y: r.y, width: r.width, height: r.height}))[0] ?? null);
  if (fieldBox) {
   const base = frame ? (await page.locator('#mini-game iframe').first().boundingBox())! : {x: 0, y: 0};
   field = {x: Math.round(fieldBox.x + base.x), y: Math.round(fieldBox.y + base.y), width: Math.round(fieldBox.width), height: Math.round(fieldBox.height)};
  }
  const game = await page.locator('#mini-game').boundingBox();
  // A phone held upright has width to spare: a field narrower than 60% of the game means height was wasted elsewhere.
  if (field && game && phone && size.height > size.width && field.width < game.width * 0.6) {
   issues.push({rule: 'small-field', severity: 'warning', target: 'игровое поле', detail: `поле ${field.width} px, ${Math.round(field.width / game.width * 100)}% ширины окна игры`, boxes: [field]});
  }
  const shot = `${id}-${size.width}x${size.height}.png`;
  await page.screenshot({path: `${dir}/${shot}`});
  rows.push({...size, phone, shot, game, field, issues});
 }
 await writeFile(`${dir}/${id}.json`, JSON.stringify({game: id, browser, moduleVersion: await page.locator('#mini-game').getAttribute('data-game-module-version'), rows}, null, 1));
 if (process.env.LAYOUT_SWEEP_STRICT === '1') {
  const errors = rows.flatMap((r: any) => r.issues.filter((i: SweepIssue) => i.severity === 'error').map((i: SweepIssue) => `${r.width}x${r.height} ${i.rule}: ${i.target} (${i.detail})`));
  expect(errors).toEqual([]);
 }
});
