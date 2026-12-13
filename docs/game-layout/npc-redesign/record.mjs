// Writes generation.json for docs: every frame of every sheet with its source and prompt. node record.mjs <manifest> <out>
import fs from 'node:fs';
const [MANIFEST, OUT] = process.argv.slice(2);
const {POSES}=await import('./poses.mjs'),{POSES2}=await import('./poses2.mjs'),{WHO}=await import('./jobs.mjs');
const all={...POSES,...POSES2},manifest=JSON.parse(fs.readFileSync(MANIFEST,'utf8'));
const sheets=Object.fromEntries(Object.entries(manifest).map(([id,m])=>[id,{file:`public/assets/floor-life/npc/${id}-v1.png`,cell:m.cell,columns:m.columns,mirroredForLeft:m.mirrored,
  frames:m.frames.map((frame,i)=>{const key=id==='mascot'&&!['stand','walkA','walkB','wave-1','wave-2','pose','greet','rest'].includes(frame)?'mascot-'+frame:frame,p=all[key];
    return {frame:i,id:frame,source:p?(p[1].startsWith('pose:')?'edit of '+p[1].slice(5):p[1].startsWith('mascot:')?'edit of mascot base cell '+p[1].slice(7):'edit of base cell '+p[1]):'base sheet',...(p?{prompt:p[2]}:{})};})}]));
fs.writeFileSync(OUT,JSON.stringify({tool:'a6api gpt-image-2.6-flare, /v1/images/edits, quality high, transparent background',feetLine:'380 of the 384 working cell',palette:'PNG palette quality 95',
  characters:Object.fromEntries(Object.entries(WHO??{}).map(([id,w])=>[id,w.who])),sheets},null,1)+'\n');
