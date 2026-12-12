// Renders the current code-drawn guard (src/game/SecurityGuard.ts createGuard) large, as the style reference.
import fs from 'node:fs';
import { transformSync } from 'esbuild';
import { chromium } from 'playwright';
const root = new URL('../../../', import.meta.url).pathname;
const src = fs.readFileSync(root + 'src/game/SecurityGuard.ts', 'utf8').split('\n');
const start = src.findIndex(l => l.startsWith('function createGuard'));
const end = src.findIndex((l, i) => i > start && l === '}');
const head = src.slice(0, start).filter(l => !l.startsWith('import'));
const code = transformSync([...head, ...src.slice(start, end + 1)].join('\n'), { loader: 'ts' }).code;
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
const shots = await page.evaluate(code => {
  const canvas = document.createElement('canvas');
  const scene = { textures: { exists: () => false, createCanvas: (k, w, h) => { canvas.width = w; canvas.height = h; return { context: canvas.getContext('2d'), add() {}, refresh() {} }; } } };
  new Function('scene', code + '\ncreateGuard(scene, LOOKS.security);')(scene);
  const W = 224, H = 288, out = {};
  const cut = (name, row, frame) => {
    const o = document.createElement('canvas'); o.width = W * 2; o.height = H * 2;
    const x = o.getContext('2d'); x.imageSmoothingEnabled = true;
    x.drawImage(canvas, (frame % 14) * W, (row * 2 + Math.floor(frame / 14)) * H, W, H, 0, 0, W * 2, H * 2);
    out[name] = o.toDataURL('image/png');
  };
  ['down', 'left', 'right', 'up'].forEach((d, r) => { cut(d + '-stand', r, 6); cut(d + '-walk', r, 1); });
  return out;
}, code);
fs.mkdirSync('src', { recursive: true });
for (const [n, u] of Object.entries(shots)) fs.writeFileSync('src/' + n + '.png', Buffer.from(u.split(',')[1], 'base64'));
await browser.close();
console.log(Object.keys(shots).join(' '));
