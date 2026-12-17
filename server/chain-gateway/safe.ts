import { keccak256 } from './keccak';
import { normalizeAddress } from './address';
import { codeMatches, word } from './transaction';

// The Safe payout module v2 (contracts/crypto-gateway/RoyalSafePayoutModule.sol, owner decision of 17.12.2026) as the gateway calls and
// checks it: the payout call, the quote of the limits, the answers of its views and the code check of a deployed module. No library, as in
// transaction.ts; server-tests/chain-gateway/safe-module.test.ts runs every call against the compiled module and a real Safe 1.5.0.
// Identifiers never go on chain: a payout and a player are keccak256 hashes of their ids with a fixed prefix (payoutKey, playerKey).

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const hash = (text: string) => '0x' + hex(keccak256(new TextEncoder().encode(text)));
const selector = (signature: string) => hash(signature).slice(0, 10);

/**
 * Keccak of the module's deployed code with its immutables (safe, usdc, delay) replaced by zero words, as in
 * contracts/crypto-gateway/artifacts.json; server-tests/chain-gateway/transaction.test.ts compares it with a fresh compilation.
 */
export const MODULE_CODE_HASH = '0xaca89dd295ee6dcbfe8bb2190ca7bf5cca903399bf0503406043b710a04a677e';
/** Byte offsets of every immutable of the module's deployed code, as solc reports them (evm.deployedBytecode.immutableReferences). */
export const MODULE_IMMUTABLES = {
  safe: [340, 1177, 1376, 2046, 2186, 2465, 2635, 2781, 3077, 3123, 3307, 3891, 4358, 4704],
  usdc: [544, 1223, 1985, 3156, 3933, 4245, 4405, 4746, 4958],
  delay: [646, 2918],
} as const;

export const MODULE_SELECTORS = {
  pay: selector('pay(bytes32,bytes32,address,uint128,uint64)'),
  quote: selector('quote(bytes32,bytes32)'),
  safe: selector('safe()'), usdc: selector('usdc()'), delay: selector('delay()'), payer: selector('payer()'), paused: selector('paused()'),
  limits: selector('limits()'), pause: selector('pause()'), setPayer: selector('setPayer(address)'), cancel: selector('cancel()'),
  applyPending: selector('applyPending()'),
  schedule: selector('schedule((uint128,uint128,uint128,uint128,uint128,uint16,uint16,uint16,uint16),bool)'),
} as const;
/** The views of the Safe 1.5.0 the check reads. */
export const SAFE_SELECTORS = { isModuleEnabled: selector('isModuleEnabled(address)'), isOwner: selector('isOwner(address)') } as const;

/** The player's key in the module's history: a hash of the account id, never the id itself. */
export const safePlayerKey = (accountId: string) => hash('royal-player/' + accountId);
/** The payout's key in the module (used and the Paid event): a hash of the payout id. */
export const safePayoutKey = (id: string) => hash('royal-payout/' + id);
/** How long a signed pay call stays valid after its round was signed (its deadline); a later block reverts it and the money returns. */
export const SAFE_PAY_WINDOW_SECONDS = 86_400n;

/**
 * pay(id, player, recipient, amount, deadline) of payout `id` of account `accountId` for `raw` USDC units. The deadline is fixed per
 * signing round (safePayDeadline), so a replacement at a higher price carries exactly the same call.
 */
export function safePayCall(id: string, accountId: string, recipient: string, raw: bigint, deadline: bigint): string {
  if (raw <= 0n || raw >= 1n << 128n) throw new Error('Invalid Safe payout amount');
  if (deadline <= 0n || deadline >= 1n << 64n) throw new Error('Invalid Safe payout deadline');
  return MODULE_SELECTORS.pay + safePayoutKey(id).slice(2) + safePlayerKey(accountId).slice(2) + word(recipient) + word(raw) + word(deadline);
}
/** The deadline of a pay call signed in a round that started at `signedAt` (ms). */
export const safePayDeadline = (signedAt: number) => BigInt(Math.floor(signedAt / 1000)) + SAFE_PAY_WINDOW_SECONDS;
/**
 * The pay call of Turnkey's daily probe in Safe mode: every argument zero, which the module refuses (id 0, player 0, deadline 0), so
 * the probe proves the policy allows the call's shape and could never pay anything even if it were mined.
 */
