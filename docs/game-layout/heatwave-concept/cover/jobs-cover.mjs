// HEATWAVE catalog cover, 8 December 2026: a wide painted poster for the platform catalog card.
// Edits through the local a6api gateway (npm run a6api -- serve). node jobs-cover.mjs <work dir> [id ...]
// <work dir>/input: duo.png (Cora and Dex, public/assets/heatwave/duo.webp), city.png (Port Coral at sunset,
// city.webp) and sym-car.png (the pink convertible symbol, sym-car.webp), converted to PNG with sips.
// Paid requests; never retried automatically.
import {execFile} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REFS = 'Image 1 shows two original fictional heist characters: a young adult woman with long dark curly hair in a high ponytail, gold hoop earrings, mirrored aviator sunglasses pushed up on her head, a cropped denim jacket over a coral red top and jeans; and a young adult man with a short dark fade haircut and stubble, a teal tropical floral shirt open over a white t-shirt, a gold chain, holding a black duffel bag stuffed with cash over his shoulder. Image 2 is their sunset harbour city with neon art-deco hotels, palms, towers and a police helicopter with a searchlight. Image 3 is their hot pink retro convertible.';
const STYLE = 'Same glossy painterly modern crime-caper video game key-art style, same faces, hair, outfits, colours and pink and teal neon rim light as image 1. Both adults are fully clothed and non-sexualized. No weapons, no text, no letters, no numbers, no logos, no brand names, no number plate, no watermark, no border, no frame.';
const POSTER = `${REFS} Paint ONE wide cinematic game cover poster, a landscape illustration that fills the whole canvas edge to edge.`;

export const JOBS = {
  'cover-a': {images: ['duo.png', 'city.png', 'sym-car.png'], size: '1536x1024', prompt: `${POSTER} Composition: the two characters stand together in the right half of the image, seen from the knees up, the woman leaning back against the door of the hot pink convertible parked in the foreground, the man beside her with the cash bag over his shoulder, both looking confidently at the viewer. Behind them the glowing harbour city at sunset with orange and magenta sky, palms and lit towers, and a police helicopter in the upper left sky shining its white searchlight beam down toward them. The left third of the image is calmer open sky and city lights, darker toward the bottom left corner, leaving clear space for a title. Their faces are in the upper half of the image and fully visible, not cropped. ${STYLE}`},
  'cover-b': {images: ['duo.png', 'city.png', 'sym-car.png'], size: '1536x1024', prompt: `${POSTER} Composition: a low dramatic angle on the hot pink convertible parked on the coastal road at dusk in the right two thirds of the image. The woman sits up on the back of the open convertible, the man stands next to the car holding the cash bag, loose banknotes fluttering in the warm wind. Behind them the harbour city skyline glows with neon under a burning orange and magenta sunset, and a police helicopter in the upper left sky sweeps its white searchlight beam across the scene, a hint of red and blue police light glow on the horizon. The left third of the image is calmer sky and sea, darker toward the bottom left corner, leaving clear space for a title. Both faces are in the upper half of the image and fully visible, not cropped. ${STYLE}`},
};

const run = (dir, id, job) => new Promise(done => {
  const args = ['-sS', '-m', '335', 'http://127.0.0.1:8766/v1/images/edits', '-H', 'Authorization: Bearer royal-local',
    '-F', 'model=gpt-image-2.6-flare', '-F', `size=${job.size}`, '-F', 'quality=high', '-F', 'background=opaque', '-F', 'output_format=png', '-F', 'n=1', '-F', 'response_format=b64_json',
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
  if (!dir) throw new Error('Usage: node jobs-cover.mjs <work dir> [id ...]');
  fs.mkdirSync(path.join(dir, 'raw'), {recursive: true});
  const queue = Object.entries(JOBS).filter(([id]) => wanted.length ? wanted.includes(id) : !fs.existsSync(path.join(dir, 'raw', `${id}.json`)));
  console.log('jobs', queue.length);
  const worker = async () => { while (queue.length) { const [id, job] = queue.shift(); await run(dir, id, job); } };
  await Promise.all([worker(), worker()]);
}
