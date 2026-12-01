// Renders the recorded Neopolis score and the superhero Foley.
// Usage: node scripts/export-neopolis-audio.mjs <folder with the four Kevin MacLeod MP3 files>
//        node scripts/export-neopolis-audio.mjs --effects-only   (keeps the rendered themes)
// The selected Kenney sources are kept in games/neopolis/assets/audio-source; the music
// masters are not stored in Git, so their exact downloads are identified by SHA-256.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
const ffmpeg=process.env.FFMPEG_PATH||'ffmpeg',ffprobe=process.env.FFPROBE_PATH||'ffprobe';
const effectsOnly=process.argv[2]==='--effects-only',musicSource=!effectsOnly&&process.argv[2]&&resolve(process.argv[2]);
if(!effectsOnly&&!musicSource)throw Error('Pass the folder that holds the Kevin MacLeod MP3 downloads');
const source=resolve('games/neopolis/assets/audio-source'),out=resolve('public/assets/neopolis/audio');
await mkdir(out,{recursive:true});
const RATE=44100;
function run(command,args){const r=spawnSync(command,args,{maxBuffer:256*1024*1024});if(r.error||r.status!==0)throw r.error||Error(r.stderr.toString());return r;}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function pcm(input){const raw=run(ffmpeg,['-hide_banner','-nostdin','-loglevel','error','-i',input,'-ac','1','-ar',String(RATE),'-f','f32le','pipe:1']).stdout;return new Float32Array(raw.buffer,raw.byteOffset,raw.length/4);}
function metrics(samples){let peak=0,sum=0,accent=0;for(const v of samples){const a=Math.abs(v);peak=Math.max(peak,a);sum+=a*a;}for(let i=0;i<samples.length;i++)if(Math.abs(samples[i])>=peak*.25){accent=i/RATE;break;}return{durationSeconds:+(samples.length/RATE).toFixed(4),peak:+peak.toFixed(4),rms:+Math.sqrt(sum/samples.length).toFixed(4),accentOffsetSeconds:+accent.toFixed(4)};}
const inputRate=file=>Number(run(ffprobe,['-v','error','-select_streams','a:0','-show_entries','stream=sample_rate','-of','csv=p=0',file]).stdout.toString().trim());

// Each track plays only during its villain's battle; the fanfare plays once when the city is saved.
const MUSIC={
 'null':{title:'Future Gladiator',isrc:'USUAN1200051'},
 'vespera':{title:'Clash Defiant',isrc:'USUAN1600003'},
 'aeon':{title:'Black Vortex',isrc:'USUAN1300037'},
 'saved':{title:'Fanfare for Space',isrc:'USUAN1300026'},
};
// Layer: [Kenney pack--file, start seconds, gain, playback rate, cut seconds]. These are the
// variants chosen by ear on the listening page on 30.11.2026.
const FX={
 granite:[['impact-sounds--impactPunch_heavy_002',0,1,.8],['sci-fi-sounds--lowFrequency_explosion_000',.02,.8],['impact-sounds--impactMining_001',.06,.5]],
 impulse:[['digital-audio--zap1',0,1],['sci-fi-sounds--laserLarge_001',.05,.6],['digital-audio--zapTwoTone',.12,.5]],
 prism:[['sci-fi-sounds--forceField_001',0,.8],['impact-sounds--impactGlass_light_000',.05,.8],['impact-sounds--impactGlass_light_002',.15,.7,1.3],['impact-sounds--impactGlass_light_004',.25,.6,1.6]],
 'boss-hit':[['sci-fi-sounds--forceField_000',0,1],['impact-sounds--impactMetal_heavy_001',0,.7]],
 'shield-break':[['sci-fi-sounds--forceField_004',0,1,.6],['impact-sounds--impactGlass_heavy_001',.1,1],['sci-fi-sounds--explosionCrunch_000',.1,.6]],
 'boss-arrival':[['sci-fi-sounds--lowFrequency_explosion_001',0,1,.7],['sci-fi-sounds--spaceEngineLow_002',0,.6,1,1.8]],
 finisher:[['sci-fi-sounds--laserLarge_000',0,1],['sci-fi-sounds--laserLarge_002',.08,1,1.1],['sci-fi-sounds--laserLarge_004',.16,1,.9],['sci-fi-sounds--explosionCrunch_004',.4,1]],
 'boss-defeated':[['sci-fi-sounds--explosionCrunch_004',0,1],['sci-fi-sounds--lowFrequency_explosion_000',.05,1],['impact-sounds--impactGlass_heavy_002',.2,.5]],
 spin:[['digital-audio--phaserUp1',0,.5]],
 stop:[['sci-fi-sounds--impactMetal_000',0,.5]],
 clear:[['sci-fi-sounds--laserSmall_001',0,.6]],
 'land-0':[['impact-sounds--impactSoft_medium_000',0,.7]],
 'land-1':[['impact-sounds--impactSoft_medium_002',0,.6]],
 'land-2':[['impact-sounds--impactSoft_medium_004',0,.5]],
 emblem:[['digital-audio--powerUp2',0,.6]],
 win:[['digital-audio--powerUp7',0,.5]],
};

