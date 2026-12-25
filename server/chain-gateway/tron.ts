import { createHash } from 'node:crypto';
import { normalizeAddress } from './address';

// What TRON does differently from the EVM networks, without any library: how an address is written, how a transaction is packed and hashed,
// and the calls of the casino's own contracts there. Inside the gateway a TRON address stays 0x and 40 hex digits like every other one;
// only people see and type the T... form. server-tests/chain-gateway/tron.test.ts checks all of it against transactions and addresses
// read from the network.

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const fromHex = (value: string) => {
  if (!/^(0x)?([0-9a-fA-F]{2})*$/.test(value)) throw new Error('Invalid hex data');
  return Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
};
const sha256 = (data: Uint8Array) => Uint8Array.from(createHash('sha256').update(data).digest());

export const TRON_CHAIN_ID = 728126428;
/** Nile, the test network of TRON. */
export const TRON_NILE_CHAIN_ID = 3448148188;
/**
 * A sun, the smallest part of TRX, in the units of the gateway: amounts of a network coin have 18 decimals everywhere here (wei), TRX has six.
 * tron-rpc.ts turns what a node says into them, transaction.ts turns them back into sun.
 */
export const SUN = 10n ** 12n;
/** How long a transaction may wait for a block: what is signed is replaced or given back only after its end. */
export const TRON_TX_MS = 10n * 60_000n;
export const isTronChain = (chainId: number | bigint) => Number(chainId) === TRON_CHAIN_ID || Number(chainId) === TRON_NILE_CHAIN_ID;

// ---------------------------------------------------------------- addresses

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const PREFIX = 0x41;

/** The T... form of an address: base58 of 0x41, the 20 bytes and four bytes of their double SHA-256. */
export function tronAddress(address: string): string {
  const body = Uint8Array.of(PREFIX, ...fromHex(normalizeAddress(address)));
  let value = BigInt('0x' + hex(body) + hex(sha256(sha256(body)).subarray(0, 4))), text = '';
  for (; value > 0n; value /= 58n) text = ALPHABET[Number(value % 58n)] + text;
  return text;
}

/** The address of a T... form in lower-case hex; null for anything that is not one, a mistyped letter included. */
export function readTronAddress(text: string): string | null {
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(text)) return null;
  let value = 0n;
  for (const letter of text) value = value * 58n + BigInt(ALPHABET.indexOf(letter));
  const digits = value.toString(16);
  if (digits.length !== 50 || !digits.startsWith('41')) return null;
  const address = '0x' + digits.slice(2, 42);
  return tronAddress(address) === text ? address : null;
}

// ---------------------------------------------------------------- transactions

/** What ties a transaction to the chain and to a time, in milliseconds. */
export interface TronReference {
  /** The block the transaction refers to: the last two bytes of its number and the middle eight of its hash. */
  refBytes: string; refHash: string;
  /** Once a block of this time or a later one exists, no block after it takes the transaction: all that ends an unsent one on TRON. */
  expiration: bigint; timestamp: bigint;
}
/** A signed call of a contract as TRON packs it (protobuf Transaction.raw with one TriggerSmartContract). */
export interface TronCall extends TronReference {
  owner: string; to: string; data: string;
  /** The most the energy of the call may cost, in sun. */
  feeLimit: bigint;
}

const varint = (value: bigint) => {
  if (value < 0n || value >= 1n << 63n) throw new Error('Invalid TRON number');
  const out: number[] = [];
  for (; value > 0x7fn; value >>= 7n) out.push(Number(value & 0x7fn) | 0x80);
  return [...out, Number(value)];
};
/** One field of a protobuf message: a number, or bytes. */
export const number = (field: number, value: bigint) => [...varint(BigInt(field << 3)), ...varint(value)];
export const packed = (field: number, bytes: ArrayLike<number>) => [...varint(BigInt((field << 3) | 2)), ...varint(BigInt(bytes.length)), ...Array.from(bytes)];
const TYPE_URL = new TextEncoder().encode('type.googleapis.com/protocol.TriggerSmartContract');
const TRIGGER = 31n;

/** Transaction.raw: ref_block_bytes 1, ref_block_hash 4, expiration 8, contract 11, timestamp 14, fee_limit 18. */
export function tronRawData(call: TronCall): Uint8Array {
  const refBytes = fromHex(call.refBytes), refHash = fromHex(call.refHash), data = fromHex(call.data);
  if (refBytes.length !== 2 || refHash.length !== 8 || !data.length) throw new Error('Invalid TRON transaction');
  if (call.expiration <= call.timestamp || call.feeLimit <= 0n) throw new Error('Invalid TRON transaction');
  const account = (address: string) => [PREFIX, ...fromHex(normalizeAddress(address))];
  const trigger = [...packed(1, account(call.owner)), ...packed(2, account(call.to)), ...packed(4, data)];
  const contract = [...number(1, TRIGGER), ...packed(2, [...packed(1, TYPE_URL), ...packed(2, trigger)])];
  return Uint8Array.from([...packed(1, refBytes), ...packed(4, refHash), ...number(8, call.expiration), ...packed(11, contract), ...number(14, call.timestamp),
    ...number(18, call.feeLimit)]);
}
export const tronDigest = (call: TronCall) => sha256(tronRawData(call));

