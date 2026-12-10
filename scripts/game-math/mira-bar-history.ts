// «Бар Миры»: an accepted rules version 1 round, as the version 1 server stored it.
// The server no longer starts version 1 rounds, so qualification and tests recreate one
// through the store's own settlement path: the pure version 1 replay with fresh draws,
// the store's applyMiraBar and money (one debit, one credit, the final precision receipt
// and its validation) and the same session and request rows. Everything read afterwards
// (replay of the operation, the session list, a restart, the real client) is the current code.
import assert from 'node:assert/strict';
import type { PostgresDatabase } from '../../server/database';
import type { DemoExpansionStore } from '../../server/demoExpansion';
import { MIRA_BAR_GAME, readMiraBar } from '../../src/shared/miraBarRound';
import type { MbRandom } from '../../src/shared/miraBarMath';

export type MiraBarV1Start = { id: string; gameId: typeof MIRA_BAR_GAME; action: 'start'; stakeUnits: string; stakePolicyVersion: 1; settings: Record<string, never> };

/** Stores one settled version 1 round for `op` and returns its draws. The caller compares balances and ledger. */
export async function acceptMiraBarV1Round(store: DemoExpansionStore, db: PostgresDatabase, account: string, op: MiraBarV1Start, draw: MbRandom, now: number) {
  assert.equal(op.gameId, MIRA_BAR_GAME); assert.equal(op.action, 'start'); assert.equal(op.stakePolicyVersion, 1);
  const result = readMiraBar({ version: 1, stakeUnits: op.stakeUnits, draws: [] }, draw);
  const s: any = { id: op.id, gameId: MIRA_BAR_GAME, rulesVersion: 1, state: 'active', stakeUnits: op.stakeUnits, spentUnits: '0', returnedUnits: '0',
    createdAt: now, stakePolicyVersion: 1, settings: op.settings, view: { player: [], dealer: [], community: [], actions: [], phase: 1, ended: false, message: '' } };
  await db.transaction(async () => {
    const credit = Reflect.get(store, 'applyMiraBar').call(store, s, result) as number;
    await db.prepare('INSERT INTO demo_casino_sessions VALUES(?,?,?,?,?,?)').run(account, s.id, s.gameId, s.state, JSON.stringify(s), 0);
    await Reflect.get(store, 'money').call(store, account, s, op.id, Number(op.stakeUnits), credit, 'win');
    await db.prepare('INSERT INTO demo_casino_requests VALUES(?,?,?,?,?)').run(account, op.id, JSON.stringify(op), s.id, now);
  }, { lockKey: 'account:' + account });
  return result;
}
