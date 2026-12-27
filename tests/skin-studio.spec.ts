import { openPlayerMenu } from './entry-mode';
import { test, expect } from '@playwright/test';
import { SKIN_OFFERS, SKIN_THEME } from '../src/shared/skinStudio';
import { ORDER_BALANCE_CHANGED } from '../src/shared/cashBalance';
import sharp from 'sharp';
import { misalignedSkinSheet } from './fixtures/skin-walk-sheet';

const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const jobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
/** Ordering opens at the counter; the profile button is the wardrobe. */
const openAtelier = (page: import('@playwright/test').Page, view = 'atelier') => page.evaluate(v => (window as any).skinPreview.studio.open(v), view);
const ids = ['cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'];

test('holding left in the fitting room never reverses a shifted or mirrored generated walking pose', async ({ page }) => {
  const png = await misalignedSkinSheet();
  await page.route('**/api/skin-studio**', route => route.request().url().includes('/assets/')
    ? route.fulfill({ contentType: 'image/png', body: png })
    : route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, wardrobe: [], equippedId: null,
      job: { id: jobId, prompt: 'Сохранённый образ с неровными кадрами', state: 'ready', variantCount: 2, createdAt: 1,
        variants: ids.slice(0, 2).map(id => ({ id, jobId, prompt: '', createdAt: 1 })) } } }));
  await page.goto('/tests/fixtures/skin-studio.html');
  // Zhora's plain corner keeps the booth's gold and the tailor's yellow tape out of the colour sample.
  await page.clock.install();
  await openAtelier(page, 'janitor');
  await page.getByRole('button', { name: 'Примерить вариант 1' }).click();
  await expect(page.locator('.skin-fitting-caption')).toContainText('Примеряешь');
  const floor = page.getByLabel('Площадка для примерки скина');
  await page.clock.pauseAt(new Date(Date.now() + 100));
  await floor.focus(); await page.keyboard.down('ArrowLeft');
  const samples: { x: number; y: number; facing: string | undefined }[] = [];
  try {
    for (let frame = 0; frame < 14; frame++) {
      await page.clock.runFor(60);
      const sample = await floor.evaluate((element: HTMLCanvasElement) => {
        const { data, width } = element.getContext('2d')!.getImageData(0, 0, element.width, element.height);
        let x = 0, y = 0, n = 0;
        for (let at = 0; at < data.length; at += 4) if (data[at] > 220 && data[at + 1] > 200 && data[at + 2] < 40 && data[at + 3] > 240) {
          x += at / 4 % width; y += Math.floor(at / 4 / width); n++;
        }
        return { x: x / n, y: y / n, facing: element.dataset.facing };
      });
      expect(Number.isFinite(sample.x)).toBe(true); samples.push(sample);
    }
  } finally { await page.keyboard.up('ArrowLeft'); }
  expect(samples.every(s => s.facing === 'left')).toBe(true);
  for (let at = 1; at < samples.length; at++) expect(samples[at].x - samples[at - 1].x, 'The face must keep travelling left through pose changes.').toBeLessThan(0);
  expect(Math.max(...samples.map(s => s.y)) - Math.min(...samples.map(s => s.y)), 'The head must stay vertically anchored.').toBeLessThan(4);
});
test('Mira replaces a cached fallback portrait when the generated sheet loads, including reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const png = await sharp({ create: { width: 1024, height: 1536, channels: 4, background: '#63b7cb' } }).png().toBuffer();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/skin-studio/assets/**', async route => { await gate; await route.fulfill({ contentType: 'image/png', body: png }); });
  await page.route('**/api/npc/mira', route => route.fulfill({ json: { turns: [], choices: [] } }));
  await page.goto('/tests/fixtures/skin-studio.html');
  try {
    const fallback = await page.evaluate(id => (window as any).skinPreview.miraPortrait(id), ids[0]);
    await expect(page.locator('.mira-player-avatar')).toHaveAttribute('src', fallback);
    release();
    await expect.poll(() => page.evaluate(() => (window as any).skinPreview.portraitLoaded())).toBe(true);
    const expected = await page.evaluate(() => (window as any).skinPreview.portraitExpected());
    expect(expected).not.toBe(fallback);
    await expect.poll(() => page.locator('.mira-player-avatar').getAttribute('src')).toBe(expected);
    expect(await page.evaluate(() => (window as any).skinPreview.portraitCached())).toBe(expected);
  } finally { release(); }
});
test('actual artwork descriptions arrive without losing the tried variant or keyboard focus', async ({ page }) => {
  let described = false, chosen = false;
  await page.route('**/api/skin-studio**', async route => {
    if (route.request().url().includes('/assets/')) {
      await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><circle fill="#bc6351" cx="128" cy="90" r="58"/></svg>' }); return;
    }
    if (route.request().url().endsWith('/choose')) { expect(route.request().postDataJSON()).toEqual({ jobId, skinId: ids[1] }); chosen = true; }
    const cards = ids.slice(0, 2).map((id, i) => ({ id, jobId, prompt: 'Сумбурный исходный запрос', createdAt: 1,
      description: described ? ['Бродяга в рваном плаще', 'Одногий пират с попугаем'][i] : '', descriptionPending: !described }));
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, equippedId: chosen ? ids[1] : null,
      job: { id: jobId, prompt: 'Сумбурный исходный запрос', variantCount: 2, state: chosen ? 'selected' : 'ready', error: '', selectedId: chosen ? ids[1] : null, createdAt: 1, variants: chosen ? [] : cards }, wardrobe: chosen ? [cards[1]] : [] } });
  });
  await page.goto('/tests/fixtures/skin-studio.html'); await openAtelier(page);
  const choice = page.getByRole('button', { name: 'Примерить вариант 2' });
  await choice.click(); await choice.focus(); described = true;
  await expect(page.locator('.skin-results .skin-card-description').nth(1)).toHaveText('Одногий пират с попугаем');
  await expect(choice).toBeFocused(); await expect(choice).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /^Забрать «/ }).click();
  await expect(page.locator('.skin-wardrobe .skin-card-description')).toHaveText('Одногий пират с попугаем');
});
test('a late description refresh cannot resurrect candidates after a saved choice', async ({ page }) => {
  let reads = 0, chosen = false, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const cards = ids.slice(0, 2).map(id => ({ id, jobId, prompt: 'Запрос', createdAt: 1, description: '', descriptionPending: true }));
  await page.route('**/api/skin-studio**', async route => {
    const request = route.request();
    if (request.url().includes('/assets/')) { await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"/>' }); return; }
    const old = request.method() === 'GET' && ++reads === 2;
    if (old) await gate;
    if (request.url().endsWith('/choose')) chosen = true;
    const selected = chosen && !old;
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, equippedId: selected ? ids[0] : null,
      job: { id: jobId, prompt: 'Запрос', variantCount: 2, state: selected ? 'selected' : 'ready', error: '', selectedId: selected ? ids[0] : null, createdAt: 1, variants: selected ? [] : cards }, wardrobe: selected ? [{ ...cards[0], descriptionPending: false }] : [] } });
  });
  try {
    await page.goto('/tests/fixtures/skin-studio.html'); await openAtelier(page);
    await page.getByRole('button', { name: 'Примерить вариант 1' }).click();
    await expect.poll(() => reads).toBe(2);
    await page.getByRole('button', { name: /^Забрать «/ }).click();
    await expect(page.locator('.skin-results')).toBeHidden();
    const late = page.waitForResponse(response => new URL(response.url()).pathname === '/api/skin-studio' && response.request().method() === 'GET');
    release(); await (await late).finished();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    await expect.poll(() => page.locator('.skin-wardrobe .skin-card').count()).toBe(1);
    await expect(page.locator('.skin-results')).toBeHidden();
  } finally { release(); }
});

