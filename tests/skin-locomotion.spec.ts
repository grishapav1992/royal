import { test, expect } from '@playwright/test';
import sharp from 'sharp';
import { SKIN_OFFERS, SKIN_THEME } from '../src/shared/skinStudio';

const skinId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const grantId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const openAtelier = (page: import('@playwright/test').Page) => page.evaluate(() => (window as any).skinPreview.studio.open('atelier'));

/** A 4 by 4 body sheet and a normalized 1536 by 2048 travelling sheet whose poses differ. */
async function sheets() {
  const body = Array.from({ length: 16 }, (_, i) => `<g transform="translate(${i % 4 * 256},${Math.floor(i / 4) * 384})" fill="#3344dd"><circle cx="128" cy="110" r="60"/><rect x="75" y="170" width="106" height="${i % 4 === 3 ? 80 : 198}"/></g>`).join('');
  const mount = Array.from({ length: 12 }, (_, i) => {
    const pose = i % 3, legs = [0, -18, 18][pose];
    return `<g transform="translate(${pose * 512},${Math.floor(i / 3) * 512 + 128})"><circle cx="256" cy="120" r="44" fill="#f2c59a"/>
      <rect x="120" y="200" width="272" height="110" rx="30" fill="#8a5a33"/><rect x="${150 + legs}" y="300" width="24" height="68" fill="#5a3a22"/><rect x="${338 - legs}" y="300" width="24" height="68" fill="#5a3a22"/></g>`;
  }).join('');
  return {
    body: await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536">${body}</svg>`)).png().toBuffer(),
    mount: await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1536" height="2048">${mount}</svg>`)).png().toBuffer(),
  };
}

test('a ride outfit builds a wider travelling atlas that keeps walking frame names and size', async ({ page }) => {
  const art = await sheets();
  await page.route('**/api/skin-studio/assets/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/manifest')) return route.fulfill({ json: { format: 2, locomotion: 'ride' } });
    return route.fulfill({ contentType: 'image/png', body: path.endsWith('/mount') ? art.mount : art.body });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  const key = await page.evaluate(id => (window as any).skinPreview.render(id, true), skinId);
  await expect.poll(() => page.evaluate(k => (window as any).skinPreview.scene.textures.exists(k + '^mount'), key)).toBe(true);
  const atlas = await page.evaluate(k => {
    const preview = (window as any).skinPreview, scene = preview.scene, mount = scene.textures.get(k + '^mount'), body = scene.textures.get(k);
    const walk = scene.anims.get(k + '^mount-walk-left');
    return { mountWidth: mount.get('left-1').realWidth, mountHeight: mount.get('left-1').realHeight, bodyWidth: body.get('left-1').realWidth,
      bodyHeight: body.get('left-1').realHeight, walk: walk.frames.length, idle: scene.anims.get(k + '^mount-idle-down').frames.length };
  }, key);
  expect(atlas.mountWidth).toBe(atlas.bodyWidth * 2); expect(atlas.mountHeight).toBe(atlas.bodyHeight * 4 / 3);
  expect(atlas.walk).toBe(6); expect(atlas.idle).toBe(4);
  await page.evaluate(k => { (window as any).skinPreview.key = k + '^mount'; }, key);
  const poses = await page.evaluate(() => ['left-6', 'left-1', 'left-4'].map(frame => JSON.stringify((window as any).skinPreview.pixels(frame))));
  expect(new Set(poses).size).toBe(3);
  // The travelling atlas belongs to its outfit: it stays while the outfit is in the hall and goes with it.
  expect(await page.evaluate(k => { const scene = (window as any).skinPreview.scene; return scene.textures.exists(k + '^mount'); }, key)).toBe(true);
});

test('an old outfit without a travelling sheet keeps walking', async ({ page }) => {
  const art = await sheets();
  await page.route('**/api/skin-studio/assets/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/manifest')) return route.fulfill({ json: { format: 1, locomotion: 'walk' } });
    if (path.endsWith('/mount')) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: 'image/png', body: art.body });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  const key = await page.evaluate(id => (window as any).skinPreview.render(id, true), skinId);
  await page.waitForTimeout(800);
  expect(await page.evaluate(k => (window as any).skinPreview.scene.textures.exists(k + '^mount'), key)).toBe(false);
});

