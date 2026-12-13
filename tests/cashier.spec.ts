import { revealHeaderItem } from './entry-mode';
import { test, expect, type Page } from '@playwright/test';

const wallet = (balanceUnits = '125400000') => ({ state: 'enabled', provider: 'nowpayments', asset: 'USDT', scale: 6, balanceUnits, reservedUnits: '0',
  cryptoDepositsEnabled: false, withdrawalsEnabled: false, gamesEnabled: false, ready: false, maxStakeUnits: { 'royal-coins': '0', 'royal-roulette': '0' }, operations: [], rounds: [] });
const PAY_URL = 'https://pay.trybit.com/invoice/fixture42';

async function login(page: Page) {
  await page.goto('/');
  await page.getByLabel('Почта', { exact: true }).fill(`cashier-${crypto.randomUUID()}@example.test`);
  await page.getByLabel('Пароль', { exact: true }).fill('Cashier-test-password-42!');
  await page.getByRole('button', { name: 'Войти и открыть игры', exact: true }).click();
  await expect(page.locator('#crypto-wallet-button')).toBeAttached({ timeout: 20000 });
  await revealHeaderItem(page, '#crypto-wallet-button'); await page.locator('#crypto-wallet-button').click();
  await expect(page.locator('#crypto-wallet-dialog')).toBeVisible();
}
/** Removed providers must not be offered or even asked for. */
async function forbidRemoved(page: Page) {
  const removed: string[] = [];
  await page.route(/\/api\/crypto-wallet\/(stars|currencies|deposits|display-rate)/, route => { removed.push(route.request().url()); return route.fulfill({ status: 410, json: {} }); });
  return removed;
}

test('payments off: the cashier says so, offers the test balance and no removed provider', async ({ page }) => {
  const removed = await forbidRemoved(page);
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: { state: 'disabled' } }));
  await page.route('**/api/crypto-wallet/trybit', route => route.fulfill({ json: { enabled: false, operations: [] } }));
  await login(page);
  const dialog = page.locator('#crypto-wallet-dialog');
  await expect(page.locator('#cashier-title')).toHaveText('Платежи ещё не подключены');
  await expect(dialog.getByRole('button', { name: 'Открыть тестовый баланс' })).toBeVisible();
  await expect(dialog.locator('.cashier-nav [data-tab="withdraw"]')).toBeHidden();
  await expect(dialog).not.toContainText(/NOWPayments|Telegram|Stars/);
  expect(removed).toEqual([]);
});

