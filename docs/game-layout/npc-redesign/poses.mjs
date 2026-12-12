// Work poses: each is an edit of one base cell, enlarged 2.5 times at (192, 32) of a transparent 1024 square.
import fs from 'node:fs';
import {createRequire} from 'node:module';
const DIR=new URL('.',import.meta.url).pathname;
const CELL={'up-stand':[3,0],'down-stand':[0,0],'right-stand':[2,0],'right-stepA':[2,1]};
export const POSES={
  'waiter-tray':['waiter','right-stepA','walking with a round silver serving tray balanced flat on the palm of his raised front hand at shoulder height, a cocktail glass and a tumbler of juice standing on the tray, his other arm swinging, a proud polite smile. The tray is held firmly by his hand, not floating.'],
  'cleaner-mop':['cleaner','down-stand','mopping the floor: holding a long wooden mop handle with both hands in front of her body, the grey mop head on the floor beside her feet, a small blue plastic bucket on the floor next to her, a focused face. The mop is gripped by her hands.'],
  'janitor-shovel':['janitor','right-stand','clearing snow: leaning forward and pushing a wide snow shovel along the ground in front of him, both hands gripping the long wooden handle, a little heap of white snow on the blade, a grumpy determined face. The shovel is gripped by his hands.'],
  'gardener-water':['gardener','right-stand','watering plants: holding a green metal watering can by its handle in his front hand, tilted forward so a thin stream of blue water pours from the spout toward the ground in front of him, his other hand on his hip, a content face. The can is gripped by his hand.'],
  'hostess-greet':['hostess','down-stand','welcoming guests: a warm smile, one hand open and extended to the side as an inviting gesture, the other hand at her waist, head tilted slightly.'],
  'sommelier-tray':['sommelier','right-stepA','walking with a round silver serving tray balanced flat on the palm of his raised front hand at shoulder height, three tall champagne flutes with golden sparkling wine standing on the tray, his other arm behind his back, a dignified face. The tray is held firmly by his hand, not floating.'],
  'hall-doorman-greet':['hall-doorman','right-stand','greeting a guest: touching the peak of his cap with his front hand, a slight polite bow, a friendly smile.'],
  'dancer-waltz':['dancer','right-stand','dancing a waltz: his front arm raised forward at shoulder height as if holding his partner\'s hand, his other arm curved forward at chest height as if around her waist, up on his toes, a happy dreamy smile.'],
  'dancer-lady-waltz':['dancer-lady','right-stand','dancing a waltz: her front arm raised forward at shoulder height as if holding her partner\'s hand, her other hand reaching forward to rest on an invisible shoulder, up on her toes, a happy dreamy smile.'],
  'dancer-lady-twirl':['dancer-lady','down-stand','twirling in a dance: one arm raised high above her head, the other arm out to the side, her skirt flaring out, her ponytail swinging, eyes closed, a joyful smile.'],
  'arkady-greet':['arkady','down-stand','greeting visitors: touching the peak of his cap with one hand, the other hand open toward the side as an invitation to come in, a warm welcoming smile.'],
  'gosha-smoke':['gosha','right-stand','smoking: holding a lit white cigarette between two fingers at his lips, eyes half closed, a thin wisp of grey smoke rising from the tip.'],
  'gosha-coffee':['gosha','right-stand','holding a white paper coffee cup with a lid in his front hand at chest height, a thin wisp of steam rising, a tired content face.'],
  'gosha-watch':['gosha','right-stand','checking the time: his front forearm raised in front of his chest, looking down at a wristwatch on it, a slightly impatient face.'],
  'lyonya-photo':['lyonya','up-stand','seen from behind, taking a photo: holding a black camera up to his face with both hands, elbows out, his head tilted a little back as he aims at something above.'],
  'lyonya-review':['lyonya','down-stand','looking down happily at the screen of a black camera held in both hands at chest height, a delighted smile.'],
};
const keep=who=>`Keep EXACTLY the same canvas size, framing, scale and body proportions as image 1: the same big round head, the same short stubby legs and the same body width; do not make the character taller, thinner or more realistic; the head stays the same size and the feet stay on the same baseline. Same South Park paper-cutout cartoon style, same outline weight and colours, same character, same face, hair and outfit. Genuinely transparent background, no floor, shadow or anything else except the items the change names.`;
export async function prepare(){
  const sharp=createRequire(import.meta.url)('sharp');
  for(const [id,[who,cell]] of Object.entries(POSES)){
    if(!fs.existsSync(`${DIR}raw/${who}-base.png`)||fs.existsSync(`${DIR}src/${id}-src.png`))continue;
    const [r,c]=CELL[cell];
    const sheet=await sharp(`${DIR}raw/${who}-base.png`).resize(1024,1536).png().toBuffer();
    const piece=await sharp(sheet).extract({left:c*256,top:r*384,width:256,height:384}).resize(640,960).png().toBuffer();
    await sharp({create:{width:1024,height:1024,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite([{input:await sharp(piece).extract({left:0,top:0,width:640,height:992-32>960?960:960}).png().toBuffer(),left:192,top:32}]).png().toFile(`${DIR}src/${id}-src.png`);
  }
}
export function extra(job,STYLE,WHO){
  for(const [id,[who,,change]] of Object.entries(POSES))job(id,'1024x1024',[`src/${id}-src.png`],`Image 1 shows ${WHO[who].who}. Change ONLY the pose: ${change}\n${keep(who)}`);
}
if(process.argv[1]===new URL(import.meta.url).pathname)await prepare();
