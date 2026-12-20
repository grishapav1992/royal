import { createHash, randomBytes } from 'node:crypto';
import { PostgresDatabase, type DatabaseRow } from '../database';
import { applySchemaMigration } from '../database-migrations';
import type { MailSubscriptionState } from '../../src/shared/mailContract';

/** The wording the player agreed to. Change the version together with the text in src/shared/mailContract.ts. */
export const MAIL_STATEMENT_VERSION = 'promo-news-v1';
export const CONFIRM_TTL_MS = 48 * 3600000;
export const CONFIRM_PAUSE_MS = 60000;
export const CONFIRM_DAILY_LIMIT = 5;
const DAY_MS = 24 * 3600000;

export class MailError extends Error { constructor(readonly status: number, message: string, readonly retryIn?: number) { super(message); } }
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const newToken = () => randomBytes(32).toString('hex');
export const isMailToken = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/**
 * SQL condition for an advertising letter: the player said they are 18 or older, agreed to letters and
 * confirmed this very address. `account` is a trusted column expression, never request input.
 */
export const mailAllowedSql = (account: string) => `EXISTS(SELECT 1 FROM account_mail_subscriptions ms
  JOIN account_adult_confirmations ma ON ma.account_id=ms.account_id JOIN accounts mc ON mc.id=ms.account_id
  WHERE ms.account_id=${account} AND ms.state='confirmed' AND ms.email=mc.email)`;

/**
 * Consent to advertising letters with a confirmed address. The account record is not changed.
 * Every step is also kept in a journal: it is the proof of consent a mail service may ask for.
 */
export class MailSubscriptionStore {
  private db: PostgresDatabase;
  readonly ready: Promise<void>;
  constructor(name = 'royal_game', prerequisite: Promise<unknown> = Promise.resolve(), private now: () => number = Date.now) {
    this.db = new PostgresDatabase(name);
    this.ready = prerequisite.then(() => applySchemaMigration(this.db, { id: 'mail-subscriptions-v1', statements: [
      `CREATE TABLE IF NOT EXISTS account_mail_subscriptions(
        account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, email TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('declined','pending','confirmed','unsubscribed')), statement TEXT NOT NULL,
        unsubscribe_token TEXT NOT NULL UNIQUE, confirm_hash TEXT UNIQUE, confirm_expires BIGINT,
        confirm_sent_at BIGINT, confirm_window_at BIGINT, confirm_count INTEGER NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS account_mail_events(
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        event TEXT NOT NULL CHECK(event IN ('declined','requested','confirmed','unsubscribed')),
        email TEXT NOT NULL, statement TEXT NOT NULL, source TEXT NOT NULL, created_at BIGINT NOT NULL)`,
      'CREATE INDEX IF NOT EXISTS account_mail_events_account_v1 ON account_mail_events(account_id,id)',
    ] }));
  }
  private async event(accountId: string, event: string, email: string, source: string) {
    await this.db.prepare('INSERT INTO account_mail_events(account_id,event,email,statement,source,created_at) VALUES(?,?,?,?,?,?)')
      .run(accountId, event, email, MAIL_STATEMENT_VERSION, source, this.now());
  }
  private row(accountId: string) { return this.db.prepare('SELECT * FROM account_mail_subscriptions WHERE account_id=?').get(accountId) as Promise<DatabaseRow | undefined>; }

