// HEATWAVE redesign art, 8 December 2026: the goth Iskra poses and the new convertible and watch symbols.
// Edits through the local a6api gateway (npm run a6api -- serve). node jobs-final.mjs <work dir> [id ...]
// <work dir>/input: hacker-goth.png (1024x1536, the approved goth Iskra on a transparent canvas),
// ref-diamond.png and ref-gold.png (current reel symbols scaled to 1024, used as style references).
// Paid requests; never retried automatically.
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const STYLE = 'Same glossy painterly modern crime-caper video game key-art style, same outline, colours, shading and pink and teal rim light as image 1. No weapons, no text, no letters, no logos, no brand names. Genuine fully transparent background, no floor, no shadow, no glow, no checkerboard, nothing else in the image.';
const CREW_KEEP = 'Keep EXACTLY the same canvas size, scale and position as image 1: full body, the head at the same height and the feet standing on the same ground line. The same adult, same face, same hair, same make-up, same clothes, fully clothed and non-sexualized. ' + STYLE;
const HACKER = 'a young adult woman hacker with an original goth look: a short choppy black bob with blunt bangs, dark plum lipstick, winged eyeliner, small silver piercings, a black choker, a black oversized zipped hoodie with thin teal trim, black cargo pants with a small wallet chain and black platform boots';
const crew = change => ({images: ['hacker-goth.png'], size: '1024x1536', prompt: `Image 1 is a full-body illustration of an original fictional heist crew member: ${HACKER}. Repaint this same character with ONLY this pose change: ${change} ${CREW_KEEP}`});
const SYMBOL = 'Images 1 and 2 are two reel symbols of one slot machine game. Draw ONE new reel symbol in exactly the same rendering: rich glossy 3D game-icon look, the same camera height, outline, lighting, saturation and pink and teal neon rim light. The object is centered and fills about 80 percent of the square canvas. Fully original design: no recognisable real product, no badge, no emblem, no logo, no text, no letters, no numbers. Genuine fully transparent background, no floor, no shadow, no glow, no checkerboard, nothing else in the image.';
const symbol = what => ({images: ['ref-diamond.png', 'ref-gold.png'], size: '1024x1024', prompt: `${SYMBOL} The new symbol: ${what}`});

export const JOBS = {
  'hacker-goth-ready': crew('she holds the open laptop in both hands in front of her chest, the screen glowing teal on her face, and looks down at it with a focused determined look.'),
  'hacker-goth-skill': crew('she lifts the open laptop up to chin height on her left forearm and taps the keyboard with her right hand, a triumphant grin, her face lit by the bright teal screen.'),
  'sym-car': symbol('a generic retro convertible car in hot pink, seen in three-quarter front view, rounded friendly 1980s body with chrome bumpers and white-wall tyres, two round headlights and a plain mesh grille without any emblem, no number plate.'),
  'sym-watch': symbol('a generic gold wristwatch in three-quarter view, round polished gold case, deep teal dial with simple gold stick markers and gold hands, a short brown leather strap; the dial is plain with no logo, no crown symbol, no words and no numerals.'),
};

const run = (dir, id, job) => new Promise(done => {
  const args = ['-sS', '-m', '335', 'http://127.0.0.1:8766/v1/images/edits', '-H', 'Authorization: Bearer royal-local',
    '-F', 'model=gpt-image-2.6-flare', '-F', `size=${job.size}`, '-F', 'quality=high', '-F', 'background=transparent', '-F', 'output_format=png', '-F', 'n=1', '-F', 'response_format=b64_json',
    ...job.images.flatMap(image => ['-F', `image[]=@${path.join(dir, 'input', image)}`]), '--form-string', 'prompt=' + job.prompt,
    '-o', path.join(dir, 'raw', `${id}.json`), '-w', '%{http_code} %{time_total}'];
  const start = Date.now();
  execFile('curl', args, {maxBuffer: 1 << 20}, (error, stdout) => {
    let note = error ? String(error.message).slice(0, 160) : stdout;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, 'raw', `${id}.json`), 'utf8')), d = j.data?.[0];
      if (d?.b64_json) { fs.writeFileSync(path.join(dir, 'raw', `${id}.png`), Buffer.from(d.b64_json, 'base64')); note += ' b64'; }
      else if (d?.url) { fs.writeFileSync(path.join(dir, 'raw', `${id}.url`), d.url); note += ' url'; }
      else note += ' ' + JSON.stringify(j).slice(0, 200);
    } catch { note += ' unreadable'; }
    console.log(id, note, Math.round((Date.now() - start) / 1000) + 's');
    done();
  });
});

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const [dir, ...wanted] = process.argv.slice(2);
  if (!dir) throw new Error('Usage: node jobs-final.mjs <work dir> [id ...]');
  fs.mkdirSync(path.join(dir, 'raw'), {recursive: true});
  const queue = Object.entries(JOBS).filter(([id]) => wanted.length ? wanted.includes(id) : !fs.existsSync(path.join(dir, 'raw', `${id}.json`)));
  console.log('jobs', queue.length);
  const worker = async () => { while (queue.length) { const [id, job] = queue.shift(); await run(dir, id, job); } };
  await Promise.all([worker(), worker()]);
}
