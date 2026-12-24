import { randomUUID } from 'node:crypto';
import type { DatabaseRow, PostgresDatabase } from '../database';
import { BONUS_DAY, LEVEL_BONUSES, LEVEL_BONUS_VERSION, bonusAt, planCount, unlockedSpins, type SpinPlan } from '../../src/shared/levelBonuses';
import { DEFAULT_PROGRESSION_POLICY, PROGRESSION_CURRENCY, PROGRESSION_LOCATION, type BonusTrack, type ProgressionGrant } from '../../src/shared/progression';
import { freeSpinRewardHandler } from './handlers';

const scope = PROGRESSION_CURRENCY + ':' + PROGRESSION_LOCATION;
const version = LEVEL_BONUS_VERSION;
export const supportsBonuses = (key: string, policy: string) => key === scope && policy === 'location-levels-v3';

export async function initializeBonuses(db: PostgresDatabase) {
  await db.exec(`ALTER TABLE progression_xp ADD COLUMN IF NOT EXISTS bonus_xp_after TEXT;
    CREATE TABLE IF NOT EXISTS progression_level_bonuses(
      id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES progression_xp(id),
      account_id TEXT NOT NULL, scope TEXT NOT NULL, level BIGINT NOT NULL CHECK(level BETWEEN 1 AND 100),
      version TEXT NOT NULL, choice BIGINT CHECK(choice IN (0,1)), created_at BIGINT NOT NULL,
      UNIQUE(account_id,scope,level))`);
  const definition = JSON.stringify({ version, poolId: 'royal-slots-v1', interval: BONUS_DAY, offers: LEVEL_BONUSES });
  await db.prepare('INSERT INTO progression_policies VALUES(?,?,?) ON CONFLICT DO NOTHING').run(scope, version, definition);
  const stored = await db.prepare('SELECT definition FROM progression_policies WHERE scope=? AND version=?').get(scope, version);
  if (stored?.definition !== definition) throw Error('Published level bonus program changed without version');
}

function issue(db: PostgresDatabase, id: string, accountId: string, level: number, createdAt: number, plan: SpinPlan) {
  return freeSpinRewardHandler.issue(db, { id, accountId, level, createdAt, milestoneId: 'bonus:' + level,
    policyVersion: version, locationId: PROGRESSION_LOCATION, environment: PROGRESSION_CURRENCY },
  { kind: 'free_spins', poolId: 'royal-slots-v1', stakeUnits: plan.stakeUnits, count: plan.days[0] });
}

