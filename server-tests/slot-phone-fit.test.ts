import assert from 'node:assert/strict';
import test from 'node:test';
import { phoneFitProfile } from '../src/ui/slotKit/SlotPhoneFit';

test('phones held upright get the portrait layout', () => {
  for (const [width, height] of [[314, 514], [369, 499], [387, 798], [434, 902]]) assert.equal(phoneFitProfile(width, height), 'portrait', `${width}x${height}`);
});

test('phones held sideways get the landscape layout', () => {
  for (const [width, height] of [[661, 266], [838, 296], [950, 326]]) assert.equal(phoneFitProfile(width, height), 'landscape', `${width}x${height}`);
});

test('desktop and a sideways tablet keep the usual layout', () => {
  for (const [width, height] of [[980, 666], [1103, 846], [1018, 714]]) assert.equal(phoneFitProfile(width, height, 900), undefined, `${width}x${height}`);
});

test('an upright tablet follows the width chosen by the game', () => {
  assert.equal(phoneFitProfile(762, 970), undefined);
  assert.equal(phoneFitProfile(762, 970, 900), 'portrait');
  assert.equal(phoneFitProfile(744, 785, 900), undefined, 'the host lays this window out wider than tall');
});

test('a window without a size has no layout', () => {
  assert.equal(phoneFitProfile(0, 0), undefined);
});
