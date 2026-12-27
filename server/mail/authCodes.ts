import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { AuthError } from '../accounts';
import { PostgresDatabase } from '../database';
import { applySchemaMigration } from '../database-migrations';
import type { SendAuthCode } from './authApi';

const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const lifetime = 10 * minute;
const codeAttempts = 5;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
/** The browser keeps the challenge and the table does not, so the six digits cannot be guessed from a copy of the table. */
const codeHash = (challenge: string, code: string) => digest(challenge + ':' + code);
const invalidCode = () => new AuthError(400, 'Код неверный или устарел. Проверь его или запроси новый.', 'signup_code_invalid');

/**
 * Letters per hour and per day to one address. A browser that signed in to the account before has its own allowance:
 * a stranger who knows the address can use up only the common one, and one network only a part of it. The daily limit also
 * bounds how often a code can be guessed.
 */
const allowances = { common: [10, 24], network: [5, 15], device: [5, 15], admin: [12, 60], payout: [5, 15] } as const;
export type LetterAllowance = Exclude<keyof typeof allowances, 'network'>;
/**
 * admin opens the cabinet, admin-money confirms its money actions, payout:<hash> a withdrawal to one wallet (server/payoutConfirmation.ts):
 * a code of one never serves another.
 */
export type CodeRequest = { purpose: 'sign-in' | 'admin' | 'admin-money' | `payout:${string}`; email: unknown; challenge?: unknown; allowance: LetterAllowance; network?: string };

