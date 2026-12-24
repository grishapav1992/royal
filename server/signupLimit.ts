import { isIPv4, isIPv6 } from 'node:net';
import { AuthError } from './accounts';

export const SIGNUP_LIMIT_MESSAGE = 'С этого адреса создано слишком много аккаунтов. Попробуй позже или войди в свой аккаунт.';
const DEFAULT_LIMIT = 10;
const WINDOW_MS = 60 * 60_000;

/**
 * New accounts allowed per address and hour. Production defaults to 10; AUTH_SIGNUP_ADDRESS_LIMIT overrides it.
 * Local and test servers have no limit unless the variable is set, because their suites sign up from one address.
 */
export function signupAddressLimit(env: Record<string, string | undefined> = process.env): number | undefined {
  const raw = env.AUTH_SIGNUP_ADDRESS_LIMIT;
  if (raw === undefined || raw === '') return env.NODE_ENV === 'production' ? DEFAULT_LIMIT : undefined;
  if (!/^[1-9]\d{0,5}$/.test(raw)) throw new Error('AUTH_SIGNUP_ADDRESS_LIMIT must be a positive integer');
  return Number(raw);
}

function ipv6Groups(ip: string) {
  let text = ip.toLowerCase();
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (v4) text = text.slice(0, v4.index) + ((+v4[1] << 8) | +v4[2]).toString(16) + ':' + ((+v4[3] << 8) | +v4[4]).toString(16);
  const [left, right] = text.split('::');
  const head = left ? left.split(':') : [], tail = right ? right.split(':') : [];
  const groups = right === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  return groups.map(group => parseInt(group, 16));
}

/** One identity per IPv4 address and per IPv6 /64, so a player cannot reset the count by changing host bits. */
export function signupAddress(ip: string | undefined) {
  const bare = ip?.split('%')[0] ?? '';
  if (isIPv4(bare)) return bare;
  if (!isIPv6(bare)) return 'unknown';
  const groups = ipv6Groups(bare);
  if (groups.slice(0, 5).every(group => group === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join('.');
  }
  return groups.slice(0, 4).map(group => group.toString(16)).join(':') + '::/64';
}

/** Counts accounts created from each address in a fixed one-hour window. */
export class SignupAddressLimit {
  private readonly windows = new Map<string, { count: number; until: number }>();
  constructor(private readonly limit: number | undefined = signupAddressLimit(), private readonly now = () => Date.now(),
    private readonly refusal: { message: string; code: string } = { message: SIGNUP_LIMIT_MESSAGE, code: 'signup_limited' }) {}

  /** Throws 429 when the hour is used up for this address; records nothing. */
  check(ip: string | undefined) {
    const entry = this.windows.get(signupAddress(ip));
    if (this.limit !== undefined && entry && entry.until > this.now() && entry.count >= this.limit) {
      throw new AuthError(429, this.refusal.message, this.refusal.code, entry.until);
    }
  }

  /** Records one new account for this address or throws 429 when the hour is used up. */
  take(ip: string | undefined) {
    if (this.limit === undefined) return;
    this.check(ip);
    const key = signupAddress(ip), now = this.now();
    let entry = this.windows.get(key);
    if (!entry || entry.until <= now) { entry = { count: 0, until: now + WINDOW_MS }; this.windows.set(key, entry); }
    entry.count++;
  }

  prune() { const now = this.now(); for (const [key, entry] of this.windows) if (entry.until <= now) this.windows.delete(key); }
}
