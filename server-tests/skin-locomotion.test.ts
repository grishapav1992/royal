import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import express from 'express';
import { PostgresDatabase } from '../server/database';
import { DemoWalletStore } from '../server/demoWallet';
import { CommonSkinPayments } from '../server/skinPayments';
import { SkinStudioStore } from '../server/skinStudio';
import { FreeSkinGenerations } from '../server/progression/skinGenerations';
import { ProgressionStore } from '../server/progression/store';
import { normalizeMountSheet, skinMountPrompt, SkinQualityError } from '../server/skinImages';
import { installSkinStudio } from '../server/skinStudioRoutes';
import { saveDemoUnits } from '../server/demoWalletAmounts';
import { LOCOMOTION_UNLOCK_LEVEL, MOUNT_BASELINE, MOUNT_SHEET, mountClip, skinManifest } from '../src/shared/skinFormat';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';

/** Twelve rider groups, 4 rows by 3 columns of 512 by 256; `shortMove` lowers one moving pose. */
async function mountSheet(options: { shortMove?: number; loose?: boolean } = {}) {
  const cells = Array.from({ length: 12 }, (_, i) => {
    const row = Math.floor(i / 3), side = row === 1 || row === 2, width = side ? 300 : 150;
    const drop = options.shortMove === i ? 80 : 0, x = i % 3 * 512 + 256, y = row * 256;
    // A body with a rider's head, and wheels that touch it or, when loose, float a little below.
    const wheelY = options.loose ? 228 : 214;
    return `<circle cx="${x}" cy="${y + 60 + drop}" r="34" fill="#f2c59a"/><rect x="${x - width / 2}" y="${y + 90 + drop}" width="${width}" height="${110 - drop}" fill="#335577"/>
      <circle cx="${x - width / 3}" cy="${y + wheelY}" r="14" fill="#222"/><circle cx="${x + width / 3}" cy="${y + wheelY}" r="14" fill="#222"/>`;
  }).join('');
  return sharp(Buffer.from(`<svg width="1536" height="1024" xmlns="http://www.w3.org/2000/svg">${cells}</svg>`)).png().toBuffer();
}

async function fixture(withMount = true) {
  const db = new PostgresDatabase(':memory:');
  await db.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY,skin BIGINT DEFAULT 0,appearance JSONB); INSERT INTO accounts(id) VALUES ('alice'),('bob')");
  const wallet = new DemoWalletStore(db); await wallet.ready; await saveDemoUnits(db, 'alice', 5_000_000);
  const progression = new ProgressionStore(db, { now: () => 1000 }); await progression.ready;
  const rights = new FreeSkinGenerations(db, progression.ready); await rights.ready;
  const paid = new CommonSkinPayments(db, wallet.ready);
  const body = Buffer.from('body sheet'), mount = await normalizeMountSheet(await mountSheet());
  let bodies = 0, mounts = 0, failMount = false;
  const images = { available: () => true, generate: async () => { bodies++; return body; },
    ...(withMount ? { generateMount: async (_prompt: string, locomotion: string) => { mounts++; if (failMount) throw new SkinQualityError('Mount figure too small'); assert.notEqual(locomotion, 'walk'); return mount; } } : {}) };
  const store = new SkinStudioStore(db, { skinPurchase: async (account, id, action, terms) => {
    const job = await db.prepare('SELECT reward_grant_id FROM skin_jobs WHERE id=?').get(id);
    return job?.reward_grant_id ? rights.skinPurchase(account, id, action) : paid.skinPurchase(account, id, action, terms);
  } }, images, () => true, () => {}, rights.ready, () => 1000, undefined, rights);
  await store.ready;
  const earn = async () => {
    const sourceId = randomUUID();
    await progression.acceptRound({ sourceType: 'paid-game', sourceId, accountId: 'alice', locationId: 'south-park', gameId: 'royal-coins', environment: 'VIRTUAL_USD', fundingSource: 'cash', acceptedAt: 1000 });
    await progression.recordSettled({ sourceType: 'paid-game', sourceId, accountId: 'alice', paidUnits: '65960000', refundedUnits: '0', settledAt: 1100, outcome: 'settled' });
    await progression.processPending();
    return (await rights.available('alice'))[0].id;
  };
  const setLevel = (level: number) => db.prepare("UPDATE progression_players SET level=? WHERE account_id='alice'").run(level);
  return { db, store, rights, mount, earn, setLevel, bodies: () => bodies, mounts: () => mounts, failMount: (value = true) => { failMount = value; } };
}

