import {language} from '../i18n/index';

/** Shared player-facing line about the price of a round and a lost connection. */
export function stakeRulesHtml(en = language === 'en') {
  return '<section data-stake-rules><p>' + (en
    ? 'One stake, from 0.10 USDT, covers the whole round. Lost connection? Your round is saved.'
    : 'Ставка от 0,10 USDT оплачивает весь раунд. Пропала связь? Раунд сохранится.') + '</p></section>';
}
