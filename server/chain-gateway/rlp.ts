// Recursive Length Prefix encoding of Ethereum transactions. The encoder builds every transaction the gateway signs; the strict decoder
// reads only the signed transaction a remote signer (Turnkey, server/chain-gateway/turnkey.ts) returns, so it can be compared with ours.
// server-tests/chain-gateway/transaction.test.ts compares the encoder with @ethereumjs/rlp on known vectors and random input;
// server-tests/chain-gateway/turnkey.test.ts does the same for the decoder.

export type RlpItem = Uint8Array | bigint | RlpItem[];
/** What the decoder returns: byte strings and lists, never integers (an integer is its minimal big-endian bytes). */
export type RlpDecoded = Uint8Array | RlpDecoded[];

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
};

/** Minimal big-endian bytes of a non-negative integer; zero is the empty string. */
export function integerBytes(value: bigint): Uint8Array {
  if (value < 0n) throw new Error('RLP integers must not be negative');
  if (value === 0n) return new Uint8Array();
  const hex = value.toString(16);
  return Uint8Array.from(Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex'));
}

const prefix = (length: number, offset: number) => length < 56
  ? Uint8Array.of(offset + length)
  : (size => concat([Uint8Array.of(offset + 55 + size.length), size]))(integerBytes(BigInt(length)));

export function rlpEncode(item: RlpItem): Uint8Array {
  if (typeof item === 'bigint') return rlpEncode(integerBytes(item));
  if (item instanceof Uint8Array) return item.length === 1 && item[0] < 0x80 ? Uint8Array.from(item) : concat([prefix(item.length, 0x80), item]);
  const payload = concat(item.map(rlpEncode));
  return concat([prefix(payload.length, 0xc0), payload]);
}

/** Lists nested deeper than this are refused: a type 2 transaction nests three (the access list). */
const MAX_DEPTH = 8;

/**
 * Decodes exactly one item that fills all of `input`, accepting only the canonical form: a single byte below 0x80 is never wrapped,
 * a length below 56 never takes the long form, a long length has no leading zero byte, and no item runs past its list or the input.
 * Any other input throws: a remote answer is either the exact bytes the encoder would write or it is refused.
 */
export function rlpDecode(input: Uint8Array): RlpDecoded {
  const [item, end] = decodeAt(input, 0, input.length, 0);
  if (end !== input.length) throw new Error('RLP: trailing bytes');
  return item;
}

function longLength(input: Uint8Array, start: number, size: number, limit: number): number {
  if (start + size > limit || input[start] === 0) throw new Error('RLP: bad length');
  let length = 0;
  for (let i = start; i < start + size; i++) {
    length = length * 256 + input[i];
    if (length > limit) throw new Error('RLP: length past the end');
  }
  if (length < 56) throw new Error('RLP: long form of a short length');
  return length;
}

function decodeAt(input: Uint8Array, at: number, limit: number, depth: number): [RlpDecoded, number] {
  if (at >= limit) throw new Error('RLP: missing item');
  const first = input[at];
  if (first < 0x80) return [input.slice(at, at + 1), at + 1];
  if (first <= 0xbf) {
    const size = first <= 0xb7 ? 0 : first - 0xb7;
    const length = size ? longLength(input, at + 1, size, limit) : first - 0x80;
    const start = at + 1 + size, end = start + length;
    if (end > limit) throw new Error('RLP: string past the end');
    if (length === 1 && input[start] < 0x80) throw new Error('RLP: wrapped single byte');
    return [input.slice(start, end), end];
  }
  if (depth >= MAX_DEPTH) throw new Error('RLP: lists too deep');
  const size = first <= 0xf7 ? 0 : first - 0xf7;
  const length = size ? longLength(input, at + 1, size, limit) : first - 0xc0;
  const start = at + 1 + size, end = start + length;
  if (end > limit) throw new Error('RLP: list past the end');
  const items: RlpDecoded[] = [];
  for (let next = start; next < end;) {
    const [item, after] = decodeAt(input, next, end, depth + 1);
    items.push(item);
    next = after;
  }
  return [items, end];
}
