import type { Application } from 'express';
import { accounts } from './accounts';
import { CryptoError } from './crypto/config';
import type { ChargeFine } from './clubSanctions';

// Install after the demo wallet router to share its authorization and request limit.
// cash: the debit for a request to the address of the cash balance; server/cash/routes.ts lets only players of that balance use it.
export function installClubFineRoutes(app: Application, cash?: ChargeFine) {
  const path = '/api/demo-wallet/club-fine';
  app.get(path, async (_req, res) => {
    const accountId = res.locals.accountId;
    if (typeof accountId !== 'string') { res.sendStatus(401); return; }
    try {
      const serverNow = Date.now();
      res.json({ sanction: await accounts.clubSanctions.active(accountId, serverNow), serverNow });
    } catch { res.status(503).json({ error: 'Не удалось загрузить штраф.' }); }
  });
  app.post(path, async (req, res) => {
    const accountId = res.locals.accountId;
    if (typeof accountId !== 'string') { res.sendStatus(401); return; }
    try {
      const result = await accounts.clubSanctions.pay(accountId, req.body, undefined, res.locals.cashAddress ? cash : undefined);
      if (result.status === 'paid' && !result.replayed) accounts.events.emit('club-fine-paid', accountId, result.receipt.sanctionId);
      res.json({ ...result, serverNow: Date.now() });
    } catch (error) {
      if (error instanceof CryptoError) res.status(error.status).json({ error: error.message });
      else res.status(503).json({ error: 'Ответ по оплате штрафа не подтверждён. Повтори тот же запрос.' });
    }
  });
}
