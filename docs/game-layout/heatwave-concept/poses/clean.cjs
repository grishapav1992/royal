// node clean.cjs in.png out.png minBrightness maxChroma : flood fill from the border over neutral light pixels.
const sharp = require(require('node:path').resolve('node_modules/sharp'));
(async () => {
  const [input, output, minB, maxC] = process.argv.slice(2);
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, bg = new Uint8Array(W * H);
  const ok = p => { const i = p * 4, r = data[i], g = data[i + 1], b = data[i + 2];
    return Math.max(r, g, b) - Math.min(r, g, b) <= +maxC && (r + g + b) / 3 >= +minB; };
  const st = [];
  for (let x = 0; x < W; x++) st.push(x); // bottom row not seeded: clothes reach the bottom edge
  for (let y = 0; y < H; y++) st.push(y * W, y * W + W - 1);
  while (st.length) { const p = st.pop(); if (bg[p] || !ok(p)) continue; bg[p] = 1;
    const x = p % W, y = (p / W) | 0;
    if (x > 0) st.push(p - 1); if (x < W - 1) st.push(p + 1); if (y > 0) st.push(p - W); if (y < H - 1) st.push(p + W); }
  // isolated specks fully surrounded by background become background too
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const p = y * W + x; if (bg[p]) continue;
    let n = 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const q = (Math.min(H-1,Math.max(0,y+dy))) * W + Math.min(W-1,Math.max(0,x+dx)); n += bg[q]; }
    if (n >= 22) bg[p] = 2; }
  let removed = 0;
  for (let p = 0; p < W * H; p++) if (bg[p]) { data[p * 4 + 3] = 0; removed++; }
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const p = y * W + x; if (bg[p]) continue;
    if (bg[p - 1] || bg[p + 1] || bg[p - W] || bg[p + W]) data[p * 4 + 3] = Math.min(data[p * 4 + 3], 150); }
  await sharp(data, { raw: info }).png().toFile(output);
  console.log('removed', (removed / (W * H)).toFixed(3));
})();
