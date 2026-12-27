import {skinOfferId,type SkinOfferId} from '../src/shared/skinStudio';
import express, { type Application, type RequestHandler } from 'express';
import { accounts, allowedOrigin, cookieToken } from './accounts';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { SkinStudioError, type SkinStudioStore } from './skinStudio';

export async function installSkinStudio(app: Application, store: SkinStudioStore = accounts.skinStudio,
  session: (token: string | undefined) => Promise<{ account: { id: string; skin: number | null } } | null | undefined> = token => accounts.session(token), startWorker = true,
  /** Chooses the balance of a new order before the shop accepts it (server/cash/skins.ts). */
  balance: RequestHandler = (_req, _res, next) => { next(); }) {
  await store.ready;
  for (const part of ['body', 'mount', 'manifest'] as const) app.get('/api/skin-studio/assets/:id' + (part === 'body' ? '' : '/' + part), async (req, res) => {
    try {
      const account = (await session(cookieToken(req.headers.cookie)))?.account;
      const asset = await store.asset(String(req.params.id), account?.id, part);
      if (!asset) { res.status(404).end(); return; }
      if (!asset.public) res.setHeader('Vary', 'Cookie');
      const settled = !('settled' in asset) || asset.settled;
      res.setHeader('Cache-Control', asset.public && settled ? 'public, max-age=31536000, immutable' : asset.public ? 'public, max-age=60' : 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if ('manifest' in asset) res.json(asset.manifest); else res.type('png').send(asset.image);
    } catch { res.status(503).end(); }
  });
  app.use('/api/skin-studio', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Vary', 'Cookie');
    if (!allowedOrigin(req.get('origin')) ) { res.status(403).json({ error: 'Этот источник запросов не разрешён.' }); return; }
    try {
      const account = (await session(cookieToken(req.headers.cookie)))?.account;
      if (!account || account.skin === null || req.get(WALLET_ACCOUNT_HEADER) !== account.id) { res.status(401).json({ error: 'Войди в свой аккаунт и выбери персонажа.' }); return; }
      const offerId=skinOfferId(req.query.offerId);if(!offerId){res.status(400).json({error:'Неизвестное место заказа образа.'});return;}
      res.locals.offerId=offerId;res.locals.accountId = account.id; next();
    } catch { res.status(503).json({ error: 'Не удалось проверить аккаунт.' }); }
  }, express.json({ limit: '1600kb', inflate: false }));
  const handle = (action: (req: express.Request, id: string,offerId:SkinOfferId) => Promise<unknown>): RequestHandler => async (req, res) => {
    try { res.json(await action(req, res.locals.accountId,res.locals.offerId)); }
    catch (error) { res.status(error instanceof SkinStudioError ? error.status : 503).json({ error: error instanceof SkinStudioError ? error.message : 'Не удалось проверить генерацию. Обнови её статус.' }); }
  };
  app.get('/api/skin-studio', handle((_req, id,offerId) => store.snapshot(id,offerId)));
  app.post('/api/skin-studio/generations', balance, handle((req, id,offerId) => store.create(id, req.body,offerId)));
  app.post('/api/skin-studio/choose', handle((req, id,offerId) => {
    if (!req.body || Object.keys(req.body).sort().join(',') !== 'jobId,skinId' || typeof req.body.jobId !== 'string' || typeof req.body.skinId !== 'string') throw new SkinStudioError(400, 'Выбери один из готовых образов.');
    return store.choose(id, req.body.jobId, req.body.skinId,offerId);
  }));
  app.post('/api/skin-studio/regenerate', handle((req, id,offerId) => {
    if (!req.body || Object.keys(req.body).join(',') !== 'jobId' || typeof req.body.jobId !== 'string') throw new SkinStudioError(400, 'Выбери свой заказ.');
    return store.regenerate(id, req.body.jobId,offerId);
  }));
  app.post('/api/skin-studio/equip', handle((req, id,offerId) => {
    if (!req.body || Object.keys(req.body).join(',') !== 'skinId' || typeof req.body.skinId !== 'string') throw new SkinStudioError(400, 'Выбери образ из гардероба.');
    return store.equip(id, req.body.skinId,offerId);
  }));
  app.use('/api/skin-studio', ((error, _req, res, _next) => {
    res.status(error?.type === 'entity.too.large' ? 413 : 400).json({ error: 'Некорректный запрос генерации.' });
  }) as express.ErrorRequestHandler);
  const tick = () => { void store.tick().catch(() => { console.error('Skin studio worker temporarily unavailable'); }); };
  const timer = startWorker ? setInterval(tick, 2000) : undefined; timer?.unref(); if (startWorker) tick();
  return async () => { clearInterval(timer); await store.drain(); };
}
