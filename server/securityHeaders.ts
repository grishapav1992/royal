import type { Application } from 'express';

/**
 * Browser protection headers of every page and response.
 *
 * Scripts may come only from this origin: an injected inline script, an inline
 * event handler or a script from another host does not run. WebAssembly stays
 * allowed for the embedded Rive runtime. Styles, images, media, frames and
 * network requests keep their current sources; the policy narrows scripts,
 * plugins, the base URL, form targets and the pages that may frame the site.
 *
 * The mirror edge sends the same policy for the files it serves itself
 * (deployment/mirror-proxy/render-config.sh); a test keeps both copies equal.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https:",
  "font-src 'self' data: https:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "connect-src 'self' data: blob: https: wss:",
  "worker-src 'self' blob:",
  "frame-src 'self' https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export function installSecurityHeaders(app: Application) {
  app.use((_req, res, next) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    next();
  });
}
