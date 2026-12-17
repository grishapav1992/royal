import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PostgresDatabase } from './database';
import { emailCodeMessage, MailUnavailableError, type Mailer } from './mail';
import {
  EMAIL_CODE_MAX_ATTEMPTS, EMAIL_CODE_PATTERN, EMAIL_CODE_RESEND_MS, EMAIL_CODE_TTL_MS, EMAIL_CODES_PER_EMAIL_HOUR, EMAIL_CODES_PER_IP_HOUR,
  type EmailCodePurpose, type EmailCodeSent,
} from '../src/shared/authContract';

const HOUR = 60 * 60 * 1000;
export class EmailCodeError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterMs?: number) { super(message); }
}
type Failure = { status: number; message: string; retryAfterMs?: number };
type SendRequest = { email: string; purpose: EmailCodePurpose; ip: string; language?: 'ru' | 'en'; accountId?: string };
type VerifyRequest = { email: string; code: unknown; purpose: EmailCodePurpose; accountId?: string };

/**
 * One-time six-digit codes delivered by email. Codes are stored as HMAC digests,
 * only the newest code per address and purpose is usable, and every limit is kept
 * in PostgreSQL so restarts and several processes share it.
 */
export class EmailCodes {
  private secretValue?: Promise<Buffer>;
  private nextCleanup = 0;
  private warnedUnavailable = false;
  constructor(private db: PostgresDatabase, readonly ready: Promise<void>, readonly mailer: Mailer,
    private hourlyLimit = Number(process.env.AUTH_EMAIL_HOURLY_LIMIT || 300)) {}

  get available() { return this.mailer.kind !== 'disabled'; }

  private secret(): Promise<Buffer> {
    this.secretValue ??= (async () => {
      const configured = process.env.AUTH_CODE_SECRET?.trim();
      if (configured) return Buffer.from(configured, 'utf8');
      await this.ready;
      await this.db.prepare('INSERT INTO auth_settings(name,value) VALUES(?,?) ON CONFLICT(name) DO NOTHING').run('email-code-secret', randomBytes(32).toString('hex'));
      const row = await this.db.prepare('SELECT value FROM auth_settings WHERE name=?').get('email-code-secret');
      return Buffer.from(String(row!.value), 'hex');
    })();
    this.secretValue.catch(() => { this.secretValue = undefined; });
    return this.secretValue;
  }

  private async digest(scope: string, value: string) {
    return createHmac('sha256', await this.secret()).update(scope + ':' + value).digest('hex');
  }