test('two variants, explicit single choice, wardrobe, preview controls and mobile layout', async ({ page }) => {
  let chosen = '', state = 'ready';
  const cards = ids.slice(0, 2).map(id => ({ id, jobId, prompt: 'Космический пират', createdAt: Date.now() }));
  await page.route('**/api/skin-studio**', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.includes('/assets/')) {
      await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><g fill="#bc6351"><circle cx="128" cy="90" r="58"/><rect x="80" y="150" width="96" height="150"/></g></svg>' }); return;
    }
    expect(request.headers()['x-royal-account-id']).toBe(user);
    if (url.pathname.endsWith('/choose')) {
      expect(request.postDataJSON()).toEqual({ jobId, skinId: ids[1] }); chosen = ids[1]; state = 'selected';
    }
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, enabled: true, equippedId: chosen || null,
      job: { id: jobId, prompt: 'Космический пират', state, error: '', selectedId: chosen || null, createdAt: Date.now(), variants: state === 'ready' ? cards : [] }, wardrobe: chosen ? [cards[1]] : [] } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  await openAtelier(page);
  await expect(page.locator('.skin-results .skin-card')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Забрать образ', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Примерить вариант 2' }).click();
  await expect(page.getByRole('button', { name: 'Примерить вариант 2' })).toHaveAttribute('aria-pressed', 'true');
  const floor = page.getByLabel('Площадка для примерки скина');
  await expect(page.locator('.skin-fitting-caption')).toContainText('Примеряешь: Вариант 2');
  await floor.focus();
  await page.keyboard.down('ArrowLeft');
  await expect(floor).toHaveAttribute('data-facing', 'left');
  await expect(floor).toHaveAttribute('data-moving', 'true');
  await page.keyboard.up('ArrowLeft');
  await expect(floor).toHaveAttribute('data-moving', 'false');
  await page.getByRole('button', { name: 'Сесть', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Встать', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Встать', exact: true }).click();
  await page.screenshot({ path: 'artifacts/skin-studio/desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.locator('#skin-studio-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const box = (await floor.boundingBox())!;
  await floor.click({ position: { x: box.width - 50, y: box.height - 30 } });
  await expect(floor).toHaveAttribute('data-facing', 'right');
  await expect(floor).toHaveAttribute('data-moving', 'true');
  await expect(floor).toHaveAttribute('data-moving', 'false', { timeout: 6000 });
  await page.screenshot({ path: 'artifacts/skin-studio/mobile.png' });
  await floor.focus(); await page.keyboard.down('ArrowUp');
  await expect(floor).toHaveAttribute('data-moving', 'true');
  await page.getByRole('button', { name: 'Закрыть ателье' }).click();
  await page.keyboard.up('ArrowUp');
  await openAtelier(page);
  await expect(floor).toHaveAttribute('data-moving', 'false');
  await page.getByRole('button', { name: 'Идти вперёд' }).focus();
  await page.keyboard.press('Enter');
  await expect(floor).toHaveAttribute('data-facing', 'down');
  await page.getByRole('button', { name: /^Забрать «/ }).click();
  await expect(page.locator('.skin-results')).toBeHidden(); await expect(page.locator('.skin-wardrobe .skin-card')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Сейчас надет' })).toBeDisabled();
});

test('lost creation response retries the same operation after reopening and account switch clears the wardrobe', async ({ page }) => {
  const sent: any[] = [], balances: (string | null)[] = [];
  await page.route('**/api/skin-studio**', async route => {
    if (route.request().method() === 'POST') {
      sent.push(route.request().postDataJSON()); balances.push(new URL(route.request().url()).searchParams.get('balance'));
      if (sent.length === 1) { await route.abort('failed'); return; }
    }
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, enabled: true, job: sent.length > 1 ? { id: sent[0].id, prompt: sent[0].prompt, state: 'generating', variants: [], error: '', selectedId: null, createdAt: Date.now() } : null, wardrobe: [], equippedId: null } });
  });
  await page.goto('/tests/fixtures/skin-studio.html'); await openAtelier(page);
  await page.getByLabel('Опиши новый образ').fill('Поменяй только куртку на золотую');
  await page.getByRole('button', { name: 'Создать за $1', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Проверить отправленный запрос' })).toBeEnabled();
  await page.getByRole('button', { name: 'Закрыть ателье' }).click();
  await openAtelier(page);
  await page.getByRole('button', { name: 'Проверить отправленный запрос' }).click();
  expect(sent).toHaveLength(2); expect(sent[0]).toEqual(sent[1]);
  expect(balances).toEqual(['play', 'play']);
  await expect(page.locator('#skin-status')).toContainText('Рисуем два образа');
  // Each step keeps its number in the dot and its explanation beside the title.
  await expect(page.locator('.skin-step-dot')).toHaveText(['✓', '2', '3']);
  await expect(page.locator('.skin-step-title')).toHaveText(['Заказ принят', 'Рисуем два варианта', 'Примерка']);
  await expect(page.locator('.skin-step-detail').nth(1)).toHaveText(/Каждый рисуется целиком/);
  expect(await page.locator('.skin-step-dot').evaluateAll(dots => dots.every(dot => dot.scrollWidth <= 32 && dot.scrollHeight <= 32))).toBe(true);
  await page.evaluate(() => (window as any).skinPreview.setAccount(null));
  await expect(page.locator('#skin-studio-dialog')).toBeHidden();
  await openPlayerMenu(page);await expect(page.getByRole('button', { name: 'Гардероб', exact: true })).toBeHidden();
});

