import { miraLanguage, miraText } from './miraLanguages';
import express, { type Application } from 'express';
import { accounts, allowedOrigin, cookieToken } from './accounts';
import { MiraError, MiraService } from './mira';
import { MiraMemoryStore } from './miraMemory';
import { MiraBudget } from './miraBudget';
import { MiraBarTalk } from './miraBarTalk';
import { miraBarChatMode } from './miraScripted';
import { MIRA_BAR_TALK_PATH } from '../src/shared/miraBarTalk';
import { adultConfirmations } from './adultConfirmations';

export function installMira(app: Application) {
  const memory = new MiraMemoryStore(accounts.schema, accounts.ready);
  const budget = new MiraBudget(accounts.schema, memory.ready);
  const service = new MiraService(fetch, memory, Date.now, id => accounts.drinking.read(id), id => accounts.skinStudio.appearanceContext(id), budget,
    // The model talks only inside «Бар Миры»; at the bar Mira answers with prepared lines unless MIRA_BAR_CHAT=ai.
    () => miraBarChatMode());
  const slotTalk = new MiraBarTalk({ memory, budget });
  const adults = adultConfirmations(accounts.schema, accounts.ready);
  app.use('/api/npc/mira', express.json({ limit: '4kb', inflate: false }), async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.locals.miraLanguage = miraLanguage(req.get('Accept-Language'));
    res.setHeader('Content-Language', res.locals.miraLanguage);
    if (!allowedOrigin(req.get('origin')) ) { res.status(403).json({ error: miraText[res.locals.miraLanguage as keyof typeof miraText].origin }); return; }
    const account = (await accounts.session(cookieToken(req.headers.cookie)))?.account;
    if (!account) { res.status(401).json({ error: miraText[res.locals.miraLanguage as keyof typeof miraText].login }); return; }
    res.locals.accountId = account.id; res.locals.accountName = account.name; next();
  });
  app.get('/api/npc/mira', async (req, res) => {
    try { res.json(await service.resume(res.locals.accountId, res.locals.accountName, res.locals.miraLanguage)); }
    catch { res.status(500).json({ error: miraText[res.locals.miraLanguage as keyof typeof miraText].remember }); }
  });
  app.post('/api/npc/mira', async (req, res) => {
    try { res.json(await service.respond(res.locals.accountId, req.body?.message, res.locals.miraLanguage)); }
    catch (error) { res.status(error instanceof MiraError ? error.status : 500).json({ error: error instanceof MiraError ? error.message : miraText[res.locals.miraLanguage as keyof typeof miraText].talk }); }
  });
  app.post('/api/npc/mira/reset', async (_req, res) => {
    try { await service.reset(res.locals.accountId, res.locals.miraLanguage); res.json({ ok: true }); }
    catch (error) { res.status(error instanceof MiraError ? error.status : 500).json({ error: miraText[res.locals.miraLanguage as keyof typeof miraText].reset }); }
  });
  // Talk inside «Бар Миры»: same sign-in, origin check and daily ceilings as the bar conversation.
  app.post(MIRA_BAR_TALK_PATH, async (req, res) => {
    try {
      // Adult talk follows the player's own 18+ statement kept on the server, never the client's word.
      const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
      const context = body.context && typeof body.context === 'object' ? body.context as Record<string, unknown> : {};
      const adult = await adults.confirmed(res.locals.accountId);
      res.json(await slotTalk.respond(res.locals.accountId, { ...body, context: { ...context, adult } }, res.locals.miraLanguage));
    }
    catch (error) { res.status(error instanceof MiraError ? error.status : 500).json({ error: error instanceof MiraError ? error.message : miraText[res.locals.miraLanguage as keyof typeof miraText].talk }); }
  });
  return budget.ready;
}
