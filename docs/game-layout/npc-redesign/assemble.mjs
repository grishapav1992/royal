// Packs every NPC's painted frames into one sheet of 192 by 192 cells (the mascot: 192 by 256), like the pianist.
// node assemble.mjs <out-dir> <frames-json>
import fs from 'node:fs';
import {createRequire} from 'node:module';
const sharp=createRequire(import.meta.url)('sharp');
const DIR=new URL('.',import.meta.url).pathname;
const [OUT,JSON_OUT]=process.argv.slice(2);
const {POSES}=await import('./poses.mjs');
const {POSES2}=await import('./poses2.mjs');
const ALL={...POSES,...POSES2};
const NPCS=['waiter','cleaner','janitor','gardener','hostess','sommelier','hall-doorman','dancer','dancer-lady','arkady','gosha','lyonya'];
const ROWS=['down','left','right','up'],COLS=['stand','stepA','stepB','sit'];
const FEET=380;
/** Size corrections found by eye where the head measure misses a body the generator drew larger or smaller. */
const SIZE={'waiter-tray':.95,'waiter-tray-2':.95,'cleaner-mop':.9,'cleaner-mop-2':.9,'janitor-shovel':.9,'janitor-shovel-2':.9,'sommelier-tray':.85,'dancer-waltz':.9,'mascot-dance-1':.8,'mascot-dance-2':.82,'mascot-highfive':.92};
async function rgba(input,w,h){const {data,info}=await sharp(input).resize(w,h).ensureAlpha().raw().toBuffer({resolveWithObject:true});return {data,w:info.width,h:info.height};}
function clearBackground(img){
  const {data,w,h}=img,at=(x,y)=>(y*w+x)*4;
  const corners=[[2,2],[w-3,2],[2,h-3],[w-3,h-3]].map(([x,y])=>data.slice(at(x,y),at(x,y)+4));
  if(corners.every(c=>c[3]<20))return 0;
  const neutral=corners.every(c=>Math.max(c[0],c[1],c[2])-Math.min(c[0],c[1],c[2])<20&&c[0]>110);
  const near=i=>data[i+3]>20&&(neutral?Math.max(data[i],data[i+1],data[i+2])-Math.min(data[i],data[i+1],data[i+2])<24&&data[i]>105:corners.some(c=>Math.abs(data[i]-c[0])+Math.abs(data[i+1]-c[1])+Math.abs(data[i+2]-c[2])<60));
  const seen=new Uint8Array(w*h),stack=[];for(let x=0;x<w;x++)stack.push([x,0],[x,h-1]);for(let y=0;y<h;y++)stack.push([0,y],[w-1,y]);
  let n=0;while(stack.length){const [x,y]=stack.pop();if(x<0||y<0||x>=w||y>=h||seen[y*w+x])continue;seen[y*w+x]=1;const i=at(x,y);
    if(data[i+3]<=20||near(i)){if(data[i+3]>20){data[i+3]=0;n++;}stack.push([x+1,y],[x-1,y],[x,y+1],[x,y-1]);}}
  return n;
}
/** Her raised sole came out dark brown in two steps: paint brown in the feet band in her shoes' pink. */
function repaintSoles(img,m){
  const {data,w}=img;
  for(let y=m.bottom-Math.round((m.bottom-m.top)*.16);y<=m.bottom;y++)for(let x=0;x<w;x++){
    const i=(y*w+x)*4,[r,g,b]=[data[i],data[i+1],data[i+2]];
    if(data[i+3]>40&&r>70&&r<170&&r>g+15&&g>=b&&r+g+b>200)[data[i],data[i+1],data[i+2]]=[214,120,150];
  }
}
/** Drops specks of painted background left after the flood fill: opaque islands smaller than `min` pixels. */
function despeckle(img,min=150){
  const {data,w,h}=img,seen=new Uint8Array(w*h);let removed=0;
  for(let s=0;s<w*h;s++){
    if(seen[s]||data[s*4+3]<=40)continue;
    const blob=[s],stack=[s];seen[s]=1;
    while(stack.length){const i=stack.pop(),x=i%w,y=(i-x)/w;
      for(const j of [x>0?i-1:-1,x<w-1?i+1:-1,y>0?i-w:-1,y<h-1?i+w:-1])if(j>=0&&!seen[j]&&data[j*4+3]>40){seen[j]=1;stack.push(j);blob.push(j);}}
    if(blob.length<min){for(const i of blob)data[i*4+3]=0;removed+=blob.length;}
  }
  return removed;
}
function measure({data,w,h}){
  let top=h,bottom=-1,left=w,right=-1;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(data[(y*w+x)*4+3]>40){top=Math.min(top,y);bottom=Math.max(bottom,y);left=Math.min(left,x);right=Math.max(right,x);}
  const band=(y0,y1,dark)=>{let l=w,r=-1;for(let y=Math.max(0,y0);y<=y1;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;if(data[i+3]>40&&(!dark||data[i]+data[i+1]+data[i+2]<210)){l=Math.min(l,x);r=Math.max(r,x);}}return r<0?null:{l,r,c:(l+r)/2,width:r-l};};
  const H=bottom-top;
  // The head: the widest unbroken run through the crown's column in the upper quarter, so a tray or a raised hand beside it does not count.
  let cx=0,cn=0;for(let y=top;y<=top+Math.max(2,Math.round(H*.03));y++)for(let x=0;x<w;x++)if(data[(y*w+x)*4+3]>40){cx+=x;cn++;}
  cx=Math.round(cx/cn);let head=null;
  for(let y=top+Math.round(H*.04);y<=top+Math.round(H*.25);y++){
    if(data[(y*w+cx)*4+3]<=40)continue;let l=cx,r=cx;
    while(l>0&&data[(y*w+l-1)*4+3]>40)l--;while(r<w-1&&data[(y*w+r+1)*4+3]>40)r++;
    if(!head||r-l>head.width)head={l,r,c:(l+r)/2,width:r-l};
  }
  return {top,bottom,left,right,feet:band(bottom-Math.round(H*.08),bottom,true)??band(bottom-Math.round(H*.08),bottom,false),head};
}
/** Resamples src into a CW by CH cell so that source point (gx, gy) lands on (fx, fy). */
function place(img,scale,gx,gy,fx,fy,CW,CH){
  const out=Buffer.alloc(CW*CH*4),step=Math.max(1,Math.round(1/scale/2));
  for(let y=0;y<CH;y++)for(let x=0;x<CW;x++){
    const sx=Math.round(gx+(x-fx)/scale),sy=Math.round(gy+(y-fy)/scale);
    if(sx<0||sy<0||sx>=img.w||sy>=img.h)continue;
    let r=0,g=0,b=0,a=0,n=0;
    for(let dy=-step;dy<=step;dy++)for(let dx=-step;dx<=step;dx++){const xx=sx+dx,yy=sy+dy;if(xx<0||yy<0||xx>=img.w||yy>=img.h)continue;const i=(yy*img.w+xx)*4,al=img.data[i+3];r+=img.data[i]*al;g+=img.data[i+1]*al;b+=img.data[i+2]*al;a+=al;n++;}
    const o=(y*CW+x)*4;if(a){out[o]=r/a;out[o+1]=g/a;out[o+2]=b/a;out[o+3]=a/n;}
  }
  return {data:out,w:CW,h:CH};
}
async function baseCells(who){
  const sheet=await rgba(`${DIR}raw/${who}-base.png`,1024,1536);clearBackground(sheet);despeckle(sheet);
  const cells={};
  for(let r=0;r<4;r++)for(let c=0;c<4;c++){
    const cell={data:Buffer.alloc(256*384*4),w:256,h:384};
    for(let y=0;y<384;y++)sheet.data.copy(cell.data,y*256*4,((r*384+y)*1024+c*256)*4,((r*384+y)*1024+c*256+256)*4);
    const m=measure(cell);
    if(who==='dancer-lady')repaintSoles(cell,m);
    cells[`${ROWS[r]}-${COLS[c]}`]={img:place(cell,1,0,m.bottom,64,FEET,384,384),m,src:cell};
  }
  return cells;
}
/** The base cell a pose was painted from, following chains of edits. */
const origin=id=>{const s=ALL[id][1];return s.startsWith('pose:')?origin(s.slice(5)):s;};
const report=[],manifest={};
for(const who of NPCS){
  const base=await baseCells(who),frames=[],mirrored=[],images=[];
  for(const [name,cell] of Object.entries(base)){frames.push(name);images.push(cell.img);}
  for(const [id,[owner]] of Object.entries(ALL)){
    if(owner!==who)continue;
    const file=`${DIR}raw/${id}.png`;if(!fs.existsSync(file)){report.push(`${id}: missing`);continue;}
    const src=origin(id),img=await rgba(file,1024,1024),cleared=clearBackground(img),specks=despeckle(img),m=measure(img),s0=base[src].m;
    let scale=1/2.5;
    // Upright carrying steps match the source step's height; a tray or shovel beside the head spoils the head measure.
    if(id.includes('-carry-')){const k=(s0.bottom-s0.top)*2.5/(m.bottom-m.top);if(Math.abs(k-1)>.02&&Math.abs(k-1)<.25)scale*=k;}
    else if(m.head&&s0.head){const k=(s0.head.width*2.5)/m.head.width;if(Math.abs(k-1)>.02&&Math.abs(k-1)<.25)scale*=k;}
    scale*=SIZE[id]??1;
    const fx=(s0.feet?.c??128)+64,gx=m.feet?.c??512;
    images.push(place(img,scale,gx,m.bottom,fx,FEET,384,384));frames.push(id);
    if(src.startsWith('right'))mirrored.push(id);
    report.push(`${id}: height ${m.bottom-m.top} vs ${((s0.bottom-s0.top)*2.5).toFixed(0)}, from ${src}, cleared ${cleared}, specks ${specks}, scale ${(scale*2.5).toFixed(3)}, head ${m.head?.width} vs ${(s0.head?.width*2.5).toFixed(0)}`);
  }
  const columns=8,rows=Math.ceil(images.length/columns);
  const tiles=await Promise.all(images.map(async(img,i)=>({input:await sharp(img.data,{raw:{width:384,height:384,channels:4}}).resize(192,192).png().toBuffer(),left:(i%columns)*192,top:Math.floor(i/columns)*192})));
  await sharp({create:{width:columns*192,height:rows*192,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite(tiles).png({palette:true,quality:95,effort:10}).toFile(`${OUT}/${who}-v1.png`);
  manifest[who]={cell:[192,192],columns,frames,mirrored};
}
// The mascot: a 4 by 2 sheet of 384 by 512 cells and edits of its first cell.
{
  const sheet=await rgba(`${DIR}raw/mascot-base.png`,1536,1024);clearBackground(sheet);despeckle(sheet);
  const names=['stand','walkA','walkB','wave-1','wave-2','pose','greet','rest'],images=[],frames=[];
  let m0;
  for(let i=0;i<8;i++){const r=Math.floor(i/4),c=i%4,cell={data:Buffer.alloc(384*512*4),w:384,h:512};
    for(let y=0;y<512;y++)sheet.data.copy(cell.data,y*384*4,((r*512+y)*1536+c*384)*4,((r*512+y)*1536+c*384+384)*4);
    const m=measure(cell);if(!i)m0=m;images.push(place(cell,1,(m.left+m.right)/2,m.bottom,192,500,384,512));frames.push(names[i]);}
  for(const id of ['mascot-dance-1','mascot-dance-2','mascot-highfive']){
    if(!fs.existsSync(`${DIR}raw/${id}.png`)){report.push(`${id}: missing`);continue;}
    const img=await rgba(`${DIR}raw/${id}.png`,1024,1024);clearBackground(img);despeckle(img);const m=measure(img);
    images.push(place(img,.5*(SIZE[id]??1),(m.left+m.right)/2,m.bottom,192,500,384,512));frames.push(id.replace('mascot-',''));}
  const tiles=await Promise.all(images.map(async(img,i)=>({input:await sharp(img.data,{raw:{width:384,height:512,channels:4}}).resize(192,256).png().toBuffer(),left:(i%8)*192,top:Math.floor(i/8)*256})));
  await sharp({create:{width:8*192,height:Math.ceil(images.length/8)*256,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite(tiles).png({palette:true,quality:95,effort:10}).toFile(`${OUT}/mascot-v1.png`);
  manifest.mascot={cell:[192,256],columns:8,frames,mirrored:[],chipWidth:(m0.right-m0.left)/2};
}
fs.writeFileSync(JSON_OUT,JSON.stringify(manifest,null,1)+'\n');
fs.writeFileSync(DIR+'assemble-report.txt',report.join('\n')+'\n');
console.log(report.filter(l=>l.includes('missing')).length,'missing');
