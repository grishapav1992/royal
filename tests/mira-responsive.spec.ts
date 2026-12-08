import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { selectEntryMode } from './entry-mode';

const dialogueHarness = build({ entryPoints: ['src/ui/MiraChat.ts'], bundle: true, write: false, format: 'iife', globalName: 'MiraChatTest', platform: 'browser' });

async function mountDialogue(page: Page) {
  await page.route('**/api/npc/mira', route => route.fulfill({ json: route.request().method() === 'GET'
    ? { turns: [{ role: 'assistant', content: 'Тебе вино? Угощаю.' }], drinkOffer: 'wine', ai: false }
    : { reply: 'Слышу тебя.', drinkOffer: 'wine' } }));
  // A disposable account opens the real online room with chat; the harness replaces the bar dialogue inside that room panel.
  const request = page.context().request;
  expect((await request.post('/api/auth/login', { data: { email: `mira-harness-${crypto.randomUUID()}@example.test`, password: 'Mira-harness-check-123!' } })).ok()).toBe(true);
  expect((await request.post('/api/auth/character', { data: { skin: 0 } })).ok()).toBe(true);
  await page.goto('/');
  await selectEntryMode(page);
  await expect(page.locator('#chat-panel')).toBeVisible({ timeout: 30000 });
  // Mount only after the account has loaded: its royal-account event resets any open Mira dialogue to the greeting.
  await expect.poll(() => page.evaluate(() => (window as any).royalDemo?.getNetworkState()?.status), { timeout: 30000 }).toBe('connected');
  await page.addScriptTag({ content: (await dialogueHarness).outputFiles[0].text });
  await page.evaluate(() => {
    document.querySelector<HTMLDialogElement>('#join-dialog')?.close();
    const previous = document.querySelector<HTMLDialogElement>('#bar-dialog')!;
    previous.close(); previous.remove();
    const { MiraChat } = (window as any).MiraChatTest;
    const dialog = document.createElement('dialog'); dialog.id = 'bar-dialog'; dialog.className = 'bar-dialog';
    const fixture = { state: { skin: 0, soberAt: 0, action: 'idle', drink: '' }, accepted: true, calls: [] as string[] };
    const chat = new MiraChat(dialog, {
      playerState: () => fixture.state,
      onDrink: id => { fixture.calls.push(id); return fixture.accepted; },
    });
    dialog.querySelector('[data-close]')!.addEventListener('click', () => dialog.close());
    Object.assign(window, { miraFixture: fixture, miraChatFixture: chat });
    chat.open(); dialog.show();
  });
  await expect(page.locator('.mira-status')).toBeEmpty();
}

async function expectInsideDialogue(page: Page, selector: string, scrollable = false) {
  const result = await page.locator(selector).evaluate((element, scrollable) => {
    const bounds = element.getBoundingClientRect(), dialog = document.querySelector('#bar-dialog')!.getBoundingClientRect();
    const clip = scrollable ? element.closest('.mira-menu')!.getBoundingClientRect() : dialog;
    const topY = Math.max(bounds.top, clip.top), bottomY = Math.min(bounds.bottom, clip.bottom);
    const top = document.elementFromPoint(bounds.x + bounds.width / 2, (topY + bottomY) / 2);
    return { inside: (scrollable ? bottomY - topY > 4 : bounds.top >= dialog.top && bounds.bottom <= dialog.bottom) && bounds.left >= dialog.left && bounds.right <= dialog.right,
      clickable: !!top && (element === top || element.contains(top)) };
  }, scrollable);
  expect(result).toEqual({ inside: true, clickable: true });
}

