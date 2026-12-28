import { PVP_GAMES, validVirtualPvpStake, type PvpGameId } from '../shared/pvp';
import type { ClubSnapshot } from '../shared/cashClub';
import { TSU_DUEL_STAKES } from '../shared/tsuDuel';
import { usdtUnits } from '../shared/cryptoWallet';
import { cashGamesShown } from '../network/apiBase';
import { t } from '../i18n/index';
import { clubWallet, largestStake } from './clubMoney';
import { BACK_ICON, CLOSE_ICON, stakeText } from './pvpIcons';

const QUICK_STAKES = ['100000', '1000000', '5000000'];
export const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** What the player can stake; nothing while the hall still counts another balance than the page shows. */
export const balanceOf = (snapshot?: ClubSnapshot) => { const wallet = clubWallet(snapshot); return wallet?.state === 'assigned' ? BigInt(wallet.balanceUnits) : 0n; };
export const panelHead = (title: string, detail: string, back: boolean) => `<header>${back ? `<button type="button" class="player-menu-icon" data-back aria-label="${t('Назад')}">${BACK_ICON}</button>` : ''}<strong>${title}</strong><span>${detail}</span><button type="button" class="player-menu-icon" data-close aria-label="${t('Закрыть')}">${CLOSE_ICON}</button></header>`;
export const stakeHead = (game: PvpGameId) => panelHead(t(PVP_GAMES[game]), t('ставка, USDT'), true);
/** The stake buttons shared by an invitation and by an offer at a table. One press on a sum sends it. */
export function stakeButtons(game: PvpGameId, own: boolean, balance: bigint, submit: string, note: string, disabled = false) {
  const stake = (units: string) => `<button type="button" data-player-stake="${units}" data-key="${units}" ${disabled || BigInt(units) > balance ? 'disabled' : ''}>${stakeText(units)}</button>`;
  if (balance < BigInt(QUICK_STAKES[0]!)) return `<p>${t('Не хватает USDT для самой маленькой ставки.')}</p><div class="player-menu-cards"><button type="button" data-top-up>${t('Пополнить USDT')}</button></div>`;
  if (own && game === 'tsu-e-fa') return `<div class="player-menu-stakes three">${TSU_DUEL_STAKES.map(stake).join('')}</div>`;
  if (own) return `<form><input name="own" inputmode="decimal" autocomplete="off" aria-label="${t('Ставка с каждого, USDT')}" placeholder="2,50"><button type="submit">${submit}</button></form><p data-own-note role="status">${cashGamesShown() ? t('От 0,10 до 50 USD, шаг 0,10.') : t('От 0,10 до 500 USDT, шаг 0,10.')}</p>`;
  return `<div class="player-menu-stakes">${QUICK_STAKES.map(stake).join('')}<button type="button" class="plain" data-own data-key="own" ${disabled ? 'disabled' : ''}>${t('Другая')}</button></div><p>${note}</p>`;
}
/** Reads a typed stake. The error is ready to be shown. */
export function typedStake(text: string, balance: bigint): { units: string; error: string } {
  let units = ''; try { units = usdtUnits(text.trim().replace(',', '.')); } catch { /* reported below */ }
  const most = largestStake();
  return { units, error: !validVirtualPvpStake(units) || most !== undefined && BigInt(units) > most ? cashGamesShown() ? t('Нужна сумма от 0,10 до 50 USD с шагом 0,10.') : t('Нужна сумма от 0,10 до 500 USDT с шагом 0,10.') : BigInt(units) > balance ? t('Недостаточно USDT для ставки.') : '' };
}
