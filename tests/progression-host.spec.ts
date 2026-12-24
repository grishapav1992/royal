import { openPlayerMenu, revealHeaderItem } from './entry-mode';
import { selectEntryMode } from './entry-mode';
import { test, expect, type Page } from '@playwright/test';
import { ROYAL_PLATFORM_GAMES } from '../src/shared/arcadeCatalog';

const rewardSlotsInCatalogue = ['royal-coins', 'royal-fruits'].every(game => ROYAL_PLATFORM_GAMES.includes(game));

async function enter(page: Page, waitForProgression = true) {
  await page.goto('/?mode=club');
  await selectEntryMode(page);
  await page.getByLabel('Почта', { exact: true }).fill('progression-player-' + crypto.randomUUID() + '@example.test');
  await page.getByLabel('Пароль', { exact: true }).fill('Progression-host-test-42!');
  await page.locator('#login-button').click();
  await page.locator('#entry-adult-yes').click();
  await expect(page.locator('#character-step')).toBeVisible();
  await page.getByRole('button', { name: 'Войти в зал', exact: true }).click();
  await expect(page.locator('#join-dialog')).toBeHidden({ timeout: 25000 });
  await expect.poll(() => page.evaluate(() => (window as any).royalDemo.getState().online)).toBe(true);
  if (waitForProgression) await expect(page.locator('#progression-button')).toHaveText('Уровень 1');
}
async function unlock(page: Page, confirm = true) {
  const funding = await page.request.post('/__test/progression/fund'); expect(funding.ok()).toBe(true);
  const result = await page.evaluate(async () => {
    const { account } = await (await fetch('/api/auth/me')).json();
    const headers = { 'Content-Type': 'application/json', 'X-Royal-Account-Id': account.id };
    // The same 1,000 turnover in stakes below the bank's risk limit.
    for (let i = 0; i < 10; i++) {
      const response = await fetch('/api/demo-wallet/operations', { method: 'POST', headers,
        body: JSON.stringify({ id: crypto.randomUUID(), kind: 'play', amount: 100, gameId: 'royal-coins', rulesVersion: 1, input: {} }) });
      if (!response.ok) throw Error(await response.text());
    }
    return (await fetch('/api/progression', { headers })).json();
  });
  expect(result.level).toBeGreaterThanOrEqual(10); expect(result.grants).toHaveLength(2);
  expect(result.bonusTrack.earned.map((b: any) => b.level)).toEqual([3,6,7,8,9]);
  if (confirm) {
    const notice = page.locator('#level-reward-dialog');
    for (const level of result.pendingRewardLevels) {
      await expect(notice.getByRole('heading')).toHaveText(`Награды за ${level}-й уровень`);
      await notice.getByRole('button', { name: 'OK' }).click();
    }
    await expect(notice).toBeHidden();
  }
  return result;
}
async function open(page: Page) {
  // The levels button can sit in the player menu since the header redesign.
  await revealHeaderItem(page, '#progression-button');
  await page.locator('#progression-button').click();
  await expect(page.locator('#progression-dialog')).toBeVisible();
  await expect(page.locator('[data-progression-roadmap] button')).toHaveCount(100);
  await expect(page.locator('#progression-dialog #club-chat-dock')).toBeVisible();
  await expect(page.locator('#chat-input')).toBeInViewport();
}

test('player actions show the live level and rank before a duel by keyboard or touch', async ({ page, browser }) => {
  // Club duels are available on touch tablets. Phones use the catalogue tested below.
  const mobile = await browser.newContext({ viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true });
  try {
    await enter(page);
    const other = await mobile.newPage();
    await enter(other);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => (window as any).royalDemo.getState().remotePositions.length)).toBe(1);
    await page.keyboard.press('e');
    const menu = page.locator('#player-actions');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.player-menu-rank')).toContainText('Уровень 1');
    await expect(menu.locator('.player-menu-rank span')).toHaveText('Зашёл погреться');

    await other.bringToFront();
    await unlock(other);
    await page.bringToFront();
    await expect(menu.locator('.player-menu-rank')).toContainText('Уровень 10');
    await expect(menu.locator('.player-menu-rank span')).toHaveText('Гроза автомата у входа');
    await menu.getByRole('button', { name: 'Цу-е-фа' }).click();
    // These accounts have no money, so the stake step offers to top up instead.
    await expect(menu.locator('header strong')).toHaveText('Цу-е-фа');
    await expect(menu.locator('[data-top-up]')).toBeVisible();

    const remote = await other.evaluate(() => (window as any).royalDemo.getState().remotePositions[0]);
    const point = await worldPoint(other, remote.x, remote.y - 24);
    await other.touchscreen.tap(point.x, point.y);
    const mobileMenu = other.locator('#player-actions');
    await expect(mobileMenu).toBeVisible();
    await expect(mobileMenu.locator('.player-menu-rank')).toContainText('Уровень 1');
    await expect(mobileMenu.locator('.player-menu-rank span')).toHaveText('Зашёл погреться');
    await expect(mobileMenu.getByRole('button', { name: 'Шахматы' })).toBeInViewport();
  } finally { await mobile.close(); }
});

