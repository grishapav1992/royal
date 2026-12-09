// Mira's actions in the slot: idle life between spins, reactions to game events, outfit changes
// in the shift and poses only in the lingerie step. Each frame is ONE edit of that outfit's base
// portrait, so the figure stays registered with the existing 19 frames.
// node jobs.mjs <work-dir> [id ...]   (no ids: every job without a picture yet)
// <work-dir> holds base/<outfit>.png and receives raw/<id>.png. Paid requests; never retried automatically.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
const WORK = process.argv[2];
if (!WORK || !fs.existsSync(`${WORK}/base`)) throw Error('usage: node jobs.mjs <work-dir> [id ...]');

const OUTFITS = {
  dress: 'a red off-shoulder fitted dress with a gold belt and a black bartender apron',
  noapron: 'a red off-shoulder fitted dress with a gold belt, no apron',
  lowered: 'a red dress that has slipped low off her shoulders, still covering her chest',
  lingerie: 'a wine-red lace lingerie set with a smooth opaque satin front on the briefs and black thigh-high lace-top stockings',
};
const NOGLASS = 'She has put the lemonade glass away: it is no longer in her hand and not visible anywhere. ';

// Actions shown in every outfit. Two frames of one action alternate sharply, so they share the pose.
const COMMON = {
  // Idle life between spins.
  wipeA: NOGLASS + 'She polishes an empty wine glass: the glass held up in her left hand at chest height, her right hand twisting a folded white bar towel inside the bowl; eyes on the glass, a small content smile.',
  wipeB: NOGLASS + 'She holds an empty, freshly polished wine glass up beside her face in her left hand, checking it against the light with one eye narrowed; a folded white bar towel draped over her right forearm, right hand on her hip.',
  sipA: 'She sips the lemonade: the glass raised to her mouth, lips closed around the straw, eyes half closed in pleasure, other hand on her hip.',
  sipB: 'She has just sipped the lemonade: the glass lowered to her collarbone, she licks her upper lip with the tip of her tongue, eyes on the viewer, a cheeky smile.',
  hairA: NOGLASS + 'She runs her right hand up through her hair at the side of her head, lifting the red waves off her shoulder; left hand on her hip, chin lifted, eyes half closed.',
  hairB: NOGLASS + 'She tosses her hair back over her right shoulder with a flick of her right hand, the red waves swinging; head tilted, eyes closed, a pleased smile; left hand on her hip.',
  leanA: NOGLASS + 'She leans forward a little toward the viewer, her right elbow propped on her left forearm folded across her waist, her cheek resting in her right palm; a dreamy, bored-sweet look at the viewer.',
  leanB: NOGLASS + 'She leans forward a little toward the viewer, her right elbow propped on her left forearm folded across her waist, her chin resting on her right knuckles; she blinks slowly with a tiny lazy smile.',
  lookA: 'She glances sideways over her left shoulder toward the right edge of the picture, curious, eyebrows raised; head turned, body unchanged, the lemonade still in her raised right hand.',
  lookB: 'She looks sideways toward the right edge of the picture, impressed: one eyebrow raised, lips pursed in a soundless whistle; head turned, body unchanged, the lemonade still in her raised right hand.',
  // Reactions to confirmed game events.
  shakeA: NOGLASS + 'She shakes a shiny steel cocktail shaker with both hands raised above her right shoulder, the shaker tilted up; energetic, eyes bright, a confident grin.',
  shakeB: NOGLASS + 'She shakes a shiny steel cocktail shaker with both hands in front of her right shoulder, the shaker tilted down; her hair swinging, a playful wink.',
  pourA: NOGLASS + 'She pours from a dark bottle held high in her right hand into a coupe cocktail glass held in her left hand at waist height, a thin stream of amber liquid between them; focused, tongue between her lips.',
  pourB: NOGLASS + 'She presents a finished coupe cocktail with an orange twist on her left palm, holding it out toward the viewer at chest height; right hand on her hip, a proud smile.',
  bell: NOGLASS + 'She rings a small brass bartender\'s service bell: the bell resting on her left palm at chest height, her right hand slapping its button from above; mouth open in an excited call, eyebrows up.',
  clapA: NOGLASS + 'She claps her hands together in front of her chest, laughing with delight, eyes squeezed into happy crescents, shoulders lifted.',
  clapB: NOGLASS + 'She throws both arms up above her head in celebration, hands open, laughing with her mouth wide open, eyes shining.',
  kiss: NOGLASS + 'She blows the viewer a kiss: her right fingertips just leaving her lips toward the viewer, lips puckered, her left eye (on the viewer\'s right) winking; left hand on her hip.',
};
const JOBS = {};
for (const outfit of Object.keys(OUTFITS)) for (const [id, change] of Object.entries(COMMON)) JOBS[`${outfit}-${id}`] = { outfit, change };

