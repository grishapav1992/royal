// fit(ref, pose): the scale and shift that best match the pose to the reference on the lower part of the picture
// (torsos and jeans, which the poses keep), by grey level difference on 180 px copies. Returns {s, dx, dy} in 180 px units.
const path = require('node:path');
const sharp = require(path.resolve('node_modules/sharp'));
const N = 180, FROM = Math.round(N * 0.5);
const grey = async (input, size) => sharp(input).resize(size, size).flatten({ background: '#808080' }).greyscale().raw().toBuffer();
module.exports = async function fit(ref, pose) {
  const a = await grey(ref, N); let best = { e: Infinity };
  for (let s = 0.9; s <= 1.101; s += 0.01) {
    const size = Math.round(N * s), b = await grey(pose, size);
    for (let dx = -10; dx <= 10; dx++) for (let dy = -10; dy <= 10; dy++) {
      const ox = Math.round((N - size) / 2 + dx), oy = Math.round((N - size) / 2 + dy); let e = 0, n = 0;
      for (let y = FROM; y < N; y++) for (let x = 0; x < N; x++) {
        const sx = x - ox, sy = y - oy;
        if (sx < 0 || sy < 0 || sx >= size || sy >= size) continue;
        e += Math.abs(a[y * N + x] - b[sy * size + sx]); n++;
      }
      e /= n;
      if (e < best.e) best = { e: +e.toFixed(2), s: +s.toFixed(2), dx, dy };
    }
  }
  return best;
};
if (require.main === module) (async () => { const [ref, ...poses] = process.argv.slice(2); for (const p of poses) console.log(path.basename(p), JSON.stringify(await module.exports(ref, p))); })();
