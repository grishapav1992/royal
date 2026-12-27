import { createPrivateKey, createPublicKey, sign as signBytes, verify as verifyBytes, type KeyObject } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { checksumAddress, normalizeAddress } from './address';
import { rlpDecode, rlpEncode, type RlpDecoded } from './rlp';
import { lowSignature, SignerFault, SignerUnavailable, type PayoutSignature, type SignerOutage, type SignerRefusal,
  type TransactionPayoutSigner } from './signer';
import { MAX_PAYOUT_GAS, MAX_TRON_PAYOUT_ENERGY, signedRaw, signingDigest, TRON_PAUSE_ENERGY, TRON_SKIP_ENERGY, tronSkipCall, unsignedTransaction, type SweepTxFields } from './transaction';
import { SAFE_PAUSE_CALL, SAFE_PAUSE_GAS, SAFE_PROBE_CALL } from './safe';
import { isTronChain, readTronSigned, SUN, tronAddress, type TronReference } from './tron';
import { VAULT_PROBE_CALL } from './vault';
import type { ChainTurnkeySettings } from './config';

// The casino wallet's payout signer through Turnkey (owner decision of 17.12.2026: Turnkey replaces AWS KMS). Turnkey holds the wallet
// key; the payment service holds only an API key of a Turnkey user (P-256), read from TURNKEY_API_KEY_FILE, which can ask Turnkey to sign
// what the organization's policy allows. Every request is stamped with that key (header X-Stamp over the exact body bytes).
// What Turnkey returns is never trusted: the signed transaction must carry exactly our fields, a low-S signature, and recover to the
// casino wallet; the caller builds the raw transaction from its own fields. No network request is made at load: the payout worker asks
// whoami and signs a probe at start and weekly (ChainPayouts), and scripts/crypto-gateway/turnkey-check.ts does the same once by hand.
// The API key lives only in a KeyObject in the closure of the signer: never in settings, the database, reports, alerts or errors.
// Errors are fixed texts: SignerUnavailable (network, timeout, 5xx, 429, 425, 408, a 200 that is not JSON, an activity still pending at
// the deadline) means try later; SignerFault with a refusal code (401, 403, 404, another 4xx, FAILED, REJECTED, CONSENSUS_NEEDED, JSON
// of a shape we do not accept, a signature of other fields or of another key, another organization or user) means stop and call the owner.

export const TURNKEY_API = 'https://api.turnkey.com';
/** Nonce of the probe transaction: far above any nonce the casino wallet will reach, so it can never be mined. */
export const PROBE_NONCE = (1n << 63n) - 1n;
const STAMP_SCHEME = 'SIGNATURE_SCHEME_TK_API_P256';
const SIGN_ACTIVITY = 'ACTIVITY_TYPE_SIGN_TRANSACTION_V2';
/** The largest answer read; Turnkey's answers here are a few kilobytes. */
const MAX_ANSWER_BYTES = 64 * 1024;
/** Turnkey answers application/json; any other content type of a 200 came from something on the way (a proxy or captive portal). */
const JSON_TYPE = /^application\/json\s*(;|$)/i;
const MAX_KEY_FILE_BYTES = 4096;
const LABEL = '[turnkey signer]';
const KEY_FILE = 'TURNKEY_API_KEY_FILE';
const ANY_UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const P256_PUBLIC = /^0[23][0-9a-f]{64}$/;
// Pure: a bundle that never signs (crypto-reconcile) drops these and with them the key file name.
/** PKCS#8 of a P-256 key holding only the 32-byte private scalar; OpenSSL derives the public point. */
const PKCS8_PREFIX = /* @__PURE__ */ Buffer.from('3041020100301306072a8648ce3d020106082a8648ce3d030107042730250201010420', 'hex');
/** SubjectPublicKeyInfo of a compressed P-256 point (33 bytes follow). */
const SPKI_COMPRESSED = /* @__PURE__ */ Buffer.from('3039301306072a8648ce3d020106082a8648ce3d030107032200', 'hex');
const P256_ORDER = /* @__PURE__ */ Buffer.from('ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551', 'hex');
const KEY_TEXTS = /* @__PURE__ */ (() => ({
  INVALID: 'Invalid ' + KEY_FILE, MISMATCH: KEY_FILE + ' does not match turnkey.apiPublicKey', NOT_FOUND: KEY_FILE + ' not found',
  NOT_READABLE: KEY_FILE + ' is not readable by the service user', NOT_REGULAR: KEY_FILE + ' is not a regular file',
  PERMISSIONS: KEY_FILE + ' must be readable by the service only', UNREADABLE: KEY_FILE + ' cannot be read', TOO_LARGE: KEY_FILE + ' is too large',
}))();

