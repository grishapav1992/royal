import { emailApiFromEnv } from './emailApi';

/** money: the code confirms money actions of the cabinet or a player's withdrawal and opens nothing. */
export type AuthCodeLetter = { email: string; code: string; money?: boolean };
export type SendAuthCode = (letter: AuthCodeLetter) => Promise<void>;

export function authMailFromEnv(env: NodeJS.ProcessEnv = process.env, request: typeof fetch = fetch): SendAuthCode | undefined {
  const api = emailApiFromEnv(env, request);
  // The subjects of the two templates are "Your sign-in code for …" and "Your … withdrawal confirmation code": whoever is asked for a code sees what it is for.
  return api && (({ email: recipientEmail, code, money }) => api.send(money
    ? { recipientEmail, emailType: 'withdrawalConfirmation', templateData: { confirmationCode: code } }
    : { recipientEmail, emailType: 'twoFactorAuth', templateData: { loginCode: code } }));
}
