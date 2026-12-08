import type { GameHostV1 } from '../../src/modules/GameHostContract';

export type HwSfx = 'click' | 'open' | 'collect' | 'spin' | 'stop' | 'tease' | 'win' | 'big' | 'partial'
  | 'phone' | 'bag' | 'siren' | 'banked' | 'raid' | 'clean' | 'star';
/** Which theme the current screen asks for. */
export type HwMusic = 'base' | 'crew' | 'heist' | 'decision' | 'raid';
type Track = 'base-1' | 'base-2' | 'base-3' | 'base-4' | 'crew' | 'heist-1' | 'heist-2' | 'decision' | 'busted';
type Clip = 'click' | 'open' | 'collect' | 'spin' | 'tick' | 'stop' | 'bag-0' | 'bag-1' | 'bag-2' | 'bag-3'
  | 'banked' | 'raid' | 'star' | 'partial' | 'win' | 'big' | 'clean';
type Voice = { source: AudioScheduledSourceNode; gain: GainNode; nodes: AudioNode[] };
type Deck = { track: Track; element: HTMLAudioElement; node: MediaElementAudioSourceNode; gain: GainNode };

// Kevin MacLeod (incompetech.com), CC BY 4.0. Literal paths let the module build collect exactly these files.
const TRACKS: Record<Track, string> = {
  'base-1': '/assets/heatwave/audio/base-1.m4a',
  'base-2': '/assets/heatwave/audio/base-2.m4a',
  'base-3': '/assets/heatwave/audio/base-3.m4a',
  'base-4': '/assets/heatwave/audio/base-4.m4a',
  crew: '/assets/heatwave/audio/crew.m4a',
  'heist-1': '/assets/heatwave/audio/heist-1.m4a',
  'heist-2': '/assets/heatwave/audio/heist-2.m4a',
  decision: '/assets/heatwave/audio/decision.m4a',
  busted: '/assets/heatwave/audio/busted.m4a',
};
const CITY: Track[] = ['base-1', 'base-2', 'base-3', 'base-4'];
const HEISTS: Track[] = ['heist-1', 'heist-2'];
// Kenney CC0 Foley and jingles, mixed by scripts/export-heatwave-audio.mjs.
const CLIPS: Record<Clip, string> = {
  click: '/assets/heatwave/audio/click.m4a',
  open: '/assets/heatwave/audio/open.m4a',
  collect: '/assets/heatwave/audio/collect.m4a',
  spin: '/assets/heatwave/audio/spin.m4a',
  tick: '/assets/heatwave/audio/tick.m4a',
  stop: '/assets/heatwave/audio/stop.m4a',
  'bag-0': '/assets/heatwave/audio/bag-0.m4a',
  'bag-1': '/assets/heatwave/audio/bag-1.m4a',
  'bag-2': '/assets/heatwave/audio/bag-2.m4a',
  'bag-3': '/assets/heatwave/audio/bag-3.m4a',
  banked: '/assets/heatwave/audio/banked.m4a',
  raid: '/assets/heatwave/audio/raid.m4a',
  star: '/assets/heatwave/audio/star.m4a',
  partial: '/assets/heatwave/audio/partial.m4a',
  win: '/assets/heatwave/audio/win.m4a',
  big: '/assets/heatwave/audio/big.m4a',
  clean: '/assets/heatwave/audio/clean.m4a',
};
const MUSIC_LEVEL = .42, MUSIC_DUCKED = .12, FX_LEVEL = .7, VOICE_CAP = 32, FADE = .6;
// Five reels share one stop, each a little higher.
const STOP_RATES = [1, 1, 1.05, 1.1, 1.16, 1.22];
// Long moments hold the theme down for their whole length.
const DUCK: Partial<Record<HwSfx, number>> = { phone: 1.1, siren: .8, raid: 1.4, banked: .9, star: 1.3, win: 1, big: 1.8, clean: 2.4, partial: .5 };
const GAP: Partial<Record<HwSfx, number>> = { stop: 40, click: 60, bag: 90, tease: 300 };

/**
 * Recorded themes per screen and recorded heist effects on the shared host output. Every effect is tied to a
 * confirmed visual event by the caller. Mute, zero volume, pause, a hidden tab and close silence everything;
 * cancelled cues are never replayed, the theme only continues from where it stopped.
 */
