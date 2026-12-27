import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = dirname(fileURLToPath(import.meta.url));
const require = createRequire(resolve(process.env.ROYAL_TOOL_ROOT || resolve(base, '../../..'), 'package.json'));
const { build } = require('esbuild');
const sharp = require('sharp');
const path = name => resolve(base, name);
const read = name => readFile(path(name), 'utf8');
const fontRoot = '../../../public/assets/heatwave/fonts/';
const assets = {};
for (const name of ['street', 'pieces', 'sign']) {
  const img = sharp(path('generation/' + name + '.png'));
  const packed = await img.webp({quality: 92, alphaQuality: 100}).toBuffer();
  assets[name] = 'data:image/webp;base64,' + packed.toString('base64');
}
let css = await read('prototype/style.css');
for (const part of ['latin', 'cyrillic']) {
  const data = await readFile(path(fontRoot + 'oswald-' + part + '.woff2'));
  css = css.replace('@'+part+'@', 'data:font/woff2;base64,' + data.toString('base64'));
}
const js = (await build({entryPoints:[path('prototype/app.ts')], bundle:true, write:false,
  target:'es2022', charset:'utf8', format:'iife', define:{ ART: JSON.stringify(assets) }})).outputFiles[0].text;
const license = await read(fontRoot+'OSWALD-LICENSE.txt');
const page = (await read('prototype/index.html')).replace('/* style */', () => css)
  .replace('/* script */', () => js).replace('<!-- license -->', () => '<!-- '+license.replaceAll('--', '==')+' -->');
const out = process.argv[2] || path('../../../artifacts/work/dead-or-gold/dead-or-gold.html');
await writeFile(out, page);
console.log(out);