test('an order keeps the balance the player saw when it was pressed, also after the page turned to the other one', async ({ page }) => {
  const balances: (string | null)[] = [];
  await page.route('**/api/skin-studio**', async route => {
    if (route.request().method() === 'POST') {
      balances.push(new URL(route.request().url()).searchParams.get('balance'));
      if (balances.length === 1) { await route.abort('failed'); return; }
      if (balances.length === 2) { await route.fulfill({ status: 409, json: { error: ORDER_BALANCE_CHANGED } }); return; }
    }
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, enabled: true, job: null, wardrobe: [], equippedId: null } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  const cash = (shown: boolean) => page.evaluate(async on => { const path = '/src/network/apiBase.ts'; (await import(path)).showCashGames(on); }, shown);
  await openAtelier(page);
  await page.getByLabel('Опиши новый образ').fill('Золотая куртка');
  await page.getByRole('button', { name: 'Создать за $1', exact: true }).click();
  const again = page.getByRole('button', { name: 'Проверить отправленный запрос' });
  await expect(again).toBeEnabled(); await cash(true); await again.click();
  // The refusal is said in words, the old order is dropped, and a new press names the balance shown now.
  await expect(page.locator('#skin-status')).toContainText('Баланс сменился');
  await page.getByRole('button', { name: 'Создать за $1', exact: true }).click();
  await expect.poll(() => balances).toEqual(['play', 'play', 'cash']);
});

test('an unanswered order kept by an earlier page is never sent as an order for the money of the cashier', async ({ page }) => {
  const balances: (string | null)[] = [];
  await page.route('**/api/skin-studio**', async route => {
    if (route.request().method() === 'POST') { balances.push(new URL(route.request().url()).searchParams.get('balance')); await route.fulfill({ status: 409, json: { error: ORDER_BALANCE_CHANGED } }); return; }
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, enabled: true, job: null, wardrobe: [], equippedId: null } });
  });
  await page.addInitScript(([account, id]) => { if (!sessionStorage.length) sessionStorage.setItem('royal-skin-generation:' + account, JSON.stringify({ id, prompt: 'Золотая куртка', offerId: 'atelier' })); }, [user, jobId]);
  await page.goto('/tests/fixtures/skin-studio.html');
  await page.evaluate(async () => { const path = '/src/network/apiBase.ts'; (await import(path)).showCashGames(true); });
  await openAtelier(page);
  await page.getByRole('button', { name: 'Проверить отправленный запрос' }).click();
  await expect(page.locator('#skin-status')).toContainText('Баланс сменился');
  expect(balances).toEqual(['play']);
});

test('Phaser replaces the fallback atlas after download and renders distinct turns, walking and sitting frames', async ({ page }) => {
  const shapes = Array.from({ length: 16 }, (_, i) => `<g transform="translate(${i % 4 * 256},${Math.floor(i / 4) * 384})" fill="${['#dd4433', '#33bb66', '#3344dd', '#ddaa33'][Math.floor(i / 4)]}"><circle cx="128" cy="110" r="60"/><rect x="75" y="170" width="106" height="${i % 4 === 3 ? 80 : 160}"/><rect x="${90 + i % 4 * 8}" y="330" width="30" height="20"/></g>`).join('');
  const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536">${shapes}</svg>`)).png().toBuffer();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/skin-studio/assets/**', async route => { await gate; await route.fulfill({ contentType: 'image/png', body: png }); });
  await page.goto('/tests/fixtures/skin-studio.html');
  const key = await page.evaluate(id => (window as any).skinPreview.render(id, true), ids[0]);
  expect(key).toBe('avatar-generated-player-' + ids[0]);
  const before = await page.evaluate(() => (window as any).skinPreview.pixels('down-6'));
  expect(before).toHaveLength(160 * 240 * 4);
  release();
  await expect.poll(async () => JSON.stringify(await page.evaluate(() => (window as any).skinPreview.pixels('down-6'))) === JSON.stringify(before)).toBe(false);
  const poses = await page.evaluate(() => ['down-6', 'left-6', 'down-1', 'down-4', 'down-10', 'down-13'].map(frame => JSON.stringify((window as any).skinPreview.pixels(frame))));
  expect(new Set(poses).size).toBe(6);
  const walk = await page.evaluate(() => {
    const preview = (window as any).skinPreview, animation = preview.scene.anims.get(preview.key + '-walk-down');
    return { frames: animation.frames.length, frameRate: animation.frameRate };
  });
  expect(walk).toEqual({ frames: 6, frameRate: 12 });
  expect(await page.evaluate(() => (window as any).skinPreview.prune())).toBe(false);
});

