import { cashGamesShown, showCashGames } from '../network/apiBase';
import { t } from '../i18n/index';
import { MONEY_CHANGED, UNITS_PER_CENT } from '../shared/cashBalance';
import type { CryptoClient } from './CryptoClient';
import type { WalletClient } from './WalletClient';

type GameClient = EventTarget & { error: string };
const remembered = (account: string) => 'royal-cash-games:' + account;
const refused = (client: { error: string }) => client.error === t(MONEY_CHANGED);
/**
 * How long the page is without an account while it turns. A game must see it: one that draws later than it is told (React) would otherwise
 * never notice, and a series of spins started on the test balance would go on with the money of the cashier.
 */
export const TURN_MS = 120;

/** Where the wallet and the games keep an operation whose answer did not come, for the account (WalletClient, ExpansionClient and others). */
const OPERATIONS = ['royal-demo-operation:', 'royal-expansion:', 'royal-flight-operation:', 'royal-mines-operation:', 'royal-casino:demo:', 'royal-flag-tote:', 'royal-reward-spin:'];
/**
 * An unanswered operation belongs to the balance it was sent to: pressed again on the other one it would be a new stake. Those of the
 * balance the page leaves are put aside, those of the balance it turns to come back. The tab remembers whose operations are in place,
 * because the turn may have happened in another tab. Called while the clients have no account.
 */
function keepOperations(account: string, cash: boolean) {
  const marker = 'royal-cash-operations:' + account;
  try {
    const before = sessionStorage.getItem(marker) === '1';
    if (before === cash) return;
    for (const name of OPERATIONS) {
      const key = name + account, aside = (of: boolean) => key + (of ? ':cash' : ':play'), current = sessionStorage.getItem(key), back = sessionStorage.getItem(aside(cash));
      if (current !== null) sessionStorage.setItem(aside(before), current); else sessionStorage.removeItem(aside(before));
      if (back !== null) sessionStorage.setItem(key, back); else sessionStorage.removeItem(key);
      sessionStorage.removeItem(aside(cash));
    }
    if (cash) sessionStorage.setItem(marker, '1'); else sessionStorage.removeItem(marker);
  } catch { /* without storage the clients keep no operation and refuse to send one */ }
}

/**
 * Keeps the page on the balance the player's games use: the test one, or the money of the cashier from the first deposit on.
 * The server refuses every request for the other balance with MONEY_CHANGED; the page then turns to the right one and loads everything
 * again, as after a change of account. Only the wallet's own answer turns the page: it ignores late answers to requests made before that.
 * @param onCash the games moved to the money of the cashier while the player was here.
 */
export function followGameMoney(wallet: WalletClient, cashier: Pick<CryptoClient, 'wallet' | 'refresh'> & EventTarget, onCash: () => void) {
  let turning: ReturnType<typeof setTimeout> | undefined;
  wallet.addEventListener('change', () => {
    const account = wallet.accountId;
    if (!account || !refused(wallet)) return;
    const cash = !cashGamesShown(), seen = !!wallet.wallet;
    // Without storage the next visit starts with the test balance and turns again.
    try { if (cash) localStorage.setItem(remembered(account), '1'); else localStorage.removeItem(remembered(account)); } catch { /* nothing to keep */ }
    wallet.setAccount(null);
    showCashGames(cash); keepOperations(account, cash);
    clearTimeout(turning);
    turning = setTimeout(() => {
      wallet.setAccount(account);
      // The cashier may still show the sum from before the money moved.
      void cashier.refresh();
      if (cash && seen) onCash();
    }, TURN_MS);
  });
  // A credited deposit, a payout or a returned payout changes what the games have.
  let shown = '';
  cashier.addEventListener('change', () => {
    const units = cashier.wallet?.state === 'enabled' ? cashier.wallet.gamesUnits : undefined;
    if (units === undefined || units === shown) return;
    shown = units;
    if (wallet.accountId && (!cashGamesShown() || BigInt(Math.round((wallet.wallet?.balance ?? -1) * 100)) * UNITS_PER_CENT !== BigInt(units))) void wallet.refresh();
  });
  return (account: string | null) => {
    clearTimeout(turning);
    let cash = false;
    try { cash = !!account && localStorage.getItem(remembered(account)) === '1'; } catch { /* the server tells */ }
    shown = '';
    // The clients hold another account or none here, so the saved operations of this one may change places.
    if (!account || account !== wallet.accountId) showCashGames(cash);
    if (account && account !== wallet.accountId) keepOperations(account, cash);
    wallet.setAccount(account);
  };
}

/** A game may hear of the change first, with a stake right after the deposit was credited: the wallet then asks too, and turns the page. */
export function watchGames(wallet: Pick<WalletClient, 'refresh'>, games: GameClient[]) {
  for (const client of games) {
    let before = false;
    client.addEventListener('change', () => {
      const now = refused(client);
      if (now && !before) void wallet.refresh();
      before = now;
    });
  }
}
