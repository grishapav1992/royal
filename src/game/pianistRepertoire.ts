/**
 * The salon pianist's repertoire: public-domain compositions arranged for two hands and written
 * as notes, so the sound is synthesised in the browser and no recording is used.
 *
 * Notation, one voice per string: tokens separated by spaces, `|` marks bars and is ignored.
 * A token is `NOTE[:beats]`, a chord `C3+E3+G3[:beats]` or a rest `r[:beats]`. A note is a letter,
 * an optional `#` or `b` and an octave (C4 is middle C). The length carries over to the next token
 * until another one is given. Voice 0 is the melody and sounds louder than the other voices.
 */
export type PieceSource = {
  id: string; composer: { ru: string; en: string }; title: { ru: string; en: string };
  /** Beats per minute of the unit used in the notation. */
  bpm: number;
  /** Beats a struck note keeps sounding after its written length, like the sustain pedal. */
  ring?: number;
  voices: string[];
};
export type NoteEvent = { at: number; pitches: number[]; beats: number; voice: number };
export type Piece = Omit<PieceSource, 'voices'> & { events: NoteEvent[]; beats: number; ms: number };

const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function midi(name: string): number {
  const match = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!match) throw Error('Unknown note ' + name);
  return 12 * (Number(match[3]) + 1) + LETTERS[match[1]!]! + (match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0);
}
export function parseVoice(source: string, voice: number): { events: NoteEvent[]; beats: number } {
  const events: NoteEvent[] = [];
  let at = 0, beats = 1;
  for (const token of source.split(/\s+/)) {
    if (!token || token === '|') continue;
    const [head, length] = token.split(':');
    if (length !== undefined) {
      const [a, b] = length.split('/');
      beats = b === undefined ? Number(a) : Number(a) / Number(b);
      if (!(beats > 0)) throw Error('Bad length ' + token);
    }
    if (head !== 'r') events.push({ at, pitches: head!.split('+').map(midi), beats, voice });
    at += beats;
  }
  return { events, beats: at };
}
export function buildPiece(source: PieceSource): Piece {
  const voices = source.voices.map(parseVoice);
  const beats = Math.max(...voices.map(v => v.beats));
  const { voices: _, ...rest } = source;
  return { ...rest, events: voices.flatMap(v => v.events).sort((a, b) => a.at - b.at), beats, ms: beats * 60000 / source.bpm };
}

const rep = (text: string, times: number) => Array(times).fill(text).join(' ');
/** Bach's broken-chord figure: five notes per bar, played a b c d e c d e twice in sixteenths. */
const prelude = (bars: string[]) => bars.map(bar => { const [a, b, c, d, e] = bar.split(' '); return rep(`${a}:1 ${b} ${c} ${d} ${e} ${c} ${d} ${e}`, 2); }).join(' | ');
const preludeBass = (bars: string[]) => bars.map(bar => { const [a] = bar.split(' '); return `${a}:8 ${a}:8`; }).join(' | ');
/** Waltz left hand: bass on one, chord on two and three. */
const waltz = (bass: string, chord: string) => `${bass}:1 ${chord}:1 ${chord}:1`;
/** Turkish-march left hand in sixteenths: an eighth-note bass and three eighth-note chords. */
const turca = (bass: string, chord: string) => `${bass}:2 ${chord}:2 ${chord} ${chord}`;
/** Ragtime stride in sixteenths: bass, chord, alternate bass, chord. */
const stride = (bass: string, low: string, chord: string) => `${bass}:2 ${chord}:2 ${low}:2 ${chord}:2`;

const BACH_BARS = [
  'C4 E4 G4 C5 E5', 'C4 D4 A4 D5 F5', 'B3 D4 G4 D5 F5', 'C4 E4 G4 C5 E5', 'C4 E4 A4 E5 A5', 'C4 D4 F#4 A4 D5',
  'B3 D4 G4 D5 G5', 'B3 C4 E4 G4 C5', 'A3 C4 E4 G4 C5', 'D3 A3 D4 F#4 C5', 'G3 B3 D4 G4 B4', 'G3 Bb3 E4 G4 C#5',
  'F3 A3 D4 A4 D5', 'F3 Ab3 D4 F4 B4', 'E3 G3 C4 G4 C5', 'E3 F3 A3 C4 F4', 'D3 F3 A3 C4 F4', 'G2 D3 G3 B3 F4', 'C3 E3 G3 C4 E4',
];
const C = waltz('C3', 'E3+G3'), G7 = waltz('G2', 'F3+B3'), F = waltz('F2', 'A3+C4');
const GREEN: Record<string, string> = {
  Am: 'A2:3 E3+A3+C4:3', G: 'G2:3 D3+G3+B3:3', E: 'E2:3 E3+G#3+B3:3', C: 'C3:3 E3+G3+C4:3', AmE: 'A2+E3+C4:3 E2+B2+G#3:3',
};
const CANON_BASS = 'D2+D3:2 A1+A2 B1+B2 F#1+F#2 G1+G2 D2+D3 G1+G2 A1+A2';
const CANON_CHORDS = 'F#3+A3:2 C#3+E3 D3+F#3 C#3+F#3 B2+D3 F#3+A3 B2+D3 C#3+E3';

