// Paid a6api requests through the local SSH gateway. Never retried automatically.
import {execFile} from 'node:child_process';import fs from 'node:fs';
const S='South Park paper-cutout cartoon: flat colored construction paper, bold simple dark outlines, no gradients, no realism, no 3D rendering.';
const F=`Style: ${S} Match the furniture of image 2 (our club hall): the same dark outline weight, the same warm muted palette of dark walnut, brass, burgundy and deep green, the same camera: seen from the front and slightly from above.
Exactly ONE object, complete, centered, crisp edges, at least 40 pixels of empty margin on every side. Genuinely transparent background. No people, no floor, no carpet, no shadow on the floor, no text, no letters, no logos, no labels.`;
export const JOBS={
 'chess-table':{size:'1536x1024',images:['src/chess-now.png','src/style-hall.png'],prompt:`Image 1 shows the plain chess table now used in our game. Draw a beautiful new CHESS TABLE to replace it: a sturdy club table of dark walnut with a carved edge, thin brass inlay and two turned legs visible in front, a wide top seen clearly from above. An inlaid 8 by 8 chess board fills the middle of the top. The two opponents sit at the LEFT and RIGHT ends of the table, so all 16 cream pieces stand in the two columns at the LEFT side of the board and all 16 black pieces in the two columns at the RIGHT side, in the starting position, simple readable silhouettes. A small brass double chess clock stands at the far edge of the table top, in the middle. No chairs. The object is about 1.8 times wider than tall.
${F}`},
 'chair':{size:'1024x1024',images:['src/chess-now.png','src/style-hall.png'],prompt:`Draw ONE low club CHAIR for a chess player in pure SIDE VIEW, facing RIGHT: the backrest is on the left, the open seat faces right. Dark walnut frame, a padded burgundy seat and a padded burgundy backrest with small brass buttons, short legs. The seat height is about 40 percent of the total height. Image 1 shows the simple stools it replaces.
${F}`},
 'pool-table':{size:'1536x1024',images:['src/pool-now.png','src/style-hall.png'],prompt:`Image 1 shows the billiard table now used in our game. Draw a richer new BILLIARD TABLE to replace it, same proportions and same camera: deep green cloth seen from above, six pockets with brass corners and dark leather nets, carved walnut rails with small brass diamond marks, a front apron with a carved pattern, sturdy turned walnut legs. On the cloth: a neat triangle of coloured balls at the right, one white cue ball at the left and one cue stick lying diagonally behind the cue ball.
${F}`},
 'hockey-table':{size:'1024x1536',images:['src/hockey-now.png','src/style-hall.png'],prompt:`Image 1 shows the air hockey table now used in our game. Draw a richer new AIR HOCKEY TABLE to replace it, same orientation: the long side runs from top to bottom, the two players stand at the TOP and at the BOTTOM short ends. A cream playing surface with tiny air holes, a teal centre line and centre circle, a goal slot in the middle of the top end and of the bottom end, a rounded red rim with brass bolts, a small dark score lamp panel without digits on the front side, short sturdy dark legs. On the surface: a red striker near the top, a blue striker near the bottom, one dark puck in the middle. The object is about 1.15 times taller than wide.
${F}`},
 'tsu-table':{size:'1536x1024',images:['src/pool-new.png','src/style-hall.png'],prompt:`Image 1 shows the new billiard table of our game club. Draw a matching small table for the game ROCK PAPER SCISSORS from the same furniture set: an oval club table with a deep green felt top seen from above, a dark walnut rim with thin brass inlay and brass studs, two sturdy turned walnut legs with brass rings visible in front. On the felt, in one row, three round cream medallions with thin brass borders, each with one simple cartoon hand sign drawn in bold outline: a fist, an open flat palm, two fingers like scissors. No balls, no cue, no pockets. The object is about 1.7 times wider than tall.
${F}`},
 'judge-base':{size:'1024x1536',images:['src/style-people.png'],prompt:`Image 1 shows two people who work in our game club; they only show the drawing style and body proportions. Draw a NEW colleague: the club REFEREE who watches chess, billiards and air hockey games: an adult woman with a big round head, light skin, a neat short dark brown bob haircut with a straight fringe, thin round black glasses, round white eyes with black dot pupils, a calm strict fair face, a referee shirt with vertical black and white stripes and short sleeves, a small black bow tie, a silver whistle on a red cord on her chest, black trousers and white sneakers.
Style: ${S} Large round head, tiny body, short legs, exactly like image 1. No anime.
The profile view must be a real side view with the face, nose and body turned to the side, not a front head stuck on a side body.
OUTPUT: one production sprite sheet, exactly 1024 pixels wide by 1536 pixels tall, a 4 by 4 regular grid, 16 cells of 256 by 384 pixels.
Each cell contains exactly ONE complete full-body copy of the SAME referee, identical face, colors, outfit and proportions.
In the FRONT row the face looks straight at the viewer in every pose, symmetrical, never turned to the side.
Rows top to bottom: FRONT facing viewer, LEFT profile facing left, RIGHT profile facing right, BACK facing away.
Every pose in a row faces exactly the same direction. Never mirror or turn around between steps.
Columns left to right: STANDING neutral, WALKING left foot forward, WALKING right foot forward, SITTING on an invisible stool.
In the FRONT and BACK walking poses the arms swing beside the body, slightly out to the sides. Every hand is drawn once, crisp, solid and opaque: no extra, ghost or semi-transparent hands, arms or feet.
Sitting has bent knees, seated hips and visible full feet. The walk is calm, upright and attentive. In EVERY row the two walking poses clearly differ: arms swing opposite to the legs and the knees bend.
In the FRONT and BACK rows each leg stays under its own hip and the legs never cross. In the profile rows both feet point in the facing direction.
Each figure centered in its own cell, same scale in every cell, feet baseline 16 pixels above cell bottom, 16 pixels empty margin on all sides.
Genuinely transparent background, no floor, chair, props, shadows, labels, text, numbers, grid lines or decorations.`},
};
try{const m=await import('./poses.mjs');Object.assign(JOBS,m.JOBS);}catch{}
const run=(id,j)=>new Promise(done=>{
 const a=['-sS','-m','335','http://127.0.0.1:8766/v1/images/edits','-H','Authorization: Bearer royal-local','--form-string','model=gpt-image-2.6-flare','--form-string','size='+j.size,'--form-string','quality=high','--form-string','background=transparent','--form-string','output_format=png','--form-string','n=1'];
 for(const i of j.images)a.push('-F','image[]=@'+i);a.push('--form-string','prompt='+j.prompt,'-o',`raw/${id}.json`,'-w','%{http_code}');
 const t=Date.now();execFile('curl',a,async(e,out)=>{let n=e?String(e.message).slice(-160):out;try{const r=JSON.parse(fs.readFileSync(`raw/${id}.json`,'utf8')),d=r.data?.[0];
  if(d?.b64_json)fs.writeFileSync(`raw/${id}.png`,Buffer.from(d.b64_json,'base64'));else if(d?.url)fs.writeFileSync(`raw/${id}.png`,Buffer.from(await(await fetch(d.url)).arrayBuffer()));else n+=' '+JSON.stringify(r).slice(0,300);}catch(x){n+=' unreadable '+x.message;}
  console.log(id,n,Math.round((Date.now()-t)/1000)+'s');done();});});
const q=process.argv.slice(2).filter(id=>JOBS[id]&&!fs.existsSync(`raw/${id}.png`));
const w=async()=>{while(q.length){const id=q.shift();await run(id,JOBS[id]);}};await Promise.all([w(),w()]);
