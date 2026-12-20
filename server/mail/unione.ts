import type { Mailer, MailMessage } from './transport';

/** The global address: UniOne passes the request to the data centre of the account. */
export const UNIONE_SEND_URL = 'https://api.unione.io/en/transactional/api/v1/email/send.json';
const TIMEOUT_MS = 15000;

/** The service will not deliver to this address. `left` means the person unsubscribed or reported spam there. */
export class MailRejectedError extends Error {
  constructor(reason: string, readonly left: boolean) { super(`UniOne не принял адрес: ${reason}`); }
}

export type UniOneConfig = {
  apiKey: string; from: string; fromName: string;
  /** Support has allowed our own unsubscribe link and letters without click tracking. Until then UniOne rejects these options. */
  ownLetters: boolean;
};

export function uniOneRequest(message: MailMessage, config: UniOneConfig) {
  return { message: {
    recipients: [{ email: message.to }],
    from_email: config.from, from_name: config.fromName, subject: message.subject,
    body: { html: message.html, plaintext: message.text },
    // A promo title may contain braces: the text must go out as written.
    template_engine: 'none', global_language: 'ru',
    ...(config.ownLetters ? { skip_unsubscribe: 1, track_links: 0, track_read: 0, ...(message.headers ? { headers: message.headers } : {}) } : {}),
  } };
}

/**
 * UniOne Web API over HTTPS: the hosting closes the SMTP ports.
 * Errors carry only the codes of the service, never the key, the address or the letter.
 */
export class UniOneMailer implements Mailer {
  readonly kind = 'unione';
  constructor(private config: UniOneConfig, private request: typeof fetch = fetch) {}
  async send(message: MailMessage) {
    let response: Response;
    try {
      response = await this.request(UNIONE_SEND_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-API-KEY': this.config.apiKey },
        body: JSON.stringify(uniOneRequest(message, this.config)) });
    } catch { throw new Error('UniOne не ответил'); }
    const body = await response.json().catch(() => undefined) as { status?: unknown; code?: unknown; failed_emails?: unknown } | undefined;
    // One letter has one recipient, so any refused address is this one.
    const refused = body?.failed_emails && typeof body.failed_emails === 'object' ? Object.values(body.failed_emails)[0] : undefined;
    if (refused !== undefined) {
      const reason = typeof refused === 'string' && /^[a-z_]{1,40}$/.test(refused) ? refused : 'unknown';
      throw new MailRejectedError(reason, reason === 'unsubscribed' || reason === 'complained');
    }
    if (!response.ok || body?.status !== 'success')
      throw new Error(`UniOne: HTTP ${response.status}${Number.isInteger(body?.code) ? `, код ${body!.code}` : ''}`);
  }
}
