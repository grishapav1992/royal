import { createPublicKey } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak256 } from './keccak';
import { normalizeAddress } from './address';
import type { SweepTxFields } from './transaction';
import type { ChainRemoteSigner, ChainSignerDaily, ChainSignerOutage, ChainSignerRefusal } from '../../src/shared/chainGatewayAdmin';

// Keys of the gateway and its only signing code; the only import of @noble/curves.
// The gas payer of sweeps reads its key from CHAIN_GATEWAY_GAS_KEY_FILE; it can only pay gas: sweeps go to the treasury fixed in the
// factory, and player addresses have no key. The casino wallet (treasury) on test networks reads its key from
// CHAIN_GATEWAY_TREASURY_KEY_FILE to send player payouts, or signs through Turnkey (server/chain-gateway/turnkey.ts, owner decision of
// 17.12.2026: Turnkey replaces AWS KMS); the KMS implementation below is exercised only with a simulated client. The own signing server
// (server/payout-signer, the reserve for when Turnkey fails) reads its key from PAYOUT_SIGNER_KEY_FILE in a process and on a host of its
// own; the payment service talks to it through server/chain-gateway/signing-server.ts and never holds that key.
// A local key is read from its file only (an environment value would show in docker inspect).
// It lives only in the closure of the signer: never in settings, the database, reports, alerts or errors.
// Errors are fixed texts, because noble's range errors print the number they refused.

/** The fixed texts of one key file; each names the fix, none names the path or the key. */
const texts = (variable: string, owner: string, label: string) => ({
  INVALID: 'Invalid ' + variable,
  MISMATCH: variable + ' does not match ' + owner,
  // What is wrong with the file itself, never with its content.
  NOT_FOUND: variable + ' not found',
  NOT_READABLE: variable + ' is not readable by the service user',
  NOT_REGULAR: variable + ' is not a regular file',
  PERMISSIONS: variable + ' must be readable by the service only',
  UNREADABLE: variable + ' cannot be read',
  LABEL: label,
  FAULT: label === '[gas signer]' ? 'Gas signer failed' : label === '[payout key]' ? 'Payout key failed' : label === '[safe sender]' ? 'Safe sender failed' : 'Treasury signer failed',
});
type Texts = ReturnType<typeof texts>;
// Pure: a bundle that never signs (crypto-reconcile) drops these texts and with them every key file name.
const GAS = /* @__PURE__ */ texts('CHAIN_GATEWAY_GAS_KEY_FILE', 'gasPayer', '[gas signer]');
const TREASURY = /* @__PURE__ */ texts('CHAIN_GATEWAY_TREASURY_KEY_FILE', 'the casino wallet (payout treasury)', '[treasury signer]');
const SERVER = /* @__PURE__ */ texts('PAYOUT_SIGNER_KEY_FILE', 'the signing address', '[payout key]');
const SENDER = /* @__PURE__ */ texts('CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE', 'the sending address', '[safe sender]');

export type PayoutSignature = { yParity: 0 | 1; r: bigint; s: bigint };
export interface GasSigner { readonly address: string; sign(digest: Uint8Array): PayoutSignature }
/**
 * Signer of player payouts by the casino wallet that signs a digest. Asynchronous, so a remote signer can take its place;
 * 'key-file' is the test network signer of CHAIN_GATEWAY_TREASURY_KEY_FILE and is refused on any other chain id.
 */
export interface DigestPayoutSigner {
  readonly address: string; readonly kind: 'key-file' | 'kms';
  sign(digest: Uint8Array): Promise<PayoutSignature>;
}
/** A remote signer: Turnkey, or the own signing server (server/payout-signer) that replaces it when Turnkey fails. */
export type RemoteSignerKind = ChainRemoteSigner;
/**
 * A signer that signs the transaction itself, not a digest: Turnkey (server/chain-gateway/turnkey.ts) or the own signing server
 * (server/chain-gateway/signing-server.ts). It is given the exact fields, returns only a signature it has checked against them, and the
 * caller still builds the raw transaction from its own fields.
 * Its errors are SignerUnavailable (try again later) or SignerFault with a refusal (stop and call the owner).
 */
