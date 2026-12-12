// Extra animation frames. Source: a base cell, an earlier pose ('pose:<id>') or a mascot cell ('mascot:<row>,<col>').
import fs from 'node:fs';
import {createRequire} from 'node:module';
const DIR=new URL('.',import.meta.url).pathname;
const CELL={'up-stand':[3,0],'down-stand':[0,0],'right-stand':[2,0],'right-stepA':[2,1],'right-stepB':[2,2],'down-stepA':[0,1],'down-stepB':[0,2],'up-stepA':[3,1],'up-stepB':[3,2]};
const P={
  'waiter-tray-2':['waiter','pose:waiter-tray','the next walking step: the other leg steps forward and the free arm swings the other way; the tray stays level on the raised palm with the same two drinks.'],
  'waiter-place':['waiter','right-stand','bending slightly forward and placing a cocktail glass on an invisible table in front of him with his front hand; his other hand holds an empty round silver tray down at his side.'],
  'waiter-bow':['waiter','down-stand','a small polite bow: head tilted forward, one hand on his chest, an empty round silver tray tucked under his other arm.'],
  'waiter-wipe-1':['waiter','right-stand','polishing the top of a small round cafe table in front of him with a white cloth: bending a little forward, his front hand with the cloth reaching far forward over the table.'],
  'waiter-wipe-2':['waiter','pose:waiter-wipe-1','the same small round cafe table and the same pose, but his hand with the white cloth is pulled back to the near edge of the table top.'],
  'waiter-polish':['waiter','down-stand','polishing a clear wine glass with a white towel at chest height, looking at the glass critically.'],
  'waiter-yawn':['waiter','down-stand','a big yawn: mouth wide open, eyes squeezed shut, one hand covering his mouth.'],
  'cleaner-mop-2':['cleaner','pose:cleaner-mop','the mop head swung to the other side of her feet, her hands and the handle tilted the other way; the blue bucket stays where it is.'],
  'cleaner-wring':['cleaner','down-stand','bent forward wringing a grey mop head into a small blue plastic bucket on the floor in front of her, both hands twisting the mop handle.'],
  'cleaner-sweat':['cleaner','down-stand','tired: wiping her forehead with the back of one hand, a sweat drop, a wooden mop handle leaning against her shoulder held by the other hand, the mop head on the floor.'],
  'cleaner-scold':['cleaner','right-stand','scolding someone in front of her: frowning angrily, mouth open, wagging her raised front index finger, the other hand on her hip.'],
  'janitor-shovel-2':['janitor','pose:janitor-shovel','pushing the wide snow shovel further forward along the ground, leaning more, a bigger heap of white snow on the blade.'],
  'janitor-throw':['janitor','right-stand','tossing snow: swinging a wide snow shovel up and to the side, a spray of white snow flying off the blade.'],
  'janitor-lean':['janitor','right-stand','resting: both hands folded on the top of the long handle of a snow shovel standing upright in front of him, leaning on it, a tired sigh.'],
  'janitor-warm':['janitor','down-stand','warming his hands: both hands cupped in front of his mouth, blowing into them, a small white puff of breath.'],
  'gardener-water-2':['gardener','pose:gardener-water','the green watering can tilted further forward, a fuller stream of blue water pouring down.'],
  'gardener-trim-1':['gardener','right-stand','trimming a bush: holding big garden shears forward in both hands, the blades wide open.'],
  'gardener-trim-2':['gardener','right-stand','trimming a bush: holding big garden shears forward in both hands, the blades snapped shut, a couple of small green leaves falling.'],
  'gardener-wipe':['gardener','down-stand','wiping his forehead with a white handkerchief, eyes closed, a content sigh.'],
  'gardener-parrot':['gardener','up-stand','seen from behind, one hand raised up and forward holding out a small seed, his head tilted up, as if feeding a bird above him.'],
  'hostess-greet-2':['hostess','pose:hostess-greet','a small welcoming nod: head tilted slightly forward, the open hand lowered a little, still smiling.'],
  'hostess-write':['hostess','down-stand','writing in an open guest book held on one forearm with a pen in the other hand, looking down at the page. Her hair keeps exactly the same auburn brown colour as in the image.'],
  'hostess-point':['hostess','right-stand','explaining: pointing forward and up with her front hand at something on the wall, a friendly smile, the other hand at her waist.'],
  'hostess-phone':['hostess','down-stand','talking on an old-fashioned black telephone receiver held to her ear, the other hand gesturing, a lively face.'],
  'sommelier-tray-2':['sommelier','pose:sommelier-tray','the next walking step: the other leg steps forward; the tray with the same three champagne flutes stays level on the raised palm.'],
  'sommelier-pour':['sommelier','right-stand','pouring red wine from a dark green bottle held in his front hand into a wine glass held in his other hand at chest height.'],
  'sommelier-swirl':['sommelier','down-stand','tasting: holding a glass of red wine under his nose, swirling it, eyes closed, sniffing with pleasure.'],
  'sommelier-nod':['sommelier','down-stand','an approving nod: a satisfied smile, the glass of red wine raised slightly in one hand, the other hand giving a thumbs up.'],
  'hall-doorman-open':['hall-doorman','right-stand','inviting someone in: a sweeping gesture of his front arm forward and to the side as if opening a door, a slight bow.'],
  'hall-doorman-watch':['hall-doorman','down-stand','checking a gold pocket watch on a chain held in one hand, looking down at it.'],
  'hall-doorman-yawn':['hall-doorman','down-stand','a big yawn: mouth wide open, eyes squeezed shut, one hand covering his mouth.'],
  'dancer-waltz-2':['dancer','pose:dancer-waltz','the next waltz step: the other foot steps forward and his body sways the other way, arms still in the waltz hold. Keep exactly the short stubby legs, the chunky body and the big head of the image: the legs are no longer than the head is tall, and both feet stay on the floor.'],
  'dancer-bow':['dancer','down-stand','a deep theatrical bow: bent forward, one arm across his waist, the other arm behind his back.'],
  'dancer-clap':['dancer','down-stand','clapping his hands happily in front of his chest, a big smile.'],
  'dancer-lady-waltz-2':['dancer-lady','pose:dancer-lady-waltz','the next waltz step: the other foot steps forward and her body sways the other way, arms still in the waltz hold, the skirt swinging. Keep exactly the short stubby legs, the chunky body and the big head of the image: the legs are no longer than the head is tall, and both feet stay on the floor.'],
  'dancer-lady-dip':['dancer-lady','right-stand','a small dance dip: leaning back a little, one arm raised up and forward as if held by her partner, the other arm curved back, a happy laugh. Keep exactly the short stubby legs, the chunky body and the big head of the image: the legs are no longer than the head is tall, and both feet stay on the floor.'],
  'dancer-lady-curtsy':['dancer-lady','down-stand','a curtsy: knees bent, holding the edges of her skirt out with both hands, head bowed, a sweet smile.'],
  'arkady-greet-2':['arkady','pose:arkady-greet','a welcoming nod: the open hand swept wider to the side, head tilted forward, still smiling.'],
  'arkady-brush':['arkady','down-stand','brushing snow off his shoulder with one hand, a few white snowflakes falling.'],
  'arkady-stomp':['arkady','down-stand','cold: hugging himself with both arms, one foot raised to stomp, shivering, teeth chattering.'],
  'arkady-rub':['arkady','down-stand','rubbing his hands together in front of his chest for warmth, a small white puff of breath.'],
  'gosha-smoke-2':['gosha','pose:gosha-smoke','the cigarette lowered to chest height between two fingers, blowing a round puff of grey smoke from pursed lips.'],
  'gosha-coffee-2':['gosha','pose:gosha-coffee','sipping: the white paper coffee cup raised to his lips, eyes closed.'],
  'gosha-lean':['gosha','right-stand','relaxed: leaning back, arms crossed on his chest, one ankle crossed over the other, a bored face.'],
  'gosha-phone':['gosha','right-stand','talking on a black mobile phone held to his ear, the other hand gesturing, an animated face.'],
  'gosha-stretch':['gosha','down-stand','stretching his back: both hands on his lower back, leaning backwards, eyes closed, mouth open.'],
  'lyonya-flash':['lyonya','pose:lyonya-photo','the same pose at the moment of the shot: a bright white star of camera flash bursting from the camera.'],
  'lyonya-laugh':['lyonya','pose:lyonya-review','laughing at the photo: eyes squeezed shut, mouth wide open, the camera still in both hands.'],
  'lyonya-selfie':['lyonya','down-stand','taking a selfie: holding a black camera up at arm length, the other hand making a peace sign, a big grin.'],
  'lyonya-map':['lyonya','down-stand','holding a big unfolded paper city map with both hands in front of his chest, a puzzled face, one eyebrow raised.'],
  'waiter-carry-down-A':['waiter','down-stepA','keep exactly the same walking step and leg position, facing the viewer, now carrying a round silver serving tray with a cocktail glass and a tumbler of juice balanced flat on the palm of one raised hand at shoulder height. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'waiter-carry-down-B':['waiter','down-stepB','keep exactly the same walking step and leg position, facing the viewer, now carrying a round silver serving tray with a cocktail glass and a tumbler of juice balanced flat on the palm of one raised hand at shoulder height. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'waiter-carry-up-A':['waiter','up-stepA','keep exactly the same walking step and leg position, seen from behind, facing away, now carrying a round silver serving tray with a cocktail glass and a tumbler of juice balanced flat on the palm of one raised hand at shoulder height. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'waiter-carry-up-B':['waiter','up-stepB','keep exactly the same walking step and leg position, seen from behind, facing away, now carrying a round silver serving tray with a cocktail glass and a tumbler of juice balanced flat on the palm of one raised hand at shoulder height. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'sommelier-carry-down-A':['sommelier','down-stepA','keep exactly the same walking step and leg position, facing the viewer, now carrying a round silver serving tray with three tall champagne flutes balanced flat on the palm of one raised hand at shoulder height. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'sommelier-carry-down-B':['sommelier','down-stepB','keep exactly the same walking step and leg position, facing the viewer, now carrying a round silver serving tray with three tall champagne flutes balanced flat on the palm of one raised hand at shoulder height. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'sommelier-carry-up-A':['sommelier','up-stepA','keep exactly the same walking step and leg position, seen from behind, facing away, now carrying a round silver serving tray with three tall champagne flutes balanced flat on the palm of one raised hand at shoulder height. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'sommelier-carry-up-B':['sommelier','up-stepB','keep exactly the same walking step and leg position, seen from behind, facing away, now carrying a round silver serving tray with three tall champagne flutes balanced flat on the palm of one raised hand at shoulder height. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'gardener-carry-right-A':['gardener','right-stepA','keep exactly the same walking step and leg position, in right profile facing right, now carrying a green metal watering can carried by its handle in one hand, hanging down beside his leg. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'gardener-carry-right-B':['gardener','right-stepB','keep exactly the same walking step and leg position, in right profile facing right, now carrying a green metal watering can carried by its handle in one hand, hanging down beside his leg. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'gardener-carry-down-A':['gardener','down-stepA','keep exactly the same walking step and leg position, facing the viewer, now carrying a green metal watering can carried by its handle in one hand, hanging down beside his leg. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'gardener-carry-down-B':['gardener','down-stepB','keep exactly the same walking step and leg position, facing the viewer, now carrying a green metal watering can carried by its handle in one hand, hanging down beside his leg. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'gardener-carry-up-A':['gardener','up-stepA','keep exactly the same walking step and leg position, seen from behind, facing away, now carrying a green metal watering can carried by its handle in one hand, hanging down beside his leg. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'gardener-carry-up-B':['gardener','up-stepB','keep exactly the same walking step and leg position, seen from behind, facing away, now carrying a green metal watering can carried by its handle in one hand, hanging down beside his leg. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'cleaner-carry-right-A':['cleaner','right-stepA','keep exactly the same walking step and leg position, in right profile facing right, now carrying a wooden mop held upright in one hand beside her body, the grey mop head near the floor. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'cleaner-carry-right-B':['cleaner','right-stepB','keep exactly the same walking step and leg position, in right profile facing right, now carrying a wooden mop held upright in one hand beside her body, the grey mop head near the floor. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'cleaner-carry-down-A':['cleaner','down-stepA','keep exactly the same walking step and leg position, facing the viewer, now carrying a wooden mop held upright in one hand beside her body, the grey mop head near the floor. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'cleaner-carry-down-B':['cleaner','down-stepB','keep exactly the same walking step and leg position, facing the viewer, now carrying a wooden mop held upright in one hand beside her body, the grey mop head near the floor. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'cleaner-carry-up-A':['cleaner','up-stepA','keep exactly the same walking step and leg position, seen from behind, facing away, now carrying a wooden mop held upright in one hand beside her body, the grey mop head near the floor. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'cleaner-carry-up-B':['cleaner','up-stepB','keep exactly the same walking step and leg position, seen from behind, facing away, now carrying a wooden mop held upright in one hand beside her body, the grey mop head near the floor. The item is held firmly by the hand, not floating, and stays the same in every frame.'],
  'janitor-carry-right-A':['janitor','right-stepA','keep exactly the same walking step and leg position, in right profile facing right, now carrying a wide snow shovel with a wooden handle resting on one shoulder, held by the handle with one hand. The item is held firmly, not floating, and stays the same in every frame.'],
  'janitor-carry-right-B':['janitor','right-stepB','keep exactly the same walking step and leg position, in right profile facing right, now carrying a wide snow shovel with a wooden handle resting on one shoulder, held by the handle with one hand. The item is held firmly, not floating, and stays the same in every frame.'],
  'janitor-carry-down-A':['janitor','down-stepA','keep exactly the same walking step and leg position, facing the viewer, now carrying a wide snow shovel with a wooden handle resting on one shoulder, held by the handle with one hand. The item is held firmly, not floating, and stays the same in every frame.'],
  'janitor-carry-down-B':['janitor','down-stepB','keep exactly the same walking step and leg position, facing the viewer, now carrying a wide snow shovel with a wooden handle resting on one shoulder, held by the handle with one hand. The item is held firmly, not floating, and stays the same in every frame.'],
  'janitor-carry-up-A':['janitor','up-stepA','keep exactly the same walking step and leg position, seen from behind, facing away, now carrying a wide snow shovel with a wooden handle resting on one shoulder, held by the handle with one hand. The item is held firmly, not floating, and stays the same in every frame.'],
  'janitor-carry-up-B':['janitor','up-stepB','keep exactly the same walking step and leg position, seen from behind, facing away, now carrying a wide snow shovel with a wooden handle resting on one shoulder, held by the handle with one hand. The item is held firmly, not floating, and stays the same in every frame.'],
  'lyonya-carry-right-A':['lyonya','right-stepA','keep exactly the same walking step and leg position, in right profile facing right, now with a small black photo camera on a thin strap, resting on the front of his orange jacket. The item is held firmly, not floating, and stays the same in every frame.'],
  'lyonya-carry-right-B':['lyonya','right-stepB','keep exactly the same walking step and leg position, in right profile facing right, now with a small black photo camera on a thin strap, resting on the front of his orange jacket. The item is held firmly, not floating, and stays the same in every frame.'],
  'lyonya-carry-down-A':['lyonya','down-stepA','keep exactly the same walking step and leg position, facing the viewer, now with a small black photo camera on a thin strap, resting on the front of his orange jacket. The item is held firmly, not floating, and stays the same in every frame.'],
  'lyonya-carry-down-B':['lyonya','down-stepB','keep exactly the same walking step and leg position, facing the viewer, now with a small black photo camera on a thin strap, resting on the front of his orange jacket. The item is held firmly, not floating, and stays the same in every frame.'],
  'lyonya-carry-up-A':['lyonya','up-stepA','keep exactly the same walking step and leg position, seen from behind, facing away, now with a small black photo camera on a thin strap, resting on the front of his orange jacket. The item is held firmly, not floating, and stays the same in every frame.'],
  'lyonya-carry-up-B':['lyonya','up-stepB','keep exactly the same walking step and leg position, seen from behind, facing away, now with a small black photo camera on a thin strap, resting on the front of his orange jacket. The item is held firmly, not floating, and stays the same in every frame.'],
  'mascot-dance-1':['mascot','mascot:0,0','dancing: jumping up with one leg kicked out to the side, both gloved arms out, the chip tilted, a big happy smile.'],
  'mascot-dance-2':['mascot','mascot:0,0','dancing: jumping up with the other leg kicked out to the other side, both gloved arms up, the chip tilted the other way, a big happy smile.'],
  'mascot-highfive':['mascot','mascot:0,0','offering a high five: one gloved hand raised forward with the palm out, a big grin.'],
};
export const POSES2=P;
const keep=`Keep EXACTLY the same canvas size, framing, scale and body proportions as image 1: the same big round head, the same short stubby legs and the same body width; do not make the character taller, thinner or more realistic; the head stays the same size and the feet stay on the same baseline unless the change says otherwise. Same South Park paper-cutout cartoon style, same outline weight and colours, same character, same face, hair and outfit. Every hand drawn once, crisp and opaque. Genuinely transparent background, no floor, shadow or anything else except the items the change names.`;
export async function prepare2(){
  const sharp=createRequire(import.meta.url)('sharp');
  for(const [id,[who,src]] of Object.entries(P)){
    const out=`${DIR}src/${id}-src.png`; if(fs.existsSync(out))continue;
    if(src.startsWith('pose:')){const f=`${DIR}raw/${src.slice(5)}.png`; if(!fs.existsSync(f))continue; await sharp(f).resize(1024,1024).png().toFile(out); continue;}
    if(src.startsWith('mascot:')){const [r,c]=src.slice(7).split(',').map(Number);
      const sheet=await sharp(`${DIR}raw/mascot-base.png`).resize(1536,1024).png().toBuffer();
      const piece=await sharp(sheet).extract({left:c*384,top:r*512,width:384,height:512}).resize(768,1024).png().toBuffer();
      await sharp({create:{width:1024,height:1024,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite([{input:piece,left:128,top:0}]).png().toFile(out); continue;}
    const [r,c]=CELL[src];
    const sheet=await sharp(`${DIR}raw/${who}-base.png`).resize(1024,1536).png().toBuffer();
    const piece=await sharp(sheet).extract({left:c*256,top:r*384,width:256,height:384}).resize(640,960).png().toBuffer();
    await sharp({create:{width:1024,height:1024,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite([{input:piece,left:192,top:32}]).png().toFile(out);
  }
}
export function extra2(job,WHO){
  const mascot='Zolotik, the casino mascot: a person in a big round golden casino chip costume with a smiling face in a round cut-out, a small cream crown and the word ROYAL on the chip, short golden arms with white cartoon gloves, short brown legs and black shoes';
  for(const [id,[who,,change]] of Object.entries(P))job(id,'1024x1024',[`src/${id}-src.png`],`Image 1 shows ${who==='mascot'?mascot:WHO[who].who}. Change ONLY the pose: ${change}\n${keep}`);
}
if(process.argv[1]===new URL(import.meta.url).pathname)await prepare2();
