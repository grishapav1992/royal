import type { ChainPayoutSafeCause } from '../../src/shared/chainGatewayAdmin';
import { keccak256 } from './keccak';
import { normalizeAddress } from './address';
import { rlpDecode, type RlpDecoded } from './rlp';
import { codeMatches, word } from './transaction';

// The Safe payout module v4 (contracts/crypto-gateway/RoyalSafePayoutModule.sol, owner decisions of 17.12, 25.12 and 28.12.2026) as the gateway calls
// and checks it: the payout call, the quote of the limits, the answers of its views and the code check of a deployed module. No library, as in
// transaction.ts; server-tests/chain-gateway/safe-module.test.ts runs every call against the compiled module and a real Safe 1.5.0.
// Identifiers never go on chain: a payout and a player are keccak256 hashes of their ids with a fixed prefix (payoutKey, playerKey).

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const hash = (text: string) => '0x' + hex(keccak256(new TextEncoder().encode(text)));
const selector = (signature: string) => hash(signature).slice(0, 10);

/**
 * Keccak of the module's deployed code with its immutables (safe, token, delay) replaced by zero words, as in
 * contracts/crypto-gateway/artifacts.json; server-tests/chain-gateway/transaction.test.ts compares it with a fresh compilation.
 */
export const MODULE_CODE_HASH = '0xff7d290c8e6faf38ff1f61b5503a6fb20be6fe1dfcf8f5f13051951d5f0d6a5c';
/** Byte offsets of every immutable of the module's deployed code, as solc reports them (evm.deployedBytecode.immutableReferences). */
export const MODULE_IMMUTABLES = {
  safe: [340, 1177, 1376, 2046, 2186, 2465, 2635, 2781, 3077, 3123, 3307, 3905, 4372, 4726],
  token: [1100, 1223, 1985, 3156, 3947, 4259, 4419, 4768, 4980],
  delay: [607, 2918],
} as const;
/**
 * Version 3 of the module (25.12 to 28.12.2026): the same calls, but the shares of its limits are taken of the balance left after the payouts of
 * the day, so many small ones reached a limit before one large one did. The test networks run on it. Accepted on test chain ids only.
 */
export const MODULE_V3 = {
  hash: '0x7c7418bb0ef39727982bcdb307b908d9c207c19bd82dfb35dd57f439c9e416f6',
  immutables: {
    safe: [340, 1177, 1376, 2046, 2186, 2465, 2635, 2781, 3077, 3123, 3307, 3891, 4358, 4712],
    token: [1100, 1223, 1985, 3156, 3933, 4245, 4405, 4754, 4966],
    delay: [607, 2918],
  },
} as const;
/**
 * Version 2 of the module: USDC only, and its view of the token is usdc(). Two builds of it stand on Base Sepolia (17.12 and 21.12.2026, the
 * same instructions with other metadata of the compiler), and the owner's test runs on one of them. Accepted on test chain ids only.
 */
export const MODULE_V2 = {
  hashes: ['0xb96f6ee1bd75c1ec71c3e37decb4ea2805f1c13838a80d4685dd7ad61183f1bb', '0xaca89dd295ee6dcbfe8bb2190ca7bf5cca903399bf0503406043b710a04a677e'],
  immutables: {
    safe: [340, 1177, 1376, 2046, 2186, 2465, 2635, 2781, 3077, 3123, 3307, 3891, 4358, 4704],
    token: [544, 1223, 1985, 3156, 3933, 4245, 4405, 4746, 4958],
    delay: [646, 2918],
  },
  token: selector('usdc()'),
} as const;

export const MODULE_SELECTORS = {
  pay: selector('pay(bytes32,bytes32,address,uint128,uint64)'),
  quote: selector('quote(bytes32,bytes32)'),
  safe: selector('safe()'), token: selector('token()'), delay: selector('delay()'), payer: selector('payer()'), paused: selector('paused()'),
  limits: selector('limits()'), pause: selector('pause()'), setPayer: selector('setPayer(address)'), cancel: selector('cancel()'),
  applyPending: selector('applyPending()'),
  schedule: selector('schedule((uint128,uint128,uint128,uint128,uint128,uint16,uint16,uint16,uint16),bool)'),
} as const;
/** The views of the Safe 1.5.0 the check reads. */
export const SAFE_SELECTORS = { isModuleEnabled: selector('isModuleEnabled(address)'), isOwner: selector('isOwner(address)'),
  getOwners: selector('getOwners()') } as const;

