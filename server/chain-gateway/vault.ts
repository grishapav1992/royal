import type { ChainPayoutSafeCause } from '../../src/shared/chainGatewayAdmin';
import { keccak256 } from './keccak';
import { addressAnswer, boolAnswer, MODULE_SELECTORS, readRawSafeLimits, SAFE_SELECTORS, safePayoutKey, safePlayerKey, tokenUnits, uint64Answer,
  type SafeCheckReader, type SafeCheckTarget, type SafeLimits } from './safe';
import { readTronSigned } from './tron';
import { tronVaultMatches } from './tron-code';
import { word } from './transaction';

// The casino wallet of TRON (contracts/crypto-gateway/RoyalTronVault.sol) as the gateway calls and checks it. It is the Safe and its payout module
// in one contract, so its views, its limits and the quote are read by the code of safe.ts; here is what it has of its own: a payment names the
// next number of the vault, and a payment it refuses is answered with false instead of failing, because a failed call would not use its number up.

const selector = (signature: string) => '0x' + Buffer.from(keccak256(new TextEncoder().encode(signature))).toString('hex').slice(0, 8);
export const VAULT_PAY_SELECTOR = selector('pay(uint64,bytes32,bytes32,address,uint128,uint64)');

/** pay(number, id, player, recipient, amount, deadline): the same payment as safePayCall, by the vault's next number. */
export function vaultPayCall(number: bigint, id: string, accountId: string, recipient: string, raw: bigint, deadline: bigint): string {
  if (raw <= 0n || raw >= 1n << 128n) throw new Error('Invalid vault payout amount');
  if (number < 0n || number >= 1n << 64n || deadline <= 0n || deadline >= 1n << 64n) throw new Error('Invalid vault payout number or deadline');
  return VAULT_PAY_SELECTOR + word(number) + safePayoutKey(id).slice(2) + safePlayerKey(accountId).slice(2) + word(recipient) + word(raw) + word(deadline);
}
/** The pay call of the signer's probe: every argument zero, which the vault refuses. */
export const VAULT_PROBE_CALL = VAULT_PAY_SELECTOR + word(0n).repeat(6);
/** What pay() answers when it paid. */
export const VAULT_PAID = '0x' + word(1n);

/** When a signed TRON transaction ends (ms): a block after one of this time or later never takes it. Null for bytes that are none of ours. */
export const tronEnd = (signed: string): bigint | null => readTronSigned(signed)?.call.expiration ?? null;
/** The contract a signed TRON transaction calls, or undefined. */
export const tronTarget = (signed: string): string | undefined => readTronSigned(signed)?.call.to;

/**
 * What does not fit, as safeCheckCause says it of a Safe and its module: `full` reads the code of the vault with its coin and its delay; always
 * read are its payer, that the payer is no owner, its limits against the settings and the pause.
 */
export async function vaultCheckCause(read: SafeCheckReader, target: SafeCheckTarget, full: boolean): Promise<ChainPayoutSafeCause | null> {
  const { module: vault, token, sender } = target;
  if (full) {
    const code = await read.code(vault);
    if (code === '0x') return 'code';
    const coin = addressAnswer(await read.call(vault, MODULE_SELECTORS.token)), delay = uint64Answer(await read.call(vault, MODULE_SELECTORS.delay));
    if (coin === null || delay === null) return 'code';
    if (coin !== token?.contract) return 'token';
    if (delay > BigInt(Number.MAX_SAFE_INTEGER) || !tronVaultMatches(code, coin, Number(delay), target.test)) return 'code';
    if (delay !== BigInt(target.delay)) return 'delay';
  }
  const payer = addressAnswer(await read.call(vault, MODULE_SELECTORS.payer));
  if (payer === null) return 'code';
  if (payer !== sender) return 'payer';
  const owner = boolAnswer(await read.call(vault, SAFE_SELECTORS.isOwner + word(sender)));
  if (owner === null) return 'code';
  if (owner) return 'owner';
  let limits: SafeLimits;
  const answer = await read.call(vault, MODULE_SELECTORS.limits);
  try { limits = readRawSafeLimits(answer); } catch { return 'code'; }
  if (!token || limits.casinoDay > tokenUnits(target.casinoDay, token.decimals)) return 'limits';
  const paused = boolAnswer(await read.call(vault, MODULE_SELECTORS.paused));
  if (paused === null) return 'code';
  return paused ? 'paused' : null;
}