test('short landscape dialogue keeps the reply lines, offer and drink menu usable', async ({ page }) => {
  await mountDialogue(page);
  for (const viewport of [{ width: 667, height: 375 }, { width: 568, height: 320 }, { width: 490, height: 350 }, { width: 390, height: 350 }, { width: 701, height: 300 }]) {
    await page.setViewportSize(viewport);
    await expect(page.locator('#bar-dialog')).toHaveClass(/mira-scroll/);
    // The bar answers with prepared lines: the guest picks one, there is no free reply field or data notice.
    await expect(page.locator('.mira-answer')).toBeHidden();
    await expect(page.locator('.mira-memory-note')).toBeHidden();
    await expectInsideDialogue(page, '.mira-choices button >> nth=0');
    await expectInsideDialogue(page, '.mira-leave');
    const offer = page.locator('.mira-drink-offer .mira-drink-take');
    await expect(offer).toBeVisible();
    await offer.scrollIntoViewIfNeeded(); await offer.click({ timeout: 4000 });
    await expect.poll(() => page.evaluate(() => (window as any).miraFixture.calls.at(-1))).toBe('wine');
    await expect(offer).toBeDisabled();
    await expect(page.locator('.mira-player')).not.toHaveClass(/is-drinking/);
    await page.evaluate(() => {
      const fixture = (window as any).miraFixture;
      fixture.state.action = 'drink'; fixture.state.drink = 'wine';
    });
    await expect(page.locator('.mira-player')).toHaveClass(/is-drinking/);
    await page.evaluate(() => { (window as any).miraFixture.state.action = 'idle'; });
    await expect(offer).toBeEnabled();
    await page.locator('.mira-choices button').first().click();
    await expect(page.locator('.mira-log')).toHaveText('Слышу тебя.');
    await page.getByRole('button', { name: 'Напитки', exact: true }).click();
    const whisky = page.locator('[data-drink="whisky"]');
    await expectInsideDialogue(page, '.mira-leave');
    await whisky.scrollIntoViewIfNeeded(); await expectInsideDialogue(page, '[data-drink="whisky"]', true);
    await whisky.click();
    await expect.poll(() => page.evaluate(() => (window as any).miraFixture.calls.at(-1))).toBe('whisky');
    await page.evaluate(() => {
      const fixture = (window as any).miraFixture;
      fixture.state.action = 'drink'; fixture.state.drink = 'whisky';
    });
    await expect(page.locator('.mira-player')).toHaveClass(/is-drinking/);
    await page.evaluate(() => { (window as any).miraFixture.state.action = 'idle'; });
    await expect(whisky).toBeEnabled();
    await page.getByRole('button', { name: 'Разговор', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Уйти', exact: true }).click();
  await expect(page.locator('#bar-dialog')).toBeHidden();
});

test('drink animation waits for accepted room state and rejects a failed command', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await mountDialogue(page);
  const offer = page.locator('.mira-drink-offer .mira-drink-take'), player = page.locator('.mira-player');
  await page.evaluate(() => { (window as any).miraFixture.accepted = false; });
  await offer.click();
  await expect(player).not.toHaveClass(/is-drinking/);
  await expect(offer).toBeEnabled();
  await expect(page.locator('.mira-status')).toContainText('Не получилось взять напиток');
  await page.evaluate(() => { (window as any).miraFixture.accepted = true; });
  await offer.click();
  await expect(player).not.toHaveClass(/is-drinking/);
  await expect(offer).toBeDisabled();
  await expect(page.locator('.mira-player figcaption small')).toHaveText('Ждёшь напиток…');
  await page.evaluate(() => {
    const fixture = (window as any).miraFixture;
    fixture.state.action = 'drink'; fixture.state.drink = 'wine';
  });
  await expect(player).toHaveClass(/is-drinking/);
  await expect(page.locator('.mira-player figcaption small')).toHaveText('Пьёшь: Вино');
  await page.evaluate(() => { (window as any).miraFixture.state.action = 'idle'; });
  await expect(offer).toBeEnabled();
  await offer.click();
  await expect(offer).toBeDisabled();
  await expect(page.locator('.mira-status')).toHaveText('Напиток не получен. Попробуй ещё раз.', { timeout: 6500 });
  await expect(player).not.toHaveClass(/is-drinking/);
  await expect(offer).toBeEnabled();
});
