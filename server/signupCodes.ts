import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { AuthError } from './accounts';
import { PostgresDatabase } from './database';

export const SIGNUP_CODE_TTL_MS = 10 * 60_000;
export const SIGNUP_CODE_RESEND_MS = 60_000;
export const SIGNUP_CODE_ATTEMPTS = 5;
export const SIGNUP_CODES_PER_HOUR = 5;
const WINDOW_MS = 60 * 60_000;
export const SIGNUP_CODE_REQUIRED_MESSAGE = 'Мы отправили код на почту. Введи его, чтобы создать аккаунт.';
export const SIGNUP_CODE_LIMIT_MESSAGE = 'На эту почту отправлено слишком много кодов. Попробуй позже.';
export const SIGNUP_CODE_INVALID_MESSAGE = 'Код неверный или устарел. Проверь его или запроси новый.';

type StoredCode = { code_hash: string | null; issued_at: number; code_expires: number; failed_codes: number; window_start: number; sent: number };
/** code is present only when a new letter has to be sent. */
export type IssuedCode = { code?: string; issuedAt: number; resendAt: number };

/** The address itself is not stored: it may belong to somebody who never asked for an account. */
const addressKey = (email: string) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
const derive = (code: string, salt: string) => new Promise<Buffer>((resolve, reject) => {
  scrypt(code, salt, 32, { N: 16384, r: 8, p: 1 }, (error, key) => error ? reject(error) : resolve(key));
});

/** One-time codes that prove the address before an account exists. An account appears only after the right code. */
export class SignupCodeStore {
  private db: PostgresDatabase;
  readonly ready: Promise<void>;
  constructor(name = 'royal_game', prerequisite: Promise<void> = Promise.resolve(), private readonly now = () => Date.now()) {
    this.db = new PostgresDatabase(name);
    this.ready = prerequisite.then(() => this.db.transaction(async () => this.db.exec(`
      CREATE TABLE IF NOT EXISTS signup_codes (
        address_hash TEXT PRIMARY KEY, code_hash TEXT, issued_at BIGINT NOT NULL, code_expires BIGINT NOT NULL,
        failed_codes BIGINT NOT NULL DEFAULT 0, window_start BIGINT NOT NULL, sent BIGINT NOT NULL
      );`)));
    // The first request reports a failed start; until then it must not stop the process.
    this.ready.catch(() => {});
  }

  /** Creates a code, or keeps the previous one while it is too early for another letter. beforeLetter may refuse the letter. */
  async issue(email: string, beforeLetter?: () => void): Promise<IssuedCode> {
    await this.ready;
    const key = addressKey(email);
    return this.db.transaction(async () => {
      const now = this.now();
      const row = await this.db.prepare('SELECT * FROM signup_codes WHERE address_hash=?').get(key) as StoredCode | undefined;
      if (row?.code_hash && row.issued_at + SIGNUP_CODE_RESEND_MS > now) return { issuedAt: row.issued_at, resendAt: row.issued_at + SIGNUP_CODE_RESEND_MS };
      const open = row && row.window_start + WINDOW_MS > now ? row : undefined;
      if (open && open.sent >= SIGNUP_CODES_PER_HOUR) {
        const resendAt = open.window_start + WINDOW_MS;
        // The last letter can still be used although no new one will be sent.
        if (open.code_hash && open.code_expires > now && open.failed_codes < SIGNUP_CODE_ATTEMPTS) return { issuedAt: open.issued_at, resendAt };
        throw new AuthError(429, SIGNUP_CODE_LIMIT_MESSAGE, 'signup_code_limited', resendAt);
      }
      beforeLetter?.();
      const code = randomInt(1_000_000).toString().padStart(6, '0'), salt = randomBytes(16).toString('hex');
      const hash = `${salt}:${(await derive(code, salt)).toString('hex')}`;
      await this.db.prepare('DELETE FROM signup_codes WHERE window_start<=? AND code_expires<=?').run(now - WINDOW_MS, now);
      await this.db.prepare(`INSERT INTO signup_codes (address_hash,code_hash,issued_at,code_expires,failed_codes,window_start,sent) VALUES (?,?,?,?,0,?,?)
        ON CONFLICT (address_hash) DO UPDATE SET code_hash=EXCLUDED.code_hash,issued_at=EXCLUDED.issued_at,code_expires=EXCLUDED.code_expires,
          failed_codes=0,window_start=EXCLUDED.window_start,sent=EXCLUDED.sent`)
        .run(key, hash, now, now + SIGNUP_CODE_TTL_MS, open?.window_start ?? now, (open?.sent ?? 0) + 1);
      return { code, issuedAt: now, resendAt: now + SIGNUP_CODE_RESEND_MS };
    }, { lockKey: 'signup-code:' + key });
  }

  /** The letter did not leave: its code stops working and a new one may be requested at once. */
  async cancel(email: string, issuedAt: number) {
    await this.ready;
    await this.db.prepare('UPDATE signup_codes SET code_hash=NULL,sent=GREATEST(sent-1,0) WHERE address_hash=? AND issued_at=? AND code_hash IS NOT NULL')
      .run(addressKey(email), issuedAt);
  }

  /** A right code stays valid until consume(), so a sign-up refused for another reason does not cost a letter. */
  async verify(email: unknown, code: unknown) {
    await this.ready;
    if (typeof email !== 'string' || typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
    const key = addressKey(email);
    return this.db.transaction(async () => {
      const row = await this.db.prepare('SELECT * FROM signup_codes WHERE address_hash=?').get(key) as StoredCode | undefined;
      if (!row?.code_hash || row.code_expires <= this.now() || row.failed_codes >= SIGNUP_CODE_ATTEMPTS) return false;
      const [salt, expected] = row.code_hash.split(':');
      if (timingSafeEqual(await derive(code, salt), Buffer.from(expected, 'hex'))) return true;
      await this.db.prepare('UPDATE signup_codes SET failed_codes=failed_codes+1 WHERE address_hash=?').run(key);
      return false;
    }, { lockKey: 'signup-code:' + key });
  }

  async consume(email: string) { await this.ready; await this.db.prepare('DELETE FROM signup_codes WHERE address_hash=?').run(addressKey(email)); }
  async close() { await this.ready; await this.db.close(); }
}

let shared: SignupCodeStore | undefined;
/** One store for the auth routes of this process. */
export function signupCodes(schema: string, prerequisite: Promise<void>) { return shared ??= new SignupCodeStore(schema, prerequisite); }
