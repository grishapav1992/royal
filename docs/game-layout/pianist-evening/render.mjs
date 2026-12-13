// Renders the current code-drawn pianist large, as the reference for painted frames.
import { chromium } from 'playwright';
import fs from 'node:fs';
const out = new URL('./src/', import.meta.url).pathname;
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
await page.goto('http://localhost:5679/');
const shots = await page.evaluate(async () => {
  const { drawAvatar } = await import('/src/game/avatarArt.ts');
  const { DEFAULT_APPEARANCE, parseAppearance, serializeAppearance } = await import('/src/shared/appearance.ts');
  const a = parseAppearance(serializeAppearance({ ...DEFAULT_APPEARANCE, hair: 3, hairColor: 0, top: 5, topColor: 9, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 0 }));
  const result = {};
  const draw = (name, facing, frame, seated) => {
    const s = 16, canvas = document.createElement('canvas'); canvas.width = 32 * s; canvas.height = 48 * s;
    const c = canvas.getContext('2d'); c.scale(s, s); c.translate(0, 8); drawAvatar(c, a, facing, frame, seated); result[name] = canvas.toDataURL('image/png');
  };
  for (const f of ['down', 'left', 'right', 'up']) { draw(`${f}-stand`, f, 6, false); draw(`${f}-sit`, f, 6, true); }
  draw('up-play', 'up', 30, true);
  return result;
});
for (const [name, url] of Object.entries(shots)) fs.writeFileSync(out + name + '.png', Buffer.from(url.split(',')[1], 'base64'));
await browser.close();
console.log(Object.keys(shots).join(' '));
