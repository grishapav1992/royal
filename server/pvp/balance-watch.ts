import type { PostgresDatabase } from '../database';

type Marks = (accounts: string[]) => Promise<Map<string, string>>;
/** Accounts whose balance for matches is in another place than the shared wallet, with the marks of it (server/cash/duels.ts). */
const others = new WeakMap<PostgresDatabase, Marks>();
export function watchOtherBalance(db: PostgresDatabase, marks: Marks) { others.set(db, marks); }

/** One cheap read shows whose shared balance changed, so an idle hall does not lock and rebuild every wallet each second. */
export async function balanceMarks(db: PostgresDatabase, accounts: string[]) {
  if (!accounts.length) return new Map<string, string>();
  const rows = await db.prepare('SELECT account_id,balance,fraction_units FROM demo_wallets WHERE account_id=ANY(?::text[])').all(accounts);
  const marks = new Map(rows.map(row => [String(row.account_id), row.balance + ':' + row.fraction_units]));
  for (const [account, mark] of await others.get(db)?.(accounts) ?? []) marks.set(account, mark);
  return marks;
}
