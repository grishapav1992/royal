// Removes a painted grey and white checkerboard that the provider sometimes returns instead of transparency.
// node uncheck.cjs in.png out.png : flood fill from the border over light neutral pixels, then a one pixel soft edge.
const sharp = require(require('node:path').resolve('node_modules/sharp'));
(async () => {
  const [input, output] = process.argv.slice(2);
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, bg = new Uint8Array(W * H);
  const neutral = p => { const i = p * 4, r = data[i], g = data[i + 1], b = data[i + 2];
    return Math.max(r, g, b) - Math.min(r, g, b) <= 14 && (r + g + b) / 3 >= 150; };
  const stack = [];
  for (let x = 0; x < W; x++) stack.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) stack.push(y * W, y * W + W - 1);
  while (stack.length) {
    const p = stack.pop();
    if (bg[p] || !neutral(p)) continue;
    bg[p] = 1;
    const x = p % W, y = (p / W) | 0;
    if (x > 0) stack.push(p - 1); if (x < W - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - W); if (y < H - 1) stack.push(p + W);
  }
  let removed = 0;
  for (let p = 0; p < W * H; p++) {
    if (bg[p]) { data[p * 4 + 3] = 0; removed++; continue; }
    const x = p % W, y = (p / W) | 0;
    const edge = (x > 0 && bg[p - 1]) || (x < W - 1 && bg[p + 1]) || (y > 0 && bg[p - W]) || (y < H - 1 && bg[p + W]);
    if (edge) data[p * 4 + 3] = Math.round(data[p * 4 + 3] * 0.5);
  }
  await sharp(data, { raw: info }).png().toFile(output);
  console.log(output, 'removed', (removed / (W * H)).toFixed(3));
})();
