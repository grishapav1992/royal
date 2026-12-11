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

test('the pianist bows after each piece and the gramophone plays only while he rests', async () => {
  const { BOW_MS, PIANIST_SET_MS, PIANIST_REST_MS, PIECE_GAP_MS, REPERTOIRE, gramophoneRecordAt, pianistBowAt, pianistPieceAt, programme } = await import('../src/game/pianistRepertoire.ts');
  const period = PIANIST_SET_MS + PIANIST_REST_MS + 4000;
  assert.ok(BOW_MS < PIECE_GAP_MS, 'the bow fits in the pause between pieces');
  for (let set = 0; set < 12; set++) for (const entry of programme(set)) {
    const end = set * period + entry.start + REPERTOIRE[entry.piece]!.ms;
    assert.equal(pianistBowAt(end - 1, period), null);
    assert.equal(pianistBowAt(end + 10, period)?.piece, entry.piece);
    assert.equal(pianistPieceAt(end + 10, period), null, 'no piece sounds during the bow');
    assert.equal(pianistBowAt(end + BOW_MS + 1, period), null);
  }
  for (let set = 0; set < 12; set++) {
    const base = set * period;
    assert.equal(gramophoneRecordAt(base + PIANIST_SET_MS - 1, period), null, 'silent while he plays');
    const record = gramophoneRecordAt(base + PIANIST_SET_MS + 5000, period);
    assert.ok(record, 'a record plays during the rest');
    assert.ok(record.end <= base + period, 'the record stops before the next set');
    assert.equal(gramophoneRecordAt(base + period - 100, period), null);
    assert.deepEqual(gramophoneRecordAt(base + PIANIST_SET_MS + 5000, period), record, 'every guest hears the same record');
  }
});

test('the pianist evening: breaks, drinks, and a blackout after too many', async () => {
  const { BLACKOUT_DRINKS, EVENING_SETS, blackoutPhaseAt, drunkSlip, pianistNight, playedBowAt, playedPieceAt } = await import('../src/game/pianistNight.ts');
  const { REPERTOIRE: pieces, PIANIST_SET_MS: SET, programme: list } = await import('../src/game/pianistRepertoire.ts');
  const kinds = new Set<string>();
  let blackouts = 0;
  for (let set = 1000; set < 1400; set++) {
    const night = pianistNight(set);
    kinds.add(night.break);
    assert.deepEqual(pianistNight(set), night, 'every guest sees the same evening');
    assert.ok(night.drunk >= 0 && night.drunk <= BLACKOUT_DRINKS);
    const before = pianistNight(set - 1);
    if (night.blackout) {
      blackouts++;
      assert.equal(night.drunk, BLACKOUT_DRINKS, 'he passes out only after enough drinks');
      assert.equal(night.break, 'street', 'and goes out for air afterwards, not to the bar');
      if ((set + 1) % EVENING_SETS) assert.equal(pianistNight(set + 1).drunk, 0, 'he is sober again after being sick');
      assert.ok(night.blackout.sleepAt < night.blackout.wakeAt - 20000 && night.blackout.wakeAt < SET);
    } else if (set % EVENING_SETS === 0) assert.equal(night.drunk, 0, 'each evening starts sober');
    else if (before.break === 'bar' && !before.blackout) assert.equal(night.drunk, Math.min(BLACKOUT_DRINKS, before.drunk + 1), 'a drink at the bar shows in the next set');
  }
  assert.deepEqual([...kinds].sort(), ['bar', 'rest', 'smoke', 'street', 'stretch', 'toilet']);
  assert.ok(blackouts >= 15 && blackouts <= 70, `blackouts in 400 sets: ${blackouts}`);

  const period = 400000;
  let set = 1000; while (!pianistNight(set).blackout) set++;
  const blackout = pianistNight(set).blackout!, base = set * period;
  assert.equal(playedPieceAt(base + blackout.sleepAt - 1, period)?.piece, blackout.piece, 'he plays until his head drops');
  assert.equal(playedPieceAt(base + blackout.sleepAt + 1, period), null, 'and the piece breaks off');
  for (const entry of list(set)) if (entry.start > blackout.sleepAt) assert.equal(playedPieceAt(base + entry.start + 10, period), null, 'no more pieces after he falls asleep');
  const late = list(set).find(entry => entry.start + pieces[entry.piece]!.ms > blackout.sleepAt);
  if (late) assert.equal(playedBowAt(base + late.start + pieces[late.piece]!.ms + 10, period), null, 'no bow for the broken piece');
  assert.deepEqual(['fall', 'sleep', 'rise', 'stagger', 'sick', 'sorry'].map(phase => phase), [
    blackoutPhaseAt(base + blackout.sleepAt + 10, period)?.phase, blackoutPhaseAt(base + blackout.sleepAt + 5000, period)?.phase,
    blackoutPhaseAt(base + blackout.wakeAt + 100, period)?.phase, blackoutPhaseAt(base + blackout.wakeAt + 3000, period)?.phase,
    blackoutPhaseAt(base + blackout.wakeAt + 8000, period)?.phase, blackoutPhaseAt(base + SET - 100, period)?.phase,
  ]);
  assert.equal(blackoutPhaseAt(base + SET + 10, period), null);

  // Wrong notes: none sober, more the more he has drunk, and the same for everyone.
  const rate = (drunk: number) => { let wrong = 0; for (let i = 0; i < 4000; i++) { const slip = drunkSlip(7, 3, i, drunk); if (slip.shift || slip.skip) wrong++; } return wrong / 4000; };
  assert.equal(rate(0), 0);
  assert.ok(rate(1) > .04 && rate(1) < rate(2) && rate(2) < rate(3) && rate(3) < .5, [rate(1), rate(2), rate(3)].join(' '));
  assert.deepEqual(drunkSlip(9, 2, 40, 2), drunkSlip(9, 2, 40, 2));
});
