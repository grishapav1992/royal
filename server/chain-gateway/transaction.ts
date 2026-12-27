import { keccak256 } from './keccak';
import { rlpEncode, type RlpItem } from './rlp';
import { forwarderImplementation, normalizeAddress } from './address';
import type { ChainNetwork } from './config';
import { isTronNetwork } from '../../src/shared/chainTron';
import { SUN, isTronChain, isTronSigned, tronDigest, tronRawData, tronSigned, tronTransactionId, type TronCall, type TronReference } from './tron';

// The one transaction the sweeper signs: factory.sweep(salts, token) with value 0, as EIP-1559 (type 2), EIP-155 (legacy) or a TRON call (41).
// Calldata, signing digest, raw bytes and hash are built here without any library;
// server-tests/chain-gateway/transaction.test.ts checks them with @ethereumjs/rlp, @noble/hashes and @ethereumjs/util ecrecover.

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
// Buffer.from(text, 'hex') stops silently at the first bad digit, so every hex input is checked first.
const bytes = (value: string) => {
  if (!/^(0x)?([0-9a-fA-F]{2})*$/.test(value)) throw new Error('Invalid hex data');
  return Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
};
const hash = (text: string) => '0x' + hex(keccak256(new TextEncoder().encode(text)));

export const SWEEP_SELECTOR = hash('sweep(bytes32[],address)').slice(0, 10);
export const TRANSFER_SELECTOR = hash('transfer(address,uint256)').slice(0, 10);
export const BALANCE_OF_SELECTOR = hash('balanceOf(address)').slice(0, 10);
/** OP Stack GasPriceOracle: the highest L1 data fee of an unsigned transaction of the given size. */
export const L1_FEE_SELECTOR = hash('getL1FeeUpperBound(uint256)').slice(0, 10);
/** RoyalDepositFactory.sweeper(): the gas payer the factory accepts sweeps from, besides the treasury. */
export const SWEEPER_SELECTOR = hash('sweeper()').slice(0, 10);
/** RoyalDepositFactory.setSweeper(address): only the treasury may call it. */
export const SET_SWEEPER_SELECTOR = hash('setSweeper(address)').slice(0, 10);
export const SWEPT_TOPIC = hash('Swept(bytes32,address,address,uint256)');
export const DEPLOYED_TOPIC = hash('DepositAddressDeployed(bytes32,address)');
export const GAS_PRICE_ORACLE = '0x420000000000000000000000000000000000000f';
/**
 * Keccak of the deployed code of RoyalDepositFactory and RoyalDepositForwarder with their immutables
 * (forwarder logic address, treasury, the factory in the forwarder) replaced by zero words, as in contracts/crypto-gateway/artifacts.json.
 * The payment bundle accepts only server|src|scripts sources, so the artifacts are not imported; the test compares them.
 */
export const FACTORY_CODE_HASH = '0x385f22109b79cd1cf6e095867ac3aaef0e5ead70193c8a54a6ce42cb44a40f1e';
export const FORWARDER_CODE_HASH = '0x0a1797688df92f87bacf077d017da94466fcf6facbef7f73182bb8dba97b9252';
/**
 * Byte offsets of every immutable in that deployed code, as solc reports them (evm.deployedBytecode.immutableReferences);
 * server-tests/chain-gateway/transaction.test.ts compiles the contracts again and compares.
 */
export const FACTORY_IMMUTABLES = { implementation: [259, 1204, 1332, 1849, 1994, 2305], treasury: [298, 409, 753, 1105, 1450, 1779] } as const;
export const FORWARDER_IMMUTABLES = { treasury: [143, 384, 767], factory: [238, 284, 685] } as const;
/**
 * The factory as built before 17.12.2026 (commit 77596730, deployed on Base Sepolia): anyone could call its sweep and it has no
 * sweeper(). No new sweep or payout is signed for it (a sweep or payout signed before is still followed to its end); it is recognised
 * to tell the owner that this factory must be replaced (server-tests/chain-gateway/legacy-factory.json holds its bytecode).
 */
