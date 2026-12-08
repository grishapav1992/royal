// HEATWAVE event poses: edits of the existing duo and crew art through the local a6api gateway (npm run a6api -- serve).
// node jobs.mjs <work dir> [id ...]   (no ids: every job whose output is missing). Paid requests; never retried automatically.
// <work dir>/input holds duo.png (1024 square) and hacker/driver/safecracker/muscle.png (1024x1536, figure 1440 high, top 48).
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const STYLE = 'Same glossy painterly modern crime-caper video game key-art style, same outline, colours, shading and pink and teal rim light as image 1. No weapons, no text, no letters, no logos, no brand names. Genuine fully transparent background, no floor, no shadow, no glow, no checkerboard, nothing else in the image.';
const DUO_KEEP = 'Keep EXACTLY the same canvas size, waist-up framing, scale and position as image 1: both heads, hair and shoulders stay in nearly the same place. The same two adults, same faces, same hair, same clothes fully as in image 1 (her cropped denim jacket over the coral tank top, his open teal floral shirt over the white tee and gold chain). ' + STYLE;
const CREW_KEEP = 'Keep EXACTLY the same canvas size, scale and position as image 1: full body, the head at the same height and the feet standing on the same ground line. The same adult, same face, same hair, same clothes, fully clothed and non-sexualized. ' + STYLE;
const duo = change => ({image: 'duo.png', size: '1024x1024', prompt: `Image 1 is a waist-up illustration of two original fictional outlaw characters, a woman (left) and a man (right), standing shoulder to shoulder. Repaint this same image with ONLY this change: ${change} ${DUO_KEEP}`});
const crew = (image, who, change) => ({image, size: '1024x1536', prompt: `Image 1 is a full-body illustration of an original fictional heist crew member: ${who}. Repaint this same character with ONLY this pose change: ${change} ${CREW_KEEP}`});
const HACKER = 'a young woman hacker with short bleached hair in a zipped-up oversized teal hoodie and loose cargo pants';
const DRIVER = 'a lean getaway driver in a red and cream racing jacket and brown driving gloves';
const SAFE = 'an older safecracker with a grey beard in a brown leather jacket, with a stethoscope and a leather tool roll';
const MUSCLE = 'a big bald tattooed man in a grey tank top and dark cargo trousers, with a steel crowbar';

export const JOBS = {
  'duo-tip': duo('the woman holds a smartphone in her right hand at chest height and looks down at its glowing pink screen with a sharp focused look; the man tilts his head toward her to look at the screen too, the duffel bag of cash still over his shoulder.'),
  'duo-win': duo('they celebrate a big score: the man raises his free hand above his shoulder holding a fanned bundle of paper cash, grinning, the duffel bag still over his other shoulder; the woman laughs and makes a fist pump at shoulder height.'),
  'duo-raid': duo('alarm: both turn their heads sharply to the viewer\'s left with tense wary faces, as if they just heard sirens; the woman slips a smartphone into her jacket pocket and the man grips the strap of the duffel bag tighter.'),
  'hacker-ready': crew('hacker.png', HACKER, 'she holds the open laptop in both hands in front of her chest, the screen glowing teal on her face, and looks down at it with a focused determined look.'),
  'hacker-skill': crew('hacker.png', HACKER, 'she lifts the open laptop up to chin height on her left forearm and taps the keyboard with her right hand, a triumphant grin, her face lit by the bright teal screen.'),
  'driver-ready': crew('driver.png', DRIVER, 'he clenches the car keys in his gloved right fist at chest height, his left hand grips his jacket zipper, he leans slightly forward ready to run, with a serious focused look.'),
  'driver-skill': crew('driver.png', DRIVER, 'he starts to run toward the viewer\'s right while looking back over his shoulder with an urgent grin, the car keys raised in his gloved right hand.'),
  'safecracker-ready': crew('safecracker.png', SAFE, 'he wears the stethoscope earpieces in his ears and holds its chest piece in his right hand at chest height, the tool roll tucked under his left arm, with a calm concentrated look.'),
  'safecracker-skill': crew('safecracker.png', SAFE, 'he leans slightly forward and presses the stethoscope chest piece against an invisible safe door at chest height, eyes closed, listening, a small knowing smile; his other hand turns an invisible dial; the tool roll hangs from a strap on his shoulder.'),
  'muscle-ready': crew('muscle.png', MUSCLE, 'he holds the crowbar across his body with both hands at waist height, feet planted wide, with a stern confident look.'),
  'muscle-skill': crew('muscle.png', MUSCLE, 'he braces himself and pushes the crowbar horizontally forward at chest height with both hands, as if holding a heavy door shut, jaw clenched with effort.'),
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
  if (!dir) throw new Error('Usage: node jobs.mjs <work dir> [id ...]');
  fs.mkdirSync(path.join(dir, 'raw'), {recursive: true});
  const queue = Object.entries(JOBS).filter(([id]) => wanted.length ? wanted.includes(id) : !fs.existsSync(path.join(dir, 'raw', `${id}.json`)));
  console.log('jobs', queue.length);
  const worker = async () => { while (queue.length) { const [id, job] = queue.shift(); await run(dir, id, job); } };
  await Promise.all([worker(), worker()]);
}
