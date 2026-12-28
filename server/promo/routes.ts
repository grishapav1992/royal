import express, { type Application, type ErrorRequestHandler, type RequestHandler } from 'express';
import { accounts, allowedOrigin, cookieToken, AuthError, type AccountStore } from '../accounts';
import { CryptoError } from '../crypto/config';
import { createDemoWalletRequestLimit } from '../demoWalletRequestLimit';
import { AdminConfirmation } from '../admin/confirmation';
import { logFailure } from '../admin/failure';
import { adminIds, requireFinanceAdmin } from '../admin/validation';
import { WALLET_ACCOUNT_HEADER } from '../../src/shared/walletAccount';
import { HOLIDAY_FOYER } from '../../src/shared/floorDecor';
import { invitePlayers, sendInvitations, unsubscribeInvitation, type InviteApi } from './invitations';
import { addRecipients, mailingStats, pauseMailing, prepareMailings, startMailing } from './mailing';
import { PromoError, PromoStore, type PromoCash } from './store';
import { startPromoWorker, type LeftLetters } from './notifier';
import { mailerFromEnv, mailSiteUrl, type Mailer } from '../mail/transport';

const errorText = (error: unknown) => error instanceof PromoError || error instanceof CryptoError || error instanceof AuthError ? error.message : '';
/** The cabinet asks for a code from a letter when it sees this code of an answer. */
const errorCode = (error: unknown) => error instanceof AuthError ? { code: error.code } : {};
const errorStatus = (error: unknown) => error instanceof PromoError || error instanceof CryptoError || error instanceof AuthError ? error.status : 503;