test('a mount sheet is normalized to the body baseline with one shared scale', async () => {
  const sheet = await normalizeMountSheet(await mountSheet({ loose: true }));
  const meta = await sharp(sheet).metadata();
  assert.equal(meta.width, MOUNT_SHEET.width); assert.equal(meta.height, MOUNT_SHEET.height);
  const { data } = await sharp(sheet).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = (x: number, y: number) => data[(y * MOUNT_SHEET.width + x) * 4 + 3];
  for (let row = 0; row < 4; row++) for (let column = 0; column < 3; column++) {
    let bottom = -1, top = -1;
    for (let y = 0; y < MOUNT_SHEET.cellHeight; y++) for (let x = 0; x < MOUNT_SHEET.cellWidth; x += 2) {
      if (alpha(column * 512 + x, row * MOUNT_SHEET.cellHeight + y) > 32) { if (top < 0) top = y; bottom = y; }
    }
    assert(Math.abs(bottom - (MOUNT_BASELINE - 1)) <= 1, `cell ${row}:${column} rests on the baseline, got ${bottom}`);
    assert(bottom - top > 150, 'the group fills its cell');
  }
  await assert.rejects(normalizeMountSheet(await mountSheet({ shortMove: 4 })), SkinQualityError);
  await assert.rejects(normalizeMountSheet(Buffer.from('not a png')));
  assert.match(skinMountPrompt('Ковбой', 'ride', 0, 2), /RIDES an animal/);
  assert.match(skinMountPrompt('Ковбой', 'drive', 1, 2), /1536 pixels wide by 1024 pixels tall/);
});

test('mount motion never stands still while travelling and a floating object bobs while waiting', () => {
  for (const locomotion of ['ride', 'drive', 'hover'] as const) {
    const frames = [0, 1, 2, 3, 4, 5].map(frame => mountClip(locomotion, frame));
    assert(new Set(frames.map(f => f.pose)).size === 2, locomotion + ' alternates two moving poses');
    assert(frames.every(f => f.pose !== 0));
  }
  assert.notEqual(mountClip('hover', 6).bounce, mountClip('hover', 7).bounce);
  assert.equal(mountClip('drive', 6).pose, 0);
  assert.deepEqual(skinManifest({ format: 2, locomotion: 'ride' }), { format: 2, locomotion: 'ride' });
  assert.equal(skinManifest({ format: 1, locomotion: 'ride' }), null);
  assert.equal(skinManifest({ format: 2, locomotion: 'teleport' }), null);
});

test('travel options open at levels 10, 20 and 30 and only with a free level reward', async () => {
  const f = await fixture();
  try {
    const grant = await f.earn();
    const request = (locomotion?: string, rewardGrantId: string | undefined = grant) => ({ id: randomUUID(), prompt: 'Ковбой', ...(rewardGrantId ? { rewardGrantId } : {}), ...(locomotion ? { locomotion } : {}) });
    await f.setLevel(9);
    const snapshot = await f.store.snapshot('alice');
    assert.equal(snapshot.travel?.level, 9);
    assert.deepEqual(snapshot.travel?.options.map(o => [o.id, o.unlocked]), [['walk', true], ['ride', false], ['drive', false], ['hover', false]]);
    await assert.rejects(f.store.create('alice', request('ride')), /с 10 уровня/);
    await assert.rejects(f.store.create('alice', request('ride', '')), /только для бесплатной генерации/);
    await assert.rejects(f.store.create('alice', request('teleport')), /Неизвестный способ/);
    assert.equal((await f.rights.available('alice'))[0].remaining, 1, 'a refused option keeps the reward');
    await f.setLevel(20);
    await assert.rejects(f.store.create('alice', request('hover')), /с 30 уровня/);
    const order = request('drive');
    await f.store.create('alice', order);
    await assert.rejects(f.store.create('alice', { ...order, locomotion: 'ride' }), /Нельзя изменить/);
    await f.store.create('alice', order);
    await f.store.tick();
    const ready = await f.store.snapshot('alice');
    assert.equal(ready.job?.state, 'ready'); assert.equal(ready.job?.locomotion, 'drive');
    assert.equal(f.bodies(), 2); assert.equal(f.mounts(), 2);
    const [variant] = ready.job!.variants;
    assert.equal(variant.locomotion, 'drive');
    assert.deepEqual((await f.store.asset(variant.id, 'alice', 'manifest')) && (await f.store.asset(variant.id, 'alice', 'manifest') as { manifest: unknown }).manifest, { format: 2, locomotion: 'drive' });
    assert.equal(await f.store.asset(variant.id, 'bob', 'mount'), null, 'a candidate stays private');
    await f.store.choose('alice', order.id, variant.id);
    const mount = await f.store.asset(variant.id, undefined, 'mount') as { image: Buffer; public: boolean };
    assert(mount.public); assert(mount.image.equals(f.mount));
    assert.equal((await f.store.snapshot('alice')).wardrobe[0].locomotion, 'drive');
    assert.equal(LOCOMOTION_UNLOCK_LEVEL.hover, 30);
  } finally { await f.db.close(); }
});

