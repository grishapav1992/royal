import { revealHeaderItem } from './entry-mode';
import { test, expect, type Page } from '@playwright/test';
import { Client } from '@colyseus/sdk';
import { VIRTUAL_PVP_SCOPE, type PvpSnapshot } from '../src/shared/pvp';

const wallet = (balanceUnits = '125400000') => ({ state: 'enabled', provider: 'nowpayments', asset: 'USDT', scale: 6, balanceUnits, reservedUnits: '0',
  cryptoDepositsEnabled: false, withdrawalsEnabled: false, gamesEnabled: false, ready: false, maxStakeUnits: { 'royal-coins': '0', 'royal-roulette': '0' }, operations: [], rounds: [] });

async function login(page: Page) {
  await page.goto('/');
  await page.getByLabel('Почта', { exact: true }).fill(`cashier-${crypto.randomUUID()}@example.test`);
  await page.getByRole('button', { name: 'Получить код', exact: true }).click();
  // A new account answers the one-time 18+ question before the club opens.
  await page.getByRole('button', { name: 'Да, мне есть 18', exact: true }).click();
  await expect(page.locator('#crypto-wallet-button')).toBeAttached({ timeout: 20000 });
  await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click();
  await expect(page.locator('#crypto-wallet-dialog')).toBeVisible();
}
/** Removed providers (NOWPayments, Telegram Stars, Trybit) must not be offered or even asked for. */
async function forbidRemoved(page: Page) {
  const removed: string[] = [];
  await page.route(/\/api\/crypto-wallet\/(stars|currencies|deposits|display-rate|trybit)/, route => { removed.push(route.request().url()); return route.fulfill({ status: 410, json: {} }); });
  return removed;
}

test('payments off: the cashier says so, offers the test balance and no removed provider', async ({ page }) => {
  const removed = await forbidRemoved(page);
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: { state: 'disabled' } }));
  await login(page);
  const dialog = page.locator('#crypto-wallet-dialog');
  await expect(page.locator('#cashier-title')).toHaveText('Платежи ещё не подключены');
  await expect(dialog.getByRole('button', { name: 'Открыть игровой баланс' })).toBeVisible();
  await expect(dialog.locator('.cashier-nav [data-tab="withdraw"]')).toBeHidden();
  await expect(dialog).not.toContainText(/NOWPayments|Telegram|Stars|Trybit/);
  expect(removed).toEqual([]);
});

const ADDRESS = '0x7867Ce00F0DDd85D767D144116f61d852495f499';
const chainSnapshot = (state: { searches: any[]; deposits: any[] }) => ({ enabled: true, minDepositUnits: '1000000', pooledUnits: '400000', networks: [
  { id: 'base', name: 'Base', paused: false, lookbackMinutes: 60, address: ADDRESS, tokens: [{ symbol: 'USDC', contract: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
    { symbol: 'USDT', contract: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2' }] },
  { id: 'arbitrum', name: 'Arbitrum', paused: true, lookbackMinutes: 60, address: ADDRESS, tokens: [{ symbol: 'USDC', contract: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' }] },
], ...state });

for (const width of [1440, 390]) test(`own address at ${width}px: QR, copy, «Я отправил перевод», search status and history`, async ({ page, context }) => {
  await page.setViewportSize({ width, height: 900 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const removed = await forbidRemoved(page), posts: unknown[] = [], state = { searches: [] as any[], deposits: [] as any[] }, operations: any[] = [];
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: { ...wallet('0'), operations } }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: chainSnapshot(state) }));
  await page.route('**/api/crypto-wallet/chain/search', route => {
    const body = route.request().postDataJSON(); posts.push(body);
    if (!state.searches.length) state.searches.push({ network: body.network, startedAt: Date.now(), expiresAt: Date.now() + 86400000, found: false, active: true });
    return route.fulfill({ json: state.searches[0] });
  });
  await login(page);
  // The address is the only way to top up: no method switch, no amount step, no invoice.
  await expect(page.locator('#cashier-title')).toHaveText('Адрес для пополнения');
  await expect(page.locator('#cashier-switch, #cashier-steps, #cashier-amount-input, #cashier-pay-link')).toHaveCount(0);
  await expect(page.locator('#crypto-wallet-dialog')).not.toContainText('Trybit');
  await expect(page.locator('#cashier-address-text')).toHaveText(ADDRESS);
  await expect(page.locator('.cashier-qr img')).toHaveAttribute('src', /^data:image\/svg\+xml/);
  const panel = page.locator('#cashier-address');
  await expect(panel).toContainText('Переводы меньше 1 цента не зачисляются.');
  await expect(panel).toContainText('Минимум 1,00 USD');
  await expect(panel).toContainText('Отправляй только USDC или USDT в сети Base');
  await expect(panel).toContainText('Копятся мелкие переводы: 0,40 USD');
  await expect(panel).toContainText('USDC и USDT зачисляются один к одному');
  await expect(panel.locator('.cashier-search')).toContainText('Нажми сразу после отправки: касса будет искать перевод сутки, начиная за час до нажатия.');
  await panel.getByRole('button', { name: 'Arbitrum' }).click();
  await expect(panel.locator('.cashier-warn')).toContainText('В сети Arbitrum идёт проверка');
  await expect(panel).toContainText('USDC зачисляется один к одному');
  await panel.getByRole('button', { name: 'Base' }).click();
  await expect(panel.locator('.cashier-warn')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Копировать адрес' }).click();
  await expect(panel.locator('.cashier-copy')).toHaveText('Адрес скопирован');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ADDRESS);
  await expect(page.locator('#cashier-next-text')).toHaveText('Я отправил перевод');
  await page.screenshot({ path: `artifacts/cashier/address-${width}.png` });
  await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-title')).toHaveText('Ищем перевод');
  await expect(panel.locator('.cashier-search')).toContainText('Ищем перевод в сети Base');
  await expect(page.locator('#cashier-next-text')).toHaveText('Проверить ещё раз');
  expect(posts).toEqual([{ network: 'base' }]);
  await page.screenshot({ path: `artifacts/cashier/search-${width}.png` });
  // A small transfer found first: the search goes on and says the amount is pooled.
  state.deposits.push({ network: 'base', networkName: 'Base', token: 'USDT', units: '300000', state: 'below_minimum', txHash: '0x' + 'cd'.repeat(32),
    operationId: null, createdAt: Date.now() });
  await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-title')).toHaveText('Перевод найден');
  await expect(panel.locator('.cashier-search')).toContainText('Перевод найден, он меньше минимума');
  await expect(page.locator('#cashier-next-text')).toHaveText('Проверить ещё раз');
  // Then 25 USDC arrive on Arbitrum and the pooled Base transfer is credited with them. The Base search runs on
  // (a small transfer may be a stranger's), and the Base screen says the transfer is credited.
  // The wallet lists the same credit as one operation; the history shows the transfers, not the operation again.
  const operationId = crypto.randomUUID();
  state.deposits[0] = { ...state.deposits[0], state: 'credited', operationId };
  state.deposits.unshift({ network: 'arbitrum', networkName: 'Arbitrum', token: 'USDC', units: '25000000', state: 'credited', txHash: '0x' + 'ab'.repeat(32),
    operationId, createdAt: Date.now() + 1 });
  operations.push({ id: operationId, kind: 'deposit', state: 'finished', amountUnits: '25300000', creditedUnits: '25300000', currency: 'usdc',
    address: '', memo: '', payAmount: '25.3', txHash: '0x' + 'ab'.repeat(32), createdAt: Date.now() + 1 },
  // An operation of another kind stays in the history.
  { id: crypto.randomUUID(), kind: 'deposit', state: 'finished', amountUnits: '1000000', creditedUnits: '1000000', currency: 'usdt',
    address: '', memo: '', payAmount: '1', txHash: '', createdAt: Date.now() - 60000 });
  // Reopening the cashier reloads the wallet as well as the transfers.
  const walletLoaded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/crypto-wallet');
  await page.locator('#crypto-wallet-close').click();
  await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click();
  await walletLoaded;
  await expect(page.locator('#cashier-title')).toHaveText('Перевод зачислен');
  await expect(panel.locator('.cashier-search')).toContainText('Поиск в сети Base идёт до');
  await expect(page.locator('#cashier-next-text')).toHaveText('Проверить ещё раз');
  // A later small transfer on Base is not hidden by the earlier credit.
  state.deposits.unshift({ network: 'base', networkName: 'Base', token: 'USDC', units: '500000', state: 'below_minimum', txHash: '0x' + 'ef'.repeat(32),
    operationId: null, createdAt: Date.now() + 2 });
  await page.locator('#cashier-next').click();
  await expect(panel.locator('.cashier-search')).toContainText('Перевод найден, он меньше минимума');
  await page.locator('#cashier-to-history').click();
  await expect(page.locator('.cashier-row').first()).toContainText('Копится до минимума');
  const row = page.locator('.cashier-row').nth(1);
  await expect(row).toContainText('Пополнение · перевод');
  await expect(row).toContainText('USDC · Arbitrum');
  await expect(row).toContainText('+25,00');
  await expect(row).toContainText('Зачислено');
  await expect(page.locator('.cashier-row')).toHaveCount(4);
  await expect(page.locator('.cashier-row').nth(2)).toContainText('USDT · Base');
  await expect(page.locator('.cashier-row').nth(2)).toContainText('+0,30');
  await expect(page.locator('.cashier-row').nth(3)).toContainText('+1,00');
  await expect(page.locator('#crypto-wallet-message')).toHaveText('');
  await expect(page.locator('#cashier-history-list')).not.toContainText('+25,30');
  await page.screenshot({ path: `artifacts/cashier/chain-history-${width}.png` });
  expect(removed).toEqual([]);
});

test('a money balance without the gateway: top-up is unavailable and earlier top-ups stay in the history', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const removed = await forbidRemoved(page);
  // An earlier Trybit payment is an ordinary credit of the wallet journal.
  const operations = [{ id: crypto.randomUUID(), kind: 'deposit', state: 'finished', amountUnits: '20000000', creditedUnits: '20000000', currency: 'usdt',
    address: '', memo: '', payAmount: '20', txHash: '', createdAt: Date.now() - 2 * 86400000 }];
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: { ...wallet(), operations } }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: { enabled: false, minDepositUnits: '1000000', pooledUnits: '0', networks: [], searches: [], deposits: [] } }));
  await login(page);
  await expect(page.locator('#crypto-wallet-balance')).toHaveText('125,40');
  await expect(page.locator('#cashier-title')).toHaveText('Пополнение недоступно');
  await expect(page.locator('#cashier-off')).toContainText('Пополнение сейчас недоступно');
  await expect(page.locator('#cashier-footer')).toBeHidden();
  await expect(page.locator('#crypto-wallet-dialog .cashier-nav [data-tab="withdraw"]')).toBeVisible();
  await page.screenshot({ path: 'artifacts/cashier/unavailable-390.png' });
  await page.locator('#crypto-wallet-dialog .cashier-nav [data-tab="history"]').click();
  const rows = page.locator('.cashier-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Пополнение');
  await expect(rows.first()).toContainText('USDT');
  await expect(rows.first()).toContainText('+20,00');
  await expect(rows.first()).toContainText('Завершено');
  await expect(page.locator('#crypto-wallet-dialog')).not.toContainText('Trybit');
  expect(removed).toEqual([]);
});

test('a search that ended without a transfer says so and a press starts a new one', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const now = Date.now(), state = { searches: [{ network: 'base', startedAt: now - 25 * 3600000, expiresAt: now - 3600000, found: false, active: false }], deposits: [] as any[] };
  const posts: unknown[] = [];
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: wallet('0') }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: chainSnapshot(state) }));
  await page.route('**/api/crypto-wallet/chain/search', route => {
    posts.push(route.request().postDataJSON());
    // As the server: a new search only when none is running.
    if (!state.searches[0].active) state.searches = [{ network: 'base', startedAt: Date.now(), expiresAt: Date.now() + 86400000, found: false, active: true }];
    return route.fulfill({ json: state.searches[0] });
  });
  await login(page);
  const panel = page.locator('#cashier-address');
  await expect(page.locator('#cashier-title')).toHaveText('Перевод не найден');
  await expect(panel.locator('.cashier-search')).toContainText('Перевод не найден, проверь сеть и адрес');
  await expect(panel.locator('.cashier-search')).toContainText('сеть Base, монету и адрес');
  await expect(page.locator('#cashier-next-text')).toHaveText('Я отправил перевод');
  await panel.locator('.cashier-search').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'artifacts/cashier/not-found-390.png' });
  await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-title')).toHaveText('Ищем перевод');
  expect(posts).toEqual([{ network: 'base' }]);
  // A credit that ends the search: the next press is for another transfer.
  state.searches[0].found = true;
  state.deposits.push({ network: 'base', networkName: 'Base', token: 'USDC', units: '5000000', state: 'credited', txHash: '0x' + '12'.repeat(32),
    operationId: crypto.randomUUID(), createdAt: Date.now() });
  await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-title')).toHaveText('Перевод зачислен');
  await expect(page.locator('#cashier-next-text')).toHaveText('Я отправил ещё перевод');
});