export interface TransactionPayoutSigner {
  readonly address: string; readonly kind: RemoteSignerKind;
  /** Turnkey's organization; null for the own signing server. */
  readonly organizationId: string | null;
  signTransaction(fields: SweepTxFields): Promise<PayoutSignature>;
  /**
   * The regular check: the API key still belongs to the configured organization and user (the own server still holds the configured key), and
   * a transaction that can never be mined (PROBE_NONCE, zero fees, to itself) on `chainId` is signed and checked like a payout; with Safe
   * payout modules on that chain id, a pay call of each module with zero arguments (probeModuleTransaction) and its pause()
   * (probePauseTransaction) as well. On TRON the three are calls of the vault that ended long ago (probeTronTransactions). Resolves with the names Turnkey gives; the own server has none.
   * `proven`: the probe signatures already made in this round of the check. Turnkey counts every signature against the plan, so its signer
   * leaves those out and adds each one that passes, also when a later one fails; the own server signs all of them every time.
   */
  probe(chainId: number, modules?: readonly string[], proven?: Set<string>): Promise<{ organizationName: string | null; userName: string | null }>;
  /** What the own signing server last told of its allowance of 24 hours on the chain id, and when; null before its first answer. Turnkey has none. */
  dailyUse?(chainId: number): ChainSignerDaily & { at: number } | null;
}
export type PayoutSigner = DigestPayoutSigner | TransactionPayoutSigner;

/** Why a remote signer refused, as a fixed code the cabinet explains (ChainSignerRefusal in src/shared/chainGatewayAdmin.ts). */
export type SignerRefusal = ChainSignerRefusal;
/** Why a remote signer did not answer now (ChainSignerOutage). */
export type SignerOutage = ChainSignerOutage;

/**
 * Signing failed or did not pass its self-check. A key-file or KMS signer then stops signing until a restart; a remote signer's
 * refusal carries its code and stops new payouts on every network until the owner resumes them.
 */
export class SignerFault extends Error {
  constructor(message: string, readonly refusal?: SignerRefusal) { super(message); }
}
/** A remote signer could not answer now; nothing was signed, and the same request may be made again later. */
export class SignerUnavailable extends Error {
  constructor(readonly outage: SignerOutage) { super('Payout signer unavailable: ' + outage); }
}

type Curve = typeof secp256k1;
/** The file calls of the key reader; tests replace them. readFileSync is given the open descriptor, never the path. */
type KeyFileIo = {
  openSync: (path: string, flags: number) => number; fstatSync: (fd: number) => { mode: number; isFile(): boolean };
  readFileSync: (fd: number) => Buffer; closeSync: (fd: number) => void;
};
const FILE_IO: KeyFileIo = { openSync, fstatSync, readFileSync, closeSync };
/** Read only, and without waiting for a writer when the path is a named pipe: fstat then refuses it as not a regular file. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const integer = (bytes: Uint8Array) => BigInt('0x' + (hex(bytes) || '0'));
const nibble = (code: number) => code >= 0x30 && code <= 0x39 ? code - 0x30 : code >= 0x61 && code <= 0x66 ? code - 0x57
  : code >= 0x41 && code <= 0x46 ? code - 0x37 : -1;

/** Address of a key: the last 20 bytes of keccak256 of the uncompressed public key without its 0x04 prefix. */
function keyAddress(key: Uint8Array, curve: Curve, t: Texts = GAS) {
  let valid = false;
  try { valid = curve.utils.isValidSecretKey(key); } catch { valid = false; }
  if (!valid) throw new Error(t.INVALID);
  let point: Uint8Array;
  try { point = curve.getPublicKey(key, false); } catch { throw new Error(t.INVALID); }
  return '0x' + hex(keccak256(point.slice(1))).slice(24);
}

