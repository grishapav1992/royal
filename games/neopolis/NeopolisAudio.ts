import type { GameAudio } from '../../src/game/GameAudio';

export type BattleCue = 'spin' | 'stop' | 'emblem' | 'scatter' | 'granite' | 'impulse' | 'prism'
  | 'win' | 'finisher' | 'boss-hit' | 'shield-break' | 'boss-arrival' | 'boss-defeated'
  | 'clear' | 'land' | 'tally' | 'round-win' | 'round-big' | 'round-epic' | 'round-end' | 'return';
export type ScheduledAccent = { cue: BattleCue; variant: number; audibleAt: number; at: number; mode: string; cancel: () => void; valid: () => boolean };
export type NeopolisMusicMode = 'base' | 'battle' | 'rescue';
type HostAudio = Pick<GameAudio, 'context' | 'output' | 'unlock' | 'getPreferences' | 'onPreferences'>;
type Voice = { source: AudioScheduledSourceNode; gain: GainNode; nodes: AudioNode[] };
type Track = 'null' | 'vespera' | 'aeon' | 'saved';
type Clip = 'granite' | 'impulse' | 'prism' | 'boss-hit' | 'shield-break' | 'boss-arrival' | 'finisher' | 'boss-defeated'
  | 'spin' | 'stop' | 'clear' | 'land-0' | 'land-1' | 'land-2' | 'emblem' | 'win';
type Deck = { track: Track; element: HTMLAudioElement; node: MediaElementAudioSourceNode; gain: GainNode };
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

// Kevin MacLeod, CC BY 4.0: one recorded theme for each villain and a fanfare for the saved city.
// Literal paths let the module build collect exactly these files.
const TRACKS: Record<Track, string> = {
  null: '/assets/neopolis/audio/null.m4a',
  vespera: '/assets/neopolis/audio/vespera.m4a',
  aeon: '/assets/neopolis/audio/aeon.m4a',
  saved: '/assets/neopolis/audio/saved.m4a',
};
const BOSS_TRACKS: Track[] = ['null', 'vespera', 'aeon'];
// Kenney CC0 Foley, mixed from the variants chosen by ear (scripts/export-neopolis-audio.mjs).
const CLIPS: Record<Clip, string> = {
  granite: '/assets/neopolis/audio/granite.m4a',
  impulse: '/assets/neopolis/audio/impulse.m4a',
  prism: '/assets/neopolis/audio/prism.m4a',
  'boss-hit': '/assets/neopolis/audio/boss-hit.m4a',
  'shield-break': '/assets/neopolis/audio/shield-break.m4a',
  'boss-arrival': '/assets/neopolis/audio/boss-arrival.m4a',
  finisher: '/assets/neopolis/audio/finisher.m4a',
  'boss-defeated': '/assets/neopolis/audio/boss-defeated.m4a',
  spin: '/assets/neopolis/audio/spin.m4a',
  stop: '/assets/neopolis/audio/stop.m4a',
  clear: '/assets/neopolis/audio/clear.m4a',
  'land-0': '/assets/neopolis/audio/land-0.m4a',
  'land-1': '/assets/neopolis/audio/land-1.m4a',
  'land-2': '/assets/neopolis/audio/land-2.m4a',
  emblem: '/assets/neopolis/audio/emblem.m4a',
  win: '/assets/neopolis/audio/win.m4a',
};
const MUSIC_LEVEL = .5, MUSIC_DUCKED = .16, FX_LEVEL = .6, WET_LEVEL = .14;
// Five reels share one armour hit, each a little higher.
const STEP_RATES = [1, 1.06, 1.12, 1.19, 1.26];

