// Renders the remaining NPCs large from the game's own code: front, right profile, back, and a work pose or sitting.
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
  const { createStreetMascotTexture } = await import('/src/game/streetResidentArt.ts');
  const { DEFAULT_APPEARANCE, parseAppearance, serializeAppearance } = await import('/src/shared/appearance.ts');
  const outfit = p => serializeAppearance({ ...DEFAULT_APPEARANCE, ...p });
  const street = id => STREET_RESIDENTS.find(r => r.id === id).appearance;
  const LIST = {
    gardener: [outfit({ skinTone: 1, hair: 0, hairColor: 5, facialHair: 1, top: 0, topColor: 3, bottom: 0, bottomColor: 10, shoes: 1, shoeColor: 10, hat: 3, accessoryColor: 3 }), 'can'],
    hostess: [outfit({ gender: 1, skinTone: 1, hair: 6, hairColor: 3, top: 5, topColor: 11, bottom: 2, bottomColor: 9, shoes: 1, shoeColor: 11, earrings: 1, accessoryColor: 2, makeup: 2, makeupColor: 1 })],
    sommelier: [outfit({ skinTone: 4, hair: 7, facialHair: 1, hairColor: 0, top: 0, topColor: 8, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 11 }), 'tray-flutes'],
    'hall-doorman': [outfit({ skinTone: 2, hair: 0, hairColor: 1, facialHair: 1, top: 5, topColor: 11, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, hat: 3, accessoryColor: 11 })],
    dancer: [outfit({ skinTone: 1, hair: 3, hairColor: 2, top: 5, topColor: 9, bottom: 0, bottomColor: 9, shoes: 1, shoeColor: 9, necklace: 2, accessoryColor: 8 })],
    'dancer-lady': [outfit({ gender: 1, skinTone: 0, hair: 6, hairColor: 4, top: 5, topColor: 7, bottom: 2, bottomColor: 7, shoes: 1, shoeColor: 7, earrings: 1, accessoryColor: 2, makeup: 2, makeupColor: 1 })],
    arkady: [street('doorman')], gosha: [street('taxi-driver')], lyonya: [street('tourist')],
  };
  return await new Promise(resolve => {
    const game = new Phaser.Game({ type: Phaser.CANVAS, width: 10, height: 10, banner: false, audio: { noAudio: true }, scene: { create() {
      const scene = this, out = {};
      for (const [name, [serialized, prop]] of Object.entries(LIST)) {
        const a = parseAppearance(serialized), s = 12, W = 32 * s, H = 48 * s;
        const canvas = document.createElement('canvas'); canvas.width = W * 4; canvas.height = H;
        const c = canvas.getContext('2d'); c.fillStyle = '#ffffff'; c.fillRect(0, 0, canvas.width, H);
        ['down', 'right', 'up'].forEach((f, i) => { c.save(); c.translate(i * W, 0); c.scale(s, s); c.translate(0, 8); drawAvatar(c, a, f, 6, false); c.restore(); });
        if (prop) {
          const key = createStaffTexture(scene, serialized, prop), tex = scene.textures.get(key), src = tex.getSourceImage(), fw = 96, fh = 144;
          c.imageSmoothingEnabled = false; c.drawImage(src, 7 * fw, 2 * fh, fw, fh, 3 * W - (fw * 4 - W) / 2, 0, fw * 4, fh * 4);
        } else { c.save(); c.translate(3 * W, 0); c.scale(s, s); c.translate(0, 8); drawAvatar(c, a, 'down', 6, true); c.restore(); }
        out[name] = canvas.toDataURL('image/png');
      }
      const mk = createStreetMascotTexture(scene), mt = scene.textures.get(mk), ms = mt.getSourceImage();
      const m = document.createElement('canvas'); m.width = 200 * 4; m.height = 220 * 2; const mc = m.getContext('2d'); mc.fillStyle = '#fff'; mc.fillRect(0, 0, m.width, m.height);
      ['6', '1', '4'].forEach((f, i) => { const fr = mt.get(f); mc.drawImage(ms, fr.cutX, fr.cutY, fr.cutWidth, fr.cutHeight, i * 400, 0, 400, 440); });
      out.mascot = m.toDataURL('image/png');
      resolve(out); game.destroy(true);
    } } });
  });
});
for (const [n, u] of Object.entries(shots)) fs.writeFileSync(DIR + 'src/' + n + '-ref.png', Buffer.from(u.split(',')[1], 'base64'));
await browser.close();
console.log(Object.keys(shots).join(' '));