test('drawn walking steps in every direction, code steps when front feet spread, and never a separated silhouette', async ({ page }) => {
  const figures = Array.from({ length: 16 }, (_, cell) => {
    // The front row's first step throws a foot far outward, so that row must step in code instead.
    const pose = cell % 4, handY = [216, 182, 244, 205][pose], footX = cell === 1 ? 24 : [88, 78, 98, 88][pose];
    // The valid back row raises opposite feet. The hand marker verifies that we kept the drawn steps.
    const liftLeft = cell === 13 ? 28 : 0, liftRight = cell === 14 ? 28 : 0;
    return `<g transform="translate(${pose * 256},${Math.floor(cell / 4) * 384})" fill="#6752a3">
      <circle cx="128" cy="90" r="60"/><rect x="83" y="145" width="90" height="145"/>
      <rect x="62" y="175" width="30" height="105"/><rect x="165" y="175" width="30" height="105"/>
      <rect x="${footX}" y="278" width="38" height="${70 - liftLeft}"/><rect x="132" y="278" width="38" height="${70 - liftRight}"/>
      <rect fill="#ff33aa" x="62" y="${handY}" width="24" height="22"/>
      <rect fill="#00eeff" x="${footX}" y="${328 - liftLeft}" width="38" height="20"/>
      <rect fill="#ffee00" x="108" y="65" width="40" height="22"/>
    </g>`;
  }).join('');
  const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536">${figures}</svg>`)).png().toBuffer();
  await page.route('**/api/skin-studio/assets/**', route => route.fulfill({ contentType: 'image/png', body: png }));
  await page.goto('/tests/fixtures/skin-studio.html');
  await page.evaluate(id => (window as any).skinPreview.render(id), ids[0]);
  await expect.poll(() => page.evaluate(() => (window as any).skinPreview.key && (window as any).skinPreview.pixels('down-6').some((value: number, i: number) => i % 4 === 0 && value === 103))).toBe(true);
  const result = await page.evaluate(() => {
    const preview = (window as any).skinPreview, width = 96, height = 144;
    const center = (pixels: number[], color: number[]) => {
      let x = 0, y = 0, count = 0;
      for (let at = 0; at < width * height; at++) if (pixels[at * 4 + 3] > 240 && color.every((v, c) => Math.abs(pixels[at * 4 + c] - v) < 5)) {
        x += at % width; y += Math.floor(at / width); count++;
      }
      if (!count) throw Error('Missing movement marker'); return { x: x / count, y: y / count };
    };
    const hands: number[] = [], backHands: number[] = [], feet: number[] = [], facingFeet: Record<string, number[]> = { down: [], up: [] }, facingFootX: Record<string, number[]> = { down: [], up: [] }, heads: number[] = [], detached: string[] = [];
    for (const direction of ['down', 'left', 'right', 'up']) for (let frame = 0; frame < 6; frame++) {
      const pixels = preview.pixels(direction + '-' + frame), head = center(pixels, [255, 238, 0]);
      if (direction === 'left') { hands.push(center(pixels, [255, 51, 170]).y - head.y); feet.push(center(pixels, [0, 238, 255]).x - head.x); }
      if (direction === 'up') backHands.push(center(pixels, [255, 51, 170]).y - head.y);
      if (direction === 'down' || direction === 'up') { const foot = center(pixels, [0, 238, 255]); facingFeet[direction].push(foot.y); facingFootX[direction].push(foot.x); if (direction === 'down') heads.push(head.y); }
      const seen = new Uint8Array(width * height), queue = new Int32Array(seen.length); let total = 0, largest = 0;
      for (let start = 0; start < seen.length; start++) {
        if (seen[start] || pixels[start * 4 + 3] < 128) continue;
        let front = 0, tail = 1; queue[0] = start; seen[start] = 1;
        while (front < tail) {
          const at = queue[front++], x = at % width;
          for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, at - width, at + width]) {
            if (next < 0 || next >= seen.length || seen[next] || pixels[next * 4 + 3] < 128) continue;
            seen[next] = 1; queue[tail++] = next;
          }
        }
        total += tail; largest = Math.max(largest, tail);
      }
      if (total - largest > 5) detached.push(direction + '-' + frame + ': ' + (total - largest));
    }
    return { hands, backHands, feet, facingFeet, facingFootX, heads, detached };
  });
  expect(Math.max(...result.hands) - Math.min(...result.hands), 'The hand must swing relative to the head.').toBeGreaterThan(5);
  expect(Math.max(...result.feet) - Math.min(...result.feet), 'The feet must alternate steps.').toBeGreaterThan(2);
  // Walking away, the drawn steps keep their feet under the hips, so the arms swing as drawn.
  expect(Math.max(...result.backHands) - Math.min(...result.backHands), 'The back view swings its arms.').toBeGreaterThan(5);
  // Facing the viewer, a spread foot rejects the drawn steps: the standing figure's legs lift in
  // turn from the hips, without turning the feet apart or moving the head.
  expect(Math.max(...result.facingFeet.down) - Math.min(...result.facingFeet.down), 'down foot lifts').toBeGreaterThan(3);
  expect(Math.max(...result.facingFootX.down) - Math.min(...result.facingFootX.down), 'down foot keeps its track').toBeLessThan(2.5);
  expect(Math.max(...result.heads) - Math.min(...result.heads), 'The head stays level while the legs step.').toBeLessThan(1.5);
  expect(result.detached, 'The neck, arms and hips must stay connected in every walking frame.').toEqual([]);
});

test('a repeated step keeps the artist’s sole on both feet without reversing the face', async ({ page }) => {
  const cells = Array.from({ length: 16 }, (_, i) => {
    const pose = i % 4, step = pose === 1 || pose === 2;
    return `<g transform="translate(${pose * 256} ${Math.floor(i / 4) * 384})">
      <circle cx="128" cy="96" r="72" fill="#ecb47c"/><rect x="82" y="156" width="92" height="130" fill="#6752a3"/>
      <rect x="90" y="82" width="16" height="18" fill="#ffee00"/>
      <rect x="86" y="274" width="38" height="76" fill="#403128"/>
      <rect x="132" y="274" width="38" height="${step ? 44 : 76}" fill="#403128"/>
      ${step ? '<ellipse cx="151" cy="306" rx="17" ry="15" fill="#eb438a"/>' : ''}
    </g>`;
  }).join('');
  const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536">${cells}</svg>`)).png().toBuffer();
  await page.route('**/api/skin-studio/assets/**', route => route.request().url().endsWith('/manifest')
    ? route.fulfill({ json: { format: 1, locomotion: 'walk' } }) : route.fulfill({ contentType: 'image/png', body: png }));
  await page.goto('/tests/fixtures/skin-studio.html');
  await page.evaluate(id => (window as any).skinPreview.render(id, true), ids[0]);
  await expect.poll(() => page.evaluate(() => (window as any).skinPreview.pixels('up-6')
    .some((value: number, i: number, pixels: number[]) => i % 4 === 0 && value === 255 && pixels[i + 1] === 238))).toBe(true);
  for (const facing of ['down', 'up']) {
    const samples = await page.evaluate(direction => [0, 1, 2, 3, 4, 5, 6].map(frame => {
      const p = (window as any).skinPreview, name = direction + '-' + frame;
      const pixels = p.pixels(name), width = p.scene.textures.get(p.key).get(name).cutWidth;
      let sole = 0, face = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const side = i / 4 % width < width / 2 ? -1 : 1;
        if (pixels[i] === 235 && pixels[i + 1] === 67 && pixels[i + 2] === 138) sole += side;
        if (pixels[i] === 255 && pixels[i + 1] === 238 && pixels[i + 2] === 0) face += side;
      }
      return { sole: Math.sign(sole), face: Math.sign(face) };
    }), facing);
    expect(samples.map(s => s.sole), facing).toEqual([0, 1, 1, 0, -1, -1, 0]);
    expect(samples.every(s => s.face === -1), facing).toBe(true);
  }
});

