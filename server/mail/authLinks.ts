import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { AuthError } from '../accounts';
import { PostgresDatabase } from '../database';
import { applySchemaMigration } from '../database-migrations';
import type { AuthLetter, SendAuthLetter } from './authApi';

const minute = 60_000, hour = 60 * minute;
/** A letter works for ten minutes: the code of a new account and the link for a new password alike. */
const lifetime = 10 * minute;
const codeAttempts = 5;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
/** Six digits are guessed from a plain hash at once, so a stored code is salted and slow to check. */
const derive = (code: string, salt: string) => new Promise<Buffer>((resolve, reject) => {
  scrypt(code, salt, 32, { N: 16384, r: 8, p: 1 }, (error, key) => error ? reject(error) : resolve(key));
});
export const expiredLink = () => new AuthError(400, 'Ссылка недействительна или устарела. Запроси новое письмо.', 'link_expired');
const invalidCode = () => new AuthError(400, 'Код неверный или устарел. Проверь его или запроси новый.', 'signup_code_invalid');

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
    ] })).then(() => applySchemaMigration(this.db, { id: 'auth-signup-codes-v1', statements: [
      // signup_hash now holds "salt:key" of a code. The links sent before the update stop working.
      'ALTER TABLE auth_mail_requests ADD COLUMN failed INTEGER NOT NULL DEFAULT 0',
      "UPDATE auth_mail_requests SET signup_hash=NULL,cancel_hash=NULL WHERE kind='signup'",
      'CREATE TABLE auth_signup_proofs(account_id TEXT PRIMARY KEY, address_hash TEXT NOT NULL, verified_at BIGINT NOT NULL)',
    ] }));
  }

  private async issue(kind: AuthLetter['kind'], email: string, beforeSend?: () => void): Promise<{ letter?: AuthLetter; issuedAt: number; retryAt: number; kept?: boolean } | undefined> {
    await this.ready;
    const key = digest(email);
    return this.db.transaction(async () => {
      const now = this.now();
      const account = await this.db.prepare('SELECT id FROM accounts WHERE email=?').get(email);
      if (kind === 'signup' ? !!account : !account) return;
      const row = await this.db.prepare('SELECT * FROM auth_mail_requests WHERE kind=? AND address_hash=?').get(kind, key);
      const current = row && row.window_start + hour > now ? row : undefined;
      // Five wrong guesses end a code, so the next letter does not wait for the minute.
      if (row && row.issued_at + minute > now && row.failed < codeAttempts) return { issuedAt: row.issued_at, retryAt: row.issued_at + minute };
      if (current && current.sent >= 5) {
        const retryAt = current.window_start + hour;
        // The last code can still be entered although no new letter will be sent.
        if (kind === 'recovery' || (current.signup_hash && current.issued_at + lifetime > now && current.failed < codeAttempts))
          return { issuedAt: current.issued_at, retryAt, kept: true };
        throw new AuthError(429, 'Слишком много писем. Попробуй позже.', 'mail_limited', retryAt);
      }
      beforeSend?.();
      const code = randomInt(1_000_000).toString().padStart(6, '0'), salt = randomBytes(16).toString('hex');
      await this.db.prepare('DELETE FROM auth_mail_requests WHERE window_start<=? AND issued_at<=?').run(now - hour, now - lifetime);
      await this.db.prepare(`INSERT INTO auth_mail_requests(kind,address_hash,issued_at,window_start,sent,signup_hash,failed)
        VALUES(?,?,?,?,?,?,0) ON CONFLICT(kind,address_hash) DO UPDATE SET issued_at=excluded.issued_at,
        window_start=excluded.window_start,sent=excluded.sent,signup_hash=excluded.signup_hash,failed=0`)
        .run(kind, key, now, current?.window_start ?? now, (current?.sent ?? 0) + 1,
          kind === 'signup' ? salt + ':' + (await derive(code, salt)).toString('hex') : null);
      const sent = { issuedAt: now, retryAt: now + minute };
      if (kind === 'signup') return { ...sent, letter: { kind, email, code } };
      const token = randomBytes(32).toString('hex');
      // AccountStore.resetPassword consumes this same grant under the same email lock and revokes sessions.
      await this.db.prepare(`INSERT INTO password_recovery(account_id,issued_at,code_expires,reset_hash,reset_expires)
        VALUES(?,?,0,?,?) ON CONFLICT(account_id) DO UPDATE SET code_hash=NULL,code_expires=0,failed_codes=0,
        issued_at=excluded.issued_at,reset_hash=excluded.reset_hash,reset_expires=excluded.reset_expires`)
        .run(account!.id, now, digest(token), now + lifetime);
      return { ...sent, letter: { kind, email, token } };
    }, { lockKey: (kind === 'signup' ? 'signup-code:' + key : 'email:' + email) });
  }

  private async deliver(letter: AuthLetter, issuedAt: number) {
    try { await this.send(letter); }
    catch {
      console.error(JSON.stringify({ event: 'auth-mail-failed', kind: letter.kind }));
      // A late failure cannot cancel a newer letter.
      if (letter.kind === 'signup') {
        await this.db.prepare(`UPDATE auth_mail_requests SET signup_hash=NULL,issued_at=0
          WHERE kind='signup' AND address_hash=? AND issued_at=?`).run(digest(letter.email), issuedAt);
      } else {
        await this.db.prepare(`DELETE FROM password_recovery WHERE account_id=(SELECT id FROM accounts WHERE email=?) AND reset_hash=?`)
          .run(letter.email, digest(letter.token));
      }
      throw new AuthError(503, 'Не удалось отправить письмо. Попробуй ещё раз.', 'mail_failed');
    }
  }

  /** Sends a code to a new address, or keeps the previous one for a minute. Answers when another letter may be asked for
   * and whether the hour has no letters left, so that only the last code works. */
  async signup(rawEmail: unknown, beforeSend: () => void) {
    const request = await this.issue('signup', address(rawEmail), beforeSend);
    if (request?.letter) await this.deliver(request.letter, request.issuedAt);
    return { retryAt: request?.retryAt, kept: !!request?.kept };
  }

  /** Return the same answer for all addresses, without waiting for the provider. */
  async recovery(rawEmail: unknown) {
    const request = await this.issue('recovery', address(rawEmail));
    if (request?.letter) void this.deliver(request.letter, request.issuedAt).catch(error => {
      if (!(error instanceof AuthError)) console.error('Auth mail cleanup failed');
    });
  }

  /** The account appears only with the right code. Five wrong ones end the code, and a new letter is needed. */
  async confirm<T extends { account: { id: string } }>(rawEmail: unknown, code: unknown, create: (email: string) => Promise<T>) {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw invalidCode();
    const email = address(rawEmail), key = digest(email);
    await this.ready;
    const result = await this.db.transaction(async () => {
      const row = await this.db.prepare(`SELECT signup_hash FROM auth_mail_requests WHERE kind='signup' AND address_hash=?
        AND signup_hash IS NOT NULL AND issued_at>? AND failed<? AND NOT EXISTS (SELECT 1 FROM accounts WHERE email=?)`)
        .get(key, this.now() - lifetime, codeAttempts, email);
      if (!row) return;
      const [salt, expected] = (row.signup_hash as string).split(':');
      if (!timingSafeEqual(await derive(code, salt), Buffer.from(expected, 'hex'))) {
        await this.db.prepare("UPDATE auth_mail_requests SET failed=failed+1 WHERE kind='signup' AND address_hash=?").run(key);
        return;
      }
      await this.db.prepare("DELETE FROM auth_mail_requests WHERE kind='signup' AND address_hash=?").run(key);
      // A rejected password or address limit rolls back consumption of the code.
      const created = await create(email);
      await this.db.prepare('INSERT INTO auth_signup_proofs(account_id,address_hash,verified_at) VALUES(?,?,?)')
        .run(created.account.id, key, this.now());
      return created;
    }, { lockKey: 'signup-code:' + key });
    // Thrown outside the transaction: a wrong attempt has to stay counted.
    if (!result) throw invalidCode();
    return result;
  }

  async close() { await this.db.close(); }
}
