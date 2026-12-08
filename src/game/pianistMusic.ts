import { gameAudio } from './GameAudio';

/** A note: MIDI pitch (0 is a rest), length in beats and an optional bass note struck with it. */
type Note = readonly [pitch: number, beats: number, bass?: number];
type Tune = { name: string; bpm: number; notes: readonly Note[] };

/**
 * Public-domain pieces the salon pianist plays in turn. The schedule comes from the wall clock,
 * so every guest in the hall hears the same bar at about the same moment.
 */
export const PIANIST_TUNES: readonly Tune[] = [
  { name: 'Für Elise', bpm: 200, notes: [
    [76, 1], [75, 1], [76, 1], [75, 1], [76, 1], [71, 1], [74, 1], [72, 1], [69, 2, 45], [0, 1],
    [60, 1], [64, 1], [69, 1], [71, 2, 40], [0, 1], [64, 1], [68, 1], [71, 1], [72, 2, 45], [0, 1],
    [64, 1], [76, 1], [75, 1], [76, 1], [75, 1], [76, 1], [71, 1], [74, 1], [72, 1], [69, 2, 45], [0, 1],
    [60, 1], [64, 1], [69, 1], [71, 2, 40], [0, 1], [64, 1], [72, 1], [71, 1], [69, 4, 45],
  ] },
  { name: 'Ode to Joy', bpm: 104, notes: [
    [64, 1, 48], [64, 1], [65, 1], [67, 1], [67, 1, 43], [65, 1], [64, 1], [62, 1], [60, 1, 48], [60, 1], [62, 1], [64, 1], [64, 1.5, 43], [62, .5], [62, 2],
    [64, 1, 48], [64, 1], [65, 1], [67, 1], [67, 1, 43], [65, 1], [64, 1], [62, 1], [60, 1, 48], [60, 1], [62, 1], [64, 1], [62, 1.5, 43], [60, .5], [60, 2, 48],
  ] },
  { name: 'Wiegenlied', bpm: 88, notes: [
    [64, .5], [64, .5], [67, 2, 48], [64, .5], [64, .5], [67, 2, 48], [64, .5], [67, .5], [72, 1, 45], [71, 1.5], [69, .5], [69, 1, 41], [67, 1],
    [62, .5], [64, .5], [65, 1, 43], [62, 1], [62, .5], [64, .5], [65, 2, 43], [62, .5], [65, .5], [71, .5], [69, .5], [67, 1, 43], [71, 1], [72, 3, 48],
  ] },
];
const PAUSE_MS = 3500;
const LOOKAHEAD_MS = 400;
const tuneLength = (tune: Tune) => tune.notes.reduce((sum, [, beats]) => sum + beats, 0) * 60000 / tune.bpm;
const CYCLE_MS = PIANIST_TUNES.reduce((sum, tune) => sum + tuneLength(tune) + PAUSE_MS, 0);

/** Which tune is due at a wall-clock moment and how far into it, or null during the pause between pieces. */
export function pianistTuneAt(wallNow: number): { tune: number; offset: number } | null {
  let t = (wallNow % CYCLE_MS + CYCLE_MS) % CYCLE_MS;
  for (const [index, tune] of PIANIST_TUNES.entries()) {
    const length = tuneLength(tune);
    if (t < length) return { tune: index, offset: t };
    t -= length + PAUSE_MS;
    if (t < 0) return null;
  }
  return null;
}

/** The pianist's sound: a soft hammered voice through the room channel, louder near the piano. */
export class PianistMusic {
  private gain?: GainNode;
  private scheduledUntil = 0;
  private played = 0;
  private current = -1;
  update(wallNow: number, playing: boolean, volume: number) {
    const c = gameAudio.context, out = gameAudio.roomOutput;
    if (!c || !out || c.state !== 'running') { this.scheduledUntil = 0; return; }
    if (!this.gain) { this.gain = c.createGain(); this.gain.gain.value = 0; this.gain.connect(out); }
    const level = playing ? Math.max(0, Math.min(1, volume)) * .2 : 0;
    this.gain.gain.setTargetAtTime(level, c.currentTime, playing ? .15 : .05);
    if (!playing || level <= 0) { this.scheduledUntil = 0; this.current = -1; return; }
    const from = Math.max(this.scheduledUntil, wallNow), until = wallNow + LOOKAHEAD_MS;
    if (from >= until) return;
    // Walk the notes of the pieces that overlap the window and strike those that start inside it.
    for (let start = from; start < until;) {
      const due = pianistTuneAt(start);
      if (!due) { start += 100; continue; }
      const tune = PIANIST_TUNES[due.tune]!, beat = 60000 / tune.bpm, tuneStart = start - due.offset;
      this.current = due.tune;
      let at = tuneStart;
      for (const [pitch, beats, bass] of tune.notes) {
        const length = beats * beat;
        if (at >= from && at < until) {
          const when = c.currentTime + (at - wallNow) / 1000;
          if (pitch) this.strike(c, pitch, when, length / 1000, .55);
          if (bass) this.strike(c, bass, when, Math.max(length, beat * 2) / 1000, .35);
        }
        at += length;
      }
      start = Math.min(until, tuneStart + tuneLength(tune)) + .001;
    }
    this.scheduledUntil = until;
  }
  private strike(c: AudioContext, pitch: number, when: number, seconds: number, peak: number) {
    const osc = c.createOscillator(), gain = c.createGain();
    const real = new Float32Array(8), imag = new Float32Array([0, 1, .28, .14, .07, .035, .02, .01]);
    osc.setPeriodicWave(c.createPeriodicWave(real, imag)); osc.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
    const start = Math.max(c.currentTime, when), end = start + Math.min(3.2, seconds + .6);
    gain.gain.setValueAtTime(0, start); gain.gain.linearRampToValueAtTime(peak, start + .01);
    gain.gain.exponentialRampToValueAtTime(peak * .18, start + Math.max(.2, seconds)); gain.gain.exponentialRampToValueAtTime(.001, end);
    osc.connect(gain); gain.connect(this.gain!); osc.start(start); osc.stop(end + .02); this.played++;
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  }
  /** Leaving the hall: fade out and forget the schedule. */
  silence() { const c = gameAudio.context; if (c && this.gain) this.gain.gain.setTargetAtTime(0, c.currentTime, .05); this.scheduledUntil = 0; this.current = -1; }
  getState() { return { tune: this.current, played: this.played }; }
}
