import { API_CREDENTIALS, apiUrl, grantStorageAccess } from './apiBase';
import type { InvitationReward } from './PromoInvitation';
import type { Account } from '../../server/accounts';

export class AuthRequestError extends Error {
  constructor(
    readonly status: number, message: string, readonly code?: string,
    readonly canRecover = false, readonly retryIn = 0,
  ) {
    super(message);
  }
}

type AuthResponse = { available?: boolean; reward?: InvitationReward | null; account?: Account | null; adult?: boolean; error?: string; code?: string; canRecover?: boolean; resetToken?: string; delivery?: 'link' };

async function authRequest(path: string, body?: object): Promise<AuthResponse> {
  // A login on a mirror runs inside a user gesture, which is the moment to ask the browser
  // for storage access. Without it Safari and Firefox keep the session cookie blocked.
  if (path === '/login' || path === '/signup/confirm') await grantStorageAccess();
  const response = await fetch(apiUrl(`/api/auth${path}`), {
    method: body ? 'POST' : 'GET',
    credentials: API_CREDENTIALS,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json() as AuthResponse;
  if (!response.ok) {
    throw new AuthRequestError(response.status, result.error || 'Не удалось выполнить запрос.',
      result.code, result.canRecover, Number(response.headers.get('Retry-After')) || 0);
  }
  return result;
}

/** adult: the account has said it is 18 or older; an older server without the answer counts as not yet. */
export async function requestAuth(path: string, body?: object): Promise<{ account: Account | null; adult: boolean; reward?: InvitationReward | null }> {
  const result = await authRequest(path, body);
  return { account: result.account ?? null, adult: result.adult === true, ...(result.reward !== undefined ? { reward: result.reward } : {}) };
}

/** Records the player's own statement that they are 18 or older. */
export async function confirmAdult() {
  await authRequest('/adult', { confirm: true });
}

export function requestPasswordRecovery(step: '/request' | '/verify' | '/reset', body: object) {
  return authRequest('/recovery' + step, body);
}

export async function checkPlayerName(name: string) {
  const { available } = await authRequest('/name-availability', { name });
  if (typeof available !== 'boolean') throw new Error('Invalid availability response');
  return available;
}
