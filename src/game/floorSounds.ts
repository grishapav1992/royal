import { gameAudio } from './GameAudio';
import { REPERTOIRE, gramophoneRecordAt } from './pianistRepertoire';

let noise: AudioBuffer | undefined;
/** One second of white noise, shared by the claps and the record crackle. */
function noiseBuffer(c: AudioContext) {
  if (noise && noise.sampleRate === c.sampleRate) return noise;
  noise = c.createBuffer(1, c.sampleRate, c.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return noise;
}
const room = () => { const c = gameAudio.context, out = gameAudio.roomOutput; return c && out && c.state === 'running' ? { c, out } : undefined; };
const level = (volume: number) => Math.max(0, Math.min(1, volume));

/** Applause after a piece: short filtered noise bursts, more of them for more listeners. */
export function playApplause(volume: number, clappers: number) {
  const audio = room(), gain = level(volume);
  if (!audio || gain <= 0) return 0;
  const { c, out } = audio, buffer = noiseBuffer(c), claps = Math.min(60, 10 + clappers * 9);
  for (let i = 0; i < claps; i++) {
    const at = c.currentTime + .05 + Math.random() * 1.9 * (i / claps * .6 + .4);
    const source = c.createBufferSource(), filter = c.createBiquadFilter(), env = c.createGain();
    source.buffer = buffer;
    filter.type = 'bandpass'; filter.frequency.value = 900 + Math.random() * 1400; filter.Q.value = 1.4;
    env.gain.setValueAtTime(0, at); env.gain.linearRampToValueAtTime(.16 * gain, at + .002); env.gain.setTargetAtTime(0, at + .002, .018);
    source.connect(filter); filter.connect(env); env.connect(out);
    source.start(at, Math.random() * .9, .12);
    source.onended = () => { source.disconnect(); filter.disconnect(); env.disconnect(); };
  }
  return claps;
}

/** A coin landing in a felt hat: two small metallic pings. */
export function playCoin(volume: number) {
  const audio = room(), gain = level(volume);
  if (!audio || gain <= 0) return false;
  const { c, out } = audio;
  for (const [delay, frequency] of [[0, 2093], [0, 2794], [.09, 2637]] as const) {
    const at = c.currentTime + delay, osc = c.createOscillator(), env = c.createGain();
    osc.frequency.value = frequency;
    env.gain.setValueAtTime(0, at); env.gain.linearRampToValueAtTime(.05 * gain, at + .003); env.gain.setTargetAtTime(0, at + .003, .07);
    osc.connect(env); env.connect(out); osc.start(at); osc.stop(at + .5);
    osc.onended = () => { osc.disconnect(); env.disconnect(); };
  }
  return true;
}

const LOOKAHEAD_MS = 400;
/** A thin, boxy horn: few overtones, a narrow band and a crackle under the music. */
const HARMONICS = [0, 1, .55, .3, .12, .05];

/** The salon gramophone plays a record while the pianist rests; same clock, so the hall hears it together. */
export class GramophoneMusic {
  private gain?: GainNode;
  private band?: BiquadFilterNode;
  private crackle?: AudioBufferSourceNode;
  private wave?: PeriodicWave;
  private scheduledUntil = 0;
  private current = -1;
  played = 0;
  constructor(readonly period: number) {}
  update(wallNow: number, playing: boolean, volume: number) {
    const due = playing ? gramophoneRecordAt(wallNow, this.period) : null;
    this.current = due ? due.piece : -1;
    const audio = room();
    if (!audio) { this.scheduledUntil = 0; return; }
    const { c, out } = audio;
    if (!this.gain) {
      this.gain = c.createGain(); this.gain.gain.value = 0;
      this.band = c.createBiquadFilter(); this.band.type = 'bandpass'; this.band.frequency.value = 1100; this.band.Q.value = .55;
      this.band.connect(this.gain); this.gain.connect(out);
    }
    const target = due ? level(volume) * .13 : 0;
    this.gain.gain.setTargetAtTime(target, c.currentTime, target ? .4 : .08);
    this.setCrackle(c, target > 0);
    if (!due || target <= 0) { this.scheduledUntil = 0; return; }
    const from = Math.max(this.scheduledUntil, wallNow), until = wallNow + LOOKAHEAD_MS;
    if (from >= until) return;
    const piece = REPERTOIRE[due.piece]!, beat = 60000 / piece.bpm;
    for (const event of piece.events) {
      const at = due.start + event.at * beat;
      if (at < from) continue;
      if (at >= until || at >= due.end) break;
      const when = c.currentTime + (at - wallNow) / 1000, seconds = event.beats * beat / 1000;
      const peak = (event.voice === 0 ? .5 : .3) / Math.sqrt(event.pitches.length);
      for (const pitch of event.pitches) this.pluck(c, pitch, when, seconds, peak);
    }
    this.scheduledUntil = until;
  }
  private setCrackle(c: AudioContext, on: boolean) {
    if (on && !this.crackle) {
      const source = this.crackle = c.createBufferSource(), filter = c.createBiquadFilter(), env = c.createGain();
      source.buffer = noiseBuffer(c); source.loop = true; source.playbackRate.value = .37;
      filter.type = 'highpass'; filter.frequency.value = 2600;
      env.gain.value = .05;
      source.connect(filter); filter.connect(env); env.connect(this.gain!);
      source.start();
      source.onended = () => { source.disconnect(); filter.disconnect(); env.disconnect(); };
    } else if (!on && this.crackle) { this.crackle.stop(c.currentTime + .3); this.crackle = undefined; }
  }
  private pluck(c: AudioContext, pitch: number, when: number, seconds: number, peak: number) {
    this.wave ??= c.createPeriodicWave(new Float32Array(HARMONICS.length), new Float32Array(HARMONICS));
    const start = Math.max(c.currentTime, when), end = start + Math.max(.1, seconds);
    const osc = c.createOscillator(), env = c.createGain();
    osc.setPeriodicWave(this.wave); osc.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
    env.gain.setValueAtTime(0, start); env.gain.linearRampToValueAtTime(peak, start + .01);
    env.gain.setTargetAtTime(0, start + .01, .7); env.gain.setTargetAtTime(0, end, .08);
    osc.connect(env); env.connect(this.band!); osc.start(start); osc.stop(end + .4); this.played++;
    osc.onended = () => { osc.disconnect(); env.disconnect(); };
  }
  silence() {
    const c = gameAudio.context;
    if (c && this.gain) { this.gain.gain.setTargetAtTime(0, c.currentTime, .05); this.setCrackle(c, false); }
    this.scheduledUntil = 0; this.current = -1;
  }
  get piece() { return REPERTOIRE[this.current]?.id ?? ''; }
}

/** A filtered noise swell: the shared voice of snoring, retching and the cistern. */
function swell(volume: number, parts: { delay: number; rise: number; hold: number; fall: number; type: BiquadFilterType; from: number; to: number; q: number; peak: number }[]) {
  const audio = room(), gain = level(volume);
  if (!audio || gain <= 0) return false;
  const { c, out } = audio, buffer = noiseBuffer(c);
  for (const part of parts) {
    const at = c.currentTime + part.delay, length = part.rise + part.hold + part.fall;
    const source = c.createBufferSource(), filter = c.createBiquadFilter(), env = c.createGain();
    source.buffer = buffer; source.loop = true;
    filter.type = part.type; filter.Q.value = part.q;
    filter.frequency.setValueAtTime(part.from, at); filter.frequency.exponentialRampToValueAtTime(part.to, at + length);
    env.gain.setValueAtTime(0, at); env.gain.linearRampToValueAtTime(part.peak * gain, at + part.rise);
    env.gain.setValueAtTime(part.peak * gain, at + part.rise + part.hold); env.gain.linearRampToValueAtTime(0, at + length);
    source.connect(filter); filter.connect(env); env.connect(out);
    source.start(at, Math.random() * .5); source.stop(at + length + .05);
    source.onended = () => { source.disconnect(); filter.disconnect(); env.disconnect(); };
  }
  return true;
}
/** One snore: a slow rasping breath in, a softer breath out. */
export function playSnore(volume: number) {
  return swell(volume, [
    { delay: 0, rise: .7, hold: .25, fall: .35, type: 'bandpass', from: 170, to: 260, q: 7, peak: .16 },
    { delay: 1.5, rise: .25, hold: .2, fall: .7, type: 'lowpass', from: 700, to: 300, q: .7, peak: .05 },
  ]);
}
/** Being sick: two heaves and a splash, kept low and short. */
export function playRetch(volume: number) {
  return swell(volume, [
    { delay: 0, rise: .12, hold: .25, fall: .2, type: 'bandpass', from: 260, to: 140, q: 5, peak: .14 },
    { delay: .9, rise: .1, hold: .35, fall: .25, type: 'bandpass', from: 300, to: 120, q: 4, peak: .17 },
    { delay: 1.35, rise: .03, hold: .1, fall: .5, type: 'highpass', from: 1800, to: 900, q: .6, peak: .07 },
  ]);
}
/** The cistern upstairs, heard as he comes back down. */
export function playFlush(volume: number) {
  return swell(volume, [{ delay: 0, rise: .3, hold: .9, fall: 1.6, type: 'bandpass', from: 1500, to: 500, q: .9, peak: .07 }]);
}
/** A small hiccup. */
export function playHiccup(volume: number) {
  return swell(volume, [{ delay: 0, rise: .015, hold: .03, fall: .09, type: 'bandpass', from: 700, to: 420, q: 3, peak: .12 }]);
}
