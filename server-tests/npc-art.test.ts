import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { NPC_IDS, npcClipFrames, npcFrame, npcSheetFrames, streetClip, STREET_NPC } from '../src/game/npcArt';
import { streetResidentPose } from '../src/game/StreetResidentActions';
import { STREET_RESIDENTS } from '../src/game/streetDetails';

test('every painted clip shows frames that exist on its sheet, mirrored only where painted facing right', () => {
  for (const id of NPC_IDS) {
    const frames = new Set(npcSheetFrames(id));
    assert(fs.existsSync(`public/assets/floor-life/npc/${id}-v1.png`), id + ' sheet is shipped');
    for (const [clip, names] of npcClipFrames(id)) for (const name of names) assert(frames.has(name), `${id} ${clip}: ${name}`);
    for (const facing of ['down', 'left', 'right', 'up'] as const) for (let time = 0; time < 4000; time += 125) {
      const name = npcFrame(id, 'walk', facing, time);
      assert(frames.has(name.replace(/~left$/, '')), `${id} walk ${facing}: ${name}`);
    }
  }
});

test('carrying staff keep their item in hand on every walking frame', () => {
  for (const id of ['waiter', 'sommelier', 'cleaner', 'gardener', 'janitor', 'lyonya'] as const)
    for (const facing of ['down', 'left', 'right', 'up'] as const)
      for (let time = 0; time < 2000; time += 100) if (id !== 'lyonya' || facing !== 'up') assert(!npcFrame(id, 'walk', facing, time).includes('-step'), `${id} ${facing} walks with the item`);
});

test('street routines reach their painted actions, and a still or talking resident holds one frame', () => {
  for (const person of STREET_RESIDENTS) {
    const npc = STREET_NPC[person.id], seen = new Set<string>();
    for (let time = 0; time < 60000; time += 100) {
      const pose = streetResidentPose(person.id, time, true), clip = streetClip(person.id, pose.action, pose.progress);
      seen.add(clip);
      assert(npcClipFrames(npc).has(clip + '/down') || clip === 'idle', `${person.id} ${pose.action} maps to ${clip}`);
    }
    assert(seen.size >= 4, `${person.id} varies its actions: ${[...seen]}`);
    const still = streetResidentPose(person.id, 1234, false), clip = streetClip(person.id, still.action, still.progress);
    for (let time = 0; time < 5000; time += 250) assert.equal(npcFrame(npc, clip, 'down', time), npcFrame(npc, clip, 'down', 0), `${person.id} holds still`);
  }
});
