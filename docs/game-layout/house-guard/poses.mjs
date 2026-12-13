// Every action pose of the redesigned house guard as an edit of one cell of raw/original-white.png
// (cell enlarged 2.5x on a white 1024 square, see src/cells). Left is the mirrored right profile.
const WHO='our casino club security guard, a South Park paper-cutout cartoon man with dark brown skin, a black flat-top haircut, big round white eyes, a black short-sleeve shirt, a thick gold chain, a yellow chevron patch on his sleeve, a black walkie-talkie on his belt, black trousers and shoes';
const KEEP='Keep EXACTLY the same canvas size, framing, scale and position as image 1: the head, hair, torso, belt, legs and feet stay in the same place and size unless the change says otherwise. Same flat paper-cutout cartoon style, same outline weight, same colours, same man, same face, chain, chevron patch and walkie-talkie. Flat pure white background (#FFFFFF), no shadows, no floor, no props, no other people, no text.';
const VIEW={f:'facing the viewer',r:'in right profile, facing right',b:'seen from behind, facing away from the viewer'};
const SRC={f:'o00',r:'o20',b:'o30'};
const FACE_ONLY=' Only the face changes; the body, arms and legs stay exactly as in image 1.';
const P={
  point:{f:'he points sternly at the viewer with his right index finger, the arm stretched forward and a little to the side, a hard frown',r:'he points sternly forward with his right index finger, the arm stretched straight out in front of him at shoulder height, a hard frown',b:'he points forward away from the viewer with his right arm stretched out ahead of him at shoulder height, so we see the arm and hand from behind'},
  grab:{f:'both his arms are raised, elbows bent outward, both open hands at the height of the top of his head with palms up, as if lifting a person lying horizontally above his head; his hands hold nothing; strained serious face',r:'both his arms are raised in front of his face, elbows bent, open hands at the height of the top of his head with palms up, as if lifting a person lying horizontally above him; his hands hold nothing',b:'both his arms are raised, elbows bent outward, both open hands at the height of the top of his head with palms up, as if lifting a person lying horizontally above his head; his hands hold nothing'},
  throwA:{f:'the wind-up of a big throw: both arms swung up and back behind his head, open hands, torso leaning slightly back, gritted teeth',r:'the wind-up of a big throw: both arms swung up and back behind his head, open hands, torso leaning back, gritted teeth',b:'the wind-up of a big throw: both arms swung up behind his head, open hands, torso leaning slightly back'},
  throwB:{f:'the release of a big throw: both arms thrust forward and up toward the viewer, open hands with fingers spread, torso leaning forward, mouth open with effort',r:'the release of a big throw: both arms thrust forward and up in front of him, open hands with fingers spread, torso leaning forward, mouth open with effort',b:'the release of a big throw: both arms thrust forward and up away from the viewer, open hands with fingers spread, torso leaning forward'},
  talk1:{f:'he talks calmly: his right hand raised in front of his chest with the palm up, explaining something, mouth closed in a slight smirk',r:'he talks calmly: his right forearm raised in front of his chest with the palm up, explaining something, mouth closed in a slight smirk',b:'he talks with a small gesture: his right forearm raised in front of his chest, the elbow visible from behind'},
  talk2:{f:'he talks: his right hand raised in front of his chest with the palm up, mouth open mid-word',r:'he talks: his right forearm raised in front of his chest with the palm up, mouth open mid-word'},
  look:{f:'he shades his eyes with his right hand held flat above his eyebrows like a visor and peers into the distance, squinting',r:'he shades his eyes with his right hand held flat above his eyebrows like a visor and peers far ahead, squinting',b:'he shades his eyes with his right hand held flat at his forehead like a visor and peers into the distance; we see the raised elbow and arm from behind'},
  inspect:{f:'he leans forward toward the viewer and a little to the side with his hands on his hips, squinting suspiciously',r:'he leans forward with his hands on his hips, head pushed ahead, squinting suspiciously',b:'he leans forward away from the viewer with his hands on his hips, head pushed ahead'},
  blink:{f:'his eyes are closed in a blink, both eyelids shut and drawn as simple curved lines.'+FACE_ONLY,r:'his eye is closed in a blink, the eyelid shut and drawn as a simple curved line.'+FACE_ONLY},
  glanceL:{f:'both pupils move to the far left side of his eyes (viewer\'s left), a suspicious sideways look, one eyebrow raised.'+FACE_ONLY,r:'his pupil moves to the very back of his eye, a suspicious look over his shoulder, one eyebrow raised.'+FACE_ONLY},
  glanceR:{f:'both pupils move to the far right side of his eyes (viewer\'s right), a suspicious sideways look, one eyebrow raised.'+FACE_ONLY,r:'his pupil moves to the very front of his eye, a narrow suspicious look ahead.'+FACE_ONLY},
  watch:{f:'he looks down at the floor just in front of him, pupils at the bottom of his eyes, head tilted slightly down, his right hand rubbing his chin thoughtfully',r:'he looks down at the floor just in front of him, head tilted slightly down, his right hand rubbing his chin thoughtfully'},
  fist1:{f:'he angrily shakes his raised right fist at shoulder height toward the viewer, furious eyebrows, teeth clenched',r:'he angrily shakes his raised right fist in front of him at shoulder height, furious eyebrows, teeth clenched',b:'he angrily shakes his raised right fist at shoulder height, seen from behind'},
  fist2:{f:'he shakes his right fist raised higher, above his head, mouth wide open shouting, furious eyebrows',r:'he shakes his right fist raised higher, above his head, mouth wide open shouting, furious eyebrows',b:'he shakes his right fist raised higher, above his head, seen from behind'},
};
export function extra(job){
  const edit=(src,view,change)=>`Image 1 is one frame of a hand-painted 2D game sprite: ${WHO}, ${VIEW[view]}. Repaint this same frame with ONLY this change: ${change}. ${KEEP}`;
  for(const [pose,views] of Object.entries(P))for(const [v,change] of Object.entries(views))job(`${v}-${pose}`,'1024x1024',[`src/cells/${SRC[v]}.png`],edit(SRC[v],v,change));
  // Carrying while walking: the walking legs of the sheet with the raised arms of the grab.
  const carry=(v,src,step)=>job(`${v}-carry${step}`,'1024x1024',[`src/cells/${src}.png`],edit(src,v,P.grab[v]+'. The legs and feet keep exactly the walking step of image 1'));
  carry('f','o01','A');carry('f','o02','B');carry('r','o21','A');carry('r','o22','B');carry('b','o31','A');carry('b','o32','B');
  // The back row of the sheet: one walkie-talkie, on the belt at the viewer's right.
  for(const s of ['o31','o32'])job(`b-fix-${s}`,'1024x1024',[`src/cells/${s}.png`],edit(s,'b','he wears exactly ONE black walkie-talkie, clipped to the back of his belt on the viewer\'s right side, the same as when he stands; remove any other walkie-talkie'));
}
// Second requests: the refused front carry step reworded, and the back steps that kept two radios.
export function retry(job){
  const KEEP2='Keep EXACTLY the same canvas size, framing, scale and position as image 1. Same flat paper-cutout cartoon style, same outline weight, same colours. Flat pure white background (#FFFFFF), no shadows, no floor, no props, no text.';
  job('f-carryB2','1024x1024',['src/cells/o02.png'],`Image 1 is one frame of a hand-painted 2D game sprite: our casino club security guard, a cartoon man with dark brown skin, black flat-top hair, a black shirt and a gold chain, facing the viewer, walking. Repaint this same frame with ONLY this change: both his arms are raised high with elbows bent outward and both open hands above his head, palms up, like a weightlifter holding a long bar overhead, but his hands are empty. The legs and feet keep exactly the walking step of image 1. ${KEEP2}`);
  for(const id of ['b-carryA','b-fix-o31'])job(`${id}-radio`,'1024x1024',[`raw/${id}.png`],`Image 1 is a cartoon security guard seen from behind. He wears TWO black walkie-talkies on his belt. Repaint this same image with ONLY this change: remove the walkie-talkie on the viewer's LEFT side, so only the one on the viewer's RIGHT side remains; paint his belt and trousers where it was. Everything else stays exactly the same. ${KEEP2}`);
}