test('a network under review: found transfers say the search waits for the review, not until a time', async ({ page }) => {
  const now = Date.now(), state = { searches: [{ network: 'arbitrum', startedAt: now - 600000, expiresAt: now + 86000000, found: false, active: true }],
    deposits: [{ network: 'arbitrum', networkName: 'Arbitrum', token: 'USDC', units: '400000', state: 'below_minimum', txHash: '0x' + '34'.repeat(32), operationId: null, createdAt: now - 300000 }] };
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: wallet('0') }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: chainSnapshot(state) }));
  await login(page);
  const panel = page.locator('#cashier-address');
  await panel.getByRole('button', { name: 'Arbitrum' }).click();
  await expect(panel.locator('.cashier-search')).toContainText('Перевод найден, он меньше минимума');
  await expect(panel.locator('.cashier-search')).toContainText('Сеть Arbitrum на проверке: поиск продолжится, когда она закончится.');
  await expect(panel.locator('.cashier-search')).not.toContainText('Поиск идёт до');
  // The pooled transfer is credited with a transfer on another network; the search runs on.
  state.deposits[0].state = 'credited';
  await page.locator('#crypto-wallet-close').click();
  await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click();
  await expect(page.locator('#cashier-title')).toHaveText('Перевод зачислен');
  await expect(panel.locator('.cashier-search')).toContainText('Сумма уже на балансе клуба. Сеть Arbitrum на проверке');
});

test('the risk check of the sender: a transfer being checked, held for the administrator and frozen, in Russian and English', async ({ page }) => {
  const now = Date.now(), deposit = (units: string, state: string, at: number, tx: string) => ({ network: 'base', networkName: 'Base', token: 'USDC', units, state,
    txHash: '0x' + tx.repeat(32), operationId: null, createdAt: at });
  const state = { searches: [{ network: 'base', startedAt: now - 600000, expiresAt: now + 86000000, found: false, active: true }],
    deposits: [deposit('5000000', 'checking', now - 60000, '56')] };
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: wallet('0') }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: chainSnapshot(state) }));
  await login(page);
  const panel = page.locator('#cashier-address'), title = page.locator('#cashier-title'), search = panel.locator('.cashier-search');
  const reopen = async () => {
    await page.locator('#crypto-wallet-close').click();
    await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click();
  };
  await expect(title).toHaveText('Перевод найден');
  await expect(search).toContainText('Перевод проверяется');
  await expect(search).toContainText('Касса проверяет, откуда пришли деньги. Обычно это занимает несколько минут, потом сумма зачислится. Кассу можно закрыть.');
  state.deposits[0].state = 'held';
  await reopen();
  await expect(title).toHaveText('Перевод найден');
  await expect(search).toContainText('Перевод на проверке у администратора');
  await expect(search).toContainText('Администратор проверит, откуда пришли деньги, и решит, зачислить ли перевод. До решения сумма не зачисляется на баланс. Статус виден в истории.');
  state.deposits[0].state = 'frozen';
  state.deposits.push(deposit('2000000', 'held', now - 120000, '57'), deposit('1500000', 'checking', now - 180000, '58'));
  await reopen();
  await expect(title).toHaveText('Перевод не принят');
  await expect(search).toContainText('Перевод не принят, деньги заморожены');
  await expect(search).toContainText('Администратор не принял этот перевод после проверки. Сумма не зачислена на баланс.');
  await expect(page.locator('body')).not.toContainText('\u2014');
  await page.locator('#cashier-to-history').click();
  const rows = page.locator('.cashier-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Перевод не принят, деньги заморожены'); await expect(rows.nth(0)).not.toContainText('+5,00');
  await expect(rows.nth(1)).toContainText('Перевод на проверке у администратора');
  await expect(rows.nth(2)).toContainText('Перевод проверяется');
  await english(page);
  await expect(title).toHaveText('Transfer not accepted');
  await expect(search).toContainText('Transfer not accepted, the money is frozen');
  await expect(search).toContainText('The administrator did not accept this transfer after the check. The amount was not credited to the balance.');
  await page.locator('#cashier-to-history').click();
  await expect(rows.nth(0)).toContainText('Transfer not accepted, the money is frozen');
  await expect(rows.nth(1)).toContainText('Transfer is being reviewed by the administrator');
  await expect(rows.nth(2)).toContainText('Transfer is being checked');
  await expect(page.locator('#cashier-history-list')).not.toContainText(/[А-Яа-яЁё]/);
});

test('a transfer the network cancelled: the cashier says why the balance got smaller on every tab, in Russian and English, at 1280 and 390', async ({ page }, info) => {
  const now = Date.now(), deposit = (units: string, state: string, at: number, tx: string, rest = {}) => ({ network: 'base', networkName: 'Base', token: 'USDC', units, state,
    txHash: '0x' + tx.repeat(32), operationId: null, createdAt: at, ...rest });
  const state = { searches: [{ network: 'base', startedAt: now - 600000, expiresAt: now + 86000000, found: true, active: true }], deposits: [deposit('25000000', 'credited', now - 60000, '61')] };
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: wallet('0') }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: chainSnapshot(state) }));
  await login(page);
  const notice = page.locator('#cashier-lost'), title = page.locator('#cashier-title'), rows = page.locator('.cashier-row'), next = page.locator('#cashier-next-text');
  const reopen = async () => { await page.locator('#crypto-wallet-close').click(); await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click(); };
  await page.locator('.cashier-pick [data-network="base"]').click(); await expect(title).toHaveText('Перевод зачислен'); await expect(notice).toBeHidden();
  // Gone while the administrator looks at it: still on the balance, not called credited any more.
  state.deposits[0].state = 'lost'; await reopen();
  await expect(notice).toHaveText('Сеть больше не показывает твой перевод 25,00 USDC. Администратор проверяет его, решение появится здесь.');
  await expect(title).toHaveText('Адрес для пополнения'); await expect(page.locator('#cashier-address')).not.toContainText('зачислен на баланс'); await expect(page.locator('#cashier-badge')).toHaveText('1');
  await page.locator('.cashier-nav [data-tab="history"]').click(); await expect(rows.nth(0)).toContainText('Перевод пропал из сети, проверяем'); await expect(rows.nth(0)).toContainText('+25,00');
  // Taken with what was won on it: the words the owner approved, above every tab.
  const taken = 'Сеть отменила твой перевод 25,00 USDC, деньги остались у тебя в кошельке. Ставки на них не засчитаны. Пополни ещё раз и играй.';
  state.deposits = [deposit('25000000', 'written_off', now - 60000, '61', { takenUnits: '100000000', writtenOffAt: now - 1000 })]; await reopen();
  for (const tab of ['deposit', 'withdraw', 'history']) { await page.locator(`.cashier-nav [data-tab="${tab}"]`).click(); await expect(notice).toHaveText(taken); }
  await expect(rows.nth(0)).toContainText('Сеть отменила перевод'); await expect(rows.nth(0)).not.toContainText('+25,00'); await expect(page.locator('#cashier-badge')).toBeHidden();
  await page.locator('.cashier-nav [data-tab="deposit"]').click(); await expect(title).toHaveText('Адрес для пополнения'); await expect(next).toHaveText('Я отправил перевод');
  for (const [width, height] of [[390, 844], [1280, 900]]) {
    await page.setViewportSize({ width, height }); await expect(notice).toBeVisible();
    expect(await page.locator('#crypto-wallet-dialog').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true); await page.screenshot({ path: info.outputPath(`cancelled-${width}.png`) });
  }
  // Only the deposit itself was taken: nothing is said about stakes. Two at once are two notices; one from over a week ago is only in the history.
  state.deposits = [deposit('25000000', 'written_off', now - 60000, '61', { takenUnits: '25000000', writtenOffAt: now - 1000 }), deposit('7000000', 'lost', now - 50000, '62'),
    deposit('9000000', 'written_off', now - 9 * 86400000, '63', { takenUnits: '0', writtenOffAt: now - 8 * 86400000 })]; await reopen();
  await expect(notice.locator('.cashier-warn')).toHaveText(['Сеть отменила твой перевод 25,00 USDC, деньги остались у тебя в кошельке. Эта сумма убрана с баланса. Пополни ещё раз и играй.',
    'Сеть больше не показывает твой перевод 7,00 USDC. Администратор проверяет его, решение появится здесь.']);
  await english(page); await expect(notice.locator('.cashier-warn').nth(0)).toHaveText('The network cancelled your transfer of 25.00 USDC, the money stayed in your wallet. This amount was removed from the balance. Top up again and play.');
  await expect(notice).not.toContainText(/[А-Яа-яЁё\u2014]/); await page.locator('.cashier-nav [data-tab="history"]').click();
  await expect(rows).toHaveCount(3); await expect(page.locator('#cashier-history-list')).not.toContainText(/[А-Яа-яЁё]/); await expect(page.locator('#cashier-history-list')).toContainText('Cancelled by the network');
  state.deposits = [deposit('25000000', 'written_off', now - 60000, '61', { takenUnits: '100000000', writtenOffAt: now - 1000 })]; await page.locator('#crypto-wallet-close').click();
  await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click();
  await expect(notice).toHaveText('The network cancelled your transfer of 25.00 USDC, the money stayed in your wallet. Bets made with it do not count. Top up again and play.');
});

test('after the administrator refused a transfer the cashier shows only the new address and its QR, and says the old one must not be used, in Russian and English', async ({ page }) => {
  // This year: the note gives the day without the year.
  const NEW_ADDRESS = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', changedAt = Date.UTC(new Date().getFullYear(), 11, 16, 9), now = Date.now();
  const state = { searches: [] as any[], deposits: [{ network: 'base', networkName: 'Base', token: 'USDC', units: '30000000', state: 'frozen',
    txHash: '0x' + '59'.repeat(32), operationId: null, createdAt: now - 3600000 }] };
  let rotated = false;
  const snapshot = () => {
    const view = chainSnapshot(state);
    if (rotated) view.networks[0] = { ...view.networks[0], address: NEW_ADDRESS, addressChangedAt: changedAt } as typeof view.networks[0];
    return view;
  };
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: wallet('0') }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: snapshot() }));
  await login(page);
  const panel = page.locator('#cashier-address'), qr = panel.locator('.cashier-qr img');
  const reopen = async () => {
    await page.locator('#crypto-wallet-close').click();
    await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click();
  };
  await expect(page.locator('#cashier-address-text')).toHaveText(ADDRESS);
  await expect(panel.locator('.cashier-address-changed')).toHaveCount(0);
  await expect(panel).toContainText('Адрес закреплён за твоим аккаунтом: на него можно переводить много раз. Если адрес сменится, касса предупредит здесь.');
  const oldQr = await qr.getAttribute('src');
  rotated = true;
  await reopen();
  await expect(page.locator('#cashier-address-text')).toHaveText(NEW_ADDRESS);
  await expect(panel.locator('.cashier-address-changed')).toHaveText('Адрес пополнения в сети Base изменился 16 декабря. Старый адрес больше не используй: переводи только на адрес выше.');
  await expect(qr).toHaveAttribute('src', /^data:image\/svg\+xml/);
  expect(await qr.getAttribute('src')).not.toBe(oldQr);
  await expect(page.locator('#crypto-wallet-dialog')).not.toContainText(ADDRESS);
  await expect(page.locator('body')).not.toContainText('\u2014');
  // The note belongs to the network whose address changed.
  await panel.getByRole('button', { name: 'Arbitrum' }).click();
  await expect(panel.locator('.cashier-address-changed')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Base' }).click();
  await expect(panel.locator('.cashier-address-changed')).toHaveCount(1);
  // The history keeps the deposit of the old address.
  await page.locator('.cashier-nav [data-tab="history"]').click();
  await expect(page.locator('.cashier-row')).toHaveCount(1);
  await expect(page.locator('.cashier-row').nth(0)).toContainText('Перевод не принят, деньги заморожены');
  await english(page);
  await expect(page.locator('#cashier-address-text')).toHaveText(NEW_ADDRESS);
  await expect(panel.locator('.cashier-address-changed')).toHaveText('The deposit address on Base changed on December 16. Do not use the old address any more: send only to the address above.');
  await expect(panel).toContainText('The address belongs to your account: you can send to it many times. If the address changes, the cashier tells you here.');
  await expect(panel).not.toContainText(/[А-Яа-яЁё]/);
});

const PAYOUT_ADDRESS = '0x71C7656EC7ab88b098defB751B7401B5f6d8976F', MISTYPED = '0x71C7656EC7ab88b098defB751B7401B5f6d8976f';
const payoutNetworks = [
  { id: 'base', name: 'Base', tokens: ['USDC', 'USDT'], minUnits: '5000000', maxUnits: '500000000', dailyUnits: '1000000000', leftUnits: '400000000', manualApproval: true },
  { id: 'arbitrum', name: 'Arbitrum', tokens: ['USDC'], minUnits: '5000000', maxUnits: '500000000', dailyUnits: '1000000000', leftUnits: '1000000000' },
];
const payoutView = (id: string, rest: Record<string, unknown>) => ({ id, network: 'base', networkName: 'Base', token: 'USDC', address: PAYOUT_ADDRESS, units: '25000000',
  state: 'done', text: 'Перевод выполнен.', cancellable: false, txHash: null, createdAt: Date.now(), endedAt: null, ...rest });
const noSideScroll = (page: Page) => page.evaluate(() => [document.documentElement, ...document.querySelectorAll<HTMLElement>('#crypto-wallet-dialog, .cashier-main, .cashier-body')]
  .every(el => el.scrollWidth <= el.clientWidth + 1));

