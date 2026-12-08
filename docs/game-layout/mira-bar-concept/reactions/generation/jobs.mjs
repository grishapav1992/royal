// Trial reaction frames for Mira's dialogue portrait: single edits of portrait-haughty.jpg via the local a6api gateway.
// node jobs.mjs [id ...]   Paid requests; never retried automatically.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
const DIR = new URL('.', import.meta.url).pathname;
const KEEP = 'Keep EXACTLY the same canvas size, framing, camera, figure scale and position as image 1: head, face proportions, red hair silhouette, gold hoop earrings, necklace, red off-shoulder dress, gold belt, black apron, hips and legs stay in the same place unless the change below says otherwise. Same 2D cartoon style with clean bold ink contours and simple cel shading, same colours, same cream bar backdrop with bottle silhouettes. Same adult woman, age 29, same identity. No new props, no text, no watermark.';
const who = 'Mira, the adult red-haired bartender, standing portrait from head to mid-thigh';
const edit = change => ({ prompt: `Image 1 is the dialogue portrait of a 2D game character: ${who}. She holds a glass of lemonade in her raised right hand (on the viewer's left) and has her other hand on her hip. Repaint this same image with ONLY this change: ${change} ${KEEP}` });
export const JOBS = {
  brow: edit('a sceptical, amused reaction: her left eyebrow (on the viewer\'s right) is raised high, the other eyebrow slightly lowered, eyes narrowed a little and looking straight at the viewer, lips closed in a small unimpressed lopsided smirk. Only the face changes.'),
  laugh: edit('she laughs out loud at a genuinely funny joke: eyes squeezed into happy crescents, mouth open in a big laugh showing the upper teeth, head tilted slightly back and toward her left shoulder, shoulders lifted a little. The glass and both arms stay as in image 1.'),
  cold: edit('a cold, unimpressed reaction to a rude guest: she has crossed her arms firmly under her chest, the lemonade glass still held upright in the hand that rests on her other upper arm; flat icy stare straight at the viewer, eyebrows lowered and level, lips pressed into a thin straight line, chin slightly raised. Her hip no longer has a hand on it.'),
};
const run = (id, job) => new Promise(done => {
  const args = ['-sS', '-m', '335', 'http://127.0.0.1:8766/v1/images/edits', '-H', 'Authorization: Bearer royal-local',
    '-F', 'model=gpt-image-2.6-flare', '-F', 'size=1024x1536', '-F', 'quality=high', '-F', 'output_format=png', '-F', 'n=1',
    '-F', `image[]=@${DIR}base.png`, '--form-string', 'prompt=' + job.prompt, '-o', `${DIR}raw/${id}.json`, '-w', '%{http_code} %{time_total}'];
  const start = Date.now();
  execFile('curl', args, { maxBuffer: 1 << 20 }, (error, stdout) => {
    let note = error ? String(error.message).slice(0, 160) : stdout;
    try {
      const j = JSON.parse(fs.readFileSync(`${DIR}raw/${id}.json`, 'utf8')); const d = j.data?.[0];
      if (d?.b64_json) { fs.writeFileSync(`${DIR}raw/${id}.png`, Buffer.from(d.b64_json, 'base64')); note += ' b64'; }
      else if (d?.url) { fs.writeFileSync(`${DIR}raw/${id}.url`, d.url); note += ' url'; }
      else note += ' ' + JSON.stringify(j).slice(0, 200);
    } catch { note += ' unreadable'; }
    console.log(id, note, Math.round((Date.now() - start) / 1000) + 's'); done();
  });
});
fs.mkdirSync(DIR + 'raw', { recursive: true });
const wanted = process.argv.slice(2);
const queue = Object.entries(JOBS).filter(([id]) => wanted.length ? wanted.includes(id) : !fs.existsSync(`${DIR}raw/${id}.json`));
console.log('jobs', queue.length);
await Promise.all(queue.map(([id, job]) => run(id, job)));