// Outfit changes inside the shift, painted from the outfit that the frame ends in or starts from.
Object.assign(JOBS, {
  'dress-apronA': { outfit: 'dress', change: NOGLASS + 'She unties the apron: both hands behind her back at the waist pulling the apron strings, the black apron loosening and slipping down at the front; a playful sidelong look.' },
  'noapron-apronB': { outfit: 'noapron', change: NOGLASS + 'She has just taken off her black bartender apron and swings it from her raised right hand out to the side like a flag; left hand on her hip, a cheeky grin.' },
  'noapron-lowerA': { outfit: 'noapron', change: NOGLASS + 'She slides the sleeves of her red dress down off her shoulders with both hands, fingers hooked under the off-shoulder band at each upper arm; the dress still fully covering her chest; a coy look at the viewer.' },
  'lowered-lowerB': { outfit: 'lowered', change: NOGLASS + 'She holds the top edge of the slipped-down red dress in place over her chest with her left hand, her right hand on her hip; a teasing wink.' },
  'lingerie-dropA': { outfit: 'lingerie', change: NOGLASS + 'She has just stepped out of her red dress: she holds the bunched red dress in her right hand at hip height, left hand touching her cheek, a playful fake-surprised "oops" face.' },
  'lingerie-dropB': { outfit: 'lingerie', change: NOGLASS + 'She tosses the bunched red dress away over her right shoulder with her right hand, the dress flying out of the picture edge, laughing, left hand on her hip.' },
});
// Poses only in the lingerie step.
Object.assign(JOBS, {
  'lingerie-stretch': { outfit: 'lingerie', change: NOGLASS + 'She stretches: both hands clasped behind her head, elbows out, back gently arched, eyes closed, a relaxed smile.' },
  'lingerie-stocking': { outfit: 'lingerie', change: NOGLASS + 'She bends forward slightly and adjusts the lace top of the stocking on her left thigh with both hands, looking up at the viewer with a sly smile; her hair falling forward over one shoulder.' },
  'lingerie-shoulder': { outfit: 'lingerie', change: NOGLASS + 'She has turned three-quarters away from the viewer and looks back over her right shoulder with a flirty smile, her right hand resting on her hip; the opaque briefs fully covering her.' },
  'lingerie-wag': { outfit: 'lingerie', change: NOGLASS + 'She wags her raised right index finger at the viewer in a playful "tsk-tsk", left hand on her hip, one eyebrow raised, a sly smile.' },
  'lingerie-pinup': { outfit: 'lingerie', change: NOGLASS + 'A classic pin-up pose: her right hand behind her head lifting her hair, left hand on her popped hip, weight on one leg, chin lowered, a sultry half-lidded look at the viewer.' },
  'lingerie-shy': { outfit: 'lingerie', change: NOGLASS + 'She suddenly feels shy: her arms crossed over her chest covering the bra, shoulders raised, cheeks blushing pink, a bashful smile, eyes glancing aside.' },
});

