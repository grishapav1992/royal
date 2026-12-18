// Pianist painted frames via the local a6api gateway (npm run a6api -- serve). Paid requests, never retried automatically.
// node jobs.mjs <id ...>
import {execFile} from 'node:child_process';
import fs from 'node:fs';
const DIR=new URL('.',import.meta.url).pathname;
export const STYLE='South Park paper-cutout cartoon: flat colored construction paper, bold simple outlines, large round head, simple expressive eyes, tiny body and short legs. Adult man. No realism, 3D rendering or anime.';
export const WHO='the casino club pianist: an adult man with a big round head, black curly hair, round white eyes with black dot pupils, a small nose, black waistcoat over a cream shirt with rolled sleeves, a red tie, black trousers and black shoes';
export const JOBS={};
const job=(id,size,images,prompt)=>{JOBS[id]={size,images,prompt};};
job('base','1024x1536',['src/reference-4.png'],`Image 1 shows ${WHO}, drawn in our game's code style, facing front, right profile, back, and seated at a piano from behind. Redraw this SAME character, same face, hair, outfit and colours, in the ${STYLE}
OUTPUT: one production sprite sheet, exactly 1024 pixels wide by 1536 pixels tall, a 4 by 4 regular grid, 16 cells of 256 by 384 pixels.
Each cell contains exactly ONE complete full-body copy of the SAME character, identical face, colors, outfit and proportions.
Rows top to bottom: FRONT facing viewer, LEFT profile facing left, RIGHT profile facing right, BACK facing away.
Every pose in a row faces exactly the same direction. Never mirror or turn around between steps.
Columns left to right: STANDING neutral, WALKING left foot forward, WALKING right foot forward, SITTING on an invisible stool.
Sitting has bent knees, seated hips and visible full feet.
The walk is a neat, slightly theatrical stroll of a gentleman musician. In EVERY row the two walking poses clearly differ: the arms swing opposite to the legs, never hanging still, and the knees bend.
In the FRONT and BACK rows each leg stays under its own hip and the legs never cross or overlap: in one pose the left knee lifts clearly with that foot raised off the ground, in the other pose the right knee; the planted foot stays on the baseline; both feet point the same way as the body.
In the profile rows both feet point in the facing direction; one leg steps forward and the other back.
Each figure centered in its own cell, same scale in every cell, feet baseline 16 pixels above cell bottom, 16 pixels empty margin on all sides.
Genuinely transparent background, no floor, chair, piano, props, shadows, labels, text, numbers, grid lines or decorations.`);
const run=(id,j)=>new Promise(done=>{
  const args=['-sS','-m','335','http://127.0.0.1:8766/v1/images/edits','-H','Authorization: Bearer royal-local','-F','model=gpt-image-2.6-flare','-F',`size=${j.size}`,'-F','quality=high','-F','background=transparent','-F','output_format=png','-F','n=1'];
  for(const image of j.images)args.push('-F',`image[]=@${DIR}${image}`);
  args.push('--form-string','prompt='+j.prompt,'-o',`${DIR}raw/${id}.json`,'-w','%{http_code} %{time_total}');
  const start=Date.now();
  execFile('curl',args,{maxBuffer:1<<20},async(error,stdout)=>{
    let note=error?String(error.message).slice(0,160):stdout;
    try{const r=JSON.parse(fs.readFileSync(`${DIR}raw/${id}.json`,'utf8'));const d=r.data?.[0];
      if(d?.b64_json){fs.writeFileSync(`${DIR}raw/${id}.png`,Buffer.from(d.b64_json,'base64'));note+=' b64';}
      else if(d?.url){const res=await fetch(d.url);fs.writeFileSync(`${DIR}raw/${id}.png`,Buffer.from(await res.arrayBuffer()));note+=' url';}
      else note+=' '+JSON.stringify(r).slice(0,300);}catch(e){note+=' unreadable '+e.message;}
    console.log(id,note,Math.round((Date.now()-start)/1000)+'s');done();
  });
});
if(process.argv[1]===new URL(import.meta.url).pathname){
  fs.mkdirSync(DIR+'raw',{recursive:true});
  const {extra}=await import('./poses.mjs').catch(()=>({extra:null}));
  extra?.(job,STYLE,WHO);
  const wanted=process.argv.slice(2), queue=Object.entries(JOBS).filter(([id])=>wanted.includes(id)||wanted.includes('all')&&!fs.existsSync(`${DIR}raw/${id}.png`));
  console.log('jobs',queue.map(([id])=>id).join(' '));
  const worker=async()=>{while(queue.length){const [id,j]=queue.shift();await run(id,j);}};
  await Promise.all([worker(),worker(),worker(),worker()]);
}