test('paid spin result is shown before level feedback and another player sees the new level', async ({ page, browser }) => {
  const observer = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await enter(page);
    const other = await observer.newPage();
    await enter(other);
    const player = await page.evaluate(() => (window as any).royalDemo.getNetworkState().selfId);
    const label = () => other.evaluate(id => (window as any).royalDemo.getState().remotePositions.find((value: any) => value.id === id)?.label, player);
    await expect.poll(label).toContain('Зашёл погреться');
    await page.bringToFront();
    expect((await page.request.post('/__test/progression/fund')).ok()).toBe(true);
    await page.getByRole('button', { name: 'Казино', exact: true }).click();
    await page.locator('#casino-catalog [data-platform-game="royal-roulette"]').click({ timeout: 10000 });
    const spin = page.locator('[data-rr-spin]');
    const banner = page.locator('.level-up-banner');
    const notice = page.locator('#level-reward-dialog');
    await expect(spin).toBeEnabled({ timeout: 15000 });
    await page.locator('[data-rr-amount="50"]').click();
    await spin.click();
    await expect(banner).toContainText('Уровень 4!', { timeout: 12000 });
    await expect(banner).toBeVisible();
    await expect(notice).toBeHidden();
    await expect(banner).toBeHidden();
    await page.locator('[data-rr-amount="20"]').click();

    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/demo-wallet/operations', async route => {
      const response = await route.fetch();
      await hold;
      await route.fulfill({ response });
    }, { times: 1 });
    await spin.click();
    try {
      await expect.poll(label).toContain('ур. 5');
      await expect.poll(label).toContain('Охотник за жетонами');
      await expect(page.locator('#progression-button')).toHaveText('Уровень 5');
      await expect(banner).toBeHidden();
      await expect(notice).toBeHidden();
    } finally { release(); }
    await expect(banner).toHaveText('Уровень 5!', { timeout: 12000 });
    await expect(banner).toBeVisible();
    await expect(page.locator('[data-rr-number]')).toHaveText(/^\d+$/);
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('Бесплатные спины: 5 по $0,5 за спин.');
    await expect(notice).not.toContainText(/Royal (Coins|Fruits)/);
    await expect(notice).toContainText('Бесплатные генерации скина: 1');
    await expect(page.locator('#mini-dialog')).toBeVisible();
    await notice.getByRole('button', { name: 'OK' }).click();
    await expect(notice).toBeHidden();
  } finally { await observer.close(); }
});

test('reward windows follow milestone order and resume at the first unconfirmed reward after reload', async ({ page }) => {
  await enter(page);
  await unlock(page, false);
  const notice = page.locator('#level-reward-dialog');
  await expect(notice.getByRole('heading')).toHaveText('Награды за 5-й уровень');
  await notice.getByRole('button', { name: 'OK' }).click();
  await expect(notice.getByRole('heading')).toHaveText('Награды за 10-й уровень');
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set('mode', 'casino');
    history.replaceState(history.state, '', url);
  });
  await page.reload(); await selectEntryMode(page, 'casino');
  await expect(notice.getByRole('heading')).toHaveText('Награды за 10-й уровень', { timeout: 25000 });
  await expect(page.locator('body')).toHaveAttribute('data-entry-mode', 'casino');
  expect(await page.evaluate(() => (window as any).royalDemo.isWorldLoaded())).toBe(false);
  await notice.getByRole('button', { name: 'OK' }).click();
  await expect(notice).toBeHidden();
  await page.reload(); await selectEntryMode(page, 'casino');
  await expect(page.locator('#join-dialog')).toBeHidden({ timeout: 25000 });
  await expect(page.locator('#progression-button')).toHaveText('Уровень 10');
  await expect(notice).toBeHidden();
});

