// New club guards as painted sprite sheets via the local a6api gateway (node scripts/a6api.mjs serve).
// node jobs.mjs <id ...>   Paid requests, never retried automatically.
import {execFile} from 'node:child_process';
import fs from 'node:fs';
const DIR=new URL('.',import.meta.url).pathname;
const STYLE='South Park paper-cutout cartoon: flat colored construction paper, bold simple outlines, large round head, simple expressive eyes, tiny body and short legs. Adult. No realism, 3D rendering or anime.';
const SHEET=(walk)=>`OUTPUT: one production sprite sheet, exactly 1024 pixels wide by 1536 pixels tall, a 4 by 4 regular grid, 16 cells of 256 by 384 pixels.
Each cell contains exactly ONE complete full-body copy of the SAME character, identical face, colors, outfit and proportions.
Rows top to bottom: FRONT facing viewer, LEFT profile facing left, RIGHT profile facing right, BACK facing away.
Every pose in a row faces exactly the same direction. Never mirror or turn around between steps.
Columns left to right: STANDING neutral, WALKING left foot forward, WALKING right foot forward, SITTING on an invisible stool.
Sitting has bent knees, seated hips and visible full feet.
${walk} In EVERY row the two walking poses clearly differ: the arms swing opposite to the legs, never hanging still, and the knees bend.
In the FRONT and BACK rows each leg stays under its own hip and the legs never cross or overlap: in one pose the left knee lifts clearly with that foot raised off the ground, in the other pose the right knee; the planted foot stays on the baseline; both feet point the same way as the body.
In the profile rows both feet point in the facing direction; one leg steps forward and the other back.
Each figure centered in its own cell, same scale in every cell, feet baseline 16 pixels above cell bottom, 16 pixels empty margin on all sides.
Genuinely transparent background, no floor, chair, props, shadows, labels, text, letters, numbers, grid lines or decorations.`;
const intro=(who)=>`Image 1 shows the current security guard of our casino club, drawn in our game's code style, facing front, right profile, back, and walking. It is ONLY a reference for the art style, head size, body proportions and outline weight. Draw a DIFFERENT, NEW character in exactly this style: ${who}. Draw him in the ${STYLE}`;
export const JOBS={
  'original-white':{size:'1024x1536',images:['src/original-v1.png'],prompt:`Image 1 is a finished 4 by 4 production sprite sheet of a cartoon casino security guard. Repaint it with ONLY these changes: 1) replace the whole dark background, including every glow and shadow around the figures, with a perfectly flat pure white background (#FFFFFF), no gradient, no texture, no shadows; 2) in the bottom row (back view) he has exactly ONE black walkie-talkie, clipped to the belt on the viewer's right side; remove any second radio. Keep every figure EXACTLY as it is: same position, size, pose, colors, outlines, face, chain, patch, buckle and grid. No text, labels or grid lines.`},
  original:{size:'1024x1536',images:['src/reference-4.png'],prompt:`Image 1 shows the current security guard of our casino club, drawn in our game's code style, facing front, right profile, back, and walking. REDESIGN this SAME guard so he stays clearly recognisable: the same man with dark brown skin, a black flat-top haircut, big round white eyes with black dot pupils and a frown, a black short-sleeve shirt with a collar, a thick shiny gold chain on his chest, black trousers, black shoes and a black belt with a square gold buckle. Improve his design in the ${STYLE} Give him broad rounded muscular shoulders and strong cartoon arms instead of boxy shoulders and stick arms, a shirt that fits his chest, thick expressive eyebrows and a confident tough-guy attitude. Add a small black walkie-talkie radio clipped to his belt on his right hip and a plain yellow rectangular chevron patch on his left sleeve with no letters. Keep a large round head and short legs like image 1.
${SHEET('The walk is a relaxed, confident swagger of the boss of the hall: chest out, shoulders rolling a little.')}`},
  polyclinic:{size:'1024x1536',images:['src/reference-4.png'],prompt:`${intro('a typical security guard of a Russian state polyclinic: a tired man of about sixty with a big round belly, a balding head with a thin grey comb-over, a bushy grey moustache, small reading glasses low on his nose, sleepy half-closed eyes and a grumpy unimpressed face. He wears a faded black security uniform shirt with short sleeves and a plain yellow rectangular chevron patch on the left sleeve with no letters, a black zip-up fleece vest over it, baggy grey uniform trousers pulled high over the belly with a thin belt, and indoor brown house slippers with white socks')}
${SHEET('The walk is a slow, heavy, shuffling waddle of an old man who does not want to get up: slippers barely leave the floor, the belly leads.')}`},
  bodyguard:{size:'1024x1536',images:['src/reference-4.png'],prompt:`${intro('the typical movie bodyguard from films and TV: a huge broad-shouldered man with a shaved bald head, a square jaw, a thick neck, black sunglasses that hide his eyes, a stern flat mouth, a curly coiled earpiece wire running from his ear into his collar. He wears a sharp black suit, a crisp white shirt, a thin black tie and polished black shoes; the jacket is buttoned and tight over the shoulders')}
${SHEET('The walk is a heavy, confident, intimidating stride: shoulders square, arms held slightly away from the body because of the muscles.')}`},
  vakhtyorsha:{size:'1024x1536',images:['src/reference-4.png'],prompt:`${intro('a typical strict Russian concierge grandmother who guards the door (vakhtyorsha): an elderly woman of about seventy, short and stout, a tight grey hair bun with a few hairpins, large thick-framed glasses on a beaded chain, a suspicious squinting stare and pursed thin lips. She wears a warm knitted burgundy cardigan over a flowered house dress below the knee, thick beige tights and comfortable felt slippers, and a black armband on her left sleeve that marks her as security, with no letters on it')}
${SHEET('The walk is a brisk, determined little trot of a stern grandmother on patrol: short quick steps, elbows bent, small fists swinging.')}`},
};
const run=(id,j)=>new Promise(done=>{
  let limited=false;
  const args=['-sS','-m','335','http://127.0.0.1:8766/v1/images/edits','-H','Authorization: Bearer royal-local','-F','model=gpt-image-2.6-flare','-F',`size=${j.size}`,'-F','quality=high','-F','background=transparent','-F','output_format=png','-F','n=1'];
  for(const image of j.images)args.push('-F',`image[]=@${DIR}${image}`);
  args.push('--form-string','prompt='+j.prompt,'-o',`${DIR}raw/${id.replace(':','/')}.json`,'-w','%{http_code} %{time_total}');
  const start=Date.now();
  execFile('curl',args,{maxBuffer:1<<20},async(error,stdout)=>{
    let note=error?String(error.message).slice(0,160):stdout;
    try{const r=JSON.parse(fs.readFileSync(`${DIR}raw/${id.replace(':','/')}.json`,'utf8'));const d=r.data?.[0];
      if(d?.b64_json){fs.writeFileSync(`${DIR}raw/${id.replace(':','/')}.png`,Buffer.from(d.b64_json,'base64'));note+=' b64';}
      else if(d?.url){const res=await fetch(d.url);fs.writeFileSync(`${DIR}raw/${id.replace(':','/')}.png`,Buffer.from(await res.arrayBuffer()));note+=' url';}
      else{note+=' '+JSON.stringify(r).slice(0,300);limited=r?.error?.code==='too_many_requests';}}catch(e){note+=' unreadable '+e.message;}
    console.log(id,note,Math.round((Date.now()-start)/1000)+'s');done(limited);
  });
});
fs.mkdirSync(DIR+'raw',{recursive:true});for(const c of ['polyclinic','bodyguard','vakhtyorsha'])fs.mkdirSync(DIR+'raw/'+c,{recursive:true});
const job=(id,size,images,prompt)=>{JOBS[id]={size,images,prompt};};
const P=await import('./poses.mjs');P.extra(job);P.retry?.(job);P.backupSheets?.(job);P.backupPoses?.(job);P.backWhite?.(job);P.backStand?.(job);
const wanted=process.argv.slice(2), queue=Object.entries(JOBS).filter(([id])=>wanted.includes(id)||(wanted.includes('poses')&&/^[frb]-/.test(id)||wanted.includes('backups')&&id.includes(':'))&&!fs.existsSync(`${DIR}raw/${id.replace(':','/')}.png`));
console.log('jobs',queue.map(([id])=>id).join(' '));
// A 429 is a refusal, not a generation: the job goes back to the queue after a pause, at most 4 pauses per run.
let pauses=0;
const worker=async()=>{while(queue.length){const [id,j]=queue.shift();if(await run(id,j)){if(++pauses>4){console.log('stop: rate limit');queue.length=0;return;}queue.push([id,j]);await new Promise(r=>setTimeout(r,60000));}}};
await Promise.all(Array.from({length:Number(process.env.CONC||2)},worker));
