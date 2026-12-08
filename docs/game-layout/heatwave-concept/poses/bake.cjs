// node bake.cjs <work dir> : writes public/assets/heatwave pose files from <work dir>/raw (or /fixed when present).
// Duo poses: the whole square canvas scaled to 900, as duo.webp. Crew poses: the same window as the source figure
// (input canvas rows 48..1488, so head height and scale match crew-*.webp), cropped to the figure width, 900 high.
const path = require('node:path'), fs = require('node:fs');
const sharp = require(path.resolve('node_modules/sharp'));
const OUT = 'public/assets/heatwave/';
(async () => {
  const dir = process.argv[2], pick = id => [path.join(dir, 'fixed', id + '.png'), path.join(dir, 'raw', id + '.png')].find(f => fs.existsSync(f));
  for (const id of ['duo-tip', 'duo-win', 'duo-raid']) {
    const file = pick(id); if (!file) { console.log('missing', id); continue; }
    // Scale and shift found by fit.cjs against duo.webp, so a cross-fade between poses does not jump.
    const base = await sharp(file).resize(900, 900).png().toBuffer(), f = await require(path.join(__dirname, 'fit.cjs'))(OUT + 'duo.webp', base);
    const size = Math.round(900 * f.s), ox = Math.round((900 - size) / 2 + f.dx * 5), oy = Math.round((900 - size) / 2 + f.dy * 5);
    const src = await sharp(base).resize(size, size).ensureAlpha().raw().toBuffer(), dst = Buffer.alloc(900 * 900 * 4);
    for (let y = 0; y < 900; y++) for (let x = 0; x < 900; x++) {
      const sx = x - ox, sy = y - oy;
      if (sx >= 0 && sy >= 0 && sx < size && sy < size) src.copy(dst, (y * 900 + x) * 4, (sy * size + sx) * 4, (sy * size + sx) * 4 + 4);
    }
    await sharp(dst, { raw: { width: 900, height: 900, channels: 4 } }).webp({ quality: 84, alphaQuality: 90 }).toFile(OUT + id + '.webp');
    console.log(id, JSON.stringify(f));
    console.log(id, fs.statSync(OUT + id + '.webp').size);
  }
  for (const who of ['hacker', 'driver', 'safecracker', 'muscle']) for (const pose of ['ready', 'skill']) {
    const id = `${who}-${pose}`, file = pick(id); if (!file) { console.log('missing', id); continue; }
    const img = sharp(file).ensureAlpha(), meta = await img.metadata();
    const scale = meta.width / 1024, height = Math.round(1440 * scale), box = await require(path.join(__dirname, 'bbox.cjs'))(file);
    // A head the model painted higher than the source moves the window up, the scale stays.
    const top = Math.max(0, Math.min(Math.round(48 * scale), box.y0 - 4));
    const { data, info } = await sharp(file).ensureAlpha().extract({ left: 0, top, width: meta.width, height: Math.min(height, meta.height - top) }).raw().toBuffer({ resolveWithObject: true });
    let x0 = info.width, x1 = -1;
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * 4 + 3] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; }
    const strip = await sharp(data, { raw: info }).extract({ left: x0, top: 0, width: x1 - x0 + 1, height: info.height }).png().toBuffer();
    await sharp(strip).resize({ height: 900 }).webp({ quality: 84, alphaQuality: 90 }).toFile(OUT + `crew-${id}.webp`);
    console.log(id, fs.statSync(OUT + `crew-${id}.webp`).size);
  }
})();
