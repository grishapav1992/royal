import type { Application, CookieOptions, Request, Response } from 'express';
import { ACCESS_AGE, ACCESS_COOKIE, accounts, allowedOrigin, cookieValue, REFRESH_COOKIE, SESSION_AGE, type AccountStore, type SessionKeys } from './accounts';
import { crossOriginEnabled } from './cors';

/** A session cookie that travels from a mirror to the API is a third-party cookie and needs SameSite=None. */
export function sessionCookieOptions(): CookieOptions {
  const crossOrigin = crossOriginEnabled();
  return { httpOnly: true, secure: crossOrigin || process.env.NODE_ENV === 'production', sameSite: crossOrigin ? 'none' : 'lax', path: '/' };
}
export function setSessionCookies(res: Response, { access, refresh }: SessionKeys) {
  // Some answers of the API are public and kept for a year: never the one that carries the keys of a player.
  const setHeader = res.setHeader.bind(res);
  res.setHeader = (name, value) => setHeader(name, name.toLowerCase() === 'cache-control' ? 'private, no-store' : value);
  res.setHeader('Cache-Control', 'private, no-store');
  const options = sessionCookieOptions();
  res.cookie(ACCESS_COOKIE, access, { ...options, maxAge: ACCESS_AGE });
  res.cookie(REFRESH_COOKIE, refresh, { ...options, maxAge: SESSION_AGE });
}
export function clearSessionCookies(res: Response) {
  const options = sessionCookieOptions();
  res.clearCookie(ACCESS_COOKIE, options); res.clearCookie(REFRESH_COOKIE, options);
}
const withAccess = (req: Request, access: string) => {
  const rest = (req.headers.cookie ?? '').split(';').map(part => part.trim()).filter(part => part && !part.startsWith(ACCESS_COOKIE + '='));
  req.headers.cookie = [...rest, ACCESS_COOKIE + '=' + access].join('; ');
};

/**
 * The browser drops the access cookie after an hour. The next request to the API brings only the refresh key, receives a new
 * pair and is answered as usual, so neither the club, nor a game package, nor the cabinet has to know about the exchange.
 */
export function installSessionRefresh(app: Application, store: AccountStore = accounts) {
  app.use('/api', async (req, res, next) => {
    const access = cookieValue(req.headers.cookie, ACCESS_COOKIE), refresh = cookieValue(req.headers.cookie, REFRESH_COOKIE);
    if ((!access && !refresh) || !allowedOrigin(req.get('origin'))) { next(); return; }
    try {
      if (refresh) await store.acknowledge(refresh);
      // A session opened before the hourly keys moves to them when the site or the cabinet is opened.
      const keys = access ? refresh || !/^\/(auth\/me|admin\/session)$/.test(req.path) ? undefined : await store.adopt(access) : await store.refresh(refresh);
      if (keys) { setSessionCookies(res, keys); withAccess(req, keys.access); }
      else if (!access) clearSessionCookies(res);
      next();
    } catch {
      // A failure here is not a sign-out: the player keeps the keys and repeats the request.
      console.error('Session refresh failed');
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).json({ error: 'Сервер временно недоступен. Попробуй ещё раз.' });
    }
  });
}