for (const width of [1440, 390]) test(`withdrawal at ${width}px: form, confirmation, a lost answer sent again with the same id, cancel and history`, async ({ page, context }, testInfo) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const removed = await forbidRemoved(page), size = width === 1440 ? 'desktop' : 'mobile', now = Date.now();
  const doneId = crypto.randomUUID(), waitingId = crypto.randomUUID();
  const state = { balance: 125400000n, reserved: 40000000n, payouts: [
    payoutView(waitingId, { token: 'USDT', units: '40000000', state: 'approval', text: 'Вывод ждёт проверки администратором.', cancellable: true, createdAt: now - 3600000 }),
    payoutView(doneId, { txHash: '0x' + '9f'.repeat(32), createdAt: now - 26 * 3600000, endedAt: now - 25 * 3600000 }),
  ] as any[] };
  // The finished payout is also a withdrawal of the wallet journal under the same id: the history must list it once.
  const operations = [{ id: doneId, kind: 'withdrawal', state: 'finished', amountUnits: '25000000', creditedUnits: '0', currency: 'usdc', address: '', memo: '',
    payAmount: '25', txHash: '', createdAt: now - 26 * 3600000 }];
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: { ...wallet(String(state.balance)), reservedUnits: String(state.reserved), operations } }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: { enabled: false, minDepositUnits: '1000000', pooledUnits: '0', networks: [], searches: [], deposits: [] } }));
  // As the payment side: a request id makes one payout; a repeated id answers with the payout already made.
  const posts: any[] = [], cancels: any[] = []; let lose: '' | 'before' | 'after' = '';
  await page.route('**/api/crypto-wallet/chain/payouts', async route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { enabled: true, networks: payoutNetworks, payouts: [...state.payouts].sort((a, b) => b.createdAt - a.createdAt) } });
    }
    const body = route.request().postDataJSON(); posts.push(body);
    if (body.address === MISTYPED) return route.fulfill({ status: 400, json: { error: 'В адресе ошибка: не сходится контрольная сумма. Скопируй адрес из своего кошелька заново.' } });
    if (lose === 'before') { lose = ''; return route.abort('failed'); }
    let row = state.payouts.find(payout => payout.id === body.id);
    if (!row) {
      row = payoutView(body.id, { network: body.network, networkName: body.network === 'base' ? 'Base' : 'Arbitrum', token: body.token, address: body.address,
        units: body.amountUnits, state: 'checking', text: 'Проверяем адрес получателя.', cancellable: true, createdAt: Date.now() });
      state.payouts.push(row); state.balance -= BigInt(body.amountUnits); state.reserved += BigInt(body.amountUnits);
    }
    if (lose === 'after') { lose = ''; return route.abort('failed'); }
    return route.fulfill({ json: row });
  });
  await page.route(/\/api\/crypto-wallet\/chain\/payouts\/[^/]+\/cancel$/, route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!, row = state.payouts.find(payout => payout.id === id)!;
    cancels.push({ id, body: route.request().postDataJSON() });
    Object.assign(row, { state: 'cancelled', text: 'Вывод отменён, деньги вернулись на баланс.', cancellable: false, endedAt: Date.now() });
    state.balance += BigInt(row.units); state.reserved -= BigInt(row.units);
    return route.fulfill({ json: row });
  });
  await login(page);
  const dialog = page.locator('#crypto-wallet-dialog'), message = page.locator('#crypto-wallet-message'), next = page.locator('#cashier-next');
  const confirm = page.locator('#cashier-confirm'), body = page.locator('#cashier-withdraw-body'), list = page.locator('#cashier-payout-list');
  await dialog.locator('.cashier-nav [data-tab="withdraw"]').click();
  await expect(page.locator('#cashier-title')).toHaveText('Вывести');
  await expect(body).toContainText('Каждую заявку на вывод проверяет администратор.');
  await body.locator('.cashier-bullets').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath(`manual-cashier-${size}.png`) });
  // Only the networks and coins open for payouts; limits and what is left of the 24 hours.
  await expect(body.getByRole('group', { name: 'Сеть вывода' }).getByRole('button')).toHaveText(['Base', 'Arbitrum']);
  await expect(body.getByRole('group', { name: 'Монета вывода' }).getByRole('button')).toHaveText(['$USDC', '₮USDT']);
  const limits = page.locator('#cashier-payout-limits li');
  await expect(limits.nth(0)).toHaveText('За один выводот 5,00 до 500,00 USD');
  await expect(limits.nth(1)).toHaveText(/^Осталось на 24 часа в сети Base400,00 из 1\s000,00 USD$/);
  await expect(limits.nth(2)).toHaveText('Доступно на балансе125,40 USD');
  // Nothing is typed yet: no word about a rest.
  await expect(page.locator('#cashier-payout-rest')).toBeHidden();
  await expect(body.locator('.cashier-warn:not(#cashier-payout-rest)')).toHaveText('Адрес должен быть в сети Base. Если отправить на адрес в другой сети, перевод не дойдёт и деньги потеряются.');
  // The balance is kept in dollars: the card and the reserve say USD, the coin is chosen per payout.
  await expect(page.locator('#cashier-card .cashier-card-value')).toHaveText('125,40USD');
  await expect(page.locator('#crypto-wallet-reserved')).toHaveText('40,00 USD');
  // The player's payouts: an open one that can still be cancelled and a paid one with its transaction.
  const rows = list.locator('.cashier-payout');
  await expect(list.locator('h4')).toHaveText('ТВОИ ВЫВОДЫ');await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('40,00 USDT · Base');await expect(rows.nth(0)).toContainText('Вывод ждёт проверки администратором.');
  await expect(rows.nth(0).locator('.cashier-pill')).toHaveText('Ждёт подтверждения казино');
  await expect(rows.nth(0).getByRole('button', { name: 'Отменить вывод' })).toBeVisible();
  await expect(rows.nth(1).locator('.cashier-pill')).toHaveText('Выплачен');await expect(rows.nth(1).getByRole('button')).toHaveCount(0);
  await expect(rows.nth(1).locator('.cashier-tx')).toHaveText('Транзакция 0x9f9f9f9f…9f9f9f');
  await expect(rows.nth(1).locator('.cashier-tx')).toHaveAttribute('title', '0x' + '9f'.repeat(32));
  await expect(next).toHaveText('Продолжить');await expect(page.locator('#cashier-back')).toBeHidden();await expect(confirm).toBeHidden();
  // The browser checks what the server would refuse anyway, with the server's own words.
  await next.click();
  await expect(message).toHaveText('Адрес должен начинаться с 0x и содержать 40 символов 0-9 и a-f.');
  await page.evaluate(text => navigator.clipboard.writeText(text), MISTYPED);
  await body.getByRole('button', { name: 'Вставить' }).click();
  await expect(page.locator('#cashier-payout-address')).toHaveValue(MISTYPED);await expect(message).toHaveText('');
  await page.locator('#cashier-payout-all').click();
  await expect(page.locator('#cashier-payout-amount')).toHaveValue('125,40');
  await expect(page.locator('#cashier-payout-sum')).toHaveText('Придёт на адрес125,40 USDCБез комиссии');
  await page.locator('#cashier-payout-amount').fill('1000');await next.click();
  await expect(message).toHaveText('Максимальная сумма одного вывода 500,00 USD.');
  await page.locator('#cashier-payout-amount').fill('2');await next.click();
  await expect(message).toHaveText('Минимальная сумма вывода 5,00 USD.');
  await page.locator('#cashier-payout-amount').fill('25,5');
  await body.getByRole('button', { name: 'USDT' }).click();
  await expect(page.locator('#cashier-payout-amount')).toHaveValue('25,5');
  await expect(page.locator('#cashier-payout-sum')).toHaveText('Придёт на адрес25,50 USDTБез комиссии');
  expect(await noSideScroll(page)).toBe(true);
  await expect(dialog).not.toContainText('\u2014');
  await page.screenshot({ path: `artifacts/cashier/payout-${size}.png` });
  // The confirmation repeats network, coin, the full address in groups and the amount.
  await next.click();
  await expect(page.locator('#cashier-title')).toHaveText('Проверь заявку');
  const receipt = body.locator('.cashier-confirm');
  await expect(receipt.locator('dt')).toHaveText(['Сеть', 'Монета', 'Адрес получателя', 'Спишется с баланса', 'Придёт на адрес', 'Комиссия']);
  await expect(receipt.locator('dd')).toHaveText(['Base', 'USDT', MISTYPED.slice(0, 2) + MISTYPED.slice(2).match(/.{4}/g)!.join(''), '25,50 USD', '25,50 USDT', 'Без комиссии']);
  await expect(page.locator('#cashier-confirm-address span')).toHaveCount(11);await expect(page.locator('#cashier-confirm-address span').nth(1)).toHaveText('71C7');
  await expect(body.locator('.cashier-warn')).toContainText('Адрес должен быть в сети Base: перевод в другую сеть не дойдёт, и деньги потеряются.');
  await expect(confirm).toHaveText('Подтвердить вывод');await expect(next).toBeHidden();await expect(page.locator('#cashier-back')).toBeVisible();
  await expect(list.locator('.cashier-payout')).toHaveCount(0);
  expect(await noSideScroll(page)).toBe(true);
  // «Подтвердить вывод» turns on a moment after the step opens.
  await expect(confirm).toBeEnabled();
  await page.screenshot({ path: `artifacts/cashier/payout-confirm-${size}.png` });
  // A refusal is shown as the server wrote it; the player goes back and fixes the address.
  await confirm.click();
  await expect(message).toHaveText('В адресе ошибка: не сходится контрольная сумма. Скопируй адрес из своего кошелька заново.');
  await expect(page.locator('#cashier-title')).toHaveText('Проверь заявку');
  await page.locator('#cashier-back').click();
  await expect(page.locator('#cashier-payout-address')).toHaveValue(MISTYPED);await expect(page.locator('#cashier-payout-amount')).toHaveValue('25,5');
  await page.evaluate(text => navigator.clipboard.writeText(text), PAYOUT_ADDRESS);
  await body.getByRole('button', { name: 'Вставить' }).click();
  await next.click();await expect(page.locator('#cashier-title')).toHaveText('Проверь заявку');
  // The answer is lost before the request reached the cashier: the same request goes again with the same id.
  lose = 'before';
  await confirm.click();
  await expect(page.locator('#cashier-title')).toHaveText('Ответ не получен');
  await expect(page.locator('#cashier-payout-pending')).toContainText('Ответ кассы не получен');
  await expect(page.locator('#cashier-payout-pending')).toContainText('у неё тот же номер, поэтому второго вывода не будет');
  await expect(page.locator('#cashier-payout-pending')).toContainText('«Не отправлять заявку» отменит её в кассе: даже если она ещё в пути, вывода по ней не будет.');
  await expect(page.locator('#cashier-payout-pending')).toContainText(/Последняя отправка: сегодня, \d\d:\d\d\./);
  await expect(message).toHaveText('Касса не ответила. Проверь статус чуть позже. Заявка сохранена: отправь её ещё раз, второго вывода не будет.');
  await expect(confirm).toHaveText('Отправить ещё раз');await expect(page.locator('#cashier-discard')).toBeVisible();
  await expect(page.locator('#cashier-back')).toBeHidden();
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`pending-${size}.png`) });
  await confirm.click();
  await expect(message).toHaveText('Заявка на вывод принята. Статус виден ниже и в истории.');
  await expect(page.locator('#cashier-title')).toHaveText('Вывести');await expect(page.locator('#cashier-payout-amount')).toHaveValue('');
  expect(posts).toHaveLength(3);
  expect(posts[0].address).toBe(MISTYPED);
  expect(posts[2]).toEqual(posts[1]);expect(Object.keys(posts[1]).sort()).toEqual(['address', 'amountUnits', 'id', 'network', 'token']);
  expect(posts[1]).toMatchObject({ network: 'base', token: 'USDT', address: PAYOUT_ADDRESS, amountUnits: '25500000' });
  expect(posts[1].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);expect(posts[1].id).not.toBe(posts[0].id);
  const made = rows.filter({ hasText: '25,50 USDT · Base' });
  await expect(made.locator('.cashier-pill')).toHaveText('Проверка');await expect(made).toContainText('Проверяем адрес получателя.');
  await expect(page.locator('#crypto-wallet-reserved')).toHaveText('65,50 USD');
  // The payout is made but its answer is lost: the list shows it and nothing is sent twice.
  await body.getByRole('button', { name: 'Arbitrum' }).click();
  await expect(body.getByRole('group', { name: 'Монета вывода' }).getByRole('button')).toHaveText(['$USDC']);
  await page.locator('#cashier-payout-amount').fill('10');await next.click();
  await expect(page.locator('#cashier-confirm-address')).toHaveAttribute('title', PAYOUT_ADDRESS);
  lose = 'after';await confirm.click();
  await expect(message).toHaveText('Заявка на вывод принята. Статус виден ниже и в истории.');
  expect(posts).toHaveLength(4);await expect(rows.filter({ hasText: '10,00 USDC · Arbitrum' })).toHaveCount(1);
  // Cancel while it is checked: the money returns.
  await made.getByRole('button', { name: 'Отменить вывод' }).click();
  await expect(message).toHaveText('Вывод отменён, деньги вернулись на баланс.');
  await expect(made.locator('.cashier-pill')).toHaveText('Отменён');await expect(made.getByRole('button')).toHaveCount(0);
  await expect(made.locator('.cashier-row-side strong')).toHaveText('25,50');
  expect(cancels).toEqual([{ id: posts[1].id, body: {} }]);
  await expect(page.locator('#crypto-wallet-reserved')).toHaveText('50,00 USD');
  expect(await noSideScroll(page)).toBe(true);
  await list.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath(`list-${size}.png`) });
  // History: every payout once, under «Выводы».
  await dialog.locator('.cashier-nav [data-tab="history"]').click();
  await page.locator('#cashier-history [data-filter="withdrawal"]').click();
  const history = page.locator('#cashier-history-list .cashier-row');
  await expect(history).toHaveCount(4);
  await expect(history.filter({ hasText: 'Вывод · перевод' })).toHaveCount(4);
  await expect(history.filter({ hasText: '25,50' })).toContainText('Отменён');await expect(history.filter({ hasText: '25,50' })).not.toContainText('−');
  await expect(history.filter({ hasText: '25,00' })).toHaveCount(1);await expect(history.filter({ hasText: '25,00' })).toContainText('Выплачен');
  await expect(history.filter({ hasText: '25,00' })).toContainText('−25,00');await expect(history.filter({ hasText: '25,00' })).toContainText('tx 0x9f9f9f9f…');
  await expect(history.filter({ hasText: '10,00' })).toContainText('USDC · Arbitrum');await expect(history.filter({ hasText: '10,00' })).toContainText('Проверка');
  await expect(dialog).not.toContainText('\u2014');
  await page.screenshot({ path: testInfo.outputPath(`history-${size}.png`) });
  expect(removed).toEqual([]);
});

