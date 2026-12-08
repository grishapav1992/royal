// Registers every frame to its outfit's base portrait: searches scale and shift that best match the
// background and body outside the face, then writes aligned 600x900 webp frames.
// node align.mjs <out-dir> [face-prefix]   (with a prefix: only those frames, appended to alignment.txt)
import { createRequire } from 'node:module';
import fs from 'node:fs';
const sharp = createRequire('/Users/grigory_pavlenko/Desktop/Рояль/package.json')('sharp');
const out = process.argv[2], only = process.argv[3];
fs.mkdirSync(out, { recursive: true });
const W = 200, H = 300;
const gray = async file => new Float32Array(await sharp(file).resize(W, H, { fit: 'fill' }).greyscale().raw().toBuffer());
// Face and arms change on purpose; compare the hair top, background, belly and legs.
const weight = new Float32Array(W * H).fill(1);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  if (y > 25 && y < 115 && x > 70 && x < 160) weight[y * W + x] = 0;
}
const sample = (img, x, y) => {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) return -1;
  const fx = x - x0, fy = y - y0, i = y0 * W + x0;
  return img[i] * (1 - fx) * (1 - fy) + img[i + 1] * fx * (1 - fy) + img[i + W] * (1 - fx) * fy + img[i + W + 1] * fx * fy;
};
const cost = (base, img, s, dx, dy) => {
  let sum = 0, n = 0;
  for (let y = 4; y < H - 4; y += 2) for (let x = 4; x < W - 4; x += 2) {
    const w = weight[y * W + x]; if (!w) continue;
    const v = sample(img, (x - W / 2 - dx) / s + W / 2, (y - H / 2 - dy) / s + H / 2);
    if (v < 0) continue;
    sum += Math.abs(v - base[y * W + x]); n++;
  }
  return sum / n;
};
const report = [];
for (const outfit of ['dress', 'noapron', 'lowered', 'lingerie']) {
  const baseFile = `base/${outfit}.png`, base = await gray(baseFile);
  await sharp(baseFile).resize(600, 900, { fit: 'fill' }).webp({ quality: 86 }).toFile(`${out}/${outfit}-base.webp`);
  const frames = fs.readdirSync('raw').filter(f => f.startsWith(outfit + '-') && f.endsWith('.png')).map(f => [f.slice(outfit.length + 1, -4), `raw/${f}`]);
  if (only) frames.splice(0, frames.length, ...frames.filter(([face]) => face.startsWith(only)));
  else if (outfit === 'dress') for (const r of ['brow', 'laugh', 'cold']) frames.push([r, `base/dress-${r}.webp`]);
  for (const [face, file] of frames) {
    const img = await gray(file);
    let best = { c: Infinity, s: 1, dx: 0, dy: 0 };
    for (let s = 0.94; s <= 1.0601; s += 0.01) for (let dx = -12; dx <= 12; dx += 1) for (let dy = -12; dy <= 12; dy += 1) {
      const c = cost(base, img, s, dx, dy); if (c < best.c) best = { c, s, dx, dy };
    }
    const fine = { ...best };
    for (let s = best.s - 0.008; s <= best.s + 0.0081; s += 0.002) for (let dx = best.dx - 1; dx <= best.dx + 1; dx += 0.25) for (let dy = best.dy - 1; dy <= best.dy + 1; dy += 0.25) {
      const c = cost(base, img, s, dx, dy); if (c < fine.c) Object.assign(fine, { c, s, dx, dy });
    }
    // Apply in 600x900 space: scale about the centre, then shift.
    const k = 600 / W, size = [Math.round(600 * fine.s), Math.round(900 * fine.s)];
    const left = Math.round(300 - size[0] / 2 + fine.dx * k), top = Math.round(450 - size[1] / 2 + fine.dy * k);
    const scaled = await sharp(file).resize(size[0], size[1], { fit: 'fill' }).png().toBuffer();
    const canvas = sharp(`${out}/${outfit}-base.webp`).resize(600, 900);
    const cropL = Math.max(0, -left), cropT = Math.max(0, -top);
    const piece = await sharp(scaled).extract({ left: cropL, top: cropT, width: Math.min(size[0] - cropL, 600 - Math.max(0, left)), height: Math.min(size[1] - cropT, 900 - Math.max(0, top)) }).png().toBuffer();
    await canvas.composite([{ input: piece, left: Math.max(0, left), top: Math.max(0, top) }]).webp({ quality: 86 }).toFile(`${out}/${outfit}-${face}.webp`);
    report.push(`${outfit}-${face} scale=${fine.s.toFixed(3)} dx=${(fine.dx * k).toFixed(1)}px dy=${(fine.dy * k).toFixed(1)}px cost=${fine.c.toFixed(1)}`);
  }
}
(only ? fs.appendFileSync : fs.writeFileSync)(`${out}/alignment.txt`, report.join('\n') + '\n');
console.log(report.join('\n'));
