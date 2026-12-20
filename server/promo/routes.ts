import express, { type Application, type ErrorRequestHandler, type RequestHandler } from 'express';
import { accounts, allowedOrigin, cookieToken, AuthError, type AccountStore } from '../accounts';
import { CryptoError } from '../crypto/config';
import { createDemoWalletRequestLimit } from '../demoWalletRequestLimit';
import { adminIds, requireFinanceAdmin } from '../admin/validation';
import { WALLET_ACCOUNT_HEADER } from '../../src/shared/walletAccount';
import { PromoError, PromoStore } from './store';
import { startPromoWorker, type LeftLetters } from './notifier';
import { mailerFromEnv, mailSiteUrl, type Mailer } from '../mail/transport';

const errorText = (error: unknown) => error instanceof PromoError || error instanceof CryptoError || error instanceof AuthError ? error.message : '';
const errorStatus = (error: unknown) => error instanceof PromoError || error instanceof CryptoError || error instanceof AuthError ? error.status : 503;

/** Player and administration endpoints. Administration is mounted before the finance cabinet, which answers 404 for unknown paths. */
export function installPromoCodes(app: Application, options: { store?: AccountStore; promo?: PromoStore; mailer?: Mailer; env?: NodeJS.ProcessEnv;
  clubUrl?: string; worker?: boolean;
  /** The consent tables that the letters are checked against. */ mailReady?: Promise<unknown>;
  leftLetters?: LeftLetters } = {}) {
  const store = options.store ?? accounts, env = options.env ?? process.env;
  const promo = options.promo ?? new PromoStore(store.progression.db, { prerequisite: Promise.all([store.ready, store.progression.ready, options.mailReady]),
    moneyAllowed: accountId => store.financeAdmin.assertAllowed(accountId).then(() => true, () => false) });
  const mailer = options.mailer ?? mailerFromEnv(env);
  const stop = options.worker === false ? () => {} : startPromoWorker(promo, mailer, options.clubUrl ?? mailSiteUrl(env), options.leftLetters);

  // ---- Player ----
  app.use('/api/promo', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Vary', 'Cookie');
    if (!allowedOrigin(req.get('origin'))) { res.status(403).json({ error: 'Этот источник запросов не разрешён.' }); return; }
    const account = (await store.session(cookieToken(req.headers.cookie)).catch(() => undefined))?.account;
    if (!account || req.get(WALLET_ACCOUNT_HEADER) !== account.id) { res.status(401).json({ error: 'Войди в аккаунт, чтобы ввести промокод.' }); return; }
    if (Object.keys(req.query).length) { res.status(400).json({ error: 'Параметры запроса не поддерживаются.' }); return; }
    res.locals.accountId = account.id; next();
  }, createDemoWalletRequestLimit(), express.json({ limit: '1kb', inflate: false }));
  app.use('/api/promo', ((error, _req, res, next) => {
    if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) res.status(error.status).json({ error: 'Некорректный запрос промокода.' });
    else next(error);
  }) as ErrorRequestHandler);
  const player = (fn: (accountId: string, req: express.Request) => Promise<unknown>): RequestHandler => async (req, res) => {
    try { res.json(await fn(res.locals.accountId, req)); }
    catch (error) { res.status(errorStatus(error)).json({ error: errorText(error) || 'Промокод не проверен. Повтори через минуту.' }); }
  };
  app.get('/api/promo', player(async accountId => ({ promos: await promo.list(accountId), grantCodes: await promo.grantCodes(accountId) })));
  app.post('/api/promo/redeem', player(async (accountId, req) => {
    if (!req.body || Object.keys(req.body).join(',') !== 'code') throw new PromoError(400, 'Введи промокод.');
    await store.financeAdmin.assertAllowed(accountId);
    return promo.redeem(accountId, req.body.code);
  }));
  app.use('/api/promo', (_req, res) => { res.status(405).json({ error: 'Операция не поддерживается.' }); });

  // ---- Administration ----
  const ids = adminIds(env), confirmations = new Map<string, number[]>();
  app.use('/api/admin/promo', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Vary', 'Cookie'); res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (!allowedOrigin(req.get('origin'))) throw new CryptoError(403, 'Источник запроса не разрешён.');
      const session = await store.session(cookieToken(req.headers.cookie));
      if (!session) throw new CryptoError(401, 'Войди в аккаунт владельца.');
      requireFinanceAdmin(session.account.id, ids);
      if (req.method !== 'GET' && (!req.get('origin') || req.get('x-royal-admin-account') !== session.account.id))
        throw new CryptoError(403, 'Обнови кабинет и повтори действие.');
      res.locals.actorId = session.account.id; next();
    } catch (error) { res.status(errorStatus(error)).json({ error: errorText(error) || 'Кабинет временно недоступен.' }); }
  }, express.json({ limit: '64kb', inflate: false }));
  app.use('/api/admin/promo', ((error, _req, res, next) => {
    if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) res.status(error.status === 413 ? 413 : 400).json({ error: 'Некорректный запрос кабинета.' });
    else next(error);
  }) as ErrorRequestHandler);
  const admin = (fn: (actorId: string, req: express.Request) => Promise<unknown>): RequestHandler => async (req, res) => {
    try { res.json(await fn(res.locals.actorId, req)); }
    catch (error) { res.status(errorStatus(error)).json({ error: errorText(error) || 'Действие не подтверждено. Обнови список и проверь результат.' }); }
  };
  const query = (req: express.Request, key: string) => typeof req.query[key] === 'string' && req.query[key] !== '' ? req.query[key] as string : undefined;
  app.get('/api/admin/promo/session', admin(async () => ({ mail: mailer.kind })));
  app.get('/api/admin/promo/campaigns', admin(async () => ({ campaigns: await promo.campaigns() })));
  app.post('/api/admin/promo/campaigns', admin((actorId, req) => promo.createCampaign(actorId, req.body)));
  app.post('/api/admin/promo/campaigns/:id/state', admin(async (_actorId, req) => promo.setCampaignState(req.params.id, req.body?.state)));
  app.post('/api/admin/promo/issue', admin(async (actorId, req) => {
    const value = req.body as Record<string, unknown> | undefined;
    if (!value || Object.keys(value).some(k => !['id', 'campaignId', 'players', 'password'].includes(k))) throw new PromoError(400, 'Некорректная выдача.');
    const now = Date.now(), recent = (confirmations.get(actorId) ?? []).filter(at => now - at < 60000);
    if (recent.length >= 10) throw new PromoError(429, 'Слишком много подтверждений. Подожди минуту.');
    confirmations.set(actorId, [...recent, now]);
    await store.verifyPassword(actorId, value.password);
    const { password: _password, ...command } = value;
    return promo.issue(actorId, command);
  }));
  app.get('/api/admin/promo/codes', admin(async (_actorId, req) => promo.codes({ campaignId: query(req, 'campaignId'), status: query(req, 'status'),
    query: query(req, 'query'), page: query(req, 'page') === undefined ? undefined : Number(query(req, 'page')) })));
  app.get('/api/admin/promo/codes/:id/events', admin(async (_actorId, req) => ({ events: await promo.events(req.params.id) })));
  app.post('/api/admin/promo/codes/:id/cancel', admin((actorId, req) => promo.cancel(actorId, req.params.id)));
  app.use('/api/admin/promo', (_req, res) => { res.status(404).json({ error: 'Метод кабинета не найден.' }); });
  return { promo, stop };
}