test('a phone casino player uses level spins from the reward window and reaches the atelier in the club', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await enter(page);
    const before = await unlock(page, false);
    await page.evaluate(() => {
      const url = new URL(location.href);
      url.searchParams.set('mode', 'casino');
      history.replaceState(history.state, '', url);
    });
    await page.reload(); await selectEntryMode(page, 'casino');
    const notice = page.locator('#level-reward-dialog'), levels = page.locator('#progression-dialog');
    await expect(notice.getByRole('heading')).toHaveText('Награды за 5-й уровень', { timeout: 25000 });
    const use = notice.getByRole('button', { name: 'Использовать спины' });
    await expect(use).toBeFocused();
    await expect(notice.getByRole('button', { name: 'OK' })).toBeInViewport();
    expect(await notice.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath('notice-phone.png') });

    // A failed confirmation keeps the window and its rewards.
    await page.route('**/api/progression/reward-notices', route => route.abort('failed'), { times: 1 });
    await use.click();
    await expect(notice.getByRole('alert')).toHaveText('Не удалось сохранить. Нажми кнопку ещё раз.');
    await expect(levels).toBeHidden();
    await use.click();
    await expect(notice).toBeHidden();
    await expect(levels).toBeVisible();
    await expect(page.locator('[data-progression-tab="rewards"]')).toHaveAttribute('aria-pressed', 'true');
    const pack = page.locator('.progression-grant').first();
    await expect(pack).toContainText('Награда за уровень 5');
    const spin = pack.getByRole('button', { name: 'Использовать спин' });
    await expect(spin).toBeInViewport();
    // A closed chat leaves no empty strip under the rewards.
    expect(await levels.evaluate(element => element.clientHeight - element.querySelector('.game-chat-game')!.clientHeight)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('rewards-phone.png') });
    const received = page.waitForResponse(reply => reply.url().endsWith('/api/progression/spins') && reply.request().method() === 'POST');
    await spin.click();
    const accepted = await received; expect(accepted.ok()).toBe(true);
    expect((await accepted.json()).grantId).toBe(before.grants[0].id);
    await expect(page.locator('.progression-payout')).toBeInViewport();
    await expect(pack).toContainText('Осталось: 4 из 5');
    await page.screenshot({ path: info.outputPath('spin-result-phone.png') });

    // The second reward waits for the rewards window to close.
    await expect(notice).toBeHidden();
    await page.locator('[data-progression-close]').click();
    await expect(notice.getByRole('heading')).toHaveText('Награды за 10-й уровень');
    await use.click();
    await expect(pack).toContainText('Награда за уровень 10');
    await page.locator('[data-progression-atelier]').first().click();
    await expect(page.locator('body')).toHaveAttribute('data-entry-mode', 'club', { timeout: 25000 });
    await expect(page.locator('#skin-studio-dialog')).toBeVisible({ timeout: 30000 });
    await expect(page.locator('.skin-free-generations')).toContainText('2');
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

test('level spins used over an open game hold its stakes and return to the same game', async ({ page }, info) => {
  await enter(page);
  expect((await page.request.post('/__test/progression/fund')).ok()).toBe(true);
  await page.getByRole('button', { name: 'Казино', exact: true }).click();
  await page.locator('#casino-catalog [data-platform-game="royal-roulette"]').click();
  const bet = page.locator('[data-rr-spin]'), game = page.locator('#mini-dialog'), notice = page.locator('#level-reward-dialog');
  await expect(bet).toBeEnabled({ timeout: 15000 });
  await unlock(page, false);
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await expect(notice.getByRole('heading')).toHaveText('Награды за 5-й уровень', { timeout: 25000 });
  await notice.getByRole('button', { name: 'Использовать спины' }).click();
  const levels = page.locator('#progression-dialog');
  await expect(levels).toBeVisible();
  await expect(levels.locator('#club-chat-dock')).toBeVisible();
  await expect(game).toHaveAttribute('open', '');
  await expect(bet).toBeDisabled();
  await page.locator('[data-progression-grant]').first().click();
  await expect(page.locator('.progression-grant').first()).toContainText('Осталось: 4 из 5');
  await expect(bet).toBeDisabled();
  await page.screenshot({ path: info.outputPath('rewards-over-game.png') });
  await page.locator('[data-progression-close]').click();
  await expect(notice.getByRole('heading')).toHaveText('Награды за 10-й уровень');
  await notice.getByRole('button', { name: 'OK' }).click();
  await expect(notice).toBeHidden();
  await expect(game).toBeVisible();
  await expect(game.locator('#club-chat-dock')).toBeVisible();
  await expect(bet).toBeEnabled();
});

test('a game that opens after the reward window never covers it', async ({ page }) => {
  await enter(page);
  await page.getByRole('button', { name: 'Казино', exact: true }).click();
  await expect(page.locator('#casino-catalog [data-platform-game="royal-roulette"]')).toBeVisible();
  await unlock(page, false);
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  const notice = page.locator('#level-reward-dialog'), ok = notice.getByRole('button', { name: 'OK' });
  await expect(notice.getByRole('heading')).toHaveText('Награды за 5-й уровень', { timeout: 25000 });
  // A character reaching a cabinet opens the game the same way, without another click.
  await page.locator('#casino-catalog [data-platform-game="royal-roulette"]').evaluate((tile: HTMLElement) => tile.click());
  await expect(page.locator('#mini-dialog')).toHaveAttribute('open', '');
  await expect(notice.getByRole('button', { name: 'Использовать спины' })).toBeFocused();
  await ok.click({ timeout: 5000 });
  await expect(notice.getByRole('heading')).toHaveText('Награды за 10-й уровень');
  await ok.click({ timeout: 5000 });
  await expect(notice).toBeHidden();
  await expect(page.locator('[data-rr-spin]')).toBeEnabled({ timeout: 15000 });
});

