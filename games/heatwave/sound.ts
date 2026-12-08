import type { GameHostV1 } from '../../src/modules/GameHostContract';

export type HwSfx = 'click' | 'spin' | 'stop' | 'win' | 'big' | 'partial' | 'phone' | 'bag' | 'siren' | 'banked' | 'raid' | 'clean' | 'star';

/**
 * Small synthesized cues on the shared host output. Every cue is tied to a confirmed visual event by the caller.
 * Mute, zero volume, pause and close cancel pending cues; nothing is replayed after resume.
 */
export function createHeatwaveAudio(host: GameHostV1['gameAudio']) {
  let audible = false, disposed = false;
  const voices = new Set<AudioScheduledSourceNode>();
  const unsubscribe = host.onPreferences(({ muted, volume }) => { audible = !muted && volume > 0; if (!audible) cancel(); });

  function cancel() {
    for (const voice of voices) { try { voice.stop(); } catch { /* already stopped */ } }
    voices.clear();
  }
  const ready = () => audible && !disposed && !document.hidden && host.context?.state === 'running' && !!host.output;

  function tone(c: AudioContext, out: AudioNode, at: number, freq: number, length: number, level: number, type: OscillatorType = 'triangle', glide?: number) {
    const osc = c.createOscillator(), gain = c.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, at);
    if (glide) osc.frequency.exponentialRampToValueAtTime(glide, at + length);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(level, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(gain); gain.connect(out);
    osc.start(at); osc.stop(at + length + 0.02);
    voices.add(osc);
    osc.onended = () => { voices.delete(osc); osc.disconnect(); gain.disconnect(); };
  }
  function noise(c: AudioContext, out: AudioNode, at: number, length: number, level: number, freq: number) {
    const buffer = c.createBuffer(1, Math.ceil(c.sampleRate * length), c.sampleRate), data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const source = c.createBufferSource(), filter = c.createBiquadFilter(), gain = c.createGain();
    source.buffer = buffer; filter.type = 'bandpass'; filter.frequency.value = freq; filter.Q.value = 0.8;
    gain.gain.setValueAtTime(level, at); gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    source.connect(filter); filter.connect(gain); gain.connect(out);
    source.start(at); source.stop(at + length + 0.02);
    voices.add(source);
    source.onended = () => { voices.delete(source); source.disconnect(); filter.disconnect(); gain.disconnect(); };
  }

  function play(sfx: HwSfx, variant = 0) {
    if (!ready() || voices.size > 24) return;
    const c = host.context!, out = host.output!, at = c.currentTime + 0.005;
    const arp = (notes: number[], step: number, level: number, type: OscillatorType = 'triangle') =>
      notes.forEach((n, i) => tone(c, out, at + i * step, 440 * 2 ** (n / 12), 0.28, level, type));
    switch (sfx) {
      case 'click': tone(c, out, at, 880, 0.05, 0.05, 'square'); break;
      case 'spin': noise(c, out, at, 0.35, 0.08, 1800); tone(c, out, at, 180, 0.3, 0.04, 'sawtooth', 320); break;
      case 'stop': tone(c, out, at, 150 - variant * 8, 0.09, 0.12, 'sine'); noise(c, out, at, 0.05, 0.05, 900); break;
      case 'partial': arp([0, 3], 0.08, 0.05); break;
      case 'win': arp([0, 4, 7], 0.07, 0.07); break;
      case 'big': arp([0, 4, 7, 12, 16, 19], 0.08, 0.08, 'square'); break;
      case 'phone': [0, 0.16, 0.5, 0.66].forEach(d => tone(c, out, at + d, 1320, 0.11, 0.06, 'square')); break;
      case 'bag': tone(c, out, at, 1568 + variant * 60, 0.16, 0.06); tone(c, out, at + 0.04, 2093, 0.12, 0.04); break;
      case 'star': tone(c, out, at, 660, 0.4, 0.06, 'sawtooth', 990); break;
      case 'siren': [0, 0.3].forEach(d => { tone(c, out, at + d, 700, 0.3, 0.05, 'sawtooth', 980); }); break;
      case 'banked': arp([-5, 0, 4, 7], 0.06, 0.07); break;
      case 'raid': tone(c, out, at, 220, 0.7, 0.09, 'sawtooth', 110); noise(c, out, at, 0.5, 0.06, 400); break;
      case 'clean': arp([0, 4, 7, 11, 14, 19, 24], 0.07, 0.08, 'square'); break;
    }
  }

  return {
    play,
    cancel,
    unlock() { if (audible && !disposed) void host.unlock(); },
    muted: () => host.getPreferences().muted,
    subscribeMute: (change: () => void) => host.onPreferences(change),
    setMuted(muted: boolean) { host.setMuted(muted); if (!muted && !disposed) void host.unlock(); },
    destroy() { disposed = true; cancel(); unsubscribe(); },
  };
}
export type HeatwaveAudio = ReturnType<typeof createHeatwaveAudio>;