export const LEGACY_FACTORY_CODE_HASH = '0xbab91e5ef44867d02f58f45fcbca09e9e708b965b11533961ade3078109e6a5b';
export const LEGACY_FACTORY_IMMUTABLES = { implementation: [162, 1153], treasury: [201] } as const;
/** Gas ceiling of one sweep transaction, below the 16 777 216 transaction cap of EIP-7825. */
export const MAX_TX_GAS = 15_000_000n;

/** A 32-byte ABI word, 64 hex digits without 0x: an address padded on the left or an unsigned integer. */
export function word(value: string | bigint): string {
  if (typeof value === 'string') return normalizeAddress(value).slice(2).padStart(64, '0');
  if (value < 0n || value >= 1n << 256n) throw new Error('Invalid uint256');
  return value.toString(16).padStart(64, '0');
}

const SALT = /^0x[0-9a-fA-F]{64}$/;

/** factory.sweep(bytes32[] salts, address token): head (offset 0x40, token), then the array (length, salts). */
export function sweepCalldata(salts: string[], token: string): string {
  if (!salts.every(salt => SALT.test(salt))) throw new Error('Invalid salt');
  return SWEEP_SELECTOR + word(0x40n) + word(token) + word(BigInt(salts.length)) + salts.map(salt => salt.slice(2).toLowerCase()).join('');
}

// TRON counts no transactions of an account, so the contracts there count for the key: every call names the next number (sequence()) and uses it
// up. That number is the nonce of the transaction fields; buildSweepTransaction and buildCancelTransaction put it into the call.
export const TRON_SWEEP_SELECTOR = hash('sweep(uint64,bytes32[],address)').slice(0, 10);
export const TRON_FORWARD_SELECTOR = hash('forward(bytes32[],address)').slice(0, 10);
export const TRON_SKIP_SELECTOR = hash('skip(uint64)').slice(0, 10);
export const TRON_SEQUENCE_SELECTOR = hash('sequence()').slice(0, 10);
/** The vault took the number of a payment and paid nothing; with a zero id the number was skipped by our cancel. */
export const TRON_PAY_REFUSED_TOPIC = hash('Refused(bytes32,uint64)');
/** The factory took the number of a sweep and moved nothing. */
export const TRON_SWEEP_REFUSED_TOPIC = hash('Refused(uint64)');
const saltWords = (salts: string[]) => {
  if (!salts.every(salt => SALT.test(salt))) throw new Error('Invalid salt');
  return word(BigInt(salts.length)) + salts.map(salt => salt.slice(2).toLowerCase()).join('');
};
/** RoyalTronDepositFactory.sweep(uint64 number, bytes32[] salts, address token). */
export const tronSweepCall = (number: bigint, salts: string[], token: string) => TRON_SWEEP_SELECTOR + word(number) + word(0x60n) + word(token) + saltWords(salts);
/** The same work without a number, which only the treasury may order and which reverts when an address refuses: what a sweep is estimated by. */
export const tronForwardCall = (salts: string[], token: string) => TRON_FORWARD_SELECTOR + word(0x40n) + word(token) + saltWords(salts);
/** RoyalTronVault.skip(uint64 number): uses a number up without paying. */
export const tronSkipCall = (number: bigint) => TRON_SKIP_SELECTOR + word(number);

export const transferCall = (to: string, amount: bigint) => TRANSFER_SELECTOR + word(to) + word(amount);
export const balanceOfCall = (owner: string) => BALANCE_OF_SELECTOR + word(owner);
export const l1FeeCall = (size: number | bigint) => L1_FEE_SELECTOR + word(BigInt(size));

/** What only a TRON transaction names: the account that signs it, the block it refers to and the time it ends at. */
export type TronPart = { owner: string } & TronReference;
/**
 * type 2: tip is maxPriorityFeePerGas, maxFee is maxFeePerGas. type 0 (legacy): tip = maxFee = gasPrice. Value is always 0.
 * type 41 (TRON): tip = maxFee = the price of a unit of energy (in SUN), gasLimit the energy; together they are its fee_limit. nonce is the
 * number the call itself names; the transaction has none.
 */
export interface SweepTxFields { type: 0 | 2 | 41; chainId: bigint; nonce: bigint; tip: bigint; maxFee: bigint; gasLimit: bigint; to: string; data: string; tron?: TronPart }
export interface SweepSignature { yParity: 0 | 1; r: bigint; s: bigint }

