import express, { type Application, type RequestHandler, type ErrorRequestHandler } from 'express';
import { accounts, allowedOrigin, cookieToken } from './accounts';
import { CryptoError } from './crypto/config';
import type { PaymentClient } from './payments/client';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { gameAccountId } from '../src/shared/nileWallet';
import { createDemoWalletRequestLimit } from './demoWalletRequestLimit';

/** What a payout took from the games (fundUnits) is between the game server and the payment service; the player sees the payout alone. */
async function payoutOnly(answer: Promise<unknown>): Promise<Record<string, unknown>> {
  const { fundUnits: _internal, payout, ...view } = await answer as Record<string, unknown>;
  if (payout === undefined) return view;
  return { ...view, payout: payout && typeof payout === 'object' ? await payoutOnly(Promise.resolve(payout)) : payout };
}

export function installCryptoWallet(app: Application, store: Pick<PaymentClient, 'snapshot' | 'currencies' | 'displayRate' | 'deposit' | 'quote' | 'withdraw' | 'refresh' | 'receiveIpn'> & Partial<Pick<PaymentClient, 'stars' | 'chain' | 'chainSearch' | 'chainPayouts' | 'chainPayout' | 'chainPayoutCancel' | 'chainPayoutVoid'>> & { play(id: string, value: unknown): Promise<unknown> } = accounts.cryptoWallet,
  session: (token: string | undefined) => Promise<{ account: { id: string } } | null | undefined> = token => accounts.session(token)) {
  const bodyError: ErrorRequestHandler = (error, _req, res, next) => {
    if (error?.type === 'entity.too.large') res.status(413).json({ error: 'Слишком большой запрос.' });
    else if (error?.type === 'entity.parse.failed') res.status(400).json({ error: 'Некорректный запрос.' });
    else next(error);
  };
  app.post('/api/crypto-wallet/ipn', express.json({ limit: '32kb', inflate: false }), bodyError, async (req: express.Request, res: express.Response) => {
    try { await store.receiveIpn(req.body, req.get('x-nowpayments-sig')); res.json({ ok: true }); }
    catch (error) { res.status(error instanceof CryptoError ? error.status : 503).json({ ok: false }); }
  });
  const authorize: RequestHandler = async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Vary', 'Cookie');
    if (!allowedOrigin(req.get('origin')) ) { res.status(403).json({ error: 'Этот источник запросов не разрешен.' }); return; }
    const account = (await session(cookieToken(req.headers.cookie)))?.account;
    if (!account || req.get(WALLET_ACCOUNT_HEADER) !== account.id) { res.status(401).json({ error: 'Войди в свой аккаунт, чтобы использовать кошелек.' }); return; }
    if (Object.keys(req.query).length) { res.status(400).json({ error: 'Параметры запроса не поддерживаются.' }); return; }
    res.locals.accountId = account.id; next();
  };
  app.use('/api/crypto-wallet', authorize, createDemoWalletRequestLimit({ limit: 60 }), express.json({ limit: '2kb', inflate: false }), bodyError);
  const handle = (fn: (req: express.Request, accountId: string) => Promise<unknown>): RequestHandler => async (req, res) => {
    try { res.json(await fn(req, res.locals.accountId)); }
    catch (error) { res.status(error instanceof CryptoError ? error.status : 503).json({ error: error instanceof CryptoError ? error.message : 'Не удалось подтвердить операцию. Проверь ее статус позже.' }); }
  };
  app.get('/api/crypto-wallet', handle((_req, id) => store.snapshot(id)));
  app.get('/api/crypto-wallet/currencies', handle(async () => ({ currencies: await store.currencies() })));
  app.post('/api/crypto-wallet/display-rate', handle(req => {
    if (!req.body || Object.keys(req.body).join(',') !== 'currency') throw new CryptoError(400, 'Некорректный запрос курса.');
    return store.displayRate(req.body.currency);
  }));
  app.post('/api/crypto-wallet/deposits', handle((req, id) => store.deposit(id, req.body)));
  app.get('/api/crypto-wallet/stars', handle(async (_req, id) => store.stars ? store.stars(id) : { enabled: false, operations: [] }));
  app.post('/api/crypto-wallet/stars', handle((req, id) => {
    if (!store.stars) throw new CryptoError(503, 'Оплата Telegram Stars пока не подключена.');
    return store.stars(id, req.body);
  }));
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
  app.post('/api/crypto-wallet/chain/payouts', handle((req, id) => {
    if (!store.chainPayout) throw new CryptoError(503, 'Вывод криптовалютой пока не подключён.');
    const v = req.body;
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'address,amountUnits,id,network,token') {
      throw new CryptoError(400, 'Некорректная заявка на вывод.');
    }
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
  app.post('/api/crypto-wallet/quotes', handle((req, id) => store.quote(id, req.body)));
  app.post('/api/crypto-wallet/withdrawals', handle((req, id) => store.withdraw(id, req.body)));
  app.post('/api/crypto-wallet/rounds', handle((req, id) => store.play(id, req.body)));
  app.post('/api/crypto-wallet/operations/:id/refresh', handle((req, accountId) => {
    if (!gameAccountId(req.params.id) || !req.body || Object.keys(req.body).length) throw new CryptoError(400, 'Некорректный запрос проверки.');
    return store.refresh(accountId, String(req.params.id));
  }));
  return () => {};
}