/** The file calls of the key reader; tests replace them. readFileSync is given the open descriptor, never the path. */
export type TurnkeyKeyFileIo = {
  openSync: (path: string, flags: number) => number; fstatSync: (fd: number) => { mode: number; size: number; isFile(): boolean };
  readFileSync: (fd: number) => Buffer; closeSync: (fd: number) => void;
};
const FILE_IO: TurnkeyKeyFileIo = { openSync, fstatSync, readFileSync, closeSync };
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

export interface TurnkeyOptions {
  /** TURNKEY_API, or a loopback address for tests: nothing else is accepted. */
  baseUrl?: string;
  /** The whole call, polls of a pending activity included; past it the signer is unavailable. */
  timeoutMs?: number;
  /** Pause between polls of a pending activity. */
  pollMs?: number;
  /** Clock of the request timestamps (Turnkey accepts one hour in the past and five minutes ahead). */
  now?: () => number;
  /** The highest price of a payout by chain id, from the settings: on TRON the check asks for it, so a policy with a lower limit shows there. */
  ceilings?: ReadonlyMap<number, bigint>;
  fetch?: typeof fetch;
}

/**
 * How long a signature whose answer never came is asked for with its first request, byte for byte: Turnkey answers an equal body with
 * the activity it already has (its docs, "Idempotency"), so nothing is signed or counted twice. It takes a timestamp up to an hour old.
 */
export const TURNKEY_REPEAT_MS = 30 * 60_000;

const refuse = (refusal: SignerRefusal) => new SignerFault('Turnkey refused: ' + refusal, refusal);
const unavailable = (outage: SignerOutage) => new SignerUnavailable(outage);
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

// ---------------------------------------------------------------- the API key file

/** One open descriptor: the checked file is the read one. Owner-only permissions, a regular file, a few kilobytes at most. */
function readKeyFile(path: string, io: TurnkeyKeyFileIo): Buffer {
  let fd: number;
  try { fd = io.openSync(path, OPEN_FLAGS); } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    throw new Error(code === 'ENOENT' || code === 'ENOTDIR' ? KEY_TEXTS.NOT_FOUND : code === 'EACCES' || code === 'EPERM' ? KEY_TEXTS.NOT_READABLE
      : code === 'EISDIR' ? KEY_TEXTS.NOT_REGULAR : KEY_TEXTS.UNREADABLE);
  }
  try {
    let stat: ReturnType<TurnkeyKeyFileIo['fstatSync']>;
    try { stat = io.fstatSync(fd); } catch { throw new Error(KEY_TEXTS.UNREADABLE); }
    if (!stat.isFile()) throw new Error(KEY_TEXTS.NOT_REGULAR);
    if ((stat.mode & 0o077) !== 0) throw new Error(KEY_TEXTS.PERMISSIONS);
    if (stat.size > MAX_KEY_FILE_BYTES) throw new Error(KEY_TEXTS.TOO_LARGE);
    let file: Buffer;
    try { file = io.readFileSync(fd); } catch { throw new Error(KEY_TEXTS.UNREADABLE); }
    if (file.length > MAX_KEY_FILE_BYTES) { file.fill(0); throw new Error(KEY_TEXTS.TOO_LARGE); }
    return file;
  } finally {
    try { io.closeSync(fd); } catch { /* the descriptor is gone either way */ }
  }
}

const nibble = (code: number) => code >= 0x30 && code <= 0x39 ? code - 0x30 : code >= 0x61 && code <= 0x66 ? code - 0x57
  : code >= 0x41 && code <= 0x46 ? code - 0x37 : -1;
const KEY_FIELDS = new Set(['apiKeyName', 'privateKey', 'publicKey', 'userName']);

/**
 * The key file as Turnkey's console writes it: one JSON object of string members, exactly privateKey (64 hex digits) and publicKey
 * (the compressed point, 66 hex digits), optionally userName and apiKeyName; nothing else, no member twice. Parsed by hand over the
 * bytes, so the private key goes from the file buffer into its own bytes without ever becoming a JavaScript string.
 */