/**
 * The payment side for the withdraw tests: the wallet, the list of payouts, requests by id (a repeated id answers with its payout),
 * cancels and voids («Не отправлять заявку»). Each call is recorded; each answer can be changed by the test.
 */
async function payoutSide(page: Page) {
  const side = {
    balance: 125400000n, reserved: 0n, networks: structuredClone(payoutNetworks), payouts: [] as any[], posts: [] as any[], voids: [] as any[], lists: 0, wallets: 0,
    /**
     * What the next request meets: 'lose' drops it before the cashier, 'made' drops the answer after the payout is made, 'late' drops the answer
     * and the request reaches the cashier only later, just before a void of its id.
     */
    post: '' as '' | 'lose' | 'made' | 'late' | 'refuse', refusal: '', refusalStatus: 409, late: [] as any[], voidAnswer: '' as '' | 'down', walletDown: 0,
    /** A wallet the casino does not know: a request to it needs this code. mailDown: the next letter does not leave. */
    unknown: '', code: '481516', letters: [] as any[], mailDown: false, retryIn: 60, confirmedMeanwhile: false,
  };
  await forbidRemoved(page);
  await page.route('**/api/crypto-wallet', route => {
    side.wallets++;
    if (side.walletDown > 0) { side.walletDown--; return route.fulfill({ status: 503, json: { error: 'Платежный сервис обновляет баланс. Попробуй через несколько секунд.' } }); }
    return route.fulfill({ json: { ...wallet(String(side.balance)), reservedUnits: String(side.reserved) } });
  });
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: { enabled: false, minDepositUnits: '1000000', pooledUnits: '0', networks: [], searches: [], deposits: [] } }));
  const make = (body: any) => {
    let row = side.payouts.find(payout => payout.id === body.id);
    if (!row) {
      row = payoutView(body.id, { network: body.network, token: body.token, address: body.address, units: body.amountUnits, state: 'checking',
        text: 'Проверяем адрес получателя.', cancellable: true, createdAt: Date.now() });
      side.payouts.push(row); side.balance -= BigInt(body.amountUnits); side.reserved += BigInt(body.amountUnits);
    }
    return row;
  };
  await page.route('**/api/crypto-wallet/chain/payouts', route => {
    if (route.request().method() === 'GET') {
      side.lists++;
      return route.fulfill({ json: { enabled: true, networks: side.networks, payouts: [...side.payouts].sort((a, b) => b.createdAt - a.createdAt) } });
    }
    const body = route.request().postDataJSON(), mode = side.post; side.posts.push(body); side.post = '';
    if (mode === 'refuse') return route.fulfill({ status: side.refusalStatus, json: { error: side.refusal } });
    if (mode !== 'lose' && body.address === side.unknown && !side.payouts.some(payout => payout.id === body.id)) {
      if (body.code === undefined) return route.fulfill({ status: 403, json: { error: 'Это новый кошелёк: подтверди вывод кодом из письма. Если поля для кода нет, обнови страницу.', code: 'confirm_address' } });
      if (body.code !== side.code || body.challenge !== 'c'.repeat(64)) {
        return route.fulfill({ status: 400, json: { error: 'Код неверный или устарел. Проверь его или запроси новый.', code: 'signup_code_invalid' } });
      }
      side.unknown = '';
    }
    if (mode === 'lose') return route.abort('failed');
    if (mode === 'late') { side.late.push(body); return route.abort('failed'); }
    const row = make(body);
    return mode === 'made' ? route.abort('failed') : route.fulfill({ json: row });
  });
  await page.route('**/api/crypto-wallet/chain/payouts/letter', route => {
    side.letters.push(route.request().postDataJSON());
    if (side.mailDown) { side.mailDown = false; return route.fulfill({ status: 503, json: { error: 'Не удалось отправить письмо. Попробуй ещё раз.', code: 'mail_failed' } }); }
    if (side.confirmedMeanwhile) { side.confirmedMeanwhile = false; side.unknown = ''; return route.fulfill({ json: { known: true } }); }
    return route.fulfill({ json: { known: false, challenge: 'c'.repeat(64), retryIn: side.retryIn, kept: false } });
  });
  await page.route(/\/api\/crypto-wallet\/chain\/payouts\/[^/]+\/void$/, route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!; side.voids.push({ id, body: route.request().postDataJSON() });
    if (side.voidAnswer === 'down') { side.voidAnswer = ''; return route.fulfill({ status: 503, json: { error: 'Платежный сервис временно недоступен. Проверь ту же операцию позже.' } }); }
    const late = side.late.find(body => body.id === id), row = late ? make(late) : side.payouts.find(payout => payout.id === id);
    return route.fulfill({ json: row ? { voided: false, payout: row } : { voided: true, payout: null } });
  });
  await page.route(/\/api\/crypto-wallet\/chain\/payouts\/[^/]+\/cancel$/, route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)!, row = side.payouts.find(payout => payout.id === id)!;
    Object.assign(row, { state: 'cancelled', text: 'Вывод отменён, деньги вернулись на баланс.', cancellable: false, endedAt: Date.now() });
    side.balance += BigInt(row.units); side.reserved -= BigInt(row.units);
    return route.fulfill({ json: row });
  });
  return side;
}
async function openWithdraw(page: Page) {
  await page.locator('#crypto-wallet-dialog .cashier-nav [data-tab="withdraw"]').click();
  await expect(page.locator('#cashier-payout-address')).toBeVisible();
}
/** Switches the club to English and opens the cashier again. */
test('a reopened cashier shows no address, QR or copy button until its first load succeeds; a change of another year names the year', async ({ page }) => {
  const NEW_ADDRESS = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', year = new Date().getFullYear() - 1, changedAt = Date.UTC(year, 11, 16, 9);
  const state = { searches: [] as any[], deposits: [] as any[] };
  let mode: 'ok' | 'hold' | 'fail' = 'ok', address = ADDRESS, changed: number | null = null;
  const held: (() => void)[] = [];
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: wallet('0') }));
  await page.route('**/api/crypto-wallet/chain', async route => {
    if (mode === 'fail') return route.abort('failed');
    if (mode === 'hold') await new Promise<void>(resolve => held.push(resolve));
    const view = chainSnapshot(state);
    view.networks[0] = { ...view.networks[0], address, addressChangedAt: changed } as typeof view.networks[0];
    return route.fulfill({ json: view });
  });
  await login(page);
  const dialog = page.locator('#crypto-wallet-dialog'), panel = page.locator('#cashier-address');
  const shown = page.locator('#cashier-address-text, .cashier-qr, .cashier-copy');
  const reopen = async () => {
    await page.locator('#crypto-wallet-close').click();
    await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click();
  };
  await expect(page.locator('#cashier-address-text')).toHaveText(ADDRESS);
  // The administrator froze a transfer while the cashier was closed: the player has a new address, and the next load is slow.
  address = NEW_ADDRESS; changed = changedAt; mode = 'hold';
  await reopen();
  await expect(panel).toHaveText('Загружаем адрес…');
  await expect(shown).toHaveCount(0);
  await expect(page.locator('#cashier-next')).toBeHidden();
  await expect(dialog).not.toContainText(ADDRESS);
  mode = 'ok'; held.splice(0).forEach(resolve => resolve());
  await expect(page.locator('#cashier-address-text')).toHaveText(NEW_ADDRESS);
  await expect(panel.locator('.cashier-address-changed')).toHaveText(`Адрес пополнения в сети Base изменился 16 декабря ${year}. Старый адрес больше не используй: `
    + 'переводи только на адрес выше.');
  // A load that fails after opening: the cashier says it did not answer, once, and shows no address until a load succeeds.
  mode = 'fail';
  await reopen();
  await expect(panel).toHaveText('Касса не ответила. Проверь статус чуть позже.');
  await expect(shown).toHaveCount(0);
  await expect(dialog).not.toContainText(NEW_ADDRESS);
  await expect(page.locator('#crypto-wallet-message')).toHaveText('');
  await expect(page.locator('#cashier-next')).toBeHidden();
  mode = 'ok';
  await expect(page.locator('#cashier-address-text')).toHaveText(NEW_ADDRESS, { timeout: 20000 });
  await expect(page.locator('body')).not.toContainText('\u2014');
  await english(page);
  await expect(panel.locator('.cashier-address-changed')).toHaveText(`The deposit address on Base changed on December 16, ${year}. Do not use the old address any more: `
    + 'send only to the address above.');
});

for (const width of [1440, 390]) test(`a new wallet at ${width}px: the withdrawal asks for the code of a letter, a known one never does`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const side = await payoutSide(page); side.unknown = PAYOUT_ADDRESS; side.mailDown = true; side.retryIn = 2;
  await login(page); await openWithdraw(page);
  const message = page.locator('#crypto-wallet-message'), next = page.locator('#cashier-next'), confirm = page.locator('#cashier-confirm');
  const code = page.locator('#cashier-code'), again = page.locator('#cashier-code-again'), note = page.locator('#cashier-code-note');
  const fill = async (amount: string) => {
    await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS); await page.locator('#cashier-payout-amount').fill(amount); await next.click();
    await expect(page.locator('#cashier-title')).toHaveText('Проверь заявку'); await expect(confirm).toBeEnabled();
  };
  await fill('25');
  await expect(code).toHaveCount(0);
  // The first letter did not leave: the card says so and another one can be asked for at once.
  await confirm.click();
  await expect(note).toHaveText('На этот кошелёк ты ещё не выводил, поэтому нужен код из письма. Письмо не ушло: запроси новый код.');
  await expect(message).toHaveText('Не удалось отправить письмо. Попробуй ещё раз.');
  await expect(confirm).toBeDisabled(); await expect(code).toBeFocused();
  await again.click();
  await expect(note).toHaveText('На этот кошелёк ты ещё не выводил. Мы отправили код на почту твоего аккаунта, он действует 10 минут. Никому его не сообщай.');
  await expect(again).toBeDisabled(); await expect(again).toHaveText(/^Новый код через 0:0\d$/);
  await expect(again).toHaveText('Запросить новый код'); await expect(again).toBeEnabled();
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`code-${width}.png`) });
  // Only six digits send the request; a wrong code stays on the card and is typed anew.
  await code.pressSequentially('12 34a5'); await expect(code).toHaveValue('12345'); await expect(confirm).toBeDisabled();
  await code.pressSequentially('6'); await code.press('Enter');
  await expect(message).toHaveText('Код неверный или устарел. Проверь его или запроси новый.');
  await expect(code).toHaveValue(''); await expect(confirm).toBeDisabled();
  // The cashier refuses for a reason of its own: the code is used up, so the card asks for none until the request goes again.
  await code.fill(side.code); side.post = 'refuse'; side.refusal = 'Превышен суточный лимит вывода в этой сети.'; await confirm.click();
  await expect(message).toHaveText(side.refusal); await expect(code).toHaveCount(0); await expect(confirm).toBeEnabled();
  await confirm.click(); await expect(code).toBeVisible();
  // After too many requests the code was not looked at: the same one is typed again.
  await code.fill(side.code); side.post = 'refuse'; side.refusalStatus = 429; side.refusal = 'Слишком много запросов. Попробуй чуть позже.'; await confirm.click();
  await expect(message).toHaveText(side.refusal); await expect(code).toBeVisible();
  expect(new Set(side.posts.map(post => post.id)).size).toBe(1); expect(side.voids).toHaveLength(0);
  // An answer lost on its way: the first request may still arrive, so it is voided and the code is asked for under a new number.
  await code.fill(side.code); side.post = 'lose'; await confirm.click();
  await expect(page.locator('#cashier-payout-pending')).toBeVisible(); await expect(code).toHaveCount(0);
  await confirm.click(); await expect(code).toBeVisible();
  await code.fill(side.code); await confirm.click();
  await expect(message).toHaveText('Заявка на вывод принята. Статус виден ниже и в истории.');
  expect(side.voids.map(row => row.id)).toEqual([side.posts[0].id]); expect(side.payouts.map(row => row.id)).toEqual([side.posts.at(-1).id]);
  expect(new Set(side.posts.map(post => post.id)).size).toBe(2);
  expect(Object.keys(side.posts[0]).sort()).toEqual(['address', 'amountUnits', 'id', 'network', 'token']);
  expect(side.posts.at(-1)).toEqual({ ...side.posts[0], id: side.payouts[0].id, challenge: 'c'.repeat(64), code: side.code });
  expect(side.letters.map(letter => Object.keys(letter).sort().join(','))).toEqual([...Array(3).fill('address,id,network'), 'address,challenge,id,network']);
  // The wallet is known now.
  const sent = side.letters.length;
  await fill('10'); await confirm.click();
  await expect(message).toHaveText('Заявка на вывод принята. Статус виден ниже и в истории.');
  expect(side.payouts).toHaveLength(2); expect(side.letters).toHaveLength(sent);
  // The first request was lost, yet the wallet is confirmed by the time a code is asked for: the new request goes without one.
  side.unknown = PAYOUT_ADDRESS; side.confirmedMeanwhile = true;
  await fill('10'); side.post = 'lose'; await confirm.click(); await expect(page.locator('#cashier-payout-pending')).toBeVisible();
  await confirm.click(); await expect(page.locator('#cashier-payout-pending')).toHaveCount(0); await expect(code).toHaveCount(0);
  await expect(confirm).toBeEnabled(); await confirm.click();
  await expect(message).toHaveText('Заявка на вывод принята. Статус виден ниже и в истории.');
  expect([side.voids.length, side.payouts.length, side.payouts.at(-1).id]).toEqual([2, 3, side.posts.at(-1).id]);
  // Going back drops the code step; the English cashier says the same.
  side.unknown = PAYOUT_ADDRESS; await english(page); await openWithdraw(page);
  await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS); await page.locator('#cashier-payout-amount').fill('10'); await next.click();
  await expect(confirm).toBeEnabled(); await confirm.click();
  await expect(note).toHaveText('You have not withdrawn to this wallet before. We sent a code to the email of your account; it works for 10 minutes. Do not share it with anyone.');
  await expect(page.locator('.cashier-main')).not.toContainText(/[А-Яа-я]/);
  await page.locator('#cashier-back').click(); await expect(code).toHaveCount(0);
  await expect(page.locator('#cashier-payout-amount')).toHaveValue('10');
});

