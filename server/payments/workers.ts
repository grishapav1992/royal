import type { CryptoStore } from '../crypto/store';
import type { PaymentOutbox } from './outbox';
import type { TrybitStore } from './trybit';

export function startPaymentWorkers(store: Pick<CryptoStore, 'config' | 'reconcile'>, outbox: Pick<PaymentOutbox, 'flush'>, trybit?: Pick<TrybitStore, 'reconcile'>) {
  let delivery: Promise<void> | undefined, reconciliation: Promise<void> | undefined, lastReconcile = 0;
  let trybitCheck: Promise<void> | undefined, lastTrybit = 0;
  const timer = setInterval(() => {
    if (!delivery) {
      delivery = outbox.flush().catch(() => {
        console.error('Payment event delivery failed; persisted events will be retried.');
      }).finally(() => { delivery = undefined; });
    }
    if (store.config.enabled && !reconciliation && Date.now() - lastReconcile >= 15000) {
      lastReconcile = Date.now();
      reconciliation = store.reconcile().catch(() => {
        console.error('Payment reconciliation failed; pending operations will be retried.');
      }).finally(() => { reconciliation = undefined; });
    }
    // Notifications can be lost; open Trybit invoices are re-read through the API.
    if (trybit && !trybitCheck && Date.now() - lastTrybit >= 30000) {
      lastTrybit = Date.now();
      trybitCheck = Promise.resolve(trybit.reconcile()).catch(() => {
        console.error('Trybit reconciliation failed; open invoices will be retried.');
      }).finally(() => { trybitCheck = undefined; });
    }
  }, 1000);
  return async () => {
    clearInterval(timer);
    await Promise.allSettled([delivery, reconciliation, trybitCheck]);
  };
}
