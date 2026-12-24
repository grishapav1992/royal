import express, { type Application, type Request, type Response } from 'express';
import { accounts, allowedOrigin, AuthError, cookieToken, DEVICE_AGE, SESSION_AGE, type SendRecoveryCode } from './accounts';
import { crossOriginEnabled } from './cors';
import type { PromoStore } from './promo/store';
import { expiredLink, type AuthLinks } from './mail/authLinks';
import { SignupAddressLimit, signupAddress } from './signupLimit';
import { adultConfirmations } from './adultConfirmations';

/** The known-browser cookie travels only to the sign-in route. */
const DEVICE_COOKIE = 'royal_device';
const deviceCookie = (cookie: string | undefined) => cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(DEVICE_COOKIE + '='))?.slice(DEVICE_COOKIE.length + 1);

export function installAuth(app: Application, { sendRecoveryCode, links, promo }: { sendRecoveryCode?: SendRecoveryCode; links?: AuthLinks; promo?: Pick<PromoStore, 'redeemInvitation'> } = {}) {
  if (process.env.NODE_ENV === 'production' && !process.env.PUBLIC_ORIGIN?.startsWith('https://')) throw new Error('PUBLIC_ORIGIN must be an HTTPS URL in production');
  // The host configures the trusted proxy hops. A standalone fixture keeps the historical single hop.
  if (app.get('trust proxy') === false) app.set('trust proxy', 1);
  const attempts = new Map<string, { count: number; until: number }>();
  let hashing = 0;
  const signups = new SignupAddressLimit();
  const signupLetters = new SignupAddressLimit(20);
  const signupNeeded = new Error('Signup requires email verification');
  // The player's 18+ statement travels with the account in sign-in answers; the client asks for it once.
  const adults = adultConfirmations(accounts.schema, accounts.ready);
  const timer = setInterval(() => { for (const [key, value] of attempts) if (value.until < Date.now()) attempts.delete(key); signups.prune(); signupLetters.prune(); }, 60000); timer.unref();
  // A session cookie that travels from a mirror to the API is a third-party cookie and needs SameSite=None.
  const crossOrigin = crossOriginEnabled();
  const cookieOptions = { httpOnly: true, secure: crossOrigin || process.env.NODE_ENV === 'production',
    sameSite: (crossOrigin ? 'none' : 'lax') as 'none' | 'lax', path: '/' };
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
        const canRecover = !!(links || sendRecoveryCode) && (error.code === 'invalid_credentials' || error.code === 'login_locked');
        res.status(error.status).json({ error: error.message, code: error.code, canRecover });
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
    return entry;
  };
  const limitPasswordWork = (key: string, res: Response, limit: number) => {
    const entry = requestBudget(key, res, limit);
    if (hashing >= 4) throw new AuthError(429, 'Сервер занят. Попробуй через несколько секунд.');
    entry.count++;
    hashing++;
  };
  app.post('/api/auth/login', guarded(async (req, res) => {
    limitPasswordWork(`login:${signupAddress(req.ip)}`, res, 80);
    try {
      const enter = (email: unknown, confirmed = !links) => accounts.login(email, req.body?.password, deviceCookie(req.headers.cookie), () => {
        if (!confirmed) throw signupNeeded;
        signups.take(req.ip);
      });
      const result = await enter(req.body?.email).catch(error => {
        // The code counts only for an address without an account: a player who has one signs in by password alone.
        if (error !== signupNeeded || req.body?.code === undefined) throw error;
        return links!.confirm(req.body.email, req.body.code, email => enter(email, true));
      });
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
      await accounts.logout(token(req));
      res.cookie('royal_session', result.token, { ...cookieOptions, maxAge: SESSION_AGE });
      if (result.device) res.cookie(DEVICE_COOKIE, result.device, { ...cookieOptions, path: '/api/auth/login', maxAge: DEVICE_AGE });
      res.json({ account: result.account, reward, adult: await adults.confirmed(result.account.id) });
      return;
    } catch (error) {
      if (error !== signupNeeded) throw error;
    } finally { hashing--; }
    // Only the new-account hook can reach here. Do not hold a password slot while contacting the mail service.
    signups.check(req.ip);
    const { retryAt, kept } = await links!.signup(req.body.email, () => signupLetters.take(req.ip));
    throw kept ? new AuthError(403, 'Новое письмо пока не отправить. Введи код из последнего письма.', 'signup_code_kept', retryAt)
      : new AuthError(403, 'Мы отправили код на почту. Введи его, чтобы создать аккаунт.', 'signup_code_required', retryAt);
  }));
  if (links || sendRecoveryCode) {
    const recover = (action: (req: Request, res: Response) => Promise<void>) => guarded(async (req, res) => {
      limitPasswordWork(`recovery:${signupAddress(req.ip)}`, res, 40);
      try { await action(req, res); } finally { hashing--; }
    });
    app.post('/api/auth/recovery/request', recover(async (req, res) => {
      if (links) {
        await links.recovery(req.body?.email);
        res.status(202).json({ ok: true, delivery: 'link' });
      } else {
        await accounts.requestPasswordCode(req.body?.email, sendRecoveryCode!);
        res.status(202).json({ ok: true });
      }
    }));
    if (!links) app.post('/api/auth/recovery/verify', recover(async (req, res) => {
      const resetToken = await accounts.verifyPasswordCode(req.body?.email, req.body?.code);
      res.json({ resetToken });
    }));
    app.post('/api/auth/recovery/reset', recover(async (req, res) => {
      try { await accounts.resetPassword(req.body?.email, req.body?.resetToken, req.body?.password); }
      catch (error) {
        if (links && error instanceof AuthError && error.code === 'reset_expired') throw expiredLink();
        throw error;
      }
      res.json({ ok: true });
    }));
  }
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
    requestBudget('names:' + session.account.id, res, 180).count++;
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
    await accounts.logout(token(req)); res.clearCookie('royal_session',cookieOptions); res.json({ ok: true });
  }));
}
