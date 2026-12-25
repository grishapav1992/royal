import { inspect } from 'node:util';
import { normalizeAddress } from './address';
import { ZERO_ADDRESS, type ChainSigningServerSettings } from './config';
import { serviceSignature } from '../payments/protocol';
import { CLOCK_STATUS, DAILY_STATUS, IDENTITY_PATH, loadSigningSecret, MAX_SIGNER_BODY, SIGNATURE_HEADER, SIGN_PATH, TIMESTAMP_HEADER } from '../payout-signer/wire';
import { signatureMatches, SignerFault, SignerUnavailable, type PayoutSignature, type SignerOutage, type SignerRefusal,
  type TransactionPayoutSigner } from './signer';
import { signingDigest, unsignedTransaction, type SweepTxFields } from './transaction';
import { isTronChain } from './tron';
import { probeModuleTransaction, probePauseTransaction, probeTransaction, probeTronTransactions } from './turnkey';
import type { ChainSignerDaily } from '../../src/shared/chainGatewayAdmin';

// The payment service's side of the own signing server (server/payout-signer), the reserve for when Turnkey fails. What the server returns is
// never trusted: a signature counts only when it recovers to the configured address for the digest of our own fields, and the caller builds
// the raw transaction from its own fields. The same two errors as Turnkey's client: SignerUnavailable means later, SignerFault means stop and
// call the owner. Only fixed codes leave: never the address of the server, the secret or an answer.

const LABEL = '[signing server]';

export interface SigningServerOptions {
  /** One request; past it the server is unavailable. It is our own and near: shorter than Turnkey's. */
  timeoutMs?: number;
  /** The highest price the payouts of each chain id may ask for: the server's own ceiling must not be lower (checked by the probe). */
  ceilings?: ReadonlyMap<number, bigint>;
  now?: () => number;
  fetch?: typeof fetch;
}

const refuse = (refusal: SignerRefusal) => new SignerFault('Signing server refused: ' + refusal, refusal);
const unavailable = (outage: SignerOutage) => new SignerUnavailable(outage);
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const timedOut = (error: unknown) => ['TimeoutError', 'AbortError'].includes((error as Error | undefined)?.name ?? '');

/** The allowance as the server tells it, or null for anything else. */
function readDaily(value: unknown): ChainSignerDaily | null {
  if (!isObject(value)) return null;
  const { feeWei, maxFeeWei, transactions, maxTransactions } = value;
  return [feeWei, maxFeeWei].every(v => typeof v === 'string' && /^\d{1,40}$/.test(v)) && [transactions, maxTransactions].every(v => Number.isSafeInteger(v) && (v as number) >= 0)
    ? { feeWei, maxFeeWei, transactions, maxTransactions } as ChainSignerDaily : null;
}

async function readAnswer(response: Response): Promise<unknown> {
  const reader = response.body?.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let part: ReadableStreamReadResult<Uint8Array> | undefined;
    try { part = await reader?.read(); } catch (error) { throw unavailable(timedOut(error) ? 'timeout' : 'network'); }
    if (!part || part.done) break;
    size += part.value.length;
    if (size > MAX_SIGNER_BODY) { await reader!.cancel().catch(() => undefined); throw unavailable('network'); }
    parts.push(part.value);
  }
  // Not JSON: something on the way answered, not the signing server.
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw unavailable('network'); }
}

