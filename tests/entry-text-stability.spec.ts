import { test, expect, type Page } from '@playwright/test';
import { selectEntryMode } from './entry-mode';

/**
 * Text on the entry screens must not move or change its face when the game
 * stylesheet arrives after sign-in, or when the form reacts to input.
 * Auth is mocked so these checks need only the web server.
 */

type Layout = Record<string, string>;

/** Position, size and face of every visible text run and control on the entry page. */
function textLayout(page: Page, relativeNotices = false): Promise<Layout> {
  return page.evaluate(relativeNotices => {
    const out: Record<string, string> = {};
    const app = document.querySelector('#app')!;
    const walker = document.createTreeWalker(app, NodeFilter.SHOW_TEXT);
    const seen = new Map<string, number>();
    // Document coordinates: a click may scroll the phone page, which is not a text shift.
    const box = (r: DOMRect) => (r.width || r.height ? [r.x + scrollX, r.y + scrollY, r.width, r.height] : [0, 0, 0, 0]).map(Math.round).join(' ');
    const key = (label: string) => { const n = (seen.get(label) ?? 0) + 1; seen.set(label, n); return n > 1 ? `${label} #${n}` : label; };
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent!.trim();
      const parent = node.parentElement!;
      if (!text || parent.closest('.language-caption, svg')) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      // An error expands the phone card. Its footer must keep its spacing, size and typography.
      if (relativeNotices && parent.closest('.site-notices')) {
        r.y -= app.querySelector('.entry-card')!.getBoundingClientRect().bottom + scrollY;
      }
      const s = getComputedStyle(parent);
      out[key(text.slice(0, 24))] = [box(r),
        s.fontFamily, s.fontSize, s.fontWeight, s.letterSpacing, s.lineHeight].join(' ');
    }
    for (const element of app.querySelectorAll<HTMLElement>('button, input, img, .entry-option, .entry-card')) {
      const r = element.getBoundingClientRect();
      const s = getComputedStyle(element);
      out[key(`<${element.tagName.toLowerCase()} ${element.id || element.className}>`)] = [box(r), s.boxShadow].join(' ');
    }
    return out;
  }, relativeNotices);
}

function changed(before: Layout, after: Layout, ignore?: RegExp) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(key => before[key] !== after[key] && !ignore?.test(key))
    .map(key => `${key}: ${before[key] ?? '-'} => ${after[key] ?? '-'}`);
}

/** Loads the game module the way sign-in does, which brings its global stylesheet. */
async function loadGameStyles(page: Page) {
  const sheets = await page.evaluate(() => document.styleSheets.length);
  await page.evaluate(() => import(/* @vite-ignore */ '/src/main.ts'));
  await expect.poll(() => page.evaluate(() => document.styleSheets.length)).toBeGreaterThan(sheets);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/auth/me', route => route.fulfill({ status: 401, json: { error: 'Нужно войти.' } }));
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('entry card keeps its text when the game stylesheet arrives', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Как будешь играть?' })).toBeVisible();
      await expect(page.locator('#login-form')).toBeVisible();
      const before = await textLayout(page);
      await loadGameStyles(page);
      expect(changed(before, await textLayout(page))).toEqual([]);
    });

    test('login card keeps its text while typing, on errors and when the game stylesheet arrives', async ({ page }) => {
      let releaseLogin = () => {};
      const loginHeld = new Promise<void>(resolve => { releaseLogin = resolve; });
      await page.route('**/api/auth/login', async route => {
        await loginHeld;
        await route.fulfill({ status: 401, json: { error: 'Неверная почта или пароль.', canRecover: true } });
      });
      await page.goto('/');
      await selectEntryMode(page, 'casino');
      await expect(page.getByRole('heading', { name: 'Вход в Рояль' })).toBeVisible();

      const chips = page.locator('.login-password-rules li');
      const chipBoxes = () => chips.evaluateAll(items => items.map(item => {
        const r = item.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height].map(Math.round).join(',');
      }).join(' '));
      const idleChips = await chipBoxes();
      for (const value of ['a', 'aB', 'aB1', 'aB1!', 'aB1!cdef']) {
        await page.locator('#password').fill(value);
        expect(await chipBoxes(), `chips after "${value}"`).toBe(idleChips);
      }

      await page.locator('#email').fill('stable-text@example.test');
      const idle = await textLayout(page, viewport.width <= 820);
      await page.locator('#login-button').click();
      await expect(page.locator('#login-button')).toHaveText('Входим…');
      const busy = await textLayout(page);
      await loadGameStyles(page);
      expect(changed(busy, await textLayout(page))).toEqual([]);

      releaseLogin();
      await expect(page.locator('#join-error')).toHaveText('Неверная почта или пароль.');
      await expect(page.locator('.login-recovery-link')).toBeVisible();
      // The message and the recovery link appear; everything above the message stays put.
      const failed = await textLayout(page, viewport.width <= 820);
      // On phones the card grows downward, so the notices below it move with its bottom edge.
      const ignore = viewport.width > 820
        ? /Неверная почта|Забыли пароль|login-recovery-link|login-button/
        : /Неверная почта|Забыли пароль|login-recovery-link|login-button|join-dialog/;
      expect(changed(idle, failed, ignore)).toEqual([]);
    });
  });
}
