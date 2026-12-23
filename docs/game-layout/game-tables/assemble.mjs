// Packs the painted tables into public/assets/hall-tables and the referee into the npc sheet format.
// Run beside raw/ (see README.md): node assemble.mjs <repository root>
import fs from 'node:fs';import {createRequire} from 'node:module';import path from 'node:path';
const ROOT=path.resolve(process.argv[2]),sharp=createRequire(ROOT+'/package.json')('sharp'),raw=n=>new URL(`raw/${n}.png`,import.meta.url).pathname;
const TRIM={background:{r:0,g:0,b:0,alpha:0},threshold:30},SIZE={};
for(const [name,width] of Object.entries({'chess-table':134,chair:46,'pool-table':232,'hockey-table':104,'tsu-table':200})){
  const cut=await sharp(raw(name)).trim(TRIM).png().toBuffer({resolveWithObject:true});
  SIZE[name]=[width,+(cut.info.height*width/cut.info.width).toFixed(1)];
  await sharp(cut.data).resize(width*3).webp({quality:92,alphaQuality:100}).toFile(`${ROOT}/public/assets/hall-tables/${name}-v1.webp`);
}
const ROWS=['down','left','right','up'],COLS=['stand','stepA','stepB','sit'],FEET=380,frames=[],tiles=[],feet={};
/** Bounds of the figure and the middle of its feet. */
async function measure(buf){const {data,info:{width:w,height:h}}=await sharp(buf).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  let bottom=0,top=h;for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(data[(y*w+x)*4+3]>40){bottom=Math.max(bottom,y);top=Math.min(top,y);}
  let l=w,r=0;for(let y=bottom-Math.round((bottom-top)*.08);y<=bottom;y++)for(let x=0;x<w;x++)if(data[(y*w+x)*4+3]>40){l=Math.min(l,x);r=Math.max(r,x);}
  return{bottom,c:(l+r)/2,w,h};}
/** Draws the figure at `scale` so that its feet stand on `fx`, FEET of a 384 cell. */
async function tile(name,buf,m,scale,fx){
  const w=Math.round(m.w*scale),h=Math.round(m.h*scale),left=Math.round(fx-m.c*scale),top=Math.round(FEET-m.bottom*scale),big=1600,pad=600;
  const placed=await sharp({create:{width:big,height:big,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite([{input:await sharp(buf).resize(w,h).png().toBuffer(),left:left+pad,top:top+pad}]).png().toBuffer();
  tiles.push(await sharp(await sharp(placed).extract({left:pad,top:pad,width:384,height:384}).png().toBuffer()).resize(192,192).png().toBuffer());frames.push(name);
}
const sheet=await sharp(raw('judge-base')).resize(1024,1536).png().toBuffer();
for(let r=0;r<4;r++)for(let c=0;c<4;c++){const name=`${ROWS[r]}-${COLS[c]}`,cell=await sharp(sheet).extract({left:c*256,top:r*384,width:256,height:384}).png().toBuffer(),m=await measure(cell);feet[name]=m.c+64;await tile(name,cell,m,1,64+128-128+m.c);}
// The generator drew three poses larger than the figure they were edited from.
for(const [name,from,k] of [['whistle','down-stand',.905],['winner','down-stand',.88],['watch','right-stand',.9],['clock','down-stand',1],['stop','right-stand',1]]){
  const buf=await sharp(raw('judge-'+name)).resize(1024,1024).png().toBuffer();await tile('judge-'+name,buf,await measure(buf),k/2.5,feet[from]);}
await sharp({create:{width:8*192,height:Math.ceil(tiles.length/8)*192,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite(tiles.map((input,i)=>({input,left:i%8*192,top:Math.floor(i/8)*192}))).png({palette:true,quality:95,effort:10}).toFile(`${ROOT}/public/assets/floor-life/npc/judge-v1.png`);
const file=ROOT+'/src/game/npcFrames.json',all=JSON.parse(fs.readFileSync(file,'utf8'));
all.judge={cell:[192,192],columns:8,frames,mirrored:['judge-winner','judge-watch','judge-stop']};
fs.writeFileSync(file,JSON.stringify(all,null,1)+'\n');console.log(SIZE);
