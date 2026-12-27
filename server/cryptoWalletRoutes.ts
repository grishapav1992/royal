import express, { type Application, type RequestHandler, type ErrorRequestHandler } from 'express';
import { accounts, allowedOrigin, AuthError, cookieToken } from './accounts';
import { CryptoError } from './crypto/config';
import type { PaymentClient } from './payments/client';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { gameAccountId } from '../src/shared/nileWallet';
import { createDemoWalletRequestLimit } from './demoWalletRequestLimit';
import { PayoutConfirmation } from './payoutConfirmation';

/** What a payout took from the games (fundUnits) is between the game server and the payment service; the player sees the payout alone. */
async function payoutOnly(answer: Promise<unknown>): Promise<Record<string, unknown>> {
  const { fundUnits: _internal, payout, ...view } = await answer as Record<string, unknown>;
  if (payout === undefined) return view;
  return { ...view, payout: payout && typeof payout === 'object' ? await payoutOnly(Promise.resolve(payout)) : payout };
}

export function installCryptoWallet(app: Application, store: Pick<PaymentClient, 'snapshot'> & Partial<Pick<PaymentClient, 'chain' | 'chainSearch' | 'chainPayouts' | 'chainPayout' | 'chainPayoutCancel' | 'chainPayoutVoid' | 'chainPayoutAddress' | 'chainPayoutAddressConfirm'>> = accounts.cryptoWallet,
  session: (token: string | undefined) => Promise<{ account: { id: string; email?: string } } | null | undefined> = token => accounts.session(token),
  confirmation = new PayoutConfirmation(store)) {
  const bodyError: ErrorRequestHandler = (error, _req, res, next) => {
    if (error?.type === 'entity.too.large') res.status(413).json({ error: 'Слишком большой запрос.' });
    else if (error?.type === 'entity.parse.failed') res.status(400).json({ error: 'Некорректный запрос.' });
    else next(error);
  };
  const authorize: RequestHandler = async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Vary', 'Cookie');
    if (!allowedOrigin(req.get('origin')) ) { res.status(403).json({ error: 'Этот источник запросов не разрешен.' }); return; }
    const account = (await session(cookieToken(req.headers.cookie)))?.account;
    if (!account || req.get(WALLET_ACCOUNT_HEADER) !== account.id) { res.status(401).json({ error: 'Войди в свой аккаунт, чтобы использовать кошелек.' }); return; }
    if (Object.keys(req.query).length) { res.status(400).json({ error: 'Параметры запроса не поддерживаются.' }); return; }
    res.locals.accountId = account.id; res.locals.email = account.email ?? ''; next();
  };
  app.use('/api/crypto-wallet', authorize, createDemoWalletRequestLimit({ limit: 60 }), express.json({ limit: '2kb', inflate: false }), bodyError);
  const handle = (fn: (req: express.Request, accountId: string, email: string) => Promise<unknown>): RequestHandler => async (req, res) => {
    try { res.json(await fn(req, res.locals.accountId, res.locals.email)); }
    catch (error) {
      // A letter that cannot be sent or a wrong code (AuthError) says which it was, so the window knows what to show.
      if (error instanceof AuthError) { res.status(error.status).json({ error: error.message, code: error.code, ...(error.retryAt ? { retryAt: error.retryAt } : {}) }); return; }
      res.status(error instanceof CryptoError ? error.status : 503).json({ error: error instanceof CryptoError ? error.message : 'Не удалось подтвердить операцию. Проверь ее статус позже.' });
    }
  };
  app.get('/api/crypto-wallet', handle((_req, id) => store.snapshot(id)));
  app.get('/api/crypto-wallet/chain', handle(async (_req, id) => store.chain ? store.chain(id)
    : { enabled: false, minDepositUnits: '1000000', pooledUnits: '0', networks: [], searches: [], deposits: [] }));
  app.post('/api/crypto-wallet/chain/search', handle((req, id) => {
    if (!store.chainSearch) throw new CryptoError(503, 'Пополнение криптовалютой пока не подключено для этого аккаунта.');
    if (!req.body || typeof req.body !== 'object' || Object.keys(req.body).join(',') !== 'network' || typeof req.body.network !== 'string'
      || !/^[a-z][a-z0-9-]{1,31}$/.test(req.body.network)) throw new CryptoError(400, 'Некорректный запрос проверки перевода.');
    return store.chainSearch(id, { network: req.body.network });
  }));
  // Player payouts of the own gateway; the payment service checks the request in full.
  app.get('/api/crypto-wallet/chain/payouts', handle(async (_req, id) => store.chainPayouts ? store.chainPayouts(id) : { enabled: false, networks: [], payouts: [] }));
  // The letter with a code for a withdrawal to a wallet the casino does not know yet (PayoutConfirmation).
  app.post('/api/crypto-wallet/chain/payouts/letter', handle((req, accountId, email) => {
    const v = req.body;
    if (!v || typeof v !== 'object' || Array.isArray(v) || !['address,id,network', 'address,challenge,id,network'].includes(Object.keys(v).sort().join(','))
      || !gameAccountId(v.id) || typeof v.network !== 'string' || typeof v.address !== 'string') throw new CryptoError(400, 'Некорректная заявка на вывод.');
    return confirmation.letter({ id: accountId, email }, v.id, { network: v.network, address: v.address }, v.challenge);
  }));
  app.post('/api/crypto-wallet/chain/payouts', handle(async (req, id, email) => {
    if (!store.chainPayout) throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    const { challenge, code, ...v } = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {} as Record<string, unknown>;
    if (Object.keys(v).sort().join(',') !== 'address,amountUnits,id,network,token' || !gameAccountId(v.id) || typeof v.network !== 'string'
      || typeof v.address !== 'string') throw new CryptoError(400, 'Некорректная заявка на вывод.');
    // Before anything is taken from the balance of the games: a refusal here leaves the request unmade.
    await confirmation.require({ id, email }, v.id, { network: v.network, address: v.address }, { challenge, code });
    return payoutOnly(store.chainPayout(id, { id: v.id, network: v.network, token: v.token, address: v.address, amountUnits: v.amountUnits }));
  }));
  app.post('/api/crypto-wallet/chain/payouts/:id/cancel', handle((req, accountId) => {
    if (!store.chainPayoutCancel) throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    if (!gameAccountId(req.params.id) || !req.body || Object.keys(req.body).length) throw new CryptoError(400, 'Некорректный запрос отмены вывода.');
    return store.chainPayoutCancel(accountId, String(req.params.id));
  }));
  // «Не отправлять заявку» after a lost answer: the payment service voids the request id, or answers with the payout the request made.
  app.post('/api/crypto-wallet/chain/payouts/:id/void', handle((req, accountId) => {
    if (!store.chainPayoutVoid) throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    if (!gameAccountId(req.params.id) || !req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length) {
      throw new CryptoError(400, 'Некорректная заявка на вывод.');
    }
    return payoutOnly(store.chainPayoutVoid(accountId, String(req.params.id)));
  }));
  return () => {};
}
