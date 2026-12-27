import test from 'node:test';
import assert from 'node:assert/strict';
import { MIRA_FRAMES } from '../src/game/miraFrames';
import { MIRA_ATLASES } from '../src/game/miraAnimation';
import { measureMira } from '../scripts/mira-frames.mjs';

test('the table of Mira poses matches her painted sheets', async () => {
  assert.deepEqual(await measureMira(), MIRA_FRAMES, 'run node --import tsx scripts/mira-frames.mjs after changing a sheet');
  for (const [atlas, spec] of Object.entries(MIRA_ATLASES)) assert.equal(MIRA_FRAMES[atlas as keyof typeof MIRA_FRAMES].frames.length, spec.columns * spec.rows);
});