/** The payout signer of `settings.address` at the own signing server. Nothing is asked of it here. */
export function createSigningServerSigner(secret: string, settings: ChainSigningServerSettings, options: SigningServerOptions = {}): TransactionPayoutSigner {
  const address = normalizeAddress(settings.address), base = settings.url;
  const { timeoutMs = 10_000, now = Date.now, fetch: send = fetch, ceilings } = options;
  if (!/^[0-9a-f]{64}$/.test(secret) || address === ZERO_ADDRESS || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new Error('Invalid signing server settings');
  }

  const uses = new Map<number, ChainSignerDaily & { at: number }>();
  const note = (chainId: number, value: unknown) => {
    const daily = readDaily(value);
    if (daily) uses.set(chainId, { ...daily, at: now() });
    return daily;
  };

  /** `chainId`: the chain of the transaction asked for, to keep what the server tells of its allowance with a refusal. */
  const post = async (path: string, payload: object, chainId?: number): Promise<unknown> => {
    const body = JSON.stringify(payload), timestamp = String(now());
    let response: Response;
    try {
      response = await send(base + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), body, headers: {
        'Content-Type': 'application/json', [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: serviceSignature(secret, 'sign', timestamp, 'POST', path, body) } });
    } catch (error) { throw unavailable(timedOut(error) ? 'timeout' : 'network'); }
    const status = response.status;
    if (status === 200) return readAnswer(response);
    if (status === DAILY_STATUS) {
      // Only this chain id has no signature left today: the payouts of the network wait, the signer itself is well.
      const answer = await readAnswer(response).catch(() => null);
      if (chainId !== undefined && isObject(answer)) note(chainId, answer.daily);
      throw unavailable('daily');
    }
    await response.body?.cancel().catch(() => undefined);
    // Clocks set right again or an edge that lets us in again (the Caddyfile answers 404 to any other address than ours) need no owner's
    // resume: both are asked again by themselves, and the owner hears of them after CHAIN_SIGNER_WAIT_ALERT_MS.
    if (status === CLOCK_STATUS) throw unavailable('clock');
    if (status === 404) throw unavailable('path');
    if (status === 429) throw unavailable('busy');
    if (status === 408) throw unavailable('timeout');
    if (status >= 500) throw unavailable('server');
    if (status >= 400) throw refuse(status === 401 ? 'credentials' : status === 403 ? 'permission' : status === 422 ? 'failed' : 'request');
    throw unavailable('network');
  };
  const fixed = (error: unknown) => error instanceof SignerFault || error instanceof SignerUnavailable ? error : refuse('answer');

  const signTransaction = async (fields: SweepTxFields): Promise<PayoutSignature> => {
    let unsigned: string, digest: Uint8Array;
    try {
      if (fields.type !== 2 && fields.type !== 41) throw new Error('type');
      const copy = { ...fields };
      unsigned = '0x' + Buffer.from(unsignedTransaction(copy)).toString('hex'); digest = signingDigest(copy);
    } catch { throw refuse('request'); }
    try {
      const chainId = Number(fields.chainId), answer = await post(SIGN_PATH, fields.type === 41 ? { chainId, unsigned } : { unsigned }, chainId), s = isObject(answer) ? answer.signature : undefined;
      if (!isObject(s) || (s.yParity !== 0 && s.yParity !== 1) || ![s.r, s.s].every(v => typeof v === 'string' && /^0x[0-9a-f]{1,64}$/.test(v))) throw refuse('answer');
      const signature: PayoutSignature = { yParity: s.yParity as 0 | 1, r: BigInt(s.r as string), s: BigInt(s.s as string) };
      if (!signatureMatches(digest, signature, address)) throw refuse('mismatch');
      note(chainId, (answer as Record<string, unknown>).daily);
      return signature;
    } catch (error) { throw fixed(error); }
  };

  const probe = async (chainId: number, modules: readonly string[] = []) => {
    try {
      const who = await post(IDENTITY_PATH, {});
      if (!isObject(who) || typeof who.address !== 'string') throw refuse('answer');
      if (who.address !== address) throw refuse('identity');
      // A ceiling lower than ours would show only on the first dear payout, and its refusal would stop every network.
      const chains: unknown[] = Array.isArray(who.chains) ? who.chains : [], chain = chains.find(c => isObject(c) && c.chainId === chainId) as Record<string, unknown> | undefined;
      if (chain && (typeof chain.maxFeeWei !== 'string' || !/^[1-9][0-9]{0,30}$/.test(chain.maxFeeWei))) throw refuse('answer');
      if (!chain || BigInt(chain.maxFeeWei as string) < (ceilings?.get(chainId) ?? 0n)) throw refuse('permission');
      // A server without an allowance is an older build: it would sign without end.
      if (!note(chainId, chain.daily)) throw refuse('answer');
    } catch (error) { throw fixed(error); }
    if (isTronChain(chainId)) for (const vault of modules) for (const fields of Object.values(probeTronTransactions(chainId, address, vault, ceilings?.get(chainId)))) await signTransaction(fields);
    else {
      for (const module of modules) {
        await signTransaction(probeModuleTransaction(chainId, module));
        await signTransaction(probePauseTransaction(chainId, module));
      }
      await signTransaction(probeTransaction(chainId, address));
    }
    return { organizationName: null, userName: null };
  };

  return Object.freeze(Object.defineProperties({}, {
    address: { value: address, enumerable: true },
    kind: { value: 'server', enumerable: true },
    organizationId: { value: null, enumerable: true },
    signTransaction: { value: signTransaction },
    probe: { value: probe },
    dailyUse: { value: (chainId: number) => uses.get(chainId) ?? null },
    toJSON: { value: () => LABEL },
    [inspect.custom]: { value: () => LABEL },
  }) as TransactionPayoutSigner);
}

/** Reads PAYOUT_SIGNER_SECRET_FILE and builds the signer. */
export const loadSigningServerSigner = (path: string, settings: ChainSigningServerSettings, options: SigningServerOptions = {}) =>
  createSigningServerSigner(loadSigningSecret(path), settings, options);
