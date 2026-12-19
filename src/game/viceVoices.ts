import { gameAudio } from './GameAudio';
import type { Vice, ViceAction } from './viceDealers';

/**
 * Short synthesised character sounds for the painted dealers. They use the shared host audio output and
 * preferences, start only when a confirmed reaction begins, never queue for later and stop on `stopAll`.
 */
const live = new Set<AudioScheduledSourceNode>();
const LEVEL = .2;

function ready(): { ctx: AudioContext; out: GainNode } | undefined {
  const ctx = gameAudio.context, out = gameAudio.output, prefs = gameAudio.getPreferences();
  if (!ctx || !out || prefs.muted || prefs.volume <= 0 || document.hidden || ctx.state !== 'running') return undefined;
  return { ctx, out };
}
function envelope(ctx: AudioContext, out: AudioNode, at: number, attack: number, hold: number, release: number, peak = LEVEL) {
  const gain = ctx.createGain(); gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(peak, at + attack);
  gain.gain.setValueAtTime(peak, at + attack + hold); gain.gain.exponentialRampToValueAtTime(.0001, at + attack + hold + release); gain.connect(out); return gain;
}
/** A pitched tone gliding between frequencies, with optional vibrato, through a soft low-pass. */
function tone(ctx: AudioContext, out: AudioNode, o: { at?: number; type?: OscillatorType; from: number; to: number; length: number; vibrato?: number; cutoff?: number; peak?: number; attack?: number }) {
  const at = ctx.currentTime + (o.at ?? 0), osc = ctx.createOscillator(), filter = ctx.createBiquadFilter();
  osc.type = o.type ?? 'triangle'; osc.frequency.setValueAtTime(o.from, at); osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.to), at + o.length);
  if (o.vibrato) { const lfo = ctx.createOscillator(), depth = ctx.createGain(); lfo.frequency.value = 6.5; depth.gain.value = o.vibrato; lfo.connect(depth).connect(osc.frequency); lfo.start(at); lfo.stop(at + o.length + .1); live.add(lfo); lfo.onended = () => live.delete(lfo); }
  filter.type = 'lowpass'; filter.frequency.value = o.cutoff ?? 2400;
  const attack = o.attack ?? .02; osc.connect(filter).connect(envelope(ctx, out, at, attack, Math.max(0, o.length - attack - .08), .12, o.peak));
  live.add(osc); osc.onended = () => live.delete(osc); osc.start(at); osc.stop(at + o.length + .2);
}
/** A burst of filtered noise: chomps, hisses, sighs and snores. */
function noise(ctx: AudioContext, out: AudioNode, o: { at?: number; length: number; type: BiquadFilterType; freq: number; q?: number; peak?: number; attack?: number; sweepTo?: number }) {
  const at = ctx.currentTime + (o.at ?? 0), length = Math.ceil(ctx.sampleRate * (o.length + .2)), buffer = ctx.createBuffer(1, length, ctx.sampleRate), data = buffer.getChannelData(0);
  for (let n = 0; n < length; n++) data[n] = Math.random() * 2 - 1;
  const source = ctx.createBufferSource(), filter = ctx.createBiquadFilter(); source.buffer = buffer;
  filter.type = o.type; filter.frequency.setValueAtTime(o.freq, at); if (o.sweepTo) filter.frequency.exponentialRampToValueAtTime(o.sweepTo, at + o.length); filter.Q.value = o.q ?? 1;
  const attack = o.attack ?? .01; source.connect(filter).connect(envelope(ctx, out, at, attack, Math.max(0, o.length - attack - .05), .08, o.peak ?? LEVEL * .8));
  live.add(source); source.onended = () => live.delete(source); source.start(at); source.stop(at + o.length + .2);
}

