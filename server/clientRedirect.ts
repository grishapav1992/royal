import type { Application } from 'express';
import { normalizeOrigin } from './cors';

/**
 * The backend host still holds an earlier client. It has no field for the sign-up code, so its pages
 * lead to the site that owns the letters. The API, the sockets and the game packages stay where they are.
 */
export function installClientRedirect(app: Application, site: string | undefined, ownOrigin: string) {
  if (!site || normalizeOrigin(site) === normalizeOrigin(ownOrigin)) return;
  // The site passes the short /admin on to this host, whose own page asks for scripts the site does not have: a blank page.
  const pages: Record<string, string> = { '/': '/', '/index.html': '/', '/admin': '/admin.html', '/admin.html': '/admin.html', '/mail.html': '/mail.html', '/legal.html': '/legal.html' };
  app.get(Object.keys(pages), (req, res) => {
    // Routes also match other letter cases and a slash at the end; the site would send such an address back here for ever.
    const page = pages[req.path.toLowerCase().replace(/(.)\/$/, '$1')] ?? '/';
    // The browser carries the #fragment over by itself.
    const query = req.originalUrl.indexOf('?');
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, site + page + (query < 0 ? '' : req.originalUrl.slice(query)));
  });
}