/** Recorded villain themes, recorded hero Foley and a few synthesized payout accents. All voices feed Royal's shared output. */
export class NeopolisScore {
  private voices = new Set<Voice>();
  private music: GainNode;
  private effects: GainNode;
  private reverb: ConvolverNode;
  private wet: GainNode;
  private noise: AudioBuffer;
  private brass: PeriodicWave;
  private meter: AnalyserNode;
  private sample = new Float32Array(256);
  private reelLoop?: Voice;
  private buffers = new Map<Clip, AudioBuffer>();
  private loading?: Promise<void>;
  private loadError = '';
  private deck?: Deck;
  private retiring = new Map<Deck, ReturnType<typeof setTimeout>>();
  private finished = new Set<Track>();
  private lifetime = new AbortController();
  private scene = 0;

  constructor(readonly context: BaseAudioContext, output: AudioNode, private document?: Document) {
    this.music = context.createGain(); this.music.gain.value = MUSIC_LEVEL;
    this.effects = context.createGain(); this.effects.gain.value = FX_LEVEL;
    this.meter = context.createAnalyser(); this.meter.fftSize = 256;
    this.music.connect(this.meter); this.meter.connect(output); this.effects.connect(output);
    // The recordings carry their own room; only the effects get a short shared tail.
    this.reverb = context.createConvolver(); this.wet = context.createGain(); this.wet.gain.value = WET_LEVEL;
    this.effects.connect(this.reverb); this.reverb.connect(this.wet); this.wet.connect(output);
    // Seeded buffers keep the remaining synthesized accents reproducible.
    let seed = 271828;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
    this.noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const noise = this.noise.getChannelData(0); for (let i = 0; i < noise.length; i++) noise[i] = random();
    const impulse = context.createBuffer(2, context.sampleRate * 1.6, context.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < data.length; i++) data[i] = random() * (1 - i / data.length) ** 3;
    }
    this.reverb.buffer = impulse;
    const real = new Float32Array(24), brassHarmonics = new Float32Array(24);
    for (let i = 1; i < 24; i++) brassHarmonics[i] = (i % 2 ? 1 : .5) / i ** .85;
    this.brass = context.createPeriodicWave(real, brassHarmonics);
  }

  /** Decodes the short Foley once per audio context. The long themes stream through media elements. */
  load() {
    if (this.buffers.size === Object.keys(CLIPS).length) return Promise.resolve();
    if (this.loading) return this.loading;
    this.loading = Promise.all((Object.entries(CLIPS) as [Clip, string][]).map(async ([id, url]) => {
      if (this.buffers.has(id)) return;
      const response = await fetch(url, { signal: this.lifetime.signal });
      if (!response.ok) throw Error('Neopolis sound unavailable: ' + id);
      const buffer = await this.context.decodeAudioData(await response.arrayBuffer());
      if (!this.lifetime.signal.aborted) this.buffers.set(id, buffer);
    })).then(() => { this.loadError = ''; }).catch(error => {
      if (!this.lifetime.signal.aborted) this.loadError = error instanceof Error ? error.message : 'Neopolis sounds unavailable';
    }).finally(() => { this.loading = undefined; });
    return this.loading;
  }

  private voice(source: AudioScheduledSourceNode, nodes: AudioNode[], gain: GainNode, at: number, duration: number) {
    if (this.voices.size >= 76) { source.disconnect(); for (const node of nodes) node.disconnect(); return; }
    const voice = { source, nodes, gain }; this.voices.add(voice);
    source.onended = () => { this.voices.delete(voice); if (this.reelLoop===voice) this.reelLoop=undefined; source.disconnect(); for (const node of nodes) node.disconnect(); };
    source.start(at); source.stop(at + duration + .03);
    return voice;
  }

  /** Plays a recorded clip; returns false while the clips are still loading. */
  private clip(id: Clip, at: number, rate = 1) {
    const buffer = this.buffers.get(id); if (!buffer) return false;
    const c = this.context, source = c.createBufferSource(), gain = c.createGain();
    source.buffer = buffer; source.playbackRate.value = rate;
    source.connect(gain); gain.connect(this.effects);
    this.voice(source, [gain], gain, at, buffer.duration / rate);
    return true;
  }

  private note(midi: number, at: number, duration: number, level: number, instrument: 'horn' | 'bell' | 'bass' = 'bell') {
    const c = this.context, osc = c.createOscillator(), filter = c.createBiquadFilter(), gain = c.createGain();
    if (instrument === 'horn') osc.setPeriodicWave(this.brass); else osc.type = instrument === 'bell' ? 'sine' : 'triangle';
    osc.frequency.setValueAtTime(hz(midi), at);
    filter.type = 'lowpass'; filter.frequency.setValueAtTime(instrument === 'horn' ? 650 : 5000, at);
    if (instrument === 'horn') { filter.frequency.linearRampToValueAtTime(1500, at + .13); filter.frequency.exponentialRampToValueAtTime(450, at + duration); }
    const attack = instrument === 'horn' ? .075 : .007;
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(level, at + attack);
    gain.gain.exponentialRampToValueAtTime(Math.max(.0001,level * .45), at + duration * .65);
    gain.gain.linearRampToValueAtTime(0, at + duration);
    osc.connect(filter); filter.connect(gain); gain.connect(this.effects);
    this.voice(osc, [filter,gain], gain, at, duration);
  }

  private air(at: number, duration: number, level: number, frequency: number, endFrequency = frequency) {
    const c = this.context, source = c.createBufferSource(), filter = c.createBiquadFilter(), gain = c.createGain();
    source.buffer = this.noise; source.loop = true;
    filter.type = 'bandpass'; filter.frequency.setValueAtTime(frequency, at); filter.frequency.exponentialRampToValueAtTime(endFrequency, at + duration); filter.Q.value = .7;
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(level, at + .008); gain.gain.exponentialRampToValueAtTime(.0001, at + duration);
    source.connect(filter); filter.connect(gain); gain.connect(this.effects);
    this.voice(source, [filter,gain], gain, at, duration);
  }

  cue(cue: BattleCue, at = this.context.currentTime + .006, variant = 0) {
    const transpose = [0,-2,2][this.scene] ?? 0;
    if (cue === 'boss-arrival' || cue === 'boss-defeated' || cue === 'finisher' || cue === 'shield-break') this.duck(at, cue === 'boss-arrival' ? 1.8 : 1.2);
    else if (cue === 'granite' || cue === 'impulse' || cue === 'prism' || cue === 'boss-hit') this.duck(at, .7);
    // Until the short clips are decoded (a few hundred milliseconds), a quiet whoosh keeps the cue audible.
    if (cue === 'stop') { if (!this.clip('stop', at, STEP_RATES[variant % 5])) this.air(at,.045,.055,430); return; }
    if (cue === 'land') { if (!this.clip(('land-' + variant % 3) as Clip, at)) this.air(at,.06,.035,270); return; }
    if (cue === 'win') { if (!this.clip('win', at, STEP_RATES[Math.min(variant,4)])) this.note(74+transpose,at,.32,.035); return; }
    if (cue in CLIPS) { if (!this.clip(cue as Clip, at)) this.air(at,.2,.06,900); return; }
    // Payout accents stay short synthesized chords tuned to the arena; they are not superhero actions.
    if (cue === 'tally') { this.note(74+transpose+[0,3,7,10][variant%4],at,.22,.025); return; }
    if (cue === 'return') { this.note(62,at,.2,.027); return; }
    if (cue === 'round-end') { [74,77,81].forEach(note=>this.note(note+transpose,at,.48,.045)); return; }
    if (cue === 'scatter') { [74,81,86].forEach((note,i) => this.note(note,at+i*.06,.32,.06)); return; }
    const large = cue !== 'round-win', epic = cue === 'round-epic';
    this.duck(at, large ? 1.2 : .65);
    [62,65,69,74].forEach((note,i)=>this.note(note+transpose,at+i*.035,large ? .95 : .5,large ? .06 : .035,'horn'));
    [86,89,93].forEach((note,i)=>this.note(note+transpose,at+.08+i*.075,.65,.045));
    if (large) { this.note(38,at,.52,.24,'bass'); this.air(at,.85,.065,4000); }
    if (epic) [74,77,81].forEach((note,i)=>this.note(note+transpose,at+.3+i*.09,.8,.05,'horn'));
  }

  setScene(stage: number) { this.scene=stage; }

  /** Starts, resumes, pauses or swaps the theme. Villain themes loop; the fanfare plays once per campaign. */
  setMusic(track: Track | undefined, playing: boolean) {
    if (this.deck && this.deck.track !== track) { this.retire(this.deck); this.deck = undefined; }
    if (!track || !this.document || !('createMediaElementSource' in this.context)) return;
    if (!this.deck) {
      if (this.finished.has(track)) return;
      const element = this.document.createElement('audio');
      element.preload = 'auto'; element.loop = track !== 'saved'; element.src = TRACKS[track];
      element.addEventListener('ended', () => { this.finished.add(track); });
      const node = (this.context as AudioContext).createMediaElementSource(element), gain = this.context.createGain();
      gain.gain.value = 0; node.connect(gain); gain.connect(this.music);
      this.deck = { track, element, node, gain };
    }
    const deck = this.deck, at = this.context.currentTime;
    if (playing) {
      deck.gain.gain.cancelScheduledValues(at); deck.gain.gain.setTargetAtTime(1, at, .25);
      if (deck.element.paused && !deck.element.ended) void deck.element.play().catch(() => { /* The next gesture retries. */ });
    } else if (!deck.element.paused) deck.element.pause();
  }
  private retire(deck: Deck) {
    const at = this.context.currentTime;
    deck.gain.gain.cancelScheduledValues(at); deck.gain.gain.setTargetAtTime(0, at, .3);
    this.retiring.set(deck, setTimeout(() => this.release(deck), 1400));
  }
  private release(deck: Deck) {
    const timer = this.retiring.get(deck); if (timer) clearTimeout(timer); this.retiring.delete(deck);
    deck.element.pause(); deck.element.removeAttribute('src'); deck.element.load();
    deck.node.disconnect(); deck.gain.disconnect();
  }
  resetCampaign() { this.finished.clear(); }

  schedule(cue: BattleCue, at: number, variant: number) {
    const before = new Set(this.voices); this.cue(cue,at,variant);
    const owned = [...this.voices].filter(voice => !before.has(voice));
    return () => { for (const voice of owned) if (this.voices.has(voice)) this.fade(voice); };
  }
  spinning(value: boolean) {
    if (!value) { if (this.reelLoop) this.fade(this.reelLoop); this.reelLoop=undefined; return; }
    if (this.reelLoop) return;
    const c=this.context,source=c.createBufferSource(),filter=c.createBiquadFilter(),gain=c.createGain(),at=c.currentTime;
    source.buffer=this.noise; source.loop=true; filter.type='lowpass'; filter.frequency.value=420;
    gain.gain.setValueAtTime(0,at); gain.gain.linearRampToValueAtTime(.022,at+.22);
    source.connect(filter); filter.connect(gain); gain.connect(this.effects);
    this.reelLoop=this.voice(source,[filter,gain],gain,at,30);
  }
  private fade(voice: Voice) {
    const at=this.context.currentTime;
    voice.gain.gain.cancelScheduledValues(at); voice.gain.gain.setTargetAtTime(0,at,.008);
    try { voice.source.stop(at+.04); } catch { /* The source may have ended. */ }
  }
  cancelEffects() { for (const voice of this.voices) this.fade(voice); this.reelLoop=undefined; }
  private duck(at: number, duration: number) {
    this.music.gain.cancelScheduledValues(at); this.music.gain.setTargetAtTime(MUSIC_DUCKED,at,.03);
    this.music.gain.setTargetAtTime(MUSIC_LEVEL,at+duration,.35);
  }
  /** Silences everything for a pause, mute or hidden tab. The theme keeps its position. */
  cancel() {
    const at = this.context.currentTime;
    this.cancelEffects();
    if (this.deck && !this.deck.element.paused) this.deck.element.pause();
    this.music.gain.cancelScheduledValues(at); this.music.gain.setValueAtTime(MUSIC_LEVEL,at);
    // Flush the convolution tail too, so a pause never leaks a battle sound.
    this.reverb.disconnect(); this.reverb.connect(this.wet); this.wet.gain.cancelScheduledValues(at);
    this.wet.gain.setValueAtTime(0,at); this.wet.gain.setValueAtTime(WET_LEVEL,at+1.7);
  }
  getState() {
    this.meter.getFloatTimeDomainData(this.sample);
    const deck = this.deck;
    return { voices: this.voices.size, musicRms: Math.sqrt(this.sample.reduce((sum,n) => sum+n*n,0)/this.sample.length),
      samples: this.buffers.size, loadError: this.loadError,
      music: { track: deck?.track ?? null, playing: !!deck && !deck.element.paused && !deck.element.ended, time: deck?.element.currentTime ?? 0, finished: [...this.finished] } };
  }
  destroy() {
    this.cancel(); this.lifetime.abort();
    if (this.deck) this.release(this.deck); for (const deck of [...this.retiring.keys()]) this.release(deck); this.deck = undefined;
    this.music.disconnect(); this.effects.disconnect(); this.meter.disconnect(); this.reverb.disconnect(); this.wet.disconnect();
  }
}

