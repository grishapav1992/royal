export type SlotOutcome = 'loss'|'return'|'win'|'bigwin';
export const SLOT_AUDIO_GAMES=['studio-cosmic-escape','studio-velvet-reign','studio-caramel-carnival','royal-plinko'] as const;
export type SlotAudioGame=typeof SLOT_AUDIO_GAMES[number];
export type SlotEffect='expand'|'sticky'|'multiplier'|'free-stage'|'collapse'|'drop'|'refill';
export type SlotCue = 'plinko-drop'|'plinko-pin'|'plinko-landing'|'click'|'reel-stop'|'line'|'group'|SlotEffect|SlotOutcome;
export type SlotAudioEnvironment = {
  context:()=>BaseAudioContext|undefined;
  output:()=>AudioNode|undefined;
  enabled:()=>boolean;
  unlock:()=>Promise<void>;
  reducedMotion:()=>boolean;
  duck:(enabled:boolean)=>void;
  played:(cue:SlotCue)=>void;
  canceled:()=>void;
  disposed:()=>void;
};
type Voice = {source:AudioScheduledSourceNode;gain:GainNode;nodes:AudioNode[];startAt:number};
const PROFILES={
  'studio-cosmic-escape':{reels:5,lines:20,motorFrequency:73.42,motorLevel:.003,filter:360,airLevel:.016},
  'studio-velvet-reign':{reels:5,lines:14,motorFrequency:87.31,motorLevel:.0028,filter:310,airLevel:.016},
  'studio-caramel-carnival':{reels:6,lines:0,motorFrequency:98,motorLevel:.0026,filter:350,airLevel:.014},
  'royal-plinko':{reels:0,lines:0,motorFrequency:0,motorLevel:0,filter:0,airLevel:0},
} satisfies Record<SlotAudioGame,{reels:number;lines:number;motorFrequency:number;motorLevel:number;filter:number;airLevel:number}>;

/** Original procedural palettes. Each playback owns all its sources, including future notes. */
export class SlotAudio {
  private plinko?:{rows:number;balls:number;click:boolean;dropped:Set<number>;paths:number[][];landed:Set<number>};
  private token='';
  private seen=new Set<string>();
  private stopped=new Set<number>();
  private lines=new Set<number>();
  private effects=new Set<string>();
  private groups=new Set<number>();
  private voices=new Set<Voice>();
  private loop:Voice[]=[];
  private noise?:{context:BaseAudioContext;buffer:AudioBuffer};
  private color?:{context:BaseAudioContext;wave:PeriodicWave};
  private motion=true;
  private finished=false;
  private mode:'reels'|'cascade'='reels';
  private cascadeConfirmed=false;
  private cascadeSettled=false;
  private dead=false;
  private release?:ReturnType<typeof setTimeout>;
  constructor(private environment:SlotAudioEnvironment,readonly gameId:SlotAudioGame){
    if(this.isPlinkoGame()){this.begin=()=>{};this.line=()=>{};this.effect=()=>{};this.outcome=(token,kind)=>this.plinkoOutcome(token,kind);}
  }

