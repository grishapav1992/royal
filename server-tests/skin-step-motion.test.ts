import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { bodyClip, SKIN_ANIMATIONS, SKIN_ANIMATION_SOURCE, SKIN_FACINGS, WALK_FRAMES } from '../src/shared/skinFormat';
import { cellAlpha, measureStandingLegs } from '../src/game/skinStepMotion';
import { misalignedSkinSheet } from '../tests/fixtures/skin-walk-sheet';

const half = async (png: Buffer) => {
  const { data } = await sharp(png).resize(512, 768).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return new Uint8ClampedArray(data);
};

test('parted legs of every standing row are measured from the hips to the feet', async () => {
  const pixels = await half(await misalignedSkinSheet());
  for (let row = 0; row < 4; row++) {
    const legs = measureStandingLegs(cellAlpha(pixels, 512, 0, row * 192), 128, 192);
    assert(legs, 'row ' + row);
    assert.equal(legs.parted, true);
    // Legs are drawn at x 89 to 167 with a gap at 124 to 132, from the hips at 278 to the feet at 352.
    assert(legs.split > 124 / 256 && legs.split < 132 / 256, 'split ' + legs.split * 256);
    assert(legs.left <= 89 / 256 && legs.right >= 167 / 256);
    assert(legs.top > 250 / 384 && legs.top < 300 / 384, 'hips ' + legs.top * 384);
    assert(Math.abs(legs.bottom - 352 / 384) < 4 / 384);
  }
});

test('touching rounded shoes do not hide the gap between the legs', async () => {
  const ink = '#2b2026';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="384"><circle cx="128" cy="100" r="74" fill="#f1c7a5"/>
    <rect x="88" y="168" width="80" height="118" rx="14" fill="#3f8f6e" stroke="${ink}" stroke-width="4"/>
    <rect x="100" y="282" width="24" height="58" fill="#30415e" stroke="${ink}" stroke-width="4"/><rect x="132" y="282" width="24" height="58" fill="#30415e" stroke="${ink}" stroke-width="4"/>
    <rect x="94" y="336" width="32" height="14" rx="6" fill="#5a3a22" stroke="${ink}" stroke-width="3"/><rect x="130" y="336" width="32" height="14" rx="6" fill="#5a3a22" stroke="${ink}" stroke-width="3"/></svg>`;
  const { data } = await sharp(Buffer.from(svg)).resize(128, 192).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const legs = measureStandingLegs(cellAlpha(new Uint8ClampedArray(data), 128, 0, 0), 128, 192);
  assert(legs); assert.equal(legs.parted, true);
  assert(Math.abs(legs.top * 384 - 286) < 6, 'hips ' + legs.top * 384);
  assert(Math.abs(legs.split * 256 - 128) < 3);
});

test('a skirt without a gap is measured as one swinging hem', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="384"><circle cx="128" cy="100" r="64" fill="#eab398"/>
    <path d="M96 160h64l40 190H56z" fill="#a33352"/></svg>`;
  const { data } = await sharp(Buffer.from(svg)).resize(128, 192).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const legs = measureStandingLegs(cellAlpha(new Uint8ClampedArray(data), 128, 0, 0), 128, 192);
  assert(legs); assert.equal(legs.parted, false);
  assert(legs.bottom - legs.top > .1 && legs.bottom - legs.top < .3);
  // The hem spans x 56 to 200 at the bottom, wider than the shoes.
  assert(legs.left <= 70 / 256 && legs.right >= 186 / 256, `hem ${legs.left * 256} to ${legs.right * 256}`);
});

test('an empty or tiny cell has no legs to move', () => {
  const pixels = new Uint8ClampedArray(128 * 192 * 4);
  assert.equal(measureStandingLegs(cellAlpha(pixels, 128, 0, 0), 128, 192), null);
});

test('every walking cycle moves: front and back always step in code, profiles use usable drawn steps', () => {
  for (const facing of SKIN_FACINGS) for (const drawnStepUsable of [true, false]) {
    const cycle = Array.from({ length: WALK_FRAMES }, (_, frame) => bodyClip(facing, frame, false, drawnStepUsable));
    const profile = facing === 'left' || facing === 'right';
    if (profile && drawnStepUsable) {
      assert.deepEqual(cycle.map(c => c.pose), [0, 1, 1, 0, 2, 2]);
      assert(cycle.every(c => c.step === 'drawn'));
      continue;
    }
    assert(cycle.every(c => c.pose === 0 && c.step === 'procedural'), facing);
    const signature = cycle.map(c => `${c.lift.left},${c.lift.right},${c.sway}`);
    // Contact frames 0 and 3 stand; each other frame differs from its neighbours.
    for (let frame = 0; frame < WALK_FRAMES; frame++) assert.notEqual(signature[frame], signature[(frame + 1) % WALK_FRAMES], `${facing} ${frame}`);
    assert(cycle[1].lift.left > 0 && cycle[4].lift.right > 0, 'Each leg lifts once per cycle');
    assert.equal(cycle.filter(c => c.lift.left > 0 && c.lift.right > 0).length, 0, 'Never both feet in the air');
  }
});

test('seated, game and idle frames keep their poses', () => {
  assert.equal(bodyClip('down', 6, false, true).pose, 0);
  assert.equal(bodyClip('down', 6, false, true).step, 'none');
  assert.equal(bodyClip('left', 10, true, true).pose, 3);
  for (const frame of [28, 35, 41]) assert.equal(bodyClip('right', frame, true, true).pose, 3);
  assert(bodyClip('down', 37, true, true).bounce < 0, 'Win bounces');
});

test('seats, drinks, cabinets and slides always show the character on foot', () => {
  for (const animation of SKIN_ANIMATIONS) {
    assert.equal(SKIN_ANIMATION_SOURCE[animation].walk, 'body');
    assert.equal(SKIN_ANIMATION_SOURCE[animation].mounted, animation === 'idle' || animation === 'walk' ? 'mount' : 'body');
  }
});
