import { gameAudio } from './GameAudio';
import { REPERTOIRE, programme, PIANIST_SET_MS } from './pianistRepertoire';
import { drunkSlip, pianistNight, playedPieceAt } from './pianistNight';

const LOOKAHEAD_MS = 400;
/** Harmonics of the hammered voice: a strong fundamental and quickly fading overtones. */
const HARMONICS = [0, 1, .42, .2, .12, .07, .04, .025, .014, .008];

/**
 * The salon pianist's sound. The programme comes from the wall clock, so every guest in the hall
 * hears the same bar at about the same moment; it plays through the room channel, louder near the
 * piano, and stays silent for a guest who switched the piano off.
 */
export class PianistMusic {
  private gain?: GainNode;
  private wave?: PeriodicWave;
  private scheduledUntil = 0;
  private played = 0;
  private current = -1;
  private muted = false;
  private mutedCheck = 0;
  /** `period` is the pianist's whole route, so the pieces line up with his time at the bench. */
  constructor(readonly period: number) {}
  update(wallNow: number, playing: boolean, volume: number) {
    const due = playing ? playedPieceAt(wallNow, this.period) : null;
    this.current = due ? due.piece : -1;
    const c = gameAudio.context, out = gameAudio.roomOutput;
    if (!c || !out || c.state !== 'running') { this.scheduledUntil = 0; return; }
    if (!this.gain) { this.gain = c.createGain(); this.gain.gain.value = 0; this.gain.connect(out); }
    if (wallNow >= this.mutedCheck) {
      this.mutedCheck = wallNow + 1000;
      try { this.muted = localStorage.getItem('royal-piano-muted') === '1'; } catch { this.muted = false; }
    }
    const level = playing && !this.muted ? Math.max(0, Math.min(1, volume)) * .22 : 0;
    this.gain.gain.setTargetAtTime(level, c.currentTime, level ? .15 : .05);
    if (level <= 0) { this.scheduledUntil = 0; return; }
    const from = Math.max(this.scheduledUntil, wallNow), until = wallNow + LOOKAHEAD_MS;
    if (from >= until) return;
    // Strike the notes of the set's pieces that start inside the window.
    const set = Math.floor(from / this.period), setStart = set * this.period, night = pianistNight(set);
    // Asleep on the keys: the piece breaks off with his head landing on a cluster of low notes.
    const sleep = night.blackout ? setStart + night.blackout.sleepAt : Infinity;
    if (sleep >= from && sleep < until) {
      const when = c.currentTime + (sleep - wallNow) / 1000;
      for (const pitch of [40, 41, 43, 44, 46, 47]) this.strike(c, pitch, when, 2.4, .2);
    }
    if (from - setStart < PIANIST_SET_MS) for (const entry of programme(set)) {
      const piece = REPERTOIRE[entry.piece]!, start = setStart + entry.start;
      if (start >= until || start + piece.ms <= from) continue;
      const beat = 60000 / piece.bpm, ring = (piece.ring ?? 0) * beat;
      for (const [index, event] of piece.events.entries()) {
        const at = start + event.at * beat;
        if (at < from) continue;
        if (at >= until || at >= sleep) break;
        // Drunk, he hits the next key, drops notes and drags behind the beat.
        const slip = drunkSlip(set, entry.piece, index, night.drunk);
        if (slip.skip) continue;
        const when = c.currentTime + (at + slip.delay * beat - wallNow) / 1000, seconds = (event.beats * beat + ring) / 1000;
        const peak = (event.voice === 0 ? .5 : .3) / Math.sqrt(event.pitches.length) * (night.drunk ? 1 + (slip.delay - .1) * 1.5 : 1);
        for (const [i, pitch] of event.pitches.entries()) this.strike(c, pitch + (i === 0 ? slip.shift : 0), when, seconds, peak);
      }
    }
    this.scheduledUntil = until;
  }
  /** Two slightly detuned strings, a felt hammer that softens as the note decays, and a damper at the end. */
  private strike(c: AudioContext, pitch: number, when: number, seconds: number, peak: number) {
    this.wave ??= c.createPeriodicWave(new Float32Array(HARMONICS.length), new Float32Array(HARMONICS));
    const frequency = 440 * 2 ** ((pitch - 69) / 12), start = Math.max(c.currentTime, when);
    const decay = Math.max(.45, Math.min(2.4, 1.5 - (pitch - 60) * .03)), end = start + Math.max(.12, seconds);
    const gain = c.createGain(), filter = c.createBiquadFilter();
    filter.type = 'lowpass'; filter.Q.value = .6;
    filter.frequency.setValueAtTime(Math.min(9000, frequency * 9), start);
    filter.frequency.setTargetAtTime(Math.min(6000, frequency * 2.5 + 400), start, .22);
    gain.gain.setValueAtTime(0, start); gain.gain.linearRampToValueAtTime(peak, start + .006);
    gain.gain.setTargetAtTime(0, start + .006, decay);
    gain.gain.setTargetAtTime(0, end, .09);
    const oscillators = [-3, 3].map(cents => {
      const osc = c.createOscillator();
      osc.setPeriodicWave(this.wave!); osc.frequency.value = frequency; osc.detune.value = cents;
      osc.connect(filter); osc.start(start); osc.stop(end + .55);
      return osc;
    });
    filter.connect(gain); gain.connect(this.gain!); this.played++;
    oscillators[0]!.onended = () => { for (const osc of oscillators) osc.disconnect(); filter.disconnect(); gain.disconnect(); };
  }
  /** Leaving the hall: fade out and forget the schedule. */
  silence() { const c = gameAudio.context; if (c && this.gain) this.gain.gain.setTargetAtTime(0, c.currentTime, .05); this.scheduledUntil = 0; this.current = -1; }
  getState() { const piece = REPERTOIRE[this.current]; return { tune: this.current, piece: piece?.id ?? '', played: this.played }; }
}
