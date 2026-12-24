import { openPlayerMenu, revealHeaderItem, roomState, selectEntryMode } from './entry-mode';
import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { SPIN_TIMING } from '../games/royal-roulette/SpinTimeline';

const proof = 'artifacts/work/entry-modes';
const ageLabel = 'RoyalPark accepts players aged 18 and over';
test.beforeAll(async () => {
  await mkdir(proof, { recursive: true });
  await writeFile(proof + '/owner.json', JSON.stringify({ owner: 'entry-mode-design', purpose: 'Local entry, chat, mode switching and wallet verification', cleanupCondition: 'Keep final screenshots; delete transient test output after verification' }));
});
test.afterEach(async ({ page }) => { await page.request.post('/api/auth/logout').catch(() => {}); });
async function account(page: Page) {
  const response = await page.request.post('/api/auth/login', { data: { email: `entry-${crypto.randomUUID()}@example.test`, password: 'EntryLocal2026!' } });
  expect(response.ok()).toBe(true);
  expect((await page.request.post('/api/auth/adult', { data: { confirm: true } })).ok()).toBe(true);
  expect((await page.request.post('/api/auth/character', { data: { skin: 0 } })).ok()).toBe(true);
  expect((await page.request.post('/__local/entry-credit')).ok()).toBe(true);
}
async function connected(page: Page) {
  try { await expect(page.locator('#chat-input')).toBeEnabled({ timeout: 30000 }); }
  catch (error) {
    console.log('Entry diagnostic', await page.evaluate(() => ({ network: (window as any).royalDemo?.getNetworkState(), error: document.querySelector('#join-error')?.textContent, login: document.querySelector('#join-dialog')?.hasAttribute('open') })));
    throw error;
  }
}
const network = (page: Page) => page.evaluate(() => (window as any).royalDemo.getNetworkState());
async function roulette(page: Page) {
  await page.locator('#casino-catalog [data-platform-game="royal-roulette"]').click();
  await expect(page.locator('#mini-game')).toHaveAttribute('data-game-module-id', 'royal-roulette', { timeout: 25000 });
  await expect(page.locator('[data-rr-spin]')).toBeEnabled();
}

