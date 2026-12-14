import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak256 } from './keccak';
import { normalizeAddress } from './address';

// Keys of the gateway and its only signing code; the only import of @noble/curves.
// The gas payer of sweeps reads its key from CHAIN_GATEWAY_GAS_KEY_FILE; it can only pay gas: sweeps go to the treasury fixed in the
// factory, and player addresses have no key. The casino wallet (treasury) on test networks reads its key from
// CHAIN_GATEWAY_TREASURY_KEY_FILE to send player payouts; on production networks that key lives in AWS KMS (not built yet).
// A key is read from its file only (an environment value would show in docker inspect).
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
  FAULT: label === '[gas signer]' ? 'Gas signer failed' : 'Treasury signer failed',
});
type Texts = ReturnType<typeof texts>;
// Pure: a bundle that never signs (crypto-reconcile) drops these texts and with them every key file name.
const GAS = /* @__PURE__ */ texts('CHAIN_GATEWAY_GAS_KEY_FILE', 'gasPayer', '[gas signer]');
const TREASURY = /* @__PURE__ */ texts('CHAIN_GATEWAY_TREASURY_KEY_FILE', 'the casino wallet (payout treasury)', '[treasury signer]');

export interface GasSigner { readonly address: string; sign(digest: Uint8Array): { yParity: 0 | 1; r: bigint; s: bigint } }
/**
 * Signer of player payouts by the casino wallet. Asynchronous, so the AWS KMS signer of production networks can take its place;
 * 'key-file' is the test network signer of CHAIN_GATEWAY_TREASURY_KEY_FILE and is refused on any other chain id.
 */
export interface PayoutSigner {
  readonly address: string; readonly kind: 'key-file' | 'kms';
  sign(digest: Uint8Array): Promise<{ yParity: 0 | 1; r: bigint; s: bigint }>;
}
/** Signing failed or did not pass its self-check; the caller stops signing until a restart. */
export class SignerFault extends Error {}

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
export function createTreasurySigner(key: Uint8Array, treasury: string, curve: Curve = secp256k1): PayoutSigner {
  const inner = keySigner(key, treasury, curve, TREASURY);
  const signer = Object.defineProperties({}, {
    address: { value: inner.address, enumerable: true },
    kind: { value: 'key-file', enumerable: true },
    sign: { value: async (digest: Uint8Array) => inner.sign(digest) },
    toJSON: { value: () => TREASURY.LABEL },
    [inspect.custom]: { value: () => TREASURY.LABEL },
  }) as PayoutSigner;
  return Object.freeze(signer);
}

/** Loads the key of CHAIN_GATEWAY_TREASURY_KEY_FILE and checks that it belongs to the casino wallet of the payout networks. */
export function loadTreasurySigner(path: string, treasury: string, io: KeyFileIo = FILE_IO): PayoutSigner {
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

/** A fresh uniformly random key, for scripts/crypto-gateway/gas-key.ts. */
export const randomGasKey = (): Uint8Array => secp256k1.utils.randomSecretKey();
