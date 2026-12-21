import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { emailApiFromEnv, type EmailMessage } from '../server/mail/emailApi';

const senderDomain = 'royal-park.top', site = 'https://' + senderDomain;
const recipientEmail = 'sample@example.test';
const env = { ROYAL_AUTH_MAIL_API_KEY: 'test-key' };
const withdrawal = { withdrawalAmount: 'EUR 55.00', paymentMethod: 'Card', withdrawalReference: 'DEMO-123' };
const cases: EmailMessage[] = [
  { recipientEmail, emailType: 'promo', templateData: { promoCode: 'WELCOME', promoDescription: 'Бонус за регистрацию',
    promoActivationUrl: site + '/activate', unsubscribeUrl: site + '/unsubscribe', privacyPolicyUrl: site + '/privacy',
    termsOfUseUrl: site + '/terms' } },
  { recipientEmail, emailType: 'emailVerification', templateData: { verificationUrl: site + '/confirm', unsubscribeUrl: site + '/unsubscribe' } },
  { recipientEmail, emailType: 'passwordRecovery', templateData: { passwordResetUrl: site + '/recoverPassword?token=demo-only' } },
  { recipientEmail, emailType: 'twoFactorAuth', templateData: { loginCode: '012345' } },
  { recipientEmail, emailType: 'withdrawalConfirmation', templateData: { confirmationCode: '004821' } },
  { recipientEmail, emailType: 'withdrawalPending', templateData: withdrawal },
  { recipientEmail, emailType: 'withdrawalSuccess', templateData: withdrawal },
  { recipientEmail, emailType: 'withdrawalClosed', templateData: withdrawal },
];

test('all eight documented types post only their required fields and accept the matching receipt', async () => {
  for (const message of cases) {
    const id = randomUUID(), sendAt = new Date('2024-01-01T00:00:00.777Z');
    let calls = 0;
    const api = emailApiFromEnv(env, async (url, init) => {
      assert.equal(url, 'https://mail.fresh-royal.xyz:8443/api/v1/email');
      assert.equal(init?.method, 'POST');
      assert.equal(init?.redirect, 'error');
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('Authorization'), 'Bearer test-key');
      assert.equal(headers.get('Idempotency-Key'), id);
      assert.deepEqual(JSON.parse(String(init?.body)), { recipientEmail, sendAt: '2024-01-01T00:00:00Z',
        emailType: message.emailType, templateData: { senderDomain, ...message.templateData } });
      calls++;
      return Response.json(calls === 1 ? { queued: [id], duplicates: [] } : { queued: [], duplicates: [id] }, { status: 202 });
    })!;
    const scheduled = { ...message, sendAt, idempotencyKey: id.toUpperCase() };
    await api.send(scheduled);
    await api.send(scheduled);
    assert.equal(calls, 2);
  }
});

test('rejects invalid codes, domains, extra fields and invalid scheduling before transmission', async () => {
  let calls = 0;
  const api = emailApiFromEnv(env, async () => { calls++; throw Error('unexpected network call'); })!;
  for (const msg of [
    { ...cases[0], templateData: { ...cases[0].templateData, promoCode: 'a'.repeat(101) } },
    { ...cases[1], templateData: { ...cases[1].templateData, senderDomain: 'other.test' } },
    ...['https://royal-park.top@other.test/', site + '.other.test/', site + '/\\other.test', 'http://royal-park.top/']
      .map(passwordResetUrl => ({ ...cases[2], templateData: { passwordResetUrl } })),
    { ...cases[3], templateData: { loginCode: 123456 } },
    { ...cases[3], templateData: { loginCode: '12345' } },
    { ...cases[4], templateData: { confirmationCode: '12345a' } },
    { ...cases[5], templateData: { ...withdrawal, paymentMethod: '' } },
    { ...cases[6], templateData: { ...withdrawal, withdrawalReference: 'x'.repeat(129) } },
    { ...cases[7], templateData: { ...withdrawal, withdrawalAmount: 'x'.repeat(65) } },
    { ...cases[4], sendAt: new Date(Date.now() + 31 * 86400_000) },
    { ...cases[4], idempotencyKey: 'not-uuid' },
    { ...cases[4], emailType: 'unknown' },
    { ...cases[4], recipientEmail: 'a@example.test,b@example.test' },
  ]) await assert.rejects(api.send(msg as EmailMessage), /Invalid mail/);
  assert.equal(calls, 0);
});

test('transport errors never return provider details or credentials', async () => {
  const api = emailApiFromEnv(env, async () => { throw Error('test-key ' + recipientEmail); })!;
  await assert.rejects(api.send(cases[3]), { message: 'Mail unavailable' });
});
