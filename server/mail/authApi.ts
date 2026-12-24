import { emailApiFromEnv } from './emailApi';

export type AuthCodeLetter = { email: string; code: string };
export type SendAuthCode = (letter: AuthCodeLetter) => Promise<void>;

export function authMailFromEnv(env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch): SendAuthCode | undefined {
  const api = emailApiFromEnv(env, request);
  // The mail service has one template with a code; its subject is "Your sign-in code for …".
  return api && (letter => api.send({ recipientEmail: letter.email, emailType: 'twoFactorAuth', templateData: { loginCode: letter.code } }));
}