// Field lists before the signature: [chainId, nonce, tip, maxFee, gasLimit, to, value, data, accessList] for type 2,
// [nonce, gasPrice, gasLimit, to, value, data] for legacy.
const typedFields = (f: SweepTxFields): RlpItem[] => [f.chainId, f.nonce, f.tip, f.maxFee, f.gasLimit, bytes(normalizeAddress(f.to)), 0n, bytes(f.data), []];
const legacyFields = (f: SweepTxFields): RlpItem[] => [f.nonce, f.maxFee, f.gasLimit, bytes(normalizeAddress(f.to)), 0n, bytes(f.data)];
const typed = (payload: Uint8Array) => { const out = new Uint8Array(payload.length + 1); out[0] = 2; out.set(payload, 1); return out; };

/** A TRON transaction refers to a block of its network, so the chain id is only checked to be one of TRON. */
function tronCall(f: SweepTxFields): TronCall {
  if (!f.tron || !isTronChain(f.chainId) || f.tip !== f.maxFee || f.maxFee % SUN) throw new Error('Invalid TRON transaction');
  const { owner, refBytes, refHash, expiration, timestamp } = f.tron;
  return { owner, refBytes, refHash, expiration, timestamp, to: f.to, data: f.data, feeLimit: f.gasLimit * f.maxFee / SUN };
}

/** The bytes whose Keccak is signed: 0x02 || rlp(fields) for type 2, rlp(fields, chainId, 0, 0) for EIP-155. On TRON the raw data, whose SHA-256 is signed. */
export function unsignedTransaction(f: SweepTxFields): Uint8Array {
  if (f.type === 41) return tronRawData(tronCall(f));
  return f.type === 2 ? typed(rlpEncode(typedFields(f))) : rlpEncode([...legacyFields(f), f.chainId, 0n, 0n]);
}

export const signingDigest = (f: SweepTxFields) => f.type === 41 ? tronDigest(tronCall(f)) : keccak256(unsignedTransaction(f));

/** The signed transaction as sent to eth_sendRawTransaction (wallet/broadcasthex on TRON); r and s are integers, so leading zero bytes are dropped. */
export function signedRaw(f: SweepTxFields, signature: SweepSignature): string {
  if (f.type === 41) return tronSigned(tronCall(f), signature);
  const { yParity, r, s } = signature;
  if ((yParity !== 0 && yParity !== 1) || r <= 0n || s <= 0n) throw new Error('Invalid signature');
  const raw = f.type === 2
    ? typed(rlpEncode([...typedFields(f), BigInt(yParity), r, s]))
    : rlpEncode([...legacyFields(f), BigInt(yParity) + 35n + 2n * f.chainId, r, s]);
  return '0x' + hex(raw);
}

/** Transaction hash: Keccak of the signed bytes (on TRON SHA-256 of the raw data), computed locally and kept before the first send. */
export const transactionHash = (raw: string) => isTronSigned(raw) ? tronTransactionId(raw) : '0x' + hex(keccak256(bytes(raw)));

/**
 * True when `code` is the deployed code whose zeroed form hashes to `expected`, with exactly the given 32-byte word at every offset
 * of each immutable. The factory takes word(forwarder logic) and word(treasury), the forwarder logic word(treasury) and word(factory):
 * so the code is ours, the treasury is the configured one, the logic is the one player addresses are derived from and it obeys only this
 * factory. Code whose immutables are zero or another address, or that carries the words elsewhere, does not match.
 */
export function codeMatches(code: string, expected: string, immutables: { word: string; offsets: readonly number[] }[]): boolean {
  const source = bytes(code), zeroed = Uint8Array.from(source);
  for (const { word: value, offsets } of immutables) {
    const target = bytes(value);
    if (target.length !== 32 || !offsets.length) throw new Error('Invalid code word');
    for (const offset of offsets) {
      if (!Number.isInteger(offset) || offset < 0 || offset + 32 > source.length) return false;
      for (let j = 0; j < 32; j++) if (source[offset + j] !== target[j]) return false;
      zeroed.fill(0, offset, offset + 32);
    }
  }
  return '0x' + hex(keccak256(zeroed)) === expected;
}

