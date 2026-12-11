let STYLE='',WHO='',KEEP='';
const keep=()=>`Keep EXACTLY the same canvas size, framing and scale as image 1: the head stays the same size and the feet stay on the same baseline unless the change says otherwise. Same ${STYLE} Same outline weight and colours, same man, same face, hair and outfit. Genuinely transparent background, no floor, shadow, piano, furniture or anything else except the items the change names.`;
const view={
  'up-sit':'seen from behind, sitting on an invisible piano bench, facing away from the viewer toward an invisible grand piano',
  'down-stand':'facing the viewer, standing',
  'down-stepA':'facing the viewer, walking',
  'down-stepB':'facing the viewer, walking',
  'right-stand':'in right profile facing right, standing',
  'right-stepA':'in right profile facing right, walking',
  'right-stepB':'in right profile facing right, walking',
};
const P={
  'play-1':['up-sit','both forearms raised forward to chest height, hands resting on invisible piano keys in front of him, elbows slightly out, head turned a little to his left looking down at the keys.'],
  'play-2':['up-sit','playing the piano: his right hand reaches far to the right along the invisible keys, his left hand presses keys in the middle, his body leans a little to the right.'],
  'play-3':['up-sit','playing the piano: his left hand reaches far to the left along the invisible keys, his right hand plays in the middle, his body leans a little to the left.'],
  'play-4':['up-sit','a dramatic flourish at the piano: both hands lifted high above the invisible keys, fingers spread, head tilted back with passion.'],
  'dplay-1':['up-sit','drunk at the piano: slumped, his head lolls onto his right shoulder, one hand lies on the invisible keys, the other arm hangs loosely, his body tilts to the right.'],
  'dplay-2':['up-sit','drunk at the piano: head drooping forward, both hands slap the invisible keys clumsily far apart, body tilted to the left.'],
  'dplay-3':['up-sit','drunk at the piano: leaning back too far, one arm raised waving a small empty cognac glass, the other hand on the invisible keys.'],
  'fall':['up-sit','passing out at the piano: his head and chest topple forward and down toward the invisible keyboard, arms sliding forward, body still on the bench.'],
  'sleep-1':['up-sit','fast asleep slumped forward over the invisible piano: his forearms lie folded at chest height on the invisible keyboard and his big head rests face-down on them, so the top of his head is lower than before and tilted forward; his back is rounded. Seen from behind only the back of the head, the hair and the rounded back show.'],
  'bow':['down-stand','a deep theatrical bow from the waist: his big head tilts down toward the viewer, one hand on his chest, the other arm swept out to the side.'],
  'sad':['down-stand','sad: shoulders slumped, head hanging down, eyes looking at the floor, sad down-turned mouth, both hands in his trouser pockets.'],
  'stretch-1':['down-stand','stretching: both arms raised straight up above his head with fingers interlaced, mouth wide open in a big yawn, eyes squeezed shut.'],
  'stretch-2':['down-stand','stretching: arms spread wide to the sides at shoulder height, chest pushed out, content smile, eyes closed.'],
  'hiccup':['down-stand','a drunk hiccup: rosy red cheeks and nose, shoulders jerked up, eyes wide, one hand covering his mouth.'],
  'dstand-1':['down-stand','drunk: rosy red cheeks and nose, heavy half-closed eyelids, a goofy lopsided grin, body tilted to his right, one arm raised loosely as if saying cheers.'],
  'dstand-2':['down-stand','drunk: rosy red cheeks and nose, half-closed eyes, mouth open singing, body tilted to his left, arms loose and wide. Plain transparent background around the figure, no texture, no pattern.'],
  'wake-1':['down-stand','hungover: holding his head with both hands, eyes squinting in pain, a wavy grimace, rosy nose, messy hair.'],
  'wake-2':['down-stand','groggy and just woken: rubbing one eye with his fist, the other eye half open, mouth yawning, messy hair.'],
  'sorry':['down-stand','apologetic: guilty embarrassed face with raised eyebrows and an awkward small smile, a slight bow, one hand on his chest and the other raised palm out in apology, face a little pale.'],
  'smoke-1':['down-stand','smoking: holding a lit white cigarette between two fingers at his lips, eyes half closed enjoying it, a thin wisp of grey smoke rising from the tip.'],
  'smoke-2':['down-stand','smoking: blowing a small round puff of grey smoke from pursed lips, the lit white cigarette held down at chest height between two fingers. No letters, numbers or text anywhere.'],
  'drink-1':['right-stand','holding a small round cognac glass with amber drink in his front hand at chest height, looking at it happily.'],
  'drink-2':['right-stand','drinking: the small round cognac glass at his lips, tipped up, his head tilted back, eyes closed.'],
  'drink-3':['right-stand','just drank: the empty small round glass lowered to chest height in his front hand, rosy red cheeks, satisfied wide grin, eyes squinted.'],
  'sick-1':['right-stand','feeling queasy after too much cognac: bent forward at the waist, hands on his knees, cheeks puffed out, face tinted pale green, eyes bulging.'],
  'sick-2':['right-stand','gagging after too much cognac: bent far forward at the waist, hands on his knees, mouth wide open toward the ground, tongue out, eyes squeezed shut, face tinted green, shoulders jerking forward.'],
  'sick-3':['right-stand','recovering from nausea: still bent forward with one hand on his knee, wiping his mouth with the back of the other hand, pale greenish face, embarrassed miserable expression.'],
  'stagger-r-1':['right-stepA','drunk staggering: body leaning far forward, arms flailing out for balance, rosy red cheeks and nose, half-closed eyes, goofy grin. Legs keep the walking step.'],
  'stagger-r-2':['right-stepB','drunk staggering: body leaning backward, arms out wide, rosy red cheeks and nose, dizzy eyes. Legs keep the walking step.'],
  'smokewalk-r-1':['right-stepA','walking with a lit white cigarette held between his lips, a thin wisp of grey smoke, relaxed half-lidded eyes. Everything else stays as in image 1.'],
  'smokewalk-r-2':['right-stepB','walking with a lit white cigarette held between his lips, a thin wisp of grey smoke, relaxed half-lidded eyes. Everything else stays as in image 1.'],
  'stagger-d-1':['down-stepA','drunk staggering toward the viewer: body tilted to his right, arms flailing out for balance, rosy red cheeks and nose, half-closed eyes, goofy grin. Legs keep the walking step.'],
  'stagger-d-2':['down-stepB','drunk staggering toward the viewer: body tilted to his left, arms out wide, rosy red cheeks and nose, dizzy eyes. Legs keep the walking step.'],
  'smokewalk-d-1':['down-stepA','walking with a lit white cigarette held between his lips, a thin wisp of grey smoke, relaxed half-lidded eyes. Everything else stays as in image 1.'],
  'smokewalk-d-2':['down-stepB','walking with a lit white cigarette held between his lips, a thin wisp of grey smoke, relaxed half-lidded eyes. Everything else stays as in image 1.'],
};
export const POSES=P;
export function extra(job,style,who){ STYLE=style; WHO=who; KEEP=keep();
  for(const [id,[cell,change]] of Object.entries(P))
    job(id,'1024x1024',[`src/cell-${cell}.png`],`Image 1 is one frame of a 2D game sprite: ${WHO}, ${view[cell]}. Repaint this same frame with ONLY this change: ${change} ${KEEP}`);
  job('smoke-2','1024x1024',['raw/smoke-1.png'],`Image 1 is one frame of a 2D game sprite: ${WHO}, facing the viewer, smoking. Repaint this same frame with ONLY this change: he takes the cigarette from his lips and holds it at chest height between two fingers, and blows one small round puff of light grey smoke from pursed lips. ${KEEP} Do not draw a checkerboard or any pattern behind him.`);
  job('sleep-2','1024x1024',['raw/sleep-1.png'],`Image 1 is one frame of a 2D game sprite: ${WHO}, seen from behind, asleep slumped forward over an invisible piano. Repaint this same frame with ONLY this change: he breathes in, so his rounded back and shoulders rise a little and his head lifts very slightly. ${KEEP}`);
}
