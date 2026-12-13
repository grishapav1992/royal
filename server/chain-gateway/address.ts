import { keccak_256 } from '@noble/hashes/sha3.js';
import { gameAccountId } from '../../src/shared/nileWallet';

// Player deposit addresses of the own crypto gateway (EVM chains).
// The address is the CREATE2 address of an EIP-1167 clone of RoyalDepositForwarder,
// deployed by RoyalDepositFactory. It must match RoyalDepositFactory.depositAddress(salt);
// server-tests/chain-gateway/contracts.test.ts checks both against a real EVM.

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SALT_DOMAIN = 'royal-deposit:v1:';

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const bytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));

export function normalizeAddress(value: string): string {
  if (!HEX_ADDRESS.test(value)) throw new Error('Invalid EVM address');
  return value.toLowerCase();
}

/** EIP-55 mixed-case checksum form, for display to players. */
export function checksumAddress(value: string): string {
  const lower = normalizeAddress(value).slice(2);
  const digest = hex(keccak_256(new TextEncoder().encode(lower)));
  let out = '0x';
  for (let i = 0; i < 40; i++) out += parseInt(digest[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  return out;
}

/** CREATE2 salt of a player: a hash, so the on-chain salt does not reveal the account id. */
export function depositSalt(accountId: string): string {
  if (!gameAccountId(accountId)) throw new Error('Invalid account id');
  return '0x' + hex(keccak_256(new TextEncoder().encode(SALT_DOMAIN + accountId)));
}

/** Address of a contract created with CREATE by `deployer` at `nonce` (0..127). */
export function createAddress(deployer: string, nonce: number): string {
  if (!Number.isInteger(nonce) || nonce < 0 || nonce > 0x7f) throw new Error('Unsupported nonce');
  // RLP([address, nonce]); nonce 0 is the empty string 0x80, 1..127 are single bytes.
  const rlp = new Uint8Array([0xd6, 0x94, ...bytes(normalizeAddress(deployer)), nonce === 0 ? 0x80 : nonce]);
  return '0x' + hex(keccak_256(rlp)).slice(24);
}

/** The factory creates its forwarder logic in its constructor, i.e. with contract nonce 1. */
export function forwarderImplementation(factory: string): string {
  return createAddress(factory, 1);
}

export function cloneCreationCode(implementation: string): Uint8Array {
  return bytes('3d602d80600a3d3981f3363d3d373d3d3d363d73' + normalizeAddress(implementation).slice(2) + '5af43d82803e903d91602b57fd5bf3');
}

export function create2Address(deployer: string, salt: string, initCode: Uint8Array): string {
  if (!/^0x[0-9a-fA-F]{64}$/.test(salt)) throw new Error('Invalid salt');
  const data = new Uint8Array([0xff, ...bytes(normalizeAddress(deployer)), ...bytes(salt), ...keccak_256(initCode)]);
  return '0x' + hex(keccak_256(data)).slice(24);
}

/** Deposit address of a salt under a factory, in lower case. */
export function depositAddressForSalt(factory: string, salt: string): string {
  return create2Address(factory, salt, cloneCreationCode(forwarderImplementation(factory)));
}

export function depositAddressForAccount(factory: string, accountId: string): string {
  return depositAddressForSalt(factory, depositSalt(accountId));
}
