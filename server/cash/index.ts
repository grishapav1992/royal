import { accounts } from '../accounts';
import { PostgresDatabase } from '../database';
import { CashGames } from './store';
import { CashDuels } from './duels';
import { CashFreeSpins, giftDeposits } from './gifts';
import { cashFines } from './fines';
import { CashProgress } from './progress';
import { CryptoError } from '../crypto/config';
import { instrumentProgressionPvpLedger } from '../progression/sources';
import { VirtualPvpLedger } from '../pvp/virtual-wallet';
import { DUEL_MONEY_CHANGED, type ShownMoney } from '../../src/shared/cashClub';

/** CASH_GAMES_ENABLED=true lets players of the own gateway play the casino games with the money of the cashier. Off by default. */
export function cashGamesEnabled(env: NodeJS.ProcessEnv = process.env) {
  const flag = env.CASH_GAMES_ENABLED ?? 'false';
  if (!['true', 'false'].includes(flag)) throw new Error('Invalid CASH_GAMES_ENABLED');
  if (flag === 'true' && !env.PAYMENTS_SERVICE_URL) throw new Error('CASH_GAMES_ENABLED needs the payment service (PAYMENTS_SERVICE_URL)');
  return flag === 'true';
}

/** The cash balance of the running game server; undefined while the games run on the test balance only. */
export const cashGames = cashGamesEnabled() ? new CashGames(accounts.cryptoWallet, { db: new PostgresDatabase('royal_cash') }) : undefined;
if (cashGames) accounts.paymentCredits.useGames((accountId, eventId, units) => cashGames.deposit(accountId, eventId, units));

/**
 * Games against other players on both balances. Also with the cash games switched off: a match that already has the money of the cashier is
 * then still finished with that money. The hall and the timers of the account store use these in place of the matches on the test balance.
 */
export const duels = new CashDuels({ game: accounts.progression.db, ready: accounts.ready, progression: accounts.progression, schema: 'royal_cash', cash: cashGames,
  play: instrumentProgressionPvpLedger(accounts.progression.db, new VirtualPvpLedger(accounts.progression.db, accounts.wallet), accounts.progression),
  unsettled: accountId => accounts.cryptoWallet.chainUnsettled(accountId) });
Object.defineProperties(accounts, { pvp: { configurable: true, value: duels.pvp }, combat: { configurable: true, value: duels.combat } });

/** Experience of the levels and the collections of the games for rounds on the cash balance. */
export const cashProgress = cashGames && new CashProgress({ game: accounts.progression.db, cash: cashGames, progression: accounts.progression });

/** The debit of a club fine on the cash balance. */
export const cashFine = cashGames && cashFines({ game: accounts.progression.db, cash: cashGames, assertAllowed: id => accounts.financeAdmin.assertAllowed(id) });

/** Gifts for the players of the cash balance: the free spins of the levels and of promo codes, and the deposits some codes ask for. */
export const cashGifts = cashGames && { active: (accountId: string) => cashGames!.active(accountId), deposits: giftDeposits(cashGames, accounts.cryptoWallet),
  // The free spins of the test balance make the same table in a new database: these come after them.
  spins: new CashFreeSpins({ game: accounts.progression.db, cash: cashGames, progression: { ready: accounts.ready, spinsEnabled: () => accounts.progression.spinsEnabled() },
    assertAllowed: id => accounts.financeAdmin.assertAllowed(id) }) };

/**
 * Before a stake against another player: the owner's block of the account, the balance the player's page shows, and the deposits that are not
 * final yet. A page of the other balance would stake money the player does not see; it hears so and turns to the right one.
 */
export async function assertDuelMoney(accountId: string, shown: ShownMoney | undefined) {
  await accounts.financeAdmin.assertAllowed(accountId);
  if (!!cashGames?.active(accountId) !== (shown === 'cash')) throw new CryptoError(409, DUEL_MONEY_CHANGED);
  await duels.check(accountId);
}

/** Closes payout transfers that were left without an answer. */
export function startCashWorker(cash = cashGames, every = 5000) {
  if (!cash) return async () => {};
  const timer = setInterval(() => { void cash.resolve().catch(() => console.error('Cash transfers were not checked; the next pass tries again.')); }, every);
  timer.unref();
  return async () => { clearInterval(timer); await cash.stop(); };
}