test('late initial progress and a hidden roulette result still show feedback and protect the wallet', async ({ page }) => {
  let releaseProgression!: () => void;
  const initialRead = new Promise<void>(resolve => { releaseProgression = resolve; });
  await page.route('**/api/progression', async route => {
    await initialRead;
    if (route.request().failure()) return;
    await route.continue();
  });
  const banner = page.locator('.level-up-banner');
  const notice = page.locator('#level-reward-dialog');
  const spin = page.locator('[data-rr-spin]');
  try {
    await enter(page, false);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect((await page.request.post('/__test/progression/fund')).ok()).toBe(true);
    await page.getByRole('button', { name: 'Казино', exact: true }).click();
    await page.locator('#casino-catalog [data-platform-game="royal-roulette"]').click();
    await expect(spin).toBeEnabled({ timeout: 15000 });
    await page.locator('[data-rr-amount="50"]').click();
    await spin.click();
    await expect(page.locator('[data-rr-number]')).toHaveText(/^\d+$/);
    await expect(page.locator('#progression-button')).toHaveText('Уровень …');
  } finally { releaseProgression(); }
  await expect(banner).toContainText('Уровень 4!', { timeout: 15000 });
  await expect(banner).toBeVisible();
  await expect(banner).toBeHidden();

  let releaseRound!: () => void;
  const roundReply = new Promise<void>(resolve => { releaseRound = resolve; });
  await page.route('**/api/demo-wallet/operations', async route => {
    const response = await route.fetch();
    await roundReply;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('[data-rr-amount="20"]').click();
  await spin.click();
  await expect(page.locator('.rr-root')).toHaveAttribute('data-busy', 'true');
  try {
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    releaseRound();
    await expect(page.locator('.rr-root')).toHaveAttribute('data-busy', 'false', { timeout: 10000 });
    await expect(notice).toBeHidden();
  } finally {
    releaseRound();
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }
  await expect(notice.getByRole('heading')).toHaveText('Награды за 5-й уровень', { timeout: 12000 });
  await expect(page.locator('#mini-dialog')).toBeVisible();
  await expect(spin).toBeDisabled();
  const automaticStart = await page.evaluate(async () => {
    const host = (globalThis as any)[Symbol.for('royal.game-host.v1')];
    try {
      await host.expansionClient.act({ action: 'start', gameId: 'studio-caramel-carnival', stakeUnits: '10', settings: { caramel: { mode: 'normal' } } });
      return 'accepted';
    } catch (error) { return (error as Error).message; }
  });
  expect(automaticStart).toBe('Сначала проверь предыдущую операцию кошелька.');
  await notice.getByRole('button', { name: 'OK' }).click();
  await expect(notice).toBeHidden();
  await expect(spin).toBeEnabled();
});

test('the real host keeps local levels, shared free-spin packs and chat usable on desktop and mobile', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await enter(page); const before = await unlock(page); await open(page);
  await expect(page.locator('[data-progression-current-level]')).toHaveText(String(before.level));
  await expect(page.locator('[data-progression-location]')).toHaveText('Южный парк');
  await page.locator('[data-progression-level="100"]').click();
  await expect(page.locator('[data-progression-detail]')).toContainText('Уровень 100');
  await page.locator('[data-progression-tab="rewards"]').click();
  await expect(page.locator('.progression-grant')).toHaveCount(8);
  await expect(page.locator('.progression-skin-grant')).toHaveCount(2);
  await expect(page.locator('.progression-grant').first()).toContainText('Royal Coins');
  const response = page.waitForResponse(reply => reply.url().endsWith('/api/progression/spins') && reply.request().method() === 'POST');
  await page.locator('[data-grant-level="5"] [data-progression-grant]').click(); const accepted = await response; expect(accepted.ok()).toBe(true);
  const receipt = await accepted.json();
  await expect(page.locator('.progression-symbols span')).toHaveCount(3);
  await expect(page.locator('[data-progression-result]')).toContainText('XP не начисляется');
  const after = await page.evaluate(async () => {
    const { account } = await (await fetch('/api/auth/me')).json();
    return (await fetch('/api/progression', { headers: { 'X-Royal-Account-Id': account.id } })).json();
  });
  expect(after.xp).toBe(before.xp); expect(after.grants[0].remaining).toBe(before.grants[0].remaining - 1);
  await expect(page.locator('.progression-payout')).toContainText('USDT');
  expect(receipt.gameRound.gameId).toBe('royal-coins');
  await page.screenshot({ path: info.outputPath('desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  const chat = page.locator('#progression-dialog');
  await chat.getByRole('button', { name: 'Открыть чат' }).click();
  await expect(page.locator('#chat-input')).toBeInViewport();
  await chat.locator('.game-chat-scrim').click({ position: { x: 8, y: 8 }, timeout: 5000 });
  expect(await page.locator('.progression-scroll').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  const secondGrant = page.locator('[data-progression-grant]').nth(1);
  await expect(async () => {
    await secondGrant.scrollIntoViewIfNeeded({ timeout: 1500 });
    await expect(secondGrant).toBeInViewport({ timeout: 1500 });
  }).toPass({ timeout: 6000 });
  await page.screenshot({ path: info.outputPath('mobile.png') });
  await page.locator('[data-progression-close]').click();
  await expect(page.locator('.workspace > #club-chat-dock')).toBeVisible();
  await page.getByRole('button', { name: 'Профиль и настройки' }).click();
  await expect(page.locator('#progression-button')).toBeInViewport();
  const header = await page.locator('.header').evaluate(element => element.scrollWidth <= element.clientWidth + 1); expect(header).toBe(true);
  expect(errors).toEqual([]);
});

test('bonus track shows the schedule and confirms just one pack after a lost reply', async ({ page }, info) => {
  await enter(page);
  await unlock(page);
  await open(page);
  await page.locator('[data-progression-level="9"]').click();
  await expect(page.locator('[data-progression-detail]')).toContainText('1 + 2 + 3');
  await expect(page.locator('[data-progression-detail]')).toContainText('Пропущенные дни не сгорают');
  await page.screenshot({ path: info.outputPath('track.png') });
  await page.locator('[data-progression-tab="rewards"]').click();
  await expect(page.locator('[data-grant-level="8"] [data-released=true]')).toHaveCount(1);
  await expect(page.locator('[data-grant-level="9"]')).toContainText('Следующее начисление');
  await page.locator('[data-reward-filter="skins"]').click();
  await expect(page.locator('.progression-skin-grant')).toHaveCount(2);
  await expect(page.locator('[data-progression-grant]')).toHaveCount(0);
  await page.locator('[data-reward-filter="choices"]').click();
  const offer = page.locator('[data-bonus-level="7"]');
  await expect(offer).toContainText('10 × 0,1 USDT');
  await expect(offer).toContainText('5 × 0,2 USDT');
  await page.setViewportSize({ width: 390, height: 844 });
  await offer.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('choose-mobile.png') });
  expect(await offer.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.route('**/api/progression/bonus-choice', async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(204);
    await route.abort('failed');
  }, { times: 1 });
  await offer.locator('[data-bonus-choice="1"]').click();
  const chosen = page.locator('[data-grant-level="7"]');
  await expect(chosen).toContainText('5 × 0,2 USDT');
  await expect(offer).toHaveCount(0);
  await chosen.locator('select').selectOption('royal-fruits');
  await page.locator('[data-progression-refresh]').click();
  await expect(chosen.locator('select')).toHaveValue('royal-fruits');
  const before = await current(page);
  await chosen.locator('button').click();
  await expect(chosen).toContainText('Осталось: 4 из 5');
  const after = await current(page);
  expect(after.progression.xp).toBe(before.progression.xp);
  expect(after.progression.bonusTrack.earned.find((b: any) => b.level === 7).grant.remaining).toBe(4);
  expect(after.wallet.balance).toBeGreaterThanOrEqual(before.wallet.balance);
});

test('a lost accepted reward survives reload and replays its original operation without another spin or payout', async ({ page }) => {
  await enter(page); await unlock(page); await open(page); await page.locator('[data-progression-tab="rewards"]').click();
  let original: any, saved: any;
  await page.route('**/api/progression/spins', async route => {
    original = route.request().postDataJSON(); const response = await route.fetch(); expect(response.ok()).toBe(true);
    saved = await response.json(); await route.abort('failed');
  }, { times: 1 });
  await page.locator('[data-progression-grant]').first().click();
  await expect(page.locator('[data-progression-retry]')).toBeVisible();
  await expect(page.locator('[data-progression-retry]')).toBeEnabled();
  await page.reload(); await selectEntryMode(page); await expect(page.locator('#join-dialog')).toBeHidden({ timeout: 25000 }); await open(page);
  const response = page.waitForResponse(reply => reply.url().endsWith('/api/progression/spins') && reply.request().method() === 'POST');
  await page.locator('[data-progression-retry]').click(); const retried = await response; expect(retried.request().postDataJSON()).toEqual(original);
  const receipt = await retried.json(); expect(receipt.replayed).toBe(true); expect(receipt.gameRound).toEqual(saved.gameRound);
  expect(receipt.wallet.balance).toBe(saved.wallet.balance); expect(receipt.remaining).toBe(saved.remaining);
  await expect(page.locator('[data-progression-retry]')).toBeHidden();
});

test('the same location track and shared rewards are fully translated in English', async ({ page }) => {
  await enter(page); await unlock(page);
  await openPlayerMenu(page);
  await page.getByRole('combobox', { name: 'Язык', exact: true }).selectOption('en');
  await selectEntryMode(page);
  await expect(page.locator('#join-dialog')).toBeHidden({ timeout: 25000 }); await open(page);
  await expect(page.locator('#progression-title')).toHaveText('Location levels');
  await page.locator('[data-progression-level="12"]').click();
  await expect(page.locator('[data-progression-detail]')).toContainText('Choose a pack');
  await expect(page.locator('[data-progression-detail]')).toContainText(' or ');
  await expect(page.locator('[data-progression-location]')).toHaveText('South Park');
  await page.locator('[data-progression-tab="rewards"]').click();
  await expect(page.locator('.progression-grant')).toHaveCount(8);
  await expect(page.locator('#progression-dialog .game-chat-game')).not.toContainText(/[А-Яа-яЁё]/);
});

test('a level reward walks to the real atelier, recovers a lost accepted request and creates two choices without a cash debit',async({page},info)=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await enter(page);const before=await unlock(page);await open(page);await page.locator('[data-progression-tab="rewards"]').click();
  // The reward walks the player to the counter; the order window opens there.
  await page.locator('[data-progression-atelier]').first().click();await expect(page.locator('#skin-studio-dialog')).toBeVisible({timeout:25000});await expect(page.locator('#skin-studio-title')).toHaveText('Ателье');
  await expect(page.locator('.skin-free-generations')).toContainText('2');await expect(page.locator('.skin-generate-slot button')).toHaveText('Создать бесплатно');
  const wallet=await page.evaluate(async()=>{const {account}=await(await fetch('/api/auth/me')).json();return(await fetch('/api/demo-wallet',{headers:{'X-Royal-Account-Id':account.id}})).json();});
  let accepted:any;
  await page.route('**/api/skin-studio/generations',async route=>{accepted=route.request().postDataJSON();const response=await route.fetch();expect(response.ok()).toBe(true);await route.abort('failed');},{times:1});
  await page.locator('#skin-prompt').fill('Космонавт в красном костюме');await page.locator('.skin-generate-slot button').click();
  await expect.poll(()=>accepted?.rewardGrantId).toBe(before.skinGrants[0].id);await page.reload(); await selectEntryMode(page);await expect(page.locator('#join-dialog')).toBeHidden({timeout:25000});
  // After a reload the wardrobe button appears once the account has loaded.
  await expect(page.locator('#skin-studio-button')).not.toHaveAttribute('hidden','',{timeout:25000});await openPlayerMenu(page);await page.getByRole('button',{name:'Гардероб',exact:true}).click();
  await expect(page.locator('#skin-studio-dialog .skin-results')).toBeVisible({timeout:25000});
  await expect(page.locator('[data-select-skin]')).toHaveCount(2);
  const state=await page.evaluate(async()=>{const {account}=await(await fetch('/api/auth/me')).json();const headers={'X-Royal-Account-Id':account.id};return {progression:await(await fetch('/api/progression',{headers})).json(),wallet:await(await fetch('/api/demo-wallet',{headers})).json(),atelier:await(await fetch('/api/skin-studio',{headers})).json()};});
  expect(state.atelier.job.id).toBe(accepted.id);expect(state.atelier.job.funding).toBe('reward');expect(state.wallet.balance).toBe(wallet.balance);
  expect(state.progression.xp).toBe(before.xp);expect(state.progression.skinGrants[0].remaining).toBe(0);expect(state.progression.skinGrants[1].remaining).toBe(1);
  await page.locator('[data-select-skin]').first().click();await page.getByRole('button',{name:/^Забрать «/}).click();
  await expect(page.locator('.skin-closet-grid [data-skin-card]')).toHaveCount(1);
  await page.setViewportSize({width:390,height:844});expect(await page.locator('#skin-studio-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await page.screenshot({path:info.outputPath('free-generation-mobile.png')});expect(errors).toEqual([]);
});

async function openSlot(page: Page, game: 'royal-coins' | 'royal-fruits') {
  await page.emulateMedia({reducedMotion:'reduce'});
  if (!await page.locator('#mini-dialog').isVisible()) {
    if(await page.locator('#room-overview').getAttribute('aria-pressed')!=='true')await page.locator('#room-overview').click();
    if((await page.evaluate(()=>(window as any).royalDemo.getState())).x<1100){const point=await worldPoint(page,1100,900);await page.mouse.click(point.x,point.y);
      await expect.poll(async()=>{const state=await page.evaluate(()=>(window as any).royalDemo.getState());return Math.hypot(state.x-1100,state.y-900);},{timeout:25000}).toBeLessThan(30);}
    await page.locator('#games-tab').click();
    await page.locator('[data-cabinet="studio-cosmic-escape"]').click();
    await expect(page.locator('#mini-dialog')).toBeVisible({timeout:30000});
  }
  if(!await page.locator('#mini-game .royal-platform').isVisible())await page.locator('#studio-game-list').click();
  await page.locator('[data-platform-game="'+game+'"]').click();
  await expect(page.locator('#mini-game')).toHaveAttribute('data-game-module-id',game,{timeout:25000});
  await expect(page.locator('[data-reward-mode]')).toBeVisible();
}
async function current(page:Page) {
  return page.evaluate(async()=>{const {account}=await(await fetch('/api/auth/me')).json();const headers={'X-Royal-Account-Id':account.id};
    return {progression:await(await fetch('/api/progression',{headers})).json(),wallet:await(await fetch('/api/demo-wallet',{headers})).json()};});
}
async function freeSpin(page:Page, game:'royal-coins'|'royal-fruits') {
  const selector=game==='royal-coins'?'#coins-spin':'[data-fruits-spin]';
  await expect(page.locator(selector)).toBeEnabled();
  const received=page.waitForResponse(r=>r.url().endsWith('/api/progression/spins')&&r.request().method()==='POST');
  await page.locator(selector).click();const response=await received;expect(response.ok()).toBe(true);
  const result=await response.json();expect(result.gameRound.gameId).toBe(game);
  if(game==='royal-coins')await expect(page.locator('.royal-coins')).not.toHaveClass(/spinning/);
  else await expect(page.locator('.fruits-slot')).toHaveAttribute('data-phase','result');
  return result;
}

test('ordinary Coins and Fruits windows spend one shared packet, stop at zero and retain another nominal',async({page},info)=>{
  test.skip(!rewardSlotsInCatalogue, 'The paid catalogue does not expose both reward slots.');
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await enter(page);const earned=await unlock(page);const before=await current(page);let payout=0;
  await openSlot(page,'royal-coins');await page.locator('[data-reward-mode]').selectOption('500000');
  await expect(page.locator('[data-reward-remaining]')).toContainText('5');
  for(let i=0;i<3;i++){const result=await freeSpin(page,'royal-coins');payout+=Number(result.gameRound.payoutUnits);}
  await openSlot(page,'royal-fruits');await expect(page.locator('[data-reward-mode]')).toHaveValue('500000');
  await expect(page.locator('[data-reward-remaining]')).toContainText('2');
  await expect(page.locator('#mini-dialog #club-chat-dock')).toBeVisible();
  for(let i=0;i<2;i++){const result=await freeSpin(page,'royal-fruits');payout+=Number(result.gameRound.payoutUnits);}
  await expect(page.locator('[data-fruits-spin]')).toBeDisabled();
  await expect(page.locator('[data-reward-mode]')).toHaveValue('500000');
  await expect(page.locator('[data-reward-remaining]')).toContainText('закончились');
  const after=await current(page);expect(after.progression.xp).toBe(earned.xp);
  expect(after.progression.grants[0].remaining).toBe(0);expect(after.progression.grants[1].remaining).toBe(5);
  expect(Math.round(after.wallet.balance*100)).toBe(Math.round(before.wallet.balance*100)+payout);
  await page.screenshot({path:info.outputPath('shared-spins-desktop.png')});
  await page.setViewportSize({width:390,height:844});await expect(page.locator('#chat-input')).toBeInViewport();
  expect(await page.locator('.fruits-slot').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await page.screenshot({path:info.outputPath('shared-spins-mobile.png')});
  await page.locator('[data-reward-mode]').scrollIntoViewIfNeeded();await expect(page.locator('[data-reward-mode]')).toBeInViewport();
  await page.locator('[data-reward-mode]').selectOption('1000000');await page.locator('[data-fruits-spin]').scrollIntoViewIfNeeded();await expect(page.locator('[data-fruits-spin]')).toBeInViewport();
  await freeSpin(page,'royal-fruits');const mobile=await current(page);expect(mobile.progression.grants[1].remaining).toBe(4);expect(mobile.progression.xp).toBe(earned.xp);
  await page.locator('[data-reward-mode]').selectOption('');await expect(page.locator('[data-fruits-stake]')).toHaveValue('1000');
  await expect(page.locator('[data-fruits-spin]')).toHaveText('ВРАЩАТЬ');await page.locator('#mini-dialog .mini-top [data-close]').click();await expect.poll(()=>page.evaluate(()=>(window as any).royalDemo.getState().cabinet)).toBe('');expect(errors).toEqual([]);
});

test('a lost normal-window spin blocks another game and recovers the same game and UUID after reload',async({page})=>{
  test.skip(!rewardSlotsInCatalogue, 'The paid catalogue does not expose both reward slots.');
  await enter(page);await unlock(page);await openSlot(page,'royal-coins');await page.locator('[data-reward-mode]').selectOption('500000');
  let original:any,accepted:any;
  await page.route('**/api/progression/spins',async route=>{original=route.request().postDataJSON();const response=await route.fetch();expect(response.ok()).toBe(true);accepted=await response.json();await route.abort('failed');},{times:1});
  await page.locator('#coins-spin').click();await expect(page.locator('#coins-spin')).toHaveText('Проверить бесплатный спин');
  await expect(page.locator('#coins-spin')).toBeEnabled();await openSlot(page,'royal-fruits');await expect(page.locator('[data-fruits-spin]')).toBeDisabled();
  await page.reload(); await selectEntryMode(page);await expect(page.locator('#join-dialog')).toBeHidden({timeout:25000});await openSlot(page,'royal-coins');
  const received=page.waitForResponse(r=>r.url().endsWith('/api/progression/spins')&&r.request().method()==='POST');
  await page.locator('#coins-spin').click();const response=await received;expect(response.request().postDataJSON()).toEqual(original);
  const replay=await response.json();expect(replay.replayed).toBe(true);expect(replay.gameRound).toEqual(accepted.gameRound);
  expect(replay.remaining).toBe(4);await expect(page.locator('#coins-result')).toContainText('Деньги не списаны');
  await page.locator('#mini-dialog .mini-top [data-close]').click();await openSlot(page,'royal-coins');
  await expect(page.locator('[data-reward-remaining]')).toContainText('4');
});

async function worldPoint(page:Page,x:number,y:number){
  await page.bringToFront();await page.evaluate(()=>document.fonts.ready);
  const box=(await page.locator('#game canvas').boundingBox())!;
  const {view}=await page.evaluate(()=>(window as any).royalDemo.getState());
  return {x:box.x+(x-view.x)*view.zoom*box.width/view.width,y:box.y+(y-view.y)*view.zoom*box.height/view.height};
}

test('phone catalogue keeps bonus choices, chat and scheduled spins usable after reopening', async ({ browser }, info) => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await phone.newPage();
    await page.goto('/?mode=casino');
    await expect(page.locator('#join-dialog')).toHaveAttribute('data-catalog-only', '');
    await page.getByLabel('Почта', { exact: true }).fill('phone-bonus-' + crypto.randomUUID() + '@example.test');
    await page.getByLabel('Пароль', { exact: true }).fill('Progression-host-test-42!');
    await page.locator('#login-button').tap();
    await page.locator('#entry-adult-yes').tap();
    await expect(page.locator('#progression-button')).toHaveText('Уровень 1', { timeout: 20000 });
    const first = await unlock(page);
    const dialog = page.locator('#progression-dialog');
    const show = async () => {
      await revealHeaderItem(page, '#progression-button');
      await page.locator('#progression-button').tap();
      await expect(dialog).toHaveAttribute('data-game-chat', 'closed');
      await page.locator('[data-progression-tab="rewards"]').tap();
    };
    await show();
    await dialog.getByRole('button', { name: 'Открыть чат' }).tap();
    await expect(page.locator('#chat-input')).toBeInViewport();
    await dialog.getByRole('button', { name: 'Закрыть чат' }).tap();
    await page.locator('[data-bonus-choice="0"]').tap();
    const pack = page.locator('[data-grant-level="7"]');
    await expect(pack).toContainText('10 × 0,1 USDT');
    await page.locator('[data-progression-close]').tap();
    await show();
    await expect(pack).toContainText('Осталось: 10 из 10');
    await expect(page.locator('[data-bonus-choice]')).toHaveCount(0);
    const series = page.locator('[data-grant-level="9"]');
    await series.scrollIntoViewIfNeeded();
    await expect(series.locator('[data-released=true]')).toHaveCount(1);
    await expect(series.locator('[data-released=false]')).toHaveCount(2);
    await page.screenshot({ path: info.outputPath('series-phone.png') });
    await series.locator('[data-progression-grant]').tap();
    await expect(series).toContainText('Ждём следующую часть');
    await expect(series.locator('[data-progression-grant]')).toBeDisabled();
    expect((await current(page)).progression.xp).toBe(first.xp);
    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(() => page.locator('.progression-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  } finally { await phone.close(); }
});
