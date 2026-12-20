import { randomUUID } from 'node:crypto';

const endpoint = 'https://mail.fresh-royal.xyz:8443/api/v1/email';
const domains = new Set(['royal-park.top', 'royal-club.online', 'fresh-royal.xyz', 'antidron-rf.online']);

export type AuthLetter = { email: string; token: string } & (
  | { kind: 'signup'; cancelToken: string }
  | { kind: 'recovery' }
);
export type SendAuthLetter = (letter: AuthLetter) => Promise<void>;

/** Only an operator-configured site can receive account links. Never take it from a request header. */
export function authMailFromEnv(env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch): SendAuthLetter | undefined {
  const key = env.ROYAL_AUTH_MAIL_API_KEY?.trim();
  if (!key && !env.ROYAL_AUTH_MAIL_SITE_URL?.trim()) return;
  if (!key || /\s/.test(key)) throw new Error('Set ROYAL_AUTH_MAIL_API_KEY on the backend');
  const site = (env.ROYAL_AUTH_MAIL_SITE_URL?.trim() || 'https://royal-park.top').replace(/\/+$/, '');
  const senderDomain = site.slice('https://'.length);
  if (!site.startsWith('https://') || !domains.has(senderDomain)) throw new Error('Invalid ROYAL_AUTH_MAIL_SITE_URL');

  return async letter => {
    const id = randomUUID();
    const page = site + '/mail.html#';
    const template = letter.kind === 'signup'
      ? { emailType: 'emailVerification', templateData: { senderDomain, verificationUrl: page + 'signup=' + letter.token,
        unsubscribeUrl: page + 'cancel-signup=' + letter.cancelToken } }
      : { emailType: 'passwordRecovery', templateData: { senderDomain, passwordResetUrl: page + 'reset=' + letter.token } };
    const body = JSON.stringify({ recipientEmail: letter.email, sendAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), ...template });
    let status: number | undefined;
    try {
      const response = await request(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': id }, body });
      status = response.status;
      if (status === 202) {
        const result = await response.json() as { queued?: unknown; duplicates?: unknown };
        const { queued, duplicates } = result;
        if (Array.isArray(queued) && Array.isArray(duplicates) && queued.length + duplicates.length === 1 &&
            (queued[0] ?? duplicates[0]) === id) return;
      } else await response.body?.cancel();
    } catch { /* Provider errors may include the address, link or credentials. */ }
    throw new Error(status ? 'Auth mail HTTP ' + status : 'Auth mail unavailable');
  };
}
