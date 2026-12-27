/**
 * Measures every painted pose of Mira once and writes `src/game/miraFrames.ts`.
 * The club used to read all seven sheets pixel by pixel on every entry, about 40 % of the time to build the first floor.
 * Run after changing a sheet: `node --import tsx scripts/mira-frames.mjs`. `server-tests/mira-frames.test.ts` keeps the table honest.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { MIRA_ATLASES } from '../src/game/miraAnimation.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** `[left, top, width, height]` of the opaque part of each pose, row by row. */
export async function measureMira() {
  const sheets = {};
  for (const [atlas, spec] of Object.entries(MIRA_ATLASES)) {
    const { data, info: { width, height } } = await sharp(path.join(root, 'public/assets/royal-bar/v3', spec.file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    // The wipe sheet packs matching body and hand tiles in two halves.
    const bodyHeight = 'contactGround' in spec ? height / 2 : height, frames = [];
    for (let row = 0; row < spec.rows; row++) for (let col = 0; col < spec.columns; col++) {
      const x0 = Math.floor(col * width / spec.columns), x1 = Math.floor((col + 1) * width / spec.columns);
      const y0 = Math.floor(row * bodyHeight / spec.rows), y1 = Math.floor((row + 1) * bodyHeight / spec.rows);
      let left = x1, top = y1, right = x0, bottom = y0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (data[(y * width + x) * 4 + 3] > 200) {
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      if (right <= left || bottom <= top) throw new Error(`Empty painted Mira frame: ${atlas} ${frames.length}`);
      frames.push([left, top, right - left + 1, bottom - top + 1]);
    }
    sheets[atlas] = { width, height, frames };
  }
  return sheets;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sheets = await measureMira();
  const body = Object.entries(sheets).map(([atlas, { width, height, frames }]) => `  ${atlas}: { width: ${width}, height: ${height}, frames: ${JSON.stringify(frames)} },`).join('\n');
  fs.writeFileSync(path.join(root, 'src/game/miraFrames.ts'), `import type { MiraAtlas } from './miraAnimation';

/** Written by \`scripts/mira-frames.mjs\`; do not edit by hand. Each pose is \`[left, top, width, height]\` of its opaque part. */
export const MIRA_FRAMES: Record<MiraAtlas, { width: number; height: number; frames: readonly (readonly [number, number, number, number])[] }> = {
${body}
};
`);
  console.log(Object.entries(sheets).map(([k, v]) => `${k} ${v.frames.length}`).join(', '));
}