const VOICES: Record<Vice, Partial<Record<ViceAction, (ctx: AudioContext, out: AudioNode) => void>>> = {
  gluttony: {
    deal: (c, o) => { noise(c, o, { length: .06, type: 'lowpass', freq: 900 }); noise(c, o, { at: .14, length: .06, type: 'lowpass', freq: 800 }); },
    win: (c, o) => tone(c, o, { from: 420, to: 210, length: .7, vibrato: 12, cutoff: 1400 }),
    bigwin: (c, o) => { tone(c, o, { from: 520, to: 160, length: 1.2, vibrato: 18, cutoff: 1500 }); noise(c, o, { at: 1.15, length: .08, type: 'lowpass', freq: 500 }); },
    lose: (c, o) => tone(c, o, { type: 'sawtooth', from: 95, to: 70, length: .38, vibrato: 14, cutoff: 600, peak: LEVEL * .9 }),
    push: (c, o) => { tone(c, o, { from: 260, to: 250, length: .18, cutoff: 1200 }); tone(c, o, { at: .22, from: 230, to: 200, length: .22, cutoff: 1200 }); },
  },
  lust: {
    deal: (c, o) => tone(c, o, { type: 'sine', from: 900, to: 1700, length: .07, peak: LEVEL * .7, attack: .005 }),
    win: (c, o) => tone(c, o, { type: 'sine', from: 330, to: 540, length: .6, vibrato: 10, cutoff: 1800 }),
    bigwin: (c, o) => [784, 988, 1175, 1568].forEach((f, n) => tone(c, o, { type: 'sine', at: n * .09, from: f, to: f, length: .35, peak: LEVEL * .55 })),
    lose: (c, o) => [760, 880, 800, 920].forEach((f, n) => tone(c, o, { type: 'sine', at: n * .08, from: f, to: f * .94, length: .06, peak: LEVEL * .5, attack: .005 })),
    push: (c, o) => noise(c, o, { length: .55, type: 'bandpass', freq: 1400, sweepTo: 500, q: 1.4, peak: LEVEL * .5, attack: .15 }),
  },
  sloth: {
    deal: (c, o) => noise(c, o, { length: .35, type: 'bandpass', freq: 600, sweepTo: 1600, q: .8, peak: LEVEL * .45, attack: .1 }),
    win: (c, o) => tone(c, o, { from: 240, to: 520, length: .2, cutoff: 1600, attack: .005 }),
    bigwin: (c, o) => { tone(c, o, { type: 'square', from: 660, to: 660, length: .12, cutoff: 1800, peak: LEVEL * .5 }); tone(c, o, { type: 'square', at: .18, from: 880, to: 880, length: .12, cutoff: 1800, peak: LEVEL * .5 }); },
    lose: (c, o) => { tone(c, o, { from: 310, to: 170, length: .85, cutoff: 900, attack: .12 }); noise(c, o, { length: .8, type: 'lowpass', freq: 700, peak: LEVEL * .25, attack: .2 }); },
    push: (c, o) => [0, .55].forEach(at => noise(c, o, { at, length: .38, type: 'lowpass', freq: 260, q: 4, peak: LEVEL * .6, attack: .14 })),
  },
  wrath: {
    deal: (c, o) => { tone(c, o, { type: 'sine', from: 130, to: 48, length: .16, peak: LEVEL * 1.2, attack: .003 }); noise(c, o, { length: .03, type: 'highpass', freq: 2500, peak: LEVEL * .4 }); },
    win: (c, o) => { tone(c, o, { type: 'sawtooth', from: 85, to: 70, length: .6, vibrato: 18, cutoff: 520 }); noise(c, o, { at: .1, length: .5, type: 'highpass', freq: 3500, peak: LEVEL * .35, attack: .08 }); },
    bigwin: (c, o) => { tone(c, o, { type: 'sawtooth', from: 95, to: 62, length: 1, vibrato: 24, cutoff: 600, peak: LEVEL * 1.1 }); noise(c, o, { at: .15, length: .9, type: 'highpass', freq: 3200, peak: LEVEL * .45, attack: .1 }); tone(c, o, { type: 'sine', at: 1, from: 120, to: 45, length: .16, peak: LEVEL * 1.2, attack: .003 }); },
    lose: (c, o) => [0, .16].forEach(at => tone(c, o, { at, type: 'triangle', from: 170, to: 150, length: .1, cutoff: 900, attack: .005 })),
    push: (c, o) => tone(c, o, { type: 'sine', from: 150, to: 140, length: .45, vibrato: 4, cutoff: 700, attack: .06 }),
  },
};

/** Plays the character sound for a confirmed reaction now, or nothing when sound is off or the tab is hidden. */
export function playViceVoice(vice: Vice, action: ViceAction): boolean {
  const voice = VOICES[vice][action], audio = voice && ready(); if (!voice || !audio) return false;
  voice(audio.ctx, audio.out); return true;
}
/** Stops every character sound that is still playing. */
export function stopViceVoices() { for (const node of [...live]) { try { node.stop(); } catch { /* already stopped */ } } live.clear(); }
