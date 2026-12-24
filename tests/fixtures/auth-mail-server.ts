import express from 'express';
import { accounts } from '../../server/accounts';
import { installAuth } from '../../server/authRoutes';
import { authMailFromEnv } from '../../server/mail/authApi';
import { randomUUID } from 'node:crypto';
import { installFinanceAdmin } from '../../server/admin/routes';
import { installPromoCodes } from '../../server/promo/routes';
import { sendInvitations } from '../../server/promo/invitations';
import { installProgression } from '../../server/progressionRoutes';
import { emailApiFromEnv } from '../../server/mail/emailApi';
import { AuthLinks } from '../../server/mail/authLinks';

if (process.env.NODE_ENV !== 'test' || process.env.PGHOST !== '127.0.0.1') throw Error('Run with scripts/database-test.ts');
const messages = new Map<string, object>();
const env = { ROYAL_AUTH_MAIL_API_KEY: 'test-key' };
const capture: typeof fetch = async (_, options) => {
  const { recipientEmail, templateData } = JSON.parse(String(options?.body));
  messages.set(recipientEmail, templateData);
  return Response.json({ queued: [new Headers(options?.headers).get('Idempotency-Key')], duplicates: [] }, { status: 202 });
};
const send = authMailFromEnv(env, capture)!;
const inviteApi = emailApiFromEnv(env, capture)!;
const links = new AuthLinks(accounts.schema, accounts.ready, send);
await links.ready;
const app = express();
const owner = await accounts.login('owner@example.test', 'Test-Only-42!');
const admin = { FINANCE_ADMIN_ACCOUNT_IDS: owner.account.id };
const { promo } = installPromoCodes(app, { env: admin, worker: false, inviteApi });
installAuth(app, { links, promo });
installFinanceAdmin(app, accounts, admin);
installProgression(app);
await promo.createCampaign(owner.account.id, { id: randomUUID(), code: 'HELLO', type: 'freespin_instant',
  title: 'Подарок', description: '', freeSpinCount: 30, freeSpinStakeUnits: '200000', bonusPercent: null,
  maxBonusCents: null, minDepositCents: 0, maxDepositCents: null, depositWindowHours: null, validUntil: Date.now() + 86400000 });
app.post('/api/test-dispatch', async (_, res) => { await sendInvitations(promo.db, inviteApi); res.sendStatus(204); });
app.post('/api/test-spend', async (_, res) => { await promo.db.prepare('UPDATE progression_rewards SET remaining=0').run(); res.sendStatus(204); });
app.get('/api/test-message/:email', (req, res) => res.json(messages.get(req.params.email) ?? {}));
app.get('/api/mail/subscription', (_, res) => res.json({ available: false }));
app.listen(25696, '127.0.0.1');