function parseKeyFile(file: Buffer): { secret: Uint8Array; publicKey: string } {
  const secret = new Uint8Array(32);
  try {
    let i = file.length >= 3 && file[0] === 0xef && file[1] === 0xbb && file[2] === 0xbf ? 3 : 0;
    const bad = () => { throw new Error(KEY_TEXTS.INVALID); };
    const skip = () => { while (i < file.length && (file[i] === 0x20 || file[i] === 0x09 || file[i] === 0x0a || file[i] === 0x0d)) i++; };
    const string = (): [number, number] => {
      if (file[i] !== 0x22) bad();
      const start = ++i;
      while (i < file.length && file[i] !== 0x22) {
        if (file[i] < 0x20) bad();
        i += file[i] === 0x5c ? 2 : 1;
      }
      if (i >= file.length) bad();
      return [start, i++];
    };
    // Labels are not secret: JSON.parse checks their escapes and gives the text.
    const text = ([start, end]: [number, number]) => {
      let value: unknown;
      try { value = JSON.parse(file.toString('utf8', start - 1, end + 1)); } catch { bad(); }
      return value as string;
    };
    const members = new Map<string, [number, number]>();
    skip();
    if (file[i++] !== 0x7b) bad();
    for (;;) {
      skip();
      const name = text(string());
      if (!KEY_FIELDS.has(name) || members.has(name)) bad();
      skip();
      if (file[i++] !== 0x3a) bad();
      skip();
      const value = string();
      members.set(name, value);
      if (name !== 'privateKey') text(value);
      skip();
      const next = file[i++];
      if (next === 0x7d) break;
      if (next !== 0x2c) bad();
    }
    skip();
    if (i !== file.length) bad();
    const priv = members.get('privateKey'), pub = members.get('publicKey');
    if (!priv || !pub || priv[1] - priv[0] !== 64 || pub[1] - pub[0] !== 66) bad();
    for (let k = 0; k < 32; k++) {
      const high = nibble(file[priv![0] + 2 * k]), low = nibble(file[priv![0] + 2 * k + 1]);
      if (high < 0 || low < 0) bad();
      secret[k] = high * 16 + low;
    }
    const publicKey = file.toString('latin1', pub![0], pub![1]).toLowerCase();
    if (!P256_PUBLIC.test(publicKey)) bad();
    return { secret, publicKey };
  } catch (error) {
    secret.fill(0);
    throw error instanceof Error && error.message === KEY_TEXTS.INVALID ? error : new Error(KEY_TEXTS.INVALID);
  }
}

/** 0 < secret < n of P-256, compared byte by byte (no number or string of the key is made). */
function inRange(secret: Uint8Array) {
  let zero = true, less = false, decided = false;
  for (let k = 0; k < 32; k++) {
    if (secret[k] !== 0) zero = false;
    if (!decided && secret[k] !== P256_ORDER[k]) { less = secret[k] < P256_ORDER[k]; decided = true; }
  }
  return !zero && less;
}

/** The compressed public point of a P-256 key, 66 hex digits. */
function compressedOf(key: KeyObject): string {
  const spki = createPublicKey(key).export({ format: 'der', type: 'spki' });
  const point = spki.subarray(spki.length - 65);
  if (point.length !== 65 || point[0] !== 4) throw new Error(KEY_TEXTS.INVALID);
  return (point[64] & 1 ? '03' : '02') + point.subarray(1, 33).toString('hex');
}

const publicKeyObject = (compressed: string) => createPublicKey({ key: Buffer.concat([SPKI_COMPRESSED, Buffer.from(compressed, 'hex')]),
  format: 'der', type: 'spki' });

/**
 * The private key of the file as a KeyObject: in range, of P-256, its public point the one the file names and the one the settings
 * name, and a stamp it makes verifies with that point. The scalar and its PKCS#8 copy are zeroed.
 */
