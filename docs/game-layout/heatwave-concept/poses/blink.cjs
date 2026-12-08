// node blink.cjs idle.webp blink.png out.png : idle picture with only the eyes taken from the blink picture.
// Each face is aligned on its own (brows, nose, mouth around the eyes), then an elliptical feathered patch is copied.
const sharp = require(require('node:path').resolve('node_modules/sharp'));
const FACES = [ // full 900 px coordinates: eye patch centre and radii, and the box used to align the face
  { cx: 322, cy: 205, rx: 78, ry: 30, box: [240, 150, 170, 150] },  // woman
  { cx: 616, cy: 118, rx: 82, ry: 30, box: [530, 70, 180, 150] },   // man
];
(async () => {
  const [idleF, blinkF, out] = process.argv.slice(2);
  const raw = f => sharp(f).resize(900, 900).ensureAlpha().raw().toBuffer();
  const a = await raw(idleF), b = await raw(blinkF), W = 900;
  const lum = (buf, p) => buf[p * 4] * 0.3 + buf[p * 4 + 1] * 0.59 + buf[p * 4 + 2] * 0.11;
  for (const f of FACES) {
    const [bx, by, bw, bh] = f.box; let best = { e: Infinity };
    for (let dy = -14; dy <= 14; dy++) for (let dx = -14; dx <= 14; dx++) {
      let e = 0, n = 0;
      for (let y = by; y < by + bh; y += 2) for (let x = bx; x < bx + bw; x += 2) {
        if (((x - f.cx) / f.rx) ** 2 + ((y - f.cy) / f.ry) ** 2 < 1.2) continue; // skip the eyes themselves
        e += Math.abs(lum(a, y * W + x) - lum(b, (y + dy) * W + x + dx)); n++;
      }
      e /= n; if (e < best.e) best = { e, dx, dy };
    }
    console.log('face', f.cx, f.cy, JSON.stringify({ e: +best.e.toFixed(2), dx: best.dx, dy: best.dy }));
    for (let y = f.cy - f.ry - 2; y <= f.cy + f.ry + 2; y++) for (let x = f.cx - f.rx - 2; x <= f.cx + f.rx + 2; x++) {
      const d = Math.sqrt(((x - f.cx) / f.rx) ** 2 + ((y - f.cy) / f.ry) ** 2); if (d >= 1) continue;
      const w = d < 0.7 ? 1 : (1 - d) / 0.3, p = y * W + x, q = (y + best.dy) * W + x + best.dx;
      for (let c = 0; c < 3; c++) a[p * 4 + c] = Math.round(a[p * 4 + c] * (1 - w) + b[q * 4 + c] * w);
    }
  }
  await sharp(a, { raw: { width: 900, height: 900, channels: 4 } }).png().toFile(out);
})();