test('a failed mount sheet returns the free generation and keeps old outfits walking', async () => {
  const f = await fixture();
  try {
    const grant = await f.earn(); await f.setLevel(10); f.failMount();
    await f.store.create('alice', { id: randomUUID(), prompt: 'Рыцарь', rewardGrantId: grant, locomotion: 'ride' });
    for (let i = 0; i < 3; i++) await f.store.tick();
    const failed = await f.store.snapshot('alice');
    assert.equal(failed.job?.state, 'failed'); assert.match(failed.job!.error, /забраковал/);
    assert.equal((await f.rights.available('alice'))[0].remaining, 1, 'the reward is back');
    assert.equal(await f.db.prepare('SELECT count(*) AS n FROM generated_skins').get().then(r => Number(r?.n)), 0);
    // An outfit from before the migration has no mount and reads as walking.
    await f.db.exec("INSERT INTO skin_jobs(id,account_id,theme,prompt,state,created_at,selected_id) VALUES ('old-job','bob','south-park','x','selected',1,'00000000-0000-4000-8000-000000000001');"
      + " INSERT INTO generated_skins(id,job_id,variant,image) VALUES ('00000000-0000-4000-8000-000000000001','old-job',0,'\\x00')");
    assert.deepEqual((await f.store.asset('00000000-0000-4000-8000-000000000001', undefined, 'manifest') as { manifest: unknown }).manifest, { format: 1, locomotion: 'walk' });
    assert.equal(await f.store.asset('00000000-0000-4000-8000-000000000001', undefined, 'mount'), null);
  } finally { await f.db.close(); }
});

test('a server without mount drawing refuses travel options and keeps the reward', async () => {
  const f = await fixture(false);
  try {
    const grant = await f.earn(); await f.setLevel(30);
    await assert.rejects(f.store.create('alice', { id: randomUUID(), prompt: 'Маг', rewardGrantId: grant, locomotion: 'hover' }), /не умеет рисовать/);
    assert.equal((await f.rights.available('alice'))[0].remaining, 1);
  } finally { await f.db.close(); }
});

test('the manifest and mount routes follow the body sheet access rules', async () => {
  const f = await fixture();
  const app = express();
  await installSkinStudio(app, f.store, async token => token === 'alice' ? { account: { id: 'alice', skin: 0 } } : null, false);
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
  const port = (server.address() as { port: number }).port;
  const headers = { Cookie: 'royal_session=alice', [WALLET_ACCOUNT_HEADER]: 'alice', 'Content-Type': 'application/json' };
  try {
    const grant = await f.earn(); await f.setLevel(30);
    const order = { id: randomUUID(), prompt: 'Маг', rewardGrantId: grant, locomotion: 'hover' };
    const post = await fetch(`http://127.0.0.1:${port}/api/skin-studio/generations`, { method: 'POST', headers, body: JSON.stringify(order) });
    assert.equal(post.status, 200);
    await f.store.tick();
    const [variant] = (await f.store.snapshot('alice')).job!.variants;
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/skin-studio/assets/${variant.id}/manifest`)).status, 404, 'a candidate needs its owner');
    const manifest = await fetch(`http://127.0.0.1:${port}/api/skin-studio/assets/${variant.id}/manifest`, { headers });
    assert.equal(manifest.status, 200); assert.equal(manifest.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await manifest.json(), { format: 2, locomotion: 'hover' });
    const mount = await fetch(`http://127.0.0.1:${port}/api/skin-studio/assets/${variant.id}/mount`, { headers });
    assert.equal(mount.status, 200); assert.equal(mount.headers.get('content-type'), 'image/png');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/skin-studio/assets/${randomUUID()}/mount`)).status, 404);
  } finally { server.close(); await f.db.close(); }
});