test('the atlas alternates feet when the front repeats a leg and the back crosses them', async ({ page }) => {
  const cells = Array.from({ length: 16 }, (_, i) => {
    const pose = i % 4, step = pose === 1 || pose === 2;
    const repeat = i < 4 && step, cross = i >= 12 && step;
    return `<g transform="translate(${pose * 256} ${Math.floor(i / 4) * 384})">
      <circle cx="128" cy="96" r="72" fill="#ecb47c"/><rect x="82" y="156" width="92" height="130" fill="#6752a3"/>
      <path d="M104 272 L${cross ? 152 : 104} ${repeat ? 318 : 350}" stroke="#c47b36" stroke-width="31"/>
      <path d="M152 272 L${cross ? 104 : 152} 350" stroke="#54b58a" stroke-width="31"/>
    </g>`;
  }).join('');
  const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536">${cells}</svg>`)).png().toBuffer();
  await page.route('**/api/skin-studio/assets/**', route => route.request().url().endsWith('/manifest')
    ? route.fulfill({ json: { format: 1, locomotion: 'walk' } }) : route.fulfill({ contentType: 'image/png', body: png }));
  await page.goto('/tests/fixtures/skin-studio.html');
  await page.evaluate(id => (window as any).skinPreview.render(id, true), ids[0]);
  await expect.poll(() => page.evaluate(() => (window as any).skinPreview.pixels('down-6')
    .some((value: number, i: number, pixels: number[]) => i % 4 === 0 && value === 196 && pixels[i + 1] === 123))).toBe(true);
  for (const facing of ['down', 'up']) {
    const steps = await page.evaluate(direction => [0, 1, 2, 3, 4, 5].map(frame => {
      const preview = (window as any).skinPreview, name = direction + '-' + frame;
      const pixels = preview.pixels(name), width = preview.scene.textures.get(preview.key).get(name).cutWidth;
      const foot = (red: number, green: number) => {
        let x = 0, bottom = -1, count = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] !== red || pixels[i + 1] !== green || pixels[i + 3] < 240) continue;
          x += i / 4 % width; bottom = Math.floor(i / 4 / width); count++;
        }
        if (!count) throw Error('Missing leg');
        return { x: x / count, bottom };
      };
      const left = foot(196, 123), right = foot(84, 181);
      // The brown leg keeps its colour above the shoe. Only its exposed sole is shaded.
      const sole: number[] = [];
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] > 245 && pixels[i] >= 128 && pixels[i] <= 150 && pixels[i + 1] > 78 && pixels[i + 1] < 108
          && pixels[i + 2] < 70) sole.push(Math.floor(i / 4 / width));
      }
      return { lift: right.bottom - left.bottom, apart: right.x - left.x, sole: sole.length,
        depth: sole.length ? Math.max(...sole) - Math.min(...sole) : 0 };
    }), facing);
    expect(steps.every(s => s.apart > 0), facing).toBe(true);
    expect(steps.map(s => Math.sign(s.lift)), facing).toEqual([0, 1, 1, 0, -1, -1]);
    expect(steps[0].sole, facing).toBe(0);
    expect(steps[1].depth, facing).toBeGreaterThan(steps[2].depth);
    expect(steps[2].sole, facing).toBeGreaterThan(0);
    expect(steps[3].sole, facing).toBe(0);
  }
});

