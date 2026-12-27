import type { Page } from '@playwright/test';

/** Chooses a mode tile; with a session the tile only selects, so the panel button then opens the mode. */
export async function selectEntryMode(page: Page, mode: 'club' | 'casino' = 'club') {
  await page.locator(`.entry-options [data-entry-mode="${mode}"]`).click();
  const go = page.locator('#entry-continue'), form = page.locator('#login-form'), adult = page.locator('#entry-adult-yes');
  await go.or(form).or(adult).first().waitFor({ timeout: 30000 }).catch(() => {});
  if (await go.isVisible()) await go.click();
  if (await form.isVisible()) return;
  // A new account is asked its age once; the answer itself opens the chosen mode.
  const asked = await page.waitForFunction(() => document.querySelector('#entry-adult-yes') ? 'age'
    : document.querySelector('.entry-options')?.getClientRects().length ? '' : 'open', undefined, { timeout: 8000 })
    .then(result => result.jsonValue()).catch(() => '');
  if (asked === 'age') await adult.click();
}

/** Reads the room test hook without failing while the club bundle is still loading after the entry choice. */
export function roomState(page: Page) {
  return page.evaluate(() => (window as any).royalDemo?.getState() ?? null);
}

/** Network state through the same hook; null until the club bundle has loaded. */
export function roomNetwork(page: Page) {
  return page.evaluate(() => (window as any).royalDemo?.getNetworkState() ?? null);
}

/** The bar button walks the player to Mira only once the room world exists; wait for it instead of clicking into a no-op. */
export async function openBar(page: Page) {
  const dialog = page.locator('#bar-dialog');
  await page.waitForFunction(() => Boolean((window as any).royalDemo?.isWorldLoaded?.()), undefined, { timeout: 30000 });
  if (await page.locator('.phone-floor').isVisible()) {
    await page.locator('.phone-floor').tap();
    await page.locator('.phone-sheet').getByText(/К бару Миры|Mira’s bar/).tap();
    await page.locator('.phone-action').filter({ hasText: /Поговорить|Talk/ }).tap({ timeout: 20000 });
    await dialog.waitFor();
    return;
  }
  for (let attempt = 0; attempt < 6 && !(await dialog.isVisible()); attempt++) {
    await page.locator('#visit-bar').click();
    await dialog.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  }
  await dialog.waitFor({ state: 'visible', timeout: 1000 });
}

/** Opens the player menu in the header, where account, outfit, settings and sign-out live. */
export async function openPlayerMenu(page: Page) {
  const menu = page.locator('#profile-menu');
  if (!(await menu.count())) return;
  if (!(await menu.evaluate(element => element.matches(':popover-open')))) await page.locator('.profile-toggle').click();
}

/** On phones the wallets and room tools sit in the player menu; open it when the item is not in the header row. */
export async function revealHeaderItem(page: Page, selector: string) {
  if (!(await page.locator(selector).isVisible())) await openPlayerMenu(page);
}

/** Floor chat checks use the room tab; the casino-wide tab allows one message every five seconds. */
export async function openRoomChat(page: Page) {
  // The dock is hidden outside chat locations, so select the tab without requiring it to be visible.
  await page.locator('[data-chat-tab="room"]').waitFor({ state: 'attached', timeout: 30000 });
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[data-chat-tab="room"]')!.click());
  await page.waitForFunction(() => document.querySelector('#chat-panel')?.getAttribute('data-tab') === 'room');
}