/**
 * Which build the code at `factory` is: 'current' when it is the verified build with this treasury and with its forwarder logic at
 * contract nonce 1 (the logic player addresses are derived from), 'legacy' when it is the build before 17.12.2026 with the same (refused,
 * named only so the owner hears what to replace), null otherwise.
 */
export function factoryBuild(code: string, factory: string, treasury: string): 'current' | 'legacy' | null {
  const logic = word(forwarderImplementation(factory)), casino = word(treasury);
  if (codeMatches(code, FACTORY_CODE_HASH, [{ word: logic, offsets: FACTORY_IMMUTABLES.implementation }, { word: casino, offsets: FACTORY_IMMUTABLES.treasury }])) {
    return 'current';
  }
  return codeMatches(code, LEGACY_FACTORY_CODE_HASH, [{ word: logic, offsets: LEGACY_FACTORY_IMMUTABLES.implementation },
    { word: casino, offsets: LEGACY_FACTORY_IMMUTABLES.treasury }]) ? 'legacy' : null;
}

/** True when `code` is the verified forwarder logic paying `treasury` and accepting calls from `factory` only. */
export function forwarderMatches(code: string, factory: string, treasury: string): boolean {
  return codeMatches(code, FORWARDER_CODE_HASH, [{ word: word(treasury), offsets: FORWARDER_IMMUTABLES.treasury },
    { word: word(factory), offsets: FORWARDER_IMMUTABLES.factory }]);
}

/** factory.setSweeper(sweeper): the call the casino wallet sends to name a new gas payer of sweeps. */
export const setSweeperCall = (sweeper: string) => SET_SWEEPER_SELECTOR + word(sweeper);

/** The address of an ABI word returned by sweeper(); null for anything else (no such function, an empty answer, a dirty word). */
export function sweeperAnswer(answer: string): string | null {
  return /^0x0{24}[0-9a-f]{40}$/.test(answer.toLowerCase()) ? '0x' + answer.toLowerCase().slice(26) : null;
}

const TX_TYPES = { eip1559: 2, legacy: 0, tron: 41 } as const;
/** The transaction type of the settings; a TRON one comes with its reference and its owner, any other without. */
function shape(network: ChainNetwork, txType: keyof typeof TX_TYPES, tron: TronPart | undefined): Pick<SweepTxFields, 'type' | 'tron'> {
  if ((txType === 'tron') !== isTronChain(network.chainId) || (txType === 'tron') !== (tron !== undefined)) throw new Error('Invalid transaction type for ' + network.id);
  return { type: TX_TYPES[txType], ...(tron ? { tron: { ...tron, owner: normalizeAddress(tron.owner) } } : {}) };
}
/** One price, not two: EIP-155 and TRON. */
const onePrice = (txType: keyof typeof TX_TYPES) => txType !== 'eip1559';

/**
 * Fields of a sweep of `token` from the deposit addresses of `salts`, checked before anything is signed:
 * recipient is the configured factory, value 0, the token is configured, 1..maxAddresses distinct salts, fees within the ceiling.
 * `tron`: on TRON only, the gas payer and the reference of the transaction.
 */
export function buildSweepTransaction(network: ChainNetwork, token: string, salts: string[], nonce: bigint,
  fees: { tip: bigint; maxFee: bigint }, gasLimit: bigint, tron?: TronPart): SweepTxFields {
  const settings = network.sweep;
  if (!settings) throw new Error('Network ' + network.id + ' has no sweep settings');
  const contract = normalizeAddress(token);
  if (!network.tokens.some(t => t.contract === contract)) throw new Error('Token is not configured for ' + network.id);
  if (!salts.length || salts.length > settings.maxAddresses || !salts.every(salt => SALT.test(salt))
    || new Set(salts.map(salt => salt.toLowerCase())).size !== salts.length) throw new Error('Invalid sweep salts');
  if (nonce < 0n || nonce >= (1n << 64n) - 1n) throw new Error('Invalid sweep nonce');
  const { tip, maxFee } = fees;
  if (tip < 0n || tip > maxFee || maxFee > settings.maxFeeWei || (onePrice(settings.txType) && tip !== maxFee)) throw new Error('Invalid sweep fees');
  if (gasLimit <= 21_000n || gasLimit > MAX_TX_GAS) throw new Error('Invalid sweep gas limit');
  const fields: SweepTxFields = {
    ...shape(network, settings.txType, tron), chainId: BigInt(network.chainId), nonce, tip, maxFee, gasLimit,
    to: normalizeAddress(network.factory), data: tron ? tronSweepCall(nonce, salts, contract) : sweepCalldata(salts, contract),
  };
  if (fields.to !== network.factory || fields.chainId !== BigInt(network.chainId)) throw new Error('Invalid sweep recipient');
  return fields;
}

