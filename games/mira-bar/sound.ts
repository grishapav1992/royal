// «Бар Миры»: short synthesized cues on the shared host output.
import type { GameHostV1 } from '../../src/modules/GameHostContract';

export type MbSfx = 'click' | 'spin' | 'stop' | 'shake' | 'reveal' | 'ways' | 'bell' | 'order' | 'stage' | 'end' | 'win' | 'big' | 'partial';

/**
 * Small synthesized cues on the shared host output. Every cue is tied to a confirmed visual event by the caller.
 * Mute, zero volume, pause and close cancel pending cues; nothing is replayed after resume.
 */
export function createMiraBarAudio(host: GameHostV1['gameAudio']) {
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

  function play(sfx: MbSfx, variant = 0) {
    if (!ready() || voices.size > 24) return;
    const c = host.context!, out = host.output!, at = c.currentTime + 0.005;
    const arp = (notes: number[], step: number, level: number, type: OscillatorType = 'triangle') =>
      notes.forEach((n, i) => tone(c, out, at + i * step, 440 * 2 ** (n / 12), 0.28, level, type));
    switch (sfx) {
      case 'click': tone(c, out, at, 880, 0.05, 0.05, 'square'); break;
      case 'spin': noise(c, out, at, 0.3, 0.06, 2400); break;
      case 'stop': tone(c, out, at, 170 - variant * 8, 0.08, 0.1, 'sine'); noise(c, out, at, 0.04, 0.04, 1200); break;
      // Ice in a shaker: short bright noise bursts.
      case 'shake': [0, 0.11, 0.22, 0.33, 0.44].forEach(d => noise(c, out, at + d, 0.07, 0.05, 3600)); break;
      case 'reveal': tone(c, out, at, 1046, 0.22, 0.05, 'sine', 1568); break;
      case 'ways': arp([0, 7], 0.06, 0.04, 'sine'); break;
      // The «Последний заказ» bell: two strikes with a long ring.
      case 'bell': [0, 0.35].forEach(d => { tone(c, out, at + d, 1318, 0.9, 0.06, 'sine'); tone(c, out, at + d, 2637, 0.5, 0.02, 'sine'); }); break;
      case 'order': arp([0, 4, 7], 0.06, 0.06, 'sine'); break;
      case 'stage': arp([-5, 0, 4, 7, 12], 0.08, 0.06); break;
      case 'end': arp([0, 4, 7, 12], 0.1, 0.06); break;
      case 'partial': arp([0, 3], 0.08, 0.04); break;
      case 'win': arp([0, 4, 7], 0.07, 0.06); break;
      case 'big': arp([0, 4, 7, 12, 16, 19], 0.08, 0.07); break;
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
export type MiraBarAudio = ReturnType<typeof createMiraBarAudio>;