for (const width of [1440, 390]) test(`a test network at ${width}px: said above the address and above the withdrawal, in both languages, and nowhere on a real one`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const side = await payoutSide(page), snapshot = chainSnapshot({ searches: [], deposits: [] }); let real = false;
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: { ...snapshot, networks: [{ ...snapshot.networks[0], test: real ? undefined : true }] } }));
  side.networks = [{ ...side.networks[0], test: true } as any];
  await login(page);
  const address = page.locator('#cashier-address .cashier-test'), form = page.locator('.cashier-main .cashier-test:visible');
  await expect(address).toHaveText('Тестовая сеть. Монеты здесь ничего не стоят. Настоящие деньги на этот адрес не отправляй: они потеряются.');
  expect(await address.evaluate(note => note.getBoundingClientRect().bottom <= document.querySelector('#cashier-address .cashier-deposit')!.getBoundingClientRect().top)).toBe(true);
  await openWithdraw(page);
  await expect(form).toHaveText('Тестовая сеть. Выводятся тестовые монеты, они ничего не стоят.');
  expect(await noSideScroll(page)).toBe(true);
  await english(page);
  await expect(address).toHaveText('Test network. Coins here are worth nothing. Do not send real money to this address: it will be lost.');
  await openWithdraw(page);
  await expect(form).toHaveText('Test network. You are withdrawing test coins. They are worth nothing.');
  real = true; side.networks = [structuredClone(payoutNetworks[0])];
  await english(page);
  await expect(page.locator('#cashier-address-text')).toHaveText(ADDRESS); await expect(address).toHaveCount(0);
  await openWithdraw(page); await expect(page.locator('#cashier-payout-amount')).toBeVisible(); await expect(form).toHaveCount(0);
});

for (const width of [1440, 390]) test(`the withdrawal form at ${width}px offers the wallet of the deposits and leaves the player's own choice alone`, async ({ page, context }, info) => {
  await page.setViewportSize({ width, height: 844 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const home = '0x4A11862B4a7A043762C5c8DA2c28E84F8ef268CC', second = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
  const side = await payoutSide(page);
  side.networks = [{ ...payoutNetworks[0], depositSender: home }, { ...payoutNetworks[1], depositSender: second }, { ...payoutNetworks[1], id: 'polygon', name: 'Polygon' }] as any;
  await login(page); await openWithdraw(page);
  const address = page.locator('#cashier-payout-address'), note = page.locator('#cashier-payout-sender');
  const network = (name: string) => page.locator('[data-payout-pick=network] button', { hasText: name }).click();
  await expect(address).toHaveValue(home); await expect(address).toBeEditable();
  await expect(note).toContainText('Проверь, что он твой. Если пополнял с биржи, впиши свой личный адрес');
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: info.outputPath('sender.png') });
  // Another network brings its own wallet, or none.
  await network('Arbitrum'); await expect(address).toHaveValue(second); await expect(note).toBeVisible();
  await network('Polygon'); await expect(address).toHaveValue(''); await expect(note).toBeHidden();
  await network('Base'); await expect(address).toHaveValue(home);
  // A cleared or replaced address stays as the player left it, also after another network and a fresh answer of the server.
  await address.fill(''); await expect(note).toBeHidden();
  await network('Arbitrum'); await expect(address).toHaveValue('');
  await page.evaluate(text => navigator.clipboard.writeText(text), PAYOUT_ADDRESS);
  await page.getByRole('button', { name: 'Вставить', exact: true }).click();
  await expect(address).toHaveValue(PAYOUT_ADDRESS); await expect(note).toBeHidden();
  await network('Base'); await expect(address).toHaveValue(PAYOUT_ADDRESS); await expect(note).toBeHidden();
  await page.locator('#cashier-payout-amount').fill('25'); await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-title')).toHaveText('Проверь заявку');
  await english(page); await openWithdraw(page);
  await expect(address).toHaveValue(home); await expect(note).toContainText('If you deposited from an exchange, enter your own address');
  // The very same address typed by the player is the player's choice too: another network does not replace it.
  await address.fill(home); await expect(note).toBeHidden(); await network('Arbitrum'); await expect(address).toHaveValue(home);
  // Typed and cleared where nothing was offered: a wallet that becomes known later does not fill the field.
  side.networks = [{ ...payoutNetworks[0] }] as any;
  await english(page); await openWithdraw(page);
  await expect(address).toHaveValue(''); await expect(note).toBeHidden();
  await address.fill('0x1'); await address.fill('');
  const lists = side.lists; side.networks = [{ ...payoutNetworks[0], depositSender: home }] as any;
  await expect.poll(() => side.lists, { timeout: 40000 }).toBeGreaterThan(lists);
  await page.locator('#cashier-payout-amount').fill('25'); await expect(address).toHaveValue('');
});

for (const width of [1440, 390]) test(`seven networks at ${width}px: the form offers the one the money came by and says so, the deposit tab shows them all`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 });
  const names = { base: 'Base', ethereum: 'Ethereum', optimism: 'Optimism', bnb: 'BNB Chain', polygon: 'Polygon', arbitrum: 'Arbitrum', avalanche: 'Avalanche' };
  const side = await payoutSide(page), coin = (id: string) => id === 'base' ? 'USDC' : 'USDT';
  const list = (home: string) => Object.entries(names).sort(([a], [b]) => Number(b === home) - Number(a === home))
    .map(([id, name]) => ({ ...payoutNetworks[0], id, name, tokens: [coin(id)], ...(home && id !== home ? { offered: false } : {}) }));
  side.networks = list('polygon') as any;
  const snapshot = chainSnapshot({ searches: [], deposits: [] });
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: { ...snapshot,
    networks: Object.entries(names).map(([id, name]) => ({ ...snapshot.networks[0], id, name, tokens: [{ symbol: coin(id), contract: '0x' + 'ab'.repeat(20) }] })) } }));
  await login(page);
  await expect(page.locator('#cashier-address [data-network]')).toHaveText(Object.values(names));
  // Said before the player sends: the withdrawal asks for an address on the same network.
  await expect(page.locator('#cashier-address')).toContainText('Вывод обычно идёт в ту же сеть, из которой пришло пополнение: понадобится адрес своего кошелька в ней.');
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: info.outputPath(`seven-deposit-${width}.png`) });
  await openWithdraw(page);
  const pick = page.locator('[data-payout-pick=network] button'), body = page.locator('#cashier-withdraw-body');
  await expect(pick).toHaveCount(0);
  await expect(body).toContainText('Вывод идёт в сеть, из которой пришло пополнение: Polygon.');
  await expect(body).toContainText('Адрес должен быть в сети Polygon.');
  await expect(body.locator('[data-payout-pick=token] button')).toHaveText(['₮USDT']);
  await english(page); await openWithdraw(page);
  await expect(body).toContainText('The withdrawal goes out on the network your deposit came by: Polygon.');
  // Every network is open: no such line, and all of them can be chosen.
  side.networks = list('') as any;
  await english(page); await openWithdraw(page);
  await expect(pick).toHaveText(Object.values(names)); await expect(body).not.toContainText('your deposit came by');
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: info.outputPath(`seven-withdraw-${width}.png`) });
});

test('a balance under the minimum of the deposit network opens the networks that pay it; a deposit by another network says where the withdrawal goes', async ({ page }) => {
  const side = await payoutSide(page), made = (id: string, name: string, minimum: number, offered = true) => ({ ...payoutNetworks[0], id, name, tokens: ['USDT'],
    minUnits: String(minimum * 1_000_000), ...(offered ? {} : { offered: false }) });
  const pick = page.locator('[data-payout-pick=network] button'), body = page.locator('#cashier-withdraw-body'), tab = page.locator('.cashier-nav [data-tab="withdraw"]');
  side.balance = 20_000_000n;
  side.networks = [made('ethereum', 'Ethereum', 50), made('polygon', 'Polygon', 5, false), made('bnb', 'BNB Chain', 30, false)] as any;
  await login(page); await openWithdraw(page);
  // Polygon pays 20 dollars, Ethereum and BNB Chain do not.
  await expect(pick).toHaveText(['Polygon', 'Ethereum']); await expect(body).toContainText('Адрес должен быть в сети Polygon.');
  await expect(body).toContainText('На балансе меньше, чем выводит сеть, из которой пришло пополнение, поэтому можно вывести через другую.');
  await expect(body).not.toContainText('Вывод идёт в сеть, из которой пришло пополнение');
  await english(page); await openWithdraw(page);
  await expect(body).toContainText('Your balance is less than the network your deposit came by pays out, so you can withdraw on another one.');
  // Enough for the network of the deposit: only that one again.
  side.balance = 50_000_000n;
  await english(page); await openWithdraw(page);
  await expect(pick).toHaveCount(0); await expect(body).toContainText('The withdrawal goes out on the network your deposit came by: Ethereum.');
  // An amount was typed while every network was open, then a deposit came by another one: waiting would not help, and it is not said.
  side.networks = [made('polygon', 'Polygon', 5), made('ethereum', 'Ethereum', 5)] as any;
  await english(page); await openWithdraw(page);
  await page.locator('#cashier-payout-amount').fill('25');
  side.networks = [made('ethereum', 'Ethereum', 5), made('polygon', 'Polygon', 5, false)] as any;
  await expect(body).toContainText('Your deposit came by Ethereum, so the withdrawal goes out there too. Choose it and enter the address of your own wallet on it.', { timeout: 25000 });
  await expect(body).not.toContainText('Wait a minute'); await expect(body).not.toContainText(/[А-Яа-яЁё]/);
  await pick.click();
  await expect(page.locator('#cashier-payout-amount')).toHaveValue('25'); await expect(body).toContainText('Ethereum');
  await expect(tab).toBeVisible(); expect(side.posts).toEqual([]);
});

