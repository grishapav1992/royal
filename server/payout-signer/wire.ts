import { readCheckedFile, type CheckFileIo } from '../chain-gateway/payout-checks';

// What the payment service (server/chain-gateway/signing-server.ts) and the own signing server (app.ts) agree on.
// Every request is a POST of JSON with two headers: the time in milliseconds and an HMAC-SHA256 over purpose 'sign', time, method, path and
// the exact body (serviceSignature of server/payments/protocol.ts), valid for a minute either way. The secret, 32 random bytes in hex, is
// shared by these two services only and comes from PAYOUT_SIGNER_SECRET_FILE on both. A request repeated within that minute gets the same
// signature again (signing is deterministic), so a copied request gives nothing new.

export const SIGN_PATH = '/v1/sign', IDENTITY_PATH = '/v1/identity', HEALTH_PATH = '/healthz';
export const TIMESTAMP_HEADER = 'x-royal-signer-timestamp', SIGNATURE_HEADER = 'x-royal-signer-signature';
/** The answer to a request signed with the right secret at a time over a minute away from the server's clock (425 Too Early). */
export const CLOCK_STATUS = 425;
/** The answer to a transaction over the server's allowance for 24 hours (423 Locked): nothing is signed, and the same request may pass later. */
export const DAILY_STATUS = 423;
/** The largest request and answer: an unsigned module call is under 400 bytes, 800 hex digits. */
export const MAX_SIGNER_BODY = 4096;

/** The shared secret of PAYOUT_SIGNER_SECRET_FILE: an owner-only file of exactly 64 hex digits in lower case. Fixed texts, never the path. */
export function loadSigningSecret(path: string, io?: CheckFileIo): string {
  const { bytes } = readCheckedFile(path, 'PAYOUT_SIGNER_SECRET_FILE', io, true);
  try {
    const text = bytes.toString('latin1').trim();
    if (!/^[0-9a-f]{64}$/.test(text)) throw new Error('Invalid PAYOUT_SIGNER_SECRET_FILE');
    return text;
  } finally { bytes.fill(0); }
}
