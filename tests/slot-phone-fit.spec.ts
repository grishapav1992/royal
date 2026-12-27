/** Phone layout of the slots that use src/ui/slotKit/SlotPhoneFit.ts, checked in the real host with a paid round. */
import {expect, type Page, type Response} from '@playwright/test';
import {test} from './themed-room';
import {chooseGame, enterGameHall} from './game-layout-host';

const GAMES = [
 {id: 'studio-thunder-hall', frame: '.th-frame', spin: '.th-spin', field: '.th-stake-input'},
 {id: 'studio-mira-bar', frame: '.mb-frame', spin: '.mb-spin', field: '.mb-stake-input'},
 {id: 'studio-heatwave', frame: '.hw-frame', spin: '.hw-spin', field: '.hw-stake-input'},
];
const UPRIGHT = {width: 393, height: 660}, SIDEWAYS = {width: 844, height: 350}, KEYBOARD = {width: 393, height: 380};

const settle = (page: Page) => page.waitForTimeout(400);
const overflow = (page: Page) => page.locator('#mini-dialog .mini-stage').evaluate(stage => stage.scrollHeight - stage.clientHeight);

for (const game of GAMES) test(`phone layout with a paid round: ${game.id}`, async ({page, roomPath}) => {
 await enterGameHall(page, roomPath);
 await chooseGame(page, game.id);
 const frame = page.locator(game.frame), spin = page.locator(game.spin);
 await page.setViewportSize(UPRIGHT);
 await expect(frame).toHaveAttribute('data-fit', 'portrait');
 await expect(spin).toBeEnabled({timeout: 40000});
 await settle(page);
 expect(await overflow(page)).toBeLessThanOrEqual(0);
 await expect(spin).toBeInViewport({ratio: 1});

 // The minimum round debits exactly ten cents, once.
 const rounds: Response[] = [];
 page.on('response', response => { if (response.request().method() === 'POST' && response.url().endsWith('/api/demo-wallet/expansion')) rounds.push(response); });
 await spin.click();
 await expect.poll(() => rounds.length, {timeout: 20000}).toBeGreaterThan(0);
 const operation = rounds[0].request().postDataJSON(), answer = await rounds[0].json();
 expect(operation).toMatchObject({gameId: game.id, action: 'start', stakeUnits: '10'});
 const bets = answer.wallet.entries.filter((entry: {kind: string}) => entry.kind === 'bet');
 expect(bets).toHaveLength(1);
 expect(bets[0]).toMatchObject({amount: -0.1, operationId: operation.id});

 // Rotation during the round changes the layout and keeps everything inside the window.
 await page.setViewportSize(SIDEWAYS);
 await expect(frame).toHaveAttribute('data-fit', 'landscape');
 await settle(page);
 expect(await overflow(page)).toBeLessThanOrEqual(0);
 await page.setViewportSize(UPRIGHT);
 await expect(frame).toHaveAttribute('data-fit', 'portrait');
 await settle(page);
 expect(rounds.length).toBe(1);
});

for (const game of GAMES) test(`phone layout with the keyboard and a rotated tablet: ${game.id}`, async ({page, roomPath}) => {
 await enterGameHall(page, roomPath);
 await chooseGame(page, game.id);
 const frame = page.locator(game.frame), field = page.locator(game.field);
 await page.setViewportSize(UPRIGHT);
 await expect(field).toBeEnabled({timeout: 40000});
 await settle(page);
 const height = (await frame.boundingBox())!.height;
 await field.click();
 await page.setViewportSize(KEYBOARD);
 await settle(page);
 await expect(frame).toHaveAttribute('data-fit', 'portrait');
 expect((await frame.boundingBox())!.height).toBe(height);
 await field.scrollIntoViewIfNeeded();
 await expect(field).toBeInViewport();
 await page.setViewportSize(UPRIGHT);
 await field.blur();
 await settle(page);
 expect(await overflow(page)).toBeLessThanOrEqual(0);

 // After an upright tablet the sideways one shows the game in the middle of the window, as on a computer.
 await page.setViewportSize({width: 768, height: 1024});
 await settle(page);
 await page.setViewportSize({width: 1024, height: 768});
 await settle(page);
 await expect(frame).not.toHaveAttribute('data-fit');
 const box = (await frame.boundingBox())!, stage = (await page.locator('#mini-dialog .mini-stage').boundingBox())!;
 expect(Math.abs((box.y - stage.y) - (stage.y + stage.height - box.y - box.height))).toBeLessThan(6);
});
