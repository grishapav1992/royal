import { randomUUID } from 'node:crypto';

const endpoint = 'https://mail.fresh-royal.xyz:8443/api/v1/email';
const domains = new Set(['royal-park.top', 'royal-club.online', 'fresh-royal.xyz', 'antidron-rf.online']);

// Each key is required. Numbers are maximum lengths in Unicode characters.
const withdrawal = { withdrawalAmount: 64, paymentMethod: 120, withdrawalReference: 128 } as const;
const fields = {
  promo: { promoCode: 100, promoDescription: 1000, promoActivationUrl: 'url', unsubscribeUrl: 'url',
    privacyPolicyUrl: 'url', termsOfUseUrl: 'url' },
  emailVerification: { verificationUrl: 'url', unsubscribeUrl: 'url' },
  passwordRecovery: { passwordResetUrl: 'url' },
  twoFactorAuth: { loginCode: 'code' },
  withdrawalConfirmation: { confirmationCode: 'code' },
  withdrawalPending: withdrawal,
  withdrawalSuccess: withdrawal,
  withdrawalClosed: withdrawal,
  /** Not known to the mail service yet: see docs/support-desk.md. */
  supportReply: { ticketNumber: 32, supportUrl: 'url' },
} as const;

type Templates = typeof fields;
export type EmailMessage = {
  [K in keyof Templates]: { emailType: K; templateData: Record<keyof Templates[K], string> }
}[keyof Templates] & { recipientEmail: string; sendAt?: Date; idempotencyKey?: string };

function template(message: EmailMessage, site: string) {
  const { emailType, templateData } = message;
  if (!Object.hasOwn(fields, emailType) || !templateData || Object.keys(templateData).length !== Object.keys(fields[emailType]).length)
    throw new Error('Invalid mail template');
  const data: Record<string, string> = { senderDomain: new URL(site).hostname };
  for (const [name, rule] of Object.entries(fields[emailType])) {
    const value = (templateData as Record<string, string>)[name];
    if (!Object.hasOwn(templateData, name) || typeof value !== 'string' || !value.trim() ||
        (rule === 'code' && !/^[0-9]{6}$/.test(value)) ||
        (typeof rule === 'number' && [...value].length > rule) ||
        (rule === 'url' && (!value.startsWith(site + '/') || /[\s\\]/.test(value) || [...value].length > 2048)))
      throw new Error('Invalid mail field ' + name);
    data[name] = value;
  }
  return data;
}

/** Server-only. The configured site owns every action link, regardless of the incoming Host header. */
export function emailApiFromEnv(env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch) {
  const key = env.ROYAL_AUTH_MAIL_API_KEY?.trim();
  if (!key && !env.ROYAL_AUTH_MAIL_SITE_URL?.trim()) return;
  if (!key || /\s/.test(key)) throw new Error('Set ROYAL_AUTH_MAIL_API_KEY on the backend');
  const site = (env.ROYAL_AUTH_MAIL_SITE_URL?.trim() || 'https://royal-park.top').replace(/\/+$/, '');
  if (!site.startsWith('https://') || !domains.has(site.slice('https://'.length))) throw new Error('Invalid ROYAL_AUTH_MAIL_SITE_URL');

  async function send(message: EmailMessage) {
    const { recipientEmail, emailType, sendAt = new Date(), idempotencyKey = randomUUID() } = message;
    if (typeof recipientEmail !== 'string' || recipientEmail.length > 254 || !/^[^\s@<>\0]+@[^\s@<>\0]+\.[^\s@<>\0]+$/.test(recipientEmail))
      throw new Error('Invalid mail recipient');
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(idempotencyKey)) throw new Error('Invalid mail UUID');
    if (!(sendAt instanceof Date) || !Number.isFinite(sendAt.getTime()) || sendAt.getTime() > Date.now() + 30 * 86400_000)
      throw new Error('Invalid mail schedule');
    const id = idempotencyKey.toLowerCase();
    const body = JSON.stringify({ recipientEmail, sendAt: sendAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      emailType, templateData: template(message, site) });
    let status: number | undefined;
    try {
      const response = await request(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': id }, body });
      status = response.status;
      if (status === 202) {
        const { queued, duplicates } = await response.json() as { queued?: unknown; duplicates?: unknown };
        if (Array.isArray(queued) && Array.isArray(duplicates) && queued.length + duplicates.length === 1 &&
            (queued[0] ?? duplicates[0]) === id) return;
      } else await response.body?.cancel();
    } catch { /* Provider errors may include the address, link or credentials. */ }
    throw new Error(status ? 'Mail HTTP ' + status : 'Mail unavailable');
  }
  return { site, send };
}
