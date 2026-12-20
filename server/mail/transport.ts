import { appendFile } from 'node:fs/promises';
import { UniOneMailer } from './unione';

export type MailMessage = { to: string; subject: string; text: string; html: string; headers?: Record<string, string> };
export interface Mailer { readonly kind: string; send(message: MailMessage): Promise<void> }

/** Nothing is sent: the club neither offers a subscription nor takes letters from the queue. */
export class DisabledMailer implements Mailer { readonly kind = 'disabled'; async send(): Promise<void> { throw new Error('mail_disabled'); } }
class LogMailer implements Mailer {
  readonly kind = 'log';
  async send(message: MailMessage) { console.info(JSON.stringify({ event: 'mail-preview', to: message.to, subject: message.subject })); }
}
class FileMailer implements Mailer {
  readonly kind = 'file';
  constructor(private file: string) {}
  async send(message: MailMessage) { await appendFile(this.file, JSON.stringify({ at: Date.now(), ...message }) + '\n', { mode: 0o600 }); }
}
export class MemoryMailer implements Mailer {
  readonly kind = 'memory';
  readonly sent: MailMessage[] = [];
  failNext = false;
  async send(message: MailMessage) {
    if (this.failNext) { this.failNext = false; throw new Error('Simulated mail failure'); }
    this.sent.push(message);
  }
}

/**
 * Letters are off until PROMO_MAIL_TRANSPORT names a service. Production accepts only UniOne, and it is switched on
 * after the service has agreed to casino letters in writing. Incomplete settings leave the letters off, not the club.
 */
export function mailerFromEnv(env: NodeJS.ProcessEnv = process.env): Mailer {
  const transport = env.PROMO_MAIL_TRANSPORT?.trim();
  if (transport === 'unione') {
    const apiKey = env.UNIONE_API_KEY?.trim(), from = env.PROMO_MAIL_FROM?.trim();
    if (apiKey && from && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(from))
      return new UniOneMailer({ apiKey, from, fromName: env.PROMO_MAIL_FROM_NAME?.trim() || 'Клуб «Рояль»', ownLetters: env.UNIONE_OWN_LETTERS?.trim() === 'true' });
    console.error(JSON.stringify({ event: 'mail-misconfigured', need: ['UNIONE_API_KEY', 'PROMO_MAIL_FROM'] }));
    return new DisabledMailer();
  }
  if (env.NODE_ENV === 'production') return new DisabledMailer();
  if (transport === 'log') return new LogMailer();
  if (transport === 'file' && env.PROMO_MAIL_OUTBOX_FILE?.trim()) return new FileMailer(env.PROMO_MAIL_OUTBOX_FILE.trim());
  return new DisabledMailer();
}

/** The site that serves mail.html. Every link in a letter points to this one domain. */
export function mailSiteUrl(env: NodeJS.ProcessEnv = process.env) {
  return (env.ROYAL_MAIL_SITE_URL?.trim() || env.PUBLIC_ORIGIN?.trim() || 'https://royal-park.top').replace(/\/+$/, '');
}

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Tokens travel in the fragment: the browser does not send it to servers or in the Referer header. */
export const confirmPageUrl = (site: string, token: string) => `${site}/mail.html#confirm=${token}`;
export const unsubscribePageUrl = (site: string, token: string) => `${site}/mail.html#unsubscribe=${token}`;
/** RFC 8058 one-click headers: the mail service posts to this address without opening a page. */
export const unsubscribeHeaders = (site: string, token: string): Record<string, string> => ({
  'List-Unsubscribe': `<${site}/api/mail/unsubscribe?token=${token}>`,
  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
});
