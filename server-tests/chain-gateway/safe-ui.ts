// Run the actual standalone demo under Chrome, separately from the service tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('local device signs a payout and controls the real test module at phone and desktop sizes', { timeout: 90_000 }, async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'royal-safe-ui-'));
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/crypto-gateway/safe-demo.ts'], {
    env: { ...process.env, NODE_ENV: 'test', TMPDIR: tmp }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exit = once(child, 'exit');
  let chrome: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  t.after(async () => {
    try {
      child.kill('SIGINT');
      assert.equal((await exit)[0], 0);
      assert.deepEqual((await readdir(tmp)).filter(name => name.startsWith('royal-pg-')), []);
    } finally {
      await chrome?.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });
  const [chunk] = await Promise.race([once(child.stdout, 'data'), exit.then(() => { throw Error('Demo exited before startup'); })]);
  const demo = { origin: String(chunk).match(/http:\/\/127\.0\.0\.1:[0-9]+/)![0] };
  const browser = chrome = await chromium.launch({ channel: 'chrome' });
  const external: string[] = [], errors: string[] = [];
  assert.equal((await fetch(demo.origin + '/local', { method: 'POST' })).status, 403);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', e => errors.push(e.name));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === demo.origin) return route.continue();
    external.push(new URL(route.request().url()).hostname);
    return route.abort();
  });
  const click = (id: string) => page.locator('#' + id).click({ timeout: 8000 });
  const text = (id: string, value: string) => expect(page.locator('#' + id)).toHaveText(value, { timeout: 10_000 });
  const fit = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.goto(demo.origin);
  await text('badge', 'Выплаты открыты');
  await click('request');
  await text('reserved', '10 USDC');
  await fit();
  const shot = async (size: string) => {
    if (process.env.ROYAL_SAFE_SCREENSHOTS === '1') await page.screenshot({ path: 'artifacts/work/crypto-safe/' + size + '.png' });
  };
  await shot('phone');
  await click('pause');
  await text('badge', 'Выплаты на паузе');
  await expect(page.locator('#approve')).toBeDisabled();
  await text('reserved', '10 USDC');
  await page.locator('#max').fill('0');
  await click('schedule');
  await expect(page.locator('#notice')).toContainText('по возрастанию');
  await page.locator('#max').fill('100');
  await click('schedule');
  await expect(page.locator('#apply')).toBeDisabled();
  await click('advance');
  await expect(page.locator('#apply')).toBeEnabled();
  await click('apply');
  await text('badge', 'Выплаты открыты');
  await expect(page.locator('#max')).toHaveValue('100');
  // A new contract limit below the pending withdrawal must keep the original reserve and still permit a refund.
  await page.locator('#max').fill('5');
  await click('schedule');
  await click('advance');
  await click('apply');
  await expect(page.locator('#max')).toHaveValue('5');
  await expect(page.locator('#restricted')).toContainText('вне лимитов');
  await expect(page.locator('#approve')).toBeDisabled();
  await text('paid', '0 USDC');
  await text('reserved', '10 USDC');
  await click('refund');
  await text('reserved', '0 USDC');
  await expect(page.locator('#request')).toBeDisabled();
  await page.locator('#max').fill('100');
  await click('schedule');
  await click('advance');
  await click('apply');
  await click('request');
  await click('approve');
  await text('paid', '10 USDC');
  await text('reserved', '0 USDC');
  await text('treasury', '1990 USDC');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#player').fill('250');
  await click('schedule');
  await expect(page.locator('#proposal')).toContainText('250 USDC');
  await page.evaluate(() => scrollTo(0, 0));
  await fit();
  await shot('desktop');
  await click('cancel');
  await expect(page.locator('#future')).toBeHidden();
  await expect(page.locator('#player')).toHaveValue('1000');
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
});
