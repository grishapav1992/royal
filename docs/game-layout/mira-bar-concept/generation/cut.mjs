// Cuts the 5x2 symbol sheet into webp icons by connected opaque shapes and converts the backdrop.
// Usage: node cut.mjs <symbols.png> <backdrop.png> <out-dir>
import sharp from "sharp";
const [, , sheet, backdrop, out] = process.argv;
const names = ['shaker', 'bell', 'cocktail', 'whisky', 'wine', 'beer', 'lemon', 'mint', 'cherry', 'ice'];
const img = sharp(sheet);
const { width, height } = await img.metadata();
const cw = width / 5, ch = height / 2;
const raw = await sharp(sheet).ensureAlpha().raw().toBuffer();
const stats = [];
// Segment the sheet into connected opaque shapes and give each shape to the grid cell holding its centre.
const W = width, H = height, mask = new Uint8Array(W * H), label = new Int32Array(W * H).fill(-1);
for (let i = 0; i < W * H; i++) mask[i] = raw[i * 4 + 3] >= 150 ? 1 : 0;
const comps = [];
for (let i = 0; i < W * H; i++) {
  if (!mask[i] || label[i] >= 0) continue;
  const id = comps.length, stack = [i]; label[i] = id;
  let n = 0, sx = 0, sy = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
  while (stack.length) {
    const p = stack.pop(), x = p % W, y = (p / W) | 0;
    n++; sx += x; sy += y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    for (const q of [p - 1, p + 1, p - W, p + W]) {
      if (q < 0 || q >= W * H || !mask[q] || label[q] >= 0) continue;
      if ((q === p - 1 && x === 0) || (q === p + 1 && x === W - 1)) continue;
      label[q] = id; stack.push(q);
    }
  }
  comps.push({ id, n, cx: sx / n, cy: sy / n, x0, y0, x1, y1 });
}
const big = comps.filter(c => c.n >= 1500);
for (let i = 0; i < 10; i++) {
  const col = i % 5, row = Math.floor(i / 5);
  const mine = big.filter(c => Math.floor(c.cx / cw) === col && Math.floor(c.cy / ch) === row);
  const ids = new Set(mine.map(c => c.id));
  const x0 = Math.min(...mine.map(c => c.x0)), y0 = Math.min(...mine.map(c => c.y0));
  const x1 = Math.max(...mine.map(c => c.x1)), y1 = Math.max(...mine.map(c => c.y1));
  const w = x1 - x0 + 1, h = y1 - y0 + 1, cell = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y0 + y) * W + x0 + x, d = (y * w + x) * 4;
    if (ids.has(label[p])) { raw.copy(cell, d, p * 4, p * 4 + 4); }
  }
  await sharp(cell, { raw: { width: w, height: h, channels: 4 } }).resize(256, 256, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 88, alphaQuality: 95 }).toFile(`${out}/sym-${names[i]}.webp`);
  stats.push(`${names[i]} ${w}x${h} parts=${mine.length}`);
}
await sharp(backdrop).resize(1536, 1024).webp({ quality: 80 }).toFile(`${out}/backdrop.webp`);
console.log(stats.join('\n'));
