import { accounts } from '../accounts';
import { PostgresDatabase } from '../database';
import { CashGames } from './store';
import { CryptoError } from '../crypto/config';
import { PLAY_ONLY } from '../../src/shared/cashBalance';
import { paySkinsWithCash } from '../skinPayments';

/** CASH_GAMES_ENABLED=true lets players of the own gateway play the casino games with the money of the cashier. Off by default. */
export function cashGamesEnabled(env: NodeJS.ProcessEnv = process.env) {
  const flag = env.CASH_GAMES_ENABLED ?? 'false';
  if (!['true', 'false'].includes(flag)) throw new Error('Invalid CASH_GAMES_ENABLED');
  if (flag === 'true' && !env.PAYMENTS_SERVICE_URL) throw new Error('CASH_GAMES_ENABLED needs the payment service (PAYMENTS_SERVICE_URL)');
  return flag === 'true';
}

/** The cash balance of the running game server; undefined while the games run on the test balance only. */
export const cashGames = cashGamesEnabled() ? new CashGames(accounts.cryptoWallet, { db: new PostgresDatabase('royal_cash') }) : undefined;
if (cashGames) {
  accounts.paymentCredits.useGames((accountId, eventId, units) => cashGames.deposit(accountId, eventId, units));
  paySkinsWithCash((accountId, orderId) => cashGames.skins.payments(accountId, orderId));
}

/** The owner's block of the account, then the balance: stakes of matches against other players use the test balance only. */
export async function assertPlayMoney(accountId: string) {
  await accounts.financeAdmin.assertAllowed(accountId);
  if (cashGames?.active(accountId)) throw new CryptoError(409, PLAY_ONLY);
}

/** Closes payout transfers that were left without an answer. */
export function startCashWorker(cash = cashGames, every = 5000) {
  if (!cash) return async () => {};
  const timer = setInterval(() => { void cash.resolve().catch(() => console.error('Cash transfers were not checked; the next pass tries again.')); }, every);
  timer.unref();
  return async () => { clearInterval(timer); await cash.stop(); };
}
