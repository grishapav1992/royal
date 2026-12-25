import { createHash } from 'node:crypto';
import { normalizeAddress } from '../../server/chain-gateway/address';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { fieldsOf, number, packed, shaped, type TronReference } from '../../server/chain-gateway/tron';

// A transaction that creates a contract on TRON (protobuf Transaction.raw with one CreateSmartContract), beside the calls the gateway itself
// packs (server/chain-gateway/tron.ts). Only the owner's launch command makes one. server-tests/chain-gateway/tron-launch.test.ts compares the
// packing and the address with transactions built by a node of the network and one that lies in a block.

export interface TronCreation extends TronReference {
  owner: string;
  /** The creation code with the arguments of the constructor. */
  code: string;
  /** What explorers call the contract, at most 32 bytes. */
  name: string;
  /** The most the energy may cost, in sun. */
  feeLimit: bigint;
}
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const bytes = (value: string) => {
  if (!/^(0x)?([0-9a-fA-F]{2})*$/.test(value)) throw new Error('Invalid hex data');
  return Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
};
const CREATE = 30n, TYPE_URL = new TextEncoder().encode('type.googleapis.com/protocol.CreateSmartContract');
const account = (address: string) => [0x41, ...bytes(normalizeAddress(address))];

/**
 * The raw data: ref_block_bytes 1, ref_block_hash 4, expiration 8, contract 11, timestamp 14, fee_limit 18. In the contract an empty list of its
 * functions (abi 3), and whoever calls it pays all of the energy (consume_user_resource_percent 6), so the limit for its creator (8) is only a form.
 */
export function creationRawData(c: TronCreation): Uint8Array {
  const code = bytes(c.code), name = new TextEncoder().encode(c.name), refBytes = bytes(c.refBytes), refHash = bytes(c.refHash), owner = account(c.owner);
  if (refBytes.length !== 2 || refHash.length !== 8 || !code.length || !name.length || name.length > 32) throw new Error('Invalid TRON creation');
  if (c.expiration <= c.timestamp || c.feeLimit <= 0n) throw new Error('Invalid TRON creation');
  const contract = [...packed(1, owner), ...packed(3, []), ...packed(4, code), ...number(6, 100n), ...packed(7, name), ...number(8, 1n)];
  const create = [...packed(1, owner), ...packed(2, contract)];
  const outer = [...number(1, CREATE), ...packed(2, [...packed(1, TYPE_URL), ...packed(2, create)])];
  return Uint8Array.from([...packed(1, refBytes), ...packed(4, refHash), ...number(8, c.expiration), ...packed(11, outer), ...number(14, c.timestamp), ...number(18, c.feeLimit)]);
}
const digest = (raw: Uint8Array) => Uint8Array.from(createHash('sha256').update(raw).digest());

/** The address of the contract a transaction creates: it follows from the id of the transaction and its sender, not from the code. */
export const createdAddress = (id: string, owner: string) => '0x' + hex(keccak256(Uint8Array.from([...bytes(id), ...account(owner)]))).slice(24);

/** Signs a creation: the bytes a node takes, the id of the transaction and the address the contract will have. */
export function signCreation(c: TronCreation, sign: (digest: Uint8Array) => { yParity: 0 | 1; r: bigint; s: bigint }) {
  const raw = creationRawData(c), id = digest(raw), { yParity, r, s } = sign(id), word = (n: bigint) => n.toString(16).padStart(64, '0');
  return { id: '0x' + hex(id), address: createdAddress(hex(id), c.owner), signed: '0x' + hex(Uint8Array.from([...packed(1, raw), ...packed(2, bytes(word(r) + word(s) + '0' + yParity))])) };
}

/** The creation, its raw data and the signature inside bytes written by signCreation; null for anything it would not write byte for byte. */
export function readCreation(signed: string): { creation: TronCreation; id: string; raw: Uint8Array; signature: Uint8Array } | null {
  const list = (value: unknown, ids: number[]) => value instanceof Uint8Array ? shaped(fieldsOf(value), ids) : null;
  let outer: ReturnType<typeof list>;
  try { outer = list(bytes(signed), [1, 2]); } catch { return null; }
  const raw = outer?.[0], signature = outer?.[1], top = list(raw, [1, 4, 8, 11, 14, 18]), contract = list(list(list(top?.[3], [1, 2])?.[1], [1, 2])?.[1], [1, 2]);
  const made = list(contract?.[1], [1, 3, 4, 6, 7, 8]), owner = contract?.[0];
  if (!(raw instanceof Uint8Array) || !(signature instanceof Uint8Array) || signature.length !== 65 || !top || !made || !(owner instanceof Uint8Array) || owner.length !== 21) return null;
  if (![top[0], top[1], made[2], made[4]].every(v => v instanceof Uint8Array) || ![top[2], top[4], top[5]].every(v => typeof v === 'bigint')) return null;
  const creation: TronCreation = { owner: '0x' + hex(owner.subarray(1)), code: '0x' + hex(made[2] as Uint8Array), name: new TextDecoder().decode(made[4] as Uint8Array),
    refBytes: hex(top[0] as Uint8Array), refHash: hex(top[1] as Uint8Array), expiration: top[2] as bigint, timestamp: top[4] as bigint, feeLimit: top[5] as bigint };
  try { return hex(creationRawData(creation)) === hex(raw) ? { creation, id: '0x' + hex(digest(raw)), raw, signature } : null; } catch { return null; }
}
