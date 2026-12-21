import type { MailSubscription, MailSubscriptionState } from '../shared/mailContract';
import { AuthRequestError } from './AccountClient';
import { API_CREDENTIALS, apiUrl } from './apiBase';

const states: readonly MailSubscriptionState[] = ['none', 'declined', 'pending', 'confirmed', 'unsubscribed'];

async function mailRequest(path: string, body?: object, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const response = await fetch(apiUrl('/api/mail' + path), {
    method: body ? 'POST' : 'GET', credentials: API_CREDENTIALS, signal,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new AuthRequestError(response.status, typeof result.error === 'string' ? result.error : 'Подписка сейчас недоступна. Попробуй позже.');
  return result;
}
function subscription(value: Record<string, unknown>): MailSubscription {
  const state = states.find(name => name === value.state);
  if (!state || typeof value.email !== 'string') throw new Error('Invalid mail subscription');
  return { available: value.available === true, state, email: value.email };
}

/** Undefined when the server does not answer in time or has no letters yet: letters never hold back the game. */
export async function loadMailSubscription(): Promise<MailSubscription | undefined> {
  try { return subscription(await mailRequest('/subscription', undefined, AbortSignal.timeout(3000))); } catch { return undefined; }
}
export const setMailSubscription = async (subscribe: boolean, source: 'entry' | 'settings') =>
  subscription(await mailRequest('/subscription', { subscribe, source }));
export const confirmMail = (token: string) => mailRequest('/confirm', { token });
export const unsubscribeMail = (token: string) => mailRequest('/unsubscribe', { token });
