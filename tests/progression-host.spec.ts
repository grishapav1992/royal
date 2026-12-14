import { openPlayerMenu, revealHeaderItem } from './entry-mode';
import { selectEntryMode } from './entry-mode';
import { test, expect, type Page } from '@playwright/test';

async function enter(page: Page, waitForProgression = true) {
  await page.goto('/?mode=club');
  await selectEntryMode(page);
  await page.getByLabel('Почта', { exact: true }).fill('progression-player-' + crypto.randomUUID() + '@example.test');
  await page.getByLabel('Пароль', { exact: true }).fill('Progression-host-test-42!');
  await page.locator('#login-button').click();
  await page.locator('#entry-adult-yes').click();
  await expect.poll(async () => await page.locator('#character-step').isVisible() ||
    await page.evaluate(() => (window as any).royalDemo?.getState()?.online === true), { timeout: 25000 }).toBe(true);
  if (await page.locator('#character-step').isVisible()) {
    await page.getByRole('button', { name: 'Войти в зал', exact: true }).click();
  }
  await expect(page.locator('#join-dialog')).toBeHidden({ timeout: 25000 });
  await expect.poll(() => page.evaluate(() => (window as any).royalDemo.getState().online)).toBe(true);
  if (waitForProgression) await expect(page.locator('#progression-button')).toHaveText('Уровень 1');
}
async function unlock(page: Page, confirm = true) {
  const funding = await page.request.post('/__test/progression/fund'); expect(funding.ok()).toBe(true);
  const result = await page.evaluate(async () => {
    const { account } = await (await fetch('/api/auth/me')).json();
    const headers = { 'Content-Type': 'application/json', 'X-Royal-Account-Id': account.id };
    for (let i = 0; i < 20; i++) {
      const response = await fetch('/api/demo-wallet/operations', { method: 'POST', headers,
        body: JSON.stringify({ id: crypto.randomUUID(), kind: 'play', amount: 50, gameId: 'royal-roulette', rulesVersion: 1, stakePolicyVersion: 1, input: {bet:'red'} }) });
      if (!response.ok) throw Error(await response.text());
    }
    return (await fetch('/api/progression', { headers })).json();
  });
  expect(result.level).toBeGreaterThanOrEqual(10); expect(result.grants).toHaveLength(0); expect(result.skinGrants).toHaveLength(2);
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
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await enter(page);
    const other = await mobile.newPage();
    await enter(other);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => (window as any).royalDemo.getState().remotePositions.length)).toBe(1);
    await page.keyboard.press('e');
    const menu = page.locator('#player-actions');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.player-duel-level')).toHaveText('Уровень 1');
    await expect(menu.locator('.player-duel-progress strong')).toHaveText('Зашёл погреться');

    await other.bringToFront();
    await unlock(other);
    await page.bringToFront();
    await expect(menu.locator('.player-duel-level')).toHaveText('Уровень 10');
    await expect(menu.locator('.player-duel-progress strong')).toHaveText('Гроза автомата у входа');
    await menu.getByRole('button', { name: 'Предложить игру' }).click();
    await expect(page.locator('#pvp-dialog [name="game"]')).toHaveValue('tsu-e-fa');

    const remote = await other.evaluate(() => (window as any).royalDemo.getState().remotePositions[0]);
    const point = await worldPoint(other, remote.x, remote.y - 24);
    await other.touchscreen.tap(point.x, point.y);
    const mobileMenu = other.locator('#player-actions');
    await expect(mobileMenu).toBeVisible();
    await expect(mobileMenu.locator('.player-duel-level')).toHaveText('Уровень 1');
    await expect(mobileMenu.locator('.player-duel-progress strong')).toHaveText('Зашёл погреться');
    await expect(mobileMenu.getByRole('button', { name: 'Предложить игру' })).toBeInViewport();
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
    await expect(banner).toHaveText('Уровень 4!', { timeout: 12000 });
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
    await expect(notice).toContainText('Royal Coins или Royal Fruits');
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
  await expect(banner).toHaveText('Уровень 4!', { timeout: 15000 });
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

test('the real host keeps local levels, skin grants and chat usable on desktop and mobile', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await enter(page); const before = await unlock(page); await open(page);
  await expect(page.locator('[data-progression-current-level]')).toHaveText(String(before.level));
  await expect(page.locator('[data-progression-location]')).toHaveText('Южный парк');
  await page.locator('[data-progression-level="100"]').click();
  await expect(page.locator('[data-progression-detail]')).toContainText('Уровень 100');
  await page.locator('[data-progression-tab="rewards"]').click();
  await expect(page.locator('.progression-grant')).toHaveCount(2);
  await expect(page.locator('.progression-skin-grant')).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  const chat = page.locator('#progression-dialog');
  await chat.getByRole('button', { name: 'Открыть чат' }).click();
  await expect(page.locator('#chat-input')).toBeInViewport();
  await chat.locator('.game-chat-scrim').click({ position: { x: 8, y: 8 }, timeout: 5000 });
  expect(await page.locator('.progression-scroll').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  const secondGrant = page.locator('.progression-skin-grant').nth(1);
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

test('the same location track and shared rewards are fully translated in English', async ({ page }) => {
  await enter(page); await unlock(page);
  await page.goto('/');
  await page.getByRole('combobox', { name: 'Язык', exact: true }).selectOption('en');
  await expect(page.getByRole('combobox', { name: 'Language' })).toHaveValue('en');
  await selectEntryMode(page);
  await expect(page.locator('#progression-button')).toHaveText('Level 10', {timeout:25000});
  await expect(page.locator('#join-dialog')).toBeHidden({ timeout: 25000 }); await open(page);
  await expect(page.locator('#progression-title')).toHaveText('Location levels');
  await expect(page.locator('[data-progression-location]')).toHaveText('South Park');
  await page.locator('[data-progression-tab="rewards"]').click();
  await expect(page.locator('.progression-grant')).toHaveCount(2);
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

async function current(page:Page) {
  return page.evaluate(async()=>{const {account}=await(await fetch('/api/auth/me')).json();const headers={'X-Royal-Account-Id':account.id};
    return {progression:await(await fetch('/api/progression',{headers})).json(),wallet:await(await fetch('/api/demo-wallet',{headers})).json()};});
}
async function worldPoint(page:Page,x:number,y:number){
  await page.bringToFront();await page.evaluate(()=>document.fonts.ready);
  const box=(await page.locator('#game canvas').boundingBox())!;
  const {view}=await page.evaluate(()=>(window as any).royalDemo.getState());
  return {x:box.x+(x-view.x)*view.zoom*box.width/view.width,y:box.y+(y-view.y)*view.zoom*box.height/view.height};
}