// White sheets for the three backup guards, so their cells can be cleared like the house guard's.
export function backupSheets(job){
  for(const n of ['polyclinic','bodyguard','vakhtyorsha'])job(`${n}-white`,'1024x1536',[`src/${n}-v1.png`],`Image 1 is a finished 4 by 4 production sprite sheet of a cartoon character. Repaint it with ONLY this change: replace the whole painted background, including every glow, gradient and shadow around the figures, with a perfectly flat pure white background (#FFFFFF), no texture, no shadows. Keep every figure EXACTLY as it is: same position, size, pose, colors, outlines, face and clothes, and the same grid. No text, labels or grid lines.`);
}

// The three backup guards: the poses their duty can reach (no bar chat, no pointing), as edits of their sheet cells.
export const BACKUPS={
  polyclinic:{she:false,who:'a cartoon security guard of a Russian state polyclinic: a tired man of about sixty with a big belly, a balding head with grey hair at the sides, a bushy grey moustache, small glasses, a black short-sleeve uniform shirt with a yellow patch on the sleeve, grey trousers and brown slippers with white socks',keep:'same face, moustache, glasses, uniform, patch and slippers'},
  bodyguard:{she:false,who:'a cartoon movie bodyguard: a huge bald man with dark sunglasses, a coiled earpiece wire, a black suit, white shirt, black tie and black shoes',keep:'same face, sunglasses, earpiece, suit, shirt and tie'},
  vakhtyorsha:{she:true,who:'a cartoon strict elderly concierge grandmother: a short stout old woman with a grey hair bun, big glasses on a chain, a burgundy knitted cardigan with a black armband, a flowered dress, beige tights and brown slippers',keep:'same face, hair bun, glasses, cardigan, armband, dress and slippers'},
};
const BACKUP_POSES=['grab','throwA','throwB','look','inspect','blink','glanceL','glanceR','watch','fist1','fist2'];
export function backupPoses(job){
  for(const [ch,c] of Object.entries(BACKUPS)){
    const fix=t=>c.she?t.replace(/\bhimself\b/g,'herself').replace(/\bhis\b/g,'her').replace(/\bhim\b/g,'her').replace(/\bhe\b/g,'she'):t;
    const KEEPc=`Keep EXACTLY the same canvas size, framing, scale and position as image 1: the head, torso, legs and feet stay in the same place and size unless the change says otherwise. Same flat paper-cutout cartoon style, same outline weight, same colours, ${c.keep}. Flat pure white background (#FFFFFF), no shadows, no floor, no props, no other people, no text.`;
    const edit=(view,change)=>`Image 1 is one frame of a hand-painted 2D game sprite: ${c.who}, ${VIEW[view]}. Repaint this same frame with ONLY this change: ${fix(change)}. ${KEEPc}`;
    for(const pose of BACKUP_POSES)for(const [v,change] of Object.entries(P[pose]))job(`${ch}:${v}-${pose}`,'1024x1024',[`src/cells/${ch}-${v}.png`],edit(v,change));
    for(const v of ['f','r','b'])for(const s of ['A','B'])job(`${ch}:${v}-carry${s}`,'1024x1024',[`src/cells/${ch}-${v}${s}.png`],edit(v,P.grab[v].replace('as if lifting a person lying horizontally above','like a weightlifter holding a long bar above').replace('as if lifting a person lying horizontally overhead','like a weightlifter holding a long bar overhead')+'. The legs and feet keep exactly the walking step of image 1'));
  }
}

