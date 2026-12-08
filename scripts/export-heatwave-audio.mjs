// Renders the HEATWAVE score and the heist effects.
// Usage: node scripts/export-heatwave-audio.mjs <folder with the nine Kevin MacLeod MP3 files> [<Kenney packs folder>]
//        node scripts/export-heatwave-audio.mjs --effects-only [<Kenney packs folder>]   (keeps the rendered music)
// The Kenney packs folder holds the unpacked music-jingles, casino-audio, impact-sounds and interface-sounds
// downloads; when given, the selected sources and licences are copied into games/heatwave/assets/audio-source.
// The music masters are not stored in Git, so their exact downloads are identified by SHA-256.
import {readFile,writeFile,mkdir,readdir,copyFile,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve,join,basename} from 'node:path';
const ffmpeg=process.env.FFMPEG_PATH||'ffmpeg',ffprobe=process.env.FFPROBE_PATH||'ffprobe';
const effectsOnly=process.argv[2]==='--effects-only',musicSource=!effectsOnly&&process.argv[2]&&resolve(process.argv[2]);
const kenneyRoot=process.argv[3]&&resolve(process.argv[3]);
if(!effectsOnly&&!musicSource)throw Error('Pass the folder that holds the Kevin MacLeod MP3 downloads');
const source=resolve('games/heatwave/assets/audio-source'),out=resolve('public/assets/heatwave/audio');
await mkdir(out,{recursive:true});await mkdir(source,{recursive:true});
const RATE=44100;
function run(command,args){const r=spawnSync(command,args,{maxBuffer:256*1024*1024});if(r.error||r.status!==0)throw r.error||Error(r.stderr.toString());return r;}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function pcm(input){const raw=run(ffmpeg,['-hide_banner','-nostdin','-loglevel','error','-i',input,'-ac','1','-ar',String(RATE),'-f','f32le','pipe:1']).stdout;return new Float32Array(raw.buffer,raw.byteOffset,raw.length/4);}
function metrics(samples){let peak=0,sum=0,accent=0;for(const v of samples){const a=Math.abs(v);peak=Math.max(peak,a);sum+=a*a;}for(let i=0;i<samples.length;i++)if(Math.abs(samples[i])>=peak*.25){accent=i/RATE;break;}return{durationSeconds:+(samples.length/RATE).toFixed(4),peak:+peak.toFixed(4),rms:+Math.sqrt(sum/samples.length).toFixed(4),accentOffsetSeconds:+accent.toFixed(4)};}
const inputRate=file=>Number(run(ffprobe,['-v','error','-select_streams','a:0','-show_entries','stream=sample_rate','-of','csv=p=0',file]).stdout.toString().trim());

// Kevin MacLeod (incompetech.com), CC BY 4.0. The city rotates four synthwave themes; every heist screen has its own.
const MUSIC={
 'base-1':{title:'Miami Nights - Extended Theme',isrc:'USUAN1700078'},
 'base-2':{title:'Miami Viceroy',isrc:'USUAN1700019'},
 'base-3':{title:'Chill Wave',isrc:'USUAN1600048'},
 'base-4':{title:'Newer Wave',isrc:'USUAN2000024'},
 'crew':{title:'Mystery Sax',isrc:'USUAN1700082'},
 'heist-1':{title:'Hiding Your Reality',isrc:'USUAN1700081'},
 'heist-2':{title:'Outfoxing the Fox',isrc:'USUAN1700083'},
 'decision':{title:'I Can Feel it Coming',isrc:'USUAN1700085'},
 'busted':{title:'Man Down',isrc:'USUAN1700086'},
};
// Layer: [Kenney pack--file, start seconds, gain, playback rate, cut seconds]. Kenney packs are CC0.
const FX={
 click:[['interface-sounds--click_002',0,.7]],
 open:[['interface-sounds--open_002',0,.7]],
 collect:[['casino-audio--chip-lay-2',0,.8]],
 spin:[['casino-audio--card-fan-1',0,.8,1.15],['interface-sounds--switch_002',0,.6]],
 tick:[['interface-sounds--tick_002',0,.7]],
 stop:[['impact-sounds--impactPlank_medium_000',0,.9],['casino-audio--chip-lay-1',0,.35]],
 'bag-0':[['casino-audio--chips-handle-1',0,.9]],
 'bag-1':[['casino-audio--chips-handle-3',0,.9]],
 'bag-2':[['casino-audio--chips-stack-2',0,.9]],
 'bag-3':[['casino-audio--chips-handle-5',0,.9]],
 banked:[['casino-audio--chips-stack-5',0,.9],['music-jingles--jingles_HIT03',.05,.8]],
 raid:[['impact-sounds--impactPlate_heavy_000',0,1,.8],['impact-sounds--impactPunch_heavy_001',.02,.9],['impact-sounds--impactGlass_heavy_000',.12,.7]],
 star:[['music-jingles--jingles_STEEL01',0,.9],['casino-audio--chips-collide-2',0,.5]],
 partial:[['music-jingles--jingles_SAX09',0,.8]],
 win:[['music-jingles--jingles_SAX01',0,.9],['casino-audio--chips-stack-1',.05,.5]],
 big:[['music-jingles--jingles_SAX03',0,1],['casino-audio--chips-collide-3',.05,.6],['casino-audio--chips-stack-6',.4,.6]],
 clean:[['music-jingles--jingles_SAX07',0,1],['impact-sounds--impactBell_heavy_001',0,.45],['casino-audio--chips-stack-6',.3,.7],['casino-audio--chips-collide-4',.7,.6]],
};

