import type { emailApiFromEnv } from '../mail/emailApi';
import { logFailure } from '../admin/failure';

type Mail = Pick<NonNullable<ReturnType<typeof emailApiFromEnv>>, 'site' | 'send'>;
export type SupportLetters = { /** False when the letter did not go out. */ replied: (email: string, ticket: number) => Promise<boolean> };

/**
 * «Есть ответ по заявке № 1042» with a link and without the answer itself. The mail service has to know the template supportReply first
 * (docs/support-desk.md), so the letters are off until SUPPORT_REPLY_LETTERS=1.
 */
export function supportLetters(mail: Mail | undefined, env: NodeJS.ProcessEnv = process.env): SupportLetters | undefined {
  if (!mail || env.SUPPORT_REPLY_LETTERS?.trim() !== '1') return undefined;
  return { replied: async (email, ticket) => {
    try {
      await mail.send({ recipientEmail: email, emailType: 'supportReply', templateData: { ticketNumber: String(ticket), supportUrl: mail.site + '/?support=1' } });
      return true;
    } catch (error) { logFailure('support-letter', error); return false; }
  } };
}
