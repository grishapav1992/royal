import express, { type Application, type Request, type Response } from 'express';
import { accounts, allowedOrigin, AuthError, cookieToken, DEVICE_AGE, SESSION_AGE } from './accounts';
import { crossOriginEnabled } from './cors';
import { SignupAddressLimit, signupAddressLimit } from './signupLimit';
import { SIGNUP_CODE_INVALID_MESSAGE, SIGNUP_CODE_REQUIRED_MESSAGE, signupCodes } from './signupCodes';
import type { LetterLanguage, SendAuthCode } from './mail/authCodes';
import { MailRejectedError } from './mail/unione';
import { adultConfirmations } from './adultConfirmations';

/** The known-browser cookie travels only to the sign-in route. */
const DEVICE_COOKIE = 'royal_device';
const deviceCookie = (cookie: string | undefined) => cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(DEVICE_COOKIE + '='))?.slice(DEVICE_COOKIE.length + 1);

const letterLanguage = (req: Request): LetterLanguage => req.body?.language === 'en' ? 'en' : 'ru';
const codeNeeded = new Error('A new address must be confirmed first');
/** Letters with codes allowed per player address for each account it may create in an hour. */
const LETTERS_PER_SIGNUP = 3;

/** With sendSignupCode a new address gets a code by email first, and the account appears only after the right code. */
export function installAuth(app: Application, { sendRecoveryCode, sendSignupCode }: { sendRecoveryCode?: SendAuthCode; sendSignupCode?: SendAuthCode } = {}) {
  if (process.env.NODE_ENV === 'production' && !process.env.PUBLIC_ORIGIN?.startsWith('https://')) throw new Error('PUBLIC_ORIGIN must be an HTTPS URL in production');
  // The host configures the trusted proxy hops. A standalone fixture keeps the historical single hop.
  if (app.get('trust proxy') === false) app.set('trust proxy', 1);
  const attempts = new Map<string, { count: number; until: number }>();
  let hashing = 0;
  const signups = new SignupAddressLimit();
  const signupLimit = signupAddressLimit();
  const signupLetters = new SignupAddressLimit(signupLimit === undefined ? undefined : signupLimit * LETTERS_PER_SIGNUP);
  const codes = sendSignupCode ? signupCodes(accounts.schema, accounts.ready) : undefined;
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
        const canRecover = !!sendRecoveryCode && (error.code === 'invalid_credentials' || error.code === 'login_locked');
        res.status(error.status).json({ error: error.message, code: error.code, canRecover });
      } else { console.error('Account operation failed'); res.status(500).json({ error: 'Не получилось войти. Попробуй ещё раз.' }); }
    }
  };
  const limitPasswordWork = (key: string, res: Response, limit: number) => {
    const now = Date.now();
    let entry = attempts.get(key);
    if (!entry || entry.until <= now) { entry = { count: 0, until: now + 15 * 60000 }; attempts.set(key, entry); }
    if (entry.count >= limit) {
      res.setHeader('Retry-After', Math.ceil((entry.until - now) / 1000));
      throw new AuthError(429, 'Слишком много запросов. Попробуй чуть позже.');
    }
    if (hashing >= 4) throw new AuthError(429, 'Сервер занят. Попробуй через несколько секунд.');
    entry.count++;
    hashing++;
  };
  app.post('/api/auth/login', guarded(async (req,res) => {
    limitPasswordWork(`login:${req.ip}`, res, 80);
    let letter: { email: string; code?: string; issuedAt: number; resendAt: number } | undefined;
    try {
      const withCode = req.body?.code !== undefined;
      const confirmed = !!codes && withCode && await codes.verify(req.body.email, req.body.code);
      try {
        const result = await accounts.login(req.body?.email,req.body?.password,deviceCookie(req.headers.cookie),() => {
          if (codes && !confirmed) throw withCode ? new AuthError(400, SIGNUP_CODE_INVALID_MESSAGE, 'signup_code_invalid') : codeNeeded;
          signups.take(req.ip);
        });
        if (confirmed) await codes!.consume(result.account.email);
        await accounts.logout(token(req));
        res.cookie('royal_session',result.token,{...cookieOptions,maxAge:SESSION_AGE});
        if (result.device) res.cookie(DEVICE_COOKIE,result.device,{...cookieOptions,path:'/api/auth/login',maxAge:DEVICE_AGE});
        res.json({ account: result.account, adult: await adults.confirmed(result.account.id) });
        return;
      } catch (error) { if (error !== codeNeeded) throw error; }
      signups.check(req.ip);
      const email = String(req.body.email).trim().toLowerCase();
      letter = { email, ...await codes!.issue(email, () => signupLetters.take(req.ip)) };
    } finally { hashing--; }
    // The password slot is free again: a slow mail service must not hold up the sign-ins of other players.
    if (letter.code) {
      try { await sendSignupCode!(letter.email, letter.code, letterLanguage(req)); }
      catch (error) {
        console.error(JSON.stringify({ event: 'auth-mail-failed', kind: 'signup', error: (error as Error)?.message }));
        await codes!.cancel(letter.email, letter.issuedAt);
        throw error instanceof MailRejectedError
          ? new AuthError(400, 'Почта не принимает письма на этот адрес. Проверь его или укажи другой.', 'mail_rejected')
          : new AuthError(503, 'Не удалось отправить письмо с кодом. Попробуй ещё раз.', 'mail_failed');
      }
    }
    throw new AuthError(403, SIGNUP_CODE_REQUIRED_MESSAGE, 'signup_code_required', letter.resendAt);
  }));
  if (sendRecoveryCode) {
    const recover = (action: (req: Request, res: Response) => Promise<void>) => guarded(async (req, res) => {
      limitPasswordWork(`recovery:${req.ip}`, res, 40);
      try { await action(req, res); } finally { hashing--; }
    });
    app.post('/api/auth/recovery/request', recover(async (req, res) => {
      let letter: [email: string, code: string] | undefined;
      await accounts.requestPasswordCode(req.body?.email, async (email, code) => { letter = [email, code]; });
      // The letter leaves after the answer: the answer neither waits for the mail service nor shows whether the account exists.
      if (letter) void sendRecoveryCode(...letter, letterLanguage(req)).catch(error =>
        console.error(JSON.stringify({ event: 'auth-mail-failed', kind: 'password', error: (error as Error)?.message })));
      res.status(202).json({ ok: true });
    }));
    app.post('/api/auth/recovery/verify', recover(async (req, res) => {
      const resetToken = await accounts.verifyPasswordCode(req.body?.email, req.body?.code);
      res.json({ resetToken });
    }));
    app.post('/api/auth/recovery/reset', recover(async (req, res) => {
      await accounts.resetPassword(req.body?.email, req.body?.resetToken, req.body?.password);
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
