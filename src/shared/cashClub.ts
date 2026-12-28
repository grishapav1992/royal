import type { PvpSnapshot } from './pvp';

/**
 * The club on the money of the cashier: games against other players and gifts (owner's decision of 28.12.2026).
 * Sums are cents.
 */
/** The largest stake of one player in a game against another player. */
export const CASH_DUEL_STAKE = 5_000;
/** What one player may lose to other players within 24 hours: stakes minus prizes. */
export const CASH_DUEL_LOSS = 20_000;
/** What the casino pays all players together within 24 hours as wins of free spins. */
export const CASH_GIFT_DAY = 5_000;
export const CASH_DAY = 86_400_000;

export type ShownMoney = 'cash' | 'play';
/** What the hall adds to the view of a player: the balance of the wallet in it, and the offers of players who use the other balance. */
export type ClubSnapshot = PvpSnapshot & { money?: ShownMoney; otherBalance?: string[] };

/** The answer to a stake when a page of one of the players shows the other balance. */
export const DUEL_MONEY_CHANGED = 'Баланс для игр сменился у одного из игроков. Деньги не списаны. Обнови страницу и позови соперника ещё раз.';
/** The answer to a stake against a player who uses the other balance, and what such an offer says. */
export const MIXED_BALANCES = 'У вас с соперником разные балансы: один играет на деньги кассы, другой на тестовый баланс. Сыграть друг с другом нельзя.';

/** What two players played with each other in the last DUEL_PAIR_DAYS, for the owner. Sums are cents; net is prizes minus stakes. */
export type DuelPair = { a: DuelSide; b: DuelSide; games: number; today: number; stakes: number; lastAt: number };
export type DuelSide = { id: string; name?: string; email?: string; won: number; net: number };
export const DUEL_PAIR_DAYS = 7;
/**
 * The side that takes nearly all games of a pair. It may be a better player, or one person who hands the money from one of their accounts
 * to another by losing on purpose; only the owner can tell, so this is a word to look at them before a withdrawal and blocks nothing.
 */
export function oneSidedWinner(pair: DuelPair): DuelSide | undefined {
  const best = pair.a.net > pair.b.net ? pair.a : pair.b, decided = pair.a.won + pair.b.won;
  return decided >= 5 && best.won >= decided * 0.8 || best.net >= 10_000 && best.won === decided ? best : undefined;
}