/** Issuer blacklists read before a payout (check 1): Tether's isBlackListed on Ethereum and isBlocked elsewhere, Circle's isBlacklisted (USDC, EURC). */
export const USDT_BLACKLIST_SELECTOR = hash('isBlackListed(address)').slice(0, 10);
export const CIRCLE_BLACKLIST_SELECTOR = hash('isBlacklisted(address)').slice(0, 10);
export const BLOCKED_SELECTOR = hash('isBlocked(address)').slice(0, 10);
const BLACKLIST_SELECTORS = { usdt: USDT_BLACKLIST_SELECTOR, circle: CIRCLE_BLACKLIST_SELECTOR, blocked: BLOCKED_SELECTOR };
export const blacklistCall = (kind: keyof typeof BLACKLIST_SELECTORS, address: string) => BLACKLIST_SELECTORS[kind] + word(address);
/**
 * Gas ceiling of one payout with the 30% above its estimate. The first payout of a Safe to a wallet that holds none of the coin takes 240 641 through the
 * module with a plain coin (Optimism Sepolia, 27.12.2026); the transfer of the real USDC on Base takes 6 300 more, of the USDT on Polygon 23 500.
 */
export const MAX_PAYOUT_GAS = 400_000n;
/**
 * Arbitrum counts the L1 data cost of a transaction in its own gas units, so the estimate of the same transfer grows with the L1 price:
 * a few hundred thousand normally, millions while L1 is expensive. The price ceiling and the coin reserve still bound what it costs.
 */
export const MAX_ARBITRUM_PAYOUT_GAS = 5_000_000n;
/**
 * The networks where a new account, a new storage slot and every byte of a new contract cost several times more gas (EIP-8037, the Glamsterdam upgrade of
 * Ethereum): Ethereum itself from 26.01.2027, the date its nodes already carry, and its test network since 06.10.2026. The others may follow.
 */
export const dearState = (network: Pick<ChainNetwork, 'id'>) => network.id === 'ethereum' || network.id === 'ethereum-sepolia';
/** Gas ceiling of one payout there: the module writes up to six new slots, 862 697 gas to an address that holds none of the coin (Ethereum Sepolia, 27.12.2026). */
export const MAX_DEAR_STATE_PAYOUT_GAS = 1_500_000n;
/**
 * TRON counts in energy, and USDT there takes 130 285 of it to an address that holds none (measured on 25.12.2026). The vault reads every payment
 * of its last day beside it, at most 200 of them, up to 90 000 more; and a third is added to every estimate.
 */
export const MAX_TRON_PAYOUT_ENERGY = 400_000n;
/**
 * The most gas a transaction of the payout key with a gas limit of its own (`ordinary`: the cancel, the pause) may have on this network: Arbitrum
 * puts the L1 data cost into the gas of every transaction, an empty transfer too (21 478 for it on 26.12.2026), so there the limit is estimated.
 */
export const gasCeiling = (network: Pick<ChainNetwork, 'id'>, ordinary: bigint) => network.id === 'arbitrum' || network.id === 'arbitrum-sepolia' ? MAX_ARBITRUM_PAYOUT_GAS : ordinary;
/** Gas ceiling of one payout on this network. */
export const payoutGasCap = (network: Pick<ChainNetwork, 'id'>) =>
  gasCeiling(network, isTronNetwork(network.id) ? MAX_TRON_PAYOUT_ENERGY : dearState(network) ? MAX_DEAR_STATE_PAYOUT_GAS : MAX_PAYOUT_GAS);
