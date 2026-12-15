// Shared by the local device simulation and the isolated payout worker. No wallet access.
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

const hash = (s: string) => bytesToHex(keccak_256(new TextEncoder().encode(s)));
const digest = (s: string) => bytesToHex(keccak_256(hexToBytes(s)));
export const selector = (signature: string) => '0x' + hash(signature).slice(0, 8);
export function pad(value: bigint | string) {
  const s = typeof value === 'string' ? value.replace(/^0x/, '') : value.toString(16);
  if (!/^[0-9a-f]{1,64}$/i.test(s)) throw Error('Invalid ABI word');
  return s.toLowerCase().padStart(64, '0');
}
export const PAY = selector('pay(bytes32,bytes32,address,uint128,uint64,uint8,bytes32,bytes32)');
export const SCHEDULE = selector('schedule((uint128,uint128,uint128,uint128,uint128,uint16,uint16,uint16,uint16),bool)');
export const LOCAL_CHAIN = 84532n;
export type Limits = [minimum: bigint, maximum: bigint, playerDay: bigint, casinoDay: bigint, reserve: bigint,
  withdrawals: bigint, singleBps: bigint, playerBps: bigint, casinoBps: bigint];
const playerKey = (accountId: string) => hash('royal-local-player/' + accountId);
const payoutKey = (id: string) => hash('royal-local-payout/' + id);
export const quoteCall = (accountId: string, inFlight?: string) =>
  selector('quote(bytes32,bytes32)') + playerKey(accountId) + (inFlight ? payoutKey(inFlight) : pad(0n));
export function readQuote(result: string) {
  if (!/^0x[0-9a-f]{576}$/i.test(result)) throw Error('Invalid Safe capacity');
  const [minimum, maximum, playerDay, casinoDay, playerLeft, casinoLeft, surplus, slots, included] =
    result.slice(2).match(/.{64}/g)!.map(word => BigInt('0x' + word));
  if (!minimum || maximum > playerDay || playerDay > casinoDay || playerLeft > playerDay || casinoLeft > casinoDay
    || slots > 65535n || included > 1n) throw Error('Invalid Safe limits');
  return { minimum, maximum, playerDay, casinoDay, playerLeft, casinoLeft, surplus, slots, included: included === 1n };
}
export type Withdrawal = { id: string; player: string; recipient: string; amount: bigint };
export type Permission = { deadline: bigint; v: bigint; r: bigint; s: bigint };
export const withdrawal = (id: string, accountId: string, recipient: string, amount: bigint): Withdrawal =>
  ({ id: payoutKey(id), player: playerKey(accountId), recipient, amount });
export const paymentWords = (w: Withdrawal) => pad(w.id) + pad(w.player) + pad(w.recipient) + pad(w.amount);
export const payCall = (w: Withdrawal, p: Permission) => PAY + paymentWords(w) + pad(p.deadline) + pad(p.v) + pad(p.r) + pad(p.s);

// Independent encoding of the module's EIP-712 message. Never sign a digest supplied by the relay.
export function ownerDigest(module: string, w: Withdrawal, deadline: bigint, epoch: bigint) {
  const domain = digest(hash('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)')
    + hash('Royal Test Safe') + hash('1') + pad(LOCAL_CHAIN) + pad(module));
  const type = hash('Withdrawal(bytes32 id,bytes32 player,address recipient,uint128 amount,uint64 deadline,uint64 epoch)');
  const payment = digest(type + paymentWords(w) + pad(deadline) + pad(epoch));
  return keccak_256(hexToBytes('1901' + domain + payment));
}

export const dynamic = (data: string) => pad(BigInt(data.length / 2)) + data.padEnd(Math.ceil(data.length / 64) * 64, '0');
const zero = pad(0n);
// A Safe transaction with the owner's prevalidated signature. The enclosing transaction
// must be signed by this owner. An arbitrary caller cannot use this signature.
export function enableCall(safe: string, module: string, owner: string) {
  const data = dynamic(selector('enableModule(address)').slice(2) + pad(module));
  return selector('execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)')
    + pad(safe) + zero + pad(320n) + zero.repeat(6) + pad(320n + BigInt(data.length / 2)) + data
    + dynamic(pad(owner) + zero + '01');
}