for (const level of [9, 20]) test(`the travel picker of a free level reward at level ${level}`, async ({ page }) => {
  let sent: any;
  const options = (['walk', 'ride', 'drive', 'hover'] as const).map((id, i) => ({ id, unlockLevel: [1, 10, 20, 30][i], unlocked: level >= [1, 10, 20, 30][i] }));
  await page.route('**/api/skin-studio**', async route => {
    if (route.request().url().includes('/assets/')) { await route.abort(); return; }
    if (route.request().method() === 'POST') sent = route.request().postDataJSON();
    await route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, wardrobe: [], equippedId: null,
      freeGenerations: sent ? [] : [{ id: grantId, level: 10, remaining: 1 }], travel: { level, options },
      job: sent ? { id: sent.id, prompt: sent.prompt, state: 'reserving', variantCount: 2, variants: [], error: '', ...(sent.locomotion ? { locomotion: sent.locomotion } : {}) } : null } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  await openAtelier(page);
  const picker = page.locator('.skin-travel');
  await expect(picker).toBeVisible();
  await expect(picker.locator('legend')).toHaveText('Как передвигается');
  await expect(picker.getByRole('radio', { name: /Пешком/ })).toBeChecked();
  await expect(picker.getByRole('radio', { name: /Полёт/ })).toBeDisabled();
  await expect(picker.locator('[data-locomotion="hover"] .skin-travel-lock')).toHaveText('С 30 уровня');
  if (level < 10) await expect(picker.getByRole('radio', { name: /Верхом/ })).toBeDisabled();
  else await picker.locator('[data-locomotion="drive"]').click();
  await page.getByLabel('Опиши новый образ').fill('Ковбой в широкой шляпе');
  await page.getByRole('button', { name: 'Создать бесплатно', exact: true }).click();
  await expect.poll(() => !!sent).toBe(true);
  expect(sent.rewardGrantId).toBe(grantId);
  if (level < 10) expect(sent.locomotion).toBeUndefined(); else expect(sent.locomotion).toBe('drive');
  await expect(picker).toBeHidden();
});

test('a paid order has no travel picker', async ({ page }) => {
  await page.route('**/api/skin-studio**', route => route.request().url().includes('/assets/') ? route.abort()
    : route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, wardrobe: [], equippedId: null, freeGenerations: [],
      travel: { level: 40, options: [] }, job: null } }));
  await page.goto('/tests/fixtures/skin-studio.html');
  await openAtelier(page);
  await expect(page.getByRole('button', { name: 'Создать за $1', exact: true })).toBeVisible();
  await expect(page.locator('.skin-travel')).toBeHidden();
});

test('a marching outfit shows its gait on the card and walks with it in the fitting room', async ({ page }) => {
  const art = await sheets(), jobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const cards = [{ id: skinId, jobId, prompt: 'Индийский солдат марширует', createdAt: Date.now(), gait: 'march' }];
  await page.route('**/api/skin-studio**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/manifest')) return route.fulfill({ json: { format: 1, locomotion: 'walk', gait: 'march' } });
    if (path.includes('/assets/')) return route.fulfill({ contentType: 'image/png', body: art.body });
    return route.fulfill({ json: { theme: SKIN_THEME, priceUnits: SKIN_OFFERS.atelier.priceUnits, variantCount: 2, enabled: true, wardrobe: [], equippedId: null,
      job: { id: jobId, prompt: 'Индийский солдат марширует', state: 'ready', error: '', createdAt: Date.now(), variants: cards } } });
  });
  await page.goto('/tests/fixtures/skin-studio.html');
  await openAtelier(page);
  await expect(page.locator('.skin-card-gait')).toHaveText('Походка: Строевой шаг');
  await page.getByRole('button', { name: 'Примерить вариант 1' }).click();
  await expect(page.getByLabel('Площадка для примерки скина')).toHaveAttribute('data-gait', 'march', { timeout: 10000 });
});
