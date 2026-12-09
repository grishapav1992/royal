// Cuts the generated sheets into prototype assets.
// node slice.cjs : reads generation/source/*.webp, writes prototype/assets/*.webp.
// sharp comes from node_modules or from the SHARP environment variable (path to the package).
const path = require('node:path');
const sharp = require(process.env.SHARP || path.resolve('node_modules/sharp'));
const here = __dirname, src = path.join(here, 'generation/source'), out = path.join(here, 'prototype/assets');
require('node:fs').mkdirSync(out, { recursive: true });

// Removes the faint haze the provider paints around figures and trims to the visible box.
async function cut(file, box, name, size, floor = 40) {
  const { data, info } = await sharp(path.join(src, file)).extract(box).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    const i = (y * info.width + x) * 4 + 3;
    if (data[i] < floor) { data[i] = 0; continue; }
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) throw Error(`${name}: empty cell`);
  const pad = 4, left = Math.max(0, x0 - pad), top = Math.max(0, y0 - pad);
  await sharp(data, { raw: info })
    .extract({ left, top, width: Math.min(info.width - left, x1 - x0 + 1 + 2 * pad), height: Math.min(info.height - top, y1 - y0 + 1 + 2 * pad) })
    .resize(size, size, { fit: 'inside' }).webp({ quality: 88, alphaQuality: 90 }).toFile(path.join(out, name + '.webp'));
  console.log(name, { x0, y0, x1, y1 });
}

// Cuts one cell of a grid sheet whose figures overhang their cells: the box is widened by
// `grow` pixels, and only pixels of connected shapes whose centre lies inside the cell are kept.
async function gridCut(file, cols, rows, index, name, size, grow = 90) {
  const { data, info } = await sharp(path.join(src, file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, label = new Int32Array(W * H).fill(-1), sx = [], sy = [], n = [];
  for (let p = 0; p < W * H; p++) {
    if (label[p] >= 0 || data[p * 4 + 3] < 40) continue;
    const id = n.length; n.push(0); sx.push(0); sy.push(0); const stack = [p]; label[p] = id;
    while (stack.length) { const q = stack.pop(), x = q % W, y = (q / W) | 0; n[id]++; sx[id] += x; sy[id] += y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy, r = Y * W + X;
        if (X >= 0 && X < W && Y >= 0 && Y < H && label[r] < 0 && data[r * 4 + 3] >= 40) { label[r] = id; stack.push(r); } } }
  }
  const cw = W / cols, ch = H / rows, cx = index % cols, cy = Math.floor(index / cols);
  const inside = id => { const x = sx[id] / n[id], y = sy[id] / n[id]; return x >= cx * cw && x < (cx + 1) * cw && y >= cy * ch && y < (cy + 1) * ch; };
  const left = Math.max(0, Math.round(cx * cw - grow)), top = Math.max(0, Math.round(cy * ch - grow));
  const right = Math.min(W, Math.round((cx + 1) * cw + grow)), bottom = Math.min(H, Math.round((cy + 1) * ch + grow));
  const w = right - left, h = bottom - top, part = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = (y + top) * W + x + left, o = (y * w + x) * 4;
    if (label[p] >= 0 && inside(label[p])) data.copy(part, o, p * 4, p * 4 + 4); }
  const tmp = path.join(out, '.cell.png');
  await sharp(part, { raw: { width: w, height: h, channels: 4 } }).png().toFile(tmp);
  await cut(path.relative(src, tmp), { left: 0, top: 0, width: w, height: h }, name, size);
  require('node:fs').unlinkSync(tmp);
}

(async () => {
  for (const bg of ['hall', 'bridge'])
    await sharp(path.join(src, bg + '.webp')).resize(1600).webp({ quality: 80 }).toFile(path.join(out, bg + '.webp'));
  await gridCut('thor.webp', 2, 1, 0, 'thor-idle', 900, 200);
  await gridCut('thor.webp', 2, 1, 1, 'thor-strike', 900, 200);
  const symbols = ['helm', 'horn', 'raven', 'shield', 'axe', 'rune-blue', 'rune-green', 'rune-violet', 'rune-amber', 'rune-red'];
  for (let i = 0; i < 10; i++) await gridCut('symbols.webp', 5, 2, i, 'sym-' + symbols[i], 240);
  await cut('emblem.webp', { left: 0, top: 0, width: 1254, height: 1254 }, 'emblem', 720);
  const specials = ['tree', 'orb-blue', 'orb-green', 'orb-violet', 'orb-red', 'orb-gold', 'bolt', 'shards'];
  for (let i = 0; i < 8; i++)
    await cut('specials.webp', { left: (i % 4) * 384, top: Math.floor(i / 4) * 512, width: 384, height: 512 }, specials[i] === 'tree' ? 'sym-tree' : specials[i], 240);
})().catch(e => { console.error(e); process.exit(1); });
