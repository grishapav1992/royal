import express from 'express';
import { accounts } from '../../server/accounts';
import { installAuth } from '../../server/authRoutes';
import { authMailFromEnv } from '../../server/mail/authApi';
import { AuthLinks } from '../../server/mail/authLinks';

if (process.env.NODE_ENV !== 'test' || process.env.PGHOST !== '127.0.0.1') throw Error('Run with scripts/database-test.ts');
const messages = new Map<string, object>();
const send = authMailFromEnv({ ROYAL_AUTH_MAIL_API_KEY: 'test-key' }, async (_, options) => {
  const { recipientEmail, templateData } = JSON.parse(String(options?.body));
  messages.set(recipientEmail, templateData);
  return Response.json({ queued: [new Headers(options?.headers).get('Idempotency-Key')], duplicates: [] }, { status: 202 });
})!;
const links = new AuthLinks(accounts.schema, accounts.ready, send);
await links.ready;
const app = express();
installAuth(app, { links });
app.get('/api/test-message/:email', (req, res) => res.json(messages.get(req.params.email) ?? {}));
app.get('/api/mail/subscription', (_, res) => res.json({ available: false }));
app.listen(25696, '127.0.0.1');
