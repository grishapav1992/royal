import type { RequestHandler } from 'express';
import type { PostgresDatabase } from '../database';
import { applySchemaMigration } from '../database-migrations';
import { CryptoError } from '../crypto/config';
import type { SkinPayments } from '../skinStudio';
import { ORDER_BALANCE_CHANGED } from '../../src/shared/cashBalance';
import { SKIN_UUID } from '../../src/shared/skinStudio';

/** The cash balance of the games (server/cash/store.ts), as far as the shop needs it. */
export interface CashShop { active(accountId: string | undefined): boolean; purchases: SkinPayments }

/**
 * Looks of the atelier and of the janitor paid with the money of the cashier: the same shop, prices and refunds as on the test balance
 * (server/skinPayments.ts), in the database of the cash balance. The balance of an order is chosen once, when the server accepts it, and is
 * written down beside the orders before the order exists: the payment, the refund and every repeat of them go to the balance the player saw,
 * also after a restart with the cash games switched off. Such an order waits for them and never falls back to the test balance.
 */
export class SkinOrders {
  readonly ready: Promise<void>;
  /** db: the database of the shop. */
  constructor(private db: PostgresDatabase, accountsReady: Promise<unknown>, private cash?: CashShop, private now: () => number = Date.now) {
    this.ready = accountsReady.then(() => applySchemaMigration(db, { id: 'cash-skin-orders-v1', statements: [
      'CREATE TABLE cash_skin_orders(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,created_at BIGINT NOT NULL)',
    ] })).then(() => {});
    this.ready.catch(() => {});
  }
  private async marked(accountId: string, orderId: string) {
    await this.ready;
    return !!await this.db.prepare('SELECT 1 FROM cash_skin_orders WHERE id=? AND account_id=?').get(orderId, accountId);
  }
  /** The order with this number is paid with cash. A number another player took is refused: the mark of that player would send the payment to the test balance. */
  private async accept(accountId: string, orderId: string) {
    await this.db.prepare('INSERT INTO cash_skin_orders(id,account_id,created_at) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(orderId, accountId, this.now());
    if (!await this.marked(accountId, orderId)) throw new CryptoError(409, 'Нельзя изменить отправленную генерацию.');
  }
  /** The purchases of the cash balance for an order accepted on it; undefined for any other order. */
  payments = async (accountId: string, orderId: string): Promise<SkinPayments | undefined> => {
    if (!await this.marked(accountId, orderId)) return undefined;
    // Not a refusal of the payment: the shop tries it again until the cash games are back.
    if (!this.cash) throw new Error('This order is paid with the money of the cashier, and the cash games are switched off');
    return this.cash.purchases;
  };
  /**
   * Before the shop accepts a new order (server/skinStudioRoutes.ts, behind its checks of the player; an account whose money the owner stopped
   * is refused before that by server/admin/routes.ts). A free order of a level has no price and needs no balance. The page names the balance it
   * shows; a page from before that says nothing and pays with the balance in use.
   */
  choose: RequestHandler = (req, res, next) => {
    const accountId: string = res.locals.accountId, { id, rewardGrantId } = req.body ?? {}, shown = req.query.balance, onCash = !!this.cash?.active(accountId);
    void (async () => {
      if (typeof id !== 'string' || !SKIN_UUID.test(id) || rewardGrantId !== undefined) return;
      await this.ready;
      // An order sent again gets its answer and keeps its balance.
      if (await this.db.prepare('SELECT 1 FROM skin_jobs WHERE id=?').get(id)) return;
      if (shown !== undefined && (shown === 'cash') !== onCash) throw new CryptoError(409, ORDER_BALANCE_CHANGED);
      if (onCash) await this.accept(accountId, id);
    })().then(() => next(), error => {
      if (error instanceof CryptoError) res.status(error.status).json({ error: error.message });
      else res.status(503).json({ error: 'Не удалось проверить баланс. Деньги не списаны, повтори запрос.' });
    });
  };
}
