import type { RequestHandler } from 'express';
import type { AccountStore } from '../accounts';
import type { PostgresDatabase } from '../database';
import { CryptoError } from '../crypto/config';
import { SkinPurchases } from '../skinPayments';
import type { SkinPayments } from '../skinStudio';
import { ORDER_BALANCE_CHANGED } from '../../src/shared/cashBalance';
import { SKIN_UUID } from '../../src/shared/skinStudio';

/**
 * Looks of the atelier and of the janitor paid with the money of the cashier: the same shop, prices and refunds as on the test balance
 * (server/skinPayments.ts), in the database of the cash balance. The balance of an order is chosen once, when the server accepts it, and is
 * written down before the order exists: the payment, the refund and every repeat of them go to the balance the player saw.
 */
export class CashSkins {
  private purchases: SkinPurchases;
  constructor(private db: PostgresDatabase, private ready: Promise<void>, private now: () => number) { this.purchases = new SkinPurchases(db, ready); }
  /** The order with this number is paid with cash. A number another player took is refused: the mark of that player would send the payment to the test balance. */
  async accept(accountId: string, orderId: string) {
    await this.ready;
    await this.db.prepare('INSERT INTO cash_skin_orders(id,account_id,created_at) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(orderId, accountId, this.now());
    if (!await this.payments(accountId, orderId)) throw new CryptoError(409, 'Нельзя изменить отправленную генерацию.');
  }
  /** The purchases of the cash balance for an order accepted on it; undefined for any other order. */
  async payments(accountId: string, orderId: string): Promise<SkinPayments | undefined> {
    await this.ready;
    return await this.db.prepare('SELECT 1 FROM cash_skin_orders WHERE id=? AND account_id=?').get(orderId, accountId) ? this.purchases : undefined;
  }
}

interface CashOrders { active(accountId: string | undefined): boolean; skins: Pick<CashSkins, 'accept'> }
/**
 * Before the shop accepts a new order (server/skinStudioRoutes.ts, behind its checks of the player; an account whose money the owner stopped
 * is refused before that by server/admin/routes.ts). A free order of a level has no price and needs no balance. The page names the balance it
 * shows; a page from before that says nothing and pays with the balance in use.
 */
export function chooseSkinBalance(store: { progression: Pick<AccountStore['progression'], 'db'> }, cash?: CashOrders): RequestHandler {
  return (req, res, next) => {
    const accountId: string = res.locals.accountId, { id, rewardGrantId } = req.body ?? {}, shown = req.query.balance, onCash = !!cash?.active(accountId);
    void (async () => {
      if (typeof id !== 'string' || !SKIN_UUID.test(id) || rewardGrantId !== undefined) return;
      // An order sent again gets its answer and keeps its balance.
      if (await store.progression.db.prepare('SELECT 1 FROM skin_jobs WHERE id=?').get(id)) return;
      if (shown !== undefined && (shown === 'cash') !== onCash) throw new CryptoError(409, ORDER_BALANCE_CHANGED);
      if (onCash) await cash!.skins.accept(accountId, id);
    })().then(() => next(), error => {
      if (error instanceof CryptoError) res.status(error.status).json({ error: error.message });
      else res.status(503).json({ error: 'Не удалось проверить баланс. Деньги не списаны, повтори запрос.' });
    });
  };
}
