// Trial NPC sheets via the local a6api gateway (127.0.0.1:8766). Paid requests, never retried automatically.
// node jobs.mjs <id ...>
import {execFile} from 'node:child_process';
import fs from 'node:fs';
const DIR=new URL('.',import.meta.url).pathname;
export const STYLE='South Park paper-cutout cartoon: flat colored construction paper, bold simple outlines, large round head, simple expressive eyes with black dot pupils, tiny body and short legs. No realism, 3D rendering or anime.';
export const WHO={
  waiter:{who:'the casino club waiter: an adult man with a big round head, tan skin, short neat dark brown hair, round white eyes with black dot pupils, a small nose, a cream short-sleeved shirt, a slim dark navy tie, black trousers and black shoes',gait:'a brisk, upright, polite waiter walk with a straight back'},
  cleaner:{who:'the casino club cleaning lady: an adult woman with a big round head, warm brown skin, brown hair in a low ponytail, round white eyes with black dot pupils, a teal cap with a small visor, a teal short-sleeved work tunic, blue trousers and cream sneakers',gait:'a practical, busy, slightly hurried walk'},
  janitor:{who:'Semyon, the old street janitor: a stocky elderly man with a big round head, light skin, a grey bushy moustache, a slightly grumpy face, round white eyes with black dot pupils, a big brown fur ushanka hat with ear flaps tied down that fully covers the top and back of his head, so no hair, scalp or grey band shows above or behind the hat, a green padded winter work jacket with buttons and a brown strap across the chest, a brown belt, dark trousers and black felt boots',gait:'a heavy, unhurried, slightly waddling walk of an old working man'},
  gardener:{who:'the club gardener: an elderly man with a big round head, light skin, a grey bushy moustache, round white eyes with black dot pupils, a green flat cap that fully covers the top of his head, a green short-sleeved work shirt, brown trousers and brown boots',gait:'a calm, unhurried walk of an old gardener'},
  hostess:{who:'the club hostess: a young woman with a big round head, light skin, ginger hair gathered at the back, round white eyes with black dot pupils, red lipstick, small gold earrings, a burgundy waistcoat over a cream long-sleeved blouse, a short black skirt and burgundy shoes',gait:'a graceful, poised walk'},
  sommelier:{who:'the club sommelier: an adult man with a big round head, dark brown skin, a bald head, a neat black moustache, round white eyes with black dot pupils, a cream short-sleeved shirt, a burgundy tie, black trousers and black shoes',gait:'a slow, dignified walk'},
  'hall-doorman':{who:'the doorman of the club hall: an adult man with a big round head, tan skin, a dark brown moustache, round white eyes with black dot pupils, a burgundy peaked cap that fully covers the top of his head, a burgundy waistcoat over a cream long-sleeved shirt, black trousers and black shoes',gait:'a formal, upright walk'},
  dancer:{who:'the dancer: a young man with a big round head, light skin, brown curly hair, round white eyes with black dot pupils, a black waistcoat over a cream long-sleeved shirt, a cream tie, black trousers and black shoes',gait:'a light, springy dancer walk'},
  'dancer-lady':{who:'the dancer lady: a young woman with a big round head, pale skin, blonde hair in a ponytail, round white eyes with black dot pupils, red lipstick, small gold earrings, a pink waistcoat over a cream long-sleeved blouse, a pink skirt and pink shoes',gait:'a light, graceful walk'},
  arkady:{who:'Arkady, the street doorman of the casino: an adult man with a big round head, light skin, a dark brown moustache, round white eyes with black dot pupils, a burgundy peaked cap that fully covers the top of his head, a burgundy doorman coat with buttons, black trousers and black shoes',gait:'a formal, upright, dignified walk'},
  gosha:{who:'Gosha, the taxi driver: a stocky adult man with a big round head, brown skin, a black moustache, a slightly tired face, round white eyes with black dot pupils, a dark grey flat cap that fully covers the top of his head, a brown padded jacket with buttons, a dark grey scarf, dark trousers and black shoes',gait:'a relaxed, slightly slouching walk'},
  lyonya:{who:'Lyonya, the tourist: a young man with a big round head, light skin, a little ginger hair at the sides, round white eyes with black dot pupils, a teal knitted hat that fully covers the top of his head, an orange puffy winter jacket, a teal scarf, blue jeans and brown boots',gait:'a curious, eager walk'},
};
export const JOBS={};
const job=(id,size,images,prompt)=>{JOBS[id]={size,images,prompt};};
job('mascot-base','1536x1024',['src/mascot-ref.png'],`Image 1 shows Zolotik, the casino mascot, drawn in our game's code style: a person in a big round golden casino chip costume. The chip is gold with cream notches around the rim, a round cut-out in the upper middle shows a smiling face with big round eyes and brown hair, below it a small cream crown and the word ROYAL. Short brown legs and black shoes stick out below the chip. Redraw this SAME mascot in the ${STYLE} Give him short golden arms with white cartoon gloves.
OUTPUT: one production sprite sheet, exactly 1536 pixels wide by 1024 pixels tall, a 4 by 2 regular grid, 8 cells of 384 by 512 pixels, all facing the viewer.
Row 1 left to right: STANDING neutral with arms down; WALKING left foot forward with the chip tilted slightly; WALKING right foot forward with the chip tilted the other way; WAVING one gloved hand high above the chip.
Row 2 left to right: WAVING the same hand at a different angle; POSING for a photo with both arms raised in a cheerful V and a big smile; GREETING with a small bow, the chip tilted forward and one hand on the chest; RESTING tired, arms hanging, eyes half closed, sweat drop.
Each cell contains exactly ONE complete copy of the SAME mascot, identical colours and proportions, centered, same scale in every cell, feet baseline 16 pixels above cell bottom, 16 pixels empty margin on all sides.
Genuinely transparent background, no floor, shadows, labels, extra text, numbers, grid lines or decorations.`);
for(const [id,{who,gait}] of Object.entries(WHO))job(id+'-base','1024x1536',[fs.existsSync(`${DIR}src/${id}-ref-v2.png`)?`src/${id}-ref-v2.png`:`src/${id}-ref.png`],`Image 1 shows ${who}, drawn in our game's code style: facing front, right profile, back, and one more pose. Redraw this SAME character, same face, hair, outfit and colours, in the ${STYLE}
Make the drawing clean, well proportioned and appealing: the profile view must be a real side view with the face, nose and body turned to the side, not a front head stuck on a side body.
OUTPUT: one production sprite sheet, exactly 1024 pixels wide by 1536 pixels tall, a 4 by 4 regular grid, 16 cells of 256 by 384 pixels.
Each cell contains exactly ONE complete full-body copy of the SAME character, identical face, colors, outfit and proportions.
In the FRONT row the face looks straight at the viewer in every pose, both eyes and the whole face symmetrical, never turned to the side.
Rows top to bottom: FRONT facing viewer, LEFT profile facing left, RIGHT profile facing right, BACK facing away.
Every pose in a row faces exactly the same direction. Never mirror or turn around between steps.
Columns left to right: STANDING neutral, WALKING left foot forward, WALKING right foot forward, SITTING on an invisible stool.
In the FRONT and BACK walking poses the arms swing beside the body, slightly out to the sides, never in front of or behind the torso.
Every hand is drawn once, crisp, solid and opaque: no extra, ghost or semi-transparent hands, arms or feet.
Sitting has bent knees, seated hips and visible full feet.
The walk is ${gait}. In EVERY row the two walking poses clearly differ: the arms swing opposite to the legs, never hanging still, and the knees bend.
In the FRONT and BACK rows each leg stays under its own hip and the legs never cross or overlap: in one pose the left knee lifts clearly with that foot raised off the ground, in the other pose the right knee; the planted foot stays on the baseline; both feet point the same way as the body.
In the profile rows both feet point in the facing direction; one leg steps forward and the other back.
Each figure centered in its own cell, same scale in every cell, feet baseline 16 pixels above cell bottom, 16 pixels empty margin on all sides.
Genuinely transparent background, no floor, chair, props, tools, trays, shadows, labels, text, numbers, grid lines or decorations.`);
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
  const {extra2}=await import('./poses2.mjs');extra2(job,WHO);
  const wanted=process.argv.slice(2), queue=Object.entries(JOBS).filter(([id])=>wanted.includes(id));
  console.log('jobs',queue.map(([id])=>id).join(' '));
  const worker=async()=>{while(queue.length){const [id,j]=queue.shift();await run(id,j);}};
  await worker();
}