for (const width of [1440, 390]) test(`Trybit top-up at ${width}px: steps, a lost answer reuses the same invoice, partial payment and history`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const removed = await forbidRemoved(page);
  const orders: any[] = [{ id: crypto.randomUUID(), amountUnits: '30000000', receivedUnits: '0', status: 'canceled', test: false, payUrl: '',
    createdAt: Date.now() - 4 * 86400000, expiresAt: Date.now() - 4 * 86400000 + 3600000 }];
  let posts = 0, firstId = '';
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: wallet() }));
  await page.route('**/api/crypto-wallet/trybit', async route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { enabled: true, minUnits: '1000000', maxUnits: '10000000000', operations: orders } });
    const body = route.request().postDataJSON(); posts++;
    if (!firstId) firstId = body.id;
    expect(body).toEqual({ id: firstId, amountUnits: '20000000' });
    if (!orders.some(order => order.id === body.id)) orders.unshift({ id: body.id, amountUnits: body.amountUnits, receivedUnits: '0', status: 'created', test: false,
      payUrl: PAY_URL, createdAt: Date.now(), expiresAt: Date.now() + 3600000 });
    if (posts === 1) return route.abort('failed');
    return route.fulfill({ json: orders[0] });
  });
  await login(page);
  await expect(page.locator('#crypto-wallet-balance')).toHaveText('125,40');
  await expect(page.locator('#cashier-title')).toHaveText('Сколько пополнить?');
  await page.locator('#cashier-amount-input').fill('0,5');
  await page.locator('#cashier-next').click();
  await expect(page.locator('#crypto-wallet-message')).toContainText('Укажи сумму от');
  await page.locator('#cashier-amount-input').fill('20');
  await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-title')).toHaveText('Как оплатить?');
  await expect(page.locator('#cashier-method')).not.toContainText(/Telegram|Stars|NOWPayments/);
  await page.locator('#cashier-next').click();
  // The first answer is lost: the saved request is offered again with the same id.
  await expect(page.locator('#cashier-next-text')).toHaveText('Проверить платёж');
  await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-title')).toHaveText('Оплати счёт в Trybit');
  expect(posts).toBe(2);
  await expect(page.locator('.cashier-receipt-sum')).toHaveText('20,00 USD');
  await expect(page.locator('#cashier-pay-link')).toHaveAttribute('href', PAY_URL);
  await expect(page.locator('#cashier-pay-link')).toHaveAttribute('target', '_blank');
  await expect(page.locator('.cashier-timer')).toContainText(/5\d:\d\d/);
  await page.screenshot({ path: `artifacts/cashier/invoice-${width}.png` });
  orders[0] = { ...orders[0], status: 'partial', receivedUnits: '12400000' };
  await page.locator('#cashier-check').click();
  await expect(page.locator('#cashier-title')).toHaveText('Счёт оплачен частично');
  await expect(page.locator('.cashier-progress-text')).toContainText('7,60 USD');
  await expect(page.locator('#cashier-pay-link-text')).toHaveText('Доплатить в Trybit');
  await page.screenshot({ path: `artifacts/cashier/partial-${width}.png` });
  await page.locator('#cashier-to-history').click();
  await expect(page.locator('#cashier-title')).toHaveText('Операции');
  const rows = page.locator('.cashier-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('+12,40');
  await expect(rows.first()).toContainText('Оплачен частично');
  await expect(rows.first().getByRole('link', { name: 'Оплатить в Trybit' })).toHaveAttribute('href', PAY_URL);
  await expect(rows.nth(1)).toContainText('Счёт истёк');
  await page.screenshot({ path: `artifacts/cashier/history-${width}.png` });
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
  await page.route('**/api/crypto-wallet/trybit', route => route.fulfill({ json: { enabled: false, operations: [] } }));
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: chainSnapshot(state) }));
  await page.route('**/api/crypto-wallet/chain/search', route => {
    const body = route.request().postDataJSON(); posts.push(body);
    if (!state.searches.length) state.searches.push({ network: body.network, startedAt: Date.now(), expiresAt: Date.now() + 86400000, found: false, active: true });
    return route.fulfill({ json: state.searches[0] });
  });
  await login(page);
  // Trybit is closed for this account, so the address is the only method: no switch, no steps.
  await expect(page.locator('#cashier-title')).toHaveText('Адрес для пополнения');
  await expect(page.locator('#cashier-switch')).toBeHidden();
  await expect(page.locator('#cashier-steps')).toBeHidden();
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

test('both methods open: the switch keeps each method in its place', async ({ page }) => {
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: wallet() }));
  // Trybit answers late: the address must not appear first and then jump to the amount step.
  await page.route('**/api/crypto-wallet/trybit', async route => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    return route.fulfill({ json: { enabled: true, minUnits: '1000000', maxUnits: '10000000000', operations: [] } }).catch(() => {});
  });
  await page.route('**/api/crypto-wallet/chain', route => route.fulfill({ json: chainSnapshot({ searches: [], deposits: [] }) }));
  const chainLoaded = page.waitForResponse(response => response.url().endsWith('/api/crypto-wallet/chain'));
  await login(page);
  await chainLoaded; await page.waitForTimeout(200);
  // An instant check: a waiting assertion would pass once the late Trybit answer arrives.
  expect(await page.locator('#cashier-address').isHidden()).toBe(true);
  const trybitButton = page.locator('#cashier-switch [data-method="trybit"]'), chainButton = page.locator('#cashier-switch [data-method="chain"]');
  await expect(trybitButton).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#cashier-title')).toHaveText('Сколько пополнить?');
  await page.locator('#cashier-amount-input').fill('20');
  await page.locator('#cashier-next').click();
  await expect(page.locator('#cashier-title')).toHaveText('Как оплатить?');
  await chainButton.click();
  await expect(page.locator('#cashier-title')).toHaveText('Адрес для пополнения');
  await expect(page.locator('#cashier-steps')).toBeHidden();
  await page.screenshot({ path: 'artifacts/cashier/switch-1440.png' });
  await trybitButton.click();
  await expect(page.locator('#cashier-title')).toHaveText('Как оплатить?');
});

test('a search that ended without a transfer says so and a press starts a new one', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const now = Date.now(), state = { searches: [{ network: 'base', startedAt: now - 25 * 3600000, expiresAt: now - 3600000, found: false, active: false }], deposits: [] as any[] };
  const posts: unknown[] = [];
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: wallet('0') }));
  await page.route('**/api/crypto-wallet/trybit', route => route.fulfill({ json: { enabled: false, operations: [] } }));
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
  await page.route('**/api/crypto-wallet/trybit', route => route.fulfill({ json: { enabled: false, operations: [] } }));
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
