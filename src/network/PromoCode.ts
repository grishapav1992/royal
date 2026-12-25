import { locale, t, tr, translateMessage } from '../i18n/index';
import { validPromoRedeemResult, type PromoRedeemResult } from '../shared/promoContract';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { API_CREDENTIALS, apiUrl } from './apiBase';

export const promoDate = (at: number) => new Date(at).toLocaleString(locale, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
export const promoFormatHint = () => t('Код: от 3 до 20 латинских букв и цифр.');

/** Sends the word a signed-in player typed. An Error carries the text for the player. */
export async function redeemPromo(accountId: string, code: string): Promise<PromoRedeemResult> {
  let response: Response, data: any;
  try {
    response = await fetch(apiUrl('/api/promo/redeem'), { method: 'POST', credentials: API_CREDENTIALS, cache: 'no-store', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', [WALLET_ACCOUNT_HEADER]: accountId }, body: JSON.stringify({ code }) });
    data = await response.json();
  } catch { throw Error(t('Ответ сервера не получен. Проверь соединение и введи код ещё раз.')); }
  if (!response.ok) throw Error(typeof data?.error === 'string' && data.error ? translateMessage(data.error) : t('Промокод не проверен. Повтори через минуту.'));
  if (!validPromoRedeemResult(data)) throw Error(t('Промокод не проверен. Повтори через минуту.'));
  return data;
}

export function promoAnswer({ promo, outcome }: PromoRedeemResult) {
  if (outcome === 'rewarded') return promo.freeSpinCount ? tr`Готово: ${promo.freeSpinCount} спинов ждут в «Моих наградах».` : t('Готово: награда начислена.');
  return outcome === 'already_activated' ? t('Этот код уже активирован и ждёт пополнения.')
    : tr`Код принят. Пополни игровой баланс до ${promoDate(promo.depositDeadline!)}, и награда начислится автоматически.`;
}
