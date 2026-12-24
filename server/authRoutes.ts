import express, { type Application, type Request, type Response } from 'express';
import { accounts, allowedOrigin, AuthError, cookieToken, cookieValue, DEVICE_AGE, REFRESH_COOKIE } from './accounts';
import type { PromoStore } from './promo/store';
import type { AuthCodes } from './mail/authCodes';
import { SignupAddressLimit, signupAddress } from './signupLimit';
import { adultConfirmations } from './adultConfirmations';
import { clearSessionCookies, sessionCookieOptions, setSessionCookies } from './sessionCookies';

/** Both cookies travel only to the sign-in route: the known browser and the challenge its last code belongs to. */
const DEVICE_COOKIE = 'royal_device', CHALLENGE_COOKIE = 'royal_code', SIGN_IN_PATH = '/api/auth/login';
const CHALLENGE_AGE = 60 * 60 * 1000;

/** Without the mail service a local or test server takes the address at its word. A production server then signs nobody in. */
export const openSignIn = (env: NodeJS.ProcessEnv = process.env) => env.NODE_ENV !== 'production' && !env.PUBLIC_ORIGIN?.startsWith('https://');

export function installAuth(app: Application, { codes, promo }: { codes?: AuthCodes; promo?: Pick<PromoStore, 'redeemInvitation'> } = {}) {
  if (process.env.NODE_ENV === 'production' && !process.env.PUBLIC_ORIGIN?.startsWith('https://')) throw new Error('PUBLIC_ORIGIN must be an HTTPS URL in production');
  // The host configures the trusted proxy hops. A standalone fixture keeps the historical single hop.
  if (app.get('trust proxy') === false) app.set('trust proxy', 1);
  const attempts = new Map<string, { count: number; until: number }>();
  const signups = new SignupAddressLimit();
  // A whole office or a mobile operator may share one address, so this is far above what one person needs.
  const letters = new SignupAddressLimit(60, undefined, { message: 'Слишком много писем. Попробуй позже.', code: 'mail_limited' });
  // The player's 18+ statement travels with the account in sign-in answers; the client asks for it once.
  const adults = adultConfirmations(accounts.schema, accounts.ready);
  const timer = setInterval(() => { for (const [key, value] of attempts) if (value.until < Date.now()) attempts.delete(key); signups.prune(); letters.prune(); }, 60000); timer.unref();
  const cookieOptions = sessionCookieOptions();
  app.use('/api/auth', (_req, res, next) => { res.setHeader('Cache-Control','no-store'); next(); }, express.json({ limit: '4kb', inflate: false }), (req, res, next) => {
    if (!allowedOrigin(req.get('origin'))) { res.status(403).json({ error: 'Этот источник запросов не разрешён.' }); return; }
    next();
  });
  const token = (req: Request) => cookieToken(req.headers.cookie);
  const guarded = (action: (req: Request, res: Response) => void | Promise<void>) => async (req: Request, res: Response) => {
    try { await action(req,res); } catch (error) {
      if (error instanceof AuthError) {
        const retryIn = error.retryAt === undefined ? undefined : Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000));
        if (retryIn !== undefined) res.setHeader('Retry-After', retryIn);
        res.status(error.status).json({ error: error.message, code: error.code });
      } else { console.error('Account operation failed'); res.status(500).json({ error: 'Не получилось войти. Попробуй ещё раз.' }); }
    }
  };
  const requestBudget = (key: string, res: Response, limit: number) => {
    const now = Date.now();
    let entry = attempts.get(key);
    if (!entry || entry.until <= now) { entry = { count: 0, until: now + 15 * 60000 }; attempts.set(key, entry); }
    if (entry.count >= limit) {
      res.setHeader('Retry-After', Math.ceil((entry.until - now) / 1000));
      throw new AuthError(429, 'Слишком много запросов. Попробуй чуть позже.');
    }
    entry.count++;
  };
  app.post(SIGN_IN_PATH, guarded(async (req, res) => {
    requestBudget(`login:${signupAddress(req.ip)}`, res, 160);
    const device = cookieValue(req.headers.cookie, DEVICE_COOKIE), challenge = cookieValue(req.headers.cookie, CHALLENGE_COOKIE);
    const enter = (email: unknown) => accounts.login(email, device, () => signups.take(req.ip));
    if (!codes && !openSignIn()) throw new AuthError(503, 'Вход временно недоступен. Попробуй позже.', 'mail_unavailable');
    if (codes && req.body?.code === undefined) {
      const known = await accounts.knownDevice(req.body?.email, device);
      const sent = await codes.request({ purpose: 'sign-in', email: req.body?.email, challenge, allowance: known ? 'device' : 'common', network: signupAddress(req.ip) }, () => letters.take(req.ip));
      res.cookie(CHALLENGE_COOKIE, sent.challenge, { ...cookieOptions, path: SIGN_IN_PATH, maxAge: CHALLENGE_AGE });
      // The codes of the answers keep their first names: pages opened before the update still understand them.
      throw sent.kept ? new AuthError(403, 'Новое письмо пока не отправить. Введи код из последнего письма.', 'signup_code_kept', sent.retryAt)
        : new AuthError(403, 'Мы отправили код на почту. Введи его, чтобы войти.', 'signup_code_required', sent.retryAt);
    }
    const result = codes ? await codes.confirm({ purpose: 'sign-in', email: req.body?.email, challenge, code: req.body.code }, enter) : await enter(req.body?.email);
    if (codes) await codes.prove(result.account.id, result.account.email);
    const invitation = req.body?.invitation;
    let reward: { code: string; spins: number } | null | undefined;
    if (invitation && promo) {
      try {
        await accounts.financeAdmin.assertAllowed(result.account.id);
        const applied = await promo.redeemInvitation(result.account.id, invitation);
        reward = { code: applied.promo.code, spins: applied.spinsLeft };
      } catch (error) {
        // A stale or foreign invitation must never prevent sign-in or reveal the recipient. Without an answer the client keeps the link.
        const status = (error as { status?: unknown }).status;
        reward = typeof status === 'number' && status !== 429 && status < 500 ? null : undefined;
      }
    }
    await accounts.logout(token(req), cookieValue(req.headers.cookie, REFRESH_COOKIE));
    setSessionCookies(res, { access: result.token, refresh: result.refresh });
    res.clearCookie(CHALLENGE_COOKIE, { ...cookieOptions, path: SIGN_IN_PATH });
    if (result.device) res.cookie(DEVICE_COOKIE, result.device, { ...cookieOptions, path: SIGN_IN_PATH, maxAge: DEVICE_AGE });
    res.json({ account: result.account, reward, adult: await adults.confirmed(result.account.id) });
  }));
  // Pages opened before the update still offer to restore the password.
  app.use('/api/auth/recovery', (_req, res) => { res.status(410).json({ error: 'Пароль больше не нужен. Обнови страницу и войди по коду из письма.', code: 'password_retired' }); });
  app.get('/api/auth/me', guarded(async (req,res) => {
    const account = (await accounts.session(token(req)))?.account ?? null;
    res.json({ account, adult: account ? await adults.confirmed(account.id) : false });
  }));
  app.post('/api/auth/adult', guarded(async (req,res) => {
    const session = await accounts.session(token(req));
    if (!session) throw new AuthError(401,'Войди в аккаунт ещё раз.');
    if (req.body?.confirm !== true) throw new AuthError(400,'Подтверди, что тебе исполнилось 18 лет.');
    await adults.confirm(session.account.id);
    res.json({ adult: true });
  }));
  app.post('/api/auth/name-availability', guarded(async (req, res) => {
    const session = await accounts.session(token(req));
    if (!session) throw new AuthError(401, 'Войди в аккаунт ещё раз.');
    requestBudget('names:' + session.account.id, res, 180);
    res.json({ available: await accounts.nameAvailable(session.account.id, req.body?.name) });
  }));
  app.post('/api/auth/character', guarded(async (req,res) => {
    const session = await accounts.session(token(req));
    if (!session) throw new AuthError(401,'Войди в аккаунт ещё раз.');
    await accounts.select(session.account.id,req.body?.skin,req.body?.name,req.body?.appearance);
    res.json({ account: (await accounts.session(token(req)))?.account ?? null });
  }));
  app.post('/api/auth/profile', guarded(async (req,res) => {
    const session = await accounts.session(token(req));
    if (!session) throw new AuthError(401,'Войди в аккаунт ещё раз.');
    await accounts.rename(session.account.id,req.body?.name);
    res.json({ account: (await accounts.session(token(req)))?.account ?? null });
  }));
  app.post('/api/auth/logout', guarded(async (req,res) => {
    await accounts.logout(token(req), cookieValue(req.headers.cookie, REFRESH_COOKIE)); clearSessionCookies(res); res.json({ ok: true });
  }));
}
