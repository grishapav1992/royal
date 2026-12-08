// HEATWAVE: more poses of the duo (second set, 8 December 2026). Same method as jobs.mjs: edits of duo.webp through
// the local a6api gateway (npm run a6api -- serve). node jobs-more.mjs <work dir> [id ...]
// <work dir>/input/duo.png is duo.webp scaled to 1024x1024. Paid requests; never retried automatically.
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const STYLE = 'Same glossy painterly modern crime-caper video game key-art style, same outline, colours, shading and pink and teal rim light as image 1. No weapons, no text, no letters, no logos, no brand names. Genuine fully transparent background, no floor, no shadow, no glow, no checkerboard, nothing else in the image.';
const DUO_KEEP = 'Keep EXACTLY the same canvas size, waist-up framing, scale and position as image 1: both heads, hair and shoulders stay in nearly the same place. The same two adults, same faces, same hair, same clothes fully as in image 1 (her cropped denim jacket over the coral tank top, his open teal floral shirt over the white tee and gold chain). ' + STYLE;
const duo = change => ({image: 'duo.png', size: '1024x1024', prompt: `Image 1 is a waist-up illustration of two original fictional outlaw characters, a woman (left) and a man (right), standing shoulder to shoulder. Repaint this same image with ONLY this change: ${change} ${DUO_KEEP}`});

export const JOBS = {
  'duo-wait': duo('suspense: both lean slightly forward toward the viewer and hold their breath, eyes wide and fixed on something just below the viewer, lips pressed together; the woman holds her crossed fingers up at chest height; the man grips the strap of the duffel bag on his shoulder.'),
  'duo-small': duo('a small pleasant win: the woman gives the viewer a playful wink with a half smile; the man nods with a satisfied smirk and gives a small thumbs up at chest height, the duffel bag still over his shoulder.'),
  'duo-miss': duo('a near miss: the woman rolls her eyes and clicks her tongue with a mildly annoyed half smile, arms folded; the man shrugs with his free palm turned up at waist height and a wry grimace, the duffel bag still over his shoulder.'),
  'duo-leave': duo('leaving with the loot: the man swings the duffel bag of cash higher up onto his shoulder with a cool confident grin; the woman puts on a pair of plain dark sunglasses with one hand and smiles calmly at the viewer.'),
  'duo-blink': duo('both have their eyes fully closed in a natural mid-blink. Nothing else changes at all: identical pose, hands, expressions, mouths and heads as image 1, only the eyelids are closed.'),
  'duo-bored': duo('waiting idly: the woman looks down at a smartphone held at chest height in her right hand with a bored face; the man covers a big yawn with his free hand, eyes half closed, the duffel bag still over his shoulder.'),
};

const run = (dir, id, job) => new Promise(done => {
  const args = ['-sS', '-m', '335', 'http://127.0.0.1:8766/v1/images/edits', '-H', 'Authorization: Bearer royal-local',
    '-F', 'model=gpt-image-2.6-flare', '-F', `size=${job.size}`, '-F', 'quality=high', '-F', 'background=transparent', '-F', 'output_format=png', '-F', 'n=1', '-F', 'response_format=b64_json',
    '-F', `image[]=@${path.join(dir, 'input', job.image)}`, '--form-string', 'prompt=' + job.prompt,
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
  if (!dir) throw new Error('Usage: node jobs-more.mjs <work dir> [id ...]');
  fs.mkdirSync(path.join(dir, 'raw'), {recursive: true});
  const queue = Object.entries(JOBS).filter(([id]) => wanted.length ? wanted.includes(id) : !fs.existsSync(path.join(dir, 'raw', `${id}.json`)));
  console.log('jobs', queue.length);
  const worker = async () => { while (queue.length) { const [id, job] = queue.shift(); await run(dir, id, job); } };
  await Promise.all([worker(), worker()]);
}