function apiKey(secret: Uint8Array, filePublicKey: string, apiPublicKey: string): KeyObject {
  const der = Buffer.alloc(PKCS8_PREFIX.length + 32);
  let key: KeyObject;
  try {
    if (!inRange(secret)) throw new Error(KEY_TEXTS.INVALID);
    PKCS8_PREFIX.copy(der);
    der.set(secret, PKCS8_PREFIX.length);
    try { key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }); } catch { throw new Error(KEY_TEXTS.INVALID); }
  } finally {
    der.fill(0);
    secret.fill(0);
  }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new Error(KEY_TEXTS.INVALID);
  let own: string;
  try { own = compressedOf(key); } catch { throw new Error(KEY_TEXTS.INVALID); }
  if (own !== filePublicKey) throw new Error(KEY_TEXTS.INVALID);
  if (own !== apiPublicKey) throw new Error(KEY_TEXTS.MISMATCH);
  const probe = Buffer.from('turnkey stamp self-check');
  let valid = false;
  try { valid = verifyBytes('sha256', probe, { key: publicKeyObject(apiPublicKey), dsaEncoding: 'der' }, signBytes('sha256', probe, { key, dsaEncoding: 'der' })); }
  catch { valid = false; }
  if (!valid) throw new Error(KEY_TEXTS.INVALID);
  return key;
}

// ---------------------------------------------------------------- settings

/** The same rules as the settings parser (config.ts turnkeySettings); a signer is never built from anything else. */
function checkedSettings(s: ChainTurnkeySettings): ChainTurnkeySettings {
  if (!isObject(s) || typeof s.organizationId !== 'string' || !UUID.test(s.organizationId) || typeof s.userId !== 'string' || !UUID.test(s.userId)
    || typeof s.apiPublicKey !== 'string' || !P256_PUBLIC.test(s.apiPublicKey) || typeof s.signWith !== 'string'
    || !/^0x[0-9a-f]{40}$/.test(s.signWith) || /^0x0{40}$/.test(s.signWith)) throw new Error('Invalid turnkey settings');
  return { organizationId: s.organizationId, userId: s.userId, apiPublicKey: s.apiPublicKey, signWith: normalizeAddress(s.signWith) };
}

function checkedOptions(o: TurnkeyOptions) {
  const baseUrl = o.baseUrl ?? TURNKEY_API, timeoutMs = o.timeoutMs ?? 20_000, pollMs = o.pollMs ?? 500;
  if (baseUrl !== TURNKEY_API && !/^http:\/\/(127\.0\.0\.1|\[::1\]):[1-9][0-9]{0,4}$/.test(baseUrl)) throw new Error('Invalid Turnkey address');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000 || !Number.isInteger(pollMs) || pollMs < 1 || pollMs > 10_000) {
    throw new Error('Invalid Turnkey timeouts');
  }
  return { baseUrl, timeoutMs, pollMs, now: o.now ?? Date.now, fetch: o.fetch ?? fetch };
}

// ---------------------------------------------------------------- requests

const clock = () => performance.now();
const timedOut = (error: unknown) => (error as Error | undefined)?.name === 'TimeoutError' || (error as Error | undefined)?.name === 'AbortError';

/**
 * Whether a 429 says the signatures of the organization's plan are used up (Turnkey, 18.12.2026: "Signing is disabled because your
 * organization is over its allotted quota", with an empty turnkeyErrorCode; its docs name SIGNING_QUOTA_EXCEEDED). Its limits of requests
 * never speak of a quota. A body that cannot be read is an ordinary limit: both only wait.
 */
async function quotaUsedUp(response: Response): Promise<boolean> {
  try {
    const answer: unknown = JSON.parse(await readAnswer(response));
    return isObject(answer) && (answer.turnkeyErrorCode === 'SIGNING_QUOTA_EXCEEDED' || (typeof answer.message === 'string' && /\ballotted quota\b/i.test(answer.message)));
  } catch { return false; }
}

/** The body, at most MAX_ANSWER_BYTES; a broken stream is the network's fault, and so is a longer answer (it is not read). */
async function readAnswer(response: Response): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_ANSWER_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw unavailable('network');
  }
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let part: ReadableStreamReadResult<Uint8Array>;
    try { part = await reader.read(); } catch (error) { throw unavailable(timedOut(error) ? 'timeout' : 'network'); }
    if (part.done) break;
    size += part.value.length;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw unavailable('network');
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

type Activity = { id: string; signed: string | null };

/**
 * An activity from an answer of submit/sign_transaction or query/get_activity: its id, and its signed transaction once COMPLETED
 * (null while CREATED or PENDING). FAILED, REJECTED and CONSENSUS_NEEDED are refusals; any other shape is refused as 'answer'.
 */
