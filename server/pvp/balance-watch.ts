import type { PostgresDatabase } from '../database';

/** One cheap read shows whose shared balance changed, so an idle hall does not lock and rebuild every wallet each second. */
export async function balanceMarks(db: PostgresDatabase, accounts: string[]) {
  const rows = accounts.length ? await db.prepare('SELECT account_id,balance,fraction_units FROM demo_wallets WHERE account_id=ANY(?::text[])').all(accounts) : [];
  return new Map(rows.map(row => [String(row.account_id), row.balance + ':' + row.fraction_units]));
}
