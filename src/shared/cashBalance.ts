/**
 * The two balances of the casino games. play is the test balance (test top-ups, promo codes, level rewards); it can never be withdrawn.
 * cash is money the player deposited through the cashier: the same games and stakes, in a database of its own (server/cash), and the
 * player withdraws it in the cashier. An account plays with cash from its first deposit on.
 */
/** The games of both balances have the same requests; the address says which balance the page shows, so a page that shows the other one is refused. */
export const PLAY_WALLET_PATH = '/api/demo-wallet', CASH_WALLET_PATH = '/api/cash-wallet';
/** The largest stakes the casino accepts now; today's result of the two balances is counted apart. */
export const PLAY_LIMITS_PATH = '/api/risk/limits', CASH_LIMITS_PATH = '/api/risk/cash-limits';
/** Ledger units of the cashier (six decimals of USD) in one cent of the games. */
export const UNITS_PER_CENT = 10000n;
/** Sources of the entries the cashier writes into the history of the cash balance. */
export const CASHIER_SOURCE = 'cashier', CASHIER_RETURN_SOURCE = 'cashier-return';
/** A debit of the casino (the owner's adjustment below zero), and its return above zero when it was refused after all. */
export const CASHIER_DEBIT_SOURCE = 'cashier-debit';
/** The answer to a request of a page that shows the other balance. */
export const MONEY_CHANGED = 'Баланс для игр сменился. Обнови страницу. Ставка не принята.';
/** The same for a club fine: the page showed one balance and the games use the other. */
export const FINE_MONEY_CHANGED = 'Баланс сменился. Штраф не оплачен, деньги не списаны. Проверь баланс и оплати ещё раз.';
/** The answer to a stake that the test balance already took, sent again once the games use the money of the cashier. */
export const OTHER_BALANCE = 'Эта ставка уже была на прежнем балансе. Деньги кассы не тронуты, сделай новую ставку.';
/** The answer of features that work with the test balance only. */
export const PLAY_ONLY = 'С деньгами кассы это пока недоступно.';
/** The answer to an order of a look from a page that shows the other balance. */
export const ORDER_BALANCE_CHANGED = 'Баланс сменился. Заказ не принят, деньги не списаны. Проверь баланс и отправь заказ ещё раз.';
