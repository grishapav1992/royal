/** none: never asked; declined: said no; pending: agreed, the address is not confirmed yet. */
export type MailSubscriptionState = 'none' | 'declined' | 'pending' | 'confirmed' | 'unsubscribed';
/** available is false while the club has no mail service; the client then shows nothing about letters. */
export type MailSubscription = { available: boolean; state: MailSubscriptionState; email: string };
/** The exact consent wording (MAIL_STATEMENT_VERSION in server/mail/subscriptions.ts names its version). */
export const MAIL_CONSENT_TEXT = 'Присылать промокоды и новости клуба на почту';
