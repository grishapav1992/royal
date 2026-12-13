import { PostgresDatabase } from './database';

/**
 * The player's own statement that they are 18 or older, asked once after the first sign-in.
 * It is a self-declaration, not an identity check. The account record itself is not changed:
 * the statement lives in its own table and leaves with the account.
 */
export const ADULT_STATEMENT_VERSION = 'self-18-v1';

export class AdultConfirmationStore {
  private db: PostgresDatabase;
  readonly ready: Promise<void>;
  constructor(name = 'royal_game', prerequisite: Promise<void> = Promise.resolve()) {
    this.db = new PostgresDatabase(name);
    this.ready = prerequisite.then(() => this.db.transaction(async () => this.db.exec(`
      CREATE TABLE IF NOT EXISTS account_adult_confirmations (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        statement TEXT NOT NULL, confirmed_at BIGINT NOT NULL
      );`)));
  }
  async confirmed(accountId: string) {
    await this.ready;
    return !!(await this.db.prepare('SELECT 1 FROM account_adult_confirmations WHERE account_id=?').get(accountId));
  }
  /** Records the statement once; a repeated confirmation keeps the first time. */
  async confirm(accountId: string, now = Date.now()) {
    await this.ready;
    await this.db.prepare('INSERT INTO account_adult_confirmations(account_id,statement,confirmed_at) VALUES(?,?,?) ON CONFLICT(account_id) DO NOTHING')
      .run(accountId, ADULT_STATEMENT_VERSION, now);
  }
  async close() { await this.ready; await this.db.close(); }
}

let shared: AdultConfirmationStore | undefined;
/** One store for the auth and Mira routes of this process. */
export function adultConfirmations(schema: string, prerequisite: Promise<void>) {
  return shared ??= new AdultConfirmationStore(schema, prerequisite);
}