/** Gas of a transfer of the network coin without data: the zero-value transfer of the casino wallet to itself that cancels a stuck payout. */
export const CANCEL_GAS = 21_000n;
/**
 * What the bytes of a TRON transaction cost at most, beside its energy: 1 000 sun a byte (getTransactionFee), of the raw data, the signature
 * and what the network adds for the result. An account has 600 free bytes a day, so it may be less.
 */
export const tronBandwidthFee = (unsigned: Uint8Array) => BigInt(unsigned.length + 140) * 1000n * SUN;
/** Energy limit of the vault's skip, which cancels a stuck payout on TRON: it takes 7 656 there, measured on the network on 25.12.2026. */
export const TRON_SKIP_ENERGY = 30_000n;
/** Energy limit of the vault's pause. */
export const TRON_PAUSE_ENERGY = 100_000n;

/**
 * Fields of one payout: token.transfer(destination, amount) with value 0, sent by the casino wallet. Checked before anything is
 * signed: the token is a payout token of the network, the destination is a plain address and not the token, the amount is positive,
 * fees within the payout ceiling.
 */
export function buildPayoutTransaction(network: ChainNetwork, token: string, destination: string, raw: bigint, nonce: bigint,
  fees: { tip: bigint; maxFee: bigint }, gasLimit: bigint, tron?: TronPart): SweepTxFields {
  const settings = network.payout;
  if (!settings) throw new Error('Network ' + network.id + ' has no payout settings');
  const contract = normalizeAddress(token), to = normalizeAddress(destination);
  if (!network.tokens.some(t => t.contract === contract && t.blacklist !== undefined)) throw new Error('Token is not paid out on ' + network.id);
  if (to === contract || /^0x0{40}$/.test(to)) throw new Error('Invalid payout destination');
  if (raw <= 0n || raw >= 1n << 255n) throw new Error('Invalid payout amount');
  if (nonce < 0n || nonce >= (1n << 64n) - 1n) throw new Error('Invalid payout nonce');
  const { tip, maxFee } = fees;
  if (tip < 0n || tip > maxFee || maxFee > settings.maxFeeWei || (onePrice(settings.txType) && tip !== maxFee)) throw new Error('Invalid payout fees');
  if (gasLimit <= 21_000n || gasLimit > payoutGasCap(network)) throw new Error('Invalid payout gas limit');
  return { ...shape(network, settings.txType, tron), chainId: BigInt(network.chainId), nonce, tip, maxFee, gasLimit, to: contract, data: transferCall(to, raw) };
}

/**
 * Fields of the transaction that cancels a stuck payout: the casino wallet sends nothing to itself at the payout's nonce, so none of the
 * payout's attempts can run any more. Value 0, no data, 21 000 gas (more only on Arbitrum, gasCeiling), fees within the payout ceiling. On TRON
 * the payout key skips the number in the vault instead.
 */
export function buildCancelTransaction(network: ChainNetwork, treasury: string, nonce: bigint, fees: { tip: bigint; maxFee: bigint }, tron?: TronPart,
  gasLimit = CANCEL_GAS): SweepTxFields {
  const settings = network.payout;
  if (!settings) throw new Error('Network ' + network.id + ' has no payout settings');
  const to = normalizeAddress(treasury);
  if (to !== settings.treasury) throw new Error('Invalid cancel sender');
  if (nonce < 0n || nonce >= (1n << 64n) - 1n) throw new Error('Invalid payout nonce');
  const { tip, maxFee } = fees;
  if (tip < 0n || tip > maxFee || maxFee > settings.maxFeeWei || (onePrice(settings.txType) && tip !== maxFee)) throw new Error('Invalid payout fees');
  if (gasLimit < CANCEL_GAS || gasLimit > gasCeiling(network, CANCEL_GAS)) throw new Error('Invalid cancel gas limit');
  return { ...shape(network, settings.txType, tron), chainId: BigInt(network.chainId), nonce, tip, maxFee, to,
    ...(tron ? { gasLimit: TRON_SKIP_ENERGY, data: tronSkipCall(nonce) } : { gasLimit, data: '0x' }) };
}
