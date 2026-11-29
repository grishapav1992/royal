// Render the soft Moonlit Manor palette with ffmpeg only: short glass chimes in one pentatonic key,
// quiet air and a warm room. Writes public/assets/dracona/audio/*.mp3 and palette.json.
// Usage: node games/dracona/tools/make_soft_audio.mjs
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, 'public/assets/dracona/audio');
const RATE = 44100;
const PEAK = {cast: -12, 'cast-quick': -13, settle: -15, cascade: -10, 'cascade-quick': -11, portal: -10, 'portal-quick': -11, bonus: -9, finish: -9, fizzle: -16};

// D major pentatonic, gentle register.
const N = {D5: 587.33, E5: 659.25, Fs5: 739.99, A5: 880, B5: 987.77, D6: 1174.66, E6: 1318.51, Fs6: 1479.98, A6: 1760, A4: 440, D4: 293.66, A3: 220};

/** A soft glass chime: mostly the fundamental, two quiet partials, 4 ms attack. */
const chime = (f, at, decay, gain = 1) => {
  const t = `(t-${at})`;
  return `if(gte(t,${at}),${gain}*min(1,${t}/0.004)*(sin(2*PI*${f}*${t})*exp(-${decay}*${t})+0.28*sin(2*PI*${2 * f}*${t})*exp(-${1.9 * decay}*${t})+0.08*sin(2*PI*${3.01 * f}*${t})*exp(-${3.2 * decay}*${t})),0)`;
};
/** A low, round knock for a landing: a sine that drops a little in pitch. */
const knock = (f, at, decay, gain = 1) => {
  const t = `(t-${at})`;
  return `if(gte(t,${at}),${gain}*min(1,${t}/0.002)*sin(2*PI*${f}*${t}*(1-0.18*${t}))*exp(-${decay}*${t}),0)`;
};

const cues = {
  // Spin start: a short breath of air with one high chime.
  cast: {seconds: .5, voices: [chime(N.A6, .06, 9, .35), chime(N.D6, .02, 8, .45)], air: {gain: .5, from: 900, to: 2600, seconds: .4}},
  'cast-quick': {seconds: .3, voices: [chime(N.D6, .01, 13, .45)], air: {gain: .4, from: 1000, to: 2400, seconds: .24}},
  // Symbols land: a soft wooden knock.
  settle: {seconds: .2, voices: [knock(N.A3, 0, 26, .9), knock(N.D4, .004, 34, .35)]},
  // Winning cluster: two rising notes.
  cascade: {seconds: .7, voices: [chime(N.Fs5, 0, 7, .7), chime(N.A5, .09, 6.5, .75)]},
  'cascade-quick': {seconds: .4, voices: [chime(N.Fs5, 0, 11, .65), chime(N.A5, .05, 10, .7)]},
  // Vanishing cabinet: a light upward shimmer.
  portal: {seconds: 1.1, voices: [N.D5, N.E5, N.Fs5, N.A5, N.B5, N.D6].map((f, i) => chime(f, i * .07, 5.5, .45))},
  'portal-quick': {seconds: .6, voices: [N.D5, N.Fs5, N.A5, N.D6].map((f, i) => chime(f, i * .045, 8, .45))},
  // Three crests open the bonus: an arpeggio that settles on the octave.
  bonus: {seconds: 1.8, voices: [N.D5, N.Fs5, N.A5, N.D6, N.Fs6].map((f, i) => chime(f, i * .13, 3.4, .5)).concat(chime(N.A4, .52, 2.2, .3))},
  // Big result: a warm major bloom.
  finish: {seconds: 2, voices: [chime(N.D5, 0, 2.6, .45), chime(N.Fs5, .03, 2.6, .4), chime(N.A5, .06, 2.6, .4), chime(N.D6, .3, 2.2, .45), chime(N.A6, .42, 3, .25)]},
  // Nothing won: a quiet falling pair, never a buzz.
  fizzle: {seconds: .45, voices: [chime(N.A5, 0, 10, .35), chime(N.E5, .09, 9, .3)]},
};

const work = mkdtempSync(join(tmpdir(), 'dracona-audio-'));
const measure = file => {
  const r = execFileSync('sh', ['-c', `ffmpeg -hide_banner -i "${file}" -af volumedetect -f null - 2>&1`], {encoding: 'utf8'});
  return {peak: Number(/max_volume: (-?[\d.]+)/.exec(r)[1]), rms: Number(/mean_volume: (-?[\d.]+)/.exec(r)[1])};
};

const palette = {title: 'Moonlit Manor soft', original: true, source: 'games/dracona/tools/make_soft_audio.mjs', sampleRate: RATE, channels: 2, recordingsOrMelodiesFromFilms: false, cues: {}};
try {
  for (const [name, cue] of Object.entries(cues)) {
    const raw = join(work, name + '.wav');
    const expr = cue.voices.join('+');
    const inputs = ['-f', 'lavfi', '-i', `aevalsrc=exprs='${expr}':s=${RATE}:d=${cue.seconds}`];
    let graph = '[0:a]';
    if (cue.air) {
      inputs.push('-f', 'lavfi', '-i', `anoisesrc=color=pink:r=${RATE}:d=${cue.air.seconds}:a=${cue.air.gain}:seed=7`);
      graph = `[1:a]bandpass=f=${Math.round((cue.air.from + cue.air.to) / 2)}:width_type=q:w=0.9,afade=t=in:d=${(cue.air.seconds * .45).toFixed(3)},afade=t=out:st=${(cue.air.seconds * .45).toFixed(3)}:d=${(cue.air.seconds * .55).toFixed(3)},apad=whole_dur=${cue.seconds}[air];[0:a][air]amix=inputs=2:normalize=0`;
    }
    graph += `${cue.air ? ',' : ''}highpass=f=110,lowpass=f=6500,aecho=0.8:0.6:47|83:0.22|0.12,afade=t=out:st=${Math.max(0, cue.seconds - .06).toFixed(3)}:d=0.06,atrim=0:${cue.seconds}`;
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, '-filter_complex', graph + '[o]', '-map', '[o]', '-ac', '2', '-ar', String(RATE), raw]);
    const before = measure(raw), gain = (PEAK[name] - before.peak).toFixed(2);
    const mp3 = join(OUT, name + '.mp3');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', raw, '-af', `volume=${gain}dB`, '-ac', '2', '-ar', String(RATE), '-b:a', '128k', '-map_metadata', '-1', '-id3v2_version', '0', '-write_xing', '0', mp3]);
    const after = measure(mp3), bytes = readFileSync(mp3);
    palette.cues[name] = {seconds: cue.seconds, peakDbfs: after.peak, rmsDbfs: after.rms, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length};
    console.log(name, palette.cues[name]);
  }
  writeFileSync(join(OUT, 'palette.json'), JSON.stringify(palette, null, 2) + '\n');
} finally { rmSync(work, {recursive: true, force: true}); }
