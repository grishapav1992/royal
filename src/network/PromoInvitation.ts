import { t, tr } from '../i18n/index';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { API_CREDENTIALS, apiUrl } from './apiBase';

export type InvitationReward = { code: string; spins: number };
const key = 'royal-promo-invitation';

// This fragment identifies an invitation, never a session. Keep it only in the opening tab.
export function readInvitation() {
  const match = /^#promo=([a-f0-9]{64})$/.exec(location.hash);
  if (match) {
    history.replaceState(history.state, '', location.pathname + location.search);
    try { sessionStorage.setItem(key, JSON.stringify({ token: match[1], until: Date.now() + 1800000 })); }
    catch { /* The entry form can still submit the fragment from memory. */ }
    return match[1];
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (saved?.until > Date.now() && /^[a-f0-9]{64}$/.test(saved.token)) return saved.token as string;
    clearInvitation();
  } catch { /* Storage is optional. */ }
}

export function clearInvitation() {
  try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
}

export function invitationMessage(reward: InvitationReward | null) {
  return reward
    ? tr`Промокод ${reward.code} применён. В «Моих наградах» доступно ${reward.spins} фриспинов.`
    : t('Не удалось применить промокод. Войди с почтой из приглашения и введи код в «Моих наградах».');
}

export async function activateInvitation(accountId: string, token: string): Promise<InvitationReward | null> {
  try {
    const response = await fetch(apiUrl('/api/promo/activate'), {
      method: 'POST', credentials: API_CREDENTIALS, signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', [WALLET_ACCOUNT_HEADER]: accountId },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) return null;
    const { promo, outcome } = await response.json();
    if (outcome === 'rewarded' && promo?.freeSpinCount) return { code: promo.code, spins: promo.freeSpinCount };
  } catch { /* The same word can still be entered by hand. */ }
  return null;
}