export function createHeatwaveAudio(host: GameHostV1['gameAudio']) {
  let audible = false, disposed = false, paused = false;
  let context: BaseAudioContext | undefined, music: GainNode | undefined, effects: GainNode | undefined;
  let deck: Deck | undefined, scene: HwMusic | null = null, reel: Voice | undefined, spinWanted = false;
  let noise: AudioBuffer | undefined, reelBuffer: AudioBuffer | undefined, loadError = '';
  let city = Math.floor(Math.random() * CITY.length), heists = 0, loading: Promise<void> | undefined;
  const voices = new Set<Voice>(), retiring = new Map<Deck, ReturnType<typeof setTimeout>>();
  const buffers = new Map<Clip, AudioBuffer>(), played: Partial<Record<HwSfx, number>> = {}, recent = new Map<HwSfx, number>();
  const lifetime = new AbortController();

  const ready = () => audible && !disposed && !paused && !document.hidden && host.context?.state === 'running' && !!host.output;

  /** Builds the mix on the host's current context; a replaced context gets a fresh graph. */
  function graph() {
    const c = host.context, output = host.output;
    if (!c || !output) return false;
    if (c === context && music && effects) return true;
    teardown();
    context = c;
    music = c.createGain(); music.gain.value = MUSIC_LEVEL; music.connect(output);
    effects = c.createGain(); effects.gain.value = FX_LEVEL; effects.connect(output);
    let seed = 90210;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 * 2 - 1; };
    noise = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const data = noise.getChannelData(0); for (let i = 0; i < data.length; i++) data[i] = random();
    c.addEventListener('statechange', sync);
    void load();
    return true;
  }
  function teardown() {
    cancelEffects();
    if (deck) release(deck);
    deck = undefined;
    for (const old of [...retiring.keys()]) release(old);
    context?.removeEventListener('statechange', sync);
    music?.disconnect(); effects?.disconnect();
    context = music = effects = undefined; buffers.clear(); reelBuffer = undefined; loading = undefined;
  }

  /** Decodes the short effects once per context. The themes stream through media elements. */
  function load(): Promise<void> {
    const c = context;
    if (!c || buffers.size === Object.keys(CLIPS).length) return Promise.resolve();
    if (loading) return loading;
    const job: Promise<void> = Promise.all((Object.entries(CLIPS) as [Clip, string][]).map(async ([id, url]) => {
      const response = await fetch(url, { signal: lifetime.signal });
      if (!response.ok) throw Error('HEATWAVE sound unavailable: ' + id);
      const buffer = await c.decodeAudioData(await response.arrayBuffer());
      if (c === context && !lifetime.signal.aborted) buffers.set(id, buffer);
    })).then(() => {
      loadError = '';
      if (c !== context) return;
      reelBuffer = buildReel(c);
      // A reel loop that started on plain noise switches to the recorded ticks.
      if (reel && spinWanted) { fade(reel); reel = undefined; spinning(true); }
    }).catch(error => {
      if (!lifetime.signal.aborted) loadError = error instanceof Error ? error.message : 'HEATWAVE sounds unavailable';
    }).finally(() => { if (loading === job) loading = undefined; });
    loading = job;
    return job;
  }
  /** About one second of reel ticks, uneven like a real strip, looped while the reels run. */
  function buildReel(c: BaseAudioContext) {
    const tick = buffers.get('tick'); if (!tick) return undefined;
    const length = Math.round(c.sampleRate * .96), buffer = c.createBuffer(1, length, c.sampleRate), out = buffer.getChannelData(0);
    const source = tick.getChannelData(0);
    for (let n = 0; n < 12; n++) {
      const start = Math.round(n * .08 * c.sampleRate), level = n % 3 === 0 ? .9 : .55;
      for (let i = 0; i < source.length && start + i < length; i++) out[start + i] += source[i] * level;
    }
    return buffer;
  }

  function voice(source: AudioScheduledSourceNode, nodes: AudioNode[], gain: GainNode, at: number, duration?: number) {
    if (voices.size >= VOICE_CAP) { source.disconnect(); for (const node of nodes) node.disconnect(); return; }
    const item = { source, nodes, gain }; voices.add(item);
    source.onended = () => { voices.delete(item); if (reel === item) reel = undefined; source.disconnect(); for (const node of nodes) node.disconnect(); };
    source.start(at); if (duration !== undefined) source.stop(at + duration + .03);
    return item;
  }
  function clip(id: Clip, at: number, rate = 1) {
    const buffer = buffers.get(id), c = context;
    if (!buffer || !c || !effects) return false;
    const source = c.createBufferSource(), gain = c.createGain();
    source.buffer = buffer; source.playbackRate.value = rate;
    source.connect(gain); gain.connect(effects);
    voice(source, [gain], gain, at, buffer.duration / rate);
    return true;
  }
  function tone(at: number, freq: number, length: number, level: number, type: OscillatorType = 'triangle', glide?: number) {
    const c = context; if (!c || !effects) return;
    const osc = c.createOscillator(), gain = c.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, at);
    if (glide) osc.frequency.exponentialRampToValueAtTime(glide, at + length);
    gain.gain.setValueAtTime(.0001, at);
    gain.gain.exponentialRampToValueAtTime(level, at + .012);
    gain.gain.exponentialRampToValueAtTime(.0001, at + length);
    osc.connect(gain); gain.connect(effects);
    voice(osc, [gain], gain, at, length);
  }
  function air(at: number, length: number, level: number, from: number, to: number) {
    const c = context; if (!c || !effects || !noise) return;
    const source = c.createBufferSource(), filter = c.createBiquadFilter(), gain = c.createGain();
    source.buffer = noise; source.loop = true;
    filter.type = 'bandpass'; filter.Q.value = 1.2;
    filter.frequency.setValueAtTime(from, at); filter.frequency.exponentialRampToValueAtTime(to, at + length);
    gain.gain.setValueAtTime(.0001, at); gain.gain.exponentialRampToValueAtTime(level, at + length * .85);
    gain.gain.exponentialRampToValueAtTime(.0001, at + length);
    source.connect(filter); filter.connect(gain); gain.connect(effects);
    voice(source, [filter, gain], gain, at, length);
  }
  function duck(at: number, length: number) {
    if (!music) return;
    music.gain.cancelScheduledValues(at); music.gain.setTargetAtTime(MUSIC_DUCKED, at, .03);
    music.gain.setTargetAtTime(MUSIC_LEVEL, at + length, .35);
  }

  function play(sfx: HwSfx, variant = 0) {
    if (!ready() || !graph()) return;
    const now = performance.now();
    if (now - (recent.get(sfx) ?? -Infinity) < (GAP[sfx] ?? 100)) return;
    recent.set(sfx, now); played[sfx] = (played[sfx] ?? 0) + 1;
    const at = context!.currentTime + .005, hold = DUCK[sfx];
    if (hold) duck(at, hold);
    switch (sfx) {
      case 'stop': if (!clip('stop', at, STOP_RATES[variant] ?? 1)) tone(at, 150 - variant * 8, .09, .12, 'sine'); return;
      case 'bag': if (!clip(`bag-${variant % 4}` as Clip, at)) tone(at, 1568 + variant * 60, .16, .06); return;
      // A rising whoosh while a reel holds back over two phones; each held reel climbs higher.
      case 'tease': {
        const lift = 2 ** (variant / 12);
        air(at, .6, .09, 500 * lift, 2600 * lift); tone(at, 196 * lift, .6, .035, 'sawtooth', 392 * lift); return;
      }
      // An old desk phone: two short trills.
      case 'phone':
        for (const start of [0, .42]) for (let i = 0; i < 8; i++) { tone(at + start + i * .04, 1180, .035, .045, 'square'); tone(at + start + i * .04 + .02, 1480, .03, .03, 'square'); }
        return;
      // A two-tone police wail.
      case 'siren': [0, .64].forEach(d => { tone(at + d, 620, .32, .05, 'sawtooth', 960); tone(at + d + .32, 960, .3, .04, 'sawtooth', 620); }); return;
      default: if (!clip(sfx as Clip, at)) tone(at, 660, .2, .05); return;
    }
  }

  // ---------- reels ----------

  /** A tick loop while the reels run; it stops with the last reel or any cancel. */
  function spinning(value: boolean) {
    spinWanted = value;
    if (!value || !ready() || !graph()) { if (reel) fade(reel); reel = undefined; return; }
    if (reel || !context || !effects) return;
    const c = context, at = c.currentTime;
    const source = c.createBufferSource(), filter = c.createBiquadFilter(), gain = c.createGain();
    if (reelBuffer) { source.buffer = reelBuffer; filter.type = 'highpass'; filter.frequency.value = 300; }
    else if (noise) { source.buffer = noise; filter.type = 'lowpass'; filter.frequency.value = 420; }
    else return;
    source.loop = true;
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(reelBuffer ? .45 : .03, at + .12);
    source.connect(filter); filter.connect(gain); gain.connect(effects);
    reel = voice(source, [filter, gain], gain, at);
  }

  // ---------- music ----------

  function trackFor(value: HwMusic | null): Track | undefined {
    if (value === 'base') return CITY[city];
    if (value === 'heist') return HEISTS[heists % HEISTS.length];
    if (value === 'raid') return 'busted';
    return value ?? undefined;
  }
  /** Each screen has its theme. Returning to the city or starting another heist moves to the next theme. */
  function setMusic(value: HwMusic) {
    if (value === scene) return;
    if (value === 'base' && scene !== null) city = (city + 1) % CITY.length;
    if (value === 'heist' && scene !== null) heists++;
    scene = value;
    sync();
  }
  function stream(track: Track | undefined) {
    if (deck && deck.track !== track) { retire(deck); deck = undefined; }
    const c = context;
    if (!track || !c || !music || !('createMediaElementSource' in c)) return;
    if (!deck) {
      const element = document.createElement('audio');
      element.preload = 'auto'; element.src = TRACKS[track];
      // City themes follow one another; the heist themes loop under their screens.
      element.loop = !CITY.includes(track);
      element.addEventListener('ended', () => {
        if (deck?.element !== element || scene !== 'base') return;
        city = (city + 1) % CITY.length; sync();
      });
      const node = (c as AudioContext).createMediaElementSource(element), gain = c.createGain();
      gain.gain.value = 0; node.connect(gain); gain.connect(music);
      deck = { track, element, node, gain };
    }
    deck.gain.gain.cancelScheduledValues(c.currentTime); deck.gain.gain.setTargetAtTime(1, c.currentTime, FADE / 3);
    if (deck.element.paused) void deck.element.play().catch(() => { /* The next gesture retries. */ });
  }
  function retire(old: Deck) {
    const c = context; if (!c) { release(old); return; }
    old.gain.gain.cancelScheduledValues(c.currentTime); old.gain.gain.setTargetAtTime(0, c.currentTime, FADE / 3);
    retiring.set(old, setTimeout(() => release(old), FADE * 2500));
  }
  function release(old: Deck) {
    const timer = retiring.get(old); if (timer) clearTimeout(timer); retiring.delete(old);
    old.element.pause(); old.element.removeAttribute('src'); old.element.load();
    old.node.disconnect(); old.gain.disconnect();
  }

  // ---------- state ----------

  function fade(item: Voice) {
    const c = context; if (!c) return;
    item.gain.gain.cancelScheduledValues(c.currentTime); item.gain.gain.setTargetAtTime(0, c.currentTime, .008);
    try { item.source.stop(c.currentTime + .04); } catch { /* already stopped */ }
  }
  function cancelEffects() { for (const item of voices) fade(item); reel = undefined; }
  /** Silences everything now. Cancelled effects are gone; the theme keeps its position. */
  function cancel() {
    cancelEffects();
    if (deck && !deck.element.paused) deck.element.pause();
    for (const old of [...retiring.keys()]) release(old);
    if (music && context) { music.gain.cancelScheduledValues(context.currentTime); music.gain.setValueAtTime(MUSIC_LEVEL, context.currentTime); }
  }
  function sync() {
    if (disposed) return;
    if (!ready()) { cancel(); return; }
    if (!graph()) return;
    stream(trackFor(scene));
    if (spinWanted && !reel) spinning(true);
  }
  const unsubscribe = host.onPreferences(({ muted, volume }) => { audible = !muted && volume > 0; sync(); });
  // The first deliberate interaction after the host unlocks sound starts the theme.
  const gesture = () => { if (audible && !disposed) void host.unlock().then(sync); };
  document.addEventListener('pointerdown', gesture, true);
  document.addEventListener('keydown', gesture, true);
  document.addEventListener('visibilitychange', sync);

  return {
    play,
    cancel,
    spinning,
    setMusic,
    /** Pause from the host: everything stops and nothing is replayed on resume. */
    pause(value: boolean) { paused = value; sync(); },
    unlock() { if (audible && !disposed) void host.unlock().then(sync); },
    muted: () => host.getPreferences().muted,
    subscribeMute: (change: () => void) => host.onPreferences(change),
    setMuted(muted: boolean) { host.setMuted(muted); if (!muted && !disposed) void host.unlock().then(sync); },
    getState: () => ({
      ready: ready(), scene, track: deck?.track ?? null, playing: !!deck && !deck.element.paused,
      time: deck?.element.currentTime ?? 0, voices: voices.size, reel: !!reel, retiring: retiring.size,
      clips: buffers.size, loadError, played: { ...played },
    }),
    destroy() {
      if (disposed) return;
      cancel(); disposed = true; lifetime.abort(); teardown(); unsubscribe();
      document.removeEventListener('pointerdown', gesture, true);
      document.removeEventListener('keydown', gesture, true);
      document.removeEventListener('visibilitychange', sync);
    },
  };
}
export type HeatwaveAudio = ReturnType<typeof createHeatwaveAudio>;
