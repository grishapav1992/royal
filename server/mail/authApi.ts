import { emailApiFromEnv } from './emailApi';

export type AuthLetter = { email: string; token: string } & (
  | { kind: 'signup'; cancelToken: string }
  | { kind: 'recovery' }
);
export type SendAuthLetter = (letter: AuthLetter) => Promise<void>;

export function authMailFromEnv(env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch): SendAuthLetter | undefined {
  const api = emailApiFromEnv(env, request);
  if (!api) return;
  const page = api.site + '/mail.html#';
  return letter => letter.kind === 'signup'
    ? api.send({ recipientEmail: letter.email, emailType: 'emailVerification', templateData: {
      verificationUrl: page + 'signup=' + letter.token, unsubscribeUrl: page + 'cancel-signup=' + letter.cancelToken } })
    : api.send({ recipientEmail: letter.email, emailType: 'passwordRecovery', templateData: {
      passwordResetUrl: page + 'reset=' + letter.token } });
}