export const SAFE_PROBE_CALL = MODULE_SELECTORS.pay + word(0n).repeat(5);
/**
 * The module's pause() as the payout key sends it when the gateway finds that key used outside the payment service (payouts.ts,
 * safePause): to the module, value 0, exactly these four bytes. Turnkey's policy allows this shape too, and its daily probe signs it.
 */
export const SAFE_PAUSE_CALL = MODULE_SELECTORS.pause;
/** Gas limit of that pause: a pause by the payer writes one storage slot and emits one event; the rest is headroom. */
export const SAFE_PAUSE_GAS = 100_000n;

/** quote(player, inFlight): the limits the module would apply to the player now, and whether the payout in flight is already used. */
export const safeQuoteCall = (accountId: string, inFlight?: string) =>
  MODULE_SELECTORS.quote + safePlayerKey(accountId).slice(2) + (inFlight ? safePayoutKey(inFlight).slice(2) : word(0n));
/** The player key of the owner's card: a quote for no real player, to read what is left for the whole casino. */
export const SAFE_VIEW_PLAYER = hash('royal-player/cabinet');
export const safeViewQuoteCall = () => MODULE_SELECTORS.quote + SAFE_VIEW_PLAYER.slice(2) + word(0n);

export type SafeCapacity = {
  minimum: bigint; maximum: bigint; playerDay: bigint; casinoDay: bigint;
  playerLeft: bigint; casinoLeft: bigint; surplus: bigint; slots: bigint; included: boolean;
};
export type SafeLimits = {
  minimum: bigint; maximum: bigint; playerDay: bigint; casinoDay: bigint; reserve: bigint;
  withdrawals: number; singleBps: number; playerBps: number; casinoBps: number;
};

const words = (result: string, count: number) => {
  if (!new RegExp(`^0x[0-9a-f]{${64 * count}}$`).test(result)) throw new Error('Invalid Safe module answer');
  return result.slice(2).match(/.{64}/g)!.map(w => BigInt('0x' + w));
};

/** The answer of quote(): nine words, checked to be consistent; anything else throws. */
export function readSafeQuote(result: string): SafeCapacity {
  const [minimum, maximum, playerDay, casinoDay, playerLeft, casinoLeft, surplus, slots, included] = words(result, 9);
  if (!minimum || maximum > playerDay || playerDay > casinoDay || playerLeft > playerDay || casinoLeft > casinoDay
    || slots > 65535n || included > 1n) throw new Error('Invalid Safe limits');
  return { minimum, maximum, playerDay, casinoDay, playerLeft, casinoLeft, surplus, slots, included: included === 1n };
}

/** The answer of limits() (or pending()): the nine values, each within its type; anything else throws. */
export function readSafeLimits(result: string): SafeLimits {
  const [minimum, maximum, playerDay, casinoDay, reserve, withdrawals, singleBps, playerBps, casinoBps] = words(result, 9);
  if ([minimum, maximum, playerDay, casinoDay, reserve].some(v => v >= 1n << 128n) || [withdrawals, singleBps, playerBps, casinoBps].some(v => v > 65535n)) {
    throw new Error('Invalid Safe limits');
  }
  return { minimum, maximum, playerDay, casinoDay, reserve, withdrawals: Number(withdrawals), singleBps: Number(singleBps), playerBps: Number(playerBps),
    casinoBps: Number(casinoBps) };
}

/** An address answer (one word with twelve zero bytes first), or null. */
export const addressAnswer = (answer: string) => /^0x0{24}[0-9a-f]{40}$/.test(answer) ? '0x' + answer.slice(26) : null;
/** A bool answer, or null for anything but exactly zero or one. */
export const boolAnswer = (answer: string) => answer === '0x' + word(0n) ? false : answer === '0x' + word(1n) ? true : null;
/** A uint64 answer, or null. */
export const uint64Answer = (answer: string) => /^0x0{48}[0-9a-f]{16}$/.test(answer) ? BigInt(answer) : null;

/** True when `code` is the verified module v2 with exactly this Safe, this token and this delay as its immutables. */
export function moduleMatches(code: string, safe: string, usdc: string, delay: bigint): boolean {
  if (delay <= 0n || delay >= 1n << 64n) return false;
  return codeMatches(code, MODULE_CODE_HASH, [{ word: word(normalizeAddress(safe)), offsets: MODULE_IMMUTABLES.safe },
    { word: word(normalizeAddress(usdc)), offsets: MODULE_IMMUTABLES.usdc }, { word: word(delay), offsets: MODULE_IMMUTABLES.delay }]);
}
