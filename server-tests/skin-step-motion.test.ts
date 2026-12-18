import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { bodyClip, GAIT_MOTION, SKIN_GAITS, skinManifest, SKIN_ANIMATIONS, SKIN_ANIMATION_SOURCE, SKIN_FACINGS, WALK_FRAMES } from '../src/shared/skinFormat';
import { cellAlpha, frontStepsUsable, measureStandingLegs } from '../src/game/skinStepMotion';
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

test('a centre notch between touching boots still gives each foot its own lift', () => {
  const alpha = (x: number, y: number) => x >= 36 && x < 92 && y >= 12 && y <= 180
    && !(y === 180 && (x === 63 || x === 64)) ? 255 : 0;
  const legs = measureStandingLegs(alpha, 128, 192);
  assert(legs?.parted);
  assert(legs.feet, 'a visible sole can turn on each boot');
  assert(Math.abs(legs.split - .5) < .01);
  assert((legs.bottom - legs.top) * 192 >= 20);
});

test('a pair of wheels or a cane next to one boot must not receive soles', () => {
  for (const [left, right] of [[13, 13], [45, 43], [27, 8]]) {
    const alpha = (x: number, y: number) => y >= 12 && y <= 180 && x >= 12 && x <= 115
      && (y < 168 || x < 12 + left || x > 115 - right) ? 255 : 0;
    const legs = measureStandingLegs(alpha, 128, 192);
    assert(legs);
    assert(!legs.feet);
  }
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

test('every walking cycle moves: usable drawn steps in every direction, otherwise steps in code', () => {
  for (const facing of SKIN_FACINGS) for (const drawnStepUsable of [true, false]) {
    const cycle = Array.from({ length: WALK_FRAMES }, (_, frame) => bodyClip(facing, frame, false, drawnStepUsable));
    if (drawnStepUsable) {
      assert.deepEqual(cycle.map(c => c.pose), [0, 1, 1, 0, 2, 2]);
      assert(cycle.every(c => c.step === 'drawn'));
      assert(cycle[1].bounce < 0 && cycle[0].bounce === 0, 'Drawn steps bob on the raised foot');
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

/** One cell of 128 by 192 with a head, a body and two legs whose feet sit at the given x positions. */
async function legsCell(feet: [number, number], raised = -1) {
  const legs = feet.map((x, i) => `<line x1="${i ? 74 : 54}" y1="120" x2="${x}" y2="${i === raised ? 170 : 180}" stroke="#335" stroke-width="12"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="192"><circle cx="64" cy="40" r="28" fill="#f2c59a"/><rect x="44" y="66" width="40" height="56" fill="#b34"/>${legs}</svg>`;
  const { data } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return cellAlpha(new Uint8ClampedArray(data), 128, 0, 0);
}
test('drawn front and back steps are used only while the feet stay under the hips', async () => {
  const standing = await legsCell([54, 74]);
  assert.equal(frontStepsUsable([standing, await legsCell([54, 74], 0), await legsCell([54, 74], 1)], 128, 192), true, 'a knee lift in place');
  assert.equal(frontStepsUsable([standing, await legsCell([54, 74], 0), await legsCell([54, 54])], 128, 192), true, 'one planted foot under a high knee');
  assert.equal(frontStepsUsable([standing, await legsCell([30, 98]), await legsCell([54, 74], 1)], 128, 192), false, 'legs spread apart');
  assert.equal(frontStepsUsable([standing, await legsCell([74, 54]), await legsCell([54, 74], 1)], 128, 192), false, 'crossed shins land in the same band');
  assert.equal(frontStepsUsable([standing, await legsCell([84, 100]), await legsCell([54, 74], 1)], 128, 192), false, 'both feet thrown to one side');
});

test('front and back steps need alternating support even when the feet fit the standing width', async () => {
  const standing = await legsCell([54, 74]);
  const a = await legsCell([54, 74], 0), b = await legsCell([54, 74], 1);
  const usable = (first: typeof a, second: typeof a) => frontStepsUsable([standing, first, second], 128, 192);
  assert(usable(a, b) && usable(b, a), 'either foot can lead');
  assert(!usable(standing, standing), 'standing poses repeated');
  assert(!usable(a, standing), 'one step missing');
  assert(!usable(await legsCell([50, 70]), await legsCell([58, 78])), 'two flat feet slide from side to side');
  assert(!usable(a, await legsCell([53, 72], 0)), 'similar steps with the same leg raised');
  assert(!usable(await legsCell([74, 54], 0), await legsCell([74, 54], 1)), 'crossing shins with alternating support');
  assert(!frontStepsUsable([standing, a], 128, 192), 'incomplete pair');
});

test('each gait changes the rhythm in code and keeps every walking frame moving', () => {
  const peak = (gait: typeof SKIN_GAITS[number]) => Math.min(...[0, 1, 2, 3, 4, 5].map(frame => bodyClip('down', frame, false, true, gait).bounce));
  assert(peak('march') < peak('normal') * 1.5, 'a march lifts the body higher');
  assert(peak('bounce') < peak('march'), 'skipping hops highest');
  assert(peak('shuffle') > peak('normal'), 'a shuffle barely rises');
  assert(bodyClip('down', 1, false, true, 'sneak').crouch > 0, 'a sneak crouches');
  assert(Math.abs(bodyClip('down', 1, false, true, 'waddle').sway) > .05, 'a waddle rocks side to side');
  assert(bodyClip('down', 6, false, true, 'float').bounce < -1, 'a floating outfit hovers while it waits');
  assert.notEqual(bodyClip('down', 6, false, true, 'dance').sway, bodyClip('down', 7, false, true, 'dance').sway, 'a dancer sways while waiting');
  assert.equal(bodyClip('down', 6, false, true, 'normal').bounce, 0);
  assert.equal(bodyClip('down', 10, true, true, 'float').bounce, 0, 'seated poses ignore the gait');
  for (const gait of SKIN_GAITS) {
    const cycle = [0, 1, 2, 3, 4, 5].map(frame => JSON.stringify(bodyClip('left', frame, false, true, gait)));
    for (let frame = 0; frame < 6; frame++) if (frame % 3) assert.notEqual(cycle[frame], cycle[0], gait + ' ' + frame);
    assert(GAIT_MOTION[gait].cadence > .5 && GAIT_MOTION[gait].cadence < 1.5);
  }
  assert.deepEqual(skinManifest({ format: 1, locomotion: 'walk', gait: 'march' }), { format: 1, locomotion: 'walk', gait: 'march' });
  assert.equal(skinManifest({ format: 1, locomotion: 'walk', gait: 'moonwalk' }), null);
});