  async state(accountId: string): Promise<MailSubscriptionState> {
    await this.ready;
    return ((await this.row(accountId))?.state ?? 'none') as MailSubscriptionState;
  }
  async decline(accountId: string, email: string, source: string): Promise<MailSubscriptionState> {
    await this.ready;
    return this.db.transaction(async () => {
      const row = await this.row(accountId);
      if (row?.state === 'declined' || row?.state === 'unsubscribed') return row.state;
      // A player who had subscribed leaves the list; one who never did has simply said no.
      const state = row ? 'unsubscribed' : 'declined';
      await this.db.prepare(`INSERT INTO account_mail_subscriptions(account_id,email,state,statement,unsubscribe_token,updated_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(account_id) DO UPDATE SET state=excluded.state,confirm_hash=NULL,confirm_expires=NULL,updated_at=excluded.updated_at`)
        .run(accountId, email, state, MAIL_STATEMENT_VERSION, newToken(), this.now());
      await this.event(accountId, state, email, source);
      return state;
    }, { lockKey: 'mail:' + accountId });
  }
  /** Records the consent and returns the token for one confirmation letter; undefined when the address is already confirmed. */
  async request(accountId: string, email: string, source: string): Promise<string | undefined> {
    await this.ready;
    const result = await this.db.transaction(async () => {
      const now = this.now(), row = await this.row(accountId);
      if (row?.state === 'confirmed' && row.email === email) return undefined;
      const wait = row?.confirm_sent_at ? Number(row.confirm_sent_at) + CONFIRM_PAUSE_MS - now : 0;
      if (wait > 0) return new MailError(429, 'Письмо уже отправлено. Новое можно запросить через минуту.', Math.ceil(wait / 1000));
      const sameWindow = row?.confirm_window_at && Number(row.confirm_window_at) + DAY_MS > now;
      const count = sameWindow ? Number(row!.confirm_count) : 0;
      if (count >= CONFIRM_DAILY_LIMIT) return new MailError(429, 'Сегодня писем уже достаточно. Попробуй завтра.', Math.ceil((Number(row!.confirm_window_at) + DAY_MS - now) / 1000));
      const token = newToken();
      await this.db.prepare(`INSERT INTO account_mail_subscriptions(account_id,email,state,statement,unsubscribe_token,confirm_hash,confirm_expires,confirm_sent_at,confirm_window_at,confirm_count,updated_at)
        VALUES(?,?,'pending',?,?,?,?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET email=excluded.email,state='pending',statement=excluded.statement,
        confirm_hash=excluded.confirm_hash,confirm_expires=excluded.confirm_expires,confirm_sent_at=excluded.confirm_sent_at,
        confirm_window_at=excluded.confirm_window_at,confirm_count=excluded.confirm_count,updated_at=excluded.updated_at`)
        .run(accountId, email, MAIL_STATEMENT_VERSION, newToken(), digest(token), now + CONFIRM_TTL_MS, now, sameWindow ? row!.confirm_window_at : now, count + 1, now);
      await this.event(accountId, 'requested', email, source);
      return token;
    }, { lockKey: 'mail:' + accountId });
    if (result instanceof MailError) throw result;
    return result;
  }
  /** The letter did not leave: the player may ask again at once. The daily count stays, so failures cannot be used to flood an address. */
  async letterFailed(accountId: string, token: string) {
    await this.ready;
    await this.db.prepare('UPDATE account_mail_subscriptions SET confirm_sent_at=NULL WHERE account_id=? AND confirm_hash=?').run(accountId, digest(token));
  }
  async confirm(token: unknown) {
    await this.ready;
    if (!isMailToken(token)) throw new MailError(400, 'Ссылка неполная. Открой её из письма ещё раз.');
    const found = await this.db.prepare('SELECT account_id FROM account_mail_subscriptions WHERE confirm_hash=?').get(digest(token));
    if (!found) throw new MailError(404, 'Ссылка больше не действует. Запроси новое письмо в настройках игрока.');
    const result = await this.db.transaction(async () => {
      const row = await this.db.prepare(`SELECT s.*,a.email AS current_email FROM account_mail_subscriptions s JOIN accounts a ON a.id=s.account_id
        WHERE s.account_id=? AND s.confirm_hash=?`).get(found.account_id, digest(token));
      // Opening the same letter again after a confirmation is a repeat, not an error.
      if (row?.state === 'confirmed') return undefined;
      if (!row || row.state !== 'pending' || Number(row.confirm_expires) <= this.now() || row.email !== row.current_email)
        return new MailError(404, 'Ссылка больше не действует. Запроси новое письмо в настройках игрока.');
      await this.db.prepare("UPDATE account_mail_subscriptions SET state='confirmed',updated_at=? WHERE account_id=?").run(this.now(), row.account_id);
      await this.event(row.account_id, 'confirmed', row.email, 'letter');
      return undefined;
    }, { lockKey: 'mail:' + found.account_id });
    if (result) throw result;
  }
  /** Works for as long as the account exists, and a repeated request succeeds too. */
  async unsubscribe(token: unknown, source: string) {
    await this.ready;
    if (!isMailToken(token)) throw new MailError(400, 'Ссылка неполная. Открой её из письма ещё раз.');
    const found = await this.db.prepare('SELECT account_id,email FROM account_mail_subscriptions WHERE unsubscribe_token=?').get(token);
    if (!found) throw new MailError(404, 'Подписка по этой ссылке не найдена.');
    await this.decline(found.account_id, found.email, source);
  }
  async close() { await this.ready; await this.db.close(); }
}

let shared: MailSubscriptionStore | undefined;
/** One store for the mail routes and the promo letters of this process. */
export function mailSubscriptions(schema: string, prerequisite: Promise<unknown>) {
  return shared ??= new MailSubscriptionStore(schema, prerequisite);
}