test('one card holds the mode choice and sign-in and opens the real casino without loading the world', async ({ page }) => {
  const worldRequests: string[] = [], errors: string[] = [];
  page.on('request', request => { if (/\/game\/(?:RoomScene|ClubWorld)\./.test(request.url())) worldRequests.push(request.url()); });
  page.on('pageerror', error => errors.push(error.message));
  const sessionChecks: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/auth/me') sessionChecks.push(request.url()); });
  await page.goto('/');
  await expect(page.locator('#entry-title')).toHaveText('Как будешь играть?');
  await expect(page.locator('#login-form')).toBeVisible();
  await expect(page.locator('.entry-page .site-notices, .entry-page a[href*="legal.html"]')).toHaveCount(0);
  await expect.poll(() => page.locator('.entry-art img').evaluateAll(images =>
    images.every(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0))).toBe(true);
  expect(sessionChecks).toHaveLength(1);
  await page.screenshot({ path: proof + '/entry-desktop.png' });
  await expect(page.getByRole('button', { name: 'В клуб с персонажем', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Сразу к играм', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Войти в клуб', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Сразу к играм', exact: true }).press('Enter');
  await expect(page.locator('#login-form')).toBeVisible();
  await expect(page.locator('#join-dialog a[href*="offline=1"]')).toHaveCount(0);
  expect(sessionChecks).toHaveLength(1);
  const email = `entry-choice-${crypto.randomUUID()}@example.test`;
  await page.locator('#email').fill(email);
  await page.locator('#password').fill('EntryLocal2026!');
  await page.locator('#login-button').click();
  await page.locator('#entry-adult-yes').click();
  await connected(page);
  await expect(page.locator('.casino-panel')).toBeVisible();
  await expect(page.locator('dialog#join-dialog a[href*="offline=1"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).royalDemo.isWorldLoaded())).toBe(false);
  expect(worldRequests).toEqual([]);
  await expect(page.locator('#game canvas')).toHaveCount(0);
  const catalogue = page.locator('#casino-catalog');
  const games = catalogue.locator('[data-platform-game]');
  const gameCount = await games.count();
  const notice = catalogue.locator('.site-notices');
  await expect(notice).toHaveText(ageLabel);
  await expect(notice).not.toBeInViewport();
  await notice.scrollIntoViewIfNeeded();
  await expect(notice).toBeInViewport({ ratio: 1 });
  expect((await notice.boundingBox())!.y).toBeGreaterThanOrEqual(await games.last().evaluate(card => card.getBoundingClientRect().bottom));
  const search = catalogue.getByRole('searchbox');
  await search.fill('Cosmic Escape');
  await expect(games).toHaveCount(1);
  await expect(games.first()).toHaveAttribute('data-platform-game', 'studio-cosmic-escape');
  await expect(notice).toHaveText(ageLabel);
  await search.fill('no-matching-game-000');
  await expect(games).toHaveCount(0);
  await expect(notice).toHaveText(ageLabel);
  await search.clear();
  const genre = catalogue.getByRole('combobox', { name: 'Жанр' });
  await genre.selectOption('wheel');
  await expect(catalogue.locator('[data-platform-game="royal-roulette"]')).toBeVisible();
  await expect(catalogue.locator('[data-platform-game="studio-cosmic-escape"]')).toHaveCount(0);
  await genre.selectOption('all');
  await expect(games).toHaveCount(gameCount);
  await search.blur();
  await page.mouse.move(0, 0);
  await page.screenshot({ path: proof + '/casino-desktop.png' });
  await page.reload();
  await expect(page.locator('#entry-title')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'С возвращением' })).toBeVisible();
  await expect(page.locator('.entry-account-text span')).toHaveText(email);
  await expect(page.locator('#entry-continue')).toHaveText('Открыть игры');
  await expect(page.locator('#login-form')).toHaveCount(0);
  // With a session a tile only chooses the mode: the label follows it and nothing opens before the button.
  await page.locator('.entry-options [data-entry-mode="club"]').click();
  await expect(page.locator('[data-entry-mode="club"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#entry-continue')).toHaveText('Открыть клуб');
  await page.waitForTimeout(500);
  await expect(page.getByRole('heading', { name: 'С возвращением' })).toBeVisible();
  await expect(page.locator('body')).not.toHaveAttribute('data-entry-mode', /./);
  await page.locator('.entry-options [data-entry-mode="casino"]').click();
  await expect(page.locator('#entry-continue')).toHaveText('Открыть игры');
  await page.locator('#entry-continue').click();
  await connected(page);
  await expect(page.locator('.entry-login #login-form')).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-entry-mode', 'casino');
  await page.locator('.profile-toggle').click();
  await page.getByRole('button', { name: 'Выйти', exact: true }).click();
  await expect(page.locator('#entry-title')).toBeVisible();
  await expect(page.locator('#login-form')).toBeVisible();
  await selectEntryMode(page, 'casino');
  await expect(page.locator('.entry-login #login-form')).toBeVisible();
  await expect(page.locator('#casino-catalog')).toHaveCount(0);
  await page.locator('#email').fill(email);
  await page.locator('#password').fill('WrongLocal2026');
  await page.locator('#login-button').click();
  await expect(page.locator('#join-error')).toHaveText('Неверная почта или пароль.');
  await expect(page.locator('[data-entry-mode="casino"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#password').fill('EntryLocal2026!');
  await page.locator('#login-button').click();
  await connected(page);
  await expect(page.locator('body')).toHaveAttribute('data-entry-mode', 'casino');
  expect(errors).toEqual([]);
});

for (const [mode, lang, width] of [['casino', 'ru', 1280], ['casino', 'en', 390], ['club', 'ru', 390]] as const) {
  test(`age notice only appears on the casino catalogue in ${mode} (${lang}, ${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await account(page);
    await page.goto('/?lang=' + lang);
    await expect(page.locator('#entry-continue')).toBeVisible();
    await expect(page.locator('.site-notices, a[href*="legal.html"]')).toHaveCount(0);
    await selectEntryMode(page, mode);
    await connected(page);
    const notice = page.locator('#casino-catalog .royal-platform > .site-notices:last-child');
    if (mode === 'casino') {
      await expect(notice).toHaveText(ageLabel);
      await expect(notice).toHaveAttribute('lang', 'en');
      await expect(notice.locator('svg')).toHaveCount(1);
      await expect(notice.locator('a, button')).toHaveCount(0);
      await notice.scrollIntoViewIfNeeded();
      await expect(notice).toBeInViewport({ ratio: 1 });
      expect(await page.locator('.casino-panel').evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
    }
    await expect(page.getByText(ageLabel, { exact: true })).toHaveCount(mode === 'casino' ? 1 : 0);
    await expect(page.locator('a[href*="legal.html"]')).toHaveCount(0);
    await openPlayerMenu(page);
    await page.locator('#player-settings-button').click();
    const dialog = page.locator('#name-dialog');
    await expect(dialog).toBeVisible();
    if (mode === 'club') await expect(dialog.locator('#recover-player')).toBeVisible({ timeout: 30000 });
    await expect(dialog.locator('.site-notices, a[href*="legal.html"]')).toHaveCount(0);
    await expect(dialog).not.toContainText('RoyalPark');
    await dialog.locator('#cancel-name').click();
    await expect(dialog).toBeHidden();
  });
}

test('mode switching keeps the same session and chat draft, with live chat across the two modes', async ({ page, browser }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await account(page); await page.goto('/?mode=casino'); await selectEntryMode(page, 'casino'); await connected(page);
  const initial = await network(page);
  await page.locator('#chat-input').fill('Сохрани мой черновик');
  await page.locator('[data-view-mode="club"]').click();
  await expect(page.locator('body')).toHaveAttribute('data-entry-mode', 'club', { timeout: 40000 });
  await expect(page.locator('#game canvas')).toBeVisible();
  expect((await network(page)).selfId).toBe(initial.selfId);
  expect((await network(page)).roomId).toBe(initial.roomId);
  await expect(page.locator('#chat-input')).toHaveValue('Сохрани мой черновик');
  await page.screenshot({ path: proof + '/club-desktop.png' });
  await page.locator('#games-tab').click();
  await page.locator('[data-cabinet="studio-cosmic-escape"]').click();
  await expect(page.locator('#mini-dialog')).toHaveAttribute('data-game', 'royal-catalog', { timeout: 30000 });
  await expect(page.locator('#mini-dialog .site-notices')).toHaveCount(0);
  await page.locator('#mini-dialog [data-platform-game="royal-roulette"]').click();
  await expect(page.locator('#mini-game')).toHaveAttribute('data-game-module-id', 'royal-roulette', { timeout: 25000 });
  await page.locator('#mini-dialog .mini-top [data-close]').click();
  await expect.poll(() => page.evaluate(() => (window as any).royalDemo.getState().cabinet)).toBe('');
  await page.locator('[data-view-mode="casino"]').click();
  await expect(page.locator('body')).toHaveAttribute('data-entry-mode', 'casino');
  await expect(page.locator('#chat-input')).toHaveValue('Сохрани мой черновик');
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
  const friend = await context.newPage();
  try {
    await account(friend); await friend.goto(`/?mode=club&room=${initial.roomId}`); await selectEntryMode(friend, 'club'); await connected(friend);
    await page.locator('#chat-input').fill('Привет из каталога'); await page.locator('#send-chat').click();
    await expect(friend.locator('#chat-log')).toContainText('Привет из каталога', { timeout: 20000 });
    await friend.locator('#chat-input').fill('Привет из клуба'); await friend.locator('#send-chat').click();
    await expect(page.locator('#chat-log')).toContainText('Привет из клуба', { timeout: 20000 });
    expect((await network(page)).selfId).toBe(initial.selfId);
  } finally { await context.close(); }
  expect(errors).toEqual([]);
});

test('casino games use the common wallet and recover a lost response without a second debit', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await account(page); await page.goto('/?mode=casino'); await selectEntryMode(page, 'casino'); await connected(page); await roulette(page);
  await expect(page.locator('#mini-dialog #chat-input')).toBeInViewport();
  let original: any, accepted: any, writes = 0;
  await page.route('**/api/demo-wallet/operations', async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    writes++; original = route.request().postDataJSON();
    const response = await route.fetch(); accepted = await response.json(); await route.abort('failed');
  });
  await page.locator('[data-rr-bet="red"]').click(); await page.locator('[data-rr-spin]').click();
  await expect.poll(() => Boolean(accepted)).toBe(true);
  expect(accepted.gameRound.stakeUnits).toBe('10');
  await expect(page.locator('[data-rr-spin]')).toHaveAccessibleName('Проверить результат', { timeout: 20000 });
  await page.locator('#mini-dialog .mini-top [data-close]').click(); await roulette(page);
  await expect(page.locator('[data-rr-spin]')).toHaveAccessibleName('Проверить результат');
  await page.unroute('**/api/demo-wallet/operations');
  const retried = page.waitForResponse(response => response.url().endsWith('/api/demo-wallet/operations') && response.request().method() === 'POST');
  await page.locator('[data-rr-spin]').click();
  const response = await retried; expect(response.request().postDataJSON()).toEqual(original);
  const recovered = await response.json(); expect(recovered.wallet.balance).toBe(accepted.wallet.balance); expect(writes).toBe(1);
  await expect(page.locator('.rr-root')).toHaveAttribute('data-busy', 'false', {
    timeout: SPIN_TIMING.launch + SPIN_TIMING.maxLanding + 2500,
  });
  await expect(page.locator('[data-rr-number]')).toHaveText(String(accepted.gameRound.outcome.number));
  await page.locator('#mini-dialog .mini-top [data-close]').click();
  await expect(page.locator('.casino-panel')).toBeVisible();
  expect(await page.evaluate(() => (window as any).royalDemo.isWorldLoaded())).toBe(false);
  expect(errors).toEqual([]);
});

test.describe('touch phone', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

  async function enterClub(page: Page) {
    await account(page);
    await page.goto('/?mode=club');
    await page.locator('#entry-continue').tap();
    await connected(page);
    await expect(page.locator('.phone-nav')).toBeVisible({ timeout: 30000 });
    await expect(page.locator('#loading')).toHaveCount(0);
  }

  test('portrait keeps the wallets reachable through the profile up to 700px', async ({ page }) => {
    await enterClub(page);
    for (const width of [600, 601, 650, 700]) {
      await page.setViewportSize({ width, height: 870 });
      await page.locator('.profile-toggle').tap();
      for (const id of ['wallet-button', 'crypto-wallet-button']) {
        await page.locator('#profile-menu #' + id).tap({ trial: true, timeout: 5000 });
      }
      await page.locator('.profile-toggle').tap();
    }
    await page.setViewportSize({ width: 701, height: 870 });
    await expect(page.locator('.phone-nav')).toHaveCount(0);
    await expect(page.locator('.header-actions > .header-wallets')).toBeVisible();
  });

  test('street actions leave navigation accessible and close unavailable chat', async ({ page }) => {
    await enterClub(page);
    const floor = page.locator('.phone-floor'), chat = page.locator('.phone-summary');
    await floor.tap();
    await page.locator('.phone-sheet').getByText('На улицу', { exact: false }).tap();
    await chat.tap();
    await expect(page.locator('#chat-input')).toBeVisible();
    await expect(page.locator('#street-snow-fight')).toBeVisible({ timeout: 30000 });
    await expect(chat).toBeHidden();
    await expect(page.locator('.phone-shade')).toBeHidden();
    await page.locator('#street-snow-fight').tap({ trial: true });
    await floor.tap();
    await page.locator('.phone-sheet').getByText('В казино', { exact: false }).tap();
    await expect(chat).toBeVisible({ timeout: 30000 });
    await chat.tap();
    await expect(page.locator('#chat-input')).toBeEnabled();
  });

  test('a preview opens its channel and keeps the other unread notification', async ({ page, browser }) => {
    await enterClub(page);
    const sender = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await account(sender);
      await sender.goto('/?mode=club&room=' + (await network(page)).roomId);
      await selectEntryMode(sender);
      await connected(sender);
      const summary = page.locator('.phone-summary');
      const send = async (text: string) => {
        await sender.locator('#chat-input').fill(text);
        await sender.locator('#send-chat').click();
        await expect(summary).toContainText(text, { timeout: 15000 });
      };
      const marker = crypto.randomUUID().slice(0, 6);
      const general = 'Всем привет ' + marker, room = 'Встречаемся у бара ' + marker;
      await send(general);
      await sender.locator('[data-chat-tab=room]').click();
      await send(room);
      await expect(summary.locator('b')).toHaveText('2');
      await summary.tap();
      await expect(page.locator('#chat-panel')).toHaveAttribute('data-tab', 'room');
      await expect(page.locator('#chat-log').getByText(room)).toBeVisible();
      await page.locator('.chat-heading .phone-close').tap();
      await expect(summary).toContainText(general);
      await expect(summary.locator('b')).toHaveText('1');
      await summary.tap();
      await expect(page.locator('#chat-panel')).toHaveAttribute('data-tab', 'casino');
      await page.locator('.chat-heading .phone-close').tap();
      await expect(summary.locator('b')).toBeHidden();
    } finally { await sender.close(); }
  });

  test('a cabinet selected from the map still waits for confirmation after rotation', async ({ page }) => {
    await enterClub(page);
    await page.locator('.phone-map').tap();
    await page.locator('#games-tab').tap();
    const cabinet = page.locator('[data-cabinet="studio-last-convoy"]');
    await cabinet.tap();
    await expect(page.locator('#room-overview')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.phone-action')).toHaveText('Остановиться');
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.locator('.phone-nav')).toHaveCount(0);
    await expect.poll(async () => {
      const state = await roomState(page);
      return state.near === 'studio-last-convoy' && !state.stairNavigation.path.length;
    }, { timeout: 30000 }).toBe(true);
    await expect(page.locator('#mini-dialog')).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('.phone-action')).toHaveText('Играть');
    await page.locator('.phone-action').tap();
    await expect(page.locator('#mini-dialog')).toHaveAttribute('data-game', 'royal-catalog');
    await page.locator('#mini-dialog .mini-top [data-close]').tap();
  });

  test('a pinch zooms without starting a walk, and a cabinet waits for the play button', async ({ page, browserName }) => {
    await account(page);
    await page.goto('/?mode=club');
    await page.locator('#entry-continue').tap();
    await connected(page);
    const action = page.locator('.phone-action');
    await expect(action).toBeVisible({ timeout: 30000 });
    if (browserName === 'chromium') {
      const session = await page.context().newCDPSession(page);
      const gesture = (type: 'touchStart' | 'touchMove' | 'touchEnd', xs: number[]) =>
        session.send('Input.dispatchTouchEvent', { type, touchPoints: xs.map((x, id) => ({ x, id, y: 430 })) });
      await gesture('touchStart', [140]);
      await gesture('touchStart', [140, 240]);
      await gesture('touchMove', [120, 270]);
      await gesture('touchEnd', []);
      await session.detach();
      const state = await page.evaluate(() => (window as any).royalDemo.getState());
      expect(state.view.zoom).toBeGreaterThan(1);
      expect(state.stairNavigation.path).toEqual([]);
    }
    await page.locator('#games-tab').tap();
    await page.locator('[data-cabinet="studio-cosmic-escape"]').tap();
    await expect(action).toHaveText('Играть', { timeout: 30000 });
    await expect(page.locator('#mini-dialog')).toBeHidden();
    await action.tap();
    await expect(page.locator('#mini-dialog')).toHaveAttribute('data-game', 'royal-catalog', { timeout: 15000 });
    await page.locator('#mini-dialog [data-platform-game="royal-roulette"]').tap();
    await expect(page.locator('#mini-game')).toHaveAttribute('data-game-module-id', 'royal-roulette', { timeout: 25000 });
    await page.locator('#mini-dialog .mini-top [data-close]').tap();
    await expect(action).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).royalDemo.getState().cabinet)).toBe('');
  });

  test('portrait keeps the room visible, opens chat on demand and walks to Mira before talking', async ({ page }) => {
    await account(page);
    await page.goto('/?mode=club');
    await page.locator('#entry-continue').tap();
    await connected(page);
    const action = page.locator('.phone-action');
    await expect(action).toBeVisible({ timeout: 30000 });
    const canvas = page.locator('#game canvas');
    const height = (await canvas.boundingBox())!.height;
    expect(height).toBeGreaterThan(640);
    const chat = page.locator('#chat-input');
    await expect(chat).toBeHidden();
    await page.locator('.phone-summary').tap();
    await chat.fill('Сохранить в клубе');
    expect((await canvas.boundingBox())!.height).toBe(height);
    await page.locator('.phone-shade').tap({ position: { x: 120, y: 120 } });
    await expect(chat).toBeHidden();
    await page.locator('.phone-summary').tap();
    await expect(chat).toHaveValue('Сохранить в клубе');
    await page.locator('.chat-heading .phone-close').tap();
    await page.locator('.phone-floor').tap();
    await page.locator('.phone-sheet').getByText('К бару Миры').tap();
    await expect(action).toHaveText('Поговорить', { timeout: 15000 });
    await expect(page.locator('#bar-dialog')).toBeHidden();
    await action.tap();
    await expect(page.locator('#bar-dialog')).toBeVisible();
    await page.locator('#bar-dialog [data-close]').first().tap();
    await page.locator('.phone-map').tap();
    await expect(action).toHaveText('К персонажу');
    await action.tap();
    await expect(page.locator('#room-overview')).toHaveAttribute('aria-pressed', 'false');
    await page.locator('#games-tab').tap();
    await expect(page.locator('#room-sidebar')).toBeVisible();
    await page.locator('#panel-close').tap();
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(action).toHaveCount(0);
    await expect(chat).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(action).toHaveCount(1);
    await page.locator('.phone-summary').tap();
    await expect(chat).toHaveValue('Сохранить в клубе');
  });

  test('club link opens the world and both modes stay available after rotation', async ({ page }) => {
    await account(page);
    await page.goto('/?mode=club');
    await expect(page.locator('[data-entry-mode="club"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#entry-continue')).toHaveText('Открыть клуб');
    await page.locator('#entry-continue').tap();
    await connected(page);
    await expect(page.locator('#game canvas')).toBeVisible({ timeout: 30000 });
    const initial = await network(page);
    await page.locator('[data-view-mode="casino"]').tap();
    await expect(page.locator('#casino-catalog')).toBeVisible();
    await expect(page.locator('.phone-nav')).toHaveCount(0);
    await page.setViewportSize({ width: 667, height: 375 });
    await expect(page.locator('#profile-menu .header-wallets')).toBeAttached();
    await expect(page.locator('#profile-menu .room-tools')).toBeAttached();
    await page.locator('[data-view-mode="club"]').tap();
    await expect(page.locator('#game canvas')).toBeInViewport();
    await expect(page.locator('#chat-input')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('body')).toHaveAttribute('data-entry-mode', 'club');
    expect((await network(page)).selfId).toBe(initial.selfId);
  });
});

test('a narrow desktop window keeps its usual club layout', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await account(page);
  await page.goto('/?mode=club');
  await page.locator('#entry-continue').click();
  await connected(page);
  await expect(page.locator('#loading')).toHaveCount(0, { timeout: 30000 });
  await expect(page.locator('.phone-nav')).toHaveCount(0);
  await expect(page.locator('.room-toolbar')).toBeVisible();
  await expect(page.locator('.room-dock #games-tab')).toBeVisible();
  await expect(page.locator('#chat-input')).toBeVisible();
});

test('phone catalogue and chat stay usable in both orientations', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await account(page);
  await page.goto('/');
  await expect(page.locator('#entry-title')).toBeVisible();
  await page.screenshot({ path: proof + '/entry-mobile.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await selectEntryMode(page, 'casino'); await connected(page);
  await expect(page.locator('.entry-login #login-form')).toHaveCount(0);
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.locator('.casino-chat-toggle')).toBeVisible(); await page.locator('.casino-chat-toggle').click();
    await expect(page.locator('#chat-input')).toBeInViewport();
    await page.locator('#chat-input').fill('Мобильный черновик'); await page.locator('.casino-chat-close').click();
    await expect(page.locator('#casino-catalog')).toBeVisible();
    await page.screenshot({ path: `${proof}/casino-${viewport.width}.png` });
  }
  await roulette(page);
  await expect(page.locator('[data-rr-spin]')).toBeInViewport();
  const chat = page.locator('#mini-dialog .game-chat-toggle'); await chat.click();
  await expect(page.locator('#chat-input')).toBeInViewport();
  await expect(page.locator('#chat-input')).toHaveValue('Мобильный черновик');
  await page.screenshot({ path: proof + '/game-mobile-chat.png' });
});

test('phone card follows a mode link over a saved preference from an earlier version', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('royal-entry-mode', 'club'));
  await page.goto('/?mode=casino');
  await expect(page.locator('#entry-title')).toBeVisible();
  await expect(page.locator('.entry-casino .entry-mode-hint')).toHaveText('Режим из ссылки');
  await expect(page.locator('#login-form')).toBeVisible();
  await expect(page.locator('[data-entry-mode="casino"]')).toHaveAttribute('aria-pressed', 'true');
  await selectEntryMode(page, 'club');
  await expect(page.locator('#login-form')).toBeVisible();
  await expect(page.locator('[data-entry-mode="club"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#login-button')).toHaveText('Войти в клуб');
  await expect(page.locator('.entry-choice-description')).toHaveText('Залы, бар и общение. Игры открываются прямо из клуба.');
  await expect(page.getByRole('button', { name: 'К выбору режима' })).toHaveCount(0);
  await selectEntryMode(page, 'casino');
  await expect(page.locator('#login-button')).toHaveText('Войти и открыть игры');
  await expect(page.locator('.entry-art img').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: proof + '/login-mobile.png' });
  await expect(page.locator('#casino-catalog')).toHaveCount(0);
  await page.locator('#email').fill(`new-entry-${crypto.randomUUID()}@example.test`);
  await page.locator('#password').fill('EntryLocal2026!'); await page.locator('#login-button').click();
  await page.locator('#entry-adult-yes').click();
  await connected(page);
  await expect(page.locator('#join-dialog')).toBeHidden();
  const identity = await (await page.request.get('/api/auth/me')).json(); expect(identity.account.skin).toBe(0);
  await page.goto('/');
  await expect(page.locator('#entry-title')).toBeVisible();
  await page.getByRole('combobox', { name: 'Язык' }).selectOption('en');
  await expect(page.locator('#entry-title')).toHaveText('How would you like to play?');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto('/');
  await expect(page.getByRole('combobox', { name: 'Language' })).toHaveValue('en');
  await page.getByRole('button', { name: 'Straight to the games', exact: true }).click();
  await page.getByRole('button', { name: 'Open the games', exact: true }).click();
  await connected(page);
  await expect(page.getByRole('heading', { name: 'Royal games' })).toBeVisible();
  await expect(page.locator('#casino-catalog .site-notices')).toHaveText(ageLabel);
  await expect(page.locator('#casino-catalog a[href*="legal.html"]')).toHaveCount(0);
  expect(await page.locator('.casino-panel').evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
  await expect(page.locator('#casino-catalog [data-platform-wallet]')).toHaveText('0 USDT');
  await expect(page.getByRole('searchbox', { name: 'Find a game' })).toBeVisible();
  const englishGenre = page.getByRole('combobox', { name: 'Genre' });
  await expect(englishGenre.locator('option:checked')).toHaveText('All genres');
  await page.getByRole('button', { name: 'Club', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-entry-mode', 'club', { timeout: 40000 });
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('desktop card switches the mode in place and checks the password rules as you type', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  const card = page.locator('.entry-card');
  await expect(card).toHaveAttribute('data-mode', 'casino');
  await expect(page.getByRole('heading', { name: 'Вход в Рояль' })).toBeVisible();
  await expect(page.locator('[data-entry-mode="casino"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#login-button')).toHaveText('Войти и открыть игры');
  await expect(page.locator('#email')).toBeFocused();
  await expect(page.locator('.login-recovery-link')).toBeVisible();

  const rules = page.locator('.login-password-rules li');
  await expect(rules).toHaveText(['8 символов и больше', 'Прописная и строчная', 'Цифра', 'Спецсимвол']);
  await page.locator('#password').fill('klub2026');
  await expect.poll(() => rules.evaluateAll(items => items.map(item => (item as HTMLElement).dataset.met))).toEqual(['true', 'false', 'true', 'false']);
  await page.locator('#password').fill('Klub2026!');
  await expect.poll(() => rules.evaluateAll(items => items.every(item => (item as HTMLElement).dataset.met === 'true'))).toBe(true);
  const reveal = page.getByRole('button', { name: 'Показать пароль' });
  await reveal.click();
  await expect(page.locator('#password')).toHaveAttribute('type', 'text');
  await expect(page.getByRole('button', { name: 'Скрыть пароль' })).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: proof + '/login-desktop-casino.png' });

  await page.getByText('В клуб с персонажем', { exact: true }).click();
  await expect(card).toHaveAttribute('data-mode', 'club');
  await expect(page.locator('[data-entry-mode="club"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-entry-mode="casino"]')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#login-button')).toHaveText('Войти в клуб');
  await page.screenshot({ path: proof + '/login-desktop-club.png' });

  await page.locator('#email').fill(`entry-card-${crypto.randomUUID()}@example.test`);
  await page.locator('#password').fill('Wrong2026');
  await page.locator('#login-button').click();
  await expect(page.locator('#join-error')).toBeVisible();
  await expect(page.locator('#login-button')).toHaveText('Войти в клуб');
  await expect(page.locator('[data-entry-mode="club"]')).toBeEnabled();
  expect(errors).toEqual([]);
});

test('a failed session check offers retry and keeps the chosen mode for the continue button', async ({ page }) => {
  await account(page);
  await page.route('**/api/auth/me', route => route.fulfill({ status: 503, json: { error: 'Сеть недоступна.' } }), { times: 1 });
  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText('Сеть недоступна.');
  await expect(page.locator('#login-form')).toHaveCount(0);
  await selectEntryMode(page, 'casino');
  await page.getByRole('button', { name: 'Повторить' }).click();
  await expect(page.getByRole('heading', { name: 'С возвращением' })).toBeVisible();
  await expect(page.locator('#entry-continue')).toHaveText('Открыть игры');
  await page.locator('#entry-continue').click();
  await connected(page);
  await expect(page.locator('.entry-login #login-form')).toHaveCount(0);
});

test('club video loops and the flag preview starts another demo round after one winner', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const gameplayRequests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') || path.startsWith('/game-modules/')) gameplayRequests.push(path);
  });
  await page.goto('/');
  const club = page.locator('.entry-club video');
  const flags = page.locator('.entry-casino canvas');
  const clipState = () => club.evaluate((video: HTMLVideoElement) => ({ paused: video.paused, ended: video.ended,
    loop: video.loop, time: video.currentTime, source: video.getAttribute('src') }));
  expect(await clipState()).toEqual({ paused: true, ended: false, loop: true, time: 0, source: null });
  expect(await flags.getAttribute('data-round')).toBeNull();

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(async () => { const clip = await clipState(); return !clip.paused && clip.time > 0; }).toBe(true);
  await expect(page.getByRole('button', { name: 'Приостановить анимацию' })).toHaveCount(0);
  await club.evaluate((video: HTMLVideoElement) => { video.currentTime = video.duration - .25; });
  await expect.poll(async () => { const clip = await clipState(); return clip.loop && !clip.ended && !clip.paused && clip.time < 1; }).toBe(true);
  await expect(flags).toHaveAttribute('data-phase', 'winner', { timeout: 12000 });
  await expect(flags).toHaveAttribute('data-remaining', '1');
  await expect(flags).toHaveAttribute('data-round', '2');
  await expect(flags).toHaveAttribute('data-remaining', '12');
  // The card checks the session once as it opens; the previews themselves make no requests.
  expect(gameplayRequests).toEqual(['/api/auth/me']);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(club).toBeHidden();
  await expect(flags).toBeHidden();
  await selectEntryMode(page, 'casino');
  await expect(page.locator('#login-form')).toBeVisible();
});

test('mobile entry pauses the previews once the tiles leave the view', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 400 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  const casino = page.locator('.entry-casino canvas');
  const club = page.locator('.entry-club video');
  await expect(casino).toHaveAttribute('data-has-frame', '');
  await expect.poll(() => club.evaluate(clip => (clip as HTMLVideoElement).currentTime)).toBeGreaterThan(0);
  await page.locator('#login-button').scrollIntoViewIfNeeded();
  await expect.poll(() => club.evaluate(clip => (clip as HTMLVideoElement).paused)).toBe(true);
});

test('forgot password recovers in the card and returns to sign-in with the same mode', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const calls: string[] = [];
  await page.route('**/api/auth/recovery/*', async route => {
    const step = new URL(route.request().url()).pathname.split('/').pop()!;
    calls.push(step);
    if (step === 'verify') {
      const { code } = route.request().postDataJSON();
      if (code !== '123456') { await route.fulfill({ status: 400, json: { error: 'Код неверный или устарел. Проверь его или запроси новый.' } }); return; }
      await route.fulfill({ json: { ok: true, resetToken: 'local-reset' } }); return;
    }
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/');
  await selectEntryMode(page, 'club');
  await page.locator('.login-recovery-link').click();
  await expect(page.locator('#join-error')).toHaveText('Укажи почту для восстановления пароля.');
  await expect(page.locator('#email')).toBeFocused();
  await page.locator('#email').fill('recover-me@example.test');
  await page.locator('.login-recovery-link').click();
  await expect(page.getByRole('heading', { name: 'Восстановление пароля' })).toBeVisible();
  await expect(page.locator('#recovery-address')).toHaveText('Если аккаунт есть, код отправлен на recover-me@example.test. Проверь и папку «Спам».');
  await expect(page.locator('.entry-step-label')).toHaveText('Шаг 1 из 2: код из письма');
  await expect(page.locator('#recovery-send')).toBeDisabled();
  await expect(page.locator('.entry-resend-timer')).toContainText('Новый код через 0:');
  await expect(page.locator('#recovery-code')).toBeFocused();
  await expect(page.locator('[data-entry-mode="club"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#recovery-code').fill('12a34');
  await expect(page.locator('#recovery-code')).toHaveValue('1234');
  await page.getByRole('button', { name: 'Подтвердить код' }).click();
  await expect(page.locator('.recovery-error')).toHaveText('Введи 6 цифр из письма.');
  await page.locator('#recovery-code').fill('654321');
  await page.getByRole('button', { name: 'Подтвердить код' }).click();
  await expect(page.locator('.recovery-error')).toHaveText('Код неверный или устарел. Проверь его или запроси новый.');
  await page.locator('#recovery-code').fill('123456');
  await page.getByRole('button', { name: 'Подтвердить код' }).click();
  await expect(page.locator('.entry-step-label')).toHaveText('Шаг 2 из 2: новый пароль');
  await page.locator('#recovery-password').fill('Klub2026!');
  await expect.poll(() => page.locator('#recovery-password-rules li').evaluateAll(items => items.every(item => (item as HTMLElement).dataset.met === 'true'))).toBe(true);
  await page.locator('#recovery-confirmation').fill('Klub2026?');
  await page.getByRole('button', { name: 'Сохранить новый пароль' }).click();
  await expect(page.locator('.recovery-error')).toHaveText('Пароли не совпадают.');
  await page.screenshot({ path: proof + '/recovery-desktop.png' });
  await page.locator('#recovery-confirmation').fill('Klub2026!');
  await page.getByRole('button', { name: 'Сохранить новый пароль' }).click();
  await expect(page.locator('#join-error')).toHaveText('Пароль изменён. Войди с новым паролем.');
  await expect(page.locator('#email')).toHaveValue('recover-me@example.test');
  await expect(page.locator('#password')).toBeFocused();
  await expect(page.locator('#login-button')).toHaveText('Войти в клуб');
  expect(calls).toEqual(['request', 'verify', 'verify', 'reset']);
  await page.locator('.login-recovery-link').click();
  await page.getByRole('button', { name: 'Ко входу' }).click();
  await expect(page.locator('#login-form')).toBeVisible();
  expect(errors).toEqual([]);
});

for (const [device, options] of [['desktop', {}], ['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]] as const) {
  test(`a game with a distant player of the same floor starts from the menu without walking on ${device}`, async ({ browser }) => {
    const contexts = await Promise.all([browser.newContext({ reducedMotion: 'reduce', ...options }), browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' })]);
    const [page, friend] = await Promise.all(contexts.map(context => context.newPage())) as [Page, Page];
    const guest = 'Bob_' + crypto.randomUUID().slice(0, 4);
    const distance = () => page.evaluate(name => {
      const me = (window as any).royalDemo.getState(), other = me.remotePositions.find((player: any) => player.label.startsWith(name));
      return other ? Math.hypot(other.x - me.x, other.y - me.y) : 0;
    }, guest);
    try {
      await account(page); await page.goto('/?mode=club'); await selectEntryMode(page, 'club'); await connected(page);
      await account(friend); expect((await friend.request.post('/api/auth/character', { data: { skin: 0, name: guest } })).ok()).toBe(true);
      await friend.goto(`/?mode=club&room=${(await network(page)).roomId}`); await selectEntryMode(friend, 'club'); await connected(friend);
      await friend.waitForFunction(() => (window as any).royalDemo?.isWorldLoaded?.());
      await expect.poll(distance, { timeout: 20000 }).toBeGreaterThan(0);
      // The opponent walks away to the left and steps around furniture, far from the first one.
      const step = async (key: string) => { await friend.keyboard.down(key); await friend.waitForTimeout(500); await friend.keyboard.up(key); };
      let blocked = 0;
      await expect.poll(async () => {
        const before = (await roomState(friend)).x; await step('ArrowLeft');
        if (before - (await roomState(friend)).x < 10) await step(blocked++ % 4 < 2 ? 'ArrowUp' : 'ArrowDown');
        return distance();
      }, { timeout: 30000, intervals: [50] }).toBeGreaterThan(260);
      const menu = page.locator('#player-actions'), place = await roomState(page);
      await page.locator('button.person-tag').filter({ hasText: guest }).dispatchEvent('click');
      await expect(menu).toBeVisible(); await expect(menu).toBeInViewport({ ratio: 1 });
      await menu.locator('[data-player-game="chess"]').click();
      await page.screenshot({ path: `${proof}/player-menu-${device}.png` });
      await menu.locator('[data-player-stake="100000"]').click();
      await expect(menu).toBeHidden();
      await friend.locator('#pvp-incoming [data-accept]').click();
      for (const target of [page, friend]) await expect(target.locator('#shared-dialog .chess-resign')).toBeVisible({ timeout: 25000 });
      expect((await roomState(page)).x).toBe(place.x);
    } finally { await Promise.all(contexts.map(context => context.close())); }
  });
}
test('a signed-in player can switch to another account from the card', async ({ page }) => {
  await account(page);
  await page.goto('/?mode=club');
  await expect(page.locator('#entry-continue')).toHaveText('Открыть клуб');
  await page.getByRole('button', { name: 'Войти в другой аккаунт' }).click();
  await expect(page.locator('#login-form')).toBeVisible();
  await expect(page.locator('#email')).toHaveValue('');
  expect((await (await page.request.get('/api/auth/me')).json()).account ?? null).toBeNull();
});

test('the English catalogue, game headers and player tag have no Russian names', async ({ page, browser }) => {
  await account(page); await page.goto('/?mode=casino&lang=en'); await selectEntryMode(page, 'casino'); await connected(page);
  const cards = page.locator('#casino-catalog [data-platform-game]');
  await expect(cards.first()).toBeVisible();
  expect((await cards.allInnerTexts()).filter(text => /[А-Яа-яЁё]/.test(text))).toEqual([]);
  for (const [id, title] of [['flag-battle', 'Flag Battle'], ['studio-dracona', 'Dracona'], ['studio-caribbean-treasures', 'Caribbean Treasures']]) {
    await page.locator(`#casino-catalog [data-platform-game="${id}"]`).click();
    await expect(page.locator('#mini-title')).toHaveText(title!);
    await expect(page.locator('#mini-game')).toHaveAttribute('data-game-module-id', id!, { timeout: 25000 });
    await page.screenshot({ path: `${proof}/english-${id}.png` });
    await page.locator('#mini-dialog .mini-top [data-close]').click();
    await expect(page.locator('#mini-dialog')).toBeHidden();
  }
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
  const friend = await context.newPage();
  try {
    await account(friend); await friend.goto(`/?mode=casino&room=${(await network(page)).roomId}`); await selectEntryMode(friend, 'casino'); await connected(friend);
    await expect(page.locator('button.person-tag').first()).toHaveAttribute('title', 'Player actions', { timeout: 20000 });
  } finally { await context.close(); }
});

/** Russian text, labels and style captions inside an element; the language switcher and chat keep their own language. */
const russianIn = (page: Page, selector: string) => page.locator(selector).evaluate(root => {
  // Players left in the room by the other scenarios keep their own Russian name.
  const russian = { test: (text: string) => /[А-Яа-яЁё]/.test(text.replaceAll('Гость проверки', '')) }, found: string[] = [];
  for (const element of [root, ...root.querySelectorAll('*')]) {
    if (element.closest('#chat-log, .language-switcher')) continue;
    for (const name of ['title', 'aria-label', 'placeholder', 'alt']) if (russian.test(element.getAttribute(name) ?? '')) found.push(element.getAttribute(name)!);
    for (const pseudo of ['::before', '::after']) if (russian.test(getComputedStyle(element, pseudo).content)) found.push(getComputedStyle(element, pseudo).content);
    for (const node of element.childNodes) if (node.nodeType === 3 && russian.test(node.textContent!)) found.push(node.textContent!.trim());
  }
  return found;
});

test('a match and an invitation are shown right after entry when the match window loads later than the first server view', async ({ page, browser }) => {
  test.setTimeout(120000);
  const named = async (target: Page, name: string) => { await account(target); expect((await target.request.post('/api/auth/character', { data: { skin: 0, name } })).ok()).toBe(true); };
  // The server sends the view once on entry and repeats an unchanged one only after 30 seconds.
  const hold = async (target: Page) => {
    let release = () => {}; const held = new Promise<void>(resolve => { release = resolve; });
    await target.unroute(windowCode); await target.route(windowCode, async route => { await held; await route.continue(); });
    return release;
  };
  const windowCode = /\/PvpUI[-.][^/]*$/, firstView = (target: Page) => target.waitForTimeout(2500);
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' }), friend = await context.newPage();
  const enter = async (target: Page, room = '') => { await target.goto('/?mode=club&lang=en' + room); await selectEntryMode(target, 'club'); await connected(target); };
  const windowReady = (target: Page) => expect(target.locator('#pvp-dialog')).toBeAttached({ timeout: 30000 });
  const balance = (target: Page) => target.locator('#pvp-dialog [data-balance]');
  try {
    const guest = 'Bob_' + crypto.randomUUID().slice(0, 4);
    await named(page, 'Alice_' + crypto.randomUUID().slice(0, 4)); await named(friend, guest);
    let release = await hold(page);
    await enter(page); await firstView(page); release(); await windowReady(page);
    await expect(balance(page)).toHaveText('50 USDT', { timeout: 3000 });
    // The invited player is in the hall, but the match window is still loading when the invitation is sent.
    release = await hold(friend);
    await enter(friend, '&room=' + (await network(page)).roomId);
    await revealHeaderItem(page, '#pvp-button'); await page.locator('#pvp-button').click();
    const form = page.locator('#pvp-dialog [data-create]'), target = form.locator('select[name=target] option').filter({ hasText: guest });
    await form.locator('select[name=game]').selectOption('durak');
    await expect(target).toBeEnabled({ timeout: 10000 });
    await form.locator('select[name=target]').selectOption((await target.getAttribute('value'))!);
    await page.locator('[data-create-button]').click();
    await expect(page.locator('#pvp-dialog')).toBeHidden({ timeout: 10000 });
    await expect(page.locator('#pvp-waiting')).toContainText('Waiting for a reply');
    await firstView(friend); release(); await windowReady(friend);
    await expect(friend.locator('#pvp-incoming')).toBeVisible({ timeout: 3000 });
    await friend.locator('#pvp-incoming [data-accept]').click();
    await expect(friend.locator('#pvp-dialog [data-pvp-action="resign"]')).toBeVisible({ timeout: 25000 });
    // A reload in the middle of a match returns to it at once, with the stake still held.
    release = await hold(friend);
    await friend.reload(); await selectEntryMode(friend, 'club'); await connected(friend); await firstView(friend); release(); await windowReady(friend);
    await expect(friend.locator('#pvp-dialog [data-pvp-action="resign"]')).toBeVisible({ timeout: 3000 });
    await expect(balance(friend)).toHaveText('49.9 USDT');
  } finally { await context.close(); }
});

test('the English club has no Russian text in the duels, the cat panel, the card tables and a hand game', async ({ page, browser }) => {
  test.setTimeout(150000);
  const named = async (target: Page, name: string) => { await account(target); expect((await target.request.post('/api/auth/character', { data: { skin: 0, name } })).ok()).toBe(true); };
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' }), friend = await context.newPage();
  try {
    await named(page, 'Alice_' + crypto.randomUUID().slice(0, 4)); await page.goto('/?mode=club&lang=en'); await selectEntryMode(page, 'club'); await connected(page);
    const guest = 'Bob_' + crypto.randomUUID().slice(0, 4);
    await named(friend, guest); await friend.goto(`/?mode=club&lang=en&room=${(await network(page)).roomId}`); await selectEntryMode(friend, 'club'); await connected(friend);
    for (const part of ['.cat-panel', '.cat-key-hint', '#catalog-panel', '#card-tables-catalog', '#skin-studio-dialog']) expect(await russianIn(page, part), part).toEqual([]);
    await revealHeaderItem(page, '#pvp-button'); await page.locator('#pvp-button').click();
    const game = page.locator('#pvp-dialog select[name=game]');
    for (const id of ['durak', 'transfer-durak', 'crazy-eights', 'tsu-e-fa']) { await game.selectOption(id); expect(await russianIn(page, '#pvp-dialog'), id).toEqual([]); }
    await page.locator('#pvp-dialog [data-close]').click();
    const menu = page.locator('#player-actions');
    await expect(page.locator('button.person-tag').filter({ hasText: guest })).toBeEnabled({ timeout: 20000 });
    await page.locator('button.person-tag').filter({ hasText: guest }).dispatchEvent('click');
    await expect(menu).toBeVisible(); expect(await russianIn(page, '#player-actions')).toEqual([]);
    await menu.locator('[data-player-game=cards]').click(); expect(await russianIn(page, '#player-actions')).toEqual([]);
    await menu.locator('[data-back]').click(); await menu.locator('[data-player-game=chess]').click(); await menu.locator('[data-own]').click();
    expect(await russianIn(page, '#player-actions')).toEqual([]);
    await menu.locator('[data-back]').click(); await menu.locator('[data-back]').click(); await menu.locator('[data-player-game=tsu-e-fa]').click();
    expect(await russianIn(page, '#player-actions')).toEqual([]);
    await menu.locator('[data-player-stake="100000"]').click();
    await expect(page.locator('#pvp-waiting')).toContainText('Waiting for a reply');
    expect(await russianIn(page, '#pvp-waiting')).toEqual([]);
    await expect(friend.locator('#pvp-incoming')).toBeVisible({ timeout: 20000 });
    expect(await russianIn(friend, '#pvp-incoming')).toEqual([]);
    await friend.locator('#pvp-incoming [data-accept]').click();
    for (const target of [page, friend]) await expect(target.locator('.td-choices')).toBeVisible({ timeout: 45000 });
    await page.locator('#pvp-dialog [data-rules]').click();
    expect(await russianIn(page, '#pvp-dialog')).toEqual([]);
    await page.screenshot({ path: `${proof}/english-duel.png` });
    await page.locator('#pvp-dialog [data-more]').click(); await page.locator('#td-menu [data-exit]').click();
    expect(await russianIn(page, '#pvp-dialog')).toEqual([]);
    await page.locator('[data-confirm-exit]').click();
    await expect(friend.locator('.td-plate')).toContainText('Winner: ' + guest, { timeout: 20000 });
    for (const target of [page, friend]) expect(await russianIn(target, '#pvp-dialog')).toEqual([]);
  } finally { await context.close(); }
});