for (const width of [1440, 390]) test(`first vertical movement in the fitting room reaches a step at width ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  const png = await misalignedSkinSheet();
  await page.route('**/api/skin-studio**', route => route.request().url().includes('/assets/')
    ? route.fulfill({ contentType: 'image/png', body: png })
    : route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, enabled: true, equippedId: null, wardrobe: [],
      job: { id: jobId, state: 'ready', variantCount: 2, variants: ids.slice(0, 2).map(id => ({ id, jobId, prompt: '', createdAt: 1 })) } } }));
  await page.goto('/tests/fixtures/skin-studio.html');
  await page.clock.install();
  await openAtelier(page);
  await page.clock.pauseAt(new Date(Date.now() + 100));
  for (const [i, key] of ['ArrowDown', 'ArrowUp'].entries()) {
    await page.getByRole('button', { name: 'Примерить вариант ' + (i + 1) }).click();
    await expect(page.locator('.skin-fitting-caption')).toContainText('Примеряешь');
    await page.clock.runFor(64);
    await page.getByLabel('Площадка для примерки скина').focus();
    await page.keyboard.down(key);
    await page.clock.runFor(128);
    const state = await page.evaluate(() => {
      const { studio: { fitting }, walkFrameDistance } = (window as any).skinPreview;
      return { facing: fitting.facing, distance: fitting.motion.distance, walkFrameDistance };
    });
    await page.keyboard.up(key);
    expect(state.facing).toBe(i ? 'up' : 'down');
    expect(state.distance).toBeGreaterThan(state.walkFrameDistance);
  }
});

test('fitting room uses the live game walking cadence', async ({ page }) => {
  const png = await misalignedSkinSheet();
  await page.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    (window as any).fittingSamples = [];
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: any[]) {
      if (this.canvas.closest('.skin-fitting-room') && args.length === 9 && args[0].naturalWidth === 1024 && args[0].naturalHeight === 1536) {
        (window as any).fittingSamples.push({ time: performance.now(), pose: args[1] / 256 });
      }
      return (draw as any).apply(this, args);
    } as typeof draw;
  });
  await page.route('**/api/skin-studio**', route => route.request().url().includes('/assets/')
    ? route.fulfill({ contentType: 'image/png', body: png })
    : route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, enabled: true, equippedId: null, wardrobe: [],
      job: { id: jobId, prompt: 'Проверка походки', state: 'ready', variantCount: 2, createdAt: 1, variants: ids.slice(0, 2).map(id => ({ id, jobId, prompt: '', createdAt: 1 })) } } }));
  await page.goto('/tests/fixtures/skin-studio.html');
  await page.evaluate(id => (window as any).skinPreview.render(id), ids[0]);
  // Capture the first animation callback before the fitting room starts its frame loop.
  await page.clock.install();
  await openAtelier(page);
  await page.getByRole('button', { name: 'Примерить вариант 1' }).click();
  await expect(page.locator('.skin-fitting-caption')).toContainText('Примеряешь');
  const fps = await page.evaluate(() => { const p = (window as any).skinPreview; return p.scene.anims.get(p.key + '-walk-right').frameRate; });
  await page.clock.pauseAt(new Date(Date.now() + 100));
  await page.getByLabel('Площадка для примерки скина').focus(); await page.keyboard.down('ArrowRight');
  await page.evaluate(() => { (window as any).fittingSamples = []; });
  await page.clock.runFor(1200); await page.keyboard.up('ArrowRight');
  const cycles = await page.evaluate(() => {
    const samples = (window as any).fittingSamples as { time: number; pose: number }[];
    const starts = samples.filter((v, i) => v.pose === 1 && samples[i - 1]?.pose !== 1).map(v => v.time);
    return starts.slice(1).map((v, i) => v - starts[i]);
  });
  expect(cycles.length).toBeGreaterThanOrEqual(2);
  for (const cycle of cycles) expect(Math.abs(cycle - 6 / fps * 1000)).toBeLessThan(35);
});

for (const generated of [false, true]) test(`live ${generated ? 'generated' : 'native'} character stops stale walking, preserves turns and breathes with planted feet`, async ({ page }) => {
  const png = await sharp({ create: { width: 1024, height: 1536, channels: 4, background: '#6752a3' } }).png().toBuffer();
  await page.route('**/api/skin-studio/assets/**', route => route.fulfill({ contentType: 'image/png', body: png }));
  await page.goto('/tests/fixtures/skin-studio.html');
  await page.evaluate(id => (window as any).skinPreview.motion(id), generated ? ids[0] : '');
  const advance = (input: Record<string, unknown>) => page.evaluate(input => (window as any).skinPreview.advance(input), input);
  const first = await advance({ time: 16, distance: 20 });
  expect(first.frame).toBe('down-1'); expect(first.sounds).toBe(0); expect(first.playing).toBe(false);
  const turn = await advance({ time: 32, distance: 19, facing: 'right' });
  expect(turn.frame).toBe('right-3'); expect(turn.sounds).toBe(1); expect(turn.phase).toBe(39);
  const stale = await advance({ time: 200 });
  expect(stale.frame).toBe('right-6'); expect(stale.sounds).toBe(1);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).skinPreview.motionFrame())).toBe('right-6');
  await advance({ time: 500 });
  const resumed = await advance({ time: 516, distance: 2 });
  expect(resumed.frame).toBe('right-0'); expect(resumed.sounds).toBe(1);
  const stopped = await advance({ time: 532, moving: false });
  expect(stopped.frame).toBe('right-6'); expect(stopped.scaleY).toBe(1);
  const rest = await advance({ time: 1532, moving: false });
  expect(Math.abs(rest.scaleY - 1)).toBeGreaterThan(.001); expect(rest.y).toBe(stopped.y); expect(rest.x).toBe(stopped.x);
  const reduced = await advance({ time: 1732, moving: false, reduced: true });
  expect(reduced.scaleX).toBe(1); expect(reduced.scaleY).toBe(1); expect(reduced.frame).toBe('right-6');
  const sitting = await advance({ time: 2032, moving: false, seat: 'fixture' });
  expect(sitting.frame).toMatch(/^right-1[0-2]$/);
  const drink = await advance({ time: 2132, moving: false, seat: '', action: 'drink' });
  expect(drink.scaleX).toBe(1); expect(drink.scaleY).toBe(1); expect(drink.frame).toMatch(/^right-1[1-6]$/);
});

test('a previously paid three-option order still shows all candidates on desktop and mobile', async ({ page }) => {
  await page.route('**/api/skin-studio**', async route => {
    if (route.request().url().includes('/assets/')) { await route.abort(); return; }
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, equippedId: null, wardrobe: [],
      job: { id: jobId, prompt: 'Старый заказ', variantCount: 3, state: 'ready', error: '', selectedId: null, createdAt: Date.now(),
        variants: ids.map(id => ({ id, jobId, prompt: 'Старый заказ', createdAt: Date.now() })) } } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  await openAtelier(page);
  await expect(page.locator('.skin-results .skin-card')).toHaveCount(3);
  await expect(page.locator('.skin-offer')).toHaveText('3 варианта · 1 навсегда');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.locator('.skin-results .skin-card-grid').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2);
});

test('new orders send only a fresh brief, even with a generated pirate equipped', async ({ page }) => {
  let sent: any, artworkRequests = 0;
  await page.route('**/api/skin-studio**', async route => {
    if (route.request().url().includes('/assets/')) { artworkRequests++; await route.abort(); return; }
    if (route.request().method() === 'POST') sent = route.request().postDataJSON();
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, wardrobe: [], equippedId: ids[0],
      character: { skin: 0, appearance: { version: 2, skinId: ids[0], theme: SKIN_THEME.id } },
      job: sent ? { id: sent.id, state: 'reserving', variantCount: 2, variants: [], error: '' } : null } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  await openAtelier(page);
  await page.getByLabel('Опиши новый образ').fill('Новый взрослый учёный в белом халате');
  await page.getByRole('button', { name: 'Создать за $1', exact: true }).click();
  await expect.poll(() => !!sent).toBe(true);
  expect(Object.keys(sent).sort()).toEqual(['id', 'offerId', 'prompt']);
  expect(sent.prompt).toBe('Новый взрослый учёный в белом халате');
  expect(artworkRequests).toBe(0);
  await expect(page.locator('.skin-offer')).toHaveText('2 варианта · 1 навсегда');
});

test('the atelier refreshes the same shared wallet as the games after a temporary outage', async ({ page }) => {
  let synchronized = true, walletCalls = 0;
  const wallet = { balance: 40, entries: [] };
  await page.route('**/api/demo-wallet', async route => {
    walletCalls++; await route.fulfill(synchronized ? { json: wallet } : { status: 503, json: { error: 'Баланс обновляется.' } });
  });
  await page.route('**/api/skin-studio', async route => {
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, enabled: true, wardrobe: [], equippedId: null,
      job: { id: jobId, state: 'ready', variants: [], error: '' } } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  await page.evaluate(async id => {
    const demoWallet=(window as any).skinPreview.wallet;demoWallet.setAccount(id);(window as any).testWallet=demoWallet;
  }, user);
  await expect.poll(() => page.evaluate(() => !!(window as any).testWallet.wallet)).toBe(true);
  synchronized = false;
  await openAtelier(page);
  await expect.poll(() => page.evaluate(() => !!(window as any).testWallet.error)).toBe(true);
  const failedCalls = walletCalls; synchronized = true;
  await expect.poll(() => page.evaluate(() => !!(window as any).testWallet.error), { timeout: 15000 }).toBe(false);
  expect(walletCalls).toBeGreaterThan(failedCalls);
  await expect(page.locator('.skin-balance')).toContainText('$40.00');
});

test('touch taps move the preview and closing stops a held input', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  try {
    await page.route('**/api/skin-studio**', async route => {
      if (route.request().url().includes('/assets/')) {
        await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><rect x="80" y="60" width="100" height="280" fill="#bb7755"/></svg>' }); return;
      }
      await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, equippedId: null, wardrobe: [],
        job: { id: jobId, state: 'ready', variantCount: 2, variants: ids.slice(0, 2).map(id => ({ id, jobId, prompt: 'Примерка', createdAt: 1 })) } } });
    });
    await page.goto('/tests/fixtures/skin-studio.html');
    await openAtelier(page);
    await page.getByRole('button', { name: 'Примерить вариант 1' }).tap();
    const floor = page.getByLabel('Площадка для примерки скина');
    await expect(page.locator('.skin-fitting-caption')).toContainText('Примеряешь');
    await page.getByRole('button', { name: 'Идти вправо', exact: true }).tap();
    await expect(floor).toHaveAttribute('data-facing', 'right');
    await expect(floor).toHaveAttribute('data-moving', 'true');
    await expect(floor).toHaveAttribute('data-moving', 'false');
    await floor.focus(); await page.keyboard.down('KeyA');
    await expect(floor).toHaveAttribute('data-moving', 'true');
    await page.getByRole('button', { name: 'Закрыть ателье' }).tap();
    await page.keyboard.up('KeyA');
    await openAtelier(page);
    await expect(floor).toHaveAttribute('data-moving', 'false');
    await page.evaluate(() => (window as any).skinPreview.setAccount(null));
    await expect(page.locator('#skin-studio-dialog')).toBeHidden();
  } finally { await context.close(); }
});

test('a new ready order replaces the wardrobe preview while polling keeps the chosen candidate', async ({ page }) => {
  let ready = false;
  const card = (id: string) => ({ id, jobId, prompt: 'Примерка', createdAt: 1 });
  await page.route('**/api/skin-studio**', async route => {
    if (route.request().url().includes('/assets/')) {
      await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><rect x="80" y="60" width="100" height="280" fill="#5577bb"/></svg>' }); return;
    }
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, equippedId: ids[0], wardrobe: [card(ids[0])],
      job: ready ? { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', state: 'ready', variantCount: 2, variants: ids.slice(1).map(card) }
        : { id: jobId, state: 'selected', selectedId: ids[0], variants: [] } } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  await openAtelier(page);
  await page.getByRole('tab', { name: /Гардероб/ }).click();
  await page.getByRole('button', { name: 'Примерить образ 1', exact: true }).click();
  await expect(page.locator('.skin-fitting-caption')).toContainText('Примеряешь: Образ 1');
  ready = true;
  await page.evaluate(() => (window as any).skinPreview.studio.open());
  await expect(page.locator('.skin-fitting-caption')).toContainText('Примеряешь: Вариант 1');
  await expect(page.getByRole('button', { name: 'Забрать образ', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Примерить вариант 2' }).click();
  await page.evaluate(() => (window as any).skinPreview.studio.open());
  await expect(page.locator('.skin-fitting-caption')).toContainText('Примеряешь: Вариант 2');
  await expect(page.getByRole('button', { name: 'Примерить вариант 2' })).toHaveAttribute('aria-pressed', 'true');
});

for(const mobile of [false,true])test('Zhora offers one outfit for $5 and shares fitting and wardrobe with the $1 atelier '+(mobile?'mobile':'desktop'),async({page},info)=>{
  if(mobile)await page.setViewportSize({width:390,height:844});
  let order:any,chosen=false;const png=await misalignedSkinSheet();
  await page.route('**/api/skin-studio**',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.pathname.includes('/assets/')){await route.fulfill({contentType:'image/png',body:png});return;}
    if(url.pathname.endsWith('/generations')){order=req.postDataJSON();expect(order.offerId).toBe('janitor');expect(Object.keys(order).sort()).toEqual(['id','offerId','prompt']);}
    if(url.pathname.endsWith('/choose')){expect(req.postDataJSON()).toEqual({jobId:order.id,skinId:ids[0]});chosen=true;}
    const offerId=url.searchParams.get('offerId')??'atelier',card={id:ids[0],jobId:order?.id,prompt:order?.prompt,createdAt:1};
    await route.fulfill({json:{theme:SKIN_THEME,offerId,...SKIN_OFFERS[offerId as keyof typeof SKIN_OFFERS],enabled:true,character:{skin:0,appearance:null},equippedId:chosen?ids[0]:null,freeGenerations:[],
      job:order?{id:order.id,prompt:order.prompt,state:chosen?'selected':'ready',variantCount:1,offerId:'janitor',priceUnits:'5000000',error:'',variants:chosen?[]:[card]}:null,wardrobe:chosen?[card]:[]}});
  });
  await page.goto('/tests/fixtures/skin-studio.html');await page.evaluate(()=>(window as any).skinPreview.studio.open('janitor'));
  await expect(page.locator('#skin-studio-title')).toHaveText('Жора: образы');await expect(page.locator('.skin-offer')).toHaveText('1 образ · навсегда');
  await page.getByLabel('Опиши новый образ').fill('Усатый уборщик в плаще Royal');await page.getByRole('button',{name:'Создать за $5',exact:true}).click();
  await expect(page.locator('.skin-results [data-skin-card]')).toHaveCount(1);await expect(page.getByRole('button',{name:'Примерить вариант 1',exact:true})).toHaveAttribute('aria-pressed','true');await expect(page.getByRole('button',{name:/^Забрать «/})).toBeEnabled();await page.getByRole('button',{name:'Примерить вариант 1',exact:true}).click();
  await expect(page.getByLabel('Площадка для примерки скина')).toBeVisible();
  await page.screenshot({path:info.outputPath('zhora-single-outfit.png')});
  await page.getByRole('button',{name:/^Забрать «/}).click();await expect(page.locator('.skin-wardrobe [data-skin-card]')).toHaveCount(1);
  await page.getByRole('button',{name:'Закрыть образы Жоры',exact:true}).click();await openAtelier(page);
  await expect(page.locator('#skin-studio-title')).toHaveText('Ателье');await expect(page.getByRole('button',{name:'Создать за $1',exact:true})).toBeVisible();
  await expect(page.locator('.skin-offer')).toHaveText('2 варианта · 1 навсегда');await expect(page.locator('.skin-wardrobe [data-skin-card]')).toHaveCount(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('a lost Zhora order is recovered from the atelier with the original UUID and offer',async({page})=>{
  const sent:any[]=[];
  await page.route('**/api/skin-studio**',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.pathname.endsWith('/generations')){sent.push(req.postDataJSON());if(sent.length===1){await route.abort();return;}}
    const offerId=url.searchParams.get('offerId')??'atelier';
    await route.fulfill({json:{theme:SKIN_THEME,offerId,...SKIN_OFFERS[offerId as keyof typeof SKIN_OFFERS],enabled:true,wardrobe:[],equippedId:null,
      job:sent.length>1?{id:sent[0].id,prompt:sent[0].prompt,offerId:'janitor',priceUnits:'5000000',variantCount:1,state:'generating',variants:[],error:''}:null}});
  });
  await page.goto('/tests/fixtures/skin-studio.html');await page.evaluate(()=>(window as any).skinPreview.studio.open('janitor'));
  await page.getByLabel('Опиши новый образ').fill('Новый уборщик');await page.getByRole('button',{name:'Создать за $5',exact:true}).click();
  await expect(page.getByRole('button',{name:'Проверить отправленный запрос',exact:true})).toBeEnabled();await page.getByRole('button',{name:'Закрыть образы Жоры',exact:true}).click();
  await openAtelier(page);await page.getByRole('button',{name:'Проверить отправленный запрос',exact:true}).click();
  expect(sent).toHaveLength(2);expect(sent[0]).toEqual(sent[1]);expect(sent[1].offerId).toBe('janitor');
  await expect(page.locator('.skin-offer')).toHaveText('1 образ · навсегда');await expect(page.locator('.skin-existing-order')).toContainText('$5');
});

test('the profile wardrobe tries on and equips saved outfits, takes no new order and shows the way to the atelier', async ({ page }) => {
  let equipped = ids[0];
  const card = (id: string, i: number) => ({ id, jobId, prompt: 'Запрос ' + (i + 1), description: ['Синий смокинг', 'Клетчатый пиджак'][i], createdAt: 1 });
  await page.route('**/api/skin-studio**', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.includes('/assets/')) { await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><rect x="80" y="60" width="100" height="280" fill="#5577bb"/></svg>' }); return; }
    expect(url.pathname.endsWith('/generations')).toBe(false);
    if (url.pathname.endsWith('/equip')) equipped = request.postDataJSON().skinId;
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, equippedId: equipped,
      job: { id: jobId, state: 'selected', selectedId: ids[0], variants: [] }, wardrobe: ids.slice(0, 2).map(card) } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  await openPlayerMenu(page); await page.getByRole('button', { name: 'Гардероб', exact: true }).click();
  await expect(page.locator('#skin-studio-title')).toHaveText('Гардероб');
  await expect(page.locator('#skin-prompt')).toBeHidden(); await expect(page.locator('.skin-tabs')).toBeHidden();
  await expect(page.locator('.skin-wardrobe [data-skin-card]')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Сейчас надет', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Примерить образ 2', exact: true }).click();
  await expect(page.locator('.skin-fitting-caption')).toContainText('Примеряешь: Клетчатый пиджак');
  await expect(page.getByRole('button', { name: 'Примерить образ 2', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Надеть «Клетчатый пиджак»', exact: true }).click();
  await expect.poll(() => equipped).toBe(ids[1]);
  await expect(page.getByRole('button', { name: 'Сейчас надет', exact: true })).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.locator('#skin-studio-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(page.locator('.skin-goto')).toContainText('Ателье на 1 этаже');
  await page.getByRole('button', { name: 'Показать дорогу', exact: true }).click();
  await expect(page.locator('#skin-studio-dialog')).toBeHidden();
  await expect.poll(() => page.evaluate(() => (window as any).skinPreview.guided)).toBe(1);
});

test('a ready paid order can be taken from the profile wardrobe without opening a new order form', async ({ page }) => {
  let chosen = false;
  await page.route('**/api/skin-studio**', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.includes('/assets/')) { await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><rect x="80" y="60" width="100" height="280" fill="#bb7755"/></svg>' }); return; }
    if (url.pathname.endsWith('/choose')) { expect(request.postDataJSON()).toEqual({ jobId, skinId: ids[0] }); chosen = true; }
    const cards = ids.slice(0, 2).map(id => ({ id, jobId, prompt: 'Готовый заказ', createdAt: 1 }));
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, equippedId: chosen ? ids[0] : null,
      job: { id: jobId, prompt: 'Готовый заказ', state: chosen ? 'selected' : 'ready', variantCount: 2, selectedId: chosen ? ids[0] : null, variants: chosen ? [] : cards }, wardrobe: chosen ? [cards[0]] : [] } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  await openPlayerMenu(page); await page.getByRole('button', { name: 'Гардероб', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Заказ у портного' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#skin-prompt')).toBeHidden();
  await expect(page.locator('.skin-results [data-select-skin]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Примерить вариант 1', exact: true }).click();
  await page.getByRole('button', { name: 'Забрать «Вариант 1»', exact: true }).click();
  await expect(page.locator('.skin-tabs')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Сейчас надет', exact: true })).toBeDisabled();
});

test('the free redraw replaces both variants once, without another payment, on desktop and mobile', async ({ page }) => {
  let state = 'ready', redo = 'available', round = 0, redraws = 0;
  const cards = () => (round ? ids.slice(1, 3) : ids.slice(0, 2)).map(id => ({ id, jobId, prompt: 'Космический пират', createdAt: Date.now() }));
  await page.route('**/api/skin-studio**', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.includes('/assets/')) {
      await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536"><g fill="#bc6351"><circle cx="128" cy="90" r="58"/><rect x="80" y="150" width="96" height="150"/></g></svg>' }); return;
    }
    expect(url.pathname.endsWith('/generations')).toBe(false);
    if (url.pathname.endsWith('/regenerate')) { expect(request.postDataJSON()).toEqual({ jobId }); redraws++; state = 'regenerating'; redo = 'used'; }
    else if (state === 'regenerating' && redraws) { state = 'ready'; round = 1; }
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, enabled: true, equippedId: null,
      job: { id: jobId, prompt: 'Космический пират', state, redo, error: '', selectedId: null, createdAt: Date.now(), variantCount: 2,
        funding: 'paid', offerId: 'atelier', priceUnits: SKIN_OFFERS.atelier.priceUnits, variants: state === 'ready' ? cards() : [] }, wardrobe: [] } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  await openAtelier(page);
  await expect(page.locator('.skin-results .skin-card')).toHaveCount(2);
  const redraw = page.getByRole('button', { name: 'Не нравятся оба? Перерисовать варианты' });
  await expect(redraw).toBeVisible();
  await expect(page.locator('.skin-redo-note')).toContainText('один раз за заказ');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.locator('#skin-studio-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: 'artifacts/skin-studio/redraw-mobile.png' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await redraw.click();
  await expect(page.locator('.skin-progress')).toBeVisible();
  await expect(page.locator('.skin-steps')).toContainText('Перерисовываем бесплатно');
  await expect(page.locator('.skin-results .skin-card')).toHaveCount(2, { timeout: 15000 });
  await expect(page.locator(`[data-select-skin="${ids[2]}"]`)).toBeVisible();
  await expect(page.locator('.skin-redo')).toBeHidden();
  expect(redraws).toBe(1);
});