/** The player's key in the module's history: a hash of the account id, never the id itself. */
export const safePlayerKey = (accountId: string) => hash('royal-player/' + accountId);
/** The payout's key in the module (used and the Paid event): a hash of the payout id. */
export const safePayoutKey = (id: string) => hash('royal-payout/' + id);
/** How long a signed pay call stays valid after its round was signed (its deadline); a later block reverts it and the money returns. */
export const SAFE_PAY_WINDOW_SECONDS = 86_400n;

/**
 * pay(id, player, recipient, amount, deadline) of payout `id` of account `accountId` for `raw` units of the module's token. The deadline is fixed per
 * signing round (safePayDeadline), so a replacement at a higher price carries exactly the same call.
 */
export function safePayCall(id: string, accountId: string, recipient: string, raw: bigint, deadline: bigint): string {
  if (raw <= 0n || raw >= 1n << 128n) throw new Error('Invalid Safe payout amount');
  if (deadline <= 0n || deadline >= 1n << 64n) throw new Error('Invalid Safe payout deadline');
  return MODULE_SELECTORS.pay + safePayoutKey(id).slice(2) + safePlayerKey(accountId).slice(2) + word(recipient) + word(raw) + word(deadline);
}
/** The deadline of a pay call signed in a round that started at `signedAt` (ms). */
export const safePayDeadline = (signedAt: number) => BigInt(Math.floor(signedAt / 1000)) + SAFE_PAY_WINDOW_SECONDS;
/** The deadline (seconds) of the pay call in a raw signed EIP-1559 transaction of ours, or null for a transaction that is not one. */
export function safePayExpiry(raw: string): bigint | null {
  if (!raw.startsWith('0x02')) return null;
  let fields: RlpDecoded;
  try { fields = rlpDecode(Uint8Array.from(Buffer.from(raw.slice(4), 'hex'))); } catch { return null; }
  const data = Array.isArray(fields) ? fields[7] : undefined;
  if (!(data instanceof Uint8Array) || data.length !== 164 || '0x' + hex(data.subarray(0, 4)) !== MODULE_SELECTORS.pay) return null;
  return BigInt('0x' + hex(data.subarray(132)));
}
/**
 * The pay call of the signer's probe in Safe mode: every argument zero, which the module refuses (id 0, player 0, deadline 0), so
 * the probe proves the policy allows the call's shape and could never pay anything even if it were mined.
 */
export const SAFE_PROBE_CALL = MODULE_SELECTORS.pay + word(0n).repeat(5);
/**
 * The module's pause() as the payout key sends it when the gateway finds that key used outside the payment service (payouts.ts,
 * safePause): to the module, value 0, exactly these four bytes. Turnkey's policy allows this shape too, and its probe signs it.
 */
export const SAFE_PAUSE_CALL = MODULE_SELECTORS.pause;
/**
 * Gas limit of that pause: a pause by the payer writes one storage slot and emits one event. 48 489 gas on Optimism Sepolia and 130 835 on Ethereum
 * Sepolia on 27.12.2026, where a new slot costs more (dearState); the rest is headroom, and only the gas used is paid for.
 */
export const SAFE_PAUSE_GAS = 250_000n;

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

// The module counts in the units of its token, the ledger in six decimals of USD: the same number for a coin of six decimals, 10^12 times
// apart for the USDT of BNB Chain. What a payout may take is rounded down and what it must reach or leave is rounded up, so a rounded
// number never promises more than the module allows.
export const ledgerDown = (raw: bigint, decimals: number) => decimals >= 6 ? raw / 10n ** BigInt(decimals - 6) : raw * 10n ** BigInt(6 - decimals);
const ledgerUp = (raw: bigint, decimals: number) => decimals > 6 ? ledgerDown(raw + 10n ** BigInt(decimals - 6) - 1n, decimals) : ledgerDown(raw, decimals);
/** A ledger amount in the units of a token of so many decimals: 1:1, scaled (6 or 18). */
export const tokenUnits = (units: bigint, decimals: number) => decimals >= 6 ? units * 10n ** BigInt(decimals - 6) : units / 10n ** BigInt(6 - decimals);

