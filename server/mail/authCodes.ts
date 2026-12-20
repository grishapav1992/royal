import { mailerFromEnv, type Mailer, type MailMessage } from './transport';

export type AuthCodeKind = 'signup' | 'password';
export type LetterLanguage = 'ru' | 'en';
export type SendAuthCode = (email: string, code: string, language: LetterLanguage) => Promise<void>;

const copy = {
  ru: {
    signup: { subject: 'Код для регистрации в «Рояле»', lead: 'Введи этот код на сайте, чтобы создать аккаунт:' },
    password: { subject: 'Код для смены пароля в «Рояле»', lead: 'Введи этот код на сайте, чтобы задать новый пароль:' },
    hello: 'Привет!', ttl: 'Код действует 10 минут. Никому его не сообщай.',
    ignore: 'Если это был не ты, ничего не делай: без кода ничего не изменится.',
  },
  en: {
    signup: { subject: 'Your Royal sign-up code', lead: 'Enter this code on the site to create your account:' },
    password: { subject: 'Your Royal password reset code', lead: 'Enter this code on the site to set a new password:' },
    hello: 'Hello!', ttl: 'The code is valid for 10 minutes. Do not share it with anyone.',
    ignore: 'If this was not you, do nothing: nothing changes without the code.',
  },
} as const;

/** A service letter: only the code, no advertising and no links. The code stays out of the subject line. */
export function authCodeLetter(kind: AuthCodeKind, to: string, code: string, language: LetterLanguage): MailMessage {
  const words = copy[language], { subject, lead } = words[kind];
  return { to, subject, text: [words.hello, '', lead, '', code, '', words.ttl, words.ignore].join('\n'),
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;color:#1d1b22">
<p>${words.hello}</p><p>${lead}</p>
<p style="margin:20px 0;font-size:30px;font-weight:bold;letter-spacing:4px">${code}</p>
<p>${words.ttl}</p><p style="color:#77727f;font-size:12px">${words.ignore}</p></div>` };
}

/**
 * Letters with codes have their own switch, separate from promo letters. Without a complete AUTH_MAIL_TRANSPORT nothing
 * changes: accounts are created without a code and password recovery stays off. AUTH_SIGNUP_CODE=true adds the code to sign-up.
 */
export function authCodeSenders(env: NodeJS.ProcessEnv = process.env, mailer: Mailer = authMailer(env)): { sendRecoveryCode?: SendAuthCode; sendSignupCode?: SendAuthCode } {
  const signup = env.AUTH_SIGNUP_CODE?.trim() === 'true';
  if (mailer.kind === 'disabled') {
    if (signup) console.error(JSON.stringify({ event: 'signup-code-disabled', reason: 'AUTH_MAIL_TRANSPORT is not ready' }));
    return {};
  }
  const sender = (kind: AuthCodeKind): SendAuthCode => (email, code, language) => mailer.send(authCodeLetter(kind, email, code, language));
  return { sendRecoveryCode: sender('password'), ...(signup ? { sendSignupCode: sender('signup') } : {}) };
}

function authMailer(env: NodeJS.ProcessEnv): Mailer {
  return mailerFromEnv({ NODE_ENV: env.NODE_ENV, PROMO_MAIL_TRANSPORT: env.AUTH_MAIL_TRANSPORT, PROMO_MAIL_OUTBOX_FILE: env.AUTH_MAIL_OUTBOX_FILE,
    PROMO_MAIL_FROM: env.AUTH_MAIL_FROM, PROMO_MAIL_FROM_NAME: env.AUTH_MAIL_FROM_NAME?.trim() || 'Royal',
    UNIONE_API_KEY: env.UNIONE_API_KEY, UNIONE_OWN_LETTERS: env.UNIONE_OWN_LETTERS });
}
