import test from 'node:test';
import assert from 'node:assert/strict';
import { PIANIST_SET_MS, PIECE_GAP_MS, REPERTOIRE, REPERTOIRE_SOURCES, parseVoice, pianistPieceAt, programme } from '../src/game/pianistRepertoire.ts';

test('every piece has hands of equal length and notes a piano can play', () => {
  assert.ok(REPERTOIRE.length >= 12);
  assert.equal(new Set(REPERTOIRE.map(piece => piece.id)).size, REPERTOIRE.length);
  for (const source of REPERTOIRE_SOURCES) {
    const lengths = source.voices.map((voice, i) => parseVoice(voice, i).beats);
    assert.ok(lengths.every(length => Math.abs(length - lengths[0]!) < 1e-9), `${source.id}: ${lengths.join(' / ')}`);
  }
  for (const piece of REPERTOIRE) {
    const pitches = piece.events.flatMap(event => event.pitches);
    assert.ok(Math.min(...pitches) >= 21 && Math.max(...pitches) <= 108, piece.id);
    assert.ok(piece.ms >= 15000 && piece.ms <= PIANIST_SET_MS / 3, `${piece.id} lasts ${piece.ms} ms`);
    assert.ok(piece.title.ru && piece.title.en && piece.composer.ru && piece.composer.en, piece.id);
  }
});

test('each set is a shuffled programme that fits the time at the bench', () => {
  const firsts = new Set<number>();
  for (let set = 0; set < 40; set++) {
    const list = programme(set);
    assert.deepEqual(programme(set), list);
    assert.ok(list.length >= 4, `set ${set} has ${list.length} pieces`);
    assert.equal(new Set(list.map(entry => entry.piece)).size, list.length);
    for (const [i, entry] of list.entries()) {
      const end = entry.start + REPERTOIRE[entry.piece]!.ms;
      assert.ok(end <= PIANIST_SET_MS);
      if (list[i + 1]) assert.ok(Math.abs(list[i + 1]!.start - end - PIECE_GAP_MS) < 1e-6);
    }
    firsts.add(list[0]!.piece);
  }
  assert.ok(firsts.size >= 8, `only ${firsts.size} different opening pieces`);
});

test('the wall clock gives the same piece to every guest and silence while the pianist rests', () => {
  const period = 349000, set = 7, list = programme(set), second = list[1]!;
  const at = set * period + second.start + 1234;
  const due = pianistPieceAt(at, period)!;
  assert.equal(due.piece, second.piece); assert.equal(due.set, set); assert.ok(Math.abs(due.offset - 1234) < 1e-6);
  assert.equal(pianistPieceAt(set * period + second.start - 1, period), null);
  assert.equal(pianistPieceAt(set * period + PIANIST_SET_MS + 1000, period), null);
});
