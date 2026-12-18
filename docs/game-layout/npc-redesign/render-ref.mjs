// Renders each trial NPC large from the game's own code: front, right profile, back, and its work pose.
import { chromium } from 'playwright';
import fs from 'node:fs';
const DIR = new URL('.', import.meta.url).pathname;
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
for (let i = 0; i < 30; i++) { try { await page.goto('http://localhost:5711/'); break; } catch { await new Promise(r => setTimeout(r, 1000)); } }
const shots = await page.evaluate(async () => {
  const Phaser = (await import('/artifacts/work/npc-redesign/phaser-shim.ts')).default;
  const { drawAvatar } = await import('/src/game/avatarArt.ts');
  const { createStaffTexture } = await import('/src/game/staffPropArt.ts');
  const { STREET_RESIDENTS } = await import('/src/game/streetDetails.ts');
  const { DEFAULT_APPEARANCE, parseAppearance, serializeAppearance } = await import('/src/shared/appearance.ts');
  const outfit = p => serializeAppearance({ ...DEFAULT_APPEARANCE, ...p });
  const WAITER = outfit({ skinTone: 2, hair: 0, hairColor: 1, top: 0, topColor: 8, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 9 });
  const CLEANER = outfit({ skinTone: 3, hair: 6, hairColor: 2, gender: 1, top: 0, topColor: 4, bottom: 0, bottomColor: 5, shoes: 0, shoeColor: 8, hat: 3, accessoryColor: 4 });
  const JANITOR = STREET_RESIDENTS.find(r => r.id === 'janitor').appearance;
  return await new Promise(resolve => {
    const game = new Phaser.Game({ type: Phaser.CANVAS, width: 10, height: 10, banner: false, audio: { noAudio: true }, scene: { create() {
      const scene = this, out = {};
      const sheet = (name, serialized, staffKey) => {
        const a = parseAppearance(serialized), s = 12, W = 32 * s, H = 48 * s;
        const canvas = document.createElement('canvas'); canvas.width = W * 4; canvas.height = H;
        const c = canvas.getContext('2d'); c.fillStyle = '#ffffff'; c.fillRect(0, 0, canvas.width, H);
        ['down', 'right', 'up'].forEach((f, i) => { c.save(); c.translate(i * W, 0); c.scale(s, s); c.translate(0, 8); drawAvatar(c, a, f, 6, false); c.restore(); });
        if (staffKey) {
          const tex = scene.textures.get(staffKey), src = tex.getSourceImage(), fw = 96, fh = 144;
          c.imageSmoothingEnabled = false; c.drawImage(src, 7 * fw, 0, fw, fh, 3 * W - (fw * 4 - W) / 2, 0, fw * 4, fh * 4);
        } else { c.save(); c.translate(3 * W, 0); c.scale(s, s); c.translate(0, 8); drawAvatar(c, a, 'down', 6, true); c.restore(); }
        out[name] = canvas.toDataURL('image/png');
      };
      sheet('waiter', WAITER, createStaffTexture(scene, WAITER, 'tray-drinks'));
      sheet('cleaner', CLEANER, createStaffTexture(scene, CLEANER, 'mop'));
      sheet('janitor', JANITOR, null);
      resolve(out); game.destroy(true);
    } } });
  });
});
fs.mkdirSync(DIR + 'src', { recursive: true });
for (const [n, u] of Object.entries(shots)) fs.writeFileSync(DIR + 'src/' + n + '-ref.png', Buffer.from(u.split(',')[1], 'base64'));
await browser.close();
console.log(Object.keys(shots).join(' '));