export const REPERTOIRE_SOURCES: readonly PieceSource[] = [
  { id: 'fur-elise', composer: { ru: 'Бетховен', en: 'Beethoven' }, title: { ru: 'К Элизе', en: 'Für Elise' }, bpm: 250, ring: 3, voices: [
    'E5:1 D#5 | E5 D#5 E5 B4 D5 C5 | A4:2 r:1 C4:1 E4 A4 | B4:2 r:1 E4:1 G#4 B4 | C5:2 r:1 E4:1 E5 D#5 | E5 D#5 E5 B4 D5 C5 | A4:2 r:1 C4:1 E4 A4 | B4:2 r:1 E4:1 C5 B4 | A4:2 r:1 B4:1 C5 D5'
    + ' | E5:3 G4:1 F5 E5 | D5:3 F4:1 E5 D5 | C5:3 E4:1 D5 C5 | B4:2 r:1 E4:1 E5 D#5'
    + ' | E5 D#5 E5 B4 D5 C5 | A4:2 r:1 C4:1 E4 A4 | B4:2 r:1 E4:1 G#4 B4 | C5:2 r:1 E4:1 E5 D#5 | E5 D#5 E5 B4 D5 C5 | A4:2 r:1 C4:1 E4 A4 | B4:2 r:1 E4:1 C5 B4 | A4:6',
    'r:2 | r:6 | A2:1 E3 A3 r:3 | E2:1 E3 G#3 r:3 | A2:1 E3 A3 r:3 | r:6 | A2:1 E3 A3 r:3 | E2:1 E3 G#3 r:3 | A2:1 E3 A3 r:3'
    + ' | C3:1 G3 C4 r:3 | G2:1 G3 B3 r:3 | A2:1 E3 A3 r:3 | E2:1 E3 G#3 r:3'
    + ' | r:6 | A2:1 E3 A3 r:3 | E2:1 E3 G#3 r:3 | A2:1 E3 A3 r:3 | r:6 | A2:1 E3 A3 r:3 | E2:1 E3 G#3 r:3 | A2+A1:6',
  ] },
  { id: 'moonlight', composer: { ru: 'Бетховен', en: 'Beethoven' }, title: { ru: 'Лунная соната', en: 'Moonlight Sonata' }, bpm: 150, ring: 2, voices: [
    'r:48 | r:9 G#4:9/4 G#4:3/4 | G#4:9 G#4:9/4 G#4:3/4 | G#4:12 | r:9 G#4:9/4 G#4:3/4 | G#4:12 | r:12',
    [rep('G#3:1 C#4 E4', 4), rep('G#3 C#4 E4', 4), rep('A3 C#4 E4', 2) + ' ' + rep('A3 D4 F#4', 2), 'G#3 C4 F#4 G#3 C#4 E4 G#3 C#4 D#4 F#3 C4 D#4',
      rep('G#3 C#4 E4', 4), rep('G#3 C4 F#4', 4), rep('G#3 C#4 E4', 4), 'G#3 C4 F#4 G#3 C4 F#4 G#3 C#4 D#4 F#3 C4 D#4', rep('G#3 C#4 E4', 4), 'G#3+C#4+E4:12'].join(' | '),
    'C#2+C#3:12 | B1+B2:12 | A1+A2:6 F#1+F#2:6 | G#1+G#2:12 | C#2+C#3:12 | C2+C3:12 | C#2+C#3:12 | G#1+G#2:12 | C#2+C#3:12 | C#2+C#3:12',
  ] },
  { id: 'prelude-c', composer: { ru: 'Бах', en: 'Bach' }, title: { ru: 'Прелюдия до мажор', en: 'Prelude in C major' }, bpm: 270, ring: 6, voices: [
    prelude(BACH_BARS) + ' | C4+E4+G4+C5:16',
    preludeBass(BACH_BARS) + ' | C2+C3:16',
  ] },
  { id: 'gymnopedie', composer: { ru: 'Сати', en: 'Satie' }, title: { ru: 'Гимнопедия № 1', en: 'Gymnopédie No. 1' }, bpm: 72, voices: [
    'r:12 | r:1 F#5 A5 | G5 F#5 C#5 | B4 C#5 D5 | A4:3 | F#4:12 | r:1 F#5 A5 | G5 F#5 C#5 | B4 C#5 D5 | A4:3 | C#5:3 | F#5:3 | E5:6 | r:1 F#5 A5 | G5 F#5 C#5 | B4 C#5 D5 | A4:3 | F#4:12',
    rep('G2:1 B3+D4+F#4:2 | D3:1 A3+C#4+F#4:2', 14),
  ] },
  { id: 'alla-turca', composer: { ru: 'Моцарт', en: 'Mozart' }, title: { ru: 'Турецкий марш', en: 'Rondo alla Turca' }, bpm: 470, voices: [
    'B4:1 A4 G#4 A4 | ' + rep('C5:4 D5:1 C5 B4 C5 | E5:4 F5:1 E5 D#5 E5 | B5:1 A5 G#5 A5 B5 A5 G#5 A5 | C6:4 A5:2 C6:2 | B5:2 A5 G5 A5 | B5:2 A5 G5 A5 | B5:2 A5 G5 F#5 | E5:4 B4:1 A4 G#4 A4', 2)
    + ' | C5:4 B4:2 E4:2 | A4:8',
    'r:4 | ' + rep([turca('A3', 'C4+E4'), turca('A3', 'C4+E4'), turca('A3', 'C4+E4'), turca('A3', 'C4+E4'), turca('E3', 'G3+B3'), turca('E3', 'G3+B3'), turca('B2', 'D#3+A3'), turca('E3', 'G#3+B3')].join(' | '), 2)
    + ' | A3:2 C4+E4:2 E3:2 G#3+B3:2 | A2+A3:8',
  ] },
  { id: 'entertainer', composer: { ru: 'Джоплин', en: 'Joplin' }, title: { ru: 'Артист эстрады', en: 'The Entertainer' }, bpm: 300, voices: [
    'D4:1 D#4 | E4:1 C5:2 E4:1 C5:2 E4:1 C5:6 C5:1 D5 D#5 | E5:1 C5 D5 E5:2 B4:1 D5:2 | C5:6 D4:1 D#4'
    + ' | E4:1 C5:2 E4:1 C5:2 E4:1 C5:7 A4:1 G4 | F#4:1 A4 C5 E5:2 D5:1 C5 A4 | D5:6 D4:1 D#4'
    + ' | E4:1 C5:2 E4:1 C5:2 E4:1 C5:6 C5:1 D5 D#5 | E5:1 C5 D5 E5:2 B4:1 D5:2 | C5:8',
    'r:2 | ' + [stride('C3', 'G2', 'E3+G3+C4'), stride('C3', 'G2', 'E3+G3+C4'), stride('G2', 'D3', 'F3+B3+D4'), stride('C3', 'G2', 'E3+G3+C4'),
      stride('C3', 'G2', 'E3+G3+C4'), stride('C3', 'G2', 'E3+G3+C4'), stride('D3', 'A2', 'F#3+A3+C4'), stride('G2', 'D3', 'G3+B3+D4'),
      stride('C3', 'G2', 'E3+G3+C4'), stride('C3', 'G2', 'E3+G3+C4'), stride('G2', 'D3', 'F3+B3+D4'), 'C2+C3:2 E3+G3+C4:6'].join(' | '),
  ] },
  { id: 'morning-mood', composer: { ru: 'Григ', en: 'Grieg' }, title: { ru: 'Утро', en: 'Morning Mood' }, bpm: 170, ring: 1, voices: [
    'G5:1 E5 D5 C5 D5 E5 | G5 E5 D5 C5 D5:1/2 E5 D5 E5 | G5:1 E5 G5 A5 E5 A5 | G5 E5 D5 C5:3'
    + ' | D6:1 B5 A5 G5 A5 B5 | D6 B5 A5 G5 A5:1/2 B5 A5 B5 | D6:1 B5 D6 E6 B5 E6 | D6 B5 A5 G5:3'
    + ' | G5:1 E5 D5 C5 D5 E5 | G5 E5 D5 C5 D5:1/2 E5 D5 E5 | G5:1 E5 G5 A5 E5 A5 | G5 E5 D5 C5:3 | C5+E5+G5:6',
    'C3+G3+E4:6 | C3+G3+E4:6 | F2+C3+A3:6 | C3+G3+E4:6 | G2+D3+B3:6 | G2+D3+B3:6 | C3+G3+E4:6 | G2+D3+B3:6 | C3+G3+E4:6 | C3+G3+E4:6 | F2+C3+A3:6 | C3+G3+E4:6 | C2+C3:6',
  ] },
  { id: 'canon', composer: { ru: 'Пахельбель', en: 'Pachelbel' }, title: { ru: 'Канон ре мажор', en: 'Canon in D' }, bpm: 64, ring: 1, voices: [
    'F#5:2 E5 D5 C#5 B4 A4 B4 C#5 | D5:2 C#5 B4 A4 G4 F#4 G4 E4 | D4:1 F#4 A4 G4 F#4 D4 F#4 E4 D4 B3 D4 A4 G4 B4 A4 G4'
    + ' | A4:1/2 D5 F#5 D5 A4 C#5 E5 C#5 B4 D5 F#5 D5 A4 C#5 F#5 C#5 B4 D5 G5 D5 A4 D5 F#5 D5 B4 D5 G5 D5 C#5 E5 A5 E5'
    + ' | F#5:2 E5 D5 C#5 B4 A4 B4 C#5 | D5+F#5:4',
    rep(CANON_BASS, 5) + ' | D2+D3:4',
    'r:16 | ' + rep(CANON_CHORDS, 4) + ' | F#3+A3:4',
  ] },
  { id: 'minuet-g', composer: { ru: 'Петцольд', en: 'Petzold' }, title: { ru: 'Менуэт соль мажор', en: 'Minuet in G' }, bpm: 116, voices: [
    rep('D5:1 G4:1/2 A4 B4 C5 | D5:1 G4 G4 | E5:1 C5:1/2 D5 E5 F#5 | G5:1 G4 G4 | C5:1 D5:1/2 C5 B4 A4 | B4:1 C5:1/2 B4 A4 G4 | F#4:1 G4:1/2 A4 B4 G4 | A4:3'
      + ' | D5:1 G4:1/2 A4 B4 C5 | D5:1 G4 G4 | E5:1 C5:1/2 D5 E5 F#5 | G5:1 G4 G4 | C5:1 D5:1/2 C5 B4 A4 | B4:1 C5:1/2 B4 A4 G4 | A4:1 B4:1/2 A4 G4 F#4 | G4:3', 2),
    rep('G3+B3:2 A3:1 | B3:3 | C4:3 | B3:3 | A3:3 | G3:3 | D4:1 B3 G3 | D4:1 D3 C4 | G3+B3:2 A3:1 | B3:3 | C4:3 | B3:3 | A3:3 | G3:3 | C4:1 D4 D3 | G2+G3:3', 2),
  ] },
  { id: 'nachtmusik', composer: { ru: 'Моцарт', en: 'Mozart' }, title: { ru: 'Маленькая ночная серенада', en: 'Eine kleine Nachtmusik' }, bpm: 132, voices: [
    rep('G4:1 r:1/2 D4 G4:1 r:1/2 D4 | G4 D4 G4 B4 D5:2 | C5:1 r:1/2 A4 C5:1 r:1/2 A4 | C5 A4 F#4 A4 D4:2'
      + ' | G5:1 r:1/2 D5 G5:1 r:1/2 D5 | G5 D5 G5 B5 D6:2 | C6:1 r:1/2 A5 C6:1 r:1/2 A5 | C6 A5 F#5 A5 G5:2', 2),
    rep('G2+G3:1 r:1/2 D3 G2+G3:1 r:1/2 D3 | G3 D3 G3 B3 D4:2 | C4:1 r:1/2 A3 C4:1 r:1/2 A3 | C4 A3 F#3 A3 D3:2'
      + ' | G3:1 r:1/2 D3 G3:1 r:1/2 D3 | G3 D3 G3 B3 D4:2 | C4:1 r:1/2 A3 C4:1 r:1/2 A3 | C4 A3 F#3 A3 G2+G3:2', 2),
  ] },
  { id: 'greensleeves', composer: { ru: 'Народная', en: 'Traditional' }, title: { ru: 'Зелёные рукава', en: 'Greensleeves' }, bpm: 170, voices: [
    'A4:1 | C5:2 D5:1 E5:3/2 F5:1/2 E5:1 | D5:2 B4:1 G4:3/2 A4:1/2 B4:1 | C5:2 A4:1 A4:3/2 G#4:1/2 A4:1 | B4:2 G#4:1 E4:2 A4:1'
    + ' | C5:2 D5:1 E5:3/2 F5:1/2 E5:1 | D5:2 B4:1 G4:3/2 A4:1/2 B4:1 | C5:3/2 B4:1/2 A4:1 G#4:3/2 F#4:1/2 G#4:1 | A4:6'
    + ' | G5:3 G5:3/2 F#5:1/2 E5:1 | D5:2 B4:1 G4:3/2 A4:1/2 B4:1 | C5:2 A4:1 A4:3/2 G#4:1/2 A4:1 | B4:2 G#4:1 E4:3'
    + ' | G5:3 G5:3/2 F#5:1/2 E5:1 | D5:2 B4:1 G4:3/2 A4:1/2 B4:1 | C5:3/2 B4:1/2 A4:1 G#4:3/2 F#4:1/2 G#4:1 | A4:6',
    'r:1 | ' + ['Am', 'G', 'Am', 'E', 'Am', 'G', 'AmE', 'Am', 'C', 'G', 'Am', 'E', 'C', 'G', 'AmE', 'Am'].map(chord => GREEN[chord]).join(' | '),
  ] },
  { id: 'jesu-joy', composer: { ru: 'Бах', en: 'Bach' }, title: { ru: 'Иисус, моя отрада', en: 'Jesu, Joy of Man’s Desiring' }, bpm: 210, ring: 1, voices: [
    'G4:1 A4 B4 D5 C5 C5 E5 D5 D5 | G5 F#5 G5 D5 B4 G4 A4 B4 C5 | D5 E5 D5 C5 B4 A4 B4 G4 F#4 | E4 F#4 G4 D4 F#4 A4 C5 B4 A4'
    + ' | B4 G4 A4 B4 D5 C5 C5 E5 D5 | D5 G5 F#5 G5 D5 B4 G4 A4 B4 | E4 D5 C5 B4 A4 G4 D4 G4 F#4 | G4:9',
    'G2:3 C3 B2 | E2 G2 F#2 | G2 A2 D3 | C3 D3 D2 | G2 C3 B2 | B2 E2 A2 | C3 D3 D2 | G2+G3:9',
  ] },
  { id: 'ode-to-joy', composer: { ru: 'Бетховен', en: 'Beethoven' }, title: { ru: 'Ода к радости', en: 'Ode to Joy' }, bpm: 104, voices: [
    'E5:1 E5 F5 G5 | G5 F5 E5 D5 | C5 C5 D5 E5 | E5:3/2 D5:1/2 D5:2 | E5:1 E5 F5 G5 | G5 F5 E5 D5 | C5 C5 D5 E5 | D5:3/2 C5:1/2 C5:2'
    + ' | D5:1 D5 E5 C5 | D5 E5:1/2 F5 E5:1 C5 | D5 E5:1/2 F5 E5:1 D5 | C5 D5 G4:2 | E5:1 E5 F5 G5 | G5 F5 E5 D5 | C5 C5 D5 E5 | D5:3/2 C5:1/2 C5:2',
    'C3+G3:4 | G2+B2+D3:4 | C3+E3+G3:4 | G2+B2+D3:4 | C3+G3:4 | G2+B2+D3:4 | C3+E3+G3:4 | G2+B2+D3:2 C3+E3+G3:2'
    + ' | G2+D3:4 | G2+F3:2 C3+G3:2 | G2+F3:2 C3+G3:2 | C3+G3:2 G2+D3:2 | C3+G3:4 | G2+B2+D3:4 | C3+E3+G3:4 | G2+B2+D3:2 C2+C3+G3:2',
  ] },
  { id: 'lullaby', composer: { ru: 'Брамс', en: 'Brahms' }, title: { ru: 'Колыбельная', en: 'Lullaby' }, bpm: 76, ring: 1, voices: [
    'E5:1/2 E5 | G5:2 E5:1/2 E5 | G5:2 E5:1/2 G5 | C6:1 B5:3/2 A5:1/2 | A5:1 G5 D5:1/2 E5 | F5:1 D5 D5:1/2 E5 | F5:2 D5:1/2 F5 | B5:1/2 A5 G5:1 B5 | C6:2 C5:1/2 C5'
    + ' | C6:2 A5:1/2 F5 | G5:2 E5:1/2 C5 | F5:1 G5 A5 | G5:2 C5:1/2 C5 | C6:2 A5:1/2 F5 | G5:2 E5:1/2 C5 | F5:1 E5 D5 | C5:3',
    'r:1 | ' + [C, C, G7, G7, G7, G7, G7, C, F, C, G7, C, F, C, G7, 'C2+C3:1 E3+G3:2'].join(' | '),
  ] },
];
export const REPERTOIRE: readonly Piece[] = REPERTOIRE_SOURCES.map(buildPiece);

