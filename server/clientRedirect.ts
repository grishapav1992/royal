import type { Application } from 'express';

/**
 * The backend host still holds an earlier client. It has no field for the sign-up code, so its pages
 * lead to the site that owns the letters. The API, the sockets and the game packages stay where they are.
 */
export function installClientRedirect(app: Application, site: string | undefined, ownOrigin: string) {
  if (!site || site === ownOrigin) return;
  app.get(['/', '/index.html', '/admin.html', '/mail.html', '/legal.html'], (req, res) => {
    // The browser carries the #fragment over by itself.
    const query = req.originalUrl.indexOf('?');
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, site + (req.path === '/index.html' ? '/' : req.path) + (query < 0 ? '' : req.originalUrl.slice(query)));
  });
}
