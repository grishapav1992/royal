// Mira dialogue portrait frames for four outfits: talking, blinking and chat reactions.
// Each frame is a single edit of that outfit's base portrait, so the figure stays registered.
// node jobs.mjs [id ...]   (no ids: every job whose output is missing). Paid requests; never retried automatically.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
const DIR = new URL('.', import.meta.url).pathname;
const OUTFITS = {
  dress: 'a red off-shoulder fitted dress with a gold belt and a black bartender apron',
  noapron: 'a red off-shoulder fitted dress with a gold belt, no apron',
  lowered: 'a red dress that has slipped low off her shoulders, still covering her chest',
  lingerie: 'a wine-red lace lingerie set with a smooth opaque satin front on the briefs and black thigh-high lace-top stockings',
};
const FACE = {
  blink: 'both eyelids gently fully closed in a natural blink; the expression otherwise unchanged.',
  talkA: 'she is speaking: lips slightly parted into a small dark oval mid-word; jaw and head unchanged.',
  talkB: 'she is speaking: lips parted a little wider with a small glimpse of the upper teeth, eyebrows lifted slightly; head unchanged.',
  smile: 'a warm, flirty closed-lip smile with softer eyes and one eyebrow slightly raised.',
  smirk: 'a teasing smirk: one corner of her mouth raised, eyes narrowed playfully at the viewer.',
  wink: 'she winks at the viewer: her left eye (on the viewer\'s right) is closed, the other eye open, a playful lopsided smile, head tilted very slightly.',
  brow: 'a sceptical, amused reaction: her left eyebrow (on the viewer\'s right) is raised high, eyes narrowed a little, lips closed in a small unimpressed lopsided smirk.',
  laugh: 'she laughs out loud: eyes squeezed into happy crescents, mouth open in a big laugh showing the upper teeth, head tilted slightly back.',
  cold: 'a cold, unimpressed reaction: she crosses her arms firmly under her chest, the lemonade glass still held upright in the hand resting on her other upper arm; flat icy stare, eyebrows lowered, lips pressed into a thin line, chin slightly raised. Her hip no longer has a hand on it.',
  eyeroll: 'she rolls her eyes: irises turned up toward her eyebrows, one corner of her mouth pulled into a bored, unimpressed line, head tilted very slightly.',
  think: 'she is thinking about a question about herself: eyes looking up and to the viewer\'s left, lips slightly pursed, eyebrows gently lifted.',
  sympathy: 'quiet sympathy: eyebrows drawn together and raised in the middle, soft kind eyes, a small gentle closed-lip smile, head tilted slightly toward her shoulder.',
  surprise: 'genuine surprise: eyebrows raised high, eyes wide open, lips parted in a small round "o".',
};
// Reactions with a different pose: the glass is set aside, so not every frame holds the lemonade.
const NOGLASS = 'She has put the lemonade glass away: it is no longer in her hand and not visible anywhere. ';
Object.assign(FACE, {
  freeLaugh: NOGLASS + 'She laughs out loud with her right hand lightly covering her mouth and her left hand resting on her waist; eyes squeezed into happy crescents, shoulders lifted, head tilted slightly.',
  freeThink: NOGLASS + 'She is thinking: right index finger resting on her chin, left arm folded loosely across her waist supporting the right elbow; eyes looking up to the viewer\'s left, lips slightly pursed.',
  freeSurprise: NOGLASS + 'Genuine surprise: her right hand pressed flat to her upper chest just below the collarbone, left hand raised open beside her shoulder; eyebrows high, eyes wide, lips in a small round "o".',
  freeSympathy: NOGLASS + 'Quiet sympathy: both hands clasped together in front of her waist, head tilted toward her shoulder, eyebrows raised in the middle, a small gentle closed-lip smile.',
  freeHips: NOGLASS + 'A bored, unimpressed eye roll: both hands planted on her hips, irises turned up toward her eyebrows, one corner of her mouth pulled into a flat line, weight shifted onto one leg.',
});
const job = (outfit, face) => ({ image: `base/${outfit}.png`, prompt:
  `Image 1 is the dialogue portrait of a 2D game character: Mira, the adult red-haired bartender (29 years old), standing portrait from head to mid-thigh, wearing ${OUTFITS[outfit]}, holding a glass of lemonade in her raised right hand with her other hand on her hip. Repaint this same image with ONLY this change: ${FACE[face]} ` +
  'Keep EXACTLY the same canvas size, framing, camera, figure scale and position as image 1, and exactly the same outfit, hair silhouette, earrings, necklace, glass and hands unless the change says otherwise. Same 2D cartoon style with clean bold ink contours and simple cel shading, same colours, same cream bar backdrop. Same adult woman, same identity. Tasteful pin-up illustration for an adults-only game: no nudity, no exposed nipples or genitals, no anatomical contours through clothing, no sexual act, no explicit pose. No new props, no text, no watermark.' });
export const JOBS = {};
for (const outfit of Object.keys(OUTFITS)) for (const face of Object.keys(FACE)) {
  if (outfit === 'dress' && ['brow', 'laugh', 'cold'].includes(face)) continue;
  JOBS[`${outfit}-${face}`] = job(outfit, face);
}
const run = (id, j) => new Promise(done => {
  const args = ['-sS', '-m', '335', 'http://127.0.0.1:8766/v1/images/edits', '-H', 'Authorization: Bearer royal-local',
    '-F', 'model=gpt-image-2.6-flare', '-F', 'size=1024x1536', '-F', 'quality=high', '-F', 'output_format=png', '-F', 'n=1',
    '-F', `image[]=@${DIR}${j.image}`, '--form-string', 'prompt=' + j.prompt, '-o', `${DIR}raw/${id}.json`, '-w', '%{http_code} %{time_total}'];
  execFile('curl', args, { maxBuffer: 1 << 20 }, async (error, stdout) => {
    let note = error ? String(error.message).slice(0, 160) : stdout;
    try {
      const r = JSON.parse(fs.readFileSync(`${DIR}raw/${id}.json`, 'utf8')); const d = r.data?.[0];
      if (d?.b64_json) { fs.writeFileSync(`${DIR}raw/${id}.png`, Buffer.from(d.b64_json, 'base64')); note += ' b64'; }
      else if (d?.url) { const res = await fetch(d.url); fs.writeFileSync(`${DIR}raw/${id}.png`, Buffer.from(await res.arrayBuffer())); note += ' url'; }
      else note += ' ' + JSON.stringify(r).slice(0, 300);
      fs.writeFileSync(`${DIR}raw/${id}.json`, JSON.stringify({ created: r.created, usage: r.usage ?? null, error: r.error ?? null }));
    } catch (e) { note += ' unreadable ' + e.message; }
    console.log(id, note); done();
  });
});
fs.mkdirSync(DIR + 'raw', { recursive: true });
const wanted = process.argv.slice(2);
const queue = Object.entries(JOBS).filter(([id]) => wanted.length ? wanted.includes(id) : !fs.existsSync(`${DIR}raw/${id}.json`));
console.log('jobs', queue.length);
const worker = async () => { while (queue.length) { const [id, j] = queue.shift(); await run(id, j); } };
await Promise.all([worker(), worker(), worker(), worker()]);
