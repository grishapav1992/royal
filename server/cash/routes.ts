import { AsyncLocalStorage } from 'node:async_hooks';
import express, { type Application, type ErrorRequestHandler, type RequestHandler } from 'express';
import { cookieToken, type AccountStore } from '../accounts';
import { CryptoError } from '../crypto/config';
import { WALLET_ACCOUNT_HEADER } from '../../src/shared/walletAccount';
import { CASH_WALLET_PATH, FINE_MONEY_CHANGED, MONEY_CHANGED, OTHER_BALANCE, PLAY_ONLY, PLAY_WALLET_PATH } from '../../src/shared/cashBalance';
import type { PaymentClient } from '../payments/client';
import { acceptedOperation, type CashGames } from './store';

/** The balance of the request being answered; nothing outside a request for the cash balance. */
const request = new AsyncLocalStorage<'cash'>();

/**
 * Games on the money of the cashier behind the routes that already run the games (server/demoWalletRoutes.ts): the same checks, stakes and
 * answers, and the files whose hashes the mathematical proofs record stay as they are. A request for /api/cash-wallet goes to those routes
 * with the cash balance in place of the test one. Installed before the stake limits and before the wallet routes.
 * played: called after an answer from the cash balance, when a round may have ended (server/cash/progress.ts).
 */
export function installCashWallet(app: Application, store: AccountStore, cash?: CashGames, played?: (accountId: string) => void) {
  if (cash) {
    const play = store.wallet;
    Object.defineProperty(store, 'wallet', { configurable: true, get: () => request.getStore() === 'cash' ? cash.wallet : play });
  }
  const address = new RegExp('^' + CASH_WALLET_PATH + '(?=[/?]|$)', 'i');
  app.use((req, res, next) => {
    const found = address.exec(req.url);
    if (found) { req.url = PLAY_WALLET_PATH + req.url.slice(found[0].length); res.locals.cashAddress = true; }
    next();
  });
  const bodyError: ErrorRequestHandler = (error, _req, res, next) => {
    if (error?.type === 'entity.too.large') res.status(413).json({ error: 'Запрос к кошельку слишком большой.' });
    else if (error?.type === 'entity.parse.failed') res.status(400).json({ error: 'Некорректный JSON запроса к кошельку.' });
    else if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) res.status(error.status).json({ error: 'Неподдерживаемый формат запроса к кошельку.' });
    else next(error);
  };
  // The body is read here, outside the balance of the request, so nothing the body reader does can lose that balance later.
  const choose: RequestHandler = (req, res, next) => {
    const path = req.path.toLowerCase().replace(/\/+$/, '');
    // The wallet routes bind this header to the signed-in account and refuse any other one.
    const account = req.get(WALLET_ACCOUNT_HEADER), onCash = !!cash?.active(account);
    // A page that asks for the other balance hears so on every request, reads too, and turns to the right one (src/wallet/GameMoney.ts).
    // The club fine is read at either address and paid only from the balance the page shows.
    const fine = path === '/club-fine', changed = fine ? req.method === 'POST' ? FINE_MONEY_CHANGED : '' : MONEY_CHANGED;
    const refusal = onCash !== !!res.locals.cashAddress ? changed : onCash && path === '/flag-tote' ? PLAY_ONLY : '';
    if (!onCash && !refusal) { next(); return; }
    if (onCash && !refusal && !fine) res.once('close', () => { if (res.statusCode < 400) played?.(account!); });
    // An account whose money the owner stopped places no new stakes; rounds already accepted go on, and a repeated stake gets its answer.
    const stake = !fine && req.method === 'POST' && startsRound(req.body);
    if (!refusal && !stake) { request.run('cash', next); return; }
    void (async () => {
      // Only the player who is signed in hears about the balance: for anybody else the wallet routes answer 401, as always.
      if ((await store.session(cookieToken(req.headers.cookie)))?.account.id !== account) return;
      if (refusal) throw new CryptoError(409, refusal);
      if (await cash!.accepted(account!, req.body.id)) return;
      await store.financeAdmin.assertAllowed(account!);
      // A stake the test balance already took, sent again after the player's games moved to cash: never a second stake for real money.
      if (await acceptedOperation(store.progression.db, account!, req.body.id)) throw new CryptoError(409, OTHER_BALANCE);
    })().then(() => onCash ? request.run('cash', next) : next(), error => {
      res.setHeader('Cache-Control', 'no-store');
      if (error instanceof CryptoError) res.status(error.status).json({ error: error.message });
      else res.status(503).json({ error: 'Не удалось подтвердить операцию. Повтори запрос.' });
    });
  };
  app.use(PLAY_WALLET_PATH, express.json({ limit: '2kb', inflate: false }), bodyError, choose);
}
const startsRound = (body: any) => body?.action === 'start' || body?.kind === 'play' || body?.kind === 'spin';

/** The request being answered works with the cash balance. */
export const onCash = () => request.getStore() === 'cash';

/** The cashier of a player with cash in the games: one balance, and payouts take their money out of the games. */
export function cashierWithGames(payments: PaymentClient, cash?: CashGames): PaymentClient {
  if (!cash) return payments;
  return new Proxy(payments, { get(target, key) {
    if (key === 'snapshot') return (id: string) => cash.cashier(id, () => target.snapshot(id));
    if (key === 'chainPayout') return (id: string, value: any) => cash.active(id) ? cash.withdraw(id, value) : target.chainPayout(id, value);
    if (key === 'chainPayoutVoid') return (id: string, requestId: string) => cash.voidRequest(id, requestId);
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}

/**
 * Requests that spend or fill the test balance outside the casino games: test top-ups and the games of an outside provider. The page of an
 * account that plays with cash shows the cash balance, so these are refused instead of changing a balance the player does not see.
 */
const PLAY_ONLY_PATHS = ['/api/nowpayments-sandbox/deposits', '/api/casinoapipro/sessions'];
export function installPlayOnly(app: Application, store: Pick<AccountStore, 'session'>, cash?: CashGames) {
  if (!cash) return;
  app.post(PLAY_ONLY_PATHS, (req, res, next) => {
    void (async () => cash.active((await store.session(cookieToken(req.headers.cookie)))?.account.id))().then(refused => {
      if (!refused) { next(); return; }
      res.setHeader('Cache-Control', 'no-store');
      res.status(409).json({ error: PLAY_ONLY, rejected: true });
    }, next);
  });
}