/** The answer of quote() for a token of `decimals`, in ledger units: nine words, checked to be consistent; anything else throws. */
export function readSafeQuote(result: string, decimals: number): SafeCapacity {
  const [minimum, maximum, playerDay, casinoDay, playerLeft, casinoLeft, surplus, slots, included] = words(result, 9);
  if (!minimum || maximum > playerDay || playerDay > casinoDay || playerLeft > playerDay || casinoLeft > casinoDay
    || slots > 65535n || included > 1n) throw new Error('Invalid Safe limits');
  const down = (raw: bigint) => ledgerDown(raw, decimals);
  return { minimum: ledgerUp(minimum, decimals), maximum: down(maximum), playerDay: down(playerDay), casinoDay: down(casinoDay), playerLeft: down(playerLeft),
    casinoLeft: down(casinoLeft), surplus: down(surplus), slots, included: included === 1n };
}

/** The answer of limits() (or pending()) in the token's own units: the nine values, each within its type; anything else throws. */
export function readRawSafeLimits(result: string): SafeLimits {
  const [minimum, maximum, playerDay, casinoDay, reserve, withdrawals, singleBps, playerBps, casinoBps] = words(result, 9);
  if ([minimum, maximum, playerDay, casinoDay, reserve].some(v => v >= 1n << 128n) || [withdrawals, singleBps, playerBps, casinoBps].some(v => v > 65535n)) {
    throw new Error('Invalid Safe limits');
  }
  return { minimum, maximum, playerDay, casinoDay, reserve, withdrawals: Number(withdrawals), singleBps: Number(singleBps), playerBps: Number(playerBps),
    casinoBps: Number(casinoBps) };
}
/** The same for a token of `decimals`, in ledger units. */
export function readSafeLimits(result: string, decimals: number): SafeLimits {
  const raw = readRawSafeLimits(result);
  return { ...raw, minimum: ledgerUp(raw.minimum, decimals), maximum: ledgerDown(raw.maximum, decimals), playerDay: ledgerDown(raw.playerDay, decimals),
    casinoDay: ledgerDown(raw.casinoDay, decimals), reserve: ledgerUp(raw.reserve, decimals) };
}

/** An address answer (one word with twelve zero bytes first), or null. */
export const addressAnswer = (answer: string) => /^0x0{24}[0-9a-f]{40}$/.test(answer) ? '0x' + answer.slice(26) : null;
/** A bool answer, or null for anything but exactly zero or one. */
export const boolAnswer = (answer: string) => answer === '0x' + word(0n) ? false : answer === '0x' + word(1n) ? true : null;
/** A uint64 answer, or null. */
export const uint64Answer = (answer: string) => /^0x0{48}[0-9a-f]{16}$/.test(answer) ? BigInt(answer) : null;

/** The owners from an answer of getOwners(): an offset of one word, the count, then one address a word. Null for anything else. */
export function readSafeOwners(answer: string): string[] | null {
  const text = answer.toLowerCase();
  if (!/^0x(?:[0-9a-f]{64})+$/.test(text)) return null;
  const words = text.slice(2).match(/.{64}/g)!;
  if (words.length < 3 || BigInt('0x' + words[0]) !== 32n || BigInt('0x' + words[1]) !== BigInt(words.length - 2)) return null;
  const list = words.slice(2);
  return list.every(w => /^0{24}/.test(w)) ? list.map(w => '0x' + w.slice(24)) : null;
}
/** The contract an account is delegated to by EIP-7702 (its code is 0xef0100 and that address), or null for any other code. */
export const delegationTarget = (code: string) => /^0xef0100[0-9a-f]{40}$/i.test(code) ? '0x' + code.slice(8).toLowerCase() : null;
/**
 * The owners of the Safe that are no plain key, with the contract an EIP-7702 delegation points to (null: the owner is a contract itself).
 * A phone wallet may connect such code by itself (MetaMask does for a transaction whose fee it pays): whoever that code lets act for the
 * owner then disposes of all the money of the Safe, beyond the limits of the module. Null when the Safe answers no list of owners.
 */
export async function safeOwnersWithCode(read: SafeCheckReader, safe: string): Promise<{ owner: string; delegate: string | null }[] | null> {
  const owners = readSafeOwners(await read.call(safe, SAFE_SELECTORS.getOwners));
  if (!owners) return null;
  const found: { owner: string; delegate: string | null }[] = [];
  for (const owner of owners) {
    const code = (await read.code(owner)).toLowerCase();
    if (code !== '0x') found.push({ owner, delegate: delegationTarget(code) });
  }
  return found;
}

/**
 * True when `code` is the verified module v4 with exactly this Safe, this token and this delay as its immutables. test: a test chain id, where
 * versions 2 and 3 are accepted too.
 */
