// The owner's Safe transactions of the local Safe demo and its tests: the Safe itself calls the payout module to pause it, schedule,
// cancel or apply limits and name a new payer. Shared by the device page (a browser bundle: no Buffer and no server code) and the tests.
// The payout calls the payer sends are encoded by the payment service only (server/chain-gateway/safe.ts). No wallet access here.
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex } from '@noble/hashes/utils.js';

const hash = (s: string) => bytesToHex(keccak_256(new TextEncoder().encode(s)));
export const selector = (signature: string) => '0x' + hash(signature).slice(0, 8);
export function pad(value: bigint | string) {
  const s = typeof value === 'string' ? value.replace(/^0x/, '') : value.toString(16);
  if (!/^[0-9a-f]{1,64}$/i.test(s)) throw Error('Invalid ABI word');
  return s.toLowerCase().padStart(64, '0');
}
export const LOCAL_CHAIN = 84532n;
export type Limits = [minimum: bigint, maximum: bigint, playerDay: bigint, casinoDay: bigint, reserve: bigint,
  withdrawals: bigint, singleBps: bigint, playerBps: bigint, casinoBps: bigint];
export const SCHEDULE = selector('schedule((uint128,uint128,uint128,uint128,uint128,uint16,uint16,uint16,uint16),bool)');
/** The module calls only the Safe may send (and pause, which the payer may send too). */
export const scheduleCall = (limits: Limits, resume = false) => SCHEDULE + limits.map(pad).join('') + pad(resume ? 1n : 0n);
export const setPayerCall = (payer: string) => selector('setPayer(address)') + pad(payer);
export const PAUSE = selector('pause()'), CANCEL = selector('cancel()'), APPLY = selector('applyPending()');

export const dynamic = (data: string) => pad(BigInt(data.length / 2)) + data.padEnd(Math.ceil(data.length / 64) * 64, '0');
const zero = pad(0n);
/**
 * execTransaction of a Safe calling `to` with `data` (value 0, a plain call, no refund), with a prevalidated signature (v=1) of each of
 * `owners`, sorted as the Safe requires. Such a signature counts only for the owner who sends the enclosing transaction or who approved
 * the Safe transaction's hash before (approveHash); nobody else can use it.
 */
export function safeExecCall(to: string, data: string, owners: string[]) {
  return safeExecWith(to, data, [...owners].map(o => o.toLowerCase()).sort().map(o => pad(o) + zero + '01').join(''));
}
/**
 * execTransaction of a Safe calling `to` with `data` (value 0, a plain call, no refund) with `signatures` as hex, 65 bytes per owner sorted
 * by owner: an ECDSA signature of the Safe transaction hash (r, s, v 27 or 28) can be sent by anyone, a prevalidated one (above) only by
 * its owner.
 */
export function safeExecWith(to: string, data: string, signatures: string) {
  const body = dynamic(data.replace(/^0x/, ''));
  return selector('execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)')
    + pad(to) + zero + pad(320n) + zero.repeat(6) + pad(320n + BigInt(body.length / 2)) + body + dynamic(signatures.replace(/^0x/, ''));
}
/** The Safe enables the module: a Safe transaction to itself, sent by its only owner. */
export const enableCall = (safe: string, module: string, owner: string) => safeExecCall(safe, selector('enableModule(address)') + pad(module), [owner]);
