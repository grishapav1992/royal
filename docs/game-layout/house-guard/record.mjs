import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1200, height: 640 } });
await page.goto('http://localhost:5731/artifacts/work/guard-room/preview.html');
await page.waitForTimeout(3000);
const canvas = page.locator('canvas');
for (let i = 0; i < 40; i++) { await canvas.screenshot({ path: `gif/f${String(i).padStart(2,'0')}.png` }); await page.waitForTimeout(60); }
await browser.close();
