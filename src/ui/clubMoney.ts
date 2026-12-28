import { cashGamesShown } from '../network/apiBase';
import { formatNileUnits } from '../shared/nileWallet';
import { UNITS_PER_CENT } from '../shared/cashBalance';
import { CASH_DUEL_STAKE, type ClubSnapshot } from '../shared/cashClub';
import { t } from '../i18n/index';
import { cashLabel } from './GameMoneyLabels';

/** Whether the hall and this page mean the same balance. For a moment after the first deposit they do not. */
export const sameMoney = (snapshot?: ClubSnapshot) => (snapshot?.money ?? 'play') === (cashGamesShown() ? 'cash' : 'play');
/** The wallet of the matches, once it is the balance this page shows. */
export const clubWallet = (snapshot?: ClubSnapshot) => sameMoney(snapshot) ? snapshot?.wallet : undefined;
/** The largest stake against another player in units, or undefined when the balance has no limit of its own. */
export const largestStake = () => cashGamesShown() ? BigInt(CASH_DUEL_STAKE) * UNITS_PER_CENT : undefined;
/** The unit of the money on this page, and a finished text with it. */
export const clubUnit = () => cashGamesShown() ? 'USD' : 'USDT';
export const clubText = (text: string) => cashGamesShown() ? cashLabel(text) : text;
export const stakeRange = () => cashGamesShown() ? t('Ставка от 0,10 до 50 USD с шагом 0,10 USD.') : t('Ставка от 0,10 до 500 USDT с шагом 0,10 USDT.');
export const clubMoney = (units: string) => formatNileUnits(units) + ' ' + clubUnit();