for (const width of [1440, 390]) test(`a network that is gone at ${width}px: what was typed for it never moves to another one by itself`, async ({ page }, info) => {
  // The list is read again every 15 seconds, and the test waits for it twice.
  test.setTimeout(90000);
  await page.setViewportSize({ width, height: 844 });
  const side = await payoutSide(page), made = (id: string, name: string) => ({ ...payoutNetworks[0], id, name, tokens: ['USDT'] });
  const polygon = made('polygon', 'Polygon'), bnb = made('bnb', 'BNB Chain');
  const pick = page.locator('[data-payout-pick=network] button'), body = page.locator('#cashier-withdraw-body');
  // The network of the deposits is silent and the others are not for this money: said plainly, in both languages.
  side.networks = [{ ...bnb, offered: false }] as any;
  const tab = page.locator('.cashier-nav [data-tab="withdraw"]');
  await login(page); await tab.click();
  await expect(body).toContainText('Сеть сейчас не отвечает'); await expect(pick).toHaveCount(0);
  await page.screenshot({ path: info.outputPath(`network-silent-${width}.png`) });
  side.networks = [polygon, bnb] as any;
  await body.getByRole('button', { name: 'Проверить ещё раз' }).click();
  await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS); await page.locator('#cashier-payout-amount').fill('25');
  // The first network stops answering while the form is open: the list of the next refresh has only the other one.
  side.networks = [bnb] as any;
  await expect(body).toContainText('Выбранная сеть сейчас недоступна', { timeout: 25000 });
  await expect(page.locator('#cashier-payout-address')).toHaveCount(0); await expect(page.locator('#cashier-next')).toBeHidden();
  await expect(pick).toHaveText(['BNB Chain']); expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: info.outputPath(`network-gone-${width}.png`) });
  // It answers again: the form is as it was.
  side.networks = [polygon, bnb] as any;
  await body.getByRole('button', { name: 'Проверить ещё раз' }).click();
  await expect(page.locator('#cashier-payout-address')).toHaveValue(PAYOUT_ADDRESS); await expect(page.locator('#cashier-payout-amount')).toHaveValue('25');
  await expect(body).toContainText('Адрес должен быть в сети Polygon.');
  // Only the player moves the request to another network.
  side.networks = [bnb] as any;
  await expect(pick).toHaveText(['BNB Chain'], { timeout: 25000 });
  await pick.click();
  await expect(body).toContainText('Адрес должен быть в сети BNB Chain.');
  side.networks = [{ ...bnb, offered: false }] as any;
  await english(page); await tab.click();
  await expect(body).toContainText('Withdrawals go out by the network your top-up came by, and it is not answering right now.');
  expect(side.posts).toEqual([]);
});

async function english(page: Page) {
  await page.evaluate(() => localStorage.setItem('royal-language', 'en'));
  await page.goto('/?lang=en');
  await page.getByRole('button', { name: 'Open the games', exact: true }).click();
  await expect(page.locator('#crypto-wallet-button')).toBeAttached({ timeout: 20000 });
  await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click();
  await expect(page.locator('#crypto-wallet-dialog')).toBeVisible();
}

for (const [width, height] of [[390, 844], [1366, 640]]) test(`withdrawal at ${width}x${height}: a double click or a double Enter on «Продолжить» opens «Проверь заявку» and sends nothing`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  const side = await payoutSide(page);
  await login(page); await openWithdraw(page);
  const next = page.locator('#cashier-next'), confirm = page.locator('#cashier-confirm'), title = page.locator('#cashier-title');
  await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS); await page.locator('#cashier-payout-amount').fill('25');
  // The second click lands where «Подтвердить вывод» now is: it is still off, nothing is sent.
  await next.dblclick();
  await expect(title).toHaveText('Проверь заявку'); await expect(confirm).toBeVisible();
  await page.waitForTimeout(1000);
  expect(side.posts).toEqual([]);
  await expect(page.locator('#cashier-confirm-address')).toHaveAttribute('title', PAYOUT_ADDRESS);
  // Enter twice on «Продолжить»: the first opens the confirmation and moves the focus to the request, the second presses nothing.
  await page.locator('#cashier-back').click(); await expect(title).toHaveText('Вывести');
  await next.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
  await expect(title).toHaveText('Проверь заявку');
  await expect(page.locator('#cashier-withdraw-body .cashier-confirm')).toBeFocused();
  await page.keyboard.press('Enter'); await page.waitForTimeout(1000);
  expect(side.posts).toEqual([]);
  // Only a press on «Подтвердить вывод» itself sends the request, once.
  await confirm.click();
  await expect(page.locator('#crypto-wallet-message')).toHaveText('Заявка на вывод принята. Статус виден ниже и в истории.');
  expect(side.posts).toHaveLength(1); expect(side.posts[0]).toMatchObject({ address: PAYOUT_ADDRESS, amountUnits: '25000000' });
});

test('withdrawal: the request is fixed at the confirmation, a late paste and a closed limit cannot change what is sent', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const side = await payoutSide(page);
  await login(page); await openWithdraw(page);
  const message = page.locator('#crypto-wallet-message'), title = page.locator('#cashier-title'), confirm = page.locator('#cashier-confirm');
  // The clipboard answers only after the player already went on with the typed address.
  await page.evaluate(() => { navigator.clipboard.readText = () => new Promise(resolve => { (window as any).releasePaste = resolve; }); });
  await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS); await page.locator('#cashier-payout-amount').fill('25,5');
  await page.locator('#cashier-withdraw-body').getByRole('button', { name: 'Вставить' }).click();
  await page.locator('#cashier-next').click(); await expect(title).toHaveText('Проверь заявку');
  await page.evaluate(other => (window as any).releasePaste(other), MISTYPED);
  // A refresh of the lists rebuilds nothing on the card either.
  const lists = side.lists; await page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
  await expect.poll(() => side.lists).toBeGreaterThan(lists);
  await expect(page.locator('#cashier-confirm-address')).toHaveAttribute('title', PAYOUT_ADDRESS);
  // The limit of the network closes while the card is open: «Подтвердить вывод» says why and stays on the card.
  side.networks[0].leftUnits = '10000000';
  await page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
  await expect.poll(() => side.lists).toBeGreaterThan(lists + 1);
  await confirm.click();
  await expect(message).toHaveText('Превышен суточный лимит вывода в этой сети. Сейчас можно вывести до 10,00 USD.');
  await expect(title).toHaveText('Проверь заявку'); expect(side.posts).toEqual([]);
  side.networks[0].leftUnits = '400000000';
  await page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
  await expect.poll(() => side.lists).toBeGreaterThan(lists + 2);
  await confirm.click();
  await expect(message).toHaveText('Заявка на вывод принята. Статус виден ниже и в истории.');
  expect(side.posts).toHaveLength(1); expect(side.posts[0]).toMatchObject({ address: PAYOUT_ADDRESS, amountUnits: '25500000', network: 'base', token: 'USDC' });
  // Back on the form the late paste left nothing behind.
  await expect(page.locator('#cashier-payout-address')).toHaveValue(PAYOUT_ADDRESS);
});

test('withdrawal: «Не отправлять заявку» voids a request without an answer at the cashier, after a reload too', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const side = await payoutSide(page);
  await login(page); await openWithdraw(page);
  const message = page.locator('#crypto-wallet-message'), title = page.locator('#cashier-title'), discard = page.locator('#cashier-discard');
  const send = async (amount: string, post: typeof side.post) => {
    await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS); await page.locator('#cashier-payout-amount').fill(amount);
    await page.locator('#cashier-next').click(); await expect(title).toHaveText('Проверь заявку');
    side.post = post; await page.locator('#cashier-confirm').click();
    await expect(title).toHaveText('Ответ не получен');
  };
  // The answer is lost before the cashier; after a reload the request is still there, with the time it was sent.
  await send('25', 'lose');
  await page.reload();
  await page.getByRole('button', { name: 'Открыть игры', exact: true }).click();
  await expect(page.locator('#crypto-wallet-button')).toBeAttached({ timeout: 20000 });
  await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click();
  await page.locator('#crypto-wallet-dialog .cashier-nav [data-tab="withdraw"]').click();
  await expect(title).toHaveText('Ответ не получен');
  await expect(page.locator('#cashier-payout-pending')).toContainText(/Последняя отправка: сегодня, \d\d:\d\d\./);
  // The cashier does not answer the void: the request stays, nothing is promised.
  side.voidAnswer = 'down'; await discard.click();
  await expect(message).toHaveText('Платежный сервис временно недоступен. Проверь ту же операцию позже.');
  await expect(title).toHaveText('Ответ не получен');
  // The void is answered: the request can never make a payout, the money stays.
  await discard.click();
  await expect(message).toHaveText('Заявка отменена: касса её не выполнит. Деньги остались на балансе.');
  await expect(title).toHaveText('Вывести');
  expect(side.voids).toEqual([{ id: side.posts[0].id, body: {} }, { id: side.posts[0].id, body: {} }]);
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('royal-chain-payout:')))).toEqual([]);
  expect(side.payouts).toEqual([]);
  // The request reached the cashier and only its answer was lost: the void answers with the payout, shown like an accepted one.
  await send('30', 'late');
  await discard.click();
  await expect(message).toHaveText('Заявка уже дошла до кассы, вывод создан. Пока перевод не отправлен, его можно отменить в списке ниже.');
  await expect(page.locator('#cashier-payout-list .cashier-payout').filter({ hasText: '30,00 USDC · Base' })).toHaveCount(1);
  expect(side.voids.at(-1)).toEqual({ id: side.posts.at(-1).id, body: {} });
  await expect(page.locator('#crypto-wallet-dialog')).not.toContainText('\u2014');
});

test('withdrawal: after a payout the balance keeps its last value while the wallet answers «обновляет баланс», then updates', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const side = await payoutSide(page);
  // Before the first answer the balance is unknown, never zero, and the form does not take it for zero.
  side.walletDown = 1000;
  await login(page); await openWithdraw(page);
  const balance = page.locator('#crypto-wallet-balance'), message = page.locator('#crypto-wallet-message');
  await expect(balance).toHaveText('…');
  await expect(page.locator('#cashier-payout-limits li').nth(2)).toHaveText('Доступно на балансене загрузился');
  await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS); await page.locator('#cashier-payout-amount').fill('25');
  await page.locator('#cashier-next').click();
  await expect(message).toHaveText('Баланс ещё не загрузился. Попробуй через несколько секунд.');
  side.walletDown = 0; await page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
  await expect(balance).toHaveText('125,40');
  // Every value the card shows from now on is recorded: none may be zero.
  await page.evaluate(() => {
    const seen: string[] = (window as any).seenBalances = [];
    const node = document.querySelector('#crypto-wallet-balance')!;
    new MutationObserver(() => seen.push(node.textContent ?? '')).observe(node, { childList: true, characterData: true, subtree: true });
  });
  side.walletDown = 2;
  await page.locator('#cashier-next').click(); await page.locator('#cashier-confirm').click();
  await expect(message).toHaveText('Заявка на вывод принята. Статус виден ниже и в истории.');
  // The wallet is asked again on its own until it answers.
  await expect(balance).toHaveText('100,40', { timeout: 8000 });
  await expect(page.locator('#crypto-wallet-reserved')).toHaveText('25,00 USD');
  expect(await page.evaluate(() => (window as any).seenBalances)).not.toContain('0,00');
  expect(side.walletDown).toBe(0);
});

test('withdrawal in English: server refusals with amounts are translated, «1,000» is a thousand and «1,5» is not an amount', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const side = await payoutSide(page);
  side.balance = 2000000000n; Object.assign(side.networks[0], { maxUnits: '5000000000', dailyUnits: '9000000000', leftUnits: '9000000000' });
  await login(page); await english(page); await openWithdraw(page);
  const message = page.locator('#crypto-wallet-message'), amount = page.locator('#cashier-payout-amount');
  await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS);
  await amount.fill('1,000'); await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-title')).toHaveText('Check your request');
  await expect(page.locator('#cashier-withdraw-body .cashier-confirm dd').nth(3)).toHaveText('1,000.00 USD');
  // The server writes its amounts as the Russian cashier does; the English cashier shows them its own way.
  side.post = 'refuse'; side.refusal = 'Превышен суточный лимит вывода в этой сети. Сейчас можно вывести до 1\u00a0234,56 USD.';
  await page.locator('#cashier-confirm').click();
  await expect(message).toHaveText('The daily withdrawal limit on this network is exceeded. You can withdraw up to 1,234.56 USD now.');
  side.post = 'refuse'; side.refusal = 'Эта заявка отменена, вывода по ней не будет. Создай новую заявку.';
  await page.locator('#cashier-confirm').click();
  await expect(message).toHaveText('This request is cancelled, there will be no withdrawal for it. Create a new request.');
  expect(side.posts.map(post => post.amountUnits)).toEqual(['1000000000', '1000000000']);
  await page.locator('#cashier-back').click();
  for (const typed of ['1,5', '1,00', '12,34.5']) {
    await amount.fill(typed); await page.locator('#cashier-next').click();
    await expect(message).toHaveText('Enter the withdrawal amount in dollars, for example 25.50.');
  }
  await amount.fill('25.50'); await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-withdraw-body .cashier-confirm dd').nth(3)).toHaveText('25.50 USD');
  await expect(page.locator('#cashier-card .cashier-card-value')).toHaveText('2,000.00USD');
});

test('withdrawal at 390px: the close button scrolls away with the title instead of covering the form', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await payoutSide(page);
  await login(page); await openWithdraw(page);
  const close = page.locator('#crypto-wallet-close');
  const covers = () => page.evaluate(() => {
    const button = document.querySelector('#crypto-wallet-close')!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>('#cashier-withdraw-body input, #cashier-withdraw-body button, #cashier-withdraw-body li, #cashier-withdraw-body p')]
      .filter(el => { const box = el.getBoundingClientRect(); return box.width && box.left < button.right && box.right > button.left && box.top < button.bottom && box.bottom > button.top; })
      .map(el => el.id || el.textContent!.slice(0, 30));
  });
  for (const target of ['#cashier-payout-address', '#cashier-payout-amount', '#cashier-payout-limits']) {
    await page.locator(target).evaluate(el => el.scrollIntoView({ block: 'start' }));
    expect(await covers(), target).toEqual([]);
  }
  // Back at the top it is where it was, beside the title.
  await page.locator('.cashier-shell').evaluate(el => el.scrollTo(0, 0));
  await expect(close).toBeInViewport();
  const [button, title] = await Promise.all([close.boundingBox(), page.locator('#crypto-wallet-title').boundingBox()]);
  expect(button!.y).toBeLessThan(title!.y + title!.height);
});

