import { test, expect } from '@playwright/test';
import {dropOnce, openPlinko, testPassword} from './plinko-host';

test.use({ serviceWorkers: 'block' });

test('Plinko keeps its complete game traffic on the Royal origin', async ({ page, context, baseURL }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const ownHost = new URL(baseURL!).host;
  const externalAttempts: string[] = [];
  const networkPaths = new Set<string>();
  const failedRequests: { path: string; reason: string | null }[] = [];
  const browserErrors: string[] = [];
  page.on('pageerror', error => browserErrors.push(error.message));
  page.on('requestfailed', request => failedRequests.push({ path: new URL(request.url()).pathname, reason: request.failure()?.errorText ?? null }));
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.host !== ownHost) {
      externalAttempts.push(`${url.protocol}//${url.host}`);
      await route.abort('blockedbyclient');
    } else {
      networkPaths.add(url.pathname);
      await route.continue();
    }
  });
  page.on('websocket', socket => {
    const url = new URL(socket.url());
    if (url.host !== ownHost) externalAttempts.push(`${url.protocol}//${url.host}`);
    else networkPaths.add(url.pathname);
  });

  const initial=await openPlinko(page);
  await dropOnce(page,initial);
  expect(networkPaths.has('/api/demo-wallet/operations')).toBe(true);
  const browserStorage = await page.evaluate(() => ({
    cookies: document.cookie,
    values: [...Object.values(localStorage), ...Object.values(sessionStorage)],
  }));
  expect(browserStorage.cookies).not.toContain('royal_session');
  expect(JSON.stringify(browserStorage.values)).not.toContain(testPassword);
  expect(JSON.stringify(browserStorage.values)).not.toMatch(/mineCells|mine_cells|serverSeed|CODEX_SALE_API_KEY/);
  expect(externalAttempts).toEqual([]);
  expect(browserErrors).toEqual([]);
});
