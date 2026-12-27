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
import { AuthCodes } from '../../server/mail/authCodes';
import { AdminConfirmation } from '../../server/admin/confirmation';
import { AdminAccess } from '../../server/admin/access';
import { installSessionRefresh, setSessionCookies } from '../../server/sessionCookies';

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
const codes = new AuthCodes(accounts.schema, accounts.ready, send);
await codes.ready;
const confirmation = new AdminConfirmation(accounts, codes, undefined, new AdminAccess(accounts));
const app = express();
// The letters of one visitor are limited, and every test here is a visitor of its own.
app.set('trust proxy', () => true);
installSessionRefresh(app);
const owner = await accounts.login('owner@example.test');
const admin = { FINANCE_ADMIN_ACCOUNT_IDS: owner.account.id };
const { promo } = installPromoCodes(app, { env: admin, worker: false, inviteApi, confirmation });
installAuth(app, { codes, promo });
installFinanceAdmin(app, accounts, admin, { confirmation });
installProgression(app);
// The second server of the suite asks for keys and shares this database.
if (process.env.ROYAL_ADMIN_KEYS !== 'on') await promo.createCampaign(owner.account.id, { id: randomUUID(), code: 'HELLO', type: 'freespin_instant',
  title: 'Подарок', description: '', freeSpinCount: 30, freeSpinStakeUnits: '200000', bonusPercent: null,
  maxBonusCents: null, minDepositCents: 0, maxDepositCents: null, depositWindowHours: null, validUntil: Date.now() + 86400000 });
/** Signs the owner in without a letter: these tests are about the cabinet. */
app.post('/api/test-owner', async (_, res) => { const { token, refresh } = await accounts.login('owner@example.test'); setSessionCookies(res, { access: token, refresh }); res.sendStatus(204); });
/** Every browser has a key of its own. */
const db = accounts.financeAdmin.db;
app.post('/api/test-no-keys', async (_, res) => { await db.prepare('DELETE FROM admin_access_keys').run(); await db.prepare('DELETE FROM admin_access_entries').run(); res.sendStatus(204); });
/** The sign-in was long ago, so it opens no cabinet by itself. One owner serves every test, and the letters of an hour are limited. */
app.post('/api/test-old-session', async (_, res) => { await db.prepare('DELETE FROM auth_code_letters').run(); await db.prepare('UPDATE session_families SET rotated_at=rotated_at-600000').run(); res.sendStatus(204); });
app.post('/api/test-idle', async (_, res) => { await db.prepare('UPDATE admin_access_entries SET seen_at=0').run(); res.sendStatus(204); });
app.post('/api/test-dispatch', async (_, res) => { await sendInvitations(promo.db, inviteApi); res.sendStatus(204); });
app.post('/api/test-spend', async (_, res) => { await promo.db.prepare('UPDATE progression_rewards SET remaining=0').run(); res.sendStatus(204); });
app.get('/api/test-message/:email', (req, res) => res.json(messages.get(req.params.email) ?? {}));
app.get('/api/mail/subscription', (_, res) => res.json({ available: false }));
app.listen(Number(process.env.FIXTURE_PORT ?? 25696), '127.0.0.1');