test('payouts closed: the withdraw tab says why and started payouts stay listed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: wallet() }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: { enabled: false, minDepositUnits: '1000000', pooledUnits: '0', networks: [], searches: [], deposits: [] } }));
  await page.route('**/api/crypto-wallet/chain/payouts', route => route.fulfill({ json: { enabled: false, networks: [],
    payouts: [payoutView(crypto.randomUUID(), { state: 'sending', text: 'Отправляем перевод.' })] } }));
  await login(page);
  await page.locator('#crypto-wallet-dialog .cashier-nav [data-tab="withdraw"]').click();
  await expect(page.locator('#cashier-title')).toHaveText('Вывод недоступен');
  await expect(page.locator('#cashier-withdraw-body')).toContainText('Сейчас ни одна сеть не принимает заявки на вывод для твоего аккаунта. Деньги остаются на балансе клуба.');
  await expect(page.locator('#cashier-withdraw-body')).toContainText('Начатые выводы ниже продолжаются.');
  await expect(page.locator('#cashier-payout-list .cashier-pill')).toHaveText('Отправляется');
  await expect(page.locator('#cashier-payout-list .cashier-payout').getByRole('button')).toHaveCount(0);
  await expect(page.locator('#cashier-footer')).toBeHidden();
});

test('large balances keep all digits, USD and the card number inside the card at each width', async ({ page }, testInfo) => {
  const side = await payoutSide(page);
  side.balance = 999999999999999999999999999123456n;
  await login(page);
  for (const locale of ['ru', 'en']) {
    if (locale === 'en') await english(page);
    const exact = Array(9).fill('999').join(locale === 'ru' ? '\u00a0' : ',') + (locale === 'ru' ? ',' : '.') + '123456';
    await expect(page.locator('#crypto-wallet-balance')).toHaveText(exact);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.evaluate(() => document.fonts.ready);
      await page.locator('#cashier-card').screenshot({ path: testInfo.outputPath(`card-${locale}-${width}.png`) });
      const issues = await page.locator('#cashier-card').evaluate(node => {
        const card = node.getBoundingClientRect();
        const problems = [];
        for (const selector of ['#cashier-card-mark', '#crypto-wallet-balance', '.cashier-card-value span']) {
          const field = node.querySelector<HTMLElement>(selector)!;
          const box = field.getBoundingClientRect();
          if (!box.width || box.left < card.left || box.right > card.right || box.top < card.top || box.bottom > card.bottom
            || field.scrollWidth > field.clientWidth + 1 || field.scrollHeight > field.clientHeight + 1) problems.push({ selector, size: [field.clientWidth, field.clientHeight], content: [field.scrollWidth, field.scrollHeight] });
        }
        if (node.querySelector('#cashier-card-mark')!.getBoundingClientRect().bottom > node.querySelector('#crypto-wallet-balance')!.getBoundingClientRect().top) problems.push('overlap');
        return problems;
      });
      expect.soft(issues, locale + ' at ' + width).toEqual([]);
    }
  }
});

test('untranslated cashier messages in English keep the payout state and give a safe error', async ({ page }) => {
  const side = await payoutSide(page);
  side.payouts.push(payoutView(crypto.randomUUID(), { state: 'approval', text: 'Вывод ждёт дополнительной проверки на стороне сети.' }));
  await login(page); await english(page); await openWithdraw(page);
  const list = page.locator('#cashier-payout-list');
  await expect(page.locator('#cashier-withdraw-body')).toContainText('An administrator reviews every withdrawal request.');
  await expect.soft(list).toContainText('The withdrawal is waiting for an administrator check.', { timeout: 2500 });
  await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS);
  await page.locator('#cashier-payout-amount').fill('25');
  await page.locator('#cashier-next').click();
  side.post = 'refuse'; side.refusal = 'Проверь статус. Вывод в незнакомой сети приостановлен.';
  await page.locator('#cashier-confirm').click();
  await expect(page.locator('#crypto-wallet-message')).toHaveText('Check the operation status in your history before trying again.');
  expect(side.posts.length).toBe(1);
});

test('untranslated deposit search errors stay in English', async ({ page }) => {
  await payoutSide(page);
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: chainSnapshot({ searches: [], deposits: [] }) }));
  await page.route('**/api/crypto-wallet/chain/search', route => route.fulfill({ status: 503, json: { error: 'Поиск в незнакомой сети недоступен.' } }));
  await login(page); await english(page);
  await page.locator('#cashier-next').click();
  await expect(page.locator('#crypto-wallet-message')).toHaveText('The search could not be confirmed. Check the deposit status in your history.');
});

for (const width of [1440, 390]) test(`a rest too small to withdraw at ${width}px: the form says it and how to get all of it, in Russian and English`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const side = await payoutSide(page); side.balance = 520000000n;
  side.networks = [{ ...side.networks[0], minUnits: '50000000', leftUnits: '500000000', dailyWithdrawals: 1, withdrawalsLeft: 1 } as any];
  await login(page); await openWithdraw(page);
  const amount = page.locator('#cashier-payout-amount'), rest = page.locator('#cashier-payout-rest');
  const reload = () => page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
  await expect(rest).toBeHidden();
  await page.locator('#cashier-payout-all').click();
  await expect(amount).toHaveValue('500,00');
  await expect(rest).toHaveText('После вывода на балансе останется 20,00 USD, это меньше минимума для вывода 50,00 USD. Чтобы забрать всё, выведи сейчас 470,00 USD, а остальное следующим выводом.');
  await expect(rest).toBeInViewport({ ratio: 1 });
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`rest-${width}.png`) });
  // The advised amount leaves exactly the minimum, and no more words.
  await amount.fill('470'); await expect(rest).toBeHidden();
  await amount.fill('470,01'); await expect(rest).toBeVisible();
  // A wrong amount has its own message.
  await amount.fill('501'); await expect(rest).toBeHidden();
  // The balance changed while the amount stays.
  await amount.fill('100'); await expect(rest).toBeHidden();
  side.balance = 120000000n; await reload();
  await expect(rest).toHaveText('После вывода на балансе останется 20,00 USD, это меньше минимума для вывода 50,00 USD. Чтобы забрать всё, выведи сразу 120,00 USD.');
  await expect(amount).toHaveValue('100');
  // It is advice: the request goes on as typed.
  await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS);
  await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-confirm-address')).toBeVisible();
  await english(page); await openWithdraw(page);
  await amount.fill('100');
  await expect(rest).toHaveText('This withdrawal leaves 20.00 USD on your balance, less than the minimum withdrawal of 50.00 USD. To get all of it, withdraw 120.00 USD at once.');
  side.balance = 520000000n; await reload(); await amount.fill('500');
  await expect(rest).toHaveText('This withdrawal leaves 20.00 USD on your balance, less than the minimum withdrawal of 50.00 USD. To get all of it, withdraw 470.00 USD now and the rest with your next withdrawal.');
  // 70 left for today of a balance of 80: no amount takes all of it.
  side.balance = 80000000n; side.networks[0].leftUnits = '70000000'; await reload(); await amount.fill('70');
  await expect(rest).toHaveText('This withdrawal leaves 10.00 USD on your balance, less than the minimum withdrawal of 50.00 USD. You can withdraw the rest once your balance reaches 50.00 USD again.');
});

for (const width of [1440, 390]) test(`a big win comes in parts at ${width}px: the rule is on the deposit tab before any transfer and in the withdrawal form, with the limits of now`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const side = await payoutSide(page); side.balance = 5000000000n;
  // The second deposit network pays nothing out: its tab names the network that does. One withdrawal of 500 although the daily amount is 1 000.
  side.networks = [{ ...side.networks[0], minUnits: '50000000', dailyWithdrawals: 1, withdrawalsLeft: 1 } as any];
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: chainSnapshot({ searches: [], deposits: [] }) }));
  await login(page);
  const rule = /^Вывод в сети Base: один раз в 24 часа, сейчас от 50,00 до 500,00 USD\. Большую сумму получишь частями: например, 2\s000,00 USD это минимум 4 дня по 500,00 USD\.$/;
  const lines = page.locator('#cashier-address .cashier-bullets li').filter({ hasText: /частями|in parts/ }), note = page.locator('#cashier-payout-parts');
  await expect(lines).toHaveCount(1);
  await expect(lines).toHaveText(rule);
  await page.locator('#cashier-address').getByRole('button', { name: 'Arbitrum' }).click();
  await expect(lines).toHaveText(rule);
  await lines.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath(`parts-deposit-${width}.png`) });
  await openWithdraw(page);
  await expect(note).toHaveText(rule);
  await page.locator('#cashier-payout-all').click();
  await expect(page.locator('#cashier-payout-amount')).toHaveValue('400,00');
  await note.scrollIntoViewIfNeeded();
  await expect(note).toBeInViewport({ ratio: 1 });
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`parts-withdraw-${width}.png`) });
  // The limits changed while the form was open: the rule follows without losing what was typed.
  Object.assign(side.networks[0], { maxUnits: '95129999', dailyUnits: '1000000000', dailyWithdrawals: 2, withdrawalsLeft: 2 });
  await page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
  await expect(note).toHaveText('Вывод в сети Base: сейчас от 50,00 USD, до 190,25 USD за 24 часа. Большую сумму получишь частями: например, 761,00 USD это минимум 4 дня по 190,25 USD.');
  await expect(page.locator('#cashier-payout-amount')).toHaveValue('400,00');
  await english(page);
  await expect(lines).toHaveText('Withdrawals on Base: from 50.00 USD, up to 190.25 USD in 24 hours right now. A larger amount comes in parts: for example, 761.00 USD is at least 4 days of 190.25 USD each.');
  Object.assign(side.networks[0], { maxUnits: '500000000', dailyWithdrawals: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
  await expect(lines).toHaveText('Withdrawals on Base: once every 24 hours, from 50.00 to 500.00 USD right now. A larger amount comes in parts: for example, 2,000.00 USD is at least 4 days of 500.00 USD each.');
  // No promise when the network cannot pay now or an older service does not tell the number of withdrawals.
  for (const change of [{ maxUnits: '4000000' }, { maxUnits: '500000000', dailyWithdrawals: undefined }]) {
    Object.assign(side.networks[0], change);
    await page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
    await expect(lines).toHaveCount(0);
    await openWithdraw(page);
    // An empty line has no box of its own but would leave a gap in the form: it has to be hidden itself.
    await expect(note).toHaveAttribute('hidden', '');
    await page.locator('.cashier-nav [data-tab="deposit"]').click();
    Object.assign(side.networks[0], { maxUnits: '500000000', dailyWithdrawals: 1 });
    await page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
    await expect(lines).toHaveCount(1);
  }
});

for (const width of [1440, 390]) test(`withdrawal slots at ${width}px refresh together with amounts while typing`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const side = await payoutSide(page);
  Object.assign(side.networks[0], { minUnits: '1000000', maxUnits: '100000000', dailyUnits: '200000000', leftUnits: '200000000', withdrawalsLeft: 1 });
  await login(page);
  await openWithdraw(page);
  const limits = page.locator('#cashier-payout-limits');
  const slots = limits.locator('li').filter({ hasText: 'Осталось выводов за 24 часа' }).locator('strong');
  await expect(slots).toHaveText('1');
  await page.locator('#cashier-payout-address').fill(PAYOUT_ADDRESS);
  await page.locator('#cashier-payout-all').click();
  await expect(limits).toContainText('до 100,00 USD');
  if (width === 390) await limits.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await expect(limits).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#cashier-next')).toBeInViewport();
  expect(await limits.evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length)).toBe(width === 390 ? 1 : 2);
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`limits-cashier-${width}.png`) });
  Object.assign(side.networks[0], { maxUnits: '95000000', dailyUnits: '190000000', leftUnits: '190000000', withdrawalsLeft: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
  await expect(limits).toContainText('до 95,00 USD');
  await page.locator('#cashier-payout-amount').fill('85');
  await expect(slots).toHaveText('1');
  await expect(limits).toContainText('190,00 из 190,00 USD');
  Object.assign(side.networks[0], { leftUnits: '0', withdrawalsLeft: 0 });
  await page.evaluate(() => window.dispatchEvent(new Event('royal-open-crypto-wallet')));
  await expect(slots).toHaveText('0');
  await page.locator('#cashier-next').click();
  await expect(page.locator('#crypto-wallet-message')).toContainText('максимальное количество выводов');
  expect(side.posts).toEqual([]);
  await english(page);
  await openWithdraw(page);
  await expect(limits).toContainText('Withdrawals left in 24 hours');
});