function activityOf(body: unknown, organizationId: string, id?: string): Activity {
  const a = isObject(body) ? body.activity : undefined;
  if (!isObject(a) || typeof a.id !== 'string' || !ANY_UUID.test(a.id) || (id !== undefined && a.id !== id) || a.type !== SIGN_ACTIVITY
    || (a.organizationId !== undefined && a.organizationId !== organizationId)) throw refuse('answer');
  switch (a.status) {
    case 'ACTIVITY_STATUS_COMPLETED': {
      const result = isObject(a.result) && isObject(a.result.signTransactionResult) ? a.result.signTransactionResult.signedTransaction : undefined;
      if (typeof result !== 'string') throw refuse('answer');
      return { id: a.id, signed: result };
    }
    case 'ACTIVITY_STATUS_CREATED': case 'ACTIVITY_STATUS_PENDING': return { id: a.id, signed: null };
    case 'ACTIVITY_STATUS_FAILED': throw refuse('failed');
    case 'ACTIVITY_STATUS_REJECTED': throw refuse('rejected');
    case 'ACTIVITY_STATUS_CONSENSUS_NEEDED': throw refuse('consensus');
    default: throw refuse('answer');
  }
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, k) => byte === b[k]);
const encoded = (item: RlpDecoded) => rlpEncode(item);
/** A canonical integer of at most 32 bytes: no leading zero byte (zero is the empty string). */
const scalar = (item: RlpDecoded | undefined) => {
  if (!(item instanceof Uint8Array) || item.length > 32 || (item.length > 0 && item[0] === 0)) throw refuse('mismatch');
  return item.length ? BigInt('0x' + Buffer.from(item).toString('hex')) : 0n;
};

/**
 * The signature of the transaction Turnkey returned, accepted only when it is exactly our transaction signed by `address`: type 2,
 * exactly 12 items, the first 9 byte for byte our fields, yParity 0 or 1, r and s in range, recovering to `address` for the digest of our
 * fields, and our own encoding of fields and the returned signature equal to the returned bytes. A high S is turned into its low-S twin
 * (lowSignature): the twin is what is returned and sent.
 */
function checkedSignature(signedHex: string, fields: SweepTxFields, unsigned: Uint8Array, address: string): PayoutSignature {
  const hex = signedHex.startsWith('0x') ? signedHex.slice(2) : signedHex;
  if (!/^([0-9a-fA-F]{2})+$/.test(hex) || hex.length > 2 * MAX_ANSWER_BYTES) throw refuse('answer');
  const raw = Uint8Array.from(Buffer.from(hex, 'hex'));
  if (raw[0] !== 2) throw refuse('mismatch');
  let items: RlpDecoded, ours: RlpDecoded;
  try { items = rlpDecode(raw.subarray(1)); ours = rlpDecode(unsigned.subarray(1)); } catch { throw refuse('mismatch'); }
  if (!Array.isArray(items) || items.length !== 12 || !Array.isArray(ours) || ours.length !== 9) throw refuse('mismatch');
  for (let k = 0; k < 9; k++) if (!same(encoded(items[k]), encoded(ours[k]))) throw refuse('mismatch');
  const parity = scalar(items[9]);
  if (parity !== 0n && parity !== 1n) throw refuse('mismatch');
  const returned: PayoutSignature = { yParity: Number(parity) as 0 | 1, r: scalar(items[10]), s: scalar(items[11]) };
  // A high-S signature of our digest by our key is taken in its low-S form; the returned bytes are compared as Turnkey signed them.
  const signature = lowSignature(signingDigest(fields), returned, address);
  if (!signature) throw refuse('mismatch');
  let rebuilt: string;
  try { rebuilt = signedRaw(fields, returned); } catch { throw refuse('mismatch'); }
  if (rebuilt !== '0x' + hex.toLowerCase()) throw refuse('mismatch');
  return signature;
}

/**
 * The same for a TRON transaction, which Turnkey returns packed with its signature; the signature alone, 65 bytes, is taken too (its docs do not
 * say which it is, 25.12.2026). Whatever comes back, only a signature of our own raw data by `address` counts.
 */