export class NeopolisAudio {
  private score?: NeopolisScore;
  private context?: AudioContext;
  private stage = 0;
  private mode: NeopolisMusicMode = 'base';
  private paused = false;
  private dead = false;
  private requested = false;
  private spinningWanted = false;
  private epoch = 0;
  private accents: {cue:BattleCue;variant:number;audibleAt:number;visualAt:number;deltaMs:number;mode:string}[] = [];
  private cues: Partial<Record<BattleCue,number>> = {};
  private recent = new Map<BattleCue,number>();
  private off: () => void;
  private visibility = () => this.sync();
  private stateChange = () => this.sync();
  constructor(private host: HostAudio, private document: Document) {
    this.off = host.onPreferences(() => this.sync());
    document.addEventListener('visibilitychange',this.visibility);
    // The first deliberate interaction unlocks sound, without changing saved mute preferences.
    document.addEventListener('pointerdown',this.gesture,true);
    document.addEventListener('keydown',this.gesture,true);
    if (host.context?.state === 'running') void this.start();
  }
  private gesture = () => { void this.start(); };
  private enabled() { const p = this.host.getPreferences(); return !this.dead && !this.paused && !this.document.hidden && !p.muted && p.volume > 0 && this.context?.state === 'running'; }
  async start() {
    if (this.dead) return;
    this.requested = true;
    await this.host.unlock();
    if (this.dead) return;
    this.sync();
  }
  /** The base game stays quiet; each villain's battle has its own recorded theme. */
  private get track(): Track | undefined {
    return this.mode === 'battle' ? BOSS_TRACKS[this.stage] : this.mode === 'rescue' ? 'saved' : undefined;
  }
  private sync() {
    if (this.dead) return;
    const c = this.host.context, output = this.host.output;
    if (this.requested && c && output && c !== this.context) {
      this.stop(); this.score?.destroy(); this.context?.removeEventListener('statechange',this.stateChange);
      this.context = c; this.score = new NeopolisScore(c,output,this.document); this.score.setScene(this.stage); c.addEventListener('statechange',this.stateChange);
      void this.score.load();
    }
    if (!this.requested || !this.enabled()) { this.stop(); return; }
    this.score?.spinning(this.spinningWanted);
    this.score?.setMusic(this.track, true);
  }
  setScene(stage: number, mode: NeopolisMusicMode) {
    if (this.stage === stage && this.mode === mode) return;
    if (mode === 'base') this.score?.resetCampaign();
    this.stage = stage; this.mode = mode;
    this.score?.setScene(stage);
    this.score?.setMusic(this.track, this.enabled());
  }
  play(cue: BattleCue) {
    if (!this.enabled() || !this.score) return;
    const now = performance.now();
    if (now - (this.recent.get(cue) ?? -Infinity) < (cue==='stop' ? 40 : cue==='emblem' ? 100 : 120)) return;
    this.recent.set(cue,now); this.cues[cue]=(this.cues[cue] ?? 0)+1; this.score.cue(cue);
  }
  pause(value: boolean) { this.paused = value; this.sync(); }
  private outputClock() {
    const c=this.context,now=performance.now();
    if (!c) return {lead:0,mode:'silent',contextTime:0,performanceTime:now};
    const stamp=c.getOutputTimestamp?.();
    if (stamp?.contextTime && stamp.performanceTime) {
      const lead=stamp.performanceTime+(c.currentTime-stamp.contextTime)*1000-now;
      if (lead>=0 && lead<1000) return {lead,mode:'output-timestamp',contextTime:stamp.contextTime,performanceTime:stamp.performanceTime};
    }
    const lead=((c.baseLatency || 0)+(c.outputLatency || 0))*1000;
    return {lead,mode:'latency-estimate',contextTime:c.currentTime,performanceTime:now+lead};
  }
  get leadMs() { return this.enabled() ? this.outputClock().lead : 0; }
  schedule(cue: BattleCue, delayMs: number, variant=0): ScheduledAccent | undefined {
    if (!this.enabled() || !this.context || !this.score) return;
    const clock=this.outputClock(),target=performance.now()+delayMs;
    const at=Math.max(this.context.currentTime+.008,clock.contextTime+(target-clock.performanceTime)/1000);
    const audibleAt=clock.performanceTime+(at-clock.contextTime)*1000,epoch=this.epoch;
    const stop=this.score.schedule(cue,at,variant); let canceled=false;
    this.cues[cue]=(this.cues[cue] ?? 0)+1;
    return {cue,variant,at,audibleAt,mode:clock.mode,cancel:()=>{canceled=true;stop();},valid:()=>!canceled && epoch===this.epoch && this.enabled()};
  }
  markVisual(ticket: ScheduledAccent, visualAt: number) {
    if (!ticket.valid()) return;
    this.accents.push({cue:ticket.cue,variant:ticket.variant,audibleAt:ticket.audibleAt,visualAt,deltaMs:visualAt-ticket.audibleAt,mode:ticket.mode});
    if (this.accents.length>64) this.accents.shift();
  }
  spinning(value: boolean) { this.spinningWanted=value; this.score?.spinning(value && this.enabled()); }
  cancelEffects() { this.epoch++; this.spinningWanted=false; this.score?.cancelEffects(); }
  private stop() { this.epoch++; this.score?.cancel(); }
  getState() { return { playing:this.requested&&!!this.score&&this.enabled(), stage:this.stage, mode:this.mode, battle:this.mode!=='base', context:this.context?.state ?? 'locked', cues:{...this.cues}, spinning:this.spinningWanted&&this.enabled(),leadMs:this.leadMs,accents:this.accents.map(value=>({...value})), ...this.score?.getState() }; }
  destroy() {
    if (this.dead) return;
    this.dead=true; this.stop(); this.score?.destroy(); this.off();
    this.context?.removeEventListener('statechange',this.stateChange);
    this.document.removeEventListener('visibilitychange',this.visibility);
    this.document.removeEventListener('pointerdown',this.gesture,true); this.document.removeEventListener('keydown',this.gesture,true);
  }
}
