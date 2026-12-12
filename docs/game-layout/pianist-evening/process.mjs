// Cleans the raw a6api answers and places each pose on a 256 by 384 cell of the base sheet's geometry.
// node process.mjs  ->  cells/<id>.png and the contact sheet cells.png
import fs from 'node:fs';
import {createRequire} from 'node:module';
const sharp=createRequire(import.meta.url)('sharp');
const DIR=new URL('.',import.meta.url).pathname;
const {POSES}=await import('./poses.mjs');
const SOURCE={'down-stand':[0,0],'down-stepA':[0,1],'down-stepB':[0,2],'right-stand':[2,0],'right-stepA':[2,1],'right-stepB':[2,2],'up-sit':[3,3]};
const NO_SCALE=new Set(['stretch-1','play-4','dplay-3','dstand-1','bow','sleep-1','sleep-2','fall','sad','smoke-1','smoke-2','smokewalk-r-1','smokewalk-r-2','smokewalk-d-1','smokewalk-d-2','drink-2','stagger-r-1','stagger-r-2']);
async function raw(file){const {data,info}=await sharp(file).resize(1024,1024).ensureAlpha().raw().toBuffer({resolveWithObject:true});return {data,w:info.width,h:info.height};}
/** Painted backgrounds and checkerboards: clear border-connected pixels close to the corner colours. */
function clearBackground(img){
  const {data,w,h}=img, at=(x,y)=>(y*w+x)*4;
  const corners=[[2,2],[w-3,2],[2,h-3],[w-3,h-3]].map(([x,y])=>data.slice(at(x,y),at(x,y)+4));
  if(corners.every(c=>c[3]<20))return 0;
  // A painted checkerboard alternates light greys: any light neutral pixel reached from the border is background.
  const neutral=corners.every(c=>Math.max(c[0],c[1],c[2])-Math.min(c[0],c[1],c[2])<20&&c[0]>110);
  const near=i=>data[i+3]>20&&(neutral?Math.max(data[i],data[i+1],data[i+2])-Math.min(data[i],data[i+1],data[i+2])<24&&data[i]>105:corners.some(c=>Math.abs(data[i]-c[0])+Math.abs(data[i+1]-c[1])+Math.abs(data[i+2]-c[2])<60));
  const seen=new Uint8Array(w*h), stack=[];
  for(let x=0;x<w;x++)stack.push([x,0],[x,h-1]); for(let y=0;y<h;y++)stack.push([0,y],[w-1,y]);
  let cleared=0;
  while(stack.length){const [x,y]=stack.pop(); if(x<0||y<0||x>=w||y>=h||seen[y*w+x])continue; seen[y*w+x]=1; const i=at(x,y);
    if(data[i+3]<=20||near(i)){if(data[i+3]>20){data[i+3]=0;cleared++;} stack.push([x+1,y],[x-1,y],[x,y+1],[x,y-1]);}}
  return cleared;
}
function measure(img){
  const {data,w,h}=img; let top=h,bottom=-1,left=w,right=-1;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(data[(y*w+x)*4+3]>40){top=Math.min(top,y);bottom=Math.max(bottom,y);left=Math.min(left,x);right=Math.max(right,x);}
  const band=(y0,y1,dark)=>{let l=w,r=-1;for(let y=Math.max(0,y0);y<=y1;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;if(data[i+3]>40&&(!dark||data[i]+data[i+1]+data[i+2]<210)){l=Math.min(l,x);r=Math.max(r,x);}}return r<0?null:{l,r,c:(l+r)/2,width:r-l};};
  const H=bottom-top;
  return {top,bottom,left,right,feet:band(bottom-Math.round(H*.08),bottom,true)??band(bottom-Math.round(H*.08),bottom,false),head:band(top+Math.round(H*.1),top+Math.round(H*.28),false)};
}
const base=await sharp(DIR+'raw/base.png').ensureAlpha().raw().toBuffer({resolveWithObject:true});
async function sourceCell(name){const [r,c]=SOURCE[name];const {data,info}=await sharp(DIR+'raw/base.png').extract({left:c*256,top:r*384,width:256,height:384}).ensureAlpha().raw().toBuffer({resolveWithObject:true});return {data,w:info.width,h:info.height};}
fs.mkdirSync(DIR+'cells',{recursive:true});
const report=[];
// The 16 base cells as they are.
// Every cell stands on one feet line, FEET, four pixels above the cell bottom: the sprite's anchor.
const FEET=380;
for(let r=0;r<4;r++)for(let c=0;c<4;c++){const name=`${['down','left','right','up'][r]}-${['stand','stepA','stepB','sit'][c]}`;
  const cell=await sharp(DIR+'raw/base.png').extract({left:c*256,top:r*384,width:256,height:384}).extend({left:64,right:64,background:{r:0,g:0,b:0,alpha:0}}).raw().toBuffer({resolveWithObject:true});
  const b=measure({data:cell.data,w:384,h:384}).bottom, shift=FEET-b;
  await sharp(cell.data,{raw:{width:384,height:384,channels:4}}).extract({left:0,top:Math.max(0,-shift),width:384,height:384-Math.abs(shift)}).extend({top:Math.max(0,shift),bottom:Math.max(0,-shift),background:{r:0,g:0,b:0,alpha:0}}).png().toFile(`${DIR}cells/${name}.png`);}