/**
 * Reads the key file: owner-only permissions, an optional 0x, exactly 64 hex digits, then only spaces and line breaks.
 * The file is opened once; its type and permissions are checked and its bytes read through that one descriptor, so the checked file
 * is the read one. A missing, unreadable or odd file gets its own fixed text, and only bad content is 'Invalid'.
 * The bytes go straight from the file buffer into the key, without a JavaScript string; the buffer is zeroed.
 */
function readKeyFile(path: string, io: KeyFileIo, t: Texts = GAS): Uint8Array {
  let fd: number;
  try { fd = io.openSync(path, OPEN_FLAGS); } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    throw new Error(code === 'ENOENT' || code === 'ENOTDIR' ? t.NOT_FOUND : code === 'EACCES' || code === 'EPERM' ? t.NOT_READABLE
      : code === 'EISDIR' ? t.NOT_REGULAR : t.UNREADABLE);
  }
  let file: Buffer;
  try {
    let stat: { mode: number; isFile(): boolean };
    try { stat = io.fstatSync(fd); } catch { throw new Error(t.UNREADABLE); }
    if (!stat.isFile()) throw new Error(t.NOT_REGULAR);
    if ((stat.mode & 0o077) !== 0) throw new Error(t.PERMISSIONS);
    try { file = io.readFileSync(fd); } catch { throw new Error(t.UNREADABLE); }
  } finally {
    try { io.closeSync(fd); } catch { /* the descriptor is gone either way */ }
  }
  const key = new Uint8Array(32);
  try {
    const start = file.length >= 2 && file[0] === 0x30 && file[1] === 0x78 ? 2 : 0;
    let valid = file.length >= start + 64;
    for (let i = 0; valid && i < 32; i++) {
      const high = nibble(file[start + 2 * i]), low = nibble(file[start + 2 * i + 1]);
      valid = high >= 0 && low >= 0;
      key[i] = valid ? high * 16 + low : 0;
    }
    for (let i = start + 64; valid && i < file.length; i++) valid = file[i] === 0x20 || file[i] === 0x0d || file[i] === 0x0a;
    if (!valid) throw new Error(t.INVALID);
    return key;
  } catch (error) {
    key.fill(0);
    throw error;
  } finally {
    file.fill(0);
  }
}

/** The signer of an already loaded key; used by loadGasSigner and by tests. The key is copied, the caller may wipe its own. */
export function createGasSigner(key: Uint8Array, gasPayer: string, curve: Curve = secp256k1): GasSigner {
  return keySigner(key, gasPayer, curve, GAS);
}

function keySigner(key: Uint8Array, expected: string, curve: Curve, t: Texts): GasSigner {
  if (!(key instanceof Uint8Array) || key.length !== 32) throw new Error(t.INVALID);
  const secret = Uint8Array.from(key);
  let address: string, compressed: Uint8Array;
  try {
    address = keyAddress(secret, curve, t);
    if (address !== normalizeAddress(expected)) throw new Error(t.MISMATCH);
    try { compressed = curve.getPublicKey(secret, true); } catch { throw new Error(t.INVALID); }
  } catch (error) {
    secret.fill(0);
    throw error;
  }
  const half = secp256k1.Point.CURVE().n / 2n;
  const sign = (digest: Uint8Array) => {
    try {
      if (!(digest instanceof Uint8Array) || digest.length !== 32) throw new Error('digest');
      // prehash: false, the digest is already Keccak; the default would hash it again with SHA-256.
      const signature = curve.sign(digest, secret, { prehash: false, lowS: true, format: 'recovered' });
      if (!(signature instanceof Uint8Array) || signature.length !== 65 || signature[0] > 1) throw new Error('layout');
      const yParity = signature[0] as 0 | 1, r = integer(signature.subarray(1, 33)), s = integer(signature.subarray(33, 65));
      if (r === 0n || s === 0n || s > half) throw new Error('range');
      // Self-check: the signature must recover to the loaded key, or nothing is sent.
      const recovered = curve.recoverPublicKey(signature, digest, { prehash: false });
      if (hex(recovered) !== hex(compressed)) throw new Error('recovery');
      return { yParity, r, s };
    } catch {
      throw new SignerFault(t.FAULT);
    }
  };
  const signer = Object.defineProperties({}, {
    address: { value: address, enumerable: true },
    sign: { value: sign },
    toJSON: { value: () => t.LABEL },
    [inspect.custom]: { value: () => t.LABEL },
  }) as GasSigner;
  return Object.freeze(signer);
}