const manifest={format:1,sampleRate:RATE,music:{},effects:{}};
if(effectsOnly)manifest.music=JSON.parse(await readFile(resolve(out,'manifest.json'),'utf8')).music;
else for(const [id,track] of Object.entries(MUSIC)){
 const input=resolve(musicSource,track.title+'.mp3'),inputBytes=await readFile(input),file=id+'.m4a',output=resolve(out,file);
 const first=run(ffmpeg,['-hide_banner','-nostdin','-i',input,'-af','loudnorm=I=-18:TP=-2:LRA=11:print_format=json','-f','null','-']).stderr.toString();
 const s=JSON.parse(first.slice(first.lastIndexOf('{'),first.lastIndexOf('}')+1));
 const duration=Number(run(ffprobe,['-v','error','-show_entries','format=duration','-of','csv=p=0',input]).stdout.toString().trim());
 const filter=`loudnorm=I=-18:TP=-2:LRA=11:measured_I=${s.input_i}:measured_TP=${s.input_tp}:measured_LRA=${s.input_lra}:measured_thresh=${s.input_thresh}:offset=${s.target_offset}:linear=true,afade=t=in:st=0:d=0.03,afade=t=out:st=${(duration-.03).toFixed(3)}:d=0.03`;
 run(ffmpeg,['-hide_banner','-nostdin','-loglevel','error','-y','-i',input,'-af',filter,'-ar',String(RATE),'-ac','2','-c:a','aac','-b:a','112k','-map_metadata','-1','-movflags','+faststart',output]);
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
 run(ffmpeg,['-hide_banner','-nostdin','-loglevel','error','-y','-i',draft,'-af',`volume=${limit.toFixed(4)},afade=t=in:st=0:d=0.002,afade=t=out:st=${Math.max(0,before.durationSeconds-.04).toFixed(3)}:d=0.04`,'-ar',String(RATE),'-ac','1','-c:a','aac','-b:a','96k','-map_metadata','-1','-movflags','+faststart',output]);
 await (await import('node:fs/promises')).rm(draft);
 const bytes=await readFile(output);
 manifest.effects[id]={file,layers:layers.map(([name,at,gain,rate=1,cut=0])=>({source:name+'.ogg',at,gain,rate,cut})),bytes:bytes.length,sha256:sha(bytes),...metrics(pcm(output))};
}
await writeFile(resolve(out,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
const total=[...Object.values(manifest.music),...Object.values(manifest.effects)].reduce((n,v)=>n+v.bytes,0);
console.log(JSON.stringify({music:Object.keys(manifest.music).length,effects:Object.keys(manifest.effects).length,bytes:total}));
