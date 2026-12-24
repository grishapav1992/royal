import { t, tr } from '../i18n/index';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { API_CREDENTIALS, apiUrl } from './apiBase';

/** `spins` is what is left of the gift, so a link opened again after the game may bring none. */
export type InvitationReward = { code: string; spins: number };
/** `later` means no definite answer: the same link is worth trying again. */
export type InvitationAnswer = InvitationReward | 'refused' | 'later';
const key = 'royal-promo-invitation';

// This fragment identifies an invitation, never a session. Keep it only in the opening tab.
export function readInvitation() {
  const match = /^#promo=([a-f0-9]{64})$/.exec(location.hash);
  if (match) {
    history.replaceState(history.state, '', location.pathname + location.search);
    keepInvitation(match[1]);
    return match[1];
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (saved?.until > Date.now() && /^[a-f0-9]{64}$/.test(saved.token)) return saved.token as string;
    clearInvitation();
  } catch { /* Storage is optional. */ }
}

export function keepInvitation(token: string) {
  try { sessionStorage.setItem(key, JSON.stringify({ token, until: Date.now() + 1800000 })); }
  catch { /* The entry form can still submit the fragment from memory. */ }
}

export function clearInvitation() {
  try { sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
}

export function invitationMessage(answer: InvitationAnswer) {
  if (answer === 'later') return t('Сейчас не получилось применить приглашение. Обнови страницу или открой ссылку из письма чуть позже.');
  if (answer === 'refused') return t('Не удалось применить промокод. Войди с почтой из приглашения и введи код в «Моих наградах».');
  return answer.spins
    ? tr`Промокод ${answer.code} применён. В «Моих наградах» доступно ${answer.spins} фриспинов.`
    : tr`Приглашение уже использовано: все фриспины по промокоду ${answer.code} сыграны.`;
}

export async function activateInvitation(accountId: string, token: string): Promise<InvitationAnswer> {
  try {
    const response = await fetch(apiUrl('/api/promo/activate'), {
      method: 'POST', credentials: API_CREDENTIALS, signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', [WALLET_ACCOUNT_HEADER]: accountId },
      body: JSON.stringify({ token }),
    });
    // An ended session, a limit, a paused code or a fault of the server says nothing about the invitation itself.
    if (response.status === 401 || response.status === 429 || response.status >= 500) return 'later';
    if (!response.ok) return 'refused';
    const { promo, outcome, spinsLeft } = await response.json();
    return outcome === 'rewarded' && promo?.freeSpinCount ? { code: promo.code, spins: spinsLeft ?? promo.freeSpinCount } : 'refused';
  } catch { return 'later'; }
}
