import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PostgresDatabase } from '../server/database';
import { DemoWalletStore } from '../server/demoWallet';
import { LiveFreeSpinService } from '../server/progression/freeSpins';
import { ProgressionStore } from '../server/progression/store';
import { BONUS_DAY, LEVEL_BONUSES } from '../src/shared/levelBonuses';
import { DEFAULT_PROGRESSION_POLICY, validProgressionSnapshot, type ProgressionSnapshot } from '../src/shared/progression';

const earned = (snapshot: ProgressionSnapshot, level: number) => snapshot.bonusTrack!.earned.find(row => row.level === level)!;

async function fixture() {
  const db = new PostgresDatabase(':memory:'), accountId = randomUUID();
  await db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY)');
  await db.prepare('INSERT INTO accounts VALUES(?)').run(accountId);
  let time = 1000;
  const now = () => time;
  const store = new ProgressionStore(db, { now });
  const wallet = new DemoWalletStore(db);
  const spins = new LiveFreeSpinService(db, wallet, store, () => 0, now);
  await spins.ready;
  const other = new PostgresDatabase(db.schema, { existingSchema: true });
  const peer = new ProgressionStore(other, { now });
  await peer.ready;
  async function reach(level: number, before = 1, legacy = false) {
    const sourceId = randomUUID(), sourceType = 'paid-game' as const;
    const xp = (n: number) => BigInt(DEFAULT_PROGRESSION_POLICY.levels[n - 1].xp);
    await store.acceptRound({ sourceId, sourceType, accountId, locationId: 'south-park', gameId: 'royal-roulette',
      environment: 'VIRTUAL_USD', fundingSource: 'cash', acceptedAt: now() });
    if (legacy) await db.exec("UPDATE progression_rounds SET context_json=(context_json::jsonb-'bonusVersion')::text WHERE state='pending'");
    const event = { accountId, sourceId, sourceType, paidUnits: String((xp(level) - xp(before)) * 10000n),
      refundedUnits: '0', outcome: 'settled' as const, settledAt: now() };
    await store.recordSettled(event);
    await peer.recordSettled(event);
    const snapshot = await store.snapshot(accountId);
    assert(validProgressionSnapshot(snapshot));
    return snapshot;
  }
  return { db, store, peer, reach, accountId, wallet, spins, advance: (delta: number) => { time += delta; },
    close: async () => { await other.close(); await db.close(); } };
}

test('legacy v3 events never receive retroactive extras, new jumps grant only newly crossed levels', async () => {
  const f = await fixture();
  try {
    const old = await f.reach(5, 1, true);
    assert.deepEqual(old.bonusTrack?.earned, []);
    const current = await f.reach(10, 5);
    assert.deepEqual(current.bonusTrack?.earned.map(b => b.level), [6,7,8,9]);
    assert.deepEqual(current.grants[0], old.grants[0]);
    assert.deepEqual(current.skinGrants![0], old.skinGrants![0]);
    assert.deepEqual(await f.peer.snapshot(f.accountId), current);
    assert((await f.store.audit()).ok);
    await f.db.prepare('DELETE FROM progression_level_bonuses WHERE level=7').run();
    assert(!(await f.store.audit()).ok);
  } finally { await f.close(); }
});

test('one choice across two connections, no early grants, wrong owner, switched plan or repeated payment', async () => {
  const f = await fixture();
  try {
    const before = await f.reach(7), offer = earned(before, 7);
    const balance = await f.wallet.snapshot(f.accountId);
    const report = await f.store.report();
    assert.equal(offer.grant, undefined);
    const spin = { grantId: offer.id, id: randomUUID(), gameId: 'royal-coins' };
    await assert.rejects(f.spins.spin(f.accountId, spin), /reward_unavailable/);
    assert.equal(await f.store.selectBonus(randomUUID(), offer.id, 0), false);
    assert.equal(await f.store.selectBonus(f.accountId, offer.id, 2), false);
    assert.equal(await f.store.selectBonus(f.accountId, earned(before, 3).id, 0), false);
    const result = await Promise.all([f.store.selectBonus(f.accountId, offer.id, 0), f.peer.selectBonus(f.accountId, offer.id, 1)]);
    assert.equal(result.filter(Boolean).length, 1);
    const saved = result.indexOf(true);
    assert(await f.store.selectBonus(f.accountId, offer.id, saved));
    assert.deepEqual(await f.wallet.snapshot(f.accountId), balance);
    const chosen = earned(await f.store.snapshot(f.accountId), 7);
    assert.equal(chosen.choice, saved);
    assert.equal(chosen.grant!.count, saved ? 5 : 10);
    assert.equal(chosen.grant!.stakeUnits, saved ? '200000' : '100000');
    assert.equal((await f.store.report()).expectedCommittedPayoutUnits, report.expectedCommittedPayoutUnits);
    const used = await f.spins.spin(f.accountId, spin);
    assert.equal(used.remaining, chosen.grant!.count - 1);
    assert((await f.spins.spin(f.accountId, spin)).replayed);
    assert(await f.peer.selectBonus(f.accountId, offer.id, saved));
    const after = await f.store.snapshot(f.accountId);
    assert.equal(after.xp, before.xp);
    assert.equal(earned(after, 7).grant!.remaining, used.remaining);
    assert((await f.store.audit()).ok);
  } finally { await f.close(); }
});

