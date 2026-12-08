import { PostgresDatabase } from './database';

/** Daily ceilings on paid Mira provider calls. They live in PostgreSQL, so restarts and several processes share them. */
export type MiraBudgetLimits = { accountDaily: number; globalDaily: number };
export type MiraBudgetVerdict = 'ok' | 'account' | 'global';
export interface MiraUsageBudget { consume(accountId: string): Promise<MiraBudgetVerdict> }

const DAY = 86_400_000;
const KEEP_DAYS = 7;

function positiveLimit(raw: string | undefined, fallback: number, name: string) {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = raw.trim();
  if (!/^[1-9]\d{0,6}$/.test(value)) throw new Error(`${name} must be a positive integer`);
  return Number(value);
}

export function miraBudgetLimits(env: NodeJS.ProcessEnv = process.env): MiraBudgetLimits {
  return {
    accountDaily: positiveLimit(env.MIRA_ACCOUNT_DAILY_LIMIT, 200, 'MIRA_ACCOUNT_DAILY_LIMIT'),
    globalDaily: positiveLimit(env.MIRA_GLOBAL_DAILY_LIMIT, 3000, 'MIRA_GLOBAL_DAILY_LIMIT'),
  };
}

/** UTC calendar day, the unit of both ceilings. */
export const miraBudgetDay = (now: number) => new Date(now).toISOString().slice(0, 10);

export class MiraBudget implements MiraUsageBudget {
  private db: PostgresDatabase;
  readonly ready: Promise<void>;
  private nextCleanup = 0;
  constructor(name = 'royal_game', prerequisite: Promise<void> = Promise.resolve(),
    readonly limits: MiraBudgetLimits = miraBudgetLimits(), private now: () => number = Date.now) {
    this.db = new PostgresDatabase(name);
    this.ready = prerequisite.then(() => this.db.transaction(async () => this.db.exec(`
      CREATE TABLE IF NOT EXISTS mira_usage (
        day TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        calls INTEGER NOT NULL CHECK(calls > 0),
        PRIMARY KEY(day, account_id)
      );
      CREATE INDEX IF NOT EXISTS mira_usage_account ON mira_usage(account_id);`)));
  }
  /** Reserves one provider call before it is made. A refused call is not counted. */
  async consume(accountId: string): Promise<MiraBudgetVerdict> {
    await this.ready;
    const now = this.now(), day = miraBudgetDay(now);
    // One lock for the whole budget: Mira calls are rare and the global sum must not race.
    const verdict = await this.db.transaction(async () => {
      const mine = Number((await this.db.prepare('SELECT calls FROM mira_usage WHERE day=? AND account_id=?').get(day, accountId))?.calls ?? 0);
      if (mine >= this.limits.accountDaily) return 'account' as const;
      const total = Number((await this.db.prepare('SELECT COALESCE(SUM(calls),0) AS total FROM mira_usage WHERE day=?').get(day))?.total ?? 0);
      if (total >= this.limits.globalDaily) return 'global' as const;
      await this.db.prepare(`INSERT INTO mira_usage(day,account_id,calls) VALUES (?,?,1)
        ON CONFLICT(day,account_id) DO UPDATE SET calls=mira_usage.calls+1`).run(day, accountId);
      if (now >= this.nextCleanup) {
        await this.db.prepare('DELETE FROM mira_usage WHERE day<?').run(miraBudgetDay(now - KEEP_DAYS * DAY));
        this.nextCleanup = now + 3_600_000;
      }
      return 'ok' as const;
    }, { lockKey: 'mira-budget' });
    return verdict;
  }
  async close() { await this.ready.catch(() => {}); await this.db.close(); }
}
