import type { Application, Request, RequestHandler, Response } from 'express';
import { AuthError } from '../accounts';
import type { AdminAccess } from './access';

type Handle = (fn: (req: Request, res: Response) => Promise<unknown>) => RequestHandler;

/** The owner check and the origin check of /api/admin have passed; whether the cabinet is open is decided by each step. */
export function installAdminAccess(app: Application, access: AdminAccess, handle: Handle) {
  const body = (req: Request, ...allowed: string[]) => {
    const value = req.body;
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new AuthError(400, 'Некорректный запрос.');
    return value;
  };
  // Every POST of the cabinet carries an origin from the list, checked before this point: the key belongs to that site.
  const origin = (req: Request) => req.get('origin')!, host = (req: Request) => new URL(origin(req)).hostname;
  app.get('/api/admin/access', handle((_req, res) => access.state(res.locals.account, res.locals.session)));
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