/** Player and administration endpoints. Administration is mounted before the finance cabinet, which answers 404 for unknown paths. */
export function installPromoCodes(app: Application, options: { store?: AccountStore; promo?: PromoStore; mailer?: Mailer; env?: NodeJS.ProcessEnv;
  clubUrl?: string; worker?: boolean; inviteApi?: InviteApi; confirmation?: AdminConfirmation; cashSchema?: string; cash?: PromoCash;
  /** The consent tables that the letters are checked against. */ mailReady?: Promise<unknown>;
  leftLetters?: LeftLetters } = {}) {
  const store = options.store ?? accounts, env = options.env ?? process.env;
  const promo = options.promo ?? new PromoStore(store.progression.db, { cashSchema: options.cashSchema, cash: options.cash,
    prerequisite: Promise.all([store.ready, store.progression.ready, options.mailReady]),
    moneyAllowed: accountId => store.financeAdmin.assertAllowed(accountId).then(() => true, () => false) });
  const mailer = options.mailer ?? mailerFromEnv(env), confirmation = options.confirmation ?? new AdminConfirmation(store);
  const stopPromo = options.worker === false ? () => {} : startPromoWorker(promo, mailer, options.clubUrl ?? mailSiteUrl(env), options.leftLetters);

  const { inviteApi } = options;
  let sending = false;
  const timer = options.worker !== false && inviteApi ? setInterval(async () => {
    if (sending) return;
    sending = true;
    try {
      await promo.ready;
      // A failed preparation must not hold back letters that are already prepared.
      try { await prepareMailings(promo.db, Date.now()); } catch { console.warn('Promo mailing preparation failed'); }
      await sendInvitations(promo.db, inviteApi);
    } catch { console.warn('Promo invitation queue unavailable'); }
    finally { sending = false; }
  }, 5000) : undefined;
  timer?.unref();
  const stop = () => { clearInterval(timer); stopPromo(); };

  // Opt-out also works before the recipient has a Royal account. A GET never changes state.
  app.post('/api/promo-invitations/unsubscribe', (req, res, next) => {
    res.locals.accountId = req.ip; next();
  }, createDemoWalletRequestLimit({ limit: 30 }), express.json({ limit: '1kb', inflate: false }), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!allowedOrigin(req.get('origin')) || (!req.get('origin') && req.get('sec-fetch-site') === 'cross-site')) { res.sendStatus(403); return; }
    try { await promo.ready; res.json(await unsubscribeInvitation(promo.db, req.body?.token)); }
    catch (error) { res.status(errorStatus(error)).json({ error: errorText(error) || 'Повтори позже.' }); }
  });

  // ---- Player ----
  app.use('/api/promo', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Vary', 'Cookie');
    if (!allowedOrigin(req.get('origin')) || (!req.get('origin') && req.get('sec-fetch-site') === 'cross-site')) { res.status(403).json({ error: 'Этот источник запросов не разрешён.' }); return; }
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
  app.post('/api/promo/chest', player(async (accountId, req) => {
    if (!HOLIDAY_FOYER) throw new PromoError(404, 'Сундуки сейчас недоступны.');
    const keys = Object.keys(req.body ?? {}).sort().join(',');
    const check = keys === 'action' && req.body.action === 'check';
    const open = keys === 'action,dayStartedAt' && req.body.action === 'open' && Number.isSafeInteger(req.body.dayStartedAt);
    if (!check && !open) throw new PromoError(400, 'Проверь условия открытия сундука.');
    await store.financeAdmin.assertAllowed(accountId);
    return promo.dailyChest(accountId, open ? req.body.dayStartedAt : undefined);
  }));
  app.post('/api/promo/activate', player(async (accountId, req) => {
    if (!req.body || Object.keys(req.body).join(',') !== 'token') throw new PromoError(400, 'Проверь ссылку.');
    await store.financeAdmin.assertAllowed(accountId);
    return promo.redeemInvitation(accountId, req.body.token);
  }));
  app.post('/api/promo/redeem', player(async (accountId, req) => {
    if (!req.body || Object.keys(req.body).join(',') !== 'code') throw new PromoError(400, 'Введи промокод.');
    await store.financeAdmin.assertAllowed(accountId);
    return promo.redeem(accountId, req.body.code);
  }));
  app.use('/api/promo', (_req, res) => { res.status(405).json({ error: 'Операция не поддерживается.' }); });

  // ---- Administration ----
  const ids = adminIds(env);
  app.use('/api/admin/promo', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Vary', 'Cookie'); res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (!allowedOrigin(req.get('origin'))) throw new CryptoError(403, 'Источник запроса не разрешён.');
      const session = await store.session(cookieToken(req.headers.cookie));
      if (!session) throw new CryptoError(401, 'Войди в аккаунт владельца.');
      requireFinanceAdmin(session.account.id, ids);
      if (req.method !== 'GET' && (!req.get('origin') || req.get('x-royal-admin-account') !== session.account.id))
        throw new CryptoError(403, 'Обнови кабинет и повтори действие.');
      await confirmation.entered(session.hash);
      res.locals.actorId = session.account.id; res.locals.session = session.hash; next();
    } catch (error) { res.status(errorStatus(error)).json({ error: errorText(error) || 'Кабинет временно недоступен.', ...errorCode(error) }); }
  }, express.json({ limit: '64kb', inflate: false }));
  app.use('/api/admin/promo', ((error, _req, res, next) => {
    if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) res.status(error.status === 413 ? 413 : 400).json({ error: 'Некорректный запрос кабинета.' });
    else next(error);
  }) as ErrorRequestHandler);
  const admin = (fn: (actorId: string, req: express.Request) => Promise<unknown>): RequestHandler => async (req, res) => {
    try { res.json(await fn(res.locals.actorId, req)); }
    catch (error) {
      if (!errorText(error)) logFailure('admin-promo', error, String(req.route?.path ?? ''));
      res.status(errorStatus(error)).json({ error: errorText(error) || 'Действие не подтверждено. Обнови список и проверь результат.', ...errorCode(error) });
    }
  };
  const query = (req: express.Request, key: string) => typeof req.query[key] === 'string' && req.query[key] !== '' ? req.query[key] as string : undefined;
  app.get('/api/admin/promo/session', admin(async () => ({ mail: mailer.kind, invitations: !!inviteApi })));
  app.get('/api/admin/promo/campaigns', admin(async () => {
    const campaigns = await promo.campaigns();
    if (!inviteApi) return { campaigns };
    const stats = await promo.db.prepare(`SELECT campaign_id,
      COUNT(*) FILTER (WHERE delivery='queued' AND expires_at>?) AS pending,
      COUNT(*) FILTER (WHERE delivery='accepted') AS accepted,
      COUNT(*) FILTER (WHERE delivery='failed') AS failed,
      COUNT(*) FILTER (WHERE claimed_account IS NOT NULL) AS claimed
      FROM promo_invitations GROUP BY campaign_id`).all(Date.now());
    return { campaigns, invitations: Object.fromEntries(stats.map(row => [row.campaign_id, row])), mailings: await mailingStats(promo.db, Date.now()) };
  }));
  app.post('/api/admin/promo/campaigns', admin((actorId, req) => promo.createCampaign(actorId, req.body)));
  /** Runs after the command itself is checked: the owner gets no letter for a form with a mistake. */
  const confirmed = (req: express.Request) => () => confirmation.require(req.res!.locals.session);
  /** The journal of the cabinet: who changed what the players and the letters depend on. */
  const note = (actorId: string, action: string, text: string) => store.financeAdmin.note(actorId, 'promo', action, text);
  const codeOf = async (id: unknown) => String((await promo.db.prepare('SELECT code FROM promo_campaigns WHERE id=?').get(id).catch(() => undefined))?.code ?? id);
  app.post('/api/admin/promo/campaigns/:id/state', admin(async (actorId, req) => {
    const campaign = await promo.setCampaignState(req.params.id, req.body?.state, confirmed(req));
    await note(actorId, 'promo-' + campaign.state, 'Промокод ' + campaign.code);
    return campaign;
  }));
  /** A pause only stops letters. Starting the mailing and adding people to one already going is what the owner confirms. */
  const mailing = (keys: string[], fn: (actorId: string, body: Record<string, unknown>, req: express.Request) => Promise<unknown>) => admin(async (actorId, req) => {
    if (!inviteApi) throw new PromoError(503, 'Отправка приглашений не подключена.');
    if (!req.body || Object.keys(req.body).sort().join(',') !== keys.join(',')) throw new PromoError(400, 'Некорректная рассылка.');
    await promo.ready;
    return fn(actorId, req.body, req);
  });
  app.post('/api/admin/promo/mailing/recipients', mailing(['campaignId', 'rows'], async (actorId, body, req) => {
    const result = await addRecipients(promo.db, body, Date.now(), confirmed(req));
    await note(actorId, 'promo-recipients', `Промокод ${await codeOf(body.campaignId)}: сохранено адресов ${result.saved}`);
    return result;
  }));
  app.post('/api/admin/promo/mailing/start', mailing(['adultsOnly', 'campaignId', 'dailyLimit'], async (actorId, command, req) => {
    const result = await startMailing(promo.db, actorId, command, Date.now(), confirmed(req));
    await note(actorId, 'promo-mailing-start', `Промокод ${await codeOf(command.campaignId)}: писем в день ${result.dailyLimit}`);
    return result;
  }));
  app.post('/api/admin/promo/mailing/pause', mailing(['campaignId'], async (actorId, body) => {
    const result = await pauseMailing(promo.db, actorId, body.campaignId, Date.now());
    await note(actorId, 'promo-mailing-pause', 'Промокод ' + await codeOf(body.campaignId));
    return result;
  }));
  app.post('/api/admin/promo/preview', admin((_actorId, req) => promo.preview(req.body)));
  app.post(['/api/admin/promo/issue', '/api/admin/promo/invitations'], admin(async (actorId, req) => {
    const inviting = /\/invitations\/?$/i.test(req.path);
    if (inviting && !inviteApi) throw new PromoError(503, 'Отправка приглашений не подключена.');
    const value = req.body as Record<string, unknown> | undefined;
    if (!value || Object.keys(value).some(k => !['id', 'campaignId', 'players', inviting ? 'adultsOnly' : 'levels'].includes(k))) throw new PromoError(400, 'Некорректная выдача.');
    if (inviting) {
      await promo.ready;
      return invitePlayers(promo.db, actorId, value, Date.now(), confirmed(req));
    }
    return promo.issue(actorId, value, confirmed(req));
  }));
  app.get('/api/admin/promo/codes', admin(async (_actorId, req) => promo.codes({ campaignId: query(req, 'campaignId'), status: query(req, 'status'),
    query: query(req, 'query'), page: query(req, 'page') === undefined ? undefined : Number(query(req, 'page')) })));
  app.get('/api/admin/promo/codes/:id/events', admin(async (_actorId, req) => ({ events: await promo.events(req.params.id) })));
  app.post('/api/admin/promo/codes/:id/cancel', admin((actorId, req) => promo.cancel(actorId, req.params.id)));
  app.use('/api/admin/promo', (_req, res) => { res.status(404).json({ error: 'Метод кабинета не найден.' }); });
  return { promo, stop };
}