  async send(request: SendRequest, now = Date.now()): Promise<EmailCodeSent> {
    await this.ready;
    if (!this.available) {
      if (!this.warnedUnavailable) { this.warnedUnavailable = true; console.error(JSON.stringify({ event: 'email-code-mail-unavailable' })); }
      throw new EmailCodeError(503, 'Вход по почте временно недоступен. Попробуй позже.');
    }
    await this.cleanup(now);
    const ipHash = await this.digest('ip', request.ip || 'unknown');
    const id = randomUUID(), code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const codeHash = await this.digest('code:' + id, code);
    const outcome = await this.db.transaction(async (): Promise<Failure | undefined> => {
      const last = await this.db.prepare('SELECT created_at FROM auth_email_codes WHERE email=? AND purpose=? ORDER BY created_at DESC LIMIT 1').get(request.email, request.purpose);
      if (last && now - Number(last.created_at) < EMAIL_CODE_RESEND_MS) {
        return { status: 429, message: 'Код уже отправлен. Новый можно запросить через минуту.', retryAfterMs: Number(last.created_at) + EMAIL_CODE_RESEND_MS - now };
      }
      const perEmail = await this.db.prepare('SELECT count(*)::int AS count,min(created_at) AS oldest FROM auth_email_codes WHERE email=? AND created_at>?').get(request.email, now - HOUR);
      if (Number(perEmail!.count) >= EMAIL_CODES_PER_EMAIL_HOUR) {
        return { status: 429, message: 'Слишком много писем на этот адрес. Попробуй позже.', retryAfterMs: Number(perEmail!.oldest) + HOUR - now };
      }
      const perIp = await this.db.prepare('SELECT count(*)::int AS count,min(created_at) AS oldest FROM auth_email_codes WHERE ip_hash=? AND created_at>?').get(ipHash, now - HOUR);
      if (Number(perIp!.count) >= EMAIL_CODES_PER_IP_HOUR) {
        return { status: 429, message: 'Слишком много запросов кода. Попробуй позже.', retryAfterMs: Number(perIp!.oldest) + HOUR - now };
      }
      const total = await this.db.prepare('SELECT count(*)::int AS count FROM auth_email_codes WHERE created_at>?').get(now - HOUR);
      if (Number(total!.count) >= this.hourlyLimit) return { status: 503, message: 'Сейчас слишком много запросов. Попробуй через несколько минут.' };
      await this.db.prepare('UPDATE auth_email_codes SET consumed_at=? WHERE email=? AND purpose=? AND consumed_at IS NULL').run(now, request.email, request.purpose);
      await this.db.prepare(`INSERT INTO auth_email_codes(id,email,purpose,account_id,code_hash,ip_hash,created_at,expires)
        VALUES(?,?,?,?,?,?,?,?)`).run(id, request.email, request.purpose, request.accountId ?? null, codeHash, ipHash, now, now + EMAIL_CODE_TTL_MS);
      return undefined;
    }, { lockKey: 'auth-email:' + request.email });
    if (outcome) throw new EmailCodeError(outcome.status, outcome.message, outcome.retryAfterMs);
    try {
      await this.mailer.send(emailCodeMessage(request.email, code, request.purpose, request.language ?? 'ru', EMAIL_CODE_TTL_MS / 60000));
    } catch (error) {
      // An undelivered code must not block an immediate retry or count against the address.
      await this.db.prepare('DELETE FROM auth_email_codes WHERE id=?').run(id).catch(() => {});
      console.error(JSON.stringify({ event: 'email-code-send-failed', reason: error instanceof MailUnavailableError ? 'unavailable' : 'transport' }));
      throw new EmailCodeError(503, 'Не удалось отправить письмо. Попробуй ещё раз.');
    }
    return { ok: true, resendAfterMs: EMAIL_CODE_RESEND_MS, expiresInMs: EMAIL_CODE_TTL_MS };
  }

  /** Consumes the newest matching code or throws. A wrong guess is recorded even though the request fails. */
  async verify(request: VerifyRequest, now = Date.now()): Promise<void> {
    if (typeof request.code !== 'string' || !EMAIL_CODE_PATTERN.test(request.code.trim())) throw new EmailCodeError(400, 'Введи 6 цифр из письма.');
    const code = request.code.trim();
    await this.ready;
    const failure = await this.db.transaction(async (): Promise<Failure | undefined> => {
      const row = await this.db.prepare(`SELECT id,code_hash,attempts,expires,account_id FROM auth_email_codes
        WHERE email=? AND purpose=? AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1`).get(request.email, request.purpose);
      if (!row || Number(row.expires) <= now || (request.purpose === 'confirm' && row.account_id !== request.accountId)) {
        return { status: 400, message: 'Код устарел или не найден. Запроси новый.' };
      }
      if (Number(row.attempts) >= EMAIL_CODE_MAX_ATTEMPTS) return { status: 429, message: 'Слишком много неверных попыток. Запроси новый код.' };
      const expected = Buffer.from(String(row.code_hash), 'hex'), actual = Buffer.from(await this.digest('code:' + row.id, code), 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        const attempts = Number(row.attempts) + 1;
        await this.db.prepare('UPDATE auth_email_codes SET attempts=?,consumed_at=? WHERE id=?').run(attempts, attempts >= EMAIL_CODE_MAX_ATTEMPTS ? now : null, row.id);
        return attempts >= EMAIL_CODE_MAX_ATTEMPTS
          ? { status: 429, message: 'Слишком много неверных попыток. Запроси новый код.' }
          : { status: 400, message: 'Неверный код. Проверь письмо и попробуй ещё раз.' };
      }
      await this.db.prepare('UPDATE auth_email_codes SET consumed_at=? WHERE id=?').run(now, row.id);
      return undefined;
    }, { lockKey: 'auth-email:' + request.email });
    if (failure) throw new EmailCodeError(failure.status, failure.message, failure.retryAfterMs);
  }

  private async cleanup(now: number) {
    if (now < this.nextCleanup) return;
    this.nextCleanup = now + 60000;
    await this.db.prepare('DELETE FROM auth_email_codes WHERE created_at<=?').run(now - 24 * HOUR);
  }
}
