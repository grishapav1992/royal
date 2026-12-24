/**
 * Cross-origin contract of the mirror topology.
 *
 * A mirror serves the client bundle from its own domain and calls the backend
 * over a public API domain. The backend therefore accepts requests only from
 * the origins the owner declared: an exact allowlist, never a wildcard. The
 * same list decides the session cookie policy, because a cookie that travels
 * from a mirror to the API is a third-party cookie and needs `SameSite=None`.
 *
 * The allowlist is the CSRF defence. A browser sends `Origin` on every
 * cross-origin request, so a request from an undeclared origin is refused
 * before it reaches a route. A request that carries the session cookie but no
 * `Origin` at all is refused as well, because such a request cannot be
 * attributed to a mirror.
 */

import type { Application, Request } from 'express';

/** The session cookie name. A request that carries it must come from a declared origin. */
export const SESSION_COOKIE = 'royal_session';
/** The key that renews the session every hour is a credential of the same player. */
const SESSION_COOKIES = [SESSION_COOKIE, 'royal_refresh'];

/** The allowlist holds mirrors and the canonical site, never a wildcard. */
const MAX_ORIGINS = 64;

/** Split a comma separated origin list and add the canonical public origin. */
export function readAllowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const origins = new Set<string>();
  for (const value of (env.ROYAL_ALLOWED_ORIGINS ?? '').split(',')) {
    const origin = normalizeOrigin(value);
    if (origin) origins.add(origin);
  }
  const canonical = normalizeOrigin(env.PUBLIC_ORIGIN ?? '');
  if (canonical) origins.add(canonical);
  if (origins.size > MAX_ORIGINS) throw new Error('Too many allowed origins');
  return [...origins].sort();
}

/**
 * The cross-origin mode is on as soon as the owner declares mirrors. The
 * monolithic host declares no list and keeps the previous same-origin cookie.
 */
export function crossOriginEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.ROYAL_CROSS_ORIGIN ?? '').trim().toLowerCase();
  if (flag === 'true' || flag === '1') return true;
  if (flag === 'false' || flag === '0') return false;
  return Boolean((env.ROYAL_ALLOWED_ORIGINS ?? '').trim());
}

/** An origin is a scheme and a host. A path, a query or credentials are not an origin. */
export function normalizeOrigin(value: string): string | undefined {
  const text = value.trim();
  if (!text) return;
  let url: URL;
  try { url = new URL(text); } catch { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.username || url.password || url.search || url.hash) return;
  if (url.pathname !== '/' && url.pathname !== '') return;
  return url.origin.toLowerCase();
}

/**
 * Whether an origin may send requests. A request without `Origin` is a
 * service-to-service call and is judged by its own signature, not here.
 */
export function originAllowed(origin: string | undefined, allowed: string[], env: NodeJS.ProcessEnv = process.env): boolean {
  if (!origin) return true;
  const value = normalizeOrigin(origin);
  if (!value) return false;
  if (allowed.includes(value)) return true;
  if (env.NODE_ENV !== 'production') return /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+):\d+$/.test(origin);
  return false;
}

/** The allowlist of the running process. The environment does not change while it runs. */
let cachedKey: string | undefined;
let cachedOrigins: string[] = [];
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const key = (env.ROYAL_ALLOWED_ORIGINS ?? '') + '\n' + (env.PUBLIC_ORIGIN ?? '');
  if (key !== cachedKey) { cachedKey = key; cachedOrigins = readAllowedOrigins(env); }
  return cachedOrigins;
}

/** Whether a request carries the session cookie of a signed-in player. */
export function carriesSessionCookie(req: Request): boolean {
  const cookie = req.headers.cookie;
  if (!cookie) return false;
  return cookie.split(';').map(part => part.trim()).some(part => SESSION_COOKIES.some(name => part.startsWith(name + '=')));
}

function report(origin: string | undefined) {
  const text = (origin ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 200);
  console.warn(JSON.stringify({ event: 'cross-origin-refused', origin: text || undefined }));
}

/**
 * Answer the CORS contract for every route of the application: the allowed
 * origin receives the credential headers, an undeclared origin is refused and
 * a preflight is answered without touching the route.
 */
export function installCors(app: Application, { allowed = allowedOrigins(), crossOrigin = crossOriginEnabled(), env = process.env }: { allowed?: string[]; crossOrigin?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  app.use((req, res, next) => {
    res.vary('Origin');
    const origin = req.get('origin');
    if (!origin) {
      // A request with the session cookie and without an origin cannot be attributed to a mirror.
      if (crossOrigin && carriesSessionCookie(req)) {
        res.status(403).json({ error: 'Источник запроса не указан.' }); return;
      }
      next(); return;
    }
    // The same decision the routes make, so the local development exception stays in one place.
    if (!originAllowed(origin, allowed, env)) {
      report(origin);
      res.status(403).json({ error: 'Источник запроса не разрешён.' }); return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    // The client reads the retry hint of a throttled request, so the browser must expose it.
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Type, Retry-After');
    if (req.method === 'OPTIONS') {
      const requested = (req.get('access-control-request-headers') ?? '').replace(/[^\x20-\x7e,]/g, '').slice(0, 512);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', requested || 'Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
      res.status(204).end(); return;
    }
    next();
  });
}
