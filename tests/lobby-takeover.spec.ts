import { test, expect, type Page } from '@playwright/test';
import { selectEntryMode, roomNetwork } from './entry-mode';

const connected = (page: Page) => expect.poll(async () => (await roomNetwork(page))?.status, { timeout: 40000 }).toBe('connected');
const enter = async (page: Page) => { await page.goto('/?mode=casino', { waitUntil: 'domcontentloaded' }); await selectEntryMode(page, 'casino'); };

test('a phone takes the hall over from a computer, and the computer can take it back', async ({ browser, baseURL }) => {
  const desktop = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 }, locale: 'ru-RU' });
  const phone = await browser.newContext({ baseURL, viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, locale: 'ru-RU' });
  try {
    const login = await desktop.request.post('/api/auth/login', { data: { email: `takeover-${crypto.randomUUID()}@example.test`, password: 'Local-takeover-123!' }, headers: { Origin: baseURL! } });
    expect(login.ok(), await login.text()).toBe(true);
    await desktop.request.post('/api/auth/adult', { data: { confirm: true }, headers: { Origin: baseURL! } });
    // The same account on the second device.
    await phone.addCookies(await desktop.cookies());
    const first = await desktop.newPage(), second = await phone.newPage();
    await enter(first); await connected(first);
    await enter(second);
    const button = second.locator('#retry-entry'), message = second.locator('#connection-step .auth-description');
    await expect(button).toHaveText('Войти здесь', { timeout: 30000 });
    await expect(message).toContainText('уже в зале на другом устройстве');
    await expect(second.locator('#new-room')).toBeHidden();
    expect((await roomNetwork(first))?.status, 'the computer stays until the player decides').toBe('connected');
    expect(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await second.screenshot({ path: 'artifacts/work/lobby-takeover/phone.png' });

    await button.tap(); await connected(second);
    await expect(second.locator('#join-dialog')).toBeHidden();
    await expect(first.locator('#connection-step .auth-description')).toContainText('открыт на другом устройстве', { timeout: 15000 });
    await expect(first.locator('#retry-entry')).toHaveText('Войти здесь');
    await first.screenshot({ path: 'artifacts/work/lobby-takeover/desktop.png' });
    // The closed device must not come back by itself.
    await first.waitForTimeout(5000);
    expect((await roomNetwork(second))?.status).toBe('connected');

    await first.locator('#retry-entry').click(); await connected(first);
    await expect(first.locator('#join-dialog')).toBeHidden();
    await expect(second.locator('#retry-entry')).toHaveText('Войти здесь', { timeout: 15000 });
  } finally { await desktop.close(); await phone.close(); }
});