/**
 * The casino wallet's key-file signer of test networks, from an already loaded key (tests) or from CHAIN_GATEWAY_TREASURY_KEY_FILE.
 * The key must belong to `treasury`; the same fixed texts and self-check as the gas signer.
 */
export function createTreasurySigner(key: Uint8Array, treasury: string, curve: Curve = secp256k1): DigestPayoutSigner {
  const inner = keySigner(key, treasury, curve, TREASURY);
  return treasurySigner(inner.address, 'key-file', async digest => inner.sign(digest));
}

function treasurySigner(address: string, kind: DigestPayoutSigner['kind'], sign: DigestPayoutSigner['sign']): DigestPayoutSigner {
  const signer = Object.defineProperties({}, {
    address: { value: address, enumerable: true },
    kind: { value: kind, enumerable: true },
    sign: { value: sign },
    toJSON: { value: () => TREASURY.LABEL },
    [inspect.custom]: { value: () => TREASURY.LABEL },
  }) as DigestPayoutSigner;
  return Object.freeze(signer);
}

/** Loads the key of CHAIN_GATEWAY_TREASURY_KEY_FILE and checks that it belongs to the casino wallet of the payout networks. */
export function loadTreasurySigner(path: string, treasury: string, io: KeyFileIo = FILE_IO): DigestPayoutSigner {
  const key = readKeyFile(path, io, TREASURY);
  try { return createTreasurySigner(key, treasury); } finally { key.fill(0); }
}

/** Address of a treasury key file; the same checks as loadTreasurySigner. */
export function treasuryKeyFileAddress(path: string, io: KeyFileIo = FILE_IO): string {
  const key = readKeyFile(path, io, TREASURY);
  try { return keyAddress(key, secp256k1, TREASURY); } finally { key.fill(0); }
}

/** Loads the key of CHAIN_GATEWAY_GAS_KEY_FILE and checks that it belongs to gasPayer. */
export function loadGasSigner(path: string, gasPayer: string, io: KeyFileIo = FILE_IO): GasSigner {
  const key = readKeyFile(path, io);
  try { return createGasSigner(key, gasPayer); } finally { key.fill(0); }
}

/** Address of a key file, for scripts/crypto-gateway/gas-key.ts; the same checks as loadGasSigner. */
export function gasKeyFileAddress(path: string, io: KeyFileIo = FILE_IO): string {
  const key = readKeyFile(path, io);
  try { return keyAddress(key, secp256k1); } finally { key.fill(0); }
}

/** The payout key of the own signing server, from PAYOUT_SIGNER_KEY_FILE: the same reader, fixed texts and self-check as the gas signer. */
export function loadPayoutKey(path: string, io: KeyFileIo = FILE_IO): GasSigner {
  const key = readKeyFile(path, io, SERVER);
  try { return keySigner(key, keyAddress(key, secp256k1, SERVER), secp256k1, SERVER); } finally { key.fill(0); }
}

/** The key that sends what the owner's phone signed (casino.ts), from CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE: it pays the network fee and has no right anywhere. */
export function loadSafeSenderKey(path: string, io: KeyFileIo = FILE_IO): GasSigner {
  const key = readKeyFile(path, io, SENDER);
  try { return keySigner(key, keyAddress(key, secp256k1, SENDER), secp256k1, SENDER); } finally { key.fill(0); }
}

