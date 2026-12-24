import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { PictureSet } from '../src/game/pictureSet';

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test('a failed picture is requested again after a growing pause, the loaded ones are not', async t => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const asked: string[] = [], broken = new Set(['b']);
  class FakeImage {
    onload?: () => void; onerror?: () => void; decoding = '';
    set src(url: string) { asked.push(url); queueMicrotask(() => (broken.has(url) ? this.onerror : this.onload)?.()); }
  }
  const image = globalThis.Image;
  globalThis.Image = FakeImage as unknown as typeof Image;
  t.after(() => { mock.timers.reset(); globalThis.Image = image; });

  const pictures = new PictureSet(['a', 'b', 'a']);
  let first = 0, late = 0, gone = 0;
  pictures.load(() => first++);
  const stop = pictures.load(() => gone++);
  await settle();
  assert.deepEqual(asked, ['a', 'b']);
  assert.deepEqual([first, gone, !!pictures.get('a'), !!pictures.get('b'), pictures.get(undefined)], [1, 1, true, false, undefined]);
  stop();

  // Asking again, as the hall does every frame, does not hurry the next request.
  for (let i = 0; i < 100; i++) pictures.load();
  mock.timers.tick(1999); await settle();
  assert.equal(asked.length, 2);
  for (const pause of [1, 4000, 8000, 16000, 30000, 30000]) { mock.timers.tick(pause); await settle(); }
  assert.deepEqual(asked.slice(2), Array(6).fill('b'));
  assert.equal(first, 1, 'nothing new to show');

  broken.clear();
  mock.timers.tick(30000); await settle();
  assert.deepEqual([first, gone, !!pictures.get('b')], [2, 1, true]);
  mock.timers.tick(600000); await settle();
  assert.equal(asked.length, 9);

  // A window opened later gets the pictures that are already here, unless it closed at once.
  pictures.load(() => late++);
  pictures.load(() => late++)();
  await settle();
  assert.equal(late, 1);
});
