/** Shared limits for email-code sign-in and session renewal. Server values are authoritative. */
export const EMAIL_CODE_LENGTH = 6;
export const EMAIL_CODE_PATTERN = /^\d{6}$/;
export const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
export const EMAIL_CODE_RESEND_MS = 60 * 1000;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;
export const EMAIL_CODES_PER_EMAIL_HOUR = 5;
export const EMAIL_CODES_PER_IP_HOUR = 20;

/** Short access cookie; the refresh cookie renews it without another email code. */
export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A sign-in lineage ends after this age even when it keeps refreshing. */
export const SESSION_FAMILY_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
/** Parallel tabs may present the same refresh token while the first rotation is in flight. */
export const REFRESH_REUSE_GRACE_MS = 10 * 1000;

export const ACCESS_COOKIE = 'royal_session';
export const REFRESH_COOKIE = 'royal_refresh';
export const REFRESH_COOKIE_PATH = '/api/auth';

export type EmailCodePurpose = 'login' | 'confirm';
export type EmailCodeSent = { ok: true; resendAfterMs: number; expiresInMs: number };
export type SessionTiming = { accessExpiresAt: number };

export function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined;
}