function checkedTronSignature(signedHex: string, fields: SweepTxFields, unsigned: Uint8Array, address: string): PayoutSignature {
  const hex = signedHex.replace(/^0x/, '');
  if (!/^([0-9a-fA-F]{2})+$/.test(hex) || hex.length > 2 * MAX_ANSWER_BYTES) throw refuse('answer');
  let bytes: Uint8Array = Uint8Array.from(Buffer.from(hex, 'hex'));
  if (bytes.length !== 65) {
    const read = readTronSigned(hex);
    if (!read || !same(read.raw, unsigned)) throw refuse('mismatch');
    bytes = read.signature;
  }
  const integer = (from: number) => BigInt('0x' + Buffer.from(bytes.subarray(from, from + 32)).toString('hex')), v = bytes[64] >= 27 ? bytes[64] - 27 : bytes[64];
  if (v !== 0 && v !== 1) throw refuse('mismatch');
  const signature = lowSignature(signingDigest(fields), { yParity: v, r: integer(0), s: integer(32) }, address);
  if (!signature) throw refuse('mismatch');
  return signature;
}

/**
 * What the probes of TRON refer to and when they end: a price of nothing is no TRON transaction, so theirs is over since 2025 and no block ever
 * takes them. The same bytes every time.
 * Their price is the highest one of the settings where it is known: the policy limits the fee, and one that is too low for a dear hour of the network
 * must show at the check and not at a payout.
 */
const PROBE_REFERENCE: TronReference = { refBytes: '0000', refHash: '0'.repeat(16), timestamp: 1_735_689_600_000n, expiration: 1_735_689_660_000n };
const probeFields = (chainId: number, address: string, energy: bigint, to: string, data: string, price: bigint): SweepTxFields => ({ type: 41, chainId: BigInt(chainId), nonce: PROBE_NONCE,
  tip: price, maxFee: price, gasLimit: energy, to: normalizeAddress(to), data, tron: { owner: normalizeAddress(address), ...PROBE_REFERENCE } });
/** The probes of the casino's vault on TRON: a payment of nothing, its pause and the skip of a number, each in the shape the service sends. */
export const probeTronTransactions = (chainId: number, address: string, vault: string, price = SUN): Record<'pay' | 'pause' | 'cancel', SweepTxFields> => ({
  pay: probeFields(chainId, address, MAX_TRON_PAYOUT_ENERGY, vault, VAULT_PROBE_CALL, price), pause: probeFields(chainId, address, TRON_PAUSE_ENERGY, vault, SAFE_PAUSE_CALL, price),
  cancel: probeFields(chainId, address, TRON_SKIP_ENERGY, vault, tronSkipCall(PROBE_NONCE), price) });

/** The probe of the signer's check: a transfer of nothing to itself at PROBE_NONCE with zero fees, so it can never be mined. */
export function probeTransaction(chainId: number, address: string): SweepTxFields {
  return { type: 2, chainId: BigInt(chainId), nonce: PROBE_NONCE, tip: 0n, maxFee: 0n, gasLimit: 21_000n, to: normalizeAddress(address), data: '0x' };
}

/**
 * The second probe of a chain id with a Safe payout module: the module's pay call with every argument zero (SAFE_PROBE_CALL, which the
 * module refuses), at PROBE_NONCE with zero fees and the payout gas ceiling, so it can never be mined. It proves Turnkey's policy allows
 * the exact shape of a Safe payout (to the module, value 0, the pay selector), as probeTransaction does for the cancel shape.
 */
export function probeModuleTransaction(chainId: number, module: string): SweepTxFields {
  return { type: 2, chainId: BigInt(chainId), nonce: PROBE_NONCE, tip: 0n, maxFee: 0n, gasLimit: MAX_PAYOUT_GAS, to: normalizeAddress(module), data: SAFE_PROBE_CALL };
}

/**
 * The third probe of a chain id with a Safe payout module: the module's pause() exactly as the payment service sends it when the payout
 * key is found used outside the service (SAFE_PAUSE_CALL, SAFE_PAUSE_GAS), at PROBE_NONCE with zero fees, so it can never be mined. It
 * proves Turnkey's policy allows the emergency pause before it is ever needed.
 */
export function probePauseTransaction(chainId: number, module: string): SweepTxFields {
  return { type: 2, chainId: BigInt(chainId), nonce: PROBE_NONCE, tip: 0n, maxFee: 0n, gasLimit: SAFE_PAUSE_GAS, to: normalizeAddress(module), data: SAFE_PAUSE_CALL };
}

