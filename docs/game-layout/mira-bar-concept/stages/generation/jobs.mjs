// Bonus outfit stages for Mira (adult, 29): each stage edits the previous one so the figure stays registered.
// node jobs.mjs <id>   Paid requests; never retried automatically.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
const DIR = new URL('.', import.meta.url).pathname;
const KEEP = 'Keep EXACTLY the same canvas size, framing, camera, figure scale and position as image 1: head, face, red hair silhouette, gold hoop earrings, necklace, the raised lemonade glass, the hand on the hip, hips and legs stay in the same place. Same 2D cartoon style with clean bold ink contours and simple cel shading, same colours, same cream bar backdrop with bottle silhouettes. Same adult woman, age 29, same identity. Tasteful pin-up illustration for an adults-only game: no nudity, no exposed nipples or genitals, no sexual act, no explicit pose. No new props, no text, no watermark.';
const who = 'Mira, the adult red-haired bartender (29 years old), standing portrait from head to mid-thigh, holding a glass of lemonade in her raised right hand with her other hand on her hip';
const job = (from, change) => ({ from, prompt: `Image 1 is the dialogue portrait of a 2D game character: ${who}. Repaint this same image with ONLY this change: ${change} ${KEEP}` });
export const JOBS = {
  stage1: job('base.png', 'she has taken off the black bartender apron, so the whole fitted red dress and gold belt are visible down to mid-thigh; a confident teasing half smile, one eyebrow slightly raised. Nothing else changes.'),
  stage2: job('raw/stage1.png', 'the red dress has slipped lower off her shoulders and the bodice sits a little lower and looser, as if partly unzipped at the back, still fully covering her chest; the gold belt is gone; a playful flirty smile and a sideways glance at the viewer. Nothing else changes.'),
  stage3: job('raw/stage2.png', 'the red dress is gone and she now wears an elegant matching wine-red lace lingerie set: a full-coverage balconette bra and high-waisted lace briefs, with sheer black thigh-high stockings with lace tops; a self-assured flirty smile, chin slightly raised. Tasteful and fully covered by the lingerie, like a classic pin-up. Nothing else changes.'),
  stage3fix: job("raw/stage3.png", "fix only the briefs: give the front of the briefs an opaque smooth wine-red satin panel with the lace only as a border, a flat smooth front with no visible anatomical shape or contour lines between the legs. Everything else stays exactly as in image 1."),
};
const id = process.argv[2], j = JOBS[id];
const args = ['-sS', '-m', '335', 'http://127.0.0.1:8766/v1/images/edits', '-H', 'Authorization: Bearer royal-local',
  '-F', 'model=gpt-image-2.6-flare', '-F', 'size=1024x1536', '-F', 'quality=high', '-F', 'output_format=png', '-F', 'n=1',
  '-F', `image[]=@${DIR}${j.from}`, '--form-string', 'prompt=' + j.prompt, '-o', `${DIR}raw/${id}.json`, '-w', '%{http_code} %{time_total}'];
execFile('curl', args, { maxBuffer: 1 << 20 }, async (error, stdout) => {
  let note = error ? String(error.message).slice(0, 160) : stdout;
  try {
    const r = JSON.parse(fs.readFileSync(`${DIR}raw/${id}.json`, 'utf8')); const d = r.data?.[0];
    if (d?.b64_json) { fs.writeFileSync(`${DIR}raw/${id}.png`, Buffer.from(d.b64_json, 'base64')); note += ' b64'; }
    else if (d?.url) { const res = await fetch(d.url); fs.writeFileSync(`${DIR}raw/${id}.png`, Buffer.from(await res.arrayBuffer())); note += ' url'; }
    else note += ' ' + JSON.stringify(r).slice(0, 300);
  } catch (e) { note += ' unreadable ' + e.message; }
  console.log(id, note);
});
