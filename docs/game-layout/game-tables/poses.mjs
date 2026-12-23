import fs from 'node:fs';import {fileURLToPath} from 'node:url';
const W='the club REFEREE: an adult woman with a big round head, light skin, a short dark brown bob haircut with a straight fringe, thin round black glasses, a black and white striped referee shirt, a small black bow tie, a silver whistle on a red cord, black trousers and white sneakers';
const K='Keep EXACTLY the same canvas size, framing, scale and body proportions as image 1: the same big round head, the same short legs and body width; the feet stay on the same baseline. Same South Park paper-cutout cartoon style, same outline weight and colours, same face, hair and outfit. Every hand is drawn once, solid and opaque. Genuinely transparent background, no floor, shadow or anything else except the items the change names.';
export const POSES={
 'judge-whistle':['down-stand','starting a match: blowing the silver whistle held at her lips with one hand, cheeks puffed, her other arm raised straight up with an open palm.'],
 'judge-winner':['down-stand','announcing the winner: one arm stretched out to the side pointing with an open palm, the other hand on her hip, a small satisfied smile.'],
 'judge-watch':['right-stand','watching a game closely: leaning slightly forward, hands clasped behind her back, eyes looking down in front of her, one eyebrow raised.'],
 'judge-clock':['down-stand','checking the time: holding a round silver stopwatch at chest height in one hand and looking down at it, the other hand holding a small notebook.'],
 'judge-stop':['right-stand','stopping an argument: a strict frown, her front arm stretched forward with an open palm like a stop sign, the other hand holding a yellow card at her side.'],
};
const cell={'down-stand':[0,0],'right-stand':[2,0]};
export async function prepare(){const sharp=(await import('sharp')).default;const sheet=await sharp('raw/judge-base.png').resize(1024,1536).png().toBuffer();
 for(const [id,[c]] of Object.entries(POSES)){const [r,k]=cell[c];const p=await sharp(sheet).extract({left:k*256,top:r*384,width:256,height:384}).resize(640,960).png().toBuffer();
  await sharp({create:{width:1024,height:1024,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite([{input:p,left:192,top:32}]).png().toFile(`src/${id}-src.png`);}}
export const JOBS=Object.fromEntries(Object.entries(POSES).map(([id,[,t]])=>[id,{size:'1024x1024',images:[`src/${id}-src.png`],prompt:`Image 1 shows ${W}. Change ONLY the pose: ${t}\n${K}`}]));
if(process.argv[1]===fileURLToPath(import.meta.url))await prepare();
