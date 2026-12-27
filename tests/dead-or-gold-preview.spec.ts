import { expect, test, type Page } from '@playwright/test';

test.skip(!!process.env.TEST_BASE_URL, 'The gallery fixture is available only in the local development tree.');

const preview = '/tests/fixtures/dead-or-gold-preview.html';
const ready = '.dg-game[data-phase="idle"][data-status="ready"]';
const vault = '.dg-game[data-phase="idle"][data-status="vault"]';
const summary = (page: Page) => page.evaluate(() => (window as any).galleryCheck());
const pick = async (page: Page, id: string) => {
  await page.click('#lab');
  await page.click('#' + id);
};
const play = async (page: Page, id: string) => {
  await pick(page, id);
  await page.click('.dg-go');
  await page.waitForSelector(id === 'trigger' ? vault : ready);
};
const shoot = async (page: Page, index: number) => {
  await page.click('[data-safe="' + index + '"]');
  await page.waitForSelector('.dg-game[data-phase="idle"]');
};

for (const [width, height] of [[1440,900], [1280,720], [375,812], [812,375]]) {
  test('DEAD OR GOLD gallery, chat, purchase and free shots ' + width, async ({ page }) => {
    await page.setViewportSize({width, height});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(preview + '?lang=ru');
    await page.waitForSelector(ready);
    await expect(page.locator('.dg-board .target')).toHaveCount(24);
    expect((await summary(page)).view.audio.muted).toBe(true);
    const mobile = width < 1000;
    if (mobile) await page.click('.game-chat-toggle');
    await expect(page.locator('#club-chat-dock')).toBeVisible();
    await page.fill('#chat-text','Тест');
    await page.press('#chat-text','Enter');
    await expect(page.locator('.chat-log')).toContainText('Тест');
    if (mobile) await page.click('.game-chat-close');
    const before = await page.locator('.dg-machine').boundingBox();
    for (const selector of ['.dg-board','.dg-go','.dg-more','.dg-less','.dg-auto','.dg-buy'])
      await expect(page.locator(selector)).toBeInViewport({ratio:.98});
    await page.click('.dg-more');
    await expect(page.locator('.dg-current')).toHaveText('$0.20');
    await page.click('.dg-less');
    await play(page, 'miss');
    expect(await summary(page)).toMatchObject({debits:1,balance:128.30});
    await play(page, 'pair');
    await expect(page.locator('.row.hit').first()).toBeVisible();
    await play(page, 'blast');
    await expect(page.locator('.row.extra').first()).toBeVisible();
    await page.click('.dg-buy');
    await expect(page.locator('.dg-modal .gold')).toContainText('$10.00');
    const paid = await summary(page);
    expect(paid.debits).toBe(3);
    await page.click('.dg-modal .gold');
    await page.waitForSelector(vault);
    await expect(page.locator('.dg-safes button')).toHaveCount(12);
    expect(await summary(page)).toMatchObject({debits:4,balance:Number((paid.balance-10).toFixed(2))});
    expect(await page.locator('.dg-machine').boundingBox()).toEqual(before);
    await shoot(page, 11);
    await page.click('#reopen');
    await page.waitForSelector(vault);
    await expect(page.locator('[data-safe="11"]')).toBeDisabled();
    for (let i=0; i<7 && (await summary(page)).session.state === 'active'; i++) await shoot(page, i);
    await expect(page.locator('.dg-modal')).toBeVisible();
    const after = await summary(page);
    expect(after).toMatchObject({debits:4, credits:4, session:{state:'settled',spentUnits:'1000'}});
    expect(Math.round(after.balance*100)).toBe(Math.round(paid.balance*100)-1000+Number(after.session.returnedUnits));
    await page.click('.dg-modal .gold');
    await page.waitForSelector(ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('DEAD OR GOLD invalid drafts, presets, English and large payout', async ({page}) => {
  await page.goto(preview+'?lang=en');
  await page.click('.dg-change');
  const input = page.locator('[data-manual-stake]');
  await input.fill('100.01');
  await expect(page.locator('.dg-modal .gold')).toBeDisabled();
  await input.press('Enter');
  expect((await summary(page)).debits).toBe(0);
  await input.fill('100,00');
  await expect(page.locator('.dg-modal .gold')).toContainText('$100.00');
  await page.locator('.options button').first().click();
  await input.fill('0.17');
  await page.click('.dg-modal .gold');
  await expect(page.locator('.dg-current')).toHaveText('$0.17');
  await page.click('.dg-buy');
  await expect(page.locator('.dg-modal .gold')).toHaveText('Confirm · $17.00');
  await page.click('.dg-x');
  await play(page, 'big');
  await expect(page.locator('.dg-modal .value')).toHaveText('$8.16');
  expect(await summary(page)).toMatchObject({debits:1, credits:1, balance:136.39});
  await page.click('.dg-modal .gold');
  await page.click('#reopen');
  await page.waitForSelector(ready);
  await expect(page.locator('.dg-modal')).toHaveCount(0);
  await expect(page.locator('.dg-total')).toHaveText('8.16');
});

test('DEAD OR GOLD recovery after lost start and shot, autoplay, stop and pause', async ({page}) => {
  await page.goto(preview+'?lang=ru');
  await page.click('.dg-speed');
  await pick(page,'drop');
  await pick(page,'trigger');
  await page.click('.dg-auto');
  await expect(page.locator('.options button')).toHaveText(['10','25','50','100']);
  await page.click('.dg-modal .gold');
  await page.waitForSelector('.dg-status .gold');
  const pending = (await summary(page)).pending;
  expect(pending).toBeTruthy();
  await page.click('#reopen');
  await page.click('.dg-status .gold');
  await page.waitForSelector(vault);
  expect(await summary(page)).toMatchObject({debits:1, balance:128.3, session:{id:pending}});
  await pick(page, 'drop');
  await shoot(page, 5);
  await page.click('.dg-status .gold');
  await page.waitForSelector(vault);
  expect(await summary(page)).toMatchObject({debits:1, session:{view:{deadOrGold:{revision:2}}}});
  await page.click('#pause');
  await expect(page.locator('.dg-pause')).toBeVisible();
  expect((await summary(page)).view.audio).toMatchObject({active:0,suspended:true});
  await page.click('#pause');
  for (let i=0; i<8 && (await summary(page)).session.state === 'active'; i++) if (i !== 5) await shoot(page,i);
  await page.click('.dg-modal .gold');
  await pick(page,'slow');
  await pick(page,'miss');
  await page.click('.dg-auto');
  await page.click('.dg-modal .gold');
  await page.waitForSelector('[data-phase=tipping]');
  await page.click('.dg-go');
  await page.waitForSelector(ready);
  await expect(page.locator('.dg-stop')).toBeHidden();
  expect((await summary(page)).debits).toBe(2);
});
test('DEAD OR GOLD retries failed artwork and reopens during a delayed start', async ({page}) => {
  await page.route('**/assets/dead-or-gold/gallery.webp', route=>route.abort(), {times:1});
  await page.goto(preview+'?lang=ru');
  await expect(page.locator('.dg-loading')).toContainText('0 / 1');
  await page.click('.dg-retry');
  await page.waitForSelector(ready);
  await pick(page,'miss');
  await pick(page,'slow');
  await page.click('.dg-lever');
  await page.waitForSelector('[data-phase=tipping]');
  await page.click('#reopen');
  await page.waitForSelector(ready);
  expect(await summary(page)).toMatchObject({debits:1, credits:1, balance:128.3});
  await expect(page.locator('.dg-go')).toBeEnabled();
});