// The concierge grandmother's back cells lost the grey bun when her grey painted background was cleared:
// repaint each back cell alone on white, then cut it again as her source cell.
export function backWhite(job){
  for(const k of ['b','bA','bB'])job(`vakhtyorsha-${k}-white`,'1024x1024',[`src/cells/vakhtyorsha-${k}-painted.png`],'Image 1 is one frame of a hand-painted 2D game sprite: a cartoon grandmother seen from behind, with a grey hair bun on top of her head held by two hairpins, a burgundy cardigan and a patterned skirt. Repaint it with ONLY this change: replace the whole painted grey background, including every glow, gradient and shadow, with a perfectly flat pure white background (#FFFFFF). Keep the figure EXACTLY as it is: same position, size, pose, colours, outlines, the full grey bun with its hairpins, cardigan and skirt. No shadows, no floor, no text.');
}
export function backStand(job){
  job('vakhtyorsha-b-stand','1024x1024',['src/cells/vakhtyorsha-bB.png'],'Image 1 is one frame of a hand-painted 2D game sprite: a cartoon grandmother seen from behind, walking, with a grey hair bun held by two hairpins, a burgundy cardigan with a black armband on her left sleeve and a patterned skirt. Repaint this same frame with ONLY this change: she stands still, both feet side by side on the ground, both arms hanging relaxed at her sides. Keep EXACTLY the same canvas size, framing, scale and position as image 1: the head, bun, torso and feet line stay in the same place and size. Same flat paper-cutout cartoon style, same outline weight, same colours. Flat pure white background (#FFFFFF), no shadows, no floor, no text.');
}