// The closing scene of a shift that reached lingerie (10 December 2026): taking the bra off is only implied,
// nothing is shown. Her back is to the viewer, then her arms and hands keep her chest fully covered.
Object.assign(JOBS, {
  'lingerie-unhook': { outfit: 'lingerie', change: NOGLASS + 'She has turned her back to the viewer and looks back over her right shoulder with a sly smile; both hands behind her back unhook the clasp of the wine-red lace bra, the bra straps sliding off her shoulders. Only her bare back, shoulders and the opaque briefs are visible from behind.' },
  'lingerie-toss': { outfit: 'lingerie', change: NOGLASS + 'She faces the viewer again and playfully tosses the wine-red lace bra out of the picture edge with her raised right hand; her left forearm is pressed across her chest and completely covers it, a cheeky grin, a slight blush.' },
  'lingerie-cover': { outfit: 'lingerie', change: NOGLASS + 'She is without the bra and covers her chest completely with both crossed forearms and hands, her long red hair falling over her shoulders; a flirty, slightly bashful look at the viewer, a small smile. The opaque briefs and stockings stay as they are.' },
});

const prompt = ({ outfit, change }) =>
  `Image 1 is the dialogue portrait of a 2D game character: Mira, the adult red-haired bartender (29 years old), standing portrait from head to mid-thigh, wearing ${OUTFITS[outfit]}, holding a glass of lemonade in her raised right hand with her other hand on her hip. Repaint this same image with ONLY this change: ${change} ` +
  'Keep EXACTLY the same canvas size, framing, camera, figure scale and position as image 1, and exactly the same outfit, hair silhouette, earrings and necklace unless the change says otherwise; the head stays at the same place and size. Same 2D cartoon style with clean bold ink contours and simple cel shading, same colours, same cream bar backdrop. Same adult woman, same identity. Tasteful pin-up illustration for an adults-only game: no nudity, no exposed nipples or genitals, no anatomical contours through clothing, no sexual act, no explicit pose. No props other than those the change names, no text, no watermark.';

const run = (id, j) => new Promise(done => {
  const args = ['-sS', '-m', '335', 'http://127.0.0.1:8766/v1/images/edits', '-H', 'Authorization: Bearer royal-local',
    '-F', 'model=gpt-image-2.6-flare', '-F', 'size=1024x1536', '-F', 'quality=high', '-F', 'output_format=png', '-F', 'n=1',
    '-F', `image[]=@${WORK}/base/${j.outfit}.png`, '--form-string', 'prompt=' + prompt(j), '-o', `${WORK}/raw/${id}.json`, '-w', '%{http_code} %{time_total}'];
  execFile('curl', args, { maxBuffer: 1 << 20 }, async (error, stdout) => {
    let note = error ? String(error.message).slice(0, 160) : stdout;
    try {
      const r = JSON.parse(fs.readFileSync(`${WORK}/raw/${id}.json`, 'utf8')); const d = r.data?.[0];
      if (d?.b64_json) { fs.writeFileSync(`${WORK}/raw/${id}.png`, Buffer.from(d.b64_json, 'base64')); note += ' b64'; }
      else if (d?.url) { const res = await fetch(d.url); fs.writeFileSync(`${WORK}/raw/${id}.png`, Buffer.from(await res.arrayBuffer())); note += ' url'; }
      else note += ' ' + JSON.stringify(r).slice(0, 300);
      fs.writeFileSync(`${WORK}/raw/${id}.json`, JSON.stringify({ created: r.created, usage: r.usage ?? null, error: r.error ?? null }));
    } catch (e) { note += ' unreadable ' + e.message; }
    console.log(new Date().toISOString().slice(11, 19), id, note); done();
  });
});

export { JOBS };
if (import.meta.url === `file://${process.argv[1]}`) {
  fs.mkdirSync(`${WORK}/raw`, { recursive: true });
  const wanted = process.argv.slice(3);
  const queue = Object.entries(JOBS).filter(([id]) => wanted.length ? wanted.includes(id) : !fs.existsSync(`${WORK}/raw/${id}.png`));
  console.log('jobs', queue.length, 'of', Object.keys(JOBS).length);
  const worker = async () => { while (queue.length) { const [id, j] = queue.shift(); await run(id, j); } };
  // The local gateway admits four requests at once for every chat that shares it.
  await Promise.all(Array.from({ length: Number(process.env.WORKERS ?? 2) }, worker));
}
