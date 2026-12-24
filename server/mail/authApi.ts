import { emailApiFromEnv } from './emailApi';

export type AuthLetter = { email: string } & (
  | { kind: 'signup'; code: string }
  | { kind: 'recovery'; token: string }
);
export type SendAuthLetter = (letter: AuthLetter) => Promise<void>;

export function authMailFromEnv(env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch): SendAuthLetter | undefined {
  const api = emailApiFromEnv(env, request);
  if (!api) return;
  return letter => letter.kind === 'signup'
    // The mail service has one template with a code; its subject is "Your sign-in code for …".
    ? api.send({ recipientEmail: letter.email, emailType: 'twoFactorAuth', templateData: { loginCode: letter.code } })
    : api.send({ recipientEmail: letter.email, emailType: 'passwordRecovery', templateData: {
      passwordResetUrl: api.site + '/mail.html#reset=' + letter.token } });
}
