import type { ChargeFine } from '../clubSanctions';
import type { PostgresDatabase } from '../database';
import { demoBalanceUnits, recordDemoUnits, saveDemoUnits } from '../demoWalletAmounts';
import { CLUB_FINE_SOURCE } from '../../src/shared/security';
import type { CashGames } from './store';
import { cashView } from './view';

/**
 * The debit of a club fine of a player whose games use the money of the cashier: on the balance the player sees, in the transaction that
 * closes the fine (server/clubSanctions.ts). The money stays with the casino, so a deposit that is not final yet may pay it too.
 */
export function cashFines(options: { game: PostgresDatabase; cash: Pick<CashGames, 'db'>; assertAllowed: (accountId: string) => Promise<void> }): ChargeFine {
  const db = cashView(options.game, options.cash.db.schema, options.cash.db);
  return (accountId, operationId, amountCents) => {
    if (!db.inTransaction) throw new Error('Fine debit requires an account transaction');
    return db.transaction(async () => {
      await options.assertAllowed(accountId);
      const remaining = await demoBalanceUnits(db, accountId) - amountCents;
      if (remaining < 0) return false;
      await saveDemoUnits(db, accountId, remaining);
      await recordDemoUnits(db, accountId, `${CLUB_FINE_SOURCE}:${operationId}`, 'bet', -amountCents, remaining, CLUB_FINE_SOURCE, 'Клубный штраф');
      return true;
    }, { lockKey: 'account:' + accountId });
  };
}