/** A fresh uniformly random key, for server/payout-signer/key-file.ts. */
export const randomGasKey = (): Uint8Array => secp256k1.utils.randomSecretKey();

/**
 * Whether a signature made elsewhere (Turnkey, the own signing server) is one this gateway accepts for `digest`: yParity 0 or 1, 0 < r < n, 0 < s <= n/2 (low S,
 * as every Ethereum node requires), and it recovers to `address`. Never throws: any fault of the input is false.
 */
export function signatureMatches(digest: Uint8Array, signature: PayoutSignature, address: string): boolean {
  try {
    const { yParity, r, s } = signature, n = secp256k1.Point.CURVE().n;
    if (!(digest instanceof Uint8Array) || digest.length !== 32 || (yParity !== 0 && yParity !== 1)) return false;
    if (typeof r !== 'bigint' || typeof s !== 'bigint' || r <= 0n || r >= n || s <= 0n || s > n / 2n) return false;
    const point = new secp256k1.Signature(r, s).addRecoveryBit(yParity).recoverPublicKey(digest);
    return '0x' + hex(keccak256(point.toBytes(false).subarray(1))).slice(24) === normalizeAddress(address);
  } catch {
    return false;
  }
}

/**
 * The low-S form of a signature made elsewhere (Turnkey) for `digest` by `address`, or null. A low-S signature is checked by
 * signatureMatches. A high-S one (n/2 < s < n) proves the key just as well, but every Ethereum node refuses it: it is accepted only when it
 * recovers to `address` for `digest` as it came and its twin (n - s, the other yParity) recovers to `address` too, and the twin is
 * returned. Never throws: any fault of the input is null.
 */
export function lowSignature(digest: Uint8Array, signature: PayoutSignature, address: string): PayoutSignature | null {
  if (signatureMatches(digest, signature, address)) return { yParity: signature.yParity, r: signature.r, s: signature.s };
  try {
    const { yParity, r, s } = signature, n = secp256k1.Point.CURVE().n;
    if (!(digest instanceof Uint8Array) || digest.length !== 32 || (yParity !== 0 && yParity !== 1)) return null;
    if (typeof r !== 'bigint' || typeof s !== 'bigint' || r <= 0n || r >= n || s <= n / 2n || s >= n) return null;
    const point = new secp256k1.Signature(r, s).addRecoveryBit(yParity).recoverPublicKey(digest);
    if ('0x' + hex(keccak256(point.toBytes(false).subarray(1))).slice(24) !== normalizeAddress(address)) return null;
    const twin: PayoutSignature = { yParity: yParity === 0 ? 1 : 0, r, s: n - s };
    return signatureMatches(digest, twin, address) ? twin : null;
  } catch {
    return null;
  }
}

/**
 * The two AWS KMS operations used by payouts, with binary fields already decoded by the client.
 * The application does not create an AWS client or select a KMS key from the environment.
 */
export interface KmsPayoutClient {
  getPublicKey(input: { KeyId: string }, options: { abortSignal: AbortSignal }): Promise<{
    KeyId?: string; KeyUsage?: string; KeySpec?: string; SigningAlgorithms?: readonly string[]; PublicKey?: Uint8Array;
  }>;
  sign(input: { KeyId: string; SigningAlgorithm: 'ECDSA_SHA_256'; MessageType: 'DIGEST'; Message: Uint8Array },
    options: { abortSignal: AbortSignal }): Promise<{ KeyId?: string; SigningAlgorithm?: string; Signature?: Uint8Array }>;
}

const KMS_ALGORITHM = 'ECDSA_SHA_256';
// Bind both operations to an immutable key ARN. Aliases may be reassigned between calls.
const KEY_ARN = /^arn:aws(?:-cn|-us-gov)?:kms:[a-z0-9-]+:\d{12}:key\/(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|mrk-[0-9a-f]{32})$/;