/** The signed transaction as a node takes it: the raw data and r, s and v (0 or 1) as one signature. */
export function tronSigned(call: TronCall, signature: { yParity: 0 | 1; r: bigint; s: bigint }): string {
  const { yParity, r, s } = signature;
  if ((yParity !== 0 && yParity !== 1) || r <= 0n || s <= 0n || r >= 1n << 256n || s >= 1n << 256n) throw new Error('Invalid signature');
  const sig = fromHex(r.toString(16).padStart(64, '0') + s.toString(16).padStart(64, '0') + '0' + yParity);
  return '0x' + hex(Uint8Array.from([...packed(1, tronRawData(call)), ...packed(2, sig)]));
}

type Field = { field: number; value: bigint | Uint8Array };
/** The fields of one protobuf message, in their order; numbers and byte strings only. Null for anything else. */
export function fieldsOf(bytes: Uint8Array): Field[] | null {
  const out: Field[] = [];
  let at = 0;
  const read = () => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (at >= bytes.length) return null;
      const byte = bytes[at++];
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
    return null;
  };
  while (at < bytes.length) {
    const key = read();
    if (key === null || key >> 3n === 0n || key >= 1n << 20n) return null;
    const field = Number(key >> 3n), value = read();
    if (value === null) return null;
    if ((key & 7n) === 0n) out.push({ field, value });
    else if ((key & 7n) === 2n && value <= BigInt(bytes.length - at)) { out.push({ field, value: bytes.subarray(at, at + Number(value)) }); at += Number(value); }
    else return null;
  }
  return out;
}
/** The values of exactly the fields `ids` in this order, or null. */
export const shaped = (fields: Field[] | null, ids: number[]) => fields !== null && fields.map(f => f.field).join() === ids.join() ? fields.map(f => f.value) : null;

/**
 * The call inside raw data written by tronRawData; null for anything it would not write byte for byte: another contract type, a value of the
 * network coin, a permission id, a memo, fields in another order.
 */
export function readTronRaw(raw: Uint8Array): TronCall | null {
  const top = shaped(fieldsOf(raw), [1, 4, 8, 11, 14, 18]);
  if (!top || !(top[3] instanceof Uint8Array)) return null;
  const contract = shaped(fieldsOf(top[3]), [1, 2]);
  if (!contract || !(contract[1] instanceof Uint8Array)) return null;
  const any = shaped(fieldsOf(contract[1]), [1, 2]);
  if (!any || !(any[1] instanceof Uint8Array)) return null;
  const trigger = shaped(fieldsOf(any[1]), [1, 2, 4]);
  if (!trigger || ![top[0], top[1], ...trigger].every(v => v instanceof Uint8Array) || ![top[2], top[4], top[5]].every(v => typeof v === 'bigint')) return null;
  const [owner, to] = [trigger[0], trigger[1]] as Uint8Array[];
  if (owner.length !== 21 || to.length !== 21) return null;
  const call: TronCall = { owner: '0x' + hex(owner.subarray(1)), to: '0x' + hex(to.subarray(1)), data: '0x' + hex(trigger[2] as Uint8Array),
    refBytes: hex(top[0] as Uint8Array), refHash: hex(top[1] as Uint8Array), expiration: top[2] as bigint, timestamp: top[4] as bigint, feeLimit: top[5] as bigint };
  try { return hex(tronRawData(call)) === hex(raw) ? call : null; } catch { return null; }
}

/** The call, the raw data and the 65 bytes of the signature of a signed transaction written by tronSigned, or null. */
export function readTronSigned(signed: string): { call: TronCall; raw: Uint8Array; signature: Uint8Array } | null {
  let parts: (bigint | Uint8Array)[] | null;
  try { parts = shaped(fieldsOf(fromHex(signed)), [1, 2]); } catch { return null; }
  if (!parts || !(parts[0] instanceof Uint8Array) || !(parts[1] instanceof Uint8Array) || parts[1].length !== 65) return null;
  const call = readTronRaw(parts[0]);
  return call && { call, raw: parts[0], signature: parts[1] };
}
/** Whether signed bytes are a TRON transaction: they begin with a protobuf field, an EVM transaction with 0x02 or an RLP list. */
export const isTronSigned = (signed: string) => signed.startsWith('0x0a');
/** The id of a signed transaction: SHA-256 of its raw data, so it does not depend on the signature. */
export function tronTransactionId(signed: string): string {
  const read = readTronSigned(signed);
  if (!read) throw new Error('Invalid TRON transaction');
  return '0x' + hex(sha256(read.raw));
}
