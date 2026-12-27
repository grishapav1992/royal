import type { GameHostV1 } from '../../src/modules/GameHostContract';

// Short mechanical transients. The cabinet owns no audio context or music bus.
const cues = {
  lever: [620, .062, .20], seat: [1530, .04, .095], tap: [970, .09, .11],
  blast: [138, .23, .29], lock: [520, .15, .16], shot: [285, .135, .23],
  coin: [2720, .20, .09], big: [2340, .40, .12],
} as const;
type Cue = keyof typeof cues;
export type CabinetAudio = ReturnType<typeof cabinetAudio>;
export function cabinetAudio(host: GameHostV1['gameAudio']) {
  const sources = new Set<AudioBufferSourceNode>();
  const cache = new Map<Cue, AudioBuffer>();
  let muted = true, suspended = false, disposed = false, played = 0;
  function cancel() {
    for (const source of sources) { source.stop(); source.disconnect(); }
    sources.clear();
  }
  const unsubscribe = host.onPreferences(p => {
    muted = p.muted || p.volume === 0;
    if (muted) cancel();
  });
  const latency = (ctx: AudioContext) => {
    const stamp = ctx.getOutputTimestamp?.();
    const measured = stamp?.performanceTime && stamp.contextTime !== undefined
      ? ctx.currentTime - stamp.contextTime - (performance.now() - stamp.performanceTime) / 1000 : 0;
    return measured > 0 && measured < .4 ? measured : ctx.outputLatency || 0;
  };
  function play(cue: Cue, delayMs = 0) {
    const ctx = host.context;
    if (disposed || muted || suspended || document.hidden || !ctx || ctx.state !== 'running' || !host.output || sources.size >= 12) return;
    let clip = cache.get(cue);
    if (!clip) {
      const [hz, duration, level] = cues[cue];
      clip = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate);
      const data = clip.getChannelData(0);
      const metal = cue === 'coin' || cue === 'big';
      let noise = 0;
      for (let i=0; i<data.length; ++i) {
        const t = i / ctx.sampleRate, a = t * hz * 2 * Math.PI;
        noise += (Math.random()*2 - 1 - noise) * (cue === 'blast' ? .07 : .65);
        const ring = Math.sin(a) * .54 + Math.sin(a * 1.467) * .3 + Math.sin(a * 2.162) * .16;
        data[i] = level * Math.min(1,t * 1600) * Math.exp(-7*t/duration) *
          (metal ? .9 * ring + .1 * noise : .7 * noise + .3 * ring);
      }
      cache.set(cue, clip);
    }
    const source = ctx.createBufferSource();
    source.buffer = clip;
    source.connect(host.output);
    source.onended = () => { source.disconnect(); sources.delete(source); };
    sources.add(source);
    source.start(ctx.currentTime + Math.max(0, delayMs / 1000 - latency(ctx)));
    played++;
  }
  return {
    play, cancel,
    unlock() { if (!muted && !disposed) void host.unlock().catch(() => {}); },
    muted: () => host.getPreferences().muted,
    subscribe: (listener: () => void) => host.onPreferences(listener),
    toggle() {
      const before = host.getPreferences().muted;
      host.setMuted(!before);
      if (before) void host.unlock().catch(() => {});
    },
    pause(value: boolean) { suspended = value; if (suspended) cancel(); },
    state: () => ({ active: sources.size, played, muted, suspended }),
    destroy() { disposed = true; cancel(); unsubscribe(); cache.clear(); },
  };
}