/** Also bounds clients that do not honour cancellation. A late signature is never returned. */
async function kmsCall<T>(timeoutMs: number, call: (abortSignal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new SignerFault(TREASURY.FAULT)); controller.abort(); }, timeoutMs);
  });
  try { return await Promise.race([call(controller.signal), timeout]); }
  finally { clearTimeout(timer!); }
}

function kmsPoint(raw: Uint8Array | undefined) {
  if (!(raw instanceof Uint8Array) || raw.length > 1024) throw new Error('SPKI');
  const bytes = Buffer.from(raw);
  const key = createPublicKey({ format: 'der', type: 'spki', key: bytes });
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'secp256k1'
    || !key.export({ format: 'der', type: 'spki' }).equals(bytes)) throw new Error('SPKI');
  const { x, y } = key.export({ format: 'jwk' });
  if (!x || !y) throw new Error('point');
  return secp256k1.Point.fromBytes(Buffer.concat([Buffer.of(4), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]));
}

/** A KMS ECDSA signature is a DER pair. Ethereum needs low S and the recovery bit of that normalized signature. */
function kmsSignature(raw: Uint8Array | undefined, digest: Uint8Array, point: ReturnType<typeof kmsPoint>) {
  if (!(raw instanceof Uint8Array) || raw.length < 8 || raw.length > 72) throw new Error('DER');
  const der = Buffer.from(raw);
  const parsed = secp256k1.Signature.fromBytes(der, 'der');
  if (!der.equals(parsed.toBytes('der'))) throw new Error('DER');
  const normalized = parsed.hasHighS() ? new secp256k1.Signature(parsed.r, secp256k1.Point.CURVE().n - parsed.s) : parsed;
  const { r, s } = normalized;
  for (const yParity of [0, 1] as const) {
    if (normalized.addRecoveryBit(yParity).recoverPublicKey(digest).equals(point)) return { yParity, r, s };
  }
  throw new Error('recovery');
}

/** Check the public key once, then check every signature against that key and the original transaction digest. */
export async function createKmsTreasurySigner(client: KmsPayoutClient, keyArn: string, treasury: string, timeoutMs = 15_000): Promise<DigestPayoutSigner> {
  try {
    if (typeof keyArn !== 'string' || !KEY_ARN.test(keyArn) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new Error('settings');
    }
    const address = normalizeAddress(treasury);
    const key = await kmsCall(timeoutMs, abortSignal => client.getPublicKey({ KeyId: keyArn }, { abortSignal }));
    if (key.KeyId !== keyArn || key.KeySpec !== 'ECC_SECG_P256K1' || key.KeyUsage !== 'SIGN_VERIFY'
      || !Array.isArray(key.SigningAlgorithms) || !key.SigningAlgorithms.includes(KMS_ALGORITHM)) throw new Error('key');
    const point = kmsPoint(key.PublicKey);
    if ('0x' + hex(keccak256(point.toBytes(false).subarray(1))).slice(24) !== address) throw new Error('treasury');
    const sign = async (digest: Uint8Array) => {
      try {
        if (!(digest instanceof Uint8Array) || digest.length !== 32) throw new Error('digest');
        // Keep a separate copy for recovery. Neither the caller nor the client owns it during the await.
        const original = Uint8Array.from(digest);
        const reply = await kmsCall(timeoutMs, abortSignal => client.sign({
          KeyId: keyArn, SigningAlgorithm: KMS_ALGORITHM, MessageType: 'DIGEST', Message: original.slice(),
        }, { abortSignal }));
        if (reply.KeyId !== keyArn || reply.SigningAlgorithm !== KMS_ALGORITHM) throw new Error('signature');
        return kmsSignature(reply.Signature, original, point);
      } catch {
        throw new SignerFault(TREASURY.FAULT);
      }
    };
    return treasurySigner(address, 'kms', sign);
  } catch {
    // Client exceptions can include a full request, key identifier or credentials.
    throw new SignerFault('KMS treasury key verification failed');
  }
}