/** One set at the piano: the pianist sits for this long, then rests beside it. */
export const PIANIST_SET_MS = 300000;
/** Long enough to step out to the street for a smoke and come back. */
export const PIANIST_REST_MS = 80000;
/** Silence before the first piece and between pieces of a set. */
export const PIECE_GAP_MS = 4000;

/** A small seeded generator, so every guest builds the same programme for the same set. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export type Programme = { piece: number; start: number }[];
const programmes = new Map<number, Programme>();
/** The pieces of set number `set` in order, with their start inside the set: a shuffled list that fills the set. */
export function programme(set: number): Programme {
  const cached = programmes.get(set);
  if (cached) return cached;
  const next = random(set * 2654435761 + 97), order = REPERTOIRE.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [order[i], order[j]] = [order[j]!, order[i]!]; }
  const list: Programme = [];
  let at = PIECE_GAP_MS;
  for (const piece of order) {
    const length = REPERTOIRE[piece]!.ms;
    if (at + length > PIANIST_SET_MS) continue;
    list.push({ piece, start: at }); at += length + PIECE_GAP_MS;
  }
  if (programmes.size > 8) programmes.clear();
  programmes.set(set, list);
  return list;
}
/**
 * The piece due at a wall-clock moment and how far into it, or null between pieces and while the
 * pianist rests. `period` is the pianist's whole route: the set at the piano, the walks and the rest.
 */
