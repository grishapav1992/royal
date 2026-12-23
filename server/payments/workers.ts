import type { CryptoStore } from '../crypto/store';
import type { PaymentOutbox } from './outbox';

/** games: the accounts whose available balance moves into the games; undefined while the games do not run on the money of the cashier. */
export function startPaymentWorkers(store: Pick<CryptoStore, 'config' | 'reconcile' | 'moveToGames'>, outbox: Pick<PaymentOutbox, 'flush'>,
  games?: (accountId: string) => boolean) {
  let delivery: Promise<void> | undefined, reconciliation: Promise<void> | undefined, lastReconcile = 0;
  const timer = setInterval(() => {
    if (!delivery) {
      // A failed move leaves the money in the cashier, and the events of other players are still delivered.
      const moved = games ? store.moveToGames(games).catch(() => { console.error('Money was not moved to the games; the next pass tries again.'); }) : Promise.resolve();
      delivery = moved.then(() => outbox.flush()).catch(() => {
        console.error('Payment event delivery failed; persisted events will be retried.');
      }).finally(() => { delivery = undefined; });
    }
    if (store.config.enabled && !reconciliation && Date.now() - lastReconcile >= 15000) {
      lastReconcile = Date.now();
      reconciliation = store.reconcile().catch(() => {
        console.error('Payment reconciliation failed; pending operations will be retried.');
      }).finally(() => { reconciliation = undefined; });
    }
  }, 1000);
  return async () => {
    clearInterval(timer);
    await Promise.allSettled([delivery, reconciliation]);
  };
}
