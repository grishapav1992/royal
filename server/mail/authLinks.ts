import { createHash, randomBytes } from 'node:crypto';
import { AuthError } from '../accounts';
import { PostgresDatabase } from '../database';
import { applySchemaMigration } from '../database-migrations';
import type { AuthLetter, SendAuthLetter } from './authApi';

const minute = 60_000, hour = 60 * minute;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('hex');
const isToken = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const expiredLink = () => new AuthError(400, 'Ссылка недействительна или устарела. Запроси новое письмо.', 'link_expired');

function address(value: unknown) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || email.includes('\0'))
    throw new AuthError(400, 'Проверь адрес почты.');
  return email;
}

/** Pending registration never reserves an account, stores a password or opts anyone into club letters. */
export class AuthLinks {
  private db: PostgresDatabase;
  readonly ready: Promise<void>;
  constructor(schema: string, accountsReady: Promise<void>, private send: SendAuthLetter, private now = () => Date.now()) {
    this.db = new PostgresDatabase(schema);
    this.ready = accountsReady.then(() => applySchemaMigration(this.db, { id: 'auth-mail-links-v1', statements: [
      `CREATE TABLE IF NOT EXISTS auth_mail_requests(
        kind TEXT NOT NULL, address_hash TEXT NOT NULL, issued_at BIGINT NOT NULL, window_start BIGINT NOT NULL,
        sent INTEGER NOT NULL, signup_hash TEXT, cancel_hash TEXT UNIQUE, PRIMARY KEY(kind,address_hash))`,
      'CREATE INDEX IF NOT EXISTS auth_mail_cleanup_v1 ON auth_mail_requests(window_start)',
    ] }));
  }

  private async issue(kind: AuthLetter['kind'], email: string, beforeSend?: () => void): Promise<AuthLetter | undefined> {
    await this.ready;
    const key = digest(email);
    return this.db.transaction(async () => {
      const now = this.now();
      const account = await this.db.prepare('SELECT id FROM accounts WHERE email=?').get(email);
      if (kind === 'signup' ? !!account : !account) return;
      const row = await this.db.prepare('SELECT * FROM auth_mail_requests WHERE kind=? AND address_hash=?').get(kind, key);
      const current = row && row.window_start + hour > now ? row : undefined;
      if (row && row.issued_at + minute > now) return;
      if (current && current.sent >= 5) {
        if (kind === 'recovery') return;
        throw new AuthError(429, 'Слишком много писем. Попробуй позже.', 'mail_limited', current.window_start + hour);
      }
      beforeSend?.();
      const token = secret(), cancelToken = secret();
      await this.db.prepare('DELETE FROM auth_mail_requests WHERE window_start<=? AND issued_at<=?').run(now - hour, now - 30 * minute);
      await this.db.prepare(`INSERT INTO auth_mail_requests(kind,address_hash,issued_at,window_start,sent,signup_hash,cancel_hash)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(kind,address_hash) DO UPDATE SET issued_at=excluded.issued_at,
        window_start=excluded.window_start,sent=excluded.sent,signup_hash=excluded.signup_hash,cancel_hash=excluded.cancel_hash`)
        .run(kind, key, now, current?.window_start ?? now, (current?.sent ?? 0) + 1,
          kind === 'signup' ? digest(token) : null, kind === 'signup' ? digest(cancelToken) : null);
      if (kind === 'signup') return { kind, email, token, cancelToken };
      // AccountStore.resetPassword consumes this same grant under the same email lock and revokes sessions.
      await this.db.prepare(`INSERT INTO password_recovery(account_id,issued_at,code_expires,reset_hash,reset_expires)
        VALUES(?,?,0,?,?) ON CONFLICT(account_id) DO UPDATE SET code_hash=NULL,code_expires=0,failed_codes=0,
        issued_at=excluded.issued_at,reset_hash=excluded.reset_hash,reset_expires=excluded.reset_expires`)
        .run(account!.id, now, digest(token), now + 10 * minute);
      return { kind, email, token };
    }, { lockKey: kind === 'signup' ? 'signup-link:' + key : 'email:' + email });
  }

  private async deliver(letter: AuthLetter) {
    try { await this.send(letter); }
    catch {
      console.error(JSON.stringify({ event: 'auth-mail-failed', kind: letter.kind }));
      // A late failure cannot cancel a newer link.
      if (letter.kind === 'signup') {
        await this.db.prepare(`UPDATE auth_mail_requests SET signup_hash=NULL,cancel_hash=NULL,issued_at=0
          WHERE kind='signup' AND address_hash=? AND signup_hash=?`).run(digest(letter.email), digest(letter.token));
      } else {
        await this.db.prepare(`DELETE FROM password_recovery WHERE account_id=(SELECT id FROM accounts WHERE email=?) AND reset_hash=?`)
          .run(letter.email, digest(letter.token));
      }
      throw new AuthError(503, 'Не удалось отправить письмо. Попробуй ещё раз.', 'mail_failed');
    }
  }

  async signup(rawEmail: unknown, beforeSend: () => void) {
    const letter = await this.issue('signup', address(rawEmail), beforeSend);
    if (letter) await this.deliver(letter);
  }

  /** Return the same answer for all addresses, without waiting for the provider. */
  async recovery(rawEmail: unknown) {
    const letter = await this.issue('recovery', address(rawEmail));
    if (letter) void this.deliver(letter).catch(error => {
      if (!(error instanceof AuthError)) console.error('Auth mail cleanup failed');
    });
  }

  async confirm<T>(rawEmail: unknown, token: unknown, create: (email: string) => Promise<T>) {
    if (!isToken(token)) throw expiredLink();
    const email = address(rawEmail), key = digest(email);
    await this.ready;
    return this.db.transaction(async () => {
      const removed = await this.db.prepare(`DELETE FROM auth_mail_requests WHERE kind='signup' AND address_hash=?
        AND signup_hash=? AND issued_at>? AND NOT EXISTS (SELECT 1 FROM accounts WHERE email=?)`)
        .run(key, digest(token), this.now() - 30 * minute, email);
      if (!removed.changes) throw expiredLink();
      // A rejected password or address limit rolls back consumption of the link.
      return create(email);
    }, { lockKey: 'signup-link:' + key });
  }

  async cancel(token: unknown) {
    if (!isToken(token)) throw expiredLink();
    await this.ready;
    const result = await this.db.prepare(`UPDATE auth_mail_requests SET signup_hash=NULL,cancel_hash=NULL
      WHERE kind='signup' AND cancel_hash=? AND issued_at>?`).run(digest(token), this.now() - 30 * minute);
    if (!result.changes) throw expiredLink();
  }

  async close() { await this.db.close(); }
}
