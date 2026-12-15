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
  await page.locator('#entry-adult-yes').click();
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

for (const width of [1440,390]) test(`cash winnings and locked spin bonus are separate at ${width}px`, async ({page}) => {
  await page.setViewportSize({width,height:844});
  const base = {...wallet('60000000'),gamesEnabled:true};
  let status = 'active';
  const credit = {packageId:'bd2bd510-5369-4ad4-b15e-f0ce63d99c67',amountUnits:'75000000',createdAt:Date.now()};
  await page.route('**/api/crypto-wallet', route => route.fulfill({ json: status==='credited'
    ? {...base,balanceUnits:'135000000',promoCredits:[credit]}
    : status==='waiting' ? {...base,balanceUnits:'999980000000',promoPendingUnits:'75000000'} : {
    ...base,promoWager:{policy:'promo-spins-x3-v1',winUnits:'75000000',lockedUnits:'76000000',
      targetUnits:'225000000',wageredUnits:'100000000',queued:1},
  }}));
  await page.route('**/api/crypto-wallet/trybit',route=>route.fulfill({json:{enabled:false,operations:[]}}));
  await login(page);
  const card = page.locator('#cashier-promo');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Бонус за фриспины ×3');
  await expect(page.locator('#crypto-wallet-balance')).toHaveText('60,00');
  await expect(page.locator('#crypto-wallet-reserved')).toHaveText('0,00 USDT');
  await expect(page.locator('#cashier-promo-active')).toHaveText('75 USDT');
  await expect(page.locator('#cashier-promo-locked')).toHaveText('76 USDT');
  await expect(page.locator('#cashier-promo-progress')).toHaveText('100 / 225 USDT');
  await expect(page.locator('#cashier-promo-left')).toHaveText('125 USDT');
  await expect(page.locator('#cashier-promo-queue b')).toHaveText('1');
  expect(await card.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await page.locator('#crypto-wallet-close').click();
  status = 'waiting';
  await revealHeaderItem(page, '#crypto-wallet-button');
  await page.locator('#crypto-wallet-button').click();
  const waiting = page.locator('#cashier-promo-pending');
  await expect(waiting).toBeVisible();
  await expect(waiting).toContainText('Отыгрыш выполнен');
  await expect(waiting).toContainText('75 USDT');
  expect(await waiting.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await page.locator('#crypto-wallet-close').click();
  status = 'credited';
  await revealHeaderItem(page, '#crypto-wallet-button');
  await page.locator('#crypto-wallet-button').click();
  await expect(page.locator('#crypto-wallet-balance')).toHaveText('135,00');
  await expect(card).toBeHidden();
  await expect(page.locator('#cashier-promo-left')).toBeEmpty();
  await expect(waiting).toBeHidden();
  await page.locator('.cashier-nav [data-tab="history"]').click();
  const bonus=page.locator('.cashier-row').filter({hasText:'Бонус за фриспины'});
  await expect(bonus).toHaveCount(1);
  await expect(bonus).toContainText('+75,00');
  await expect(bonus).toContainText('#bd2bd510');
  await expect(bonus).toContainText('Зачислено');
  expect(await bonus.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await page.locator('[data-filter="deposit"]').click();
  await expect(bonus).toHaveCount(0);
});
