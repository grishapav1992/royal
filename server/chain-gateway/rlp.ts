// Recursive Length Prefix encoding of Ethereum transactions. Encoder only: the gateway never parses transactions.
// server-tests/chain-gateway/transaction.test.ts compares it with @ethereumjs/rlp on known vectors and random input.

export type RlpItem = Uint8Array | bigint | RlpItem[];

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