// Music and effects share one folder, so an id may not name both.
for(const id of Object.keys(FX))if(id in MUSIC)throw Error('Music and effect share the file name: '+id);

async function findFile(dir,name){
 for(const entry of await readdir(dir,{withFileTypes:true})){
  const path=join(dir,entry.name);
  if(entry.isDirectory()){const found=await findFile(path,name);if(found)return found;}
  else if(entry.name===name)return path;
 }
}
if(kenneyRoot){
 const packs=new Set();
 for(const layers of Object.values(FX))for(const [name] of layers){
  const [pack,file]=name.split('--');packs.add(pack);
  const found=await findFile(join(kenneyRoot,pack),file+'.ogg');if(!found)throw Error('Missing Kenney source: '+name);
  await copyFile(found,join(source,name+'.ogg'));
 }
 for(const pack of packs)await copyFile(join(kenneyRoot,pack,'License.txt'),join(source,`kenney-${pack}-license.txt`));
}

const manifest={format:1,sampleRate:RATE,music:{},effects:{}};
if(effectsOnly)manifest.music=JSON.parse(await readFile(resolve(out,'manifest.json'),'utf8')).music;
else for(const [id,track] of Object.entries(MUSIC)){
 const input=resolve(musicSource,track.title+'.mp3'),inputBytes=await readFile(input),file=id+'.m4a',output=resolve(out,file);
 const first=run(ffmpeg,['-hide_banner','-nostdin','-i',input,'-af','loudnorm=I=-18:TP=-2:LRA=11:print_format=json','-f','null','-']).stderr.toString();
 const s=JSON.parse(first.slice(first.lastIndexOf('{'),first.lastIndexOf('}')+1));
 const duration=Number(run(ffprobe,['-v','error','-show_entries','format=duration','-of','csv=p=0',input]).stdout.toString().trim());
 const filter=`loudnorm=I=-18:TP=-2:LRA=11:measured_I=${s.input_i}:measured_TP=${s.input_tp}:measured_LRA=${s.input_lra}:measured_thresh=${s.input_thresh}:offset=${s.target_offset}:linear=true,afade=t=in:st=0:d=0.03,afade=t=out:st=${(duration-.03).toFixed(3)}:d=0.03`;
 // 96 kbit/s keeps the nine themes near 23 MB; they stream only while the game is open.
 run(ffmpeg,['-hide_banner','-nostdin','-loglevel','error','-y','-i',input,'-af',filter,'-ar',String(RATE),'-ac','2','-c:a','aac','-b:a','96k','-map_metadata','-1','-movflags','+faststart',output]);
 const bytes=await readFile(output);
 manifest.music[id]={file,title:track.title,isrc:track.isrc,inputSha256:sha(inputBytes),bytes:bytes.length,sha256:sha(bytes),...metrics(pcm(output))};
}
for(const [id,layers] of Object.entries(FX)){
 const args=['-hide_banner','-nostdin','-loglevel','error','-y'],chains=[];
 layers.forEach(([name,at,gain,rate=1,cut=0],i)=>{
  const file=resolve(source,name+'.ogg');args.push('-i',file);
  let chain=`[${i}:a]aformat=channel_layouts=mono,asetrate=${Math.round(inputRate(file)*rate)},aresample=${RATE},volume=${gain}`;
  if(cut)chain+=`,atrim=duration=${cut},afade=t=out:st=${(cut*.7).toFixed(3)}:d=${(cut*.3).toFixed(3)}`;
  chain+=`,adelay=${Math.round(at*1000)}:all=1[l${i}]`;chains.push(chain);
 });
 const mix=layers.length>1?`${layers.map((_,i)=>`[l${i}]`).join('')}amix=inputs=${layers.length}:normalize=0:duration=longest`:'[l0]anull';
 const draft=resolve(out,id+'.draft.wav');
 run(ffmpeg,[...args,'-filter_complex',`${chains.join(';')};${mix},silenceremove=start_periods=1:start_duration=0:start_threshold=-55dB[m]`,'-map','[m]','-ar',String(RATE),'-c:a','pcm_f32le',draft]);
 const before=metrics(pcm(draft)),limit=before.peak>.88?.88/before.peak:1,file=id+'.m4a',output=resolve(out,file);
 const tail=Math.min(.04,before.durationSeconds/3);
 run(ffmpeg,['-hide_banner','-nostdin','-loglevel','error','-y','-i',draft,'-af',`volume=${limit.toFixed(4)},afade=t=in:st=0:d=0.002,afade=t=out:st=${Math.max(0,before.durationSeconds-tail).toFixed(3)}:d=${tail.toFixed(3)}`,'-ar',String(RATE),'-ac','1','-c:a','aac','-b:a','96k','-map_metadata','-1','-movflags','+faststart',output]);
 await rm(draft);
 const bytes=await readFile(output);
 manifest.effects[id]={file,layers:layers.map(([name,at,gain,rate=1,cut=0])=>({source:name+'.ogg',at,gain,rate,cut})),bytes:bytes.length,sha256:sha(bytes),...metrics(pcm(output))};
}
await writeFile(resolve(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
const total=[...Object.values(manifest.music),...Object.values(manifest.effects)].reduce((n,v)=>n+v.bytes,0);
console.log(JSON.stringify({music:Object.keys(manifest.music).length,effects:Object.keys(manifest.effects).length,bytes:total,sources:basename(source)}));
