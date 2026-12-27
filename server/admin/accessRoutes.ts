import type { Application, Request, RequestHandler, Response } from 'express';
import { AuthError } from '../accounts';
import type { AdminConfirmation } from './confirmation';

type Handle = (fn: (req: Request, res: Response) => Promise<unknown>) => RequestHandler;

/** The sites that show the cabinet (deployment/mirror-proxy/domains.txt). The mirror replaces Origin with the address of this server, so a page names itself. */
export const CABINET_SITES = ['royal-park.top', 'www.royal-park.top', 'royal-club.online', 'www.royal-club.online', 'fresh-royal.xyz'];

/** The owner check and the origin check of /api/admin have passed; whether the cabinet is open is decided by each step. */
export function installAdminAccess(app: Application, confirmation: AdminConfirmation, handle: Handle) {
  const access = confirmation.access!;
  const body = (req: Request, ...allowed: string[]) => {
    const value = req.body;
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new AuthError(400, 'Некорректный запрос.');
    return value;
  };
  // A key belongs to the site of the page. The name the page gave is not trusted: it has to be one of ours, and the device signs its own.
  const origin = (req: Request) => {
    const direct = req.get('origin')!, page = req.get('x-royal-site') ?? direct;
    if (page !== direct && !CABINET_SITES.some(site => page === 'https://' + site)) throw new AuthError(403, 'Этот адрес сайта не разрешён.');
    return page;
  };
  const host = (req: Request) => new URL(origin(req)).hostname;
  app.get('/api/admin/access', handle((_req, res) => access.state(res.locals.account, res.locals.session)));
  if (!access.keysRequired) {
    app.post('/api/admin/access/enter', handle((req, res) => confirmation.enter(res.locals.account, res.locals.session, body(req, 'challenge', 'code'))));
    return;
  }
  app.post('/api/admin/access/question', handle((req, res) => {
    const { purpose, grant } = body(req, 'purpose', 'grant');
    return access.question(res.locals.account, res.locals.session, purpose, host(req), grant);
  }));
  app.post('/api/admin/access/enter', handle((req, res) => access.enter(res.locals.account.id, res.locals.session, origin(req), body(req, 'key', 'code'))));
  app.post('/api/admin/access/confirm', handle((req, res) => access.confirm(res.locals.account.id, res.locals.session, origin(req), body(req, 'key', 'code'))));
  app.post('/api/admin/access/manage', handle((req, res) => access.manage(res.locals.account.id, res.locals.session, origin(req), body(req, 'key', 'code'))));
  app.get('/api/admin/access/keys', handle(async (_req, res) => { await access.require(res.locals.session); return access.keys(res.locals.account.id); }));
  app.post('/api/admin/access/keys', handle((req, res) => access.add(res.locals.account.id, res.locals.session, origin(req), body(req, 'key', 'name'))));
  app.post('/api/admin/access/keys/remove', handle((req, res) => access.remove(res.locals.account.id, res.locals.session, host(req), body(req, 'id', 'grant'))));
  app.post('/api/admin/access/codes', handle((req, res) => access.renewCodes(res.locals.account.id, res.locals.session, body(req, 'grant').grant)));
}
