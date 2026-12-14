import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak256 } from './keccak';
import { normalizeAddress } from './address';

// Key of the gas payer of sweeps and the only signing code of the gateway; the only import of @noble/curves.
// The key is read from CHAIN_GATEWAY_GAS_KEY_FILE only (an environment value would show in docker inspect).
// It lives only in the closure of the signer: never in settings, the database, reports, alerts or errors.
// It can only pay gas: sweeps go to the treasury fixed in the factory, and player addresses have no key.
// Errors are fixed texts, because noble's range errors print the number they refused.

const INVALID = 'Invalid CHAIN_GATEWAY_GAS_KEY_FILE';
const MISMATCH = 'CHAIN_GATEWAY_GAS_KEY_FILE does not match gasPayer';
// What is wrong with the file itself, never with its content: each names the fix, none names the path or the key.
const NOT_FOUND = 'CHAIN_GATEWAY_GAS_KEY_FILE not found';
const NOT_READABLE = 'CHAIN_GATEWAY_GAS_KEY_FILE is not readable by the service user';
const NOT_REGULAR = 'CHAIN_GATEWAY_GAS_KEY_FILE is not a regular file';
const PERMISSIONS = 'CHAIN_GATEWAY_GAS_KEY_FILE must be readable by the service only';
const UNREADABLE = 'CHAIN_GATEWAY_GAS_KEY_FILE cannot be read';
const LABEL = '[gas signer]';

export interface GasSigner { readonly address: string; sign(digest: Uint8Array): { yParity: 0 | 1; r: bigint; s: bigint } }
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
function keyAddress(key: Uint8Array, curve: Curve) {
  let valid = false;
  try { valid = curve.utils.isValidSecretKey(key); } catch { valid = false; }
  if (!valid) throw new Error(INVALID);
  let point: Uint8Array;
  try { point = curve.getPublicKey(key, false); } catch { throw new Error(INVALID); }
  return '0x' + hex(keccak256(point.slice(1))).slice(24);
}

/**
 * Reads the key file: owner-only permissions, an optional 0x, exactly 64 hex digits, then only spaces and line breaks.
 * The file is opened once; its type and permissions are checked and its bytes read through that one descriptor, so the checked file
 * is the read one. A missing, unreadable or odd file gets its own fixed text, and only bad content is 'Invalid'.
 * The bytes go straight from the file buffer into the key, without a JavaScript string; the buffer is zeroed.
 */
function readKeyFile(path: string, io: KeyFileIo): Uint8Array {
  let fd: number;
  try { fd = io.openSync(path, OPEN_FLAGS); } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    throw new Error(code === 'ENOENT' || code === 'ENOTDIR' ? NOT_FOUND : code === 'EACCES' || code === 'EPERM' ? NOT_READABLE
      : code === 'EISDIR' ? NOT_REGULAR : UNREADABLE);
  }
  let file: Buffer;
  try {
    let stat: { mode: number; isFile(): boolean };
    try { stat = io.fstatSync(fd); } catch { throw new Error(UNREADABLE); }
    if (!stat.isFile()) throw new Error(NOT_REGULAR);
    if ((stat.mode & 0o077) !== 0) throw new Error(PERMISSIONS);
    try { file = io.readFileSync(fd); } catch { throw new Error(UNREADABLE); }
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
    if (!valid) throw new Error(INVALID);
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
  if (!(key instanceof Uint8Array) || key.length !== 32) throw new Error(INVALID);
  const secret = Uint8Array.from(key);
  let address: string, compressed: Uint8Array;
  try {
    address = keyAddress(secret, curve);
    if (address !== normalizeAddress(gasPayer)) throw new Error(MISMATCH);
    try { compressed = curve.getPublicKey(secret, true); } catch { throw new Error(INVALID); }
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
      throw new SignerFault('Gas signer failed');
    }
  };
  const signer = Object.defineProperties({}, {
    address: { value: address, enumerable: true },
    sign: { value: sign },
    toJSON: { value: () => LABEL },
    [inspect.custom]: { value: () => LABEL },
  }) as GasSigner;
  return Object.freeze(signer);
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
