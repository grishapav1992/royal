import { createServer, type IncomingMessage, type Server } from 'node:http';
import { verifyServiceSignature } from '../payments/protocol';
import type { GasSigner, PayoutSignature } from '../chain-gateway/signer';
import { signingDigest } from '../chain-gateway/transaction';
import type { SigningLedger, SigningLimit } from './ledger';
import { readRequest, signingShape, type SigningNetwork } from './policy';
import { CLOCK_STATUS, DAILY_STATUS, HEALTH_PATH, IDENTITY_PATH, MAX_SIGNER_BODY, SIGNATURE_HEADER, SIGN_PATH, TIMESTAMP_HEADER } from './wire';

// The own signing server: the reserve payout signer for when Turnkey fails (owner decision of 17.12.2026, the switch is made by hand). It holds
// one payout key, which has no right on any chain until the owner names it the payer of the Safe module (setPayer), and answers three paths:
//   GET  /healthz       no signature needed: the process runs
//   POST /v1/identity   the signing address and the chain ids of its settings with their price ceilings and what is used of the allowance of a day
//   POST /v1/sign       { "unsigned": "0x02..." }, on TRON { "chainId", "unsigned": "0x0a..." } -> { "signature": { "yParity", "r", "s" }, "daily": {...} } within policy.ts and ledger.ts
// It keeps the ledger of a day only, asks nobody and never sends a transaction. Answers: 400 malformed, 401 not our caller, 403 the policy refuses
// (its reason), 404, 405, 413, 422 the key failed its self-check, 423 over the allowance of 24 hours (DAILY_STATUS), 425 our caller, but the two
// clocks are over a minute apart (CLOCK_STATUS), 503 the ledger cannot be written, so nothing is signed. The journal names
// the shape, chain id, nonce, the first digits of the hash of the payout id and the amount, never a key, a signature, a recipient or the secret.

const quantity = (value: bigint) => '0x' + value.toString(16);

/** The body, at most MAX_SIGNER_BODY bytes; null when it is longer. */
async function readBody(request: IncomingMessage): Promise<string | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    size += (part as Buffer).length;
    if (size > MAX_SIGNER_BODY) return null;
    parts.push(part as Buffer);
  }
  return Buffer.concat(parts).toString('utf8');
}

export interface SigningApp { networks: ReadonlyMap<number, SigningNetwork>; signer: GasSigner; secret: string; ledger: SigningLedger; now?: () => number; log?: (line: string) => void }

export function createSigningApp({ networks, signer, secret, ledger, now = Date.now, log = line => console.log(line) }: SigningApp): Server {
  /** The allowance of a chain id and what is used of it: for the cabinet, and for the owner's warning before it is used up. */
  const daily = (network: SigningNetwork) => {
    const use = ledger.use(network.chainId, now());
    return { feeWei: String(use.feeWei), maxFeeWei: String(network.dailyFeeWei), transactions: use.transactions, maxTransactions: network.dailyTransactions };
  };
  const sign = (body: string): [status: number, answer: object] => {
    let request: unknown;
    try { request = JSON.parse(body); } catch { return [400, { error: 'malformed' }]; }
    const fields = readRequest(request);
    if (!fields) return [400, { error: 'malformed' }];
    const found = signingShape(networks, signer.address, fields, now()), where = `chain id ${fields.chainId}, nonce ${fields.nonce}`;
    if ('refusal' in found) {
      log(`Payout signer: refused (${found.refusal}), ${where}`);
      return [403, { error: found.refusal }];
    }
    const network = networks.get(Number(fields.chainId))!;
    let limit: SigningLimit | null;
    try { limit = ledger.take(network, fields, found.shape, now()); } catch {
      log(`Payout signer: the ledger cannot be written, nothing is signed, ${where}`);
      return [503, { error: 'ledger' }];
    }
    if (limit) {
      log(`Payout signer: refused (daily ${limit}), ${where}`);
      return [DAILY_STATUS, { error: 'daily', limit, daily: daily(network) }];
    }
    let signature: PayoutSignature;
    try { signature = signer.sign(signingDigest(fields)); } catch {
      log(`Payout signer: the key failed its self-check, ${where}`);
      return [422, { error: 'fault' }];
    }
    // The payment's id is the first word of the call, on TRON the second, after the number.
    const first = fields.type === 41 ? 74 : 10;
    log(`Payout signer: signed ${found.shape}, ${where}`
      + (found.shape === 'pay' ? `, payout ${fields.data.slice(first, first + 16)}, amount ${BigInt('0x' + fields.data.slice(first + 192, first + 256))}` : ''));
    return [200, { signature: { yParity: signature.yParity, r: quantity(signature.r), s: quantity(signature.s) }, daily: daily(network) }];
  };

  const answer = async (request: IncomingMessage): Promise<[number, object]> => {
    const path = request.url ?? '';
    if (path === HEALTH_PATH) return request.method === 'GET' ? [200, { ok: true }] : [405, { error: 'method' }];
    if (path !== SIGN_PATH && path !== IDENTITY_PATH) return [404, { error: 'path' }];
    if (request.method !== 'POST') return [405, { error: 'method' }];
    const body = await readBody(request);
    if (body === null) return [413, { error: 'size' }];
    const stamp = request.headers[TIMESTAMP_HEADER];
    const verify = (at: number) => verifyServiceSignature(secret, 'sign', stamp, request.headers[SIGNATURE_HEADER], 'POST', path, body, at);
    // Signed with the shared secret for another minute: the clocks have drifted apart (or an old request came again). Never served either way.
    if (!verify(now())) return verify(Number(stamp)) ? [CLOCK_STATUS, { error: 'clock' }] : [401, { error: 'signature' }];
    return path === SIGN_PATH ? sign(body) : [200, { address: signer.address, chains: [...networks.values()].map(n => ({ chainId: n.chainId, maxFeeWei: String(n.maxFeeWei), daily: daily(n) })) }];
  };

  const server = createServer((request, response) => {
    void answer(request).catch((): [number, object] => [500, { error: 'internal' }]).then(([status, value]) => {
      const text = JSON.stringify(value);
      // A refused body is not read to its end: the connection goes with the answer.
      response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store',
        ...(status === 413 ? { Connection: 'close' } : {}) });
      response.end(text);
    });
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 10_000;
  server.maxConnections = 64;
  return server;
}
