/** The cabinet closes after this long without a request or a touch. */
export const ADMIN_IDLE_MS = 30 * 60_000;

/** hosts: the sites the keys of the owner work on; empty until the first key is added. */
export type AdminAccessState = { account: { id: string; name: string }; entered: boolean; hosts: string[] };
export type AdminAccessKey = { id: string; name: string; host: string; createdAt: number; usedAt: number };
/** What a browser is asked to sign. user and algorithms come with the question for a new key. */
export type AdminQuestion = { challenge: string; host: string; keys: { id: string; transports: string[] }[];
  user?: { id: string; name: string }; algorithms?: number[] };
/** Binary fields travel as base64url. */
export type AdminAssertion = { id: string; clientData: string; authenticator: string; signature: string };
export type AdminRegistration = { id: string; clientData: string; authenticator: string; publicKey: string; algorithm: number; transports: string[] };