for (const width of [1440, 390]) test(`the first deposit at ${width}px: the page turns to the money of the cashier by itself, ${width === 390 ? 'also after the player left the cashier' : 'with its own words and history'}`, async ({ page, browser }) => {
  if (width === 1440) test.setTimeout(90000);
  await page.setViewportSize({ width, height: 900 });
  const changed = { status: 409, json: { error: 'Баланс для игр сменился. Обнови страницу. Ставка не принята.' } };
  // Numbers below zero: the hall of this server sends its own empty test balance, and the page must not take it for a newer one.
  const entry = (id: number, amount: number, balance: number, source: string) => ({ id, kind: 'deposit', amount, balance, createdAt: Date.now(), source, gameName: '' });
  let cash = false; const asked: string[] = [], lobby: string[] = [];
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => { if (payload.includes('balanceUnits')) lobby.push('wallet'); }));
  let room = ''; page.on('websocket', socket => { const path = new URL(socket.url()).pathname.split('/').filter(Boolean); if (path.length > 1) room = path.at(-1)!; });
  // The games' other requests follow the same rule; the answers of this test matter for the balance only.
  for (const [path, mine] of [['demo-wallet', false], ['cash-wallet', true]] as const) {
    await page.route(new RegExp(`/api/${path}(/(expansion|flight|mines|casino|flag-tote))?$`), route => {
      const url = new URL(route.request().url()).pathname; asked.push(url);
      if (cash !== mine) return route.fulfill(changed);
      if (!/-wallet$/.test(url)) return route.fulfill({ status: 503, json: { error: 'Попробуй позже.' } });
      return route.fulfill({ json: mine ? { balance: 14.9, entries: [entry(-1, 5, 14.9, 'cashier-return'), entry(-2, -15, 9.9, 'cashier'), entry(-3, 25, 25, 'cashier')] }
        : { balance: 5000, entries: [entry(900, 5000, 5000, 'nowpayments-sandbox')] } });
    });
  }
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: { ...wallet(cash ? '14900000' : '0'), ...(cash ? { gamesUnits: '14900000' } : {}) } }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: chainSnapshot({ deposits: [],
    searches: [{ network: 'base', startedAt: Date.now(), expiresAt: Date.now() + 86400000, found: false, active: !cash }] }) }));
  await login(page);
  const button = page.locator('#wallet-button'), dialog = page.locator('#wallet-dialog'), cashier = page.locator('#crypto-wallet-dialog');
  await expect(button).toHaveText(/5\s?000 USDT · игровой баланс/);
  await expect(cashier.locator('#cashier-test-balance')).toHaveText('Игровой баланс');
  // A game open since before the deposit, with labels of its own, and a message of a player beside it.
  const game = page.locator('#mini-game > .labels'), chat = page.locator('#mini-dialog > .chat-line');
  await page.evaluate(() => {
    document.querySelector('#mini-game')!.innerHTML = '<div class="labels"><p>Ставка, USDT</p><button title="Пополнить USDT">USDT · NILE</button></div>';
    document.querySelector('.mini-top .eyebrow')!.textContent = 'РОЯЛЬ / ИГРОВОЙ БАЛАНС';
    document.querySelector('#mini-dialog')!.insertAdjacentHTML('beforeend', '<p class="chat-line">Пополнил USDT</p>');
  });
  await expect(game).toHaveText('Ставка, USDTUSDT · NILE');
  // The transfer is on its way. The player waits in the cashier, or goes to the games; nothing else is pressed.
  await expect(page.locator('#cashier-address-text')).toHaveText(ADDRESS);
  if (width === 390) { await page.locator('#crypto-wallet-close').click(); await expect(cashier).toBeHidden(); }
  cash = true;
  await expect(button).toHaveText('◈ 14,9 USD · баланс', { timeout: 20000 });
  await expect(page.locator('#toast')).toHaveText('Деньги из кассы уже в играх. Теперь ставки идут на них.');
  // The labels of the open game follow the money, also the ones it draws later; the words of the players stay.
  await expect(game).toHaveText('Ставка, USDUSD'); await expect(game.locator('button')).toHaveAttribute('title', 'Пополнить USD');
  await expect(page.locator('.mini-top .eyebrow')).toHaveText('РОЯЛЬ / БАЛАНС'); await expect(chat).toHaveText('Пополнил USDT');
  await page.evaluate(() => {
    const game = document.querySelector('#mini-game > .labels')!, button = game.querySelector('button')!;
    (game.querySelector('p')!.firstChild as Text).data = 'Недостаточно USDT (Nile) для ставки.';
    button.title = 'Баланс USDT'; button.textContent = '5 USDT'; game.insertAdjacentHTML('beforeend', '<dialog aria-label="Правила, USDT"><b>до 100 USDT</b></dialog>');
  });
  await expect(game.locator('p')).toHaveText('Недостаточно USD для ставки.'); await expect(game.locator('button')).toHaveText('5 USD');
  await expect(game.locator('button')).toHaveAttribute('title', 'Баланс USD');
  await expect(game.locator('dialog')).toHaveAttribute('aria-label', 'Правила, USD'); await expect(game.locator('b')).toHaveText('до 100 USD');
  // Some games draw in an inner page, filled when it has loaded and changed later.
  await page.evaluate(() => {
    const frame = document.createElement('iframe'); frame.src = 'about:blank';
    frame.addEventListener('load', () => { frame.contentDocument!.body.innerHTML = '<p>Возврат, USDT</p><i title="От 0,10 USDT">0</i>'; });
    document.querySelector('#mini-game > .labels')!.append(frame);
  });
  const inside = page.frameLocator('#mini-game > .labels > iframe');
  await expect(inside.locator('p')).toHaveText('Возврат, USD'); await expect(inside.locator('i')).toHaveAttribute('title', 'От 0,10 USD');
  await inside.locator('i').evaluate(node => { node.textContent = '0,06 USDT'; node.title = 'Цветок 1: 0,06 USDT'; });
  await expect(inside.locator('i')).toHaveText('0,06 USD'); await expect(inside.locator('i')).toHaveAttribute('title', 'Цветок 1: 0,06 USD');
  await expect(page.locator('#crypto-wallet-button')).toHaveText('Касса');
  if (width === 390) { await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click(); }
  await expect(page.locator('#crypto-wallet-balance')).toHaveText('14,90');
  // The side list of the cashier, where this link is, belongs to wide screens.
  if (width === 1440) await cashier.getByRole('button', { name: 'Ставки и выигрыши' }).click();
  else { await page.locator('#crypto-wallet-close').click(); await revealHeaderItem(page, '#wallet-button'); await button.click(); }
  await expect(dialog).toBeVisible(); await expect(cashier).toBeHidden();
  await expect(dialog.locator('#wallet-title')).toHaveText('Баланс');
  await expect(dialog).toContainText('Это твои деньги из кассы.'); await expect(dialog).not.toContainText('Вывести его нельзя');
  // Test top-ups and promo codes belong to the other balance.
  await expect(dialog.locator('#nowpayments-sandbox')).toBeHidden(); await expect(dialog.locator('.promo-field')).toBeHidden();
  await expect(dialog.locator('#wallet-history li > span')).toHaveText(['Возврат вывода', 'Вывод через кассу', 'Пополнение через кассу']);
  await page.screenshot({ path: `artifacts/cashier/cash-games-${width}.png` });
  await dialog.getByRole('button', { name: 'Открыть кассу' }).click();
  await expect(cashier).toBeVisible(); await expect(dialog).toBeHidden();
  // No game was opened: the clients of the games, which ask the server all the time, are not loaded yet.
  expect(asked.filter(url => /flight|casino/.test(url))).toEqual([]);
  if (width === 1440) {
    // In the club the hall sends the test balance to everyone who enters. It is neither shown instead of the money of the cashier nor offered for a match.
    await page.locator('#crypto-wallet-close').click(); await page.locator('.entry-mode-switcher [data-view-mode="club"]').click();
    const closed = 'С деньгами кассы это пока недоступно: на них открыты только игры казино.';
    await expect(page.locator('#pvp-button')).toBeAttached({ timeout: 30000 });
    await expect.poll(() => lobby.length, { timeout: 20000 }).toBeGreaterThan(0);
    await expect(button).toHaveText(/14,9/);
    await expect(page.locator('#pvp-dialog [data-balance]')).toHaveText(closed);
    // An invitation can only be declined, and the menu of a table names no stakes.
    const other = await browser.newContext(), base = process.env.TEST_BASE_URL || 'http://127.0.0.1:2567';
    const entered = await other.request.post(base + '/api/auth/login', { data: { email: `cashier-guest-${crypto.randomUUID()}@example.test`, password: 'Cashier-test-password-42!' } });
    await other.request.post(base + '/api/auth/character', { data: { skin: 0 } });
    const guest = await new Client(base, { headers: { Cookie: entered.headers()['set-cookie']!.split(';')[0]! } }).joinById(room);
    try {
      let target = '';
      guest.onMessage('*', (type: unknown, value: PvpSnapshot) => { if (type === 'pvp') target = value.people.find(p => p.sessionId !== guest.sessionId && p.available)?.accountId ?? target; });
      await expect.poll(() => target, { timeout: 20000 }).not.toBe('');
      guest.send('pvp', { id: crypto.randomUUID(), action: 'invite', gameId: 'tsu-e-fa', targetId: target, walletScope: VIRTUAL_PVP_SCOPE });
      const invitation = page.locator('#pvp-incoming');
      await expect(invitation).toContainText(closed); await expect(invitation.locator('[data-accept], [data-wallet]')).toHaveCount(0);
      await invitation.locator('[data-decline]').click(); await expect(invitation).toBeHidden();
      await expect(button).toHaveText(/14,9/);
    } finally { await guest.leave(); await other.close(); }
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-floor-target="tables"]')!.click());
    await expect.poll(() => page.evaluate(() => (window as any).royalDemo.getState().hall), { timeout: 30000 }).toBe('tables');
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-activity="chess"]')!.click());
    await expect(page.locator('#table-actions')).toContainText(closed, { timeout: 20000 });
    await expect(page.locator('#table-actions').locator('[data-player-stake], [data-own], [data-top-up]')).toHaveCount(0);
  }
  // The next visit asks for the right balance at once.
  asked.length = 0;
  await english(page);
  await expect(button).toHaveText('◈ 14.9 USD · balance');
  expect(asked.filter(url => url.startsWith('/api/demo-wallet'))).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event('royal-open-wallet')));
  await expect(dialog).toContainText('This is your money from the cashier.');
  await expect(dialog.locator('#wallet-history li > span')).toHaveText(['Withdrawal returned', 'Cashier withdrawal', 'Cashier top-up']);
  await expect(dialog).not.toContainText(/[А-Яа-яЁё]/);
});

const TRON_OWN = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8', TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', TRON_PAYOUT = 'TN3W4H6rK2ce4vX9YnFQHwKENnHjoxb3m9';
test('TRON: the T address with its QR and copy button, a withdrawal to a T address, and a clear refusal of an address of another network', async ({ page, context }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const side = await payoutSide(page), state = { searches: [] as any[], deposits: [] as any[] };
  side.networks.push({ id: 'tron', name: 'TRON', tokens: ['USDT'], minUnits: '5000000', maxUnits: '500000000', dailyUnits: '1000000000', leftUnits: '400000000' });
  const snapshot = chainSnapshot(state);
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: { ...snapshot, networks: [...snapshot.networks,
    { id: 'tron', name: 'TRON', paused: false, lookbackMinutes: 60, address: TRON_OWN, tokens: [{ symbol: 'USDT', contract: TRON_USDT }] }] } }));
  await login(page);
  const panel = page.locator('#cashier-address');
  await panel.getByRole('button', { name: 'TRON', exact: true }).click();
  await expect(page.locator('#cashier-address-text')).toHaveText(TRON_OWN);
  await expect(panel).toContainText('ТВОЙ АДРЕС В СЕТИ TRON'); await expect(panel).toContainText('контракт TR7NHq…Lj6t');
  await expect(panel.locator('.cashier-qr img')).toHaveAttribute('src', /^data:image\/svg\+xml/);
  await panel.getByRole('button', { name: 'Копировать адрес' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(TRON_OWN);
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('tron-deposit-390.png') });

  await openWithdraw(page);
  const form = page.locator('#cashier-withdraw-body'), address = page.locator('#cashier-payout-address'), message = page.locator('#crypto-wallet-message');
  await expect(address).toHaveAttribute('placeholder', '0x…');
  await form.locator('[data-payout-pick="network"]').getByRole('button', { name: 'TRON', exact: true }).click();
  await expect(address).toHaveAttribute('placeholder', 'T…');
  await address.fill(PAYOUT_ADDRESS); await page.locator('#cashier-payout-amount').fill('25,5'); await page.locator('#cashier-next').click();
  await expect(message).toHaveText('Адрес в сети TRON начинается с T и содержит 34 символа. Скопируй его из своего кошелька.');
  await page.screenshot({ path: testInfo.outputPath('tron-withdraw-390.png') });
  await address.fill(TRON_PAYOUT); await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-title')).toHaveText('Проверь заявку'); await expect(page.locator('#cashier-confirm-address')).toHaveAttribute('title', TRON_PAYOUT);
  await page.locator('#cashier-confirm').click();
  await expect(message).toHaveText('Заявка на вывод принята. Статус виден ниже и в истории.');
  expect(side.posts).toHaveLength(1); expect(side.posts[0]).toMatchObject({ address: TRON_PAYOUT, network: 'tron', token: 'USDT', amountUnits: '25500000' });
  // The T address does not pass for another network either.
  await form.locator('[data-payout-pick="network"]').getByRole('button', { name: 'Base', exact: true }).click();
  await address.fill(TRON_PAYOUT); await page.locator('#cashier-payout-amount').fill('25,5'); await page.locator('#cashier-next').click();
  await expect(message).toHaveText('Адрес должен начинаться с 0x и содержать 40 символов 0-9 и a-f.');
  expect(side.posts).toHaveLength(1);
});