function address(value: unknown) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || email.includes('\0'))
    throw new AuthError(400, 'Проверь адрес почты.');
  return email;
}
const validChallenge = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** Six-digit codes from letters. A code works only together with the challenge of the browser that asked for it. */
export class AuthCodes {
  private db: PostgresDatabase;
  readonly ready: Promise<void>;
  constructor(schema: string, accountsReady: Promise<void>, private send: SendAuthCode, private now = () => Date.now()) {
    this.db = new PostgresDatabase(schema);
    // The first two migrations served the letters before 25.12.2026. Applied migrations are never edited.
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
    ] })).then(() => applySchemaMigration(this.db, { id: 'auth-email-codes-v1', statements: [
      `CREATE TABLE auth_codes(
        id TEXT PRIMARY KEY, purpose TEXT NOT NULL, address_hash TEXT NOT NULL, code_hash TEXT,
        issued_at BIGINT NOT NULL, failed INTEGER NOT NULL DEFAULT 0)`,
      'CREATE INDEX auth_codes_cleanup_v1 ON auth_codes(issued_at)',
      `CREATE TABLE auth_code_letters(
        address_hash TEXT NOT NULL, allowance TEXT NOT NULL, hour_start BIGINT NOT NULL, hour_sent INTEGER NOT NULL,
        day_start BIGINT NOT NULL, day_sent INTEGER NOT NULL, PRIMARY KEY(address_hash,allowance))`,
      'CREATE INDEX auth_code_letters_cleanup_v1 ON auth_code_letters(day_start)',
    ] }));
  }

  /**
   * Sends a code, or keeps the previous one for a minute. The answer does not say whether the address has an account.
   * `kept`: no more letters for now, only the last code works. beforeSend may throw to refuse a new letter.
   */
  async request({ purpose, email: rawEmail, challenge: rawChallenge, allowance, network }: CodeRequest, beforeSend: () => void = () => {}) {
    const email = address(rawEmail), key = digest(email);
    await this.ready;
    const issued = await this.db.transaction(async () => {
      const now = this.now();
      const known = validChallenge(rawChallenge) ? rawChallenge : undefined;
      const row = known && await this.db.prepare('SELECT * FROM auth_codes WHERE id=? AND purpose=? AND address_hash=?').get(digest(known), purpose, key);
      // Five wrong guesses end a code, and a letter that did not leave has none: the next one does not wait for the minute.
      const alive = row && row.code_hash && row.failed < codeAttempts && row.issued_at + lifetime > now;
      if (alive && row.issued_at + minute > now) return { challenge: known!, retryAt: row.issued_at + minute, kept: false };
      const counters: { name: string; limits: readonly [number, number] }[] = [{ name: allowance, limits: allowances[allowance] }];
      if (allowance === 'common' && network) counters.push({ name: 'network:' + digest(network), limits: allowances.network });
      const used: { name: string; inHour?: any; inDay?: any; retryAt: number }[] = [];
      for (const { name, limits: [hourLimit, dayLimit] } of counters) {
        const row = await this.db.prepare('SELECT * FROM auth_code_letters WHERE address_hash=? AND allowance=?').get(key, name);
        const inHour = row && row.hour_start + hour > now ? row : undefined, inDay = row && row.day_start + day > now ? row : undefined;
        const retryAt: number = inDay && inDay.day_sent >= dayLimit ? inDay.day_start + day : inHour && inHour.hour_sent >= hourLimit ? inHour.hour_start + hour : 0;
        used.push({ name, inHour, inDay, retryAt });
      }
      const retryAt = Math.max(...used.map(counter => counter.retryAt));
      if (retryAt) {
        if (alive) return { challenge: known!, retryAt, kept: true };
        throw new AuthError(429, 'Слишком много писем. Попробуй позже.', 'mail_limited', retryAt);
      }
      beforeSend();
      await this.db.prepare('DELETE FROM auth_codes WHERE issued_at<=?').run(now - lifetime);
      await this.db.prepare('DELETE FROM auth_code_letters WHERE day_start<=?').run(now - day);
      for (const { name, inHour, inDay } of used) await this.db.prepare(`INSERT INTO auth_code_letters(address_hash,allowance,hour_start,hour_sent,day_start,day_sent) VALUES(?,?,?,?,?,?)
        ON CONFLICT(address_hash,allowance) DO UPDATE SET hour_start=excluded.hour_start,hour_sent=excluded.hour_sent,
        day_start=excluded.day_start,day_sent=excluded.day_sent`)
        .run(key, name, inHour?.hour_start ?? now, (inHour?.hour_sent ?? 0) + 1, inDay?.day_start ?? now, (inDay?.day_sent ?? 0) + 1);
      const challenge = row ? known! : randomBytes(32).toString('hex'), code = randomInt(1_000_000).toString().padStart(6, '0');
      await this.db.prepare(`INSERT INTO auth_codes(id,purpose,address_hash,code_hash,issued_at,failed) VALUES(?,?,?,?,?,0)
        ON CONFLICT(id) DO UPDATE SET code_hash=excluded.code_hash,issued_at=excluded.issued_at,failed=0`)
        .run(digest(challenge), purpose, key, codeHash(challenge, code), now);
      return { challenge, retryAt: now + minute, kept: false, code };
    }, { lockKey: 'auth-code:' + key });
    const { code, ...answer } = issued;
    if (code) await this.deliver(email, code, answer.challenge, purpose === 'admin-money' || purpose.startsWith('payout:'));
    return answer;
  }

  private async deliver(email: string, code: string, challenge: string, money: boolean) {
    try { await this.send({ email, code, ...(money ? { money } : {}) }); }
    catch {
      console.error(JSON.stringify({ event: 'auth-mail-failed' }));
      // A late failure cannot cancel a newer letter.
      await this.db.prepare('UPDATE auth_codes SET code_hash=NULL WHERE id=? AND code_hash=?').run(digest(challenge), codeHash(challenge, code));
      throw new AuthError(503, 'Не удалось отправить письмо. Попробуй ещё раз.', 'mail_failed');
    }
  }

  /** Runs `done` once for the right code. Five wrong ones end the code, and a new letter is needed. */
  async confirm<T>({ purpose, email: rawEmail, challenge, code }: { purpose: CodeRequest['purpose']; email: unknown; challenge: unknown; code: unknown },
    done: (email: string) => Promise<T>): Promise<T> {
    const email = address(rawEmail), key = digest(email);
    if (typeof code !== 'string' || !/^\d{6}$/.test(code) || !validChallenge(challenge)) throw invalidCode();
    await this.ready;
    const result = await this.db.transaction(async () => {
      const row = await this.db.prepare(`SELECT id,code_hash FROM auth_codes WHERE id=? AND purpose=? AND address_hash=?
        AND code_hash IS NOT NULL AND issued_at>? AND failed<?`).get(digest(challenge), purpose, key, this.now() - lifetime, codeAttempts);
      if (!row) return;
      if (!timingSafeEqual(Buffer.from(codeHash(challenge, code), 'hex'), Buffer.from(row.code_hash, 'hex'))) {
        await this.db.prepare('UPDATE auth_codes SET failed=failed+1 WHERE id=?').run(row.id);
        return;
      }
      await this.db.prepare('DELETE FROM auth_codes WHERE id=?').run(row.id);
      // A refusal of the limit of new accounts rolls back the use of the code.
      return { value: await done(email) };
    }, { lockKey: 'auth-code:' + key });
    // Thrown outside the transaction: a wrong attempt has to stay counted.
    if (!result) throw invalidCode();
    return result.value;
  }

  /** The owner of the account has shown that the address is theirs. Invitations by email rely on it. */
  async prove(accountId: string, email: string) {
    await this.db.prepare(`INSERT INTO auth_signup_proofs(account_id,address_hash,verified_at) VALUES(?,?,?)
      ON CONFLICT(account_id) DO UPDATE SET address_hash=excluded.address_hash,verified_at=excluded.verified_at`).run(accountId, digest(email), this.now());
  }

  async close() { await this.db.close(); }
}