const ids=[...Object.keys(POSES),'sleep-2'];
for(const id of ids){
  const file=`${DIR}raw/${id}.png`; if(!fs.existsSync(file)){report.push(`${id}: missing`);continue;}
  const src=POSES[id]?.[0]??'up-sit';
  const img=await raw(file), cleared=clearBackground(img), m=measure(img), s0=measure(await sourceCell(src));
  // Nominal framing: the source cell was enlarged 2.5 times at (192, 32) of the 1024 square.
  let scale=1/2.5;
  if(!NO_SCALE.has(id)&&m.head&&s0.head){const k=(s0.head.width*2.5)/m.head.width; if(Math.abs(k-1)>.04&&Math.abs(k-1)<.25)scale*=k;}
  const CW=384, out=Buffer.alloc(CW*384*4);
  // Bent far over, the body leans past the feet: those poses are centred on the whole figure.
  const centred=id.startsWith('sick-'), fx=centred?192:(s0.feet?.c??128)+64, fy=FEET, gx=centred?(m.left+m.right)/2:m.feet?.c??512, gy=m.bottom;
  for(let y=0;y<384;y++)for(let x=0;x<CW;x++){
    const sx=Math.round(gx+(x-fx)/scale), sy=Math.round(gy+(y-fy)/scale);
    if(sx<0||sy<0||sx>=img.w||sy>=img.h)continue;
    // Box filter over the source footprint for a clean downscale.
    let r=0,g=0,b=0,a=0,n=0; const step=Math.max(1,Math.round(1/scale/2));
    for(let dy=-step;dy<=step;dy++)for(let dx=-step;dx<=step;dx++){const xx=sx+dx,yy=sy+dy;if(xx<0||yy<0||xx>=img.w||yy>=img.h)continue;const i=(yy*img.w+xx)*4,al=img.data[i+3];r+=img.data[i]*al;g+=img.data[i+1]*al;b+=img.data[i+2]*al;a+=al;n++;}
    const o=(y*CW+x)*4; if(a){out[o]=r/a;out[o+1]=g/a;out[o+2]=b/a;out[o+3]=a/n;}
  }
  // A smoke puff that touched the painted checkerboard was cleared with it: refill enclosed holes as grey smoke.
  if(id==='smoke-2'){const seen=new Uint8Array(CW*384),stack=[];for(let x=0;x<CW;x++)stack.push([x,0],[x,383]);for(let y=0;y<384;y++)stack.push([0,y],[CW-1,y]);
    while(stack.length){const [x,y]=stack.pop();if(x<0||y<0||x>=CW||y>=384||seen[y*CW+x])continue;seen[y*CW+x]=1;if(out[(y*CW+x)*4+3]<40)stack.push([x+1,y],[x-1,y],[x,y+1],[x,y-1]);}
    for(let i=0;i<CW*384;i++)if(!seen[i]&&out[i*4+3]<40){out[i*4]=226;out[i*4+1]=224;out[i*4+2]=230;out[i*4+3]=235;}}
  await sharp(out,{raw:{width:CW,height:384,channels:4}}).png().toFile(`${DIR}cells/${id}.png`);
  report.push(`${id}: from ${src}, cleared ${cleared}, scale ${(scale*2.5).toFixed(3)}, bbox ${m.right-m.left}x${m.bottom-m.top}, head ${m.head?.width} vs ${(s0.head?.width*2.5).toFixed(0)}, src h ${(s0.bottom-s0.top)*2.5}`);
}
console.log(report.join('\n'));
// Contact sheet on the floor colour, with names.
const names=fs.readdirSync(DIR+'cells').filter(f=>f.endsWith('.png')).sort();
const cols=8, rows=Math.ceil(names.length/cols);
const tiles=await Promise.all(names.map(async(n,i)=>({input:await sharp(DIR+'cells/'+n).resize(192,192).toBuffer(),left:(i%cols)*200+4,top:Math.floor(i/cols)*214+4})));
const labels=Buffer.from(`<svg width="${cols*200}" height="${rows*214}">${names.map((n,i)=>`<text x="${(i%cols)*200+100}" y="${Math.floor(i/cols)*214+208}" font-size="13" fill="#fff" text-anchor="middle" font-family="Arial">${n.replace('.png','')}</text>`).join('')}</svg>`);
await sharp({create:{width:cols*200,height:rows*214,channels:4,background:'#5a2e44'}}).composite([...tiles,{input:labels,left:0,top:0}]).png().toFile(DIR+'cells.png');