export function moduleMatches(code: string, safe: string, token: string, delay: bigint, test: boolean): boolean {
  if (delay <= 0n || delay >= 1n << 64n) return false;
  const matches = (hash: string, at: { safe: readonly number[]; token: readonly number[]; delay: readonly number[] }) => codeMatches(code, hash, [
    { word: word(normalizeAddress(safe)), offsets: at.safe }, { word: word(normalizeAddress(token)), offsets: at.token }, { word: word(delay), offsets: at.delay }]);
  return matches(MODULE_CODE_HASH, MODULE_IMMUTABLES)
    || (test && (matches(MODULE_V3.hash, MODULE_V3.immutables) || MODULE_V2.hashes.some(hash => matches(hash, MODULE_V2.immutables))));
}

/**
 * The chain reads of the Safe check: the code at an address and a view call, each one answer both providers gave alike. A view that
 * reverts answers '0x'; a provider error or a disagreement throws (an outage, never a cause).
 */
export interface SafeCheckReader { code(address: string): Promise<string>; call(to: string, data: string): Promise<string> }
/**
 * What the check compares: the module and its delay of the settings, the Safe (payout.treasury), the payout token with its decimals, the
 * payout key and the casino's day of the settings (payout.casinoDailyUnits, ledger units). test: the network is a test chain id.
 */
export interface SafeCheckTarget { module: string; safe: string; token: { contract: string; decimals: number } | undefined; delay: number | bigint; sender: string;
  casinoDay: bigint; test: boolean }

/**
 * What does not fit, as payouts.ts (checkSafe) and the test network setup (scripts/crypto-gateway/safe-setup.ts) read it. `full` also reads
 * what never changes once deployed: the module's code against the v4 artifact with this Safe, this token and its delay as immutables, its
 * safe() and token(), its delay against the settings, and code at the Safe. Then, always: the Safe has enabled the module, the module's
 * payer is the sending account, that account is no owner of the Safe, the module lets out no more a day than the settings say (a thief
 * with the payout key is stopped by the module alone, so a looser limit there is an owner's mistake), the module is not paused.
 */
export async function safeCheckCause(read: SafeCheckReader, target: SafeCheckTarget, full: boolean): Promise<ChainPayoutSafeCause | null> {
  const { module, safe, token, sender } = target;
  if (full) {
    const code = await read.code(module);
    if (code === '0x') return 'code';
    const at = addressAnswer(await read.call(module, MODULE_SELECTORS.safe));
    let coin = addressAnswer(await read.call(module, MODULE_SELECTORS.token));
    if (coin === null && target.test) coin = addressAnswer(await read.call(module, MODULE_V2.token));
    const delay = uint64Answer(await read.call(module, MODULE_SELECTORS.delay));
    if (at === null || coin === null || delay === null) return 'code';
    if (at !== safe) return 'safe';
    if (coin !== token?.contract) return 'token';
    if (!moduleMatches(code, safe, coin, delay, target.test)) return 'code';
    // The owner's delay of limit changes and resumes, as deployed (payout.safe.delay).
    if (delay !== BigInt(target.delay)) return 'delay';
    if (await read.code(safe) === '0x') return 'safe-code';
  }
  const enabled = boolAnswer(await read.call(safe, SAFE_SELECTORS.isModuleEnabled + word(module)));
  if (enabled === null) return 'safe-code';
  if (!enabled) return 'module';
  const payer = addressAnswer(await read.call(module, MODULE_SELECTORS.payer));
  if (payer === null) return 'code';
  if (payer !== sender) return 'payer';
  const owner = boolAnswer(await read.call(safe, SAFE_SELECTORS.isOwner + word(sender)));
  if (owner === null) return 'safe-code';
  if (owner) return 'owner';
  let limits: SafeLimits;
  // Read with a provider's error thrown as an outage; an answer that is no limits is another contract.
  const answer = await read.call(module, MODULE_SELECTORS.limits);
  try { limits = readRawSafeLimits(answer); } catch { return 'code'; }
  // In the token's own units: a day of the module above the settings by less than a ledger unit is above them too.
  if (!token || limits.casinoDay > tokenUnits(target.casinoDay, token.decimals)) return 'limits';
  const paused = boolAnswer(await read.call(module, MODULE_SELECTORS.paused));
  if (paused === null) return 'code';
  return paused ? 'paused' : null;
}