  beginPlinko(token:string,options:{rows:number;balls:number;motion?:boolean;click?:boolean}){
    if(!this.isPlinkoGame()||!options||!Number.isInteger(options.rows)||!Number.isInteger(options.balls)
      ||options.rows<8||options.rows>16||options.balls!==1)return;
    if(!this.open(token,options,'reels'))return;
    this.plinko={rows:options.rows,balls:options.balls,click:options.click!==false,dropped:new Set(),paths:Array.from({length:options.balls},()=>[]),landed:new Set()};
    // Pending confirmation is silent. Unlock never starts a delayed sound.
    void this.environment.unlock().then(()=>{}).catch(()=>{});
  }
  plinkoDrop(token:string,ball:number){
    const state=this.plinko;if(!state||!this.isPlinkoGame()||!this.accepts(token)||this.finished||!Number.isInteger(ball)||ball<0||ball>=state.balls||state.dropped.has(ball))return;
    const first=state.dropped.size===0;state.dropped.add(ball);if(!this.motion||!this.ready())return;
    this.environment.duck(true);const royal=this.gameId==='royal-plinko',root=royal?196:174.61;
    if(first&&state.click){this.tone(root,.055,.004);this.tap(royal?290:340,.04,.003);this.environment.played('click');}
    this.music(root,.14,.009);this.music(root*1.5,.12,.0035,.03);this.environment.played('plinko-drop');
  }
  plinkoPin(token:string,ball:number,row:number,direction:0|1){
    const state=this.plinko;if(!state||!this.isPlinkoGame()||!this.accepts(token)||this.finished||!Number.isInteger(ball)||ball<0||ball>=state.balls
      ||!state.dropped.has(ball)||state.landed.has(ball)||!Number.isInteger(row)||row!==state.paths[ball].length||row>=state.rows||(direction!==0&&direction!==1))return;
    state.paths[ball].push(direction);if(!this.motion||!this.ready())return;
    const royal=this.gameId==='royal-plinko',notes=royal?[196,246.94,293.66,329.63,392]:[174.61,220,261.63,293.66,349.23];
    this.music(notes[(row+direction+ball*2)%notes.length],.095,.0052);this.tap(royal?280:340,.027,.0018);this.environment.played('plinko-pin');
  }
  plinkoLanding(token:string,ball:number,bucket:number){
    const state=this.plinko;if(!state||!this.isPlinkoGame()||!this.accepts(token)||this.finished||!Number.isInteger(ball)||ball<0||ball>=state.balls
      ||!state.dropped.has(ball)||state.landed.has(ball)||state.paths[ball].length!==state.rows||!Number.isInteger(bucket)||bucket!==state.paths[ball].reduce((sum,direction)=>sum+direction,0))return;
    state.landed.add(ball);if(!this.motion||!this.ready())return;
    const royal=this.gameId==='royal-plinko',tonic=royal?196:174.61,third=royal?246.94:220,fifth=royal?293.66:261.63;
    this.music(tonic,.25,.009);this.music(third,.23,.006,.05);this.music(fifth,.25,.005,.075);this.environment.played('plinko-landing');
  }
  private isPlinkoGame(){return this.gameId==='royal-plinko';}
  private plinkoOutcome(token:string,kind:SlotOutcome){
    const state=this.plinko;if(!state||!this.accepts(token)||this.finished||!['loss','return','win','bigwin'].includes(kind)||(this.motion&&state.landed.size!==state.balls))return;
    this.finished=true;if(this.ready()){this.environment.duck(true);this.playPlinkoOutcome(kind);this.environment.played(kind);}
    clearTimeout(this.release);const release=!this.motion?500:kind==='bigwin'?1800:kind==='win'?1100:500;
    this.release=setTimeout(()=>{this.release=undefined;if(this.token===token)this.environment.duck(false);},release);
  }
  private playPlinkoOutcome(kind:SlotOutcome){
    const royal=this.gameId==='royal-plinko',tonic=royal?196:174.61,third=royal?246.94:220,fifth=royal?293.66:261.63;
    if(!this.motion){if(kind==='loss'){this.tone(tonic/2,.15,.0045);return;}this.music(tonic,.22,.007);this.music(kind==='return'?third:fifth,.24,.0045,.055);if(kind==='bigwin')this.music(tonic*2,.245,.003,.055);return;}
    if(kind==='return'){this.music(tonic,.23,.006);this.music(third,.25,.004,.07);return;}
    if(kind==='loss'){this.tone(tonic/2,.15,.0045);this.tone(tonic*.75,.17,.003,.05);return;}
    const notes=kind==='bigwin'?(royal?[196,246.94,293.66,392,329.63,440,392,493.88,392]:[174.61,220,261.63,349.23,293.66,392,349.23,440,349.23]):(royal?[196,246.94,293.66,329.63,392,440]:[174.61,220,261.63,293.66,349.23,392]);
    const rhythm=kind==='bigwin'?[0,.105,.21,.36,.5,.7,.85,1.04,1.22]:[0,.11,.22,.37,.52,.69];
    notes.forEach((note,i)=>this.music(note,i===notes.length-1?(kind==='bigwin'?.42:.33):.23,kind==='bigwin'?.021:.017,rhythm[i]));
    [tonic/2,third,fifth].forEach((note,i)=>this.music(note,kind==='bigwin'?.44:.34,i===0?.004:.007,rhythm.at(-1)!));
  }
  begin(token:string,options:{motion?:boolean;click?:boolean}={}) {
    if(!this.open(token,options,'reels'))return;
    const click=options.click!==false;
    void this.environment.unlock().then(()=>{
      if(!this.accepts(token)||this.finished||!this.ready())return;
      this.environment.duck(true);if(click){this.playClick();this.environment.played('click');}
      if(this.motion&&!this.stopped.size)this.startLoop();
    }).catch(()=>{});
  }
  beginCascade(token:string,options:{motion?:boolean}={}){
    if(!this.isCascadeGame()||!this.open(token,options,'cascade'))return;
    void this.environment.unlock().then(()=>{if(this.accepts(token)&&!this.finished&&this.ready())this.environment.duck(true);}).catch(()=>{});
  }
  confirmCascade(token:string){if(this.accepts(token)&&!this.finished&&this.mode==='cascade')this.cascadeConfirmed=true;}
  settleCascade(token:string){if(this.accepts(token)&&!this.finished&&this.mode==='cascade'){this.cascadeConfirmed=true;this.cascadeSettled=true;}}
  private open(token:string,options:{motion?:boolean},mode:'reels'|'cascade'){
    if(this.dead||!token||this.seen.has(token))return false;
    this.abort(false);this.token=token;this.finished=false;this.stopped.clear();this.lines.clear();this.effects.clear();
    this.groups.clear();this.mode=mode;this.cascadeConfirmed=false;this.cascadeSettled=false;
    this.motion=options.motion??!this.environment.reducedMotion();this.seen.add(token);
    if(this.seen.size>128)this.seen.delete(this.seen.values().next().value!);
    return true;
  }
  stopReel(token:string,index:number) {
    if(!this.accepts(token)||this.finished||this.mode!=='reels'||!Number.isInteger(index)||index<0||index>=PROFILES[this.gameId].reels||this.stopped.has(index))return;
    this.stopped.add(index);
    if(this.motion&&this.ready()){
      if(this.gameId==='studio-cosmic-escape'){
        const note=[196,246.94,293.66,369.99,440][index];
        this.tone(73.42,.065,.007);this.music(note,.23,.028,.008);this.tap(450,.05,.009);
      }else if(this.gameId==='studio-velvet-reign'){
        const note=[174.61,220,261.63,329.63,392][index];
        this.tone(87.31,.09,.01);this.music(note,.25,.029,.012);this.tap(440,.07,.009);
      }else{
        const candy=this.gameId==='studio-caramel-carnival',note=(candy?[196,261.63,329.63,392,440,523.25]:[174.61,220,261.63,293.66,349.23,440])[index];
        this.tone(candy?98:73.42,.07,.007);this.music(note,.23,.028,.012);this.tap(candy?480:350,.055,.008);
      }
      this.environment.played('reel-stop');
    }
    if(this.stopped.size===PROFILES[this.gameId].reels)this.stopLoop();
  }
  line(token:string,index:number) {
    if(!this.accepts(token)||this.finished||!this.motion||this.stopped.size!==PROFILES[this.gameId].reels||!Number.isInteger(index)||index<0||index>=PROFILES[this.gameId].lines||this.lines.has(index))return;
    this.lines.add(index);
    if(this.ready()){
      this.music((this.gameId==='studio-cosmic-escape'?[293.66,369.99,440,493.88,587.33]:[220,261.63,329.63,392,440])[index%5],.24,.021);
      this.environment.played('line');
    }
  }
  group(token:string,index:number){
    if(!this.accepts(token)||this.finished||!this.motion||!this.stageReady()||!Number.isInteger(index)||index<0||index>=this.groupLimit()||this.groups.has(index))return;
    this.groups.add(index);if(!this.ready())return;
      const note=(this.gameId==='studio-caramel-carnival'?[261.63,329.63,392]:[293.66,349.23,440])[index];
      this.music(note,.28,.025);this.music(note*1.5,.18,.005,.035);
    this.environment.played('group');
  }
  effect(token:string,kind:SlotEffect,eventId:string){
    if(!this.accepts(token)||this.finished||!this.motion||typeof eventId!=='string'||!eventId||eventId.length>192)return;
    if(this.isCascadeGame()){
      if(!['collapse','drop','refill'].includes(kind)||this.mode!=='cascade'||!this.cascadeConfirmed||this.cascadeSettled)return;
    }else if(this.stopped.size!==PROFILES[this.gameId].reels||!['expand','sticky','multiplier','free-stage'].includes(kind))return;
    const key=kind+':'+eventId;if(this.effects.has(key))return;this.effects.add(key);
    if(!this.ready())return;
    if(this.isCascadeGame()){this.cascadeEffect(kind);this.environment.played(kind);return;}
    const cosmic=this.gameId==='studio-cosmic-escape';
    if(kind==='expand'){
      (cosmic?[196,369.99,587.33]:[174.61,261.63,440]).forEach((note,i)=>this.music(note,.28,.022,i*.08));
    }else if(kind==='sticky'){
      (cosmic?[196,293.66]:[174.61,261.63]).forEach(note=>this.music(note,.34,.021));
      this.tap(cosmic?410:310,.08,.008);
    }else if(kind==='multiplier'){
      (cosmic?[293.66,369.99,440]:[261.63,329.63,392]).forEach((note,i)=>this.music(note,.22,.02,i*.075));
    }else{
      (cosmic?[246.94,369.99,493.88]:[220,329.63,440]).forEach((note,i)=>this.music(note,.34,.024,i*.11));
    }
    this.environment.played(kind);
  }
  private cascadeEffect(kind:SlotEffect){
    const candy=this.gameId==='studio-caramel-carnival';
    if(kind==='collapse'){
      this.tap(candy?620:420,.1,.015);this.music(candy?392:349.23,.16,.013);this.music(candy?261.63:220,.18,.012,.065);
    }else if(kind==='drop'){
      this.tap(candy?430:310,.075,.012);this.music(candy?196:146.83,.2,.014);
    }else if(kind==='refill'){
      (candy?[261.63,329.63,392]:[220,293.66,349.23]).forEach((note,i)=>this.music(note,.25,.019,i*.055));
    }
  }
  outcome(token:string,kind:SlotOutcome) {
    if(!this.accepts(token)||this.finished||(this.motion&&!this.stageReady())||(this.mode==='cascade'&&!this.cascadeSettled))return;
    this.finished=true;this.stopLoop();
    if(this.ready()){
      if(this.isCascadeGame())this.playCascadeOutcome(kind);
      else this.playThemedOutcome(kind);
      this.environment.played(kind);
    }
    clearTimeout(this.release);
    const release=kind==='bigwin'?2000:kind==='win'?1250:500;
    this.release=setTimeout(()=>{this.release=undefined;if(this.token===token)this.environment.duck(false);},release);
  }
  private playCascadeOutcome(kind:SlotOutcome){
    const candy=this.gameId==='studio-caramel-carnival';
    if(kind==='bigwin'){
      const notes=candy?[261.63,329.63,392,523.25,440,392,523.25,659.25,587.33,523.25]:[146.83,220,293.66,349.23,440,587.33,523.25,440,349.23,587.33];
      const rhythm=[0,.105,.21,.42,.525,.63,.84,.945,1.05,1.26];
      notes.forEach((note,i)=>this.music(note,i===9?.58:.34,i===9?.042:.035,rhythm[i]));
      (candy?[130.81,261.63,329.63,392]:[73.42,220,293.66,349.23]).forEach((note,i)=>this.music(note,.58,i===0?.012:.019,1.26));
    }else if(kind==='win'){
      const notes=candy?[261.63,329.63,392,523.25,440,523.25]:[146.83,220,293.66,349.23,440,587.33];
      const rhythm=candy?[0,.11,.22,.42,.55,.7]:[0,.14,.28,.45,.61,.75];
      notes.forEach((note,i)=>this.music(note,i===5?.42:.3,.032,rhythm[i]));
      (candy?[130.81,261.63,329.63]:[73.42,220,293.66]).forEach((note,i)=>this.music(note,.52,i===0?.012:.015,.55));
    }else if(kind==='return'){
      this.music(candy?261.63:220,.24,.012);this.music(candy?329.63:293.66,.28,.008,.1);
    }else{
      this.tone(candy?130.81:110,.17,.008);this.tone(candy?196:146.83,.2,.006,.06);
    }
  }
  private playThemedOutcome(kind:SlotOutcome){
    const cosmic=this.gameId==='studio-cosmic-escape';
    if(kind==='bigwin'){
      const notes=cosmic?[196,246.94,293.66,440,369.99,587.33,493.88,440,369.99,587.33]:[174.61,220,261.63,349.23,440,392,329.63,261.63,349.23,523.25];
      const rhythm=cosmic?[0,.105,.21,.42,.525,.63,.84,.945,1.05,1.26]:[0,.11,.22,.44,.55,.66,.88,.99,1.1,1.32];
      notes.forEach((note,i)=>this.music(note,i===9?.58:.34,i===9?.043:.037,rhythm[i]));
      (cosmic?[98,196,293.66,369.99]:[87.31,174.61,220,261.63]).forEach((note,i)=>this.music(note,.58,i===0?.014:.021,rhythm[9]));
    }else if(kind==='win'){
      const notes=cosmic?[196,246.94,293.66,440,369.99,587.33]:[174.61,261.63,329.63,392,349.23];
      const rhythm=cosmic?[0,.1,.24,.34,.5,.64]:[0,.14,.28,.48,.7];
      notes.forEach((note,i)=>this.music(note,i===notes.length-1?.44:.31,.033,rhythm[i]));
      this.music(cosmic?98:87.31,1.05,.012);
      (cosmic?[196,293.66,369.99]:[174.61,220,261.63]).forEach(note=>this.music(note,.5,.014,.52));
    }else if(kind==='return'){
      this.music(cosmic?196:174.61,.25,.012);this.music(cosmic?246.94:220,.28,.009,.09);
    }else{
      this.tone(cosmic?98:87.31,.16,.009);this.tone(cosmic?146.83:130.81,.19,.006,.06);
    }
  }
  cancel(token?:string) {if(token!==undefined&&token!==this.token)return;this.abort(true);}
  dispose() {if(this.dead)return;this.abort(true);this.dead=true;this.environment.disposed();}
  private accepts(token:string){return !this.dead&&!!token&&token===this.token;}
  private isCascadeGame(){return this.gameId==='studio-caramel-carnival';}
  private groupLimit(){return this.isCascadeGame()?3:0;}
  private stageReady(){return this.mode==='cascade'?this.cascadeSettled:this.stopped.size===PROFILES[this.gameId].reels;}
  private ready(){return this.environment.enabled()&&!!this.environment.context()&&!!this.environment.output()&&this.voices.size<28;}
  private abort(report:boolean) {
    const wasActive=!!this.token||this.voices.size>0;
    this.token='';this.finished=true;clearTimeout(this.release);this.release=undefined;
    for(const voice of this.voices)this.stopVoice(voice,.025);
    this.voices.clear();this.loop=[];this.environment.duck(false);
    if(report&&wasActive)this.environment.canceled();
  }
  private connect(source:AudioScheduledSourceNode,gain:GainNode,nodes:AudioNode[]=[],startAt=this.environment.context()!.currentTime):Voice {
    gain.connect(this.environment.output()!);
    const voice={source,gain,nodes,startAt};this.voices.add(voice);
    source.onended=()=>{source.disconnect();gain.disconnect();nodes.forEach(node=>node.disconnect());this.voices.delete(voice);};
    return voice;
  }
  private stopVoice(voice:Voice,fade:number) {
    const context=this.environment.context();if(!context)return;
    const now=context.currentTime;
    try{
      if(voice.startAt>now){voice.gain.gain.cancelScheduledValues(now);voice.gain.gain.setValueAtTime(0,now);voice.source.stop(now);}
      else{voice.gain.gain.cancelAndHoldAtTime(now);voice.gain.gain.linearRampToValueAtTime(0,now+fade);voice.source.stop(now+fade+.005);}
    }catch{}
  }
  private music(frequency:number,duration:number,level:number,delay=0){return this.tone(frequency,duration,level,delay,true);}
  private timbre(c:BaseAudioContext){
    if(this.color?.context===c)return this.color.wave;
    const partials=this.gameId==='royal-plinko'?[0,1,.023,.037,.005,.002]:this.gameId==='studio-cosmic-escape'?[0,1,.1,.024,.008]:this.gameId==='studio-caramel-carnival'?[0,1,.12,.023,.008]:[0,1,.07,.085,.012];
    const wave=c.createPeriodicWave(new Float32Array(partials.length),new Float32Array(partials));this.color={context:c,wave};return wave;
  }
  private tone(frequency:number,duration:number,level:number,delay=0,musical=false):Voice {
    const c=this.environment.context()!,source=c.createOscillator(),gain=c.createGain(),at=c.currentTime+delay;
    source.type='sine';source.frequency.setValueAtTime(frequency,at);
    if(musical)source.setPeriodicWave(this.timbre(c));
    const attack=musical?(this.gameId==='royal-plinko'?.023:this.gameId==='studio-cosmic-escape'?.022:this.gameId==='studio-caramel-carnival'?.022:.028):.012;
    gain.gain.setValueAtTime(0,at);gain.gain.linearRampToValueAtTime(level,at+attack);
    gain.gain.exponentialRampToValueAtTime(.00001,at+duration);
    source.connect(gain);const voice=this.connect(source,gain,[],at);
    source.start(at);source.stop(at+duration+.02);return voice;
  }
  private noiseBuffer(c:BaseAudioContext):AudioBuffer {
    if(this.noise?.context===c)return this.noise.buffer;
    const buffer=c.createBuffer(1,Math.ceil(c.sampleRate*2),c.sampleRate),data=buffer.getChannelData(0);let seed=19517,brown=0;
    for(let i=0;i<data.length;i++){
      seed=(seed*1664525+1013904223)>>>0;brown=(brown+(seed/2147483648-1)*.035)/1.035;
      const edge=Math.min(1,i/(c.sampleRate*.015),(data.length-1-i)/(c.sampleRate*.015));data[i]=brown*3*edge;
    }
    this.noise={context:c,buffer};return buffer;
  }
  private tap(frequency:number,duration:number,level:number) {
    const c=this.environment.context()!,source=c.createBufferSource(),filter=c.createBiquadFilter(),gain=c.createGain(),at=c.currentTime;
    source.buffer=this.noiseBuffer(c);filter.type='lowpass';filter.frequency.value=frequency;filter.Q.value=.4;
    gain.gain.setValueAtTime(0,at);gain.gain.linearRampToValueAtTime(level,at+.008);gain.gain.exponentialRampToValueAtTime(.00001,at+duration);
    source.connect(filter);filter.connect(gain);this.connect(source,gain,[filter]);source.start(at);source.stop(at+duration+.02);
  }
  private playClick(){
    if(this.gameId==='studio-cosmic-escape'){this.tone(196,.08,.013);this.tap(560,.055,.014);}
    else if(this.gameId==='studio-velvet-reign'){this.tone(174.61,.095,.013);this.tap(420,.07,.014);}
    else if(this.gameId==='studio-caramel-carnival'){this.tone(261.63,.08,.012);this.tap(580,.06,.012);}
  }
  private startLoop() {
    const c=this.environment.context()!,source=c.createBufferSource(),filter=c.createBiquadFilter(),gain=c.createGain();
    const profile=PROFILES[this.gameId];
    source.buffer=this.noiseBuffer(c);source.loop=true;filter.type='lowpass';filter.frequency.value=profile.filter;filter.Q.value=.5;
    gain.gain.setValueAtTime(0,c.currentTime);gain.gain.linearRampToValueAtTime(profile.airLevel,c.currentTime+.12);
    source.connect(filter);filter.connect(gain);const air=this.connect(source,gain,[filter]);source.start();
    const hum=c.createOscillator(),humGain=c.createGain();hum.type='sine';hum.frequency.value=profile.motorFrequency;
    humGain.gain.setValueAtTime(0,c.currentTime);humGain.gain.linearRampToValueAtTime(profile.motorLevel,c.currentTime+.14);
    hum.connect(humGain);const motor=this.connect(hum,humGain);hum.start();this.loop=[air,motor];
  }
  private stopLoop(){for(const voice of this.loop)this.stopVoice(voice,.055);this.loop=[];}
  getState(){return {activeSources:this.voices.size,looping:this.loop.length>0,token:this.token,finished:this.finished,mode:this.mode,cascadeConfirmed:this.cascadeConfirmed,cascadeSettled:this.cascadeSettled};}
}
