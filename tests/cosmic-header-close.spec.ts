import {expect} from '@playwright/test';
import {test} from './themed-room';
import {enterGameHall} from './game-layout-host';

const gameId = 'studio-cosmic-escape';
const sizes = [
  {width: 1440, height: 900},
  {width: 1280, height: 720},
  {width: 1024, height: 768},
  {width: 393, height: 852},
  {width: 852, height: 393},
];

/** The close cross in the Cosmic window bar sits in the exact centre of its button, with and without the connected chat. */
test('Cosmic Escape close cross is centred in its button', async ({page, roomPath}) => {
  await enterGameHall(page, roomPath);
  if (await page.locator('#mini-dialog').getAttribute('data-game') !== 'royal-catalog') await page.locator('#studio-game-list').click();
  await page.locator(`[data-platform-game="${gameId}"]`).click();
  await expect(page.locator('#mini-game')).toHaveAttribute('data-game-module-id', gameId, {timeout: 120000});
  const game = page.locator('#mini-game > .cx-game');
  await expect(game).toHaveAttribute('data-asset-state', 'ready', {timeout: 60000});
  await game.locator('[data-lg-dialog-action=enter]').click();
  const close = page.locator('#mini-dialog .mini-top > .icon-button[data-close]');
  const chat = page.locator('#club-chat-dock');
  const toggle = page.locator('#mini-dialog .game-chat-toggle');
  const offset = () => close.evaluate(button => {
    const box = button.getBoundingClientRect(), icon = button.querySelector('svg')!.getBoundingClientRect();
    return {dx: icon.x + icon.width / 2 - (box.x + box.width / 2), dy: icon.y + icon.height / 2 - (box.y + box.height / 2), width: box.width, height: box.height};
  });
  const results: Record<string, unknown> = {};
  for (const chatOpen of [false, true]) {
    for (const size of sizes) {
      await page.setViewportSize(size);
      if (await chat.isVisible() !== chatOpen && await toggle.isVisible()) await toggle.click();
      await expect(close).toBeVisible();
      const measured = await offset();
      results[`${size.width}x${size.height}${chatOpen ? ' chat' : ''}`] = measured;
    }
  }
  await page.setViewportSize(sizes[0]);
  await page.locator('#mini-dialog .mini-top').screenshot({path: test.info().outputPath('bar-1440.png')});
  console.log(JSON.stringify(results));
  for (const [name, measured] of Object.entries(results) as [string, {dx: number; dy: number}][]) {
    expect(Math.abs(measured.dx), name).toBeLessThan(.5);
    expect(Math.abs(measured.dy), name).toBeLessThan(.5);
  }
});