test('instalments unlock every 24h, preserve spent spins and catch up once after missing days', async () => {
  const f = await fixture();
  try {
    const before = await f.reach(14), grantId = earned(before, 14).id;
    const spin = { id: randomUUID(), grantId, gameId: 'royal-fruits' };
    assert.equal((await f.spins.spin(f.accountId, spin)).remaining, 0);
    f.advance(BONUS_DAY - 1);
    assert.equal(earned(await f.store.snapshot(f.accountId), 14).grant!.remaining, 0);
    await assert.rejects(f.spins.spin(f.accountId, { ...spin, id: randomUUID() }), /exhausted/);
    f.advance(1);
    const reads = await Promise.all([f.peer.snapshot(f.accountId), f.store.snapshot(f.accountId)]);
    for (const snapshot of reads) {
      assert.equal(earned(snapshot, 14).grant!.remaining, 2);
      assert.equal(earned(snapshot, 13).grant!.remaining, 4);
    }
    f.advance(10 * BONUS_DAY);
    const after = await f.peer.snapshot(f.accountId);
    assert.equal(earned(after, 14).grant!.remaining, 9);
    assert.equal(earned(after, 13).grant!.remaining, 12);
    assert.equal((await f.spins.spin(f.accountId, spin)).remaining, 0);
    assert.equal(earned(await f.store.snapshot(f.accountId), 14).grant!.remaining, 9);
    assert((await f.store.audit()).ok);
    await f.db.prepare('UPDATE progression_rewards SET count=12, remaining=11 WHERE id=?').run(grantId);
    assert(!(await f.store.audit()).ok);
  } finally { await f.close(); }
});

test('a complete track supports every series, preserves the base track and validates option and grant binding', async () => {
  const f = await fixture();
  try {
    const s = await f.reach(100);
    assert.equal(s.bonusTrack?.earned.length, 77);
    assert.equal(s.grants.length, 20);
    assert.equal(s.skinGrants?.length, 20);
    for (const { level, options } of LEVEL_BONUSES) if (options.length === 2)
      assert(await f.store.selectBonus(f.accountId, earned(s, level).id, 0));
    f.advance(5 * BONUS_DAY);
    const full = await f.store.snapshot(f.accountId);
    assert(validProgressionSnapshot(full));
    const report = await f.store.report();
    assert.equal(report.issuedSpins, 845);
    assert.equal(report.expectedUnissuedBonusPayoutUnits, '0');
    assert.equal(report.expectedIssuedPayoutUnits, '6968868000');
    assert((await f.store.audit()).ok);
    for (const mutate of [
      (s: ProgressionSnapshot) => { earned(s, 7).choice = 1; },
      (s: ProgressionSnapshot) => { earned(s, 7).grant!.id = randomUUID(); },
      (s: ProgressionSnapshot) => { earned(s, 9).grant!.stakeUnits = '50000000'; },
      (s: ProgressionSnapshot) => { s.bonusTrack!.earned.push(earned(s, 3)); },
    ]) {
      const bad = structuredClone(full);
      mutate(bad);
      assert(!validProgressionSnapshot(bad));
    }
  } finally { await f.close(); }
});

test('failed automatic and chosen grants roll back the associated XP or selection, then recover once', async () => {
  const f = await fixture();
  try {
    await f.db.exec(`CREATE FUNCTION refuse_bonus() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected bonus failure'; END $$;
      CREATE TRIGGER reject_bonus BEFORE INSERT ON progression_rewards
      FOR EACH ROW WHEN (NEW.milestone_id LIKE 'bonus:%') EXECUTE FUNCTION refuse_bonus()`);
    await assert.rejects(f.reach(7), /injected bonus failure/);
    assert.equal(await f.store.publicLevel(f.accountId), 1);
    assert.equal((await f.db.prepare('SELECT count(*) AS n FROM progression_level_bonuses').get())!.n, 0);
    await f.db.exec('ALTER TABLE progression_rewards DISABLE TRIGGER reject_bonus');
    const before = await f.peer.snapshot(f.accountId);
    assert.deepEqual(before.bonusTrack!.earned.map(b => b.level), [3,6,7]);
    const id = earned(before, 7).id;
    await f.db.exec('ALTER TABLE progression_rewards ENABLE TRIGGER reject_bonus');
    await assert.rejects(f.store.selectBonus(f.accountId, id, 1), /injected bonus failure/);
    assert.equal(earned(await f.peer.snapshot(f.accountId), 7).choice, null);
    await f.db.exec('DROP TRIGGER reject_bonus ON progression_rewards; DROP FUNCTION refuse_bonus()');
    assert(await f.store.selectBonus(f.accountId, id, 0));
    assert.equal(earned(await f.store.snapshot(f.accountId), 7).grant!.remaining, 10);
    assert((await f.store.audit()).ok);
  } finally { await f.close(); }
});