/** Called in the same transaction as the XP entry. An unchosen offer has no spendable rights. */
export async function earnBonuses(db: PostgresDatabase, account: string, source: string, before: number, after: number, now: number) {
  for (const { level, options } of LEVEL_BONUSES) {
    if (level <= before || level > after) continue;
    const id = randomUUID(), automatic = options.length === 1;
    await db.prepare('INSERT INTO progression_level_bonuses(id,source_id,account_id,scope,level,version,choice,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, source, account, scope, level, version, automatic ? 0 : null, now);
    if (automatic) await issue(db, id, account, level, now, options[0]);
  }
}

/** The server-issued offer UUID is the idempotency key. A repeat cannot change the chosen plan. */
export async function chooseBonus(db: PostgresDatabase, account: string, id: string, choice: number) {
  return db.transaction(async () => {
    const row = await db.prepare('SELECT * FROM progression_level_bonuses WHERE account_id=? AND scope=? AND id=? AND version=? FOR UPDATE')
      .get(account, scope, id, version);
    const offer = row && bonusAt(row.level);
    if (!row || !offer || offer.options.length < 2 || !Number.isInteger(choice) || !offer.options[choice]) return false;
    if (row.choice !== null) return row.choice === choice;
    await db.prepare('UPDATE progression_level_bonuses SET choice=? WHERE id=?').run(choice, id);
    await issue(db, id, account, row.level, row.created_at, offer.options[choice]);
    return true;
  });
}

/** Release all due instalments on the next read. Increment the live balance, preserving concurrent uses. */
export async function readBonuses(db: PostgresDatabase, account: string, now: number, readOnly: boolean): Promise<BonusTrack> {
  const rows = await db.prepare(`SELECT b.*,r.count FROM progression_level_bonuses b LEFT JOIN progression_rewards r ON r.id=b.id
    WHERE b.account_id=? AND b.scope=? ORDER BY b.level`).all(account, scope);
  const earned: BonusTrack['earned'] = [];
  for (const row of rows) {
    if (row.version !== version) throw Error('Unsupported level bonus version');
    const { id, level, choice, created_at: createdAt } = row;
    const plan = bonusAt(level)?.options[choice];
    if (plan && !readOnly && plan.days.length > 1) {
      const due = unlockedSpins(plan, createdAt, now);
      if (due > row.count) await db.prepare(`UPDATE progression_rewards SET remaining=remaining+(?-count),count=?
        WHERE id=? AND account_id=? AND policy_version=? AND count<?`).run(due, due, id, account, version, due);
    }
    earned.push({ id, level, choice, createdAt });
  }
  return { version, earned };
}

export function assignGrants(rows: DatabaseRow[], track?: BonusTrack) {
  const grants: ProgressionGrant[] = [];
  for (const g of rows) {
    const grant: ProgressionGrant = { id: g.id, ...(g.pool_id ? { poolId: g.pool_id } : { gameId: g.game_id }),
      count: Number(g.count), remaining: Number(g.remaining), stakeUnits: g.nominal_units, level: Number(g.level), currency: g.currency };
    if (g.policy_version !== version) grants.push(grant);
    else {
      const earned = track?.earned.find(b => b.id === grant.id);
      if (!earned) throw Error('Missing level bonus');
      earned.grant = grant;
    }
  }
  return grants;
}

export async function bonusLiability(db: PostgresDatabase) {
  const rows = await db.prepare(`SELECT b.level,b.choice,r.count FROM progression_level_bonuses b
    LEFT JOIN progression_rewards r ON r.id=b.id WHERE b.scope=?`).all(scope);
  let outstanding = 0n;
  for (const row of rows) {
    // All choices have identical total nominal value.
    const plan = bonusAt(row.level)!.options[row.choice ?? 0];
    outstanding += BigInt(planCount(plan) - Number(row.count ?? 0)) * BigInt(plan.stakeUnits);
  }
  return String(outstanding * 97n / 100n);
}

/** Reconstruct crossings from pinned events, including jumps over several rewards. */
export async function auditBonuses(db: PostgresDatabase, now: number) {
  const sources = await db.prepare(`SELECT x.*,r.context_json FROM progression_xp x JOIN progression_rounds r ON r.id=x.id
    WHERE x.scope=? AND x.bonus_xp_after IS NOT NULL`).all(scope);
  const expected = new Map<string, string>();
  const key = (account: string, level: number) => JSON.stringify([account, level]);
  let errors = 0;
  for (const row of sources) {
    if (JSON.parse(row.context_json).bonusVersion !== version || !supportsBonuses(row.scope, row.policy_version)) errors++;
    const after = BigInt(row.bonus_xp_after), before = after - BigInt(row.xp);
    for (const { level } of LEVEL_BONUSES) {
      const threshold = BigInt(DEFAULT_PROGRESSION_POLICY.levels[level - 1].xp);
      if (before < threshold && threshold <= after) expected.set(key(row.account_id, level), row.id);
    }
  }
  const bonuses = await db.prepare('SELECT * FROM progression_level_bonuses WHERE scope=?').all(scope);
  const grants = await db.prepare("SELECT * FROM progression_rewards WHERE policy_version=? OR milestone_id LIKE 'bonus:%'").all(version);
  const byId = new Map(grants.map(row => [row.id, row]));
  for (const b of bonuses) {
    const offer = bonusAt(b.level), grant = byId.get(b.id), k = key(b.account_id, b.level);
    if (!offer || b.version !== version || expected.get(k) !== b.source_id) errors++;
    expected.delete(k);
    if (b.choice === null) {
      if (offer?.options.length !== 2 || grant) errors++;
      continue;
    }
    const plan = offer?.options[b.choice];
    let count = 0;
    if (!plan || !grant || grant.account_id !== b.account_id || grant.level !== b.level || grant.milestone_id !== 'bonus:' + b.level
      || grant.policy_version !== version || grant.currency !== PROGRESSION_CURRENCY || grant.location_id !== PROGRESSION_LOCATION
      || grant.created_at !== b.created_at || grant.pool_id !== 'royal-slots-v1' || grant.game_id !== '' || grant.rules_version !== 1
      || grant.nominal_units !== plan.stakeUnits || grant.count > unlockedSpins(plan, b.created_at, now)
      || !plan.days.some(day => (count += day) === grant.count)) errors++;
    byId.delete(b.id);
  }
  return errors + expected.size + byId.size;
}
