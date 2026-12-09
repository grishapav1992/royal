// «Чертог грома»: short synthesized cues on the shared host output.
import type { GameHostV1 } from '../../src/modules/GameHostContract';

export type ThSfx = 'click' | 'spin' | 'clear' | 'land' | 'bolt' | 'orb' | 'win' | 'shatter' | 'collect' | 'mult'
  | 'scatter' | 'bonus' | 'retrigger' | 'big' | 'end' | 'partial';

/**
 * Small synthesized cues on the shared host output. Every cue is tied to a confirmed visual event by the caller.
 * Mute, zero volume, pause and close cancel pending cues; nothing is replayed after resume.
 */
export function createThunderAudio(host: GameHostV1['gameAudio']) {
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
  function noise(c: AudioContext, out: AudioNode, at: number, length: number, level: number, freq: number, kind: BiquadFilterType = 'bandpass', sweep?: number) {
    const buffer = c.createBuffer(1, Math.ceil(c.sampleRate * length), c.sampleRate), data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const source = c.createBufferSource(), filter = c.createBiquadFilter(), gain = c.createGain();
    source.buffer = buffer; filter.type = kind; filter.frequency.setValueAtTime(freq, at); filter.Q.value = 0.9;
    if (sweep) filter.frequency.exponentialRampToValueAtTime(sweep, at + length);
    gain.gain.setValueAtTime(level, at); gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    source.connect(filter); filter.connect(gain); gain.connect(out);
    source.start(at); source.stop(at + length + 0.02);
    voices.add(source);
    source.onended = () => { voices.delete(source); source.disconnect(); filter.disconnect(); gain.disconnect(); };
  }

  function play(sfx: ThSfx, variant = 0) {
    if (!ready() || voices.size > 32) return;
    const c = host.context!, out = host.output!, at = c.currentTime + 0.005;
    const arp = (notes: number[], step: number, level: number, type: OscillatorType = 'triangle', length = 0.3) =>
      notes.forEach((n, i) => tone(c, out, at + i * step, 440 * 2 ** (n / 12), length, level, type));
    switch (sfx) {
      case 'click': tone(c, out, at, 880, 0.05, 0.05, 'square'); break;
      case 'spin': noise(c, out, at, 0.35, 0.05, 900, 'lowpass', 2600); break;
      // The old field sliding away: a soft falling rush.
      case 'clear': noise(c, out, at, 0.45, 0.04, 1800, 'bandpass', 300); break;
      // A column landing on stone: a low knock, slightly lower for each column.
      case 'land': tone(c, out, at, 150 - variant * 7, 0.09, 0.09, 'sine'); noise(c, out, at, 0.05, 0.03, 900); break;
      // Lightning: a sharp crack and a rolling rumble.
      case 'bolt': noise(c, out, at, 0.12, 0.12, 4200, 'highpass'); noise(c, out, at + 0.05, 0.9, 0.08, 220, 'lowpass', 60); break;
      case 'orb': tone(c, out, at, 660 + variant * 40, 0.35, 0.05, 'sine', 1320); break;
      // A winning cluster lights up: two bright ice notes.
      case 'win': arp([7, 14], 0.07, 0.045, 'sine'); break;
      // Ice shattering: a short bright noise burst with glassy pings.
      case 'shatter': noise(c, out, at, 0.22, 0.07, 5200, 'highpass'); [0, 0.04, 0.09].forEach((d, i) => tone(c, out, at + d, 2400 + i * 520, 0.18, 0.02, 'sine')); break;
      case 'collect': tone(c, out, at, 520 + variant * 60, 0.22, 0.05, 'triangle', 880 + variant * 60); break;
      case 'mult': arp([0, 7, 12], 0.05, 0.06, 'triangle'); tone(c, out, at, 110, 0.6, 0.05, 'sine'); break;
      // Yggdrasil: a deep horn call.
      case 'scatter': tone(c, out, at, 98, 0.9, 0.08, 'sawtooth'); tone(c, out, at, 147, 0.9, 0.04, 'triangle'); break;
      case 'bonus': arp([-12, -5, 0, 4, 7, 12], 0.11, 0.06, 'triangle', 0.5); tone(c, out, at, 73, 1.4, 0.06, 'sawtooth'); break;
      case 'retrigger': arp([0, 4, 7, 12], 0.09, 0.06); break;
      case 'big': arp([0, 4, 7, 12, 16, 19, 24], 0.09, 0.07, 'triangle', 0.45); noise(c, out, at, 1.2, 0.04, 180, 'lowpass', 50); break;
      case 'end': arp([0, 4, 7, 12], 0.1, 0.06); break;
      case 'partial': arp([0, 3], 0.08, 0.04); break;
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
export type ThunderAudio = ReturnType<typeof createThunderAudio>;