/** The name shown when Turnkey gives none (or an empty or blank one). */
export const UNNAMED = 'без названия';
/**
 * Text Turnkey gives for the cabinet and the check script: control characters become spaces, blanks at the ends go, at most 100
 * characters; a missing, empty or blank name is UNNAMED. Names are never refused: the identifiers are the identity check.
 */
const label = (value: unknown) => {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 100) : '';
  return text || UNNAMED;
};

/**
 * The payout signer of `settings.signWith` through Turnkey, from an API key already read (tests) or from TURNKEY_API_KEY_FILE
 * (loadTurnkeyPayoutSigner). Nothing is asked of Turnkey here.
 */
function turnkeySigner(key: KeyObject, settings: ChainTurnkeySettings, options: TurnkeyOptions): TransactionPayoutSigner {
  const s = checkedSettings(settings), o = checkedOptions(options);
  const { organizationId, userId, apiPublicKey } = s, address = s.signWith, signWith = checksumAddress(address);

  const post = async (path: string, payload: Record<string, unknown>, deadline: number): Promise<unknown> => {
    const body = JSON.stringify(payload);
    const signature = signBytes('sha256', Buffer.from(body, 'utf8'), { key, dsaEncoding: 'der' }).toString('hex');
    const stamp = Buffer.from(JSON.stringify({ publicKey: apiPublicKey, scheme: STAMP_SCHEME, signature }), 'utf8').toString('base64url');
    const left = Math.floor(deadline - clock());
    if (left <= 0) throw unavailable('timeout');
    let response: Response;
    try {
      response = await o.fetch(o.baseUrl + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(left),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Stamp': stamp }, body });
    } catch (error) {
      // A fetch error may quote the request: only a fixed code leaves.
      throw unavailable(timedOut(error) ? 'timeout' : 'network');
    }
    const status = response.status;
    if (status !== 200) {
      // 429 is either a limit of requests, over in a minute, or the signatures of the plan used up, which only the owner lifts.
      if (status === 429) throw unavailable(await quotaUsedUp(response) ? 'quota' : 'busy');
      await response.body?.cancel().catch(() => undefined);
      // 425 (too early) asks to come back later, 408 is a timeout on the way: both temporary.
      if (status === 425) throw unavailable('busy');
      if (status === 408) throw unavailable('timeout');
      if (status >= 500) throw unavailable('server');
      if (status >= 400) throw refuse(status === 401 ? 'credentials' : status === 403 ? 'permission' : status === 404 ? 'not-found' : 'request');
      // Another 2xx or a 3xx is not an answer of Turnkey's API (fetch already refuses a redirect): something on the way answered.
      throw unavailable('network');
    }
    // A 200 that is not JSON (a captive portal or proxy page, an empty body, another content type, a body too large to read) is not
    // Turnkey's either: the way to it failed and it is asked again later. Only parsed JSON of a wrong shape or content is refused.
    if (!JSON_TYPE.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel().catch(() => undefined);
      throw unavailable('network');
    }
    const text = await readAnswer(response);
    try { return JSON.parse(text); } catch { throw unavailable('network'); }
  };

  /** Any fault that is not already one of the two kinds is refused: an unexpected state is never retried as if it were the network. */
  const fixed = (error: unknown) => error instanceof SignerFault || error instanceof SignerUnavailable ? error : refuse('answer');

  /** Requests whose outcome is not known, by unsigned transaction: the timestamp each was first sent with (TURNKEY_REPEAT_MS). */
  const unanswered = new Map<string, number>();
  const current = (sentAt: number, now: number) => now >= sentAt && now - sentAt < TURNKEY_REPEAT_MS;

  const signTransaction = async (fields: SweepTxFields): Promise<PayoutSignature> => {
    let unsigned: Uint8Array, copy: SweepTxFields;
    try {
      copy = { ...fields };
      if (copy.type !== 2 && copy.type !== 41) throw new Error('type');
      unsigned = unsignedTransaction(copy);
    } catch { throw refuse('request'); }
    const deadline = clock() + o.timeoutMs, bytesToSign = Buffer.from(unsigned).toString('hex'), now = o.now();
    for (const [key, at] of unanswered) if (!current(at, now)) unanswered.delete(key);
    const sentAt = unanswered.get(bytesToSign) ?? now;
    unanswered.set(bytesToSign, sentAt);
    let submitted = false;
    try {
      let activity = activityOf(await post('/public/v1/submit/sign_transaction', {
        type: SIGN_ACTIVITY, timestampMs: String(sentAt), organizationId,
        parameters: copy.type === 41 ? { signWith: tronAddress(address), unsignedTransaction: bytesToSign, type: 'TRANSACTION_TYPE_TRON' }
          : { signWith, unsignedTransaction: bytesToSign, type: 'TRANSACTION_TYPE_ETHEREUM' },
      }, deadline), organizationId);
      submitted = true;
      while (activity.signed === null) {
        const wait = Math.min(o.pollMs, Math.floor(deadline - clock()));
        if (wait <= 0) throw unavailable('pending');
        await new Promise(resolve => setTimeout(resolve, wait));
        if (clock() >= deadline) throw unavailable('pending');
        let answer: unknown;
        try { answer = await post('/public/v1/query/get_activity', { organizationId, activityId: activity.id }, deadline); }
        catch (error) { throw error instanceof SignerUnavailable && error.outage === 'timeout' ? unavailable('pending') : error; }
        activity = activityOf(answer, organizationId, activity.id);
      }
      unanswered.delete(bytesToSign);
      return (copy.type === 41 ? checkedTronSignature : checkedSignature)(activity.signed, copy, unsigned, address);
    } catch (error) {
      // Only an unknown outcome is asked for again: a refusal is final, and a 429 of the submission means Turnkey took nothing.
      if (!(error instanceof SignerUnavailable) || (!submitted && (error.outage === 'quota' || error.outage === 'busy'))) unanswered.delete(bytesToSign);
      throw fixed(error);
    }
  };

  const whoami = async () => {
    try {
      const who = await post('/public/v1/query/whoami', { organizationId }, clock() + o.timeoutMs);
      if (!isObject(who) || typeof who.organizationId !== 'string' || typeof who.userId !== 'string') throw refuse('answer');
      if (who.organizationId !== organizationId || who.userId !== userId) throw refuse('identity');
      return { organizationName: label(who.organizationName), userName: label(who.username) };
    } catch (error) { throw fixed(error); }
  };

  const probe = async (chainId: number, modules: readonly string[] = [], proven: Set<string> = new Set()) => {
    if (!Number.isSafeInteger(chainId) || chainId < 1 || !Array.isArray(modules) || modules.some(m => typeof m !== 'string' || !/^0x[0-9a-f]{40}$/.test(m))) {
      throw refuse('request');
    }
    const names = await whoami();
    const prove = async (shape: string, fields: SweepTxFields) => {
      const key = chainId + ' ' + shape;
      if (proven.has(key)) return;
      await signTransaction(fields);
      proven.add(key);
    };
    if (isTronChain(chainId)) {
      for (const vault of modules) for (const [shape, fields] of Object.entries(probeTronTransactions(chainId, address, vault, options.ceilings?.get(chainId)))) await prove(shape + ' ' + vault, fields);
      return names;
    }
    for (const module of modules) {
      await prove('pay ' + module, probeModuleTransaction(chainId, module));
      await prove('pause ' + module, probePauseTransaction(chainId, module));
    }
    await prove('cancel', probeTransaction(chainId, address));
    return names;
  };

  const signer = Object.defineProperties({}, {
    address: { value: address, enumerable: true },
    kind: { value: 'turnkey', enumerable: true },
    organizationId: { value: organizationId, enumerable: true },
    signTransaction: { value: signTransaction },
    probe: { value: probe },
    toJSON: { value: () => LABEL },
    [inspect.custom]: { value: () => LABEL },
  }) as TransactionPayoutSigner;
  return Object.freeze(signer);
}

/** Reads TURNKEY_API_KEY_FILE, checks it against the settings and builds the signer; the file's bytes are zeroed. */
export function loadTurnkeyPayoutSigner(path: string, settings: ChainTurnkeySettings, options: TurnkeyOptions = {},
  io: TurnkeyKeyFileIo = FILE_IO): TransactionPayoutSigner {
  const s = checkedSettings(settings);
  const file = readKeyFile(path, io);
  let parsed: { secret: Uint8Array; publicKey: string };
  try { parsed = parseKeyFile(file); } finally { file.fill(0); }
  return turnkeySigner(apiKey(parsed.secret, parsed.publicKey, s.apiPublicKey), s, options);
}
