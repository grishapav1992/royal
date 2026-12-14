import express, { type Application, type ErrorRequestHandler } from 'express';
import { accounts, allowedOrigin, cookieToken } from './accounts';
import { createDemoWalletRequestLimit } from './demoWalletRequestLimit';
import { WALLET_ACCOUNT_HEADER } from '../src/shared/walletAccount';
import { validProgressionSnapshot } from '../src/shared/progression';

/** Account and location are determined by the authenticated host. */
export function installProgression(app: Application) {
  app.use('/api/progression', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Cookie');
    if (!allowedOrigin(req.get('origin')) ) {
      res.status(403).json({ error: 'Этот источник запросов не разрешён.' }); return;
    }
    const account = (await accounts.session(cookieToken(req.headers.cookie)))?.account;
    if (!account || req.get(WALLET_ACCOUNT_HEADER) !== account.id) {
      res.status(401).json({ error: 'Войди в аккаунт, чтобы открыть уровни.' }); return;
    }
    if (Object.keys(req.query).length) {
      res.status(400).json({ error: 'Параметры запроса не поддерживаются.' }); return;
    }
    res.locals.accountId = account.id;
    next();
  }, createDemoWalletRequestLimit(), express.json({ limit: '2kb', inflate: false }));
  const bodyError: ErrorRequestHandler = (error, _req, res, next) => {
    if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) {
      res.status(error.status).json({ error: 'Некорректный запрос.' });
    } else next(error);
  };
  app.use('/api/progression', bodyError);

  app.get('/api/progression', async (_req, res) => {
    try {
      const snapshot = await accounts.progression.snapshot(res.locals.accountId);
      if (!validProgressionSnapshot(snapshot)) throw Error('invalid_progression_response');
      res.json(snapshot);
    } catch {
      res.status(503).json({ error: 'Не удалось подтвердить уровни. Обнови данные.' });
    }
  });
  app.post('/api/progression/reward-notices', async (req, res) => {
    const level = req.body?.level;
    if (!Number.isInteger(level) || level < 1 || level > 100) { res.sendStatus(400); return; }
    try {
      res.sendStatus(await accounts.progression.acknowledgeReward(res.locals.accountId, level) ? 204 : 404);
    } catch { res.sendStatus(503); }
  });
  app.use('/api/progression', (_req, res) => { res.status(405).json({ error: 'Операция не поддерживается.' }); });
}
