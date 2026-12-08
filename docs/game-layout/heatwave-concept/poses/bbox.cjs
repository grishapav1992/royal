// node bbox.cjs file... : alpha bounding box (alpha > 24) and size of each image.
const sharp = require(require('node:path').resolve('node_modules/sharp'));
module.exports = async function bbox(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++)
    if (data[(y * info.width + x) * 4 + 3] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { w: info.width, h: info.height, x0, y0, x1, y1 };
};
if (require.main === module) (async () => { for (const f of process.argv.slice(2)) console.log(f.split('/').pop(), JSON.stringify(await module.exports(f))); })();
