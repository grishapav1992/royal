import { locale, t, tr, translateMessage } from '../i18n/index';
import { validProgressionSnapshot } from '../shared/progression';
import { validPlayerPromoList, validPromoRedeemResult, type PromoRedeemResult } from '../shared/promoContract';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { API_CREDENTIALS, apiUrl } from './apiBase';

export const promoDate = (at: number) => new Date(at).toLocaleString(locale, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
export const promoFormatHint = () => t('Код: от 3 до 20 латинских букв и цифр.');

/** Carries the text for the player. Without a status the server gave no answer, so the code may have worked. */
export class PromoError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}
const unanswered = () => new PromoError(t('Ответ сервера не получен. Проверь соединение и введи код ещё раз.'));

/** Sends the word a signed-in player typed. */
export async function redeemPromo(accountId: string, code: string): Promise<PromoRedeemResult> {
  let response: Response, data: any;
  try {
    response = await fetch(apiUrl('/api/promo/redeem'), { method: 'POST', credentials: API_CREDENTIALS, cache: 'no-store', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', [WALLET_ACCOUNT_HEADER]: accountId }, body: JSON.stringify({ code }) });
    data = await response.json();
  } catch { throw unanswered(); }
  if (!response.ok) throw new PromoError(typeof data?.error === 'string' && data.error ? translateMessage(data.error) : t('Промокод не проверен. Повтори через минуту.'), response.status);
  if (!validPromoRedeemResult(data)) throw new PromoError(t('Промокод не проверен. Повтори через минуту.'));
  return data;
}

/**
 * Redeems the code and looks behind an answer that may hide a reward: none at all, or "already used" after a lost one.
 * A found gift is reported as applied, with freeSpinCount naming the spins still left. A code played to the end stays refused.
 */
export async function redeemPromoSurely(accountId: string, code: string): Promise<PromoRedeemResult> {
  try { return await redeemPromo(accountId, code); }
  catch (error) {
    if (!(error instanceof PromoError) || (error.status !== undefined && error.status !== 409)) throw error;
    const read = async (path: string): Promise<unknown> => {
      const response = await fetch(apiUrl(path), { credentials: API_CREDENTIALS, cache: 'no-store', signal: AbortSignal.timeout(8000),
        headers: { [WALLET_ACCOUNT_HEADER]: accountId } });
      if (!response.ok) throw unanswered();
      return response.json();
    };
    let list: unknown, progress: unknown;
    try { [list, progress] = await Promise.all([read('/api/promo'), read('/api/progression')]); }
    catch { throw unanswered(); }
    if (!validPlayerPromoList(list) || !validProgressionSnapshot(progress) || progress.accountId !== accountId) throw unanswered();
    const found = list.promos.filter(promo => promo.code === code);
    // The server takes a waiting code first, so while one waits this attempt has not been applied.
    if (found.some(promo => ['new', 'sent', 'send_failed'].includes(promo.status))) throw error;
    for (const promo of found) {
      if (promo.status === 'activated' && promo.depositDeadline) return { promo, outcome: 'activated' };
      const left = progress.grants.find(grant => grant.id === promo.rewardGrantId)?.remaining;
      if (promo.status === 'rewarded' && left) return { promo: { ...promo, freeSpinCount: left }, outcome: 'rewarded' };
    }
    throw error;
  }
}

export function promoAnswer({ promo, outcome }: PromoRedeemResult) {
  if (outcome === 'rewarded') return promo.freeSpinCount ? tr`Готово: ${promo.freeSpinCount} спинов ждут в «Моих наградах».` : t('Готово: награда начислена.');
  if (promo.type === 'deposit_bonus') return outcome === 'already_activated' ? t('Этот код уже активирован. Пополнение через кассу для него не считается.')
    : tr`Код принят. Процент начислится, если пополнить тестовый баланс до ${promoDate(promo.depositDeadline!)}. Пополнение через кассу не считается.`;
  return outcome === 'already_activated' ? t('Этот код уже активирован и ждёт пополнения.')
    : tr`Код принят. Пополни игровой баланс до ${promoDate(promo.depositDeadline!)}, и награда начислится автоматически.`;
}
