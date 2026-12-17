import nodemailer from 'nodemailer';
import { readFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import type { EmailCodePurpose } from '../src/shared/authContract';

export type MailMessage = { to: string; subject: string; text: string; html: string };
export type MailerKind = 'smtp' | 'log' | 'file' | 'memory' | 'disabled';
export interface Mailer { readonly kind: MailerKind; send(message: MailMessage): Promise<void> }
export class MailUnavailableError extends Error {}

/** Captures messages in tests; never selected from the environment. */
export class MemoryMailer implements Mailer {
  readonly kind = 'memory' as const;
  readonly sent: MailMessage[] = [];
  failNext = false;
  async send(message: MailMessage) {
    if (this.failNext) { this.failNext = false; throw new Error('Simulated mail failure'); }
    this.sent.push(message);
  }
  lastCode(to?: string) {
    const message = [...this.sent].reverse().find(item => !to || item.to === to);
    return message?.subject.match(/\d{6}/)?.[0];
  }
}

class DisabledMailer implements Mailer {
  readonly kind = 'disabled' as const;
  constructor(readonly reason: string) {}
  async send(): Promise<void> { throw new MailUnavailableError(this.reason); }
}

/** Development only: the code is printed to the server log. */
class LogMailer implements Mailer {
  readonly kind = 'log' as const;
  async send(message: MailMessage) {
    console.info(JSON.stringify({ event: 'mail-preview', to: message.to, subject: message.subject }));
  }
}

/** Development and browser tests: one JSON line per message in a local file. */
class FileMailer implements Mailer {
  readonly kind = 'file' as const;
  constructor(private file: string) {}
  async send(message: MailMessage) {
    await appendFile(this.file, JSON.stringify({ at: Date.now(), to: message.to, subject: message.subject, text: message.text }) + '\n', { mode: 0o600 });
  }
}

class SmtpMailer implements Mailer {
  readonly kind = 'smtp' as const;
  private transport: nodemailer.Transporter;
  constructor(private from: string, options: { host: string; port: number; secure: boolean; user?: string; password?: string }) {
    this.transport = nodemailer.createTransport({
      host: options.host, port: options.port, secure: options.secure, requireTLS: !options.secure,
      auth: options.user ? { user: options.user, pass: options.password ?? '' } : undefined,
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    });
  }
  async send(message: MailMessage) {
    await this.transport.sendMail({ from: this.from, to: message.to, subject: message.subject, text: message.text, html: message.html });
  }
}

function secret(env: NodeJS.ProcessEnv, name: string) {
  const file = env[name + '_FILE']?.trim();
  if (file) return readFileSync(file, 'utf8').trim();
  return env[name]?.trim() || undefined;
}

export function mailerFromEnv(env: NodeJS.ProcessEnv = process.env): Mailer {
  const production = env.NODE_ENV === 'production';
  const transport = env.MAIL_TRANSPORT?.trim() || (production ? 'smtp' : 'log');
  if (transport !== 'smtp') {
    if (production) return new DisabledMailer('MAIL_TRANSPORT must be smtp in production');
    if (transport === 'log') return new LogMailer();
    if (transport === 'file' && env.MAIL_OUTBOX_FILE?.trim()) return new FileMailer(env.MAIL_OUTBOX_FILE.trim());
    return new DisabledMailer('Unsupported MAIL_TRANSPORT or missing MAIL_OUTBOX_FILE');
  }
  const host = env.SMTP_HOST?.trim(), from = env.MAIL_FROM?.trim();
  if (!host || !from) return new DisabledMailer('SMTP_HOST and MAIL_FROM are required');
  const port = Number(env.SMTP_PORT || 465);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return new DisabledMailer('SMTP_PORT is invalid');
  const secure = env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465;
  return new SmtpMailer(from, { host, port, secure, user: env.SMTP_USER?.trim() || undefined, password: secret(env, 'SMTP_PASSWORD') });
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

export function emailCodeMessage(to: string, code: string, purpose: EmailCodePurpose, language: 'ru' | 'en', ttlMinutes: number): MailMessage {
  const en = language === 'en';
  const subject = purpose === 'confirm'
    ? (en ? `Royal confirmation code: ${code}` : `Код подтверждения в Рояле: ${code}`)
    : (en ? `Your Royal sign-in code: ${code}` : `Код входа в Рояль: ${code}`);
  const lead = purpose === 'confirm'
    ? (en ? 'Use this code to confirm the action in Royal.' : 'Введите этот код, чтобы подтвердить действие в Рояле.')
    : (en ? 'Use this code to sign in to Royal.' : 'Введите этот код, чтобы войти в Рояль.');
  const validity = en ? `The code is valid for ${ttlMinutes} minutes and works once.` : `Код действует ${ttlMinutes} минут и подходит один раз.`;
  const ignore = en ? 'If you did not request it, ignore this email. Nobody can sign in without the code.'
    : 'Если вы не запрашивали код, просто проигнорируйте письмо. Без кода войти в аккаунт нельзя.';
  const text = `${lead}\n\n${code}\n\n${validity}\n${ignore}\n`;
  const html = `<!doctype html><html lang="${en ? 'en' : 'ru'}"><body style="margin:0;padding:24px;background:#f4efe6;font-family:Arial,sans-serif;color:#1f1a14">
<div style="max-width:420px;margin:0 auto;background:#fffaf2;border-radius:12px;padding:28px">
<p style="margin:0 0 16px;font-size:16px">${escapeHtml(lead)}</p>
<p style="margin:0 0 16px;font-size:34px;font-weight:bold;letter-spacing:8px">${escapeHtml(code)}</p>
<p style="margin:0 0 8px;font-size:14px">${escapeHtml(validity)}</p>
<p style="margin:0;font-size:13px;color:#6b5f50">${escapeHtml(ignore)}</p>
</div></body></html>`;
  return { to, subject, text, html };
}
