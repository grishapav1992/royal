// Packs the processed cells into public/assets/floor-life/pianist-v1.png in the order of PIANIST_FRAMES.
import fs from 'node:fs';
import {createRequire} from 'node:module';
const ROOT=new URL('../../../',import.meta.url).pathname;
const sharp=createRequire(import.meta.url)(ROOT+'node_modules/sharp');
const DIR=new URL('.',import.meta.url).pathname;
const source=fs.readFileSync(ROOT+'src/game/pianistArt.ts','utf8');
const frames=[...source.match(/PIANIST_FRAMES = \[([\s\S]*?)\] as const/)[1].matchAll(/'([^']+)'/g)].map(m=>m[1]);
const W=192,H=192,COLS=8,rows=Math.ceil(frames.length/COLS);
const missing=frames.filter(f=>!fs.existsSync(`${DIR}cells/${f}.png`)); if(missing.length)throw Error('missing cells: '+missing.join(' '));
const tiles=await Promise.all(frames.map(async(f,i)=>({input:await sharp(`${DIR}cells/${f}.png`).resize(W,H,{kernel:'lanczos3'}).toBuffer(),left:(i%COLS)*W,top:Math.floor(i/COLS)*H})));
fs.mkdirSync(ROOT+'public/assets/floor-life',{recursive:true});
await sharp({create:{width:COLS*W,height:rows*H,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite(tiles).png({palette:true,quality:95,effort:10,compressionLevel:9}).toFile(ROOT+'public/assets/floor-life/pianist-v1.png');
console.log(frames.length,'frames',COLS*W+'x'+rows*H, fs.statSync(ROOT+'public/assets/floor-life/pianist-v1.png').size,'bytes');