export function pianistPieceAt(wallNow: number, period: number): { piece: number; offset: number; set: number; start: number } | null {
  const set = Math.floor(wallNow / period), t = wallNow - set * period;
  if (t >= PIANIST_SET_MS) return null;
  for (const entry of programme(set)) {
    const offset = t - entry.start;
    if (offset >= 0 && offset < REPERTOIRE[entry.piece]!.ms) return { piece: entry.piece, offset, set, start: set * period + entry.start };
  }
  return null;
}
/** How long the pianist stands and bows after each piece, inside the pause before the next one. */
export const BOW_MS = 2600;
/** The bow after a piece: its progress 0..1 and when the piece ended, or null outside a bow. */
export function pianistBowAt(wallNow: number, period: number): { k: number; end: number; piece: number } | null {
  const set = Math.floor(wallNow / period), t = wallNow - set * period;
  for (const entry of programme(set)) {
    const end = entry.start + REPERTOIRE[entry.piece]!.ms, since = t - end;
    if (since >= 0 && since < BOW_MS) return { k: since / BOW_MS, end: set * period + end, piece: entry.piece };
  }
  return null;
}
/** Pieces in three time a couple can dance to. */
export const DANCE_PIECES: ReadonlySet<string> = new Set(['minuet-g', 'lullaby', 'greensleeves']);
/** The record wound up on the gramophone a little after the pianist leaves the bench, until shortly before he is back. */
const RECORD_LEAD_MS = 3000, RECORD_TAIL_MS = 2500;
export function gramophoneRecordAt(wallNow: number, period: number): { piece: number; start: number; end: number; offset: number } | null {
  const set = Math.floor(wallNow / period), t = wallNow - set * period, from = PIANIST_SET_MS + RECORD_LEAD_MS;
  if (t < from || t >= period - RECORD_TAIL_MS) return null;
  const piece = Math.floor(random(set * 40503 + 11)() * REPERTOIRE.length), start = set * period + from;
  const end = Math.min(start + REPERTOIRE[piece]!.ms, set * period + period - RECORD_TAIL_MS);
  return wallNow < end ? { piece, start, end, offset: wallNow - start } : null;
}
