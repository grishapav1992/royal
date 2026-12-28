import type { DatabaseRow, PostgresDatabase } from '../database';
import { CryptoError } from '../crypto/config';
import type { ChainPayoutLedger, CryptoStore } from '../crypto/store';
import { gameAccountId, nileUnits } from '../../src/shared/nileWallet';
import { UNITS_PER_CENT } from '../../src/shared/cashBalance';
import {
  chainUtcDay, type ChainAlertCode, type ChainGatewayStatus, type ChainPayoutBlock, type ChainPayoutCheck, type ChainPayoutChecks,
  type ChainPayoutEvidence, type ChainPayoutNetworkStatus, type ChainPayoutReview, type ChainPayoutRow, type ChainPayoutState, type ChainPayoutStatus,
  type ChainPayoutWait, type ChainPayoutSignerStatus, type ChainPayoutStandbyStatus, type ChainPayoutSafeCause, type ChainPayoutSafePause, type ChainPayoutSafeStatus,
  CHAIN_SIGNER_REFUSAL_TEXT, CHAIN_SIGNER_WAIT_ALERT_MS, chainSignerDailyNear, SAFE_OLD_KEY_TEXT,
} from '../../src/shared/chainGatewayAdmin';
import {
  CHAIN_PAYOUT_DEPOSIT_CANCELLED_TEXT, CHAIN_PAYOUT_DEPOSIT_LOST_TEXT, CHAIN_PAYOUT_DEPOSIT_REVIEW_TEXT, CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT, CHAIN_PAYOUT_TEXT, type ChainPayoutPlayerState, type ChainPayoutView, type ChainPayoutVoid,
  type ChainPayoutsSnapshot,
} from '../../src/shared/chainPayouts';
import { checksumAddress } from './address';
import { chainGatewayAvailable, isMainnetPayout, isOpStack, isTestNetwork, payoutsOpen, payoutTokens, TEST_CHAIN_IDS, type ChainGatewayConfig, type ChainNetwork, type ChainToken } from './config';
import type { ChainDepositStore } from './deposits';
import { counterOn, depositAddressOn, factoryBuildOn, forwarderLogicOn, isTron, priceText, showAddress, typedAddress } from './family';
import type { ChainPayoutLimits } from './limits';
import { chainShareDay } from '../../src/shared/chainLimits';
import { PROVISIONAL_UNITS_SQL } from './finality-schema';
import { DEPOSITED_SQL, HOME_NETWORKS_SQL, ONLY_SENDER_SQL } from './sender-schema';
import { RiskError, type RiskScorer, type SanctionsLookup } from './payout-checks';
import { addressTopic, ChainRpcError, TRANSFER_TOPIC, type ChainBlock, type ChainLog } from './rpc';
import { SignerFault, SignerUnavailable, type DigestPayoutSigner, type PayoutSigner, type RemoteSignerKind, type SignerOutage, type SignerRefusal,
  type TransactionPayoutSigner } from './signer';
import {
  addressAnswer, boolAnswer, ledgerDown, MODULE_SELECTORS, readSafeLimits, readSafeQuote, SAFE_PAUSE_CALL, SAFE_PAUSE_GAS, safeCheckCause, safePayCall,
  safeOwnersWithCode, safePayDeadline, safePayExpiry, safeQuoteCall, safeViewQuoteCall, type SafeCapacity, type SafeCheckReader, type SafeLimits, tokenUnits,
} from './safe';
import type { PayoutRpc, SweepReceipt } from './sweep-rpc';
import { BUDGET_STOP_PERCENT, feeCap, RPC_FEE_CAP_WEI, replaceAfter } from './sweeps';
import { tronReference } from './tron-rpc';
import { tronEnd, tronTarget, VAULT_PAID, vaultCheckCause, vaultPayCall } from './vault';
import {
  CANCEL_GAS, GAS_PRICE_ORACLE, balanceOfCall, blacklistCall, buildCancelTransaction, buildPayoutTransaction, gasCeiling, l1FeeCall, payoutGasCap,
  signedRaw, signingDigest, transactionHash, transferCall, tronBandwidthFee, TRON_PAUSE_ENERGY, unsignedTransaction, word, type SweepTxFields, type TronPart,
} from './transaction';

// Player payouts of the own gateway: a player's USD balance leaves as USDC or USDT to the player's own address, as one ERC-20 transfer
// of the casino wallet (treasury) per payout. No fee for the player: ledger units convert 1:1 to coin units, scaled by the token decimals.
//
// Money: on acceptance the amount moves from available to reserved in one ledger transaction with the limit checks (idempotent by the
// browser request id). The reserve goes to the casino only after the exact transfer is final on both providers; a rejection, a cancel by
// the player, a check hit, a reverted transfer or the owner's final cancel transaction returns it. Nothing else ever returns it: a payout
// the casino wallet cannot pay waits.
//
// The chain is the source of truth; the database may be older than the chain (restored from a backup). So the chain is searched for this
// payout (a Transfer of the casino wallet to the address for exactly raw_amount since created_block, and every saved attempt) before a
// payout is signed at a nonce no saved attempt fixed, and before money of a payout with signed attempts returns. A transfer of one of its
// own attempts finishes it as paid; a transfer no payout of the database explains sends it to the owner, who marks it paid with the hash.
// Nothing is paid twice by itself and nothing paid is refunded by itself.
//
// Order: checks 1-3 (issuer blacklist on both providers, the sanctions lists, the risk score), then owner approval
// (automatic only when explicitly enabled, within the threshold, with clean checks and no hold), then sending within the daily limits of money sent. One payout of
// a network is in flight at a time: the casino wallet is its only sender and its nonces are ours; next_nonce is fixed when a payout is
// signed. Every signed attempt is saved before it is sent and only saved bytes are sent; a replacement raises the price by at least 12.5%
// under the current settings, without a final cap on attempts; a transfer ends once both providers have its block final and describe its
// receipt the same way. A nonce is counted as taken by a transaction that is not ours only on positive evidence: final on both providers,
// no receipt of any attempt and neither provider knowing any attempt, checked FOREIGN_CHECKS times; payouts on that network then stop
// until the owner resumes them. A stuck payout is cancelled only by the owner, with a zero-value transfer of the casino wallet to itself
// at its nonce; its money returns once that transfer is final and the chain shows no transfer of the payout.
//
// Locks: ledger moves run under the ledger lock (CryptoStore.chainPayoutLedger), signing writes under 'chain-payout:<network>'; they never
// nest. Both start with a conditional update of the payout row, so the row lock decides between a cancel and a signing.
// Console lines name the network, payout, nonce and attempt only: never the key, signatures, raw transactions, providers or MistTrack URLs.
//
// Safe mode (payout.safe, owner decision of 17.12.2026; the only mode on Base itself): the money sits in a Safe 1.5.0 (the treasury) and each payout is
// a call of the Safe payout module v4 (contracts/crypto-gateway/RoyalSafePayoutModule.sol) by its payer, the payout key, which signs, pays
// the gas and owns the nonces; the module pays from the Safe within its own limits. The payout key holds no money and no right in the
// Safe; the owner approves every payout in the cabinet and administers the module from the Safe (pause, limits, a new payer). Before
// anything is signed the module, the Safe and the key are read on chain from both providers (checkSafe): a mismatch holds new signatures
// with block 'safe' and tells the owner what to fix. The quote of the module limits what the cashier accepts and what is signed. When the
// payout key is found used outside the service (a foreign nonce), the network stops as in direct mode and the key also pauses the module
// on chain once (safePause), so a thief holding the key is stopped too; only the Safe resumes the module. The same full check reads the owners
// of the Safe: an owner that is no plain key (a phone wallet may connect EIP-7702 code by itself) is told to the owner once a day
// (payout-safe-owner); payouts go on, for the module limits them either way, while whoever acts for such an owner may move all of the Safe.
//
// Signer: a key file (test networks), or Turnkey (server/chain-gateway/turnkey.ts, owner decision of 17.12.2026). Turnkey is checked at
// start and every 7 days (whoami and a probe signature that can never be mined, on every chain id payouts are signed on), beside the
// networks' work so a slow Turnkey never holds up transfers already signed; nothing new is signed until a check passed. When Turnkey does
// not answer (network, timeout, 5xx, 429, an activity still pending), new signing waits with a pause of 1, 2, 4... up to 15 minutes, then
// a new check; payouts keep their reserve and the owner gets a warning after 15 minutes. When Turnkey refuses (a refusal code of
// SignerRefusal), no network signs anything new: each enabled payout network is stopped in the database like after a foreign transaction
// (a stop not saved is saved at a later step, and a saved refusal holds after a restart), the owner gets an urgent alert with the cause and
// the fix, and resumes in the cabinet; the next signature again waits for a check. Transactions already signed and saved are followed to
// their end either way (their saved bytes are sent again); a new gas price or the owner's cancel needs a signature and waits too.
// The own signing server (server/payout-signer through signing-server.ts) is the reserve for when Turnkey fails, in Safe mode only. The owner
// switches by hand: names its key the module's payer (setPayer) and sets payoutSigner to "server". Then it is checked, waited for and
// refused exactly like Turnkey above. While Turnkey signs, the reserve is checked too (standbyCheck), so a fault shows before it is needed.
// A payout the replaced key left in flight cannot be repriced or cancelled, and the queue of its network waits behind it. It gets into a
// block (the module refuses the old key and the money returns), or a day later its call is past its deadline on chain and can pay nothing:
// then it goes back to the owner (releaseExpired), who approves it again under the new key or returns the money.
//
// TRON: the casino wallet is a vault of our own (vault.ts), always in Safe mode; it is the treasury and the module at once. It numbers the
// payments itself: the nonce of a payout is that number, read from the vault, and one number never pays twice. A transaction there waits for a
// block until its own end, ten minutes, at the one price of the network, so nothing is ever repriced: an attempt whose end has passed is signed
// anew, or the payout goes back to the owner (renew). The owner's cancel is a call of the vault that skips the number.

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** Retry after a provider failure, a nonce disagreement or a failed recheck. */
export const PAYOUT_RETRY_MS = MINUTE;
/** Retry of the factory check. */
export const PAYOUT_FACTORY_WAIT_MS = HOUR;
/** Retry while the casino wallet lacks tokens or gas, the market is above the ceiling, or a daily limit is reached. */
export const PAYOUT_FUNDS_WAIT_MS = 5 * MINUTE;
/** Retry after a transfer that does not pass its estimate. */
export const PAYOUT_ESTIMATE_WAIT_MS = 15 * MINUTE;
/** Pause of a network after a transfer both providers refused; after MAX_ATTEMPTS also the least time between two attempts of a payout. */
export const PAYOUT_PAUSE_MS = 6 * HOUR;
/** Payouts checked per network and step. */
export const CHECKS_PER_STEP = 5;
/** Failed lookups of checks 1 and 2 in a row before the owner hears of it. */
export const CHECK_ALERT_FAILS = 5;
/** Failed risk requests before the payout goes to the owner. */
export const RISK_TRIES = 3;
/** Checks 1 and 2 are read again before signing when older than this. */
export const RECHECK_MS = 10 * MINUTE;
/** Open payouts of one player, and requests of one player in 24 hours. */
export const MAX_OPEN_PER_PLAYER = 3, MAX_REQUESTS_PER_DAY = 10;
/**
 * Attempts of a payout signed at the market's pace (an underpriced one at most once per replaceAfter); after these, at most one more
 * per PAYOUT_PAUSE_MS and only at a higher price. There is no last attempt: a payout is never left signed without a way forward.
 */
export const MAX_ATTEMPTS = 10;
/** Checks at least PAYOUT_RETRY_MS apart that find no attempt of ours for a final nonce on either provider, before the nonce counts as used outside. */
export const FOREIGN_CHECKS = 3;
const UNCLASSIFIED_ROUNDS = 3;
const REBROADCAST_MS = 10 * MINUTE, REBROADCAST_NEW_MS = 30_000, UNACCEPTED_CHECK_MS = 15_000, FIRST_PHASE_MS = 10 * MINUTE;
/** A payout not in a block this long is reported, and from then on the owner may cancel it. */
export const PAYOUT_STUCK_ALERT_MS = HOUR, PAYOUT_FEE_ALERT_MS = HOUR;
/** An approved payout nobody sends this long is reported (slowQueue); one waiting for the finality of a deposit, up to half an hour, later. */
export const PAYOUT_SLOW_MS = 10 * MINUTE, PAYOUT_SLOW_DEPOSIT_MS = 45 * MINUTE;
/** Waits with an alert of their own, given at once. */
const SLOW_TOLD: ReadonlySet<ChainPayoutWait> = new Set(['tokens', 'gas', 'estimate', 'gas-cap', 'factory', 'rejected', 'payment', 'signer', 'signer-daily']);
/**
 * The checks that cost nothing run daily: the own signing server (signing or in reserve) and the Safe module. Turnkey's runs weekly (owner
 * decision of 18.12.2026): each of its probe signatures counts in the monthly signatures of the plan. Every payout proves the key and the
 * right to pay as well; the right to pause is proven by the check alone.
 * SIGNER_WAIT_MAX_MS: the longest pause after the signer did not answer (the pause doubles from one minute). TURNKEY_SIGN_WAIT_MAX_MS:
 * the same after a signature of a payout Turnkey did not give, which it may have counted against the plan all the same.
 */
export const SIGNER_PROBE_MS = DAY, TURNKEY_PROBE_MS = 7 * DAY, SIGNER_WAIT_MAX_MS = 15 * MINUTE, TURNKEY_SIGN_WAIT_MAX_MS = HOUR;
/** The Safe check after a mismatch, so the owner's fix is noticed; each check that still fails is an alert again (NOTICE_QUIET_BY_CODE). */
export const SAFE_RECHECK_MS = 10 * MINUTE;
/**
 * Safe mode: how long the module may stay unpaused after the payout key sent its pause (safePause) before the owner is told to pause from
 * the Safe at once.
 */
export const SAFE_PAUSE_WAIT_MS = 10 * MINUTE;
/** The causes of a Safe check that its short form (safeLive) reads too, so only these may be lifted by it: what can change on chain. */
const SAFE_LIVE_CAUSES: ReadonlySet<ChainPayoutSafeCause> = new Set(['module', 'payer', 'owner', 'limits', 'paused']);
/** The reserve signing server after a check it did not pass, or while its key lacks coin for gas (standbyCheck). */
export const STANDBY_RETRY_MS = HOUR;
/** The stop reason written for a refusal of a remote signer: 'turnkey refused: <code>', of the own signing server 'signing server refused: <code>'. */
const SIGNER_STOP: Record<RemoteSignerKind, string> = { turnkey: 'turnkey refused: ', server: 'signing server refused: ' };
/** The remote signer as the journal names it. */
const SIGNER_NAME: Record<RemoteSignerKind, string> = { turnkey: 'Turnkey', server: 'signing server' };
/** The review of a payout handed back after its attempts of a replaced key expired (releaseExpired), as the database keeps it. */
const EXPIRED_REVIEW = JSON.stringify(['expired' satisfies ChainPayoutReview]);
const refusalOf = (reason: string) => {
  const kind = (['turnkey', 'server'] as const).find(k => reason.startsWith(SIGNER_STOP[k]));
  return kind ? { kind, cause: reason.slice(SIGNER_STOP[kind].length) as SignerRefusal } : null;
};
export const RECEIPT_ALERT_CHECKS = 10;
const BALANCE_REFRESH_MS = 10 * MINUTE, ROWS = 50, RECEIPT_LOGS = 20;
/** How often a casino wallet and its key are looked at for what the service did not do, also while nobody asks for a payout. */
export const WALLET_WATCH_MS = 5 * MINUTE;
/** eth_getLogs requests of one look; after a long stop of the service the rest waits for the next one. */
export const WALLET_WATCH_QUERIES = 10;
/**
 * eth_getLogs requests per provider that a check with someone waiting for the answer (a cancel, the owner's rejection, a check hit) may
 * spend on the final blocks still to search, after the block already proven free of the payout. More are not asked: the check answers 503
 * and advanceScans proves those blocks in the background. Past 90% of the request budget the whole search must fit this share.
 */
export const INLINE_SCAN_QUERIES = 10;
/**
 * eth_getLogs requests per provider that such a check may spend on the blocks after the final block. Those are never proven, so every
 * check searches them, however far finality lags. More means the network has not made blocks final for a long time (finality stalled):
 * the check is not made and the money stays reserved.
 */
export const UNFINAL_SCAN_QUERIES = 100;
/** eth_getLogs requests per provider of one background search (advanceScans), shared by every waiting payout of the network. */
export const ADVANCE_SCAN_QUERIES = 20;
/** The background search of a network that has caught up with its final blocks runs again after this; one behind runs every step. */
export const ADVANCE_SCAN_MS = 5 * MINUTE;
/** A check hit whose chain search was put off (ScanDeferred) this long tells the owner (payout-hit-wait), then at most every ten minutes. */
export const HIT_WAIT_ALERT_MS = 30 * MINUTE;
const CANCELLABLE = ['checking', 'approval', 'queued'];
const ROLES = ['primary', 'secondary'] as const;

// Answers of a cancel to the player, in plain words: the cashier shows them (English in src/i18n/cashierEn.ts).
const PLAYER_NO_NETWORK = 'Сеть сейчас не отвечает. Попробуй отменить через минуту.';
const PLAYER_STILL_CHECKING = 'Проверка перевода в сети ещё идёт. Попробуй отменить через несколько минут. Деньги остаются в резерве.';
const PLAYER_BUSY = 'Сеть сегодня перегружена, проверить перевод сейчас нельзя. Попробуй отменить позже. Деньги остаются в резерве.';
const PLAYER_NOT_FINAL = 'Сеть сейчас не подтверждает переводы, проверить вывод нельзя. Попробуй отменить позже. Деньги остаются в резерве.';
/** A payout whose chain this service cannot search now (gateway off, network gone from the settings): its money stays reserved. */
export const PLAYER_LOCKED = 'Отменить этот вывод сейчас нельзя. Деньги остаются в резерве, решение примет администратор.';
// The same for the owner, with what to do.
const OWNER_NO_NETWORK = 'Провайдеры сети не ответили. Повтори действие через минуту.';
const OWNER_STILL_CHECKING = 'Сервис ещё проверяет историю сети по этому выводу. Повтори через несколько минут. Деньги остаются в резерве.';
const OWNER_BUSY = 'Суточный лимит запросов к провайдерам сети почти исчерпан, проверить перевод сейчас нельзя. Повтори после 03:00 по Москве. '
  + 'Деньги остаются в резерве.';
const OWNER_NOT_FINAL = 'Сеть давно не делает блоки окончательными: окончательный блок сильно отстаёт от последнего, проверить перевод сейчас нельзя. '
  + 'Проверь состояние сети и её провайдеров в обозревателе блоков и повтори, когда блоки снова станут окончательными. Деньги остаются в резерве.';
const OWNER_HALTED = 'Сеть этого вывода остановлена, поиск переводов в ней не идёт. Разберись с причиной остановки в карточке сети, возобнови сеть '
  + 'и повтори через несколько минут. Деньги остаются в резерве.';
const OWNER_FACTORY = 'Проверка номера сети, фабрики и кошелька казино у провайдеров не пройдена, поиск переводов в сети не идёт. Сверь адрес '
  + 'фабрики, treasury и провайдеров в настройках сети. Проверка повторяется раз в час; когда она пройдёт, повтори. Деньги остаются в резерве.';
const OWNER_GATEWAY_OFF = 'Шлюз выключен. Чтобы проверить перевод в сети и вернуть деньги игроку, включи шлюз с сетью этого вывода в настройках.';
const OWNER_NETWORK_GONE = 'Сети этого вывода нет в настройках шлюза. Без проверки сети деньги игроку не вернуть: верни сеть в настройки '
  + 'с прежним номером сети (chainId), затем повтори.';

/**
 * A search with someone waiting for the answer that is not made now: 'range', more final blocks are left than INLINE_SCAN_QUERIES covers
 * (the background search is on its way, unless it is stopped: searchStopped); 'budget', the daily request budget is spent (100%, or 90%
 * while the background search waits); 'finality', more blocks after the final one than UNFINAL_SCAN_QUERIES covers (finality stalled).
 */
class ScanDeferred extends Error {
  constructor(readonly cause: 'range' | 'budget' | 'finality') { super('Payout chain search deferred: ' + cause); }
}
/** Why a chain search failed at a provider, for the owner: no answer, an answer for another chain, or a head below the payout's creation. */
type ProviderFault = 'no-answer' | 'wrong-chain' | 'behind';

type Role = typeof ROLES[number];
type SendOutcome = 'accepted' | 'nonce-low' | 'underpriced' | 'funds' | 'rejected' | 'failed';
interface NetworkState {
  wait: { reason: ChainPayoutWait; since: number; until: number } | null;
  retryAt: number; verifiedSeq: number | null; balancesAt: number; watchAt: number;
  budgetSince?: number;
  /** Since when approved payouts wait while the network sends nothing (slowQueue). */
  queueSince?: number;
  /** When advanceScans next searches the chain for the waiting payouts of the network. */
  scanAt: number;
  tokenRetry: Map<string, number>;
  /**
   * The factory checked for this halt_seq is of the build before 17.12.2026: no new payout is signed, but a payout signed before is
   * followed to its end and the rest of the work goes on; checked again after `until`.
   */
  legacy: { seq: number; until: number } | null;
  /** Safe mode: the last on-chain check of the module, the Safe and the payout key (checkSafe), and what the cabinet shows of them. */
  safe: SafeState;
}
/**
 * unchecked: no check finished since the start; ok: everything fits; mismatch: `cause` holds new signatures (block 'safe'); outage: the
 * providers did not answer or disagree, the check is repeated. at: when the last check finished with an answer; nextAt: the next check.
 */
interface SafeState {
  status: 'unchecked' | 'ok' | 'mismatch' | 'outage'; cause: ChainPayoutSafeCause | null; at: number | null; nextAt: number; alertAt: number;
  view: { payer: string | null; paused: boolean | null; limits: SafeLimits | null; left: SafeCapacity | null; at: number } | null;
}
/** Both providers of a network for payouts. */
export interface PayoutRpcs { primary: PayoutRpc; secondary: PayoutRpc }
/**
 * What the chain says about a payout. paid: one of its own transfer attempts carries the exact transfer. pending: an attempt that may
 * still run (a provider knows it without a final receipt, or its nonce is not final on both providers). evidence: an exact transfer of
 * the casino wallet to the address that no payout of the database made.
 */
interface ChainScan {
  /** holder: the casino wallet the exact Transfer came from (the Safe in Safe mode, the sender of the attempt otherwise). */
  paid: { attempt: DatabaseRow; block: bigint; blockHash: string; holder: string } | null;
  pending: boolean;
  evidence: { hash: string; block: bigint } | null;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const max = (...values: bigint[]) => values.reduce((a, b) => a > b ? a : b);
const min = (...values: bigint[]) => values.reduce((a, b) => a < b ? a : b);
const bump = (value: bigint) => ceilDiv(9n * value, 8n) + 1n;
const time = (value: unknown) => value === null || value === undefined ? null : Number(value);
const uniqueViolation = (error: unknown) => (error as { code?: unknown })?.code === '23505';
const fail = (status: number, message: string): never => { throw new CryptoError(status, message); };
const backoff = (first: number, sends: number) => Math.min(REBROADCAST_MS, first * 2 ** Math.max(0, Math.floor(sends / 2) - 1));
const resendTarget = (attempts: DatabaseRow[]) => [...attempts].reverse().find(a => a.refusal !== 'rejected') ?? attempts[attempts.length - 1];
const parse = <T>(text: unknown, fallback: T): T => { try { const value = JSON.parse(String(text)); return value ?? fallback; } catch { return fallback; } };
/**
 * Dollars of ledger units with two decimals, from integers: rounded down for what is left or allowed, up for a minimum. Written as the
 * Russian cashier writes amounts (1\u00a0234,50: thousands split by a no-break space, a decimal comma); the English cashier rewrites them.
 */
export const payoutUsd = (units: bigint, round: 'up' | 'down') => {
  const cents = round === 'up' ? ceilDiv(units, 10_000n) : units / 10_000n;
  return (cents / 100n).toString().replace(/\B(?=(\d{3})+$)/g, '\u00a0') + ',' + (cents % 100n).toString().padStart(2, '0');
};
/** A request the player dropped with «Не отправлять заявку»: it is never carried out. */
const VOIDED = 'Эта заявка отменена, вывода по ней не будет. Создай новую заявку.';
const coin = (raw: bigint, decimals: number) => {
  const whole = raw / 10n ** BigInt(decimals), fraction = (raw % 10n ** BigInt(decimals)).toString().padStart(decimals, '0').replace(/0+$/, '');
  return whole.toString() + (fraction ? '.' + fraction : '');
};
const word256 = (value: string) => {
  if (!/^0x[0-9a-f]{64}$/.test(value)) throw new ChainRpcError('Invalid call result');
  return BigInt(value);
};
/** A Transfer log of `token` from `from` to `to` for exactly `raw`. */
const exactTransfer = (log: ChainLog, token: string, from: string, to: string, raw: bigint) => !log.removed && log.address === token
  && log.topics.length === 3 && log.topics[0] === TRANSFER_TOPIC && log.topics[1] === addressTopic(from) && log.topics[2] === addressTopic(to)
  && /^0x[0-9a-f]{64}$/.test(log.data) && BigInt(log.data) === raw;
/** Networks that add the L1 data fee of the OP Stack to every transaction: Base, Optimism, and a local chain set up like them. */
const opStack = (network: ChainNetwork) => isOpStack(network.id) || network.sweep?.l1Fee === 'op-stack';
/**
 * Whether payout `p` (an SQL alias of chain_payouts) may leave without money of deposits that are not final (owner decision of 17.12.2026):
 * the player's available balance, with the reserves of this payout and of the player's earlier ones taken, covers P (PROVISIONAL_UNITS_SQL).
 * The reserves of the player's later payouts not signed yet (checking, approval, queued) count back in, so a later request never holds up an
 * earlier one; a later payout already signed does not, its money has left. Signing p keeps the rest covered: what stays is at least the
 * balance plus those later reserves.
 */
const DEPOSIT_COVERED_SQL = (p: string) => `(coalesce((SELECT w.balance_units FROM crypto_wallets w WHERE w.account_id=${p}.account_id),0)
  +(SELECT coalesce(sum(l.amount_units),0) FROM chain_payouts l WHERE l.account_id=${p}.account_id AND l.state IN ('checking','approval','queued')
    AND (l.created_at>${p}.created_at OR (l.created_at=${p}.created_at AND l.id>${p}.id)))>=${PROVISIONAL_UNITS_SQL(p + '.account_id')})`;
const PLAYER_STATE: Record<ChainPayoutState, ChainPayoutPlayerState> = {
  checking: 'checking', approval: 'approval', queued: 'processing', sending: 'sending', sent: 'sent', paid: 'done', rejected: 'rejected',
  cancelled: 'cancelled', failed: 'failed',
};

/** balance: what the casino wallet holds; paid: what it paid in the last 24 hours, the payout in flight with it once its block is in. */
type SafeSnapshot = SafeCapacity & { inFlight: string | undefined; since: number; completed: number; balance: bigint; paid: bigint };
const safeUnavailable = 'Не удалось проверить лимиты вывода. Попробуй через минуту.';

/** A payout as its chain was searched: the signing round and the evidence it had then. */
export type CheckedPayout = { round: number; evidence: unknown };

export class ChainPayouts {
  private states = new Map<string, NetworkState>();
  private clients = new Map<string, PayoutRpcs>();
  private dailyAlerts = new Map<string, string>();
  private stuckAlerted = new Set<string>();
  /** The chain search running for a payout and kind (search): a second caller for the same round takes its answer instead of asking again. */
  private searches = new Map<string, { round: number; inline: boolean; done: Promise<ChainScan> }>();
  /** The provider whose request failed, for the owner's alert; never its address. */
  private failedRole = new WeakMap<object, Role>();
  /** A provider error that is not a missing answer (chainError); any other ChainRpcError counts as 'no-answer'. */
  private failedFault = new WeakMap<object, ProviderFault>();
  /** The reserve signer's check now running (standbyCheck); steps go on beside it. */
  reserveCheck: Promise<void> | null = null;
  /**
   * Check hits of payouts never signed whose chain search before the refund was put off (ScanDeferred), by payout: since when and why, for
   * the owner's alert (step), and when sendNext tries a queued one again (0: one in checking, paced by its next_check_at). Forgotten once the
   * search was made or the payout left checking and the queue.
   */
  private hitWaits = new Map<string, { network: string; check: string; cause: ScanDeferred['cause']; since: number; retryAt: number }>();
  private announced = false;
  private signerBroken = false;
  /**
   * Turnkey, in memory: ready once a check (whoami and the probe) passed since the start or the owner's last resume; outage while it does
   * not answer (failures counts the pauses, probeAt is the next check); refused after a refusal, until the owner resumes a network;
   * last: the result of the last check, for the cabinet.
   */
  private remote: {
    ready: boolean; probeAt: number; outage: { cause: SignerOutage; since: number; failures: number; until: number } | null;
    refused: { cause: SignerRefusal; at: number } | null; last: ChainPayoutSignerStatus['probe'];
  } = { ready: false, probeAt: 0, outage: null, refused: null, last: null };
  /** When each chain id of the check last passed its probe signature, for the cabinet. */
  private probed = new Map<number, number>();
  /**
   * The round of Turnkey's check: when it began (null: none since the start, a refusal or a resume) and the probe signatures it has made.
   * Every signature counts against Turnkey's plan, so a check after an outage goes on with the round and repeats none of them; the next
   * round begins TURNKEY_PROBE_MS after this one.
   */
  private round: { at: number | null; proven: Set<string> } = { at: null, proven: new Set() };
  /**
   * Turnkey's last outage until it signs a payout again: a passed check alone does not start its pauses and its warning over (signerFailed).
   * signs: the payout signatures among its failures.
   */
  private streak: { since: number; failures: number; signs: number; until: number } | null = null;
  /** Counts refusals and resumes: a check that started before one of them is dropped when it ends. */
  private signerEpoch = 0;
  /** The reserve signer while another one signs (standbyCheck): the next check, the last one, and the coin on its address by network. */
  private reserve: { nextAt: number; probe: ChainPayoutStandbyStatus['probe']; gas: Map<string, bigint> } = { nextAt: 0, probe: null, gas: new Map() };
  /** Whether a refusal saved before a restart was read (savedRefusal); the check in progress, shared by the step's networks. */
  private refusalLoaded = false;
  private checking: Promise<void> | null = null;
  /** Safe networks whose pause by the payout key this process is signing and sending now (safePause). */
  private pausing = new Set<string>();
  private stopped = false;
  /** How long the form waits for the limits of one network (inTime). */
  answerMs = 8_000;
  private readonly db: PostgresDatabase;

  constructor(private store: ChainDepositStore, private wallet: CryptoStore, readonly config: ChainGatewayConfig,
    private rpcs: (network: ChainNetwork) => PayoutRpcs, private signer: PayoutSigner | null,
    private checks: { sanctions: SanctionsLookup; risk: RiskScorer | null },
    private now = Date.now, private log: (line: string) => void = line => console.log(line),
    /** The own signing server while Turnkey signs: never asked for a payout's signature, only checked. */
    private standby: TransactionPayoutSigner | null = null) {
    this.db = wallet.db;
  }

  /** The keys that sign payouts, the reserve one included: no other work may share them. */
  get signerAddresses(): string[] { return [this.signer?.address, this.standby?.address].filter((a): a is string => !!a); }

  /** The remote signer, when it is the one: Turnkey, or the own signing server the owner switched to. */
  private get remoteSigner(): TransactionPayoutSigner | null {
    const signer = this.signer;
    return signer && (signer.kind === 'turnkey' || signer.kind === 'server') ? signer as TransactionPayoutSigner : null;
  }

  /** New signatures wait: the remote signer has not passed a check since the start or the last resume, does not answer, or refused. */
  private get signingHeld() {
    return !!this.remoteSigner && (!this.remote.ready || this.remote.refused !== null);
  }

  /**
   * The account that sends the network's new payouts and owns their nonces: the casino wallet itself, or in Safe mode the payout key
   * (the module's payer), which signs and pays the gas while the money leaves the Safe. Null in Safe mode without a signer.
   */
  private sending(network: ChainNetwork): string | null {
    const settings = network.payout;
    if (!settings) return null;
    return settings.safe ? this.signer?.address ?? null : settings.treasury;
  }

  /** The account whose nonce a signed payout holds (PAYOUT_SENDER_MIGRATION): its sender in Safe mode, its casino wallet otherwise. */
  private nonceOwner(row: DatabaseRow) {
    return String(row.sender ?? row.treasury);
  }

  /** Whose count the nonce of a signed payout belongs to: that account's, on TRON the vault's it was signed for. */
  private nonceCounter(network: ChainNetwork, row: DatabaseRow) {
    return counterOn(network, this.nonceOwner(row), String(row.treasury));
  }

  /**
   * The call a payout's transaction makes: the token's transfer, or in Safe mode the module's pay with hashes of the payout and player ids
   * and a deadline a day after `signedAt`, the start of its signing round, so every attempt of the round makes exactly the same call; on TRON
   * the vault's pay with the payout's number `nonce`. Null: a payout of a Safe network without the owner's approval, which is never signed.
   */
  private paymentCall(network: ChainNetwork, row: DatabaseRow, signedAt: number, nonce: bigint) {
    const recipient = String(row.address), amount = BigInt(row.raw_amount), safe = network.payout?.safe;
    if (!safe) return { to: String(row.token), data: transferCall(recipient, amount) };
    if (row.approval !== 'owner') return null;
    const id = String(row.id), player = String(row.account_id), deadline = safePayDeadline(signedAt);
    return { to: safe.module, data: isTron(network) ? vaultPayCall(nonce, id, player, recipient, amount, deadline) : safePayCall(id, player, recipient, amount, deadline) };
  }

  // ---------------------------------------------------------------- availability

  /** Why a network takes no new request (null: open). The stop is read from the database by the caller. */
  private block(network: ChainNetwork, stopped: boolean): { block: ChainPayoutBlock; detail?: string } | null {
    const settings = network.payout, test = TEST_CHAIN_IDS.has(network.chainId);
    if (!this.config.enabled) return { block: 'off' };
    if (!settings) return network.payoutError ? { block: 'settings', detail: network.payoutError } : { block: 'off' };
    if (!settings.enabled) return { block: 'off' };
    // The settings refuse a skipped risk check on a production chain id; a network object built elsewhere is refused here again.
    if (settings.risk === 'testnet-skip' && !test) return { block: 'settings', detail: 'Invalid payout.risk for ' + network.id };
    // The number of payouts per account comes from the settings only (config.ts requires it with a payout block, so only a configuration
    // built in code gets here without it). In Safe mode it holds too: the module counts its own, and the smaller of the two applies.
    if (!this.directLimit) return { block: 'withdrawals' };
    if (!this.signer || this.signerBroken) return { block: 'signer' };
    // On a production chain id only the Safe payout module with the owner's limits, and only a key no file of this server holds.
    // The settings refuse the rest already; a network object or a signer built elsewhere is refused here again.
    if (!this.maySign(network)) return { block: 'kms' };
    // The own signing server signs calls of a Safe payout module only (server/payout-signer/policy.ts).
    if (this.signer.kind === 'server' && !settings.safe) {
      return { block: 'settings', detail: 'The signing server signs payouts of a Safe payout module only: set payout.safe on ' + network.id };
    }
    // The payout key is the casino wallet's own; in Safe mode it is the module's payer (checkSafe reads it on chain), never the Safe, the
    // module, the factory or the gas payer of sweeps (sweeps and payouts would share its nonces).
    if (settings.safe ? [settings.treasury, settings.safe.module, network.factory, this.config.gasPayer].includes(this.signer.address)
      : this.signer.address !== settings.treasury) return { block: 'treasury' };
    // A remote signer takes type 2 transactions and those of TRON only (its answer is compared field by field).
    if (this.remoteSigner && settings.txType === 'legacy') {
      return { block: 'settings', detail: (this.remoteSigner.kind === 'turnkey' ? 'Turnkey' : 'The signing server') + ' signs EIP-1559 payouts only: set payout.txType to eip1559 on ' + network.id };
    }
    if (settings.risk === 'misttrack' && !this.checks.risk) return { block: 'risk-key' };
    if (!test) {
      // A list nobody updates passes every address sanctioned since: a production chain id needs the official lists, confirmed in time.
      const sanctions = this.checks.sanctions.fault();
      if (sanctions) return { block: 'sanctions', detail: sanctions };
    }
    // The module, the Safe or the payout key on chain do not fit together: nothing new is signed until the owner fixes it (checkSafe).
    const safe = settings.safe ? this.state(network).safe : null;
    if (safe?.status === 'mismatch') return { block: 'safe', detail: safe.cause! };
    if (stopped) return { block: 'stopped' };
    // A refusal of the remote signer whose stop could not be saved still closes the network (it is saved as a stop otherwise).
    if (this.remoteSigner && this.remote.refused) return { block: 'signer' };
    // Last, so the owner sees everything else in order before opening the production network with its own switch.
    if (!payoutsOpen(this.config, network)) return { block: 'mainnet' };
    return null;
  }

  private async stops(): Promise<Map<string, DatabaseRow>> {
    const rows = await this.db.prepare('SELECT network,stopped_reason,stopped_at,stop_seq FROM chain_payout_networks WHERE stopped_reason IS NOT NULL').all();
    return new Map(rows.map(row => [String(row.network), row]));
  }

  /** The owner hears once per process of every network whose payout block is refused or cannot work. */
  private announce() {
    if (this.announced) return;
    this.announced = true;
    for (const network of this.config.networks) {
      const blocked = this.block(network, false);
      // Official lists not read yet, or not updated, have alerts of their own (sanctions.ts).
      if (!blocked || blocked.block === 'off' || blocked.block === 'mainnet' || (blocked.block === 'sanctions' && blocked.detail === 'stale')) continue;
      this.alert(network, 'payout-settings', { cause: blocked.block, ...(blocked.detail ? { detail: blocked.detail.slice(0, 200) } : {}) },
        `Chain gateway payouts on ${network.id} are off: ${blocked.block}`, false, blocked.block);
    }
  }

  // ---------------------------------------------------------------- player

  private network(id: unknown) {
    const network = this.config.networks.find(n => n.id === id);
    if (!network) fail(400, 'Неизвестная сеть.');
    return network!;
  }

  // Read before taking the ledger lock. A mined payout can still be waiting for finality in the database.
  private async safeSnapshot(network: ChainNetwork, accountId: string): Promise<SafeSnapshot | null> {
    const safe = network.payout?.safe;
    if (!safe) return null;
    const since = this.now() - DAY;
    const before = await this.db.prepare(`SELECT max(id) FILTER (WHERE state IN ('sending','sent')) AS active,
      coalesce(max(amount_units) FILTER (WHERE state IN ('sending','sent')),0)::text AS active_units,
      coalesce(sum(amount_units) FILTER (WHERE state='paid' AND ended_at>?),0)::text AS completed_units,
      count(*) FILTER (WHERE state='paid' AND ended_at>?) AS completed FROM chain_payouts WHERE network=?`).get(since, since, network.id);
    const inFlight = before?.active ? String(before.active) : undefined;
    const rpc = this.rpc(network), data = safeQuoteCall(accountId, inFlight), token = payoutTokens(network)[0], treasury = network.payout!.treasury;
    try {
      // The balance after the quote: a payout whose block comes between the two is missing from both, so the day comes out smaller, never larger.
      const [a, b] = await Promise.all(ROLES.map(async role => [await rpc[role].call(safe.module, data), await rpc[role].call(token.contract, balanceOfCall(treasury))]));
      if (a[0] !== b[0] || a[1] !== b[1]) return fail(503, safeUnavailable);
      const q = readSafeQuote(a[0], token.decimals), units = (value: unknown) => BigInt(String(value ?? '0'));
      return { ...q, inFlight, since, completed: Number(before?.completed), balance: this.units(word256(a[1]), token.decimals),
        paid: units(before?.completed_units) + (q.included ? units(before?.active_units) : 0n) };
    } catch { return fail(503, safeUnavailable); }
  }

  // At admission this query and reserve() run under the same ledger lock. Open requests retain their
  // slots even past midnight or after a day in review. Only the module counts actual payment times.
  private async safeRoom(network: ChainNetwork, accountId: string, q: SafeSnapshot, limits: ChainPayoutLimits) {
    const holds = await this.db.prepare(`SELECT
      count(*) FILTER (WHERE state='paid' AND ended_at>?) AS completed,
      count(*) FILTER (WHERE state<>'paid' AND account_id=?) AS slots,
      coalesce(sum(amount_units) FILTER (WHERE state<>'paid' AND account_id=?),0)::text AS personal,
      coalesce(sum(amount_units) FILTER (WHERE state<>'paid'),0)::text AS total
      FROM chain_payouts WHERE network=? AND state IN ('checking','approval','queued','sending','sent','paid')
        AND (state='paid' OR id<>?)`).get(q.since, accountId, accountId, network.id, q.included ? q.inFlight : '');
    if (!holds || Number(holds.completed) !== q.completed) return fail(503, safeUnavailable);
    const slots = max(0n, q.slots - BigInt(holds.slots)), { day, left } = this.shareRoom(q, limits);
    const casino = min(q.casinoLeft, q.surplus, left) - BigInt(holds.total), remaining = min(q.playerLeft - BigInt(holds.personal), casino);
    const minimum = max(limits.minUnits, q.minimum), maximum = min(limits.maxUnits, q.maximum, day);
    return { minimum, maximum, casino, day, slots: Number(slots), left: slots && min(remaining, maximum) >= minimum ? remaining : 0n };
  }

  /** What the share of the cabinet lets all players withdraw in 24 hours, and what is left of it. */
  private shareRoom(q: SafeSnapshot, limits: ChainPayoutLimits) {
    const day = chainShareDay(limits.casinoShare!, q.balance, q.paid);
    return { day, left: max(0n, day - q.paid) };
  }

  /** What all players may withdraw in 24 hours now, for the owner's report: the share and every ceiling above it, by the last read of the wallet. */
  private casinoDay(network: ChainNetwork, limits: ChainPayoutLimits, balances: Record<string, unknown>, paid: bigint) {
    const settings = network.payout!, held = Object.values(balances);
    if (limits.casinoShare === null) return String(settings.casinoDailyUnits);
    const left = this.state(network).safe.view?.left;
    if (!held.length || !left) return null;
    // The module knows a payout from its block on, the service from its last confirmation on.
    const day = chainShareDay(limits.casinoShare, held.reduce<bigint>((sum, units) => sum + BigInt(String(units)), 0n), max(paid, left.casinoDay - left.casinoLeft));
    return String(min(day, settings.casinoDailyUnits, left.casinoDay));
  }

  /** The module's limits as the owner's card last showed them (ChainLimits): null before the first read, undefined without a Safe. */
  private moduleLimits(network: ChainNetwork) {
    return network.payout?.safe ? this.state(network).safe.view?.limits ?? null : undefined;
  }

  /** The owner changes a limit in the cabinet (ChainLimits.set): it holds from the next request on, and the owner is written to about it. */
  async setLimit(actorId: string, value: unknown) {
    await this.store.ready;
    const { change, replayed } = await this.store.limits.set(actorId, value, network => this.moduleLimits(network));
    if (!replayed) {
      if (change.name === 'deposit-min') this.store.poolsDue();
      this.alert(change.network, 'limit-changed', { name: change.name, before: change.beforeUnits, after: change.units },
        `Chain gateway limit ${change.name}${change.network && ' on ' + change.network}: ${change.beforeUnits} -> ${change.units} units`, false, change.id);
      // A changed limit may be a thief in the cabinet: the message about it does not wait in memory. Unsaved, it is retried with the others.
      await this.store.flush().catch(() => {});
    }
    return { ...change, replayed };
  }

  // Payouts share one window across all networks, tokens and recipients. In Safe mode the payout module also has its own execution clock
  // and counts the same holds in safeRoom(); the smaller count applies. Without the setting nothing is admitted or signed.
  private get directLimit() {
    const limit = this.config.playerDailyWithdrawals;
    return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
  }

  /** How many withdrawals the player is told fit in 24 hours: the service's number, or the module's when its last read limits allow fewer. */
  private dailyWithdrawals(network: ChainNetwork) {
    const module = network.payout?.safe ? this.state(network).safe.view?.limits?.withdrawals : undefined;
    return module ? Math.min(module, this.directLimit) : this.directLimit;
  }

  private async directSlots(accountId: string, now: number, includePending: boolean) {
    const row = await this.db.prepare(`SELECT count(*) AS taken FROM chain_payouts WHERE account_id=? AND (
      (state='paid' AND ended_at>?) OR state IN ('sending','sent')
      ${includePending ? "OR state IN ('checking','approval','queued')" : ''})`).get(accountId, now - DAY);
    return Math.max(0, this.directLimit - Number(row!.taken));
  }

  /** Takes new requests: nothing blocks it and it has a coin to pay. */
  private accepts(network: ChainNetwork, stops: Map<string, unknown>) {
    return !this.block(network, stops.has(network.id)) && !this.atBudget(network) && payoutTokens(network).length > 0;
  }

  /**
   * The networks of `open` the player's money came in by (25.12.2026). Each network has a casino wallet of its own, filled by its own
   * deposits: money goes out where it came in, or one wallet runs dry while another one fills up. Asked only when there is a choice.
   */
  private async homes(accountId: string, open: ChainNetwork[]): Promise<Set<string>> {
    if (open.length < 2) return new Set();
    const rows = await this.db.prepare(HOME_NETWORKS_SQL).all(accountId);
    return new Set(rows.map(row => String(row.network)).filter(id => open.some(n => n.id === id)));
  }

  /**
   * The limits and the room of one network for the player now. full: the casino's side of it pays the largest withdrawal of the settings, so a
   * player whose money came in by it needs no other network. A wallet with less, or a payout key short of the coin for the fees, leaves the
   * choice to the player.
   */
  private async reading(network: ChainNetwork, accountId: string, now: number) {
    const [limits, used, casino, q, gas] = await Promise.all([this.store.limits.payout(network), this.used(network, now, accountId), this.used(network, now),
      this.inTime(this.safeSnapshot(network, accountId)),
      this.db.prepare('SELECT gas_wei FROM chain_payout_networks WHERE network=? AND gas_wei IS NOT NULL').get(network.id)]);
    const room = q ? await this.safeRoom(network, accountId, q, limits) : null, left = network.payout!.casinoDailyUnits - casino;
    return { limits, used, casino, q, room, full: min(left, room ? min(room.casino, room.maximum) : left) >= limits.maxUnits
      && (!gas || BigInt(String(gas.gas_wei)) >= network.payout!.lowGasWei) };
  }

  /** A provider that hangs counts as silent, or it would hold back the networks that answered: the game server waits 17 seconds for all. */
  async inTime<T>(answer: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new CryptoError(503, safeUnavailable)), this.answerMs); });
    try { return await Promise.race([answer, late]); } finally { clearTimeout(timer); }
  }

  /**
   * Refuses a request for a network the money did not come in by while one it came in by pays in full. The form shows the same (player). A
   * network does not hold a request below its own minimum: a balance smaller than that would never leave the club.
   */
  private async refuseElsewhere(network: ChainNetwork, accountId: string, units: bigint, now: number, stops: Map<string, unknown>) {
    const open = this.config.networks.filter(n => this.accepts(n, stops)), home = await this.homes(accountId, open);
    if (!home.size || home.has(network.id)) return;
    const own = open.filter(n => home.has(n.id));
    const held = await Promise.all(own.map(async n => {
      if (units < (await this.store.limits.payout(n)).minUnits) return false;
      return this.reading(n, accountId, now).then(r => r.full && units >= (r.room?.minimum ?? 0n), error => {
        // Silent now: it may well pay in a minute.
        if (error instanceof CryptoError && error.status === 503) return true;
        throw error;
      });
    }));
    if (held.includes(true)) fail(409, `Выбери сеть, из которой пришло пополнение: ${own.map(n => n.name).join(', ')}.`);
  }

  /** Payouts of the player and the networks open to the player, with what is left of the player's 24 hours. */
  async player(accountId: string): Promise<ChainPayoutsSnapshot> {
    await this.store.ready;
    if (!gameAccountId(accountId)) fail(400, 'Неверный аккаунт.');
    const enabled = chainGatewayAvailable(this.config, accountId), stops = enabled ? await this.stops() : new Map(), now = this.now();
    const directSlots = enabled && this.config.networks.some(n => n.payout) ? await this.directSlots(accountId, now, true) : 0;
    const open = enabled ? this.config.networks.filter(n => this.accepts(n, stops)) : [], home = await this.homes(accountId, open);
    // One network whose providers are silent does not close the others, and the player still sees the payouts under way. All of them silent
    // is no answer at all.
    const read = await Promise.all(open.map(network => this.reading(network, accountId, now).catch(error => {
      if (error instanceof CryptoError && error.status === 503) return null;
      throw error;
    })));
    // The same rule as refuseElsewhere: the money goes out by a network it came in by while one of them pays in full or is only silent.
    const homeOnly = open.some((n, i) => home.has(n.id) && (!read[i] || read[i]!.full)), offered = (n: ChainNetwork) => !homeOnly || home.has(n.id);
    if (open.length && !read.some(Boolean)) fail(503, safeUnavailable);
    const networks: ChainPayoutsSnapshot['networks'] = [];
    for (const [i, network] of open.entries()) {
      if (!read[i]) continue;
      const settings = network.payout!, tokens = payoutTokens(network).map(t => t.symbol as 'USDC' | 'USDT'), { limits, used, casino, q, room } = read[i]!;
      // In Safe mode the module's count and the service's own (playerDailyWithdrawals): the smaller one.
      const withdrawalsLeft = room ? Math.min(room.slots, directSlots) : directSlots;
      const left = withdrawalsLeft ? min(limits.playerDailyUnits - used, settings.casinoDailyUnits - casino, room?.left ?? limits.playerDailyUnits) : 0n;
      const sender = (await this.db.prepare(ONLY_SENDER_SQL).get(accountId, network.id, network.id))?.sender;
      networks.push({ id: network.id, name: network.name, tokens, minUnits: String(room?.minimum ?? limits.minUnits),
        maxUnits: String(room?.maximum ?? limits.maxUnits), dailyUnits: String(q ? min(limits.playerDailyUnits, q.playerDay, room?.day ?? q.playerDay) : limits.playerDailyUnits),
        leftUnits: String(max(0n, left)), manualApproval: this.autoLimit(network) < limits.minUnits, dailyWithdrawals: this.dailyWithdrawals(network), withdrawalsLeft,
        ...(isTestNetwork(network.id, network.chainId) ? { test: true } : {}), ...(sender ? { depositSender: showAddress(network.id, String(sender)) } : {}),
        ...(offered(network) ? {} : { offered: false as const }) });
    }
    // The form opens on the first one: where the money came by, when it pays anything now.
    const place = (n: ChainPayoutsSnapshot['networks'][number]) => (n.offered === false ? 4 : 0) + (n.leftUnits === '0' ? 2 : 0) + (home.has(n.id) ? 0 : 1);
    networks.sort((a, b) => place(a) - place(b));
    const rows = await this.db.prepare('SELECT * FROM chain_payouts WHERE account_id=? ORDER BY created_at DESC,id LIMIT 50').all(accountId);
    // Queued payouts the money of deposits that are not final keeps waiting (DEPOSIT_COVERED_SQL), and whether that money will become final
    // by itself: a rolled back deposit or one of a network no longer in the settings waits for the owner, so no time is promised then.
    const waiting = new Set(rows.some(row => row.state === 'queued') ? (await this.db.prepare(`SELECT p.id FROM chain_payouts p
      WHERE p.account_id=? AND p.state='queued' AND NOT ${DEPOSIT_COVERED_SQL('p')}`).all(accountId)).map(row => String(row.id)) : []);
    const review = waiting.size > 0 ? await this.depositReview(accountId) : null;
    return { enabled: enabled && networks.length > 0, networks,
      payouts: rows.map(row => this.playerView(row, waiting.has(String(row.id)) ? review ?? 'wait' : null)) };
  }

  /**
   * Whether money of the player's deposits that are not final will stay so until the owner acts: a credited deposit that rolled back and
   * is not closed ('lost'), or one still provisional on a network no longer in the settings ('review': nobody checks its finality any more).
   */
  private async depositReview(accountId: string) {
    const configured = this.config.networks.map(n => n.id);
    const row = await this.db.prepare(`SELECT f.state FROM chain_deposit_finality f JOIN chain_deposits d ON d.id=f.id WHERE f.account_id=? AND d.state='credited'
      AND (f.state='rolled_back' OR (f.state='provisional' AND cardinality(?::text[])>0 AND NOT (f.network=ANY(?::text[]))))
      ORDER BY f.state DESC LIMIT 1`).get(accountId, configured, configured);
    return row ? row.state === 'rolled_back' ? 'lost' as const : 'review' as const : null;
  }

  /** The player cancels only a payout that was never signed and whose transfer the chain did not show. */
  private cancellable(row: DatabaseRow) {
    return CANCELLABLE.includes(String(row.state)) && Number(row.round) === 0 && (row.evidence === null || row.evidence === undefined);
  }

  /**
   * depositWait: this queued payout waits for money of deposits that are not final (DEPOSIT_COVERED_SQL), and the player is told so:
   * 'wait' when that money becomes final by itself, 'lost' when the chain dropped a deposit and the owner decides, 'review' when the owner
   * has to act first for another reason (depositReview).
   */
  private playerView(row: DatabaseRow, depositWait: 'wait' | 'lost' | 'review' | null = null): ChainPayoutView {
    // While the owner's cancel transaction is on its way, the player sees the payout as being sent, without that transaction's hash.
    const cancelling = row.cancel_requested_at !== null && row.cancel_requested_at !== undefined && (row.state === 'sending' || row.state === 'sent');
    const state = cancelling ? 'sending' : PLAYER_STATE[String(row.state) as ChainPayoutState] ?? 'processing';
    const name = this.config.networks.find(n => n.id === row.network)?.name ?? String(row.network);
    const hash = ['sent', 'paid', 'failed'].includes(String(row.state)) && !cancelling ? row.final_hash ?? row.seen_hash : null;
    // A cancel needs a search of the payout's chain first. While that chain cannot be searched, «Отменить» is not offered at all.
    const locked = this.cancellable(row) && typeof this.payoutNetwork(row) === 'string';
    return { id: String(row.id), network: String(row.network), networkName: name, token: String(row.symbol) as 'USDC' | 'USDT',
      address: showAddress(String(row.network), String(row.address)), units: String(row.amount_units), state,
      text: locked ? PLAYER_LOCKED : depositWait && row.state === 'queued'
        ? depositWait === 'lost' ? CHAIN_PAYOUT_DEPOSIT_LOST_TEXT : depositWait === 'review' ? CHAIN_PAYOUT_DEPOSIT_REVIEW_TEXT : CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT
        : row.state === 'cancelled' && row.end_reason === 'deposit' ? CHAIN_PAYOUT_DEPOSIT_CANCELLED_TEXT : CHAIN_PAYOUT_TEXT[state],
      cancellable: this.cancellable(row) && !locked, txHash: hash === null || hash === undefined ? null : String(hash),
      createdAt: Number(row.created_at), endedAt: time(row.ended_at) };
  }

  /** Amounts requested on the network in the last 24 hours whose money was not returned: of one player, or of all. */
  private async used(network: ChainNetwork, now: number, accountId?: string) {
    const row = await this.db.prepare(`SELECT coalesce(sum(amount_units),0)::text AS units FROM chain_payouts WHERE network=? AND created_at>?
      AND state NOT IN ('rejected','cancelled','failed')${accountId ? ' AND account_id=?' : ''}`).get(...[network.id, now - DAY, ...(accountId ? [accountId] : [])]);
    return BigInt(String(row?.units ?? '0'));
  }

  /** Amounts signed on the network in the last 24 hours (sending, sent and paid, by the time of signing): of one player, or of all. */
  private async sent(network: ChainNetwork, now: number, accountId?: string) {
    const row = await this.db.prepare(`SELECT coalesce(sum(amount_units),0)::text AS units FROM chain_payouts WHERE network=? AND signed_at>?
      AND state IN ('sending','sent','paid')${accountId ? ' AND account_id=?' : ''}`).get(...[network.id, now - DAY, ...(accountId ? [accountId] : [])]);
    return BigInt(String(row?.units ?? '0'));
  }

  /**
   * Addresses that are never a payout destination: ours, the network's contracts, every deposit address the gateway gave out (every
   * version, old and current, of every account), and the deposit addresses of the requesting account itself up to the next version, which
   * the gateway can give out at any time (the first one when the cashier opens, the next one when the owner freezes a deposit). Versions are
   * numbered per account across networks (ChainDepositStore.ensureAddress), so the next one follows the highest on any network.
   */
  private async forbidden(network: ChainNetwork, address: string, accountId: string) {
    const top = Number((await this.db.prepare('SELECT coalesce(max(version),0) AS top FROM chain_addresses WHERE account_id=?')
      .get(accountId))?.top ?? 0);
    const own = Array.from({ length: top + 2 }, (_, version) => depositAddressOn(network, accountId, version));
    const safe = network.payout?.safe ? [network.payout.safe.module, this.signer?.address] : [];
    const ours = [...safe, network.factory, network.payout?.treasury, network.sweep?.treasury, this.config.gasPayer, '0x' + '0'.repeat(40),
      ...network.tokens.map(t => t.contract), forwarderLogicOn(network), ...own];
    if (ours.includes(address)) return true;
    return !!await this.db.prepare('SELECT 1 FROM chain_addresses WHERE address=? LIMIT 1').get(address);
  }

  /** The same for the casino's own money (casino.ts): one of our addresses, or a deposit address of a player. */
  ownAddress(network: ChainNetwork, address: string, accountId: string) { return this.forbidden(network, address, accountId); }

  /** The finalized block of the network now, from the first provider that answers: the chain is searched for the payout from it. */
  private async startBlock(network: ChainNetwork) {
    const rpc = this.rpc(network);
    for (const role of ROLES) {
      try { return (await rpc[role].finalized()).number; } catch (error) { if (!(error instanceof ChainRpcError)) throw error; }
    }
    return fail(503, 'Сеть сейчас не отвечает. Попробуй через минуту.');
  }

  /**
   * A new payout from the player's browser: { id, network, token, address, amountUnits }. The id makes it idempotent: the same request
   * again returns the same payout, another request with a used id is refused. The amount is reserved at once; the checks follow.
   * fundUnits: the part the player has in the games (server/cash), which the game server already took from there. It is posted in the same
   * transaction that reserves the payout, so a refused request never posts it. The game server alone names it, never the browser.
   */
  async create(accountId: string, value: unknown, fundUnits: bigint = 0n): Promise<ChainPayoutView> {
    await this.store.ready;
    if (!gameAccountId(accountId)) fail(400, 'Неверный аккаунт.');
    if (!chainGatewayAvailable(this.config, accountId)) fail(503, 'Вывод криптовалютой пока не подключён для этого аккаунта.');
    const v = value as Record<string, unknown>;
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'address,amountUnits,id,network,token'
      || !gameAccountId(v.id) || typeof v.network !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(v.network) || (v.token !== 'USDC' && v.token !== 'USDT')
      || !nileUnits(v.amountUnits)) fail(400, 'Некорректная заявка на вывод.');
    const id = v.id as string, network = this.network(v.network), now = this.now();
    // A repeated request answers with the payout it made, also after the network was closed for new ones.
    const prior = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id);
    if (prior) {
      if (prior.account_id !== accountId) fail(409, 'Номер заявки уже использован.');
      return this.replay(accountId, prior, v);
    }
    await this.refuseVoided(id, accountId);
    const stops = await this.stops();
    if (this.block(network, stops.has(network.id)) || this.atBudget(network)) fail(503, 'Вывод в этой сети сейчас недоступен.');
    const settings = network.payout!, limits = await this.store.limits.payout(network), token = payoutTokens(network).find(t => t.symbol === v.token);
    if (!token) fail(400, 'Эта монета не выводится в выбранной сети.');
    const address = this.recipient(network, v.address);
    if (await this.forbidden(network, address, accountId)) fail(400, 'На этот адрес вывести нельзя. Укажи адрес своего кошелька.');
    const units = BigInt(v.amountUnits as string);
    if (units < limits.minUnits) fail(400, `Минимальная сумма вывода ${payoutUsd(limits.minUnits, 'up')} USD.`);
    if (units > limits.maxUnits) fail(400, `Максимальная сумма одного вывода ${payoutUsd(limits.maxUnits, 'down')} USD.`);
    if (fundUnits < 0n || fundUnits % UNITS_PER_CENT || fundUnits >= units + UNITS_PER_CENT) fail(400, 'Некорректная заявка на вывод.');
    await this.refuseElsewhere(network, accountId, units, now, stops);
    const raw = tokenUnits(units, token!.decimals);
    const key = JSON.stringify([accountId, 'chain-payout', network.id, token!.symbol, address, String(units)]);
    const createdBlock = await this.startBlock(network);
    const quote = await this.safeSnapshot(network, accountId);
    const created = await this.wallet.chainPayoutLedger(async ledger => {
      const row = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=? FOR UPDATE').get(id);
      if (row) return false;
      // The player may have dropped the request while it was on its way here: the void and the request meet under the ledger lock.
      await this.refuseVoided(id, accountId);
      if (await ledger.operation(id)) fail(409, 'Номер заявки уже использован.');
      const open = await this.db.prepare(`SELECT count(*) FILTER (WHERE state IN ('checking','approval','queued','sending','sent')) AS open,
        count(*) FILTER (WHERE created_at>?) AS recent FROM chain_payouts WHERE account_id=?`).get(now - DAY, accountId);
      if (Number(open?.open) >= MAX_OPEN_PER_PLAYER) fail(409, 'Уже есть три незавершённых вывода. Дождись их завершения.');
      if (Number(open?.recent) >= MAX_REQUESTS_PER_DAY) fail(429, 'Слишком много заявок на вывод за сутки. Попробуй завтра.');
      const room = quote ? await this.safeRoom(network, accountId, quote, limits) : null;
      // The service's own count (playerDailyWithdrawals) always holds; in Safe mode the module's count too.
      const direct = await this.directSlots(accountId, this.now(), true), slots = room ? Math.min(room.slots, direct) : direct;
      if (!slots) fail(409, 'Достигнуто максимальное количество выводов за 24 часа.');
      if (room) {
        if (!room.left) fail(409, 'Вывод в этой сети сейчас недоступен.');
        if (units < room.minimum) fail(400, `Минимальная сумма вывода ${payoutUsd(room.minimum, 'up')} USD.`);
        if (units > room.maximum) fail(400, `Максимальная сумма одного вывода ${payoutUsd(room.maximum, 'down')} USD.`);
        if (units > room.left) fail(409, `Превышен суточный лимит вывода в этой сети. Сейчас можно вывести до ${payoutUsd(room.left, 'down')} USD.`);
      }
      // Rolling 24 hours on this network; payouts whose money came back do not count.
      const player = await this.used(network, now, accountId), casino = await this.used(network, now);
      if (player + units > limits.playerDailyUnits) {
        const left = limits.playerDailyUnits - player;
        fail(409, `Превышен суточный лимит вывода в этой сети. Сейчас можно вывести до ${payoutUsd(left > 0n ? left : 0n, 'down')} USD.`);
      }
      if (casino + units > settings.casinoDailyUnits) fail(409, 'Суточный лимит выводов в этой сети исчерпан. Попробуй позже или выбери другую сеть.');
      if (fundUnits) await ledger.fromGames(accountId, id, fundUnits);
      if (await ledger.available(accountId) < units) fail(409, 'Недостаточно денег на доступном балансе.');
      await ledger.reserve(accountId, id, key, String(units), { network: network.id, currency: token!.symbol.toLowerCase(),
        address: showAddress(network.id, address), payAmount: coin(raw, token!.decimals), txHash: '' });
      await this.db.prepare(`INSERT INTO chain_payouts(id,account_id,network,chain_id,token,symbol,decimals,address,amount_units,raw_amount,state,
        next_check_at,created_block,created_at,updated_at,treasury) VALUES (?,?,?,?,?,?,?,?,?,?,'checking',?,?,?,?,?)`).run(id, accountId, network.id, network.chainId,
        token!.contract, token!.symbol, token!.decimals, address, String(units), raw.toString(), now, String(createdBlock), now, now, settings.treasury);
      return true;
    });
    const row = (await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!;
    if (!created) return this.replay(accountId, row, v);
    this.log(`Chain gateway payout ${id} on ${network.id}: accepted, ${units} units reserved`);
    return this.playerView(row);
  }

  /** The typed address of a withdrawal in the form the service keeps, or the refusal that says what is wrong with it. */
  private recipient(network: ChainNetwork, typed: unknown): string {
    const destination = typedAddress(network, typed);
    if ('fault' in destination) {
      return fail(400, destination.fault === 'checksum' ? 'В адресе ошибка: не сходится контрольная сумма. Скопируй адрес из своего кошелька заново.'
        : isTron(network) ? 'Адрес в сети TRON начинается с T и содержит 34 символа. Скопируй его из своего кошелька.'
          : 'Адрес должен начинаться с 0x и содержать 40 символов 0-9 и a-f.');
    }
    return destination.address;
  }

  /**
   * Whether the player's money may go to this wallet without a code from a letter (server/payoutConfirmation.ts): the player confirmed it before,
   * or the request has already made its payout (a repeat after a lost answer). The wallet the deposits came from is no exception: whoever holds
   * a stolen session can pay a little from their own wallet first, and the money of the player need not come from deposits (a credit of the owner).
   */
  async addressKnown(accountId: string, value: unknown): Promise<{ known: boolean }> {
    await this.store.ready;
    const v = value as Record<string, unknown>;
    if (!gameAccountId(accountId)) fail(400, 'Неверный аккаунт.');
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'address,id,network' || !gameAccountId(v.id)
      || typeof v.network !== 'string') fail(400, 'Некорректная заявка на вывод.');
    const network = this.network(v.network), address = this.recipient(network, v.address);
    if (await this.db.prepare(`SELECT 1 FROM chain_payouts WHERE id=? AND account_id=? AND network=? AND address=?
      UNION ALL SELECT 1 FROM chain_payout_addresses WHERE account_id=? AND tron=? AND address=? LIMIT 1`)
      .get(v.id, accountId, network.id, address, accountId, isTron(network), address)) return { known: true };
    return { known: false };
  }

  /** The player confirmed the wallet with a code from a letter: from now on addressKnown answers yes for it. */
  async confirmAddress(accountId: string, value: unknown): Promise<{ known: true }> {
    await this.store.ready;
    const v = value as Record<string, unknown>;
    if (!gameAccountId(accountId)) fail(400, 'Неверный аккаунт.');
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'address,network' || typeof v.network !== 'string') {
      fail(400, 'Некорректная заявка на вывод.');
    }
    const network = this.network(v.network), address = this.recipient(network, v.address);
    await this.db.prepare('INSERT INTO chain_payout_addresses(account_id,tron,address,confirmed_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING')
      .run(accountId, isTron(network), address, this.now());
    return { known: true };
  }

  /** What the payout `id` took from the games: the game server closes its own side of the transfer by this, not by what it asked for. */
  async funded(id: string) { return this.wallet.chainPayoutLedger(ledger => ledger.funded(id)); }

  private async refuseVoided(id: string, accountId: string) {
    const voided = await this.db.prepare('SELECT account_id FROM chain_payout_voids WHERE id=?').get(id);
    if (voided) fail(409, voided.account_id === accountId ? VOIDED : 'Номер заявки уже использован.');
  }

  /**
   * «Не отправлять заявку»: the player drops a request whose answer was lost. A request that made a payout is answered with that payout and
   * nothing is voided; otherwise the id is recorded as void and a request with it is refused from now on, also one still on its way here.
   * Runs under the ledger lock like the request itself, so the two never cross. Voiding the same id again answers the same.
   */
  async voidRequest(accountId: string, requestId: unknown): Promise<ChainPayoutVoid> {
    await this.store.ready;
    if (!gameAccountId(accountId) || !gameAccountId(requestId)) fail(400, 'Некорректная заявка на вывод.');
    const id = requestId as string, now = this.now();
    const payout = await this.wallet.chainPayoutLedger(async () => {
      const row = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=? FOR UPDATE').get(id);
      if (row) {
        if (row.account_id !== accountId) fail(409, 'Номер заявки уже использован.');
        return row;
      }
      const voided = await this.db.prepare('SELECT account_id FROM chain_payout_voids WHERE id=?').get(id);
      if (voided) {
        if (voided.account_id !== accountId) fail(409, 'Номер заявки уже использован.');
        return null;
      }
      await this.db.prepare('INSERT INTO accounts(id) VALUES (?) ON CONFLICT DO NOTHING').run(accountId);
      await this.db.prepare('INSERT INTO chain_payout_voids(id,account_id,created_at) VALUES (?,?,?)').run(id, accountId, now);
      return null;
    });
    if (payout) return { voided: false, payout: this.playerView(payout) };
    this.log(`Chain gateway payout request ${id}: voided by the player`);
    return { voided: true, payout: null };
  }

  private replay(accountId: string, row: DatabaseRow, v: Record<string, unknown>) {
    const destination = typedAddress({ chainId: Number(row.chain_id) }, v.address);
    const same = row.account_id === accountId && row.network === v.network && row.symbol === v.token && String(row.amount_units) === v.amountUnits
      && 'address' in destination && destination.address === row.address;
    if (!same) fail(409, 'Номер заявки уже использован для другого вывода.');
    return this.playerView(row);
  }

  /** The player takes back a payout never signed; the money returns to the available balance. */
  async cancel(accountId: string, payoutId: unknown): Promise<ChainPayoutView> {
    await this.store.ready;
    if (!gameAccountId(accountId) || !gameAccountId(payoutId)) fail(400, 'Некорректная заявка на вывод.');
    const id = payoutId as string;
    const before = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id);
    if (!before || before.account_id !== accountId) return fail(404, 'Вывод не найден.');
    if (before.state === 'cancelled') return this.playerView(before);
    // The scan runs outside the ledger lock. Recheck state, evidence and signing round under the lock below.
    const checked = this.cancellable(before);
    if (checked) {
      const network = this.payoutNetwork(before);
      if (typeof network === 'string') return fail(409, PLAYER_LOCKED);
      let allowed = false;
      try {
        allowed = await this.unsignedRefundAllowed(network, before);
      } catch (error) {
        if (error instanceof ScanDeferred) {
          // «Через несколько минут» only while the background search runs for the network; a stopped one needs the owner first.
          if (error.cause === 'range' && await this.searchStopped(network)) fail(409, PLAYER_LOCKED);
          fail(503, error.cause === 'budget' ? PLAYER_BUSY : error.cause === 'finality' ? PLAYER_NOT_FINAL : PLAYER_STILL_CHECKING);
        }
        if (error instanceof ChainRpcError) fail(503, PLAYER_NO_NETWORK);
        throw error;
      }
      if (!allowed) fail(409, 'Похожий перевод уже есть в сети. Деньги остаются в резерве до проверки администратором.');
    }
    const now = this.now();
    await this.wallet.chainPayoutLedger(async ledger => {
      const row = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=? FOR UPDATE').get(id);
      if (!row || row.account_id !== accountId) fail(404, 'Вывод не найден.');
      if (row!.state === 'cancelled') return;
      if (!CANCELLABLE.includes(String(row!.state))) fail(409, 'Вывод уже отправляется или завершён, отменить его нельзя.');
      if (!checked || !this.cancellable(row!)) fail(409, 'Перевод по этому выводу уже отправлялся в сеть. Отменить его нельзя: решение примет администратор.');
      await this.end(ledger, id, 'cancelled', 'player', now);
    });
    this.log(`Chain gateway payout ${id}: cancelled by the player`);
    return this.playerView((await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!);
  }

  /**
   * Returns the money of a payout not in flight; the caller holds the ledger lock and the payout row. Without `round` only a payout never
   * signed and without evidence; with it, one the chain was searched for at that round and found unpaid (ChainScan clean).
   */
  private async end(ledger: ChainPayoutLedger, id: string, state: 'rejected' | 'cancelled', reason: string, now: number,
    extra: { checks?: string; round?: number } = {}) {
    const changed = await this.db.prepare(`UPDATE chain_payouts SET state=?,end_reason=?,checks=coalesce(?,checks),ended_at=?,next_check_at=?,updated_at=?
      WHERE id=? AND state IN ('checking','approval','queued') AND ((round=0 AND evidence IS NULL) OR round=?)`)
      .run(state, reason, extra.checks ?? null, now, now, now, id, extra.round ?? -1);
    if (changed.changes) await ledger.refund(id);
    return changed.changes > 0;
  }

  // ---------------------------------------------------------------- owner

  private command(actorId: string, value: unknown, keys: string) {
    const v = value as Record<string, unknown>;
    if (!gameAccountId(actorId) || !v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== keys) {
      fail(400, 'Некорректный запрос владельца.');
    }
    const reason = typeof v.reason === 'string' ? v.reason.trim() : '';
    if (!gameAccountId(v.commandId) || reason.length < 5 || reason.length > 500 || /[\x00-\x1f\x7f]/.test(reason)) fail(400, 'Некорректный запрос владельца.');
    return { v, reason, commandId: v.commandId as string };
  }

  /**
   * The network of a payout as the settings have it now, or why its chain cannot be searched: the gateway is off ('off'), or no network
   * of that id and chain id is in the settings ('missing'). Money of a payout is never returned without that search, so it stays reserved.
   */
  private payoutNetwork(row: DatabaseRow): ChainNetwork | 'off' | 'missing' {
    if (!this.config.enabled) return 'off';
    const network = this.config.networks.find(n => n.id === row.network);
    return network && network.chainId === Number(row.chain_id) ? network : 'missing';
  }

  /** The network of a payout for an owner's action that checks the chain; the owner hears what to change when there is none. */
  private chainOf(row: DatabaseRow) {
    const network = this.payoutNetwork(row);
    if (network === 'off') fail(409, OWNER_GATEWAY_OFF);
    if (network === 'missing') fail(409, OWNER_NETWORK_GONE);
    return network as ChainNetwork;
  }

  /** A failed or deferred search of the chain for the owner, in words; other errors pass. */
  private async ownerScanError(network: ChainNetwork, error: unknown): Promise<never> {
    if (error instanceof ScanDeferred) {
      const stopped = error.cause === 'range' ? await this.searchStopped(network) : null;
      if (stopped) fail(409, stopped === 'halted' ? OWNER_HALTED : OWNER_FACTORY);
      fail(503, error.cause === 'budget' ? OWNER_BUSY : error.cause === 'finality' ? OWNER_NOT_FINAL : OWNER_STILL_CHECKING);
    }
    if (error instanceof ChainRpcError) fail(503, OWNER_NO_NETWORK);
    throw error;
  }

  /**
   * Why the background search (advanceScans) does not run for the network now, so a search it was to shorten never gets shorter by
   * itself: the scanner halted the network ('halted'), or the check of the chain id, the factory and the casino wallet failed and waits
   * for its hourly retry ('factory'). Null while it runs, or only waits for a provider or the budget.
   */
  private async searchStopped(network: ChainNetwork): Promise<'halted' | 'factory' | null> {
    const chain = await this.db.prepare('SELECT halted_reason FROM chain_networks WHERE network=?').get(network.id);
    if (chain && chain.halted_reason !== null) return 'halted';
    // A factory of the old build stops only the signing of new payouts: the background search goes on.
    const state = this.states.get(network.id);
    return state?.wait?.reason === 'factory' && !this.legacyFactory(state) ? 'factory' : null;
  }

  /** A provider error the owner hears of by its kind (failedFault) and, when known, the provider's role (failedRole). */
  private chainError(message: string, fault: ProviderFault, role?: Role) {
    const error = new ChainRpcError(message);
    this.failedFault.set(error, fault);
    if (role) this.failedRole.set(error, role);
    return error;
  }

  /**
   * Both providers must be serving the requested chain before an apparent absence of transfers can release money. Someone waits for the
   * answer, so the search is bounded (scan with `inline`) for a payout the background search follows; evidence sends the payout to the owner.
   * Throws ChainRpcError (the provider is tagged in failedRole) or ScanDeferred.
   */
  private async refundScan(network: ChainNetwork, row: DatabaseRow) {
    // A cancel or a rejection never spends the last of the day's requests: deposits and payouts already signed need them.
    if (this.store.budgetUsedPercent(network) >= 100) throw new ScanDeferred('budget');
    const rpc = this.rpc(network);
    const ids = await Promise.all(ROLES.map(role => rpc[role].chainId()));
    const wrong = ROLES.find((_, i) => ids[i] !== network.chainId || ids[i] !== Number(row.chain_id));
    if (wrong) throw this.chainError('Unexpected payout chain', 'wrong-chain', wrong);
    const scan = await this.search(network, row, this.followed(row));
    if (scan.evidence && this.cancellable(row)) {
      await this.toOwner(network, row, 'transfer', { kind: 'transfer', txHash: scan.evidence.hash, block: Number(scan.evidence.block) },
        ['checking', 'queued', 'approval']);
    }
    return scan;
  }

  /** After a restore even round zero can have a matching transfer. Keep the reservation for the owner's reconciliation. */
  private async unsignedRefundAllowed(network: ChainNetwork, row: DatabaseRow) {
    const scan = await this.refundScan(network, row);
    return !scan.evidence && !scan.paid && !scan.pending;
  }

  /**
   * The owner approves a payout waiting for a decision, or rejects one not in flight (the money returns). A payout with signed attempts
   * or with evidence is rejected only after the chain shows none of its transfers and none of its attempts can still run.
   * Idempotent per command: the same command is answered as done. { commandId, payoutId, playerId, reason }.
   */
  async decide(actorId: string, action: 'approve' | 'reject', value: unknown) {
    await this.store.ready;
    const { v, reason, commandId } = this.command(actorId, value, 'commandId,payoutId,playerId,reason');
    if (!gameAccountId(v.payoutId) || !gameAccountId(v.playerId)) fail(400, 'Некорректный запрос владельца.');
    const id = v.payoutId as string, now = this.now();
    const before = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id);
    if (!before || before.account_id !== v.playerId) fail(404, 'Вывод не найден.');
    const settled = action === 'reject' && before!.decision_id !== commandId && CANCELLABLE.includes(String(before!.state))
      ? await this.settle(before!) : undefined;
    const network = this.config.networks.find(n => n.id === before!.network);
    // The destination is checked again: an address may have become a deposit address of the gateway since the request.
    const forbidden = action === 'approve' && network ? await this.forbidden(network, String(before!.address), String(before!.account_id)) : false;
    const replayed = await this.wallet.chainPayoutLedger(async ledger => {
      const row = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=? FOR UPDATE').get(id);
      if (!row || row.account_id !== v.playerId) fail(404, 'Вывод не найден.');
      if (row!.decision_id === commandId) {
        const same = row!.decided_by === actorId && row!.decision_reason === reason
          && (action === 'approve' ? row!.approval === 'owner' : row!.end_reason === 'owner');
        if (!same) fail(409, 'Номер действия уже использован с другими параметрами.');
        return true;
      }
      if (action === 'approve') {
        if (row!.state !== 'approval') fail(409, 'Вывод уже обработан или ещё проверяется. Обнови список.');
        if (forbidden) fail(409, 'На этот адрес выводить нельзя: это адрес шлюза или адрес пополнения. Отклони вывод, деньги вернутся игроку.');
        await this.db.prepare(`UPDATE chain_payouts SET state='queued',approval='owner',decision_id=?,decided_by=?,decided_at=?,decision_reason=?,
          next_check_at=?,updated_at=? WHERE id=? AND state='approval'`).run(commandId, actorId, now, reason, now, now, id);
        await ledger.state(id, 'queued');
      } else {
        if (!CANCELLABLE.includes(String(row!.state))) fail(409, 'Вывод уже отправляется или завершён, отклонить его нельзя.');
        if (settled === undefined || Number(row!.round) !== settled || row!.evidence !== before!.evidence) fail(409, 'Вывод изменился во время проверки. Обнови список и повтори.');
        await this.db.prepare('UPDATE chain_payouts SET decision_id=?,decided_by=?,decided_at=?,decision_reason=? WHERE id=?').run(commandId, actorId, now, reason, id);
        if (!await this.end(ledger, id, 'rejected', 'owner', now, this.cancellable(row!) ? {} : { round: settled })) fail(409, 'Вывод изменился во время проверки. Обнови список и повтори.');
      }
      return false;
    });
    if (!replayed) this.log(`Chain gateway payout ${id}: ${action === 'approve' ? 'approved' : 'rejected'} by the owner (command ${commandId})`);
    const row = (await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!;
    return { payout: this.ownerRow(row), replayed };
  }

  /** Payouts of the player not in flight, whose money can still return, the newest first. */
  async returnable(accountId: string): Promise<DatabaseRow[]> {
    await this.store.ready;
    return this.db.prepare('SELECT * FROM chain_payouts WHERE account_id=? AND state=ANY(?::text[]) ORDER BY created_at DESC,id DESC').all(accountId, CANCELLABLE);
  }
  /** For a write-off (ChainWriteOff): the chain shows no transfer of the payout, as before an owner's rejection. Answers with what it checked. */
  async checkReturn(row: DatabaseRow): Promise<CheckedPayout> { return { round: await this.settle(row), evidence: row.evidence }; }
  /**
   * The money of a payout returns for the write-off of a deposit that disappeared. The caller holds the ledger lock and checked the payout
   * with checkReturn. False when the payout changed since, also when a search found a transfer of it meanwhile (evidence): then the whole
   * write-off must not happen.
   */
  async returnForDeposit(ledger: ChainPayoutLedger, id: string, accountId: string, checked: CheckedPayout) {
    const row = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=? FOR UPDATE').get(id);
    if (!row || row.account_id !== accountId || Number(row.round) !== checked.round || row.evidence !== checked.evidence) return false;
    const ended = await this.end(ledger, id, 'cancelled', 'deposit', this.now(), this.cancellable(row) ? {} : { round: checked.round });
    if (ended) this.log(`Chain gateway payout ${id}: cancelled with the write-off of a deposit that disappeared`);
    return ended;
  }

  /** The signing round checked before owner rejection, including round zero. */
  private async settle(row: DatabaseRow): Promise<number> {
    const network = this.chainOf(row);
    let scan: ChainScan;
    try {
      scan = await this.refundScan(network, row);
    } catch (error) { return this.ownerScanError(network, error); }
    if (scan.paid) {
      fail(409, `Перевод этого вывода есть в сети: ${scan.paid.attempt.hash}. Деньги игроку не вернуть. Отметь вывод выплаченным с этим хешем.`);
    }
    if (scan.pending) fail(409, 'Транзакция этого вывода ещё может пройти в сети. Отклонить вывод можно, когда её номер займёт другая окончательная транзакция.');
    if (scan.evidence) {
      fail(409, `В сети есть перевод из кошелька казино на этот адрес на эту сумму: ${scan.evidence.hash}. Если это выплата этого вывода, отметь его выплаченным.`);
    }
    return Number(row.round);
  }

  /**
   * The owner marks a payout paid by a transaction on the chain: { commandId, payoutId, playerId, txHash, reason }. Accepted only when both
   * providers have it final with an exact Transfer of the casino wallet to the payout's address for its amount, and no other payout used
   * it; the reserve then goes to the casino. For a payout not in flight (after a restore, a foreign nonce or a receipt without the transfer).
   */
  async markPaid(actorId: string, value: unknown) {
    await this.store.ready;
    const { v, reason, commandId } = this.command(actorId, value, 'commandId,payoutId,playerId,reason,txHash');
    const txHash = typeof v.txHash === 'string' ? v.txHash.toLowerCase() : '';
    if (!gameAccountId(v.payoutId) || !gameAccountId(v.playerId) || !/^0x[0-9a-f]{64}$/.test(txHash)) fail(400, 'Некорректный запрос владельца.');
    const id = v.payoutId as string;
    const done = await this.db.prepare('SELECT * FROM chain_payout_commands WHERE command_id=?').get(commandId);
    if (done) {
      if (done.payout_id === id && done.action === 'mark-paid' && done.tx_hash === txHash && done.actor_id === actorId && done.reason === reason) {
        return { payout: this.ownerRow((await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!), replayed: true };
      }
      fail(409, 'Номер действия уже использован с другими параметрами.');
    }
    const before = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id);
    if (!before || before.account_id !== v.playerId) fail(404, 'Вывод не найден.');
    if (!CANCELLABLE.includes(String(before!.state))) fail(409, 'Отметить выплаченным можно только вывод, который не отправляется и не завершён.');
    if (await this.db.prepare(`SELECT 1 FROM chain_payout_txs WHERE hash=? AND payout_id<>? UNION ALL SELECT 1 FROM chain_payouts WHERE id<>?
      AND (final_hash=? OR seen_hash=?) LIMIT 1`).get(txHash, id, id, txHash, txHash)) fail(409, 'Эта транзакция уже относится к другому выводу.');
    const network = this.chainOf(before!), rpc = this.rpc(network), token = String(before!.token);
    let receipts: (SweepReceipt | null)[], heads: { number: bigint }[];
    try {
      receipts = await Promise.all(ROLES.map(role => rpc[role].receipt(txHash, token, RECEIPT_LOGS, [TRANSFER_TOPIC])));
      heads = await Promise.all(ROLES.map(role => rpc[role].finalized()));
    } catch (error) {
      if (error instanceof ChainRpcError) fail(503, OWNER_NO_NETWORK);
      throw error;
    }
    const [a, b] = receipts, final = min(...heads!.map(h => h.number));
    if (!a || !b || !sameReceipt(a, b)) fail(409, 'Оба провайдера сети должны знать эту транзакцию и описывать её одинаково.');
    if (a!.blockNumber > final) fail(409, 'Транзакция ещё не окончательна. Повтори позже.');
    const senders = await this.senders(network, before!);
    if (!a!.status || !a!.logs.some(log => senders.some(s => exactTransfer(log, token, s, String(before!.address), BigInt(String(before!.raw_amount)))))) {
      fail(409, 'В этой транзакции нет перевода из кошелька казино на адрес вывода ровно на сумму вывода.');
    }
    const now = this.now(), fee = a!.gasUsed * a!.effectiveGasPrice + (a!.l1Fee ?? 0n);
    try {
      await this.wallet.chainPayoutLedger(async ledger => {
        const row = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=? FOR UPDATE').get(id);
        if (!row || !CANCELLABLE.includes(String(row.state)) || Number(row.round) !== Number(before!.round)) fail(409, 'Вывод изменился во время проверки. Обнови список и повтори.');
        await this.db.prepare(`UPDATE chain_payouts SET state='paid',final_hash=?,final_block=?,gas_used=?,fee_wei=?,end_reason='owner-mark',ended_at=?,
          next_check_at=?,updated_at=? WHERE id=?`).run(txHash, a!.blockNumber, a!.gasUsed, fee, now, now, now, id);
        await this.db.prepare(`INSERT INTO chain_payout_commands(command_id,payout_id,action,tx_hash,actor_id,reason,created_at) VALUES (?,?,'mark-paid',?,?,?,?)`)
          .run(commandId, id, txHash, actorId, reason, now);
        await ledger.finish(id, txHash);
      });
    } catch (error) {
      if (uniqueViolation(error)) fail(409, 'Эта транзакция уже относится к другому выводу.');
      throw error;
    }
    this.log(`Chain gateway payout ${id} on ${network.id}: marked paid by the owner (command ${commandId})`);
    return { payout: this.ownerRow((await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!), replayed: false };
  }

  /**
   * The owner cancels a payout signed over PAYOUT_STUCK_ALERT_MS ago and still not in a block: { commandId, payoutId, playerId, reason }.
   * The worker signs a zero-value transfer of the casino wallet to itself at the payout's nonce at a higher price; the money returns once
   * that transfer is final, no attempt of the payout has a receipt and the chain shows no transfer of the payout. If one of the payout's
   * own transfers wins the nonce instead, the payout is paid as usual.
   */
  async cancelStuck(actorId: string, value: unknown) {
    await this.store.ready;
    const { v, reason, commandId } = this.command(actorId, value, 'commandId,payoutId,playerId,reason');
    if (!gameAccountId(v.payoutId) || !gameAccountId(v.playerId)) fail(400, 'Некорректный запрос владельца.');
    const id = v.payoutId as string;
    const done = await this.db.prepare('SELECT * FROM chain_payout_commands WHERE command_id=?').get(commandId);
    if (done) {
      if (done.payout_id === id && done.action === 'cancel-stuck' && done.actor_id === actorId && done.reason === reason) {
        return { payout: this.ownerRow((await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!), replayed: true };
      }
      fail(409, 'Номер действия уже использован с другими параметрами.');
    }
    const before = await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id);
    if (!before || before.account_id !== v.playerId) fail(404, 'Вывод не найден.');
    if (before!.state !== 'sending') fail(409, 'Отменить можно только отправленный вывод, который ещё не попал в блок.');
    if (before!.cancel_requested_at !== null) fail(409, 'Отмена этого вывода уже запрошена.');
    const now = this.now();
    if (now - Number(before!.signed_at) < PAYOUT_STUCK_ALERT_MS) fail(409, 'Вывод отправлен меньше часа назад. Подожди: он может пройти сам.');
    const network = this.chainOf(before!);
    if (this.remoteSigner && this.remote.refused) fail(409, 'Подписать отмену сейчас нельзя: '
      + (this.remoteSigner.kind === 'turnkey' ? 'Turnkey' : 'запасной сервер подписи') + ' отказал в подписи. Исправь причину и возобнови вывод в карточке сети.');
    // Safe mode: the payout was sent by a payout key the owner has replaced since (setPayer). Only that key can sign at its nonce.
    if (network.payout?.safe && this.signer && !this.signerBroken && before!.sender !== null && this.signer.address !== this.nonceOwner(before!)) {
      fail(409, 'Подписать отмену сейчас нельзя: ' + SAFE_OLD_KEY_TEXT);
    }
    if (!network.payout || !this.signer || this.signerBroken || this.signer.address !== this.nonceOwner(before!)
      || network.payout.treasury !== before!.treasury
      || Number(before!.chain_id) !== network.chainId) fail(409, 'Подписать отмену сейчас нельзя: ключ или настройки кошелька казино этой сети не совпадают с выводом.');
    let written: boolean;
    try {
      written = await this.write(network, async () => {
        const changed = await this.db.prepare(`UPDATE chain_payouts SET cancel_requested_at=?,next_check_at=?,updated_at=? WHERE id=? AND state='sending'
          AND cancel_requested_at IS NULL`).run(now, now, now, id);
        if (!changed.changes) return false;
        await this.db.prepare(`INSERT INTO chain_payout_commands(command_id,payout_id,action,tx_hash,actor_id,reason,created_at) VALUES (?,?,'cancel-stuck',NULL,?,?,?)`)
          .run(commandId, id, actorId, reason, now);
        return true;
      });
    } catch (error) {
      if (!uniqueViolation(error)) throw error;
      written = false;
    }
    if (!written) fail(409, 'Вывод изменился. Обнови список и повтори.');
    this.log(`Chain gateway payout ${id} on ${network.id}: cancel requested by the owner (command ${commandId})`);
    return { payout: this.ownerRow((await this.db.prepare('SELECT * FROM chain_payouts WHERE id=?').get(id))!), replayed: false };
  }

  /** The owner lifts a stop after investigating a transaction of the casino wallet that was not ours. { commandId, network, stopSeq, reason }. */
  async resume(actorId: string, value: unknown) {
    await this.store.ready;
    const { v, reason, commandId } = this.command(actorId, value, 'commandId,network,reason,stopSeq');
    if (typeof v.network !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(v.network) || !Number.isSafeInteger(v.stopSeq) || (v.stopSeq as number) < 1) {
      fail(400, 'Некорректный запрос владельца.');
    }
    const networkId = v.network as string, stopSeq = v.stopSeq as number, now = this.now();
    const replayed = await this.db.transaction(async () => {
      const done = await this.db.prepare('SELECT network,stop_seq,actor_id,reason FROM chain_payout_resumes WHERE command_id=?').get(commandId);
      if (done) {
        if (done.network === networkId && Number(done.stop_seq) === stopSeq && done.actor_id === actorId && done.reason === reason) return true;
        fail(409, 'Номер действия уже использован с другими параметрами.');
      }
      this.network(networkId);
      const state = await this.db.prepare('SELECT stopped_reason,stop_seq FROM chain_payout_networks WHERE network=? FOR UPDATE').get(networkId);
      if (!state || state.stopped_reason === null) fail(409, 'Вывод в сети уже работает. Обнови состояние шлюза.');
      if (Number(state!.stop_seq) !== stopSeq) fail(409, 'Вывод остановлен заново. Обнови состояние шлюза и проверь новую причину.');
      await this.db.prepare('UPDATE chain_payout_networks SET stopped_reason=NULL,stopped_at=NULL,next_nonce=NULL,updated_at=? WHERE network=? AND stop_seq=?')
        .run(now, networkId, stopSeq);
      await this.db.prepare('INSERT INTO chain_payout_resumes(command_id,network,stop_seq,stopped_reason,actor_id,reason,created_at) VALUES (?,?,?,?,?,?,?)')
        .run(commandId, networkId, stopSeq, state!.stopped_reason, actorId, reason, now);
      return false;
    }, { lockKey: 'chain-payout:' + networkId });
    if (!replayed) {
      this.states.delete(networkId);
      // A refusal of the remote signer is lifted with the stop; nothing is signed before a new check passes (step). A check still running
      // is dropped.
      if (this.remoteSigner) this.signerEpoch++;
      if (this.remoteSigner && this.remote.refused) {
        this.remote = { ...this.remote, ready: false, probeAt: 0, refused: null, outage: null };
        this.round = { at: null, proven: new Set() };
      }
      this.alert(networkId, 'payout-resume', { seq: stopSeq, reason }, `Chain gateway payouts on ${networkId} resumed by the owner (command ${commandId})`, false, commandId);
    }
    return { network: networkId, stopSeq, resumed: true, replayed };
  }

  private ownerRow(row: DatabaseRow, depositWait?: Set<string>): ChainPayoutRow {
    const hash = row.final_hash ?? row.seen_hash;
    return { id: String(row.id), network: String(row.network), playerId: String(row.account_id), token: String(row.symbol),
      address: showAddress(String(row.network), String(row.address)), units: String(row.amount_units), state: String(row.state) as ChainPayoutState,
      approval: row.approval === null ? null : String(row.approval) as 'auto' | 'owner', review: parse<ChainPayoutReview[]>(row.review, []),
      checks: parse<ChainPayoutChecks>(row.checks, {}), txHash: hash === null || hash === undefined ? null : String(hash),
      endReason: row.end_reason === null ? null : String(row.end_reason), createdAt: Number(row.created_at), endedAt: time(row.ended_at),
      signed: Number(row.round) > 0, evidence: row.evidence === null || row.evidence === undefined ? null : parse<ChainPayoutEvidence | null>(row.evidence, null),
      cancelRequestedAt: time(row.cancel_requested_at),
      ...(depositWait ? { depositWait: row.state === 'queued' && depositWait.has(String(row.id)) } : {}),
      ...(row.deposited === undefined ? {} : { deposited: parse<NonNullable<ChainPayoutRow['deposited']>>(row.deposited, { from: '0', total: '0', unknown: '0' }) }) };
  }

  /**
   * Whether this payout may leave without money of deposits that are not final (DEPOSIT_COVERED_SQL). Otherwise it would carry money of
   * a deposit credited at the safe block that may still disappear: it waits and goes on by itself once enough deposits are final (owner
   * decision of 17.12.2026). A rolled back deposit keeps it waiting until the owner closes it (ChainDepositStore.resolveRollback).
   */
  private async depositsFinal(payoutId: string) {
    const row = await this.db.prepare(`SELECT ${DEPOSIT_COVERED_SQL('p')} AS ok FROM chain_payouts p WHERE p.id=?`).get(payoutId);
    return row?.ok === true;
  }

  /** Adds payouts to the owner's report: per network, the queue, balances, limits used, and the payouts waiting for a decision. */
  async decorate(status: ChainGatewayStatus): Promise<ChainGatewayStatus> {
    await this.store.ready;
    const db = this.db, now = this.now();
    const data = await db.transaction(async () => ({
      queue: await db.prepare(`SELECT network,state,count(*) AS n,coalesce(sum(amount_units),0)::text AS units FROM chain_payouts
        WHERE state IN ('checking','approval','queued') GROUP BY network,state`).all(),
      inflight: await db.prepare(`SELECT p.*,(SELECT count(*) FROM chain_payout_txs t WHERE t.payout_id=p.id AND t.round=p.round) AS attempts
        FROM chain_payouts p WHERE state IN ('sending','sent')`).all(),
      networks: await db.prepare('SELECT * FROM chain_payout_networks').all(),
      used: await db.prepare(`SELECT network,coalesce(sum(amount_units),0)::text AS units FROM chain_payouts WHERE created_at>?
        AND state NOT IN ('rejected','cancelled','failed') GROUP BY network`).all(now - DAY),
      sent: await db.prepare(`SELECT network,coalesce(sum(amount_units),0)::text AS units FROM chain_payouts WHERE signed_at>?
        AND state IN ('sending','sent','paid') GROUP BY network`).all(now - DAY),
      paid: await db.prepare("SELECT network,sum(amount_units)::text AS units FROM chain_payouts WHERE state='paid' AND ended_at>? GROUP BY network").all(now - DAY),
      approvals: await db.prepare(`SELECT p.*,${DEPOSITED_SQL} AS deposited FROM chain_payouts p WHERE state='approval' ORDER BY created_at,id LIMIT ${ROWS}`).all(),
      approvalTotal: await db.prepare("SELECT count(*) AS n FROM chain_payouts WHERE state='approval'").get(),
      recent: await db.prepare(`SELECT * FROM chain_payouts ORDER BY created_at DESC,id LIMIT ${ROWS}`).all(),
      // Queued payouts that wait for deposits credited at the safe block to become final (depositsFinal).
      depositWait: await db.prepare(`SELECT p.id,p.network FROM chain_payouts p WHERE p.state='queued' AND NOT ${DEPOSIT_COVERED_SQL('p')}`).all(),
    }), { readOnly: true });
    const waiting = new Set(data.depositWait.map(r => String(r.id)));
    const open = new Set([...data.queue, ...data.inflight].map(r => String(r.network)));
    const saved = new Map(data.networks.map(r => [String(r.network), r])), used = new Map(data.used.map(r => [String(r.network), String(r.units)]));
    const paid = new Map(data.paid.map(r => [String(r.network), BigInt(String(r.units))]));
    const sent = new Map(data.sent.map(r => [String(r.network), String(r.units)]));
    const limits = new Map<string, ChainPayoutLimits>();
    for (const n of this.config.networks) if (n.payout) limits.set(n.id, await this.store.limits.payout(n));
    const networks = this.config.networks.filter(n => n.payout || n.payoutError || open.has(n.id)).map((network): ChainPayoutNetworkStatus => {
      const settings = network.payout, row = saved.get(network.id), state = this.states.get(network.id), held = limits.get(network.id);
      const stopped = !!row && row.stopped_reason !== null, blocked = this.block(network, stopped);
      const count = (s: string) => Number(data.queue.find(q => q.network === network.id && q.state === s)?.n ?? 0);
      const inflight = data.inflight.find(r => r.network === network.id);
      const balances = parse<Record<string, string>>(row?.balances, {});
      const outage = this.remoteSigner && !this.remote.refused ? this.remote.outage : null;
      const wait = state?.budgetSince !== undefined && !inflight && this.atBudget(network)
        ? { reason: 'budget' as const, since: state.budgetSince }
        : outage && !blocked ? { reason: 'signer' as const, since: outage.since }
          : state?.wait && now < state.wait.until + 20_000 ? { reason: state.wait.reason, since: state.wait.since } : null;
      const reason = stopped ? String(row!.stopped_reason) : '', refusal = refusalOf(reason);
      return {
        id: network.id, name: network.name, enabled: !blocked, block: blocked?.block ?? null, blockDetail: blocked?.detail ?? null,
        treasury: settings?.treasury ?? null, signer: this.signer?.kind ?? null, risk: settings?.risk ?? null, symbol: settings?.symbol ?? '',
        stop: stopped ? { seq: Number(row!.stop_seq), reason, at: time(row!.stopped_at), ...(refusal ? { signer: refusal.cause, signerKind: refusal.kind } : {}),
          ...(row!.pause_seq !== null && row!.pause_seq !== undefined && Number(row!.pause_seq) === Number(row!.stop_seq) ? { pause: {
            state: String(row!.pause_state) as ChainPayoutSafePause['state'], cause: row!.pause_cause === null ? null : String(row!.pause_cause),
            txHash: row!.pause_hash === null ? null : String(row!.pause_hash), nonce: row!.pause_nonce === null ? null : Number(row!.pause_nonce),
            at: Number(row!.pause_at) } } : {}) } : null, wait,
        balances: { tokens: Object.entries(balances).map(([token, units]) => ({ token, units: String(units) })),
          gasWei: row && row.gas_wei !== null && row.treasury === settings?.treasury ? String(row.gas_wei) : null,
          lowGasWei: settings ? String(settings.lowGasWei) : null, checkedAt: time(row?.balances_at) },
        queue: { checking: count('checking'), approval: count('approval'), queued: count('queued'),
          queuedUnits: String(data.queue.filter(q => q.network === network.id && q.state === 'queued').reduce((sum, q) => sum + BigInt(String(q.units)), 0n)),
          inflight: inflight ? { id: String(inflight.id), nonce: Number(inflight.nonce), attempts: Number(inflight.attempts),
            txHash: inflight.seen_hash === null ? null : String(inflight.seen_hash), signedAt: time(inflight.signed_at), seenBlock: time(inflight.seen_block),
            cancelRequestedAt: time(inflight.cancel_requested_at), payout: this.ownerRow(inflight, waiting) } : null,
          depositWait: data.depositWait.filter(r => r.network === network.id).length },
        limits: settings && held ? { minUnits: String(held.minUnits), maxUnits: String(held.maxUnits), playerDailyUnits: String(held.playerDailyUnits),
          casinoDailyUnits: String(settings.casinoDailyUnits), autoApproveUnits: String(this.autoLimit(network)), riskReviewScore: settings.riskReviewScore,
          casinoUsedUnits: used.get(network.id) ?? '0', casinoSentUnits: sent.get(network.id) ?? '0',
          casinoShareUnits: held.casinoShare === null ? null : String(held.casinoShare), casinoDayUnits: this.casinoDay(network, held, balances, paid.get(network.id) ?? 0n) } : null,
        safe: this.safeStatus(network),
      };
    });
    const remote = this.remoteSigner, standby = this.standby, server = [remote, standby].find(s => s?.kind === 'server');
    const daily = server && this.config.networks.filter(n => n.payout?.safe).flatMap(n => {
      const use = server.dailyUse?.(n.chainId);
      return use ? [{ network: n.id, ...use }] : [];
    });
    const signer: ChainPayoutSignerStatus | null = this.signer ? { kind: this.signer.kind, organizationId: remote?.organizationId ?? null,
      probe: remote ? this.remote.last : null,
      outage: remote && this.remote.outage ? { cause: this.remote.outage.cause, since: this.remote.outage.since, retryAt: this.remote.outage.until } : null,
      refused: remote ? this.remote.refused : null,
      ...(standby ? { standby: { kind: 'server', address: checksumAddress(standby.address), probe: this.reserve.probe, gas: this.standbyNetworks()
        .filter(n => this.reserve.gas.has(n.id)).map(n => ({ network: n.id, wei: String(this.reserve.gas.get(n.id)), lowWei: String(n.payout!.lowGasWei),
          ...(isTron(n) ? { address: showAddress(n.id, standby.address) } : {}) })) } } : {}),
      ...(daily ? { daily } : {}),
      ...(remote ? { chains: this.probeChains(remote).map(chainId => ({ chainId, at: this.probed.get(chainId) ?? null })) } : {}) } : null;
    const payouts: ChainPayoutStatus = { networks, approvals: data.approvals.map(r => this.ownerRow(r, waiting)), approvalTotal: Number(data.approvalTotal?.n ?? 0),
      recent: data.recent.map(r => this.ownerRow(r, waiting)), sanctions: this.checks.sanctions.status(), signer };
    return { ...status, payouts, limits: await this.store.limits.status(n => this.moduleLimits(n)) };
  }

  // ---------------------------------------------------------------- worker

  stop() { this.stopped = true; }

  private state(network: ChainNetwork | string): NetworkState {
    const id = typeof network === 'string' ? network : network.id;
    let state = this.states.get(id);
    if (!state) {
      state = { wait: null, retryAt: 0, verifiedSeq: null, balancesAt: 0, watchAt: 0, scanAt: 0, tokenRetry: new Map(), legacy: null,
        safe: { status: 'unchecked', cause: null, at: null, nextAt: 0, alertAt: 0, view: null } };
      this.states.set(id, state);
    }
    return state;
  }

  private alert(network: ChainNetwork | string, code: ChainAlertCode, params: Record<string, string | number>, message: string, gated: boolean, subject?: string) {
    const id = typeof network === 'string' ? network : network.id;
    this.store.report({ network: id, code, params, ...(subject === undefined ? {} : { subject }) }, message, gated);
  }

  private onceToday(network: ChainNetwork, code: ChainAlertCode, subject = '') {
    const key = network.id + '|' + code + '|' + subject, day = chainUtcDay(this.now());
    if (this.dailyAlerts.get(key) === day) return false;
    this.dailyAlerts.set(key, day);
    return true;
  }

  private wait(network: ChainNetwork, reason: ChainPayoutWait, ms: number) {
    const state = this.state(network), now = this.now();
    state.wait = { reason, since: state.wait?.reason === reason ? state.wait.since : now, until: now + ms };
  }

  private write<T>(network: ChainNetwork, run: () => Promise<T>) {
    return this.db.transaction(run, { lockKey: 'chain-payout:' + network.id });
  }

  /** The network's providers; each request is counted against the scanner's daily budget as kind 'payout'. */
  rpc(network: ChainNetwork): PayoutRpcs {
    let raw = this.clients.get(network.id);
    if (!raw) { raw = this.rpcs(network); this.clients.set(network.id, raw); }
    const wrap = (role: Role): PayoutRpc => {
      const rpc = raw![role], m = <T>(run: () => Promise<T>) => this.store.meter(network, role, run, 'payout').catch(error => {
        if (error instanceof ChainRpcError) this.failedRole.set(error, role);
        throw error;
      });
      return {
        chainId: () => m(() => rpc.chainId()), finalized: () => m(() => rpc.finalized()), code: a => m(() => rpc.code(a)),
        call: (to, data, from) => m(() => rpc.call(to, data, from)), fees: type => m(() => rpc.fees(type)), nonce: (a, tag) => m(() => rpc.nonce(a, tag)),
        balance: a => m(() => rpc.balance(a)), estimateGas: (from, to, data) => m(() => rpc.estimateGas(from, to, data)),
        send: (bytes, hash) => m(() => rpc.send(bytes, hash)), transaction: hash => m(() => rpc.transaction(hash)),
        receipt: (hash, contract, logs, topics) => m(() => rpc.receipt(hash, contract, logs, topics)),
        blockNumber: () => m(() => rpc.blockNumber()), transfers: filter => m(() => rpc.transfers(filter)),
        ...(rpc.reference ? { reference: () => m(() => rpc.reference!()) } : {}), ...(rpc.energy ? { energy: (owner: string) => m(() => rpc.energy!(owner)) } : {}),
        ...(rpc.failed ? { failed: (hash: string) => m(() => rpc.failed!(hash)) } : {}),
      };
    };
    return { primary: wrap('primary'), secondary: wrap('secondary') };
  }

  /** One step for every network with a payout block or an open payout; errors of one network do not stop the others. */
  async step(): Promise<void> {
    await this.store.ready;
    if (this.stopped || !this.config.enabled) return;
    this.announce();
    // The remote signer's check runs beside the networks' work, never in front of it: a transfer already signed is sent again and its
    // receipt read while the signer is asked, however slowly it answers. Only the signing of a new payout waits for the check (stepNetwork).
    const check = this.remoteSigner ? this.signerCheck() : undefined;
    if (this.standby) this.reserveCheck ??= this.standbyCheck()
      .catch(() => this.log('Chain gateway reserve payout signer: the check failed unexpectedly; it is repeated in an hour'))
      .finally(() => { this.reserveCheck = null; });
    if (this.hitWaits.size) {
      const waiting = await this.db.prepare(`SELECT id FROM chain_payouts WHERE id = ANY(?::text[]) AND state IN ('checking','queued') AND round=0
        AND evidence IS NULL`).all([...this.hitWaits.keys()]);
      const kept = new Set(waiting.map(row => String(row.id))), now = this.now();
      for (const [id, w] of [...this.hitWaits]) {
        if (!kept.has(id)) this.hitWaits.delete(id);
        // Gated: at most every ten minutes per payout while it waits, also while another payout of the network is in flight.
        else if (now - w.since >= HIT_WAIT_ALERT_MS) {
          this.alert(w.network, 'payout-hit-wait', { payout: id, check: w.check, cause: w.cause }, `Chain gateway payout ${id} on ${w.network}: check `
            + `${w.check} refuses it, but the chain search before the refund is put off since ${new Date(w.since).toISOString()} (${w.cause}); `
            + 'the reserve stays and the search is repeated', true, id);
        }
      }
    }
    const open = new Map((await this.db.prepare(`SELECT network,bool_or(state='queued') AS queued FROM chain_payouts
      WHERE state IN ('checking','approval','queued','sending','sent') GROUP BY network`).all()).map(row => [String(row.network), row.queued === true]));
    await Promise.all([check, ...this.config.networks.filter(n => n.payout || open.has(n.id)).map(network => this.stepNetwork(network, open.get(network.id) === true, check)
      .catch(error => {
        const detail = error instanceof ChainRpcError ? error.message : 'internal error';
        this.state(network).retryAt = this.now() + PAYOUT_RETRY_MS;
        this.wait(network, 'retry', PAYOUT_RETRY_MS);
        this.alert(network, 'payout-step', { detail }, `Chain gateway payout step failed on ${network.id}: ${detail}`, true);
      }))]);
    await this.slowQueue();
  }

  /**
   * An approved payout nobody sends, whatever the reason, is told to the owner after PAYOUT_SLOW_MS: most waits are quiet, and the owner who
   * approved it takes it for sent. The time runs while the network sends nothing: payouts go one after another, so a payout behind one in
   * flight only waits for its turn. A cause the owner hears of by an alert of its own is not told twice (SLOW_TOLD, halts and blocks), nor a
   * payout a check refuses (hitWaits): that one is not going to be sent.
   */
  private async slowQueue() {
    const now = this.now(), waiting = new Map((await this.db.prepare(`SELECT DISTINCT ON (p.network) p.network,p.id,p.amount_units,p.symbol,
        count(*) OVER (PARTITION BY p.network) AS waiting FROM chain_payouts p WHERE p.state='queued' AND p.approval IS NOT NULL
        AND NOT (p.id=ANY(?::text[]))
        AND NOT EXISTS (SELECT 1 FROM chain_payouts q WHERE q.network=p.network AND q.state IN ('sending','sent'))
        AND NOT EXISTS (SELECT 1 FROM chain_networks n WHERE n.network=p.network AND n.halted_reason IS NOT NULL)
      ORDER BY p.network,p.created_at,p.id`).all([...this.hitWaits.keys()])).map(row => [String(row.network), row]));
    const signerOut = !!this.remoteSigner && !!this.remote.outage;
    const stops = waiting.size ? await this.stops() : null;
    for (const network of this.config.networks) {
      const state = this.state(network), row = waiting.get(network.id);
      if (!row || this.block(network, stops!.has(network.id))) { state.queueSince = undefined; continue; }
      state.queueSince ??= now;
      const reason: ChainPayoutWait = this.atBudget(network) ? 'budget' : signerOut ? 'signer' : state.wait?.reason ?? 'retry', id = String(row.id), day = chainUtcDay(now);
      const told = (subject: string) => this.dailyAlerts.get(`${network.id}|payout-limit|${subject}`) === day;
      if (SLOW_TOLD.has(reason) || (reason === 'limit' && (told(id) || told('casino')))) continue;
      const waited = now - state.queueSince;
      if (waited < (reason === 'deposit' ? PAYOUT_SLOW_DEPOSIT_MS : PAYOUT_SLOW_MS)) continue;
      const minutes = Math.floor(waited / MINUTE);
      this.alert(network, 'payout-slow', { payout: id, units: String(row.amount_units), token: String(row.symbol), reason, minutes, waiting: Number(row.waiting) },
        `Chain gateway payout ${id} on ${network.id}: approved and not sent for ${minutes} minutes (${reason})`, true, id);
    }
  }

  private atBudget(network: ChainNetwork) {
    return this.store.budgetUsedPercent(network) >= BUDGET_STOP_PERCENT;
  }

  private autoLimit(network: ChainNetwork) {
    const settings = network.payout;
    return !settings?.safe && this.config.autoApproveEnabled === true && settings && settings.autoApproveUnits >= settings.minUnits
      ? settings.autoApproveUnits : 0n;
  }

  private approved(network: ChainNetwork, row: DatabaseRow) {
    return row.approval === 'owner' || (row.approval === 'auto' && BigInt(row.amount_units) <= this.autoLimit(network));
  }

  // Old automatic approvals can survive a restart, a lower threshold or a shortage of tokens.
  // Recall unsigned rows even while the RPC budget is exhausted. Already signed attempts continue through follow().
  private async recallApprovals(network: ChainNetwork) {
    const limit = this.autoLimit(network);
    const rows = await this.db.prepare(`SELECT id,account_id,amount_units,symbol,approval FROM chain_payouts
      WHERE network=? AND state='queued' AND (approval IS NULL OR (approval='auto' AND amount_units>?))
      ORDER BY created_at,id LIMIT ${CHECKS_PER_STEP}`).all(network.id, String(limit));
    for (const row of rows) {
      await this.toOwner(network, row, limit === 0n || !row.approval ? 'manual' : 'amount', null, ['queued']);
    }
  }

  /** `check`: the remote signer's check of this step; a new payout is signed only after it ended (a payout in flight never waits for it). */
  private async stepNetwork(network: ChainNetwork, hasQueued: boolean, check?: Promise<void>) {
    const state = this.state(network), db = this.db;
    if (this.stopped || this.now() < state.retryAt) return;
    if (hasQueued && network.payout) await this.recallApprovals(network);
    // A network the scanner halted gets no request at all.
    const chain = await db.prepare('SELECT halted_reason,halt_seq FROM chain_networks WHERE network=?').get(network.id);
    if (chain && chain.halted_reason !== null) return;
    // Safe mode: the pause the payout key sent after a use outside the service, followed until the module shows it (or the owner is told).
    if (network.payout?.safe) await this.safeFollowPause(network);
    const inflight = await db.prepare("SELECT * FROM chain_payouts WHERE network=? AND state IN ('sending','sent')").get(network.id);
    // Leave the last part of the budget for deposits and work already signed. Never erase a separate safety pause.
    if (this.atBudget(network)) {
      state.budgetSince ??= this.now();
      if (!inflight) return;
    } else state.budgetSince = undefined;
    const seq = chain ? Number(chain.halt_seq) : 0;
    // A factory of the build before 17.12.2026 (legacy) blocks the signing of new payouts only: a payout already sending or sent is
    // followed to its end (its price raised or the owner's cancel signed as usual), so it never stays sent with the player's money reserved.
    let legacy = false;
    if (state.verifiedSeq !== seq) {
      legacy = this.legacyFactory(state, seq);
      if (!legacy) {
        if (state.wait?.reason === 'factory' && this.now() < state.wait.until) return;
        const checked = await this.verify(network, seq);
        if (!checked) return;
        legacy = checked === 'legacy';
      }
    }
    // Safe mode: the module, the Safe and the payout key on chain, at start, daily, and every SAFE_RECHECK_MS while they do not fit.
    if (network.payout?.safe) await this.checkSafe(network);
    if (inflight && Number(inflight.next_check_at) <= this.now()) await this.follow(network, inflight);
    // Also without a payout block: a payout of the network still waiting can be cancelled, and the cancel searches the chain after this.
    await this.advanceScans(network);
    if (!network.payout || this.atBudget(network)) return;
    await this.runChecks(network);
    if (this.atBudget(network)) return;
    // A refused transfer pauses its own payout only: once that payout has ended, the next one may go.
    if (state.wait?.reason === 'retry' || (state.wait?.reason === 'rejected' && !inflight)) state.wait = null;
    if (!inflight && !legacy) {
      await check;
      const stopped = (await this.stops()).has(network.id);
      const blocked = this.block(network, stopped);
      if (!blocked && !this.signingHeld && !this.safeHeld(network)
        && (!state.wait || state.wait.reason === 'tokens' || this.now() >= state.wait.until)) await this.sendNext(network);
    }
    if (!this.atBudget(network) && this.now() - state.balancesAt >= BALANCE_REFRESH_MS) await this.refreshBalances(network);
    if (!this.atBudget(network) && this.now() - state.watchAt >= WALLET_WATCH_MS) await this.watch(network);
  }

  /**
   * Both providers serve this chain, and the factory carries our code with the payout treasury as its immutable casino wallet:
   * payouts leave from the wallet sweeps fill. A factory of the build before 17.12.2026 at both providers is 'legacy': the owner hears it
   * with a cause of its own and no new payout is signed, but one already signed is still followed (stepNetwork); it is checked again after
   * PAYOUT_FACTORY_WAIT_MS. Without a payout block only the chain id is checked (an open payout is followed).
   */
  private async verify(network: ChainNetwork, seq: number): Promise<boolean | 'legacy'> {
    const rpc = this.rpc(network), state = this.state(network);
    state.legacy = null;
    const ids = await Promise.all([rpc.primary.chainId(), rpc.secondary.chainId()]);
    if (ids.some(id => id !== network.chainId)) return this.factoryFailed(network, 'chain-id');
    if (network.payout) {
      const codes = await Promise.all([rpc.primary.code(network.factory), rpc.secondary.code(network.factory)]);
      const builds = codes.map(code => factoryBuildOn(network, code, network.payout!.treasury));
      if (builds.every(build => build === 'legacy')) {
        this.factoryFailed(network, 'legacy');
        state.legacy = { seq, until: this.now() + PAYOUT_FACTORY_WAIT_MS };
        return 'legacy';
      }
      if (builds.some(build => build !== 'current')) return this.factoryFailed(network, 'factory');
    }
    state.verifiedSeq = seq;
    if (state.wait?.reason === 'factory') state.wait = null;
    return true;
  }

  /** True while the factory of the network was last found to be of the old build for this halt_seq (verify), before its next check. */
  private legacyFactory(state: NetworkState, seq?: number) {
    return !!state.legacy && (seq === undefined || state.legacy.seq === seq) && this.now() < state.legacy.until;
  }

  private factoryFailed(network: ChainNetwork, cause: 'chain-id' | 'factory' | 'legacy'): false {
    this.wait(network, 'factory', PAYOUT_FACTORY_WAIT_MS);
    this.alert(network, 'payout-factory', { cause }, `Chain gateway payouts on ${network.id} do not start: the ${cause} check failed; it is repeated hourly`,
      true, cause);
    return false;
  }

  // ---------------------------------------------------------------- Safe mode

  /**
   * Safe mode: whether the module, the Safe and the payout key fit together on chain (safeMismatch with everything), at start, every
   * SIGNER_PROBE_MS after a pass, every SAFE_RECHECK_MS while they do not fit, and PAYOUT_RETRY_MS after the
   * providers failed or disagreed. A mismatch is block 'safe' with the cause and an alert telling the owner what to fix; it writes no stop
   * and is no refusal of Turnkey: the next passing check opens the network again by itself.
   */
  private async checkSafe(network: ChainNetwork) {
    const st = this.state(network).safe, now = this.now(), sender = this.sending(network);
    if (now < st.nextAt || sender === null || this.atBudget(network)) return;
    let cause: ChainPayoutSafeCause | null;
    try { cause = await this.safeMismatch(network, sender, true); } catch (error) {
      if (!(error instanceof ChainRpcError)) throw error;
      this.safeOutage(network);
      return;
    }
    this.safeResult(network, cause, SIGNER_PROBE_MS);
    await this.checkSafeOwners(network);
  }

  /**
   * At each full check: the owners of the Safe that are no plain key (payout-safe-owner), once a day for each owner while it lasts in this
   * process, however often the check runs (every SAFE_RECHECK_MS while something else does not fit). Nothing is held for them: providers
   * that fail or disagree here leave what the check found as it is, and the next full check, with the owners, comes after PAYOUT_RETRY_MS.
   */
  private async checkSafeOwners(network: ChainNetwork) {
    let owners: { owner: string; delegate: string | null }[] | null;
    try { owners = await safeOwnersWithCode(this.safeReader(network), network.payout!.treasury); } catch (error) {
      if (!(error instanceof ChainRpcError)) throw error;
      const st = this.state(network).safe;
      st.nextAt = Math.min(st.nextAt, this.now() + PAYOUT_RETRY_MS);
      return;
    }
    for (const { owner, delegate } of owners ?? []) {
      if (!this.onceToday(network, 'payout-safe-owner', owner)) continue;
      this.alert(network, 'payout-safe-owner', { safe: network.payout!.treasury, owner, delegate: delegate ?? '' }, `Chain gateway payouts on ${network.id}: `
        + `the Safe owner ${owner} is no plain key (${delegate ? 'EIP-7702 delegation to ' + delegate : 'a contract'}); payouts go on`, false, owner);
    }
  }

  /**
   * Before a payout of a Safe network is signed: the payer, the pause, the module in the Safe and the key's rights, read again from both
   * providers (the code and the addresses of the module do not change; checkSafe reads them). False: nothing is signed now. This short
   * check confirms a passed full check, or lifts a mismatch it can see itself (SAFE_LIVE_CAUSES); a cause only the full check sees (code,
   * safe, token, safe-code, delay), a full check not made yet or one the providers did not answer waits for the next full check.
   */
  private async safeLive(network: ChainNetwork) {
    const sender = this.sending(network);
    // Read again after the answers: a full check, or the owner's resume (which forgets the state), may have ended meanwhile, and what it
    // found stands.
    const liftable = () => {
      const st = this.state(network).safe;
      return st.status === 'ok' || (st.status === 'mismatch' && st.cause !== null && SAFE_LIVE_CAUSES.has(st.cause));
    };
    if (sender === null || !liftable()) return false;
    let cause: ChainPayoutSafeCause | null;
    try { cause = await this.safeMismatch(network, sender, false); } catch (error) {
      if (!(error instanceof ChainRpcError)) throw error;
      this.safeOutage(network);
      return false;
    }
    if (!liftable()) return false;
    const st = this.state(network).safe;
    // A pass here keeps the time of the next full check; a mismatch is handled as one of checkSafe.
    this.safeResult(network, cause, st.status === 'ok' ? Math.max(0, st.nextAt - this.now()) : SIGNER_PROBE_MS);
    return cause === null;
  }

  /** The providers did not answer or disagree: signing waits (wait 'safe') and the check is repeated; a mismatch already found stands. */
  private safeOutage(network: ChainNetwork) {
    const st = this.state(network).safe;
    if (st.status !== 'mismatch') st.status = 'outage';
    st.nextAt = this.now() + PAYOUT_RETRY_MS;
    this.wait(network, 'safe', PAYOUT_RETRY_MS);
  }

  private safeResult(network: ChainNetwork, cause: ChainPayoutSafeCause | null, passMs: number) {
    const state = this.state(network), st = state.safe, now = this.now(), settings = network.payout!;
    st.at = now;
    if (!cause) {
      if (st.status === 'mismatch') this.log(`Chain gateway payouts on ${network.id}: the Safe check passes again; signing goes on`);
      st.status = 'ok'; st.cause = null; st.nextAt = now + passMs;
      if (state.wait?.reason === 'safe') state.wait = null;
      return;
    }
    const repeated = st.status === 'mismatch' && st.cause === cause && now - st.alertAt < SAFE_RECHECK_MS;
    st.status = 'mismatch'; st.nextAt = now + SAFE_RECHECK_MS;
    if (st.view && cause === 'paused') st.view.paused = true;
    if (repeated) return;
    st.cause = cause; st.alertAt = now;
    this.alert(network, 'payout-safe', { cause, module: settings.safe!.module, safe: settings.treasury, payer: this.sending(network) ?? '' },
      `Chain gateway payouts on ${network.id}: the Safe check fails (${cause}); nothing new is signed until it passes`, false, cause);
  }

  /** Safe mode: the check is still to pass (not made yet, or the providers failed): signing waits with wait 'safe'. */
  private safeHeld(network: ChainNetwork) {
    const st = network.payout?.safe ? this.state(network).safe : null;
    if (!st || st.status === 'ok') return false;
    if (st.status !== 'mismatch') this.wait(network, 'safe', Math.max(0, st.nextAt - this.now()));
    return true;
  }

  /**
   * What does not fit, read from both providers, which must give the same answers (a provider error or a disagreement throws
   * ChainRpcError: an outage, never a mismatch). `full` also reads what never changes once deployed: the module's code against the v4
   * artifact with this Safe, this token and its delay as immutables, its safe() and token(), its delay against payout.safe.delay, and code
   * at the Safe. Then, always: the Safe has enabled the module, the module's payer is the sending account, that account is no owner of
   * the Safe, the module's casino day is not above payout.casinoDailyUnits, the module is not paused.
   */
  private async safeMismatch(network: ChainNetwork, sender: string, full: boolean): Promise<ChainPayoutSafeCause | null> {
    const settings = network.payout!;
    // The same reads in the same order as the test network setup's final check (scripts/crypto-gateway/safe-setup.ts).
    return (isTron(network) ? vaultCheckCause : safeCheckCause)(this.safeReader(network), { module: settings.safe!.module, safe: settings.treasury, token: payoutTokens(network)[0],
      delay: settings.safe!.delay, sender, casinoDay: settings.casinoDailyUnits, test: TEST_CHAIN_IDS.has(network.chainId) }, full);
  }

  /** The reads of the Safe check: each one answer both providers gave alike (safeMismatch). */
  private safeReader(network: ChainNetwork): SafeCheckReader {
    const rpc = this.rpc(network);
    const both = async (read: (rpc: PayoutRpc) => Promise<string>) => {
      const answers = await Promise.all(ROLES.map(role => read(rpc[role]).catch(error => {
        // A view that reverts (no such function at that address) is an answer: it does not fit.
        if (error instanceof ChainRpcError && error.reason === 'reverted') return '0x';
        throw error;
      })));
      if (answers[0] !== answers[1]) throw new ChainRpcError('The providers disagree on the Safe payout module');
      return answers[0];
    };
    return { code: address => both(r => r.code(address)), call: (to, data) => both(r => r.call(to, data)) };
  }

  /**
   * For the owner's card, with the balances (every BALANCE_REFRESH_MS, from the primary provider): the module's payer, pause, limits and
   * what is left of them for the whole casino. A payer or pause that no longer matches the last check brings the next check forward.
   */
  private async readSafeView(network: ChainNetwork) {
    const module = network.payout!.safe!.module, rpc = this.rpc(network).primary, st = this.state(network).safe;
    try {
      const payer = addressAnswer(await rpc.call(module, MODULE_SELECTORS.payer)), paused = boolAnswer(await rpc.call(module, MODULE_SELECTORS.paused));
      const { decimals } = payoutTokens(network)[0];
      const limits = readSafeLimits(await rpc.call(module, MODULE_SELECTORS.limits), decimals), left = readSafeQuote(await rpc.call(module, safeViewQuoteCall()), decimals);
      st.view = { payer, paused, limits, left, at: this.now() };
      if (st.status === 'ok' && (payer !== this.sending(network) || paused !== false)) st.nextAt = 0;
    } catch (error) {
      if (error instanceof ChainRpcError) return;
      // Answers of something that is not the module: the check names the cause.
      st.view = null;
    }
  }

  /** The Safe part of the network's card: addresses, the last check, and what the module showed last. */
  private safeStatus(network: ChainNetwork): ChainPayoutSafeStatus | null {
    const settings = network.payout;
    if (!settings?.safe) return null;
    const st = this.state(network).safe, v = st.view;
    return {
      token: payoutTokens(network)[0].symbol, safe: settings.treasury, module: settings.safe.module, sender: this.sending(network),
      check: { status: st.status, cause: st.cause, at: st.at, nextAt: st.nextAt || null },
      view: v ? { payer: v.payer, paused: v.paused, at: v.at,
        limits: v.limits ? { minimum: String(v.limits.minimum), maximum: String(v.limits.maximum), playerDay: String(v.limits.playerDay),
          casinoDay: String(v.limits.casinoDay), reserve: String(v.limits.reserve), withdrawals: v.limits.withdrawals, singleBps: v.limits.singleBps,
          playerBps: v.limits.playerBps, casinoBps: v.limits.casinoBps } : null,
        left: v.left ? { maximum: String(v.left.maximum), casinoDay: String(v.left.casinoDay), casinoLeft: String(v.left.casinoLeft),
          surplus: String(v.left.surplus) } : null } : null,
    };
  }

  // ---------------------------------------------------------------- the chain about one payout

  /**
   * The casino wallets that may have paid a payout: the senders of its attempts, its signing treasury and the configured one. In Safe mode
   * the money leaves the Safe (the treasury); the payout key that sent the attempts holds none, so a transfer from it is never found.
   */
  private async senders(network: ChainNetwork, row: DatabaseRow) {
    const attempts = await this.db.prepare('SELECT DISTINCT sender FROM chain_payout_txs WHERE payout_id=?').all(row.id);
    return [...new Set([...attempts.map(a => String(a.sender)), row.treasury, network.payout?.treasury, network.sweep?.treasury, network.treasury]
      .filter((a): a is string => typeof a === 'string'))];
  }

  /** A transaction another payout of the database signed or was marked paid by. */
  private async explained(id: string, hash: string) {
    return !!await this.db.prepare(`SELECT 1 FROM chain_payout_txs WHERE hash=? AND payout_id<>? UNION ALL SELECT 1 FROM chain_payouts
      WHERE final_hash=? AND id<>? LIMIT 1`).get(hash, id, hash, id);
  }

  /**
   * A payout the background search follows (advanceScans): still waiting, without evidence, and either never signed or handed back after its
   * attempts of a replaced key expired (releaseExpired), a day of blocks after its request.
   */
  private followed(row: DatabaseRow) {
    return CANCELLABLE.includes(String(row.state)) && (row.evidence === null || row.evidence === undefined)
      && (Number(row.round) === 0 || String(row.review) === EXPIRED_REVIEW);
  }

  /**
   * Where the search of a payout starts: after its proven block (scanned_block) when that proof covers every casino wallet that may have
   * paid it now; otherwise at created_block. A wallet added to the settings since is searched for from the start.
   */
  private searchStart(row: DatabaseRow, senders: string[]) {
    const created = BigInt(String(row.created_block));
    if (row.scanned_block === null || row.scanned_block === undefined) return created;
    const proven = new Set(String(row.scanned_senders ?? '').split(','));
    return senders.every(s => proven.has(s)) ? max(created, BigInt(String(row.scanned_block)) + 1n) : created;
  }

  /**
   * Records that the final blocks up to `block` hold no transfer of the payout from `senders` (PAYOUT_SCAN_MIGRATION), while it waits
   * unsigned without evidence and only if no other search recorded something since `row` was read.
   */
  private async prove(row: DatabaseRow, senders: string[], block: bigint) {
    const list = [...senders].sort().join(',');
    if (!/^0x[0-9a-f]{40}(,0x[0-9a-f]{40})*$/.test(list) || block < BigInt(String(row.created_block))) return;
    const before = row.scanned_block === null || row.scanned_block === undefined ? null : String(row.scanned_block);
    const listed = row.scanned_senders === null || row.scanned_senders === undefined ? null : String(row.scanned_senders);
    if (before !== null && listed === list && block <= BigInt(before)) return;
    await this.db.prepare(`UPDATE chain_payouts SET scanned_block=?,scanned_senders=? WHERE id=? AND state IN ('checking','approval','queued')
      AND (round=0 OR review='${EXPIRED_REVIEW}') AND evidence IS NULL AND scanned_block IS NOT DISTINCT FROM ?::bigint AND scanned_senders IS NOT DISTINCT FROM ?::text`)
      .run(String(block), list, String(row.id), before, listed);
  }

  /**
   * scan() once per payout and kind at a time: callers with someone waiting (`inline`: cancels, rejections, check hits) for the same signing
   * round share the search already running and its answer, however many there are. The worker's own search (signing, following) never
   * waits for one of those, so a cancel cannot hold up a step; at most one of each kind runs for a payout.
   */
  private async search(network: ChainNetwork, row: DatabaseRow, inline: boolean): Promise<ChainScan> {
    const key = String(row.id) + (inline ? '|inline' : '|worker'), round = Number(row.round), running = this.searches.get(key);
    if (running && running.round === round) return running.done;
    const done = this.scan(network, row, inline);
    this.searches.set(key, { round, inline, done });
    try { return await done; } finally { if (this.searches.get(key)?.done === done) this.searches.delete(key); }
  }

  /**
   * Searches both providers for the payout: the receipt of every saved attempt (each without one must be unknown to both providers and its
   * nonce final on both), and every Transfer of a casino wallet of the payout to its address for exactly its amount, in ranges of
   * maxBlockRange, from created_block or after the block already proven free of it (searchStart) up to the head of each provider. Provider
   * failures are thrown: no decision is taken on a missing answer. A search that finds nothing records the final part as proven (prove).
   * `inline`: someone waits for the answer, so a search beyond its share (inlineShare) is not made (ScanDeferred); the background search
   * (advanceScans) proves the final blocks meanwhile.
   */
  private async scan(network: ChainNetwork, row: DatabaseRow, inline = false): Promise<ChainScan> {
    const rpc = this.rpc(network), id = String(row.id), token = String(row.token), address = String(row.address), raw = BigInt(String(row.raw_amount));
    const attempts = await this.db.prepare('SELECT * FROM chain_payout_txs WHERE payout_id=? ORDER BY round,attempt').all(id);
    let paid: ChainScan['paid'] = null, pending = false, evidence: ChainScan['evidence'] = null;
    const heads = await Promise.all(ROLES.map(role => rpc[role].finalized())), final = min(...heads.map(h => h.number));
    const senders = await this.senders(network, row);
    if (attempts.length) {
      const nonces = new Map<string, bigint[]>();
      for (const attempt of attempts) {
        const hash = String(attempt.hash), sender = String(attempt.sender);
        const receipts = await Promise.all(ROLES.map(role => rpc[role].receipt(hash, token, RECEIPT_LOGS, [TRANSFER_TOPIC])));
        const mined = receipts.find((r): r is SweepReceipt => r !== null);
        if (mined) {
          const holder = attempt.kind === 'transfer' && mined.status
            ? senders.find(s => mined.logs.some(log => exactTransfer(log, token, s, address, raw))) : undefined;
          if (holder) paid ??= { attempt, block: mined.blockNumber, blockHash: mined.blockHash, holder };
          else if (mined.blockNumber > final) pending = true;
          continue;
        }
        const known = await Promise.all(ROLES.map(role => rpc[role].transaction(hash)));
        const counter = counterOn(network, sender, tronTarget(String(attempt.raw)) ?? sender);
        let final2 = nonces.get(counter);
        if (!final2) { final2 = await Promise.all(ROLES.map(role => rpc[role].nonce(counter, 'finalized'))); nonces.set(counter, final2); }
        // An attempt past its deadline on chain, or a cancel, can still get into a block but pays nothing; one past its end on TRON cannot even that.
        if ((known.some(Boolean) || final2.some(n => n <= BigInt(attempt.nonce))) && !expiredAttempt(attempt, heads)) pending = true;
      }
    }
    const own = new Map(attempts.map(a => [String(a.hash), a])), range = BigInt(network.maxBlockRange);
    if (!senders.length) throw new ChainRpcError('Missing payout treasury');
    const start = this.searchStart(row, senders), created = BigInt(String(row.created_block));
    const tops = await Promise.all(ROLES.map(role => rpc[role].blockNumber()));
    const behind = ROLES.find((_, i) => tops[i] < created);
    if (behind) throw this.chainError('Provider behind payout creation', 'behind', behind);
    if (inline) this.inlineShare(network, start, min(final, ...tops), tops);
    for (const [i, role] of ROLES.entries()) {
      for (let from = start; from <= tops[i]; from += range) {
        const to = min(from + range - 1n, tops[i]);
        const logs = await rpc[role].transfers({ fromBlock: from, toBlock: to, contracts: [token], recipients: [address], senders });
        for (const log of logs) {
          const holder = log.blockNumber < from || log.blockNumber > to ? undefined : senders.find(s => exactTransfer(log, token, s, address, raw));
          if (!holder) continue;
          const attempt = own.get(log.transactionHash);
          if (attempt) {
            if (attempt.kind === 'transfer') paid ??= { attempt, block: log.blockNumber, blockHash: log.blockHash, holder };
            continue;
          }
          if (!evidence && !await this.explained(id, log.transactionHash)) evidence = { hash: log.transactionHash, block: log.blockNumber };
        }
      }
    }
    if (!paid && !evidence && this.followed(row)) await this.prove(row, senders, min(final, ...tops));
    return { paid, pending, evidence };
  }

  /**
   * Whether a search with someone waiting fits its share; throws ScanDeferred otherwise. The search runs from `start` to each provider's
   * head (`tops`). Its final part, up to `proof` (final on both providers and within both heads), is what the background search proves:
   * more than INLINE_SCAN_QUERIES ranges of it wait for that search ('range'; it is brought forward to the next step). The part after the
   * final block is never proven and is searched every time, so a long finality lag alone never defers a check; only a tail past
   * UNFINAL_SCAN_QUERIES ranges, finality stalled, does ('finality'). Past 90% of the budget the background search waits for the new day,
   * so the whole search must fit INLINE_SCAN_QUERIES ('budget').
   */
  private inlineShare(network: ChainNetwork, start: bigint, proof: bigint, tops: bigint[]) {
    const range = BigInt(network.maxBlockRange), ranges = (from: bigint, to: bigint) => to < from ? 0n : (to - from) / range + 1n;
    const share = BigInt(INLINE_SCAN_QUERIES);
    if (this.atBudget(network)) {
      if (tops.some(head => ranges(start, head) > share)) throw new ScanDeferred('budget');
      return;
    }
    if (ranges(start, proof) > share) {
      const state = this.state(network);
      state.scanAt = Math.min(state.scanAt, this.now());
      throw new ScanDeferred('range');
    }
    const tail = max(start, proof + 1n);
    if (tops.some(head => ranges(tail, head) > BigInt(UNFINAL_SCAN_QUERIES))) throw new ScanDeferred('finality');
  }

  /**
   * The background search for payouts still waiting unsigned (checking, approval, queued; see followed): it moves their
   * proven block (scanned_block) up to the final block of the network, so a cancel or a rejection only searches the few blocks after it.
   * One search covers every such payout of the network (up to ROWS, the furthest behind first) with ADVANCE_SCAN_QUERIES requests per
   * provider; one still behind continues the next step, one caught up again after ADVANCE_SCAN_MS. A transfer no payout explains sends the
   * payout to the owner, as a cancel's search would. Stops at the budget stop; after a provider failure it goes on from the last range both
   * providers answered, after PAYOUT_RETRY_MS.
   */
  private async advanceScans(network: ChainNetwork) {
    const state = this.state(network), now = this.now();
    if (this.stopped || now < state.scanAt || this.atBudget(network)) return;
    const rows = await this.db.prepare(`SELECT * FROM chain_payouts WHERE network=? AND chain_id=? AND state IN ('checking','approval','queued')
      AND (round=0 OR review='${EXPIRED_REVIEW}') AND evidence IS NULL ORDER BY coalesce(scanned_block+1,created_block),created_at,id LIMIT ${ROWS}`).all(network.id, network.chainId);
    state.scanAt = now + ADVANCE_SCAN_MS;
    if (!rows.length) return;
    const rpc = this.rpc(network), range = BigInt(network.maxBlockRange);
    try {
      const ids = await Promise.all(ROLES.map(role => rpc[role].chainId()));
      if (ids.some(chainId => chainId !== network.chainId)) throw new ChainRpcError('Unexpected payout chain');
      const heads = await Promise.all(ROLES.map(role => rpc[role].finalized()));
      const tops = await Promise.all(ROLES.map(role => rpc[role].blockNumber()));
      const final = min(...heads.map(h => h.number), ...tops);
      const items: { row: DatabaseRow; senders: string[]; start: bigint }[] = [];
      for (const row of rows) {
        const senders = await this.senders(network, row);
        const start = senders.length ? this.searchStart(row, senders) : final + 1n;
        if (start <= final) items.push({ row, senders, start });
      }
      if (!items.length) return;
      const low = min(...items.map(item => item.start)), high = min(final, low + BigInt(ADVANCE_SCAN_QUERIES) * range - 1n);
      const batch = items.filter(item => item.start <= high);
      const filter = { contracts: [...new Set(batch.map(item => String(item.row.token)))], recipients: [...new Set(batch.map(item => String(item.row.address)))],
        senders: [...new Set(batch.flatMap(item => item.senders))] };
      const found = new Map<string, { hash: string; block: bigint }>();
      // Range by range at both providers: a failure loses only the range it came in, and the next step goes on from there.
      let proven = low - 1n, failed = false;
      try {
        for (let from = low; from <= high; from += range) {
          const to = min(from + range - 1n, high);
          for (const role of ROLES) {
            if (this.stopped) return;
            for (const log of await rpc[role].transfers({ fromBlock: from, toBlock: to, ...filter })) {
              if (log.blockNumber < from || log.blockNumber > to) continue;
              for (const { row, senders, start } of batch) {
                const id = String(row.id);
                if (found.has(id) || log.blockNumber < start
                  || !senders.some(s => exactTransfer(log, String(row.token), s, String(row.address), BigInt(String(row.raw_amount))))) continue;
                if (!await this.explained(id, log.transactionHash)) found.set(id, { hash: log.transactionHash, block: log.blockNumber });
              }
            }
          }
          proven = to;
        }
      } catch (error) {
        if (!(error instanceof ChainRpcError)) throw error;
        failed = true;
      }
      for (const { row, senders, start } of batch) {
        const hit = found.get(String(row.id));
        if (hit) {
          await this.toOwner(network, row, 'transfer', { kind: 'transfer', txHash: hit.hash, block: Number(hit.block) }, ['checking', 'approval', 'queued']);
        } else if (start <= proven) await this.prove(row, senders, proven);
      }
      if (failed) state.scanAt = now + PAYOUT_RETRY_MS;
      else if (high < final) state.scanAt = now;
    } catch (error) {
      if (!(error instanceof ChainRpcError)) throw error;
      state.scanAt = now + PAYOUT_RETRY_MS;
    }
  }

  /** A payout whose own attempt carries the transfer is followed in its block to finality, then paid like any other. */
  private async adopt(network: ChainNetwork, row: DatabaseRow, paid: NonNullable<ChainScan['paid']>) {
    const now = this.now(), db = this.db, attempt = paid.attempt, id = String(row.id);
    const changed = await this.write(network, async () => {
      if (await db.prepare("SELECT 1 FROM chain_payouts WHERE network=? AND state IN ('sending','sent') AND id<>?").get(network.id, id)) return false;
      const done = await db.prepare(`UPDATE chain_payouts SET state='sent',nonce=?,treasury=?,sender=?,tx_type=?,gas_limit=?,seen_hash=?,seen_block=?,
        seen_block_hash=?,receipt_checks=0,misses=0,missed_at=NULL,next_check_at=?,updated_at=? WHERE id=? AND state IN ('checking','approval','queued','sending')`)
        .run(attempt.nonce, paid.holder, attempt.sender === paid.holder ? null : attempt.sender, attempt.tx_type, attempt.gas_limit, attempt.hash, paid.block,
          paid.blockHash, now, now, id);
      if (!done.changes) return false;
      await db.prepare(`UPDATE crypto_operations SET state='sent',detail=jsonb_set(detail::jsonb,'{txHash}',to_jsonb(?::text))::text,updated_at=?
        WHERE id=? AND state NOT IN ('finished','refunded')`).run(String(attempt.hash), now, id);
      return true;
    });
    if (changed) this.log(`Chain gateway payout ${id} on ${network.id}: an earlier attempt is in block ${paid.block}, followed to finality`);
    else this.wait(network, 'retry', PAYOUT_RETRY_MS);
  }

  /**
   * The chain shows something the database does not explain: the payout goes to the owner with it and keeps its money reserved.
   * Never paid again and never refunded by itself; the owner marks it paid with the hash, approves it again or rejects it.
   */
  private async toOwner(network: ChainNetwork, row: DatabaseRow, review: ChainPayoutReview, evidence: ChainPayoutEvidence | null, from: ChainPayoutState[]) {
    const now = this.now(), db = this.db, id = String(row.id);
    // A parallel worker may have recalled this row and the owner already approved it again.
    const recall = review === 'manual' || review === 'amount';
    const reasons: ChainPayoutReview[] = [review];
    const moved = await this.write(network, async () => {
      if (recall && await db.prepare('SELECT 1 FROM crypto_wallet_holds WHERE account_id=?').get(row.account_id)) reasons.push('hold');
      const changed = await db.prepare(`UPDATE chain_payouts SET state='approval',approval=NULL,review=?,evidence=coalesce(?,evidence),misses=0,missed_at=NULL,
        next_check_at=?,updated_at=? WHERE id=? AND state IN (${from.map(() => '?').join(',')})
        ${recall ? "AND approval IS DISTINCT FROM 'owner'" : ''}`)
        .run(JSON.stringify(reasons), evidence ? JSON.stringify(evidence) : null, now, now, id, ...from);
      if (changed.changes) await db.prepare("UPDATE crypto_operations SET state='approval',updated_at=? WHERE id=? AND state NOT IN ('finished','refunded')").run(now, id);
      return changed.changes > 0;
    });
    if (!moved) return false;
    const params = { payout: id, units: String(row.amount_units), token: String(row.symbol) };
    if (review === 'transfer') {
      this.alert(network, 'payout-found', params, `Chain gateway payout ${id} on ${network.id}: a transfer of it is on the chain without a record; waits for the owner`, false, id);
    } else if (review === 'log') {
      this.alert(network, 'payout-log', params, `Chain gateway payout ${id} on ${network.id}: the final receipt has no matching transfer log; waits for the owner`, false, id);
    } else {
      this.alert(network, 'payout-approval', { ...params, reasons: reasons.join(',') }, `Chain gateway payout ${id} on ${network.id}: waits for the owner (${reasons.join(', ')})`, false, id);
    }
    return true;
  }

  // ---------------------------------------------------------------- checks

  private token(network: ChainNetwork, contract: unknown): ChainToken | undefined {
    return payoutTokens(network).find(t => t.contract === contract);
  }

  /** Check 2: the sanctions lists. No list is allowed on test chain ids only; elsewhere lists that cannot pass an address are a failed lookup. */
  private sanctions(network: ChainNetwork, address: string): ChainPayoutCheck {
    const test = TEST_CHAIN_IDS.has(network.chainId);
    const result = this.checks.sanctions.check(address);
    if (result === true) return 'listed';
    if (!test && this.checks.sanctions.fault()) return 'failed';
    if (result === false) return 'clean';
    return result === 'skipped' && test ? 'skipped' : 'failed';
  }

  /** Check 1: the issuer's blacklist on both providers; both must answer the same, otherwise it is asked again later. A coin without a list has nothing to ask. */
  private async blacklist(network: ChainNetwork, token: ChainToken, address: string): Promise<ChainPayoutCheck> {
    if (token.blacklist === 'none') return TEST_CHAIN_IDS.has(network.chainId) ? 'skipped' : 'failed';
    if (token.blacklist === 'absent') return 'absent';
    if (!token.blacklist) return 'failed';
    const rpc = this.rpc(network), data = blacklistCall(token.blacklist, address);
    const answers = await Promise.all(ROLES.map(role => rpc[role].call(token.contract, data).then(result => {
      if (!/^0x0{63}[01]$/.test(result)) return null;
      return result.endsWith('1');
    }, error => {
      if (!(error instanceof ChainRpcError)) throw error;
      return null;
    })));
    if (answers.includes(null) || answers[0] !== answers[1]) return 'failed';
    return answers[0] ? 'listed' : 'clean';
  }

  private async runChecks(network: ChainNetwork) {
    const due = await this.db.prepare(`SELECT * FROM chain_payouts WHERE network=? AND state='checking' AND next_check_at<=?
      ORDER BY created_at,id LIMIT ${CHECKS_PER_STEP}`).all(network.id, this.now());
    for (const row of due) {
      if (this.stopped || this.atBudget(network)) return;
      await this.checkOne(network, row);
    }
  }

  private async checkOne(network: ChainNetwork, row: DatabaseRow) {
    const settings = network.payout!, id = String(row.id), address = String(row.address), now = this.now();
    const token = this.token(network, row.token);
    const later = async (ms: number, fields: { checks?: ChainPayoutChecks; fails?: number; riskFails?: number } = {}) => {
      await this.db.prepare(`UPDATE chain_payouts SET checks=coalesce(?,checks),check_fails=coalesce(?,check_fails),risk_fails=coalesce(?,risk_fails),
        next_check_at=?,updated_at=? WHERE id=? AND state='checking'`).run(fields.checks ? JSON.stringify(fields.checks) : null, fields.fails ?? null,
        fields.riskFails ?? null, this.now() + ms, this.now(), id);
    };
    // A token removed from the payout tokens: the payout waits; the owner may reject it.
    if (!token) { await later(HOUR); return; }
    const checks: ChainPayoutChecks = parse<ChainPayoutChecks>(row.checks, {});
    if (await this.forbidden(network, address, String(row.account_id))) { await this.hit(network, row, 'address', checks); return; }
    checks.sanctions = this.sanctions(network, address);
    if (checks.sanctions === 'listed') { await this.hit(network, row, 'sanctions', checks); return; }
    checks.blacklist = await this.blacklist(network, token, address);
    if (checks.blacklist === 'listed') { await this.hit(network, row, 'blacklist', checks); return; }
    // No hit now: an earlier one whose search was put off no longer holds the payout.
    this.hitWaits.delete(id);
    if (checks.sanctions === 'failed' || checks.blacklist === 'failed') {
      // A failed lookup never passes: asked again, a minute later and doubling up to half an hour.
      const fails = Number(row.check_fails) + 1;
      await later(Math.min(30 * MINUTE, MINUTE * 2 ** Math.min(fails - 1, 5)), { checks, fails });
      if (fails === CHECK_ALERT_FAILS) {
        this.alert(network, 'payout-check', { payout: id, fails }, `Chain gateway payout ${id} on ${network.id}: checks 1 and 2 failed ${fails} times`, true, id);
      }
      return;
    }
    if (settings.risk === 'testnet-skip') {
      // Skipping is for test chain ids only; elsewhere the owner decides.
      if (TEST_CHAIN_IDS.has(network.chainId)) checks.risk = 'skipped';
      else { checks.risk = 'failed'; checks.riskError = 'testnet-skip'; }
    } else {
      try {
        if (!this.checks.risk) throw new RiskError('no-key');
        checks.risk = await this.checks.risk.score(network, token.symbol as 'USDC' | 'USDT', showAddress(network.id, address));
        delete checks.riskError;
      } catch (error) {
        if (!(error instanceof RiskError)) throw error;
        const fails = Number(row.risk_fails) + 1;
        if (fails < RISK_TRIES) { await later(MINUTE * fails, { checks, riskFails: fails }); return; }
        checks.risk = 'failed'; checks.riskError = error.code;
        this.alert(network, 'payout-risk', { payout: id, code: error.code }, `Chain gateway payout ${id} on ${network.id}: risk score failed (${error.code})`, false, id);
      }
    }
    checks.checkedAt = now;
    const score = typeof checks.risk === 'object' ? checks.risk.score : null;
    const decided = await this.wallet.chainPayoutLedger(async ledger => {
      const current = await this.db.prepare("SELECT state FROM chain_payouts WHERE id=? FOR UPDATE").get(id);
      if (current?.state !== 'checking') return null;
      const review: ChainPayoutReview[] = [];
      const limit = this.autoLimit(network);
      if (limit === 0n) review.push('manual');
      else if (BigInt(row.amount_units) > limit) review.push('amount');
      if (score !== null && score >= settings.riskReviewScore) review.push('risk');
      if (checks.risk === 'failed') review.push('risk-failed');
      if (await ledger.held(String(row.account_id))) review.push('hold');
      const next = review.length ? 'approval' : 'queued';
      await this.db.prepare(`UPDATE chain_payouts SET state=?,approval=?,checks=?,review=?,next_check_at=?,updated_at=? WHERE id=? AND state='checking'`)
        .run(next, next === 'queued' ? 'auto' : null, JSON.stringify(checks), JSON.stringify(review), now, now, id);
      await ledger.state(id, next);
      return review;
    });
    if (decided === null) return;
    if (decided.length) {
      this.alert(network, 'payout-approval', { payout: id, units: String(row.amount_units), token: String(row.symbol), reasons: decided.join(',') },
        `Chain gateway payout ${id} on ${network.id}: waits for the owner (${decided.join(', ')})`, false, id);
    } else this.log(`Chain gateway payout ${id} on ${network.id}: checks clean, approved automatically`);
  }

  /**
   * A hit of check 1 or 2, or a destination that is ours: a payout never signed is rejected and the money returns; one with signed
   * attempts goes to the owner, whose rejection searches the chain first. The owner hears of it either way. True when the chain search
   * before the refund was put off (ScanDeferred): the payout keeps its state and reserve and is tried again (hitLater).
   */
  private async hit(network: ChainNetwork, row: DatabaseRow, check: 'blacklist' | 'sanctions' | 'address', checks: ChainPayoutChecks): Promise<boolean> {
    const id = String(row.id), now = this.now();
    if (Number(row.round) > 0 || (row.evidence !== null && row.evidence !== undefined)) {
      await this.db.prepare("UPDATE chain_payouts SET checks=? WHERE id=? AND state IN ('checking','queued')").run(JSON.stringify(checks), id);
      await this.toOwner(network, row, check, null, ['checking', 'queued']);
      return false;
    }
    let allowed: boolean;
    try {
      allowed = await this.unsignedRefundAllowed(network, row);
    } catch (error) {
      if (!(error instanceof ChainRpcError) && !(error instanceof ScanDeferred)) throw error;
      await this.hitLater(network, row, check, checks, error);
      return error instanceof ScanDeferred;
    }
    this.hitWaits.delete(id);
    if (!allowed) return false;
    const ended = await this.wallet.chainPayoutLedger(ledger => this.end(ledger, id, 'rejected', 'check-' + check, now, { checks: JSON.stringify(checks) }));
    if (!ended) return false;
    this.alert(network, 'payout-hit', { payout: id, units: String(row.amount_units), token: String(row.symbol), check },
      `Chain gateway payout ${id} on ${network.id}: rejected by check ${check}, money returned`, false, id);
    return false;
  }

  /**
   * A check refuses the payout, but the chain could not be searched for it before its money returns: the payout keeps its reserve and its
   * state and is tried again, one in checking a minute after the first failure and doubling up to half an hour (like a failed lookup), one
   * in the queue after PAYOUT_RETRY_MS. A provider failure makes the network wait that long and is reported to the owner at once, by its
   * kind and the provider's role, never its address. A search put off (ScanDeferred) holds only this payout: the payouts behind it in the
   * queue go meanwhile (sendNext), and the owner hears of it once it has waited HIT_WAIT_ALERT_MS (step). The other payouts of the step go on.
   */
  private async hitLater(network: ChainNetwork, row: DatabaseRow, check: 'blacklist' | 'sanctions' | 'address', checks: ChainPayoutChecks,
    error: ChainRpcError | ScanDeferred) {
    const id = String(row.id), fails = Number(row.check_fails) + 1, now = this.now(), checking = row.state === 'checking';
    if (checking) {
      await this.db.prepare("UPDATE chain_payouts SET checks=?,check_fails=?,next_check_at=?,updated_at=? WHERE id=? AND state='checking'")
        .run(JSON.stringify(checks), fails, now + Math.min(30 * MINUTE, MINUTE * 2 ** Math.min(fails - 1, 5)), now, id);
    } else if (error instanceof ChainRpcError) this.wait(network, 'check', PAYOUT_RETRY_MS);
    if (error instanceof ScanDeferred) {
      const since = this.hitWaits.get(id)?.since ?? now;
      this.hitWaits.set(id, { network: network.id, check, cause: error.cause, since, retryAt: checking ? 0 : now + PAYOUT_RETRY_MS });
      return;
    }
    const role = this.failedRole.get(error), fault = this.failedFault.get(error) ?? 'no-answer';
    this.alert(network, 'payout-provider', { payout: id, check, cause: fault, ...(role ? { role } : {}) },
      `Chain gateway payout ${id} on ${network.id}: check ${check} refuses it, but the chain search failed at the ${role ?? 'network'} provider `
      + `(${fault}); the reserve stays and the search is repeated`, true, id);
  }

  // ---------------------------------------------------------------- sending

  private async saveBalances(network: ChainNetwork, treasury: string, values: { tokens?: Record<string, string>; gas?: bigint }) {
    const now = this.now();
    await this.write(network, async () => {
      await this.db.prepare('INSERT INTO chain_payout_networks(network,treasury,updated_at) VALUES (?,?,?) ON CONFLICT DO NOTHING').run(network.id, treasury, now);
      const row = await this.db.prepare('SELECT treasury,balances FROM chain_payout_networks WHERE network=? FOR UPDATE').get(network.id);
      const same = row?.treasury === treasury, balances = same ? parse<Record<string, string>>(row?.balances, {}) : {};
      if (values.tokens) Object.assign(balances, values.tokens);
      // The saved treasury belongs to next_nonce; a reading of another wallet replaces the balances only.
      await this.db.prepare(`UPDATE chain_payout_networks SET balances=?,balances_at=?,gas_wei=CASE WHEN ?::text IS NULL THEN gas_wei ELSE ?::text END,
        gas_at=CASE WHEN ?::text IS NULL THEN gas_at ELSE ?::bigint END,updated_at=? WHERE network=?`).run(JSON.stringify(balances), now,
        values.gas === undefined ? null : String(values.gas), values.gas === undefined ? null : String(values.gas),
        values.gas === undefined ? null : String(values.gas), now, now, network.id);
    });
  }

  /** The casino wallet's token and coin balances for the owner's card, now and then while idle; also the warning below the coin threshold. */
  private async refreshBalances(network: ChainNetwork) {
    const settings = network.payout;
    if (!settings) return;
    const state = this.state(network), rpc = this.rpc(network);
    state.balancesAt = this.now();
    const tokens: Record<string, string> = {};
    for (const token of payoutTokens(network)) {
      tokens[token.symbol] = String(this.units(word256(await rpc.primary.call(token.contract, balanceOfCall(settings.treasury))), token.decimals));
    }
    const sender = this.sending(network);
    const gas = sender === null ? undefined : await rpc.primary.balance(sender);
    await this.saveBalances(network, settings.treasury, { tokens, ...(gas === undefined ? {} : { gas }) });
    if (settings.enabled && gas !== undefined && gas < settings.lowGasWei && this.onceToday(network, 'payout-gas-low')) {
      this.alert(network, 'payout-gas-low', { balance: String(gas), low: String(settings.lowGasWei), symbol: settings.symbol },
        `Chain gateway payouts on ${network.id}: the casino wallet holds less native coin than the threshold`, false);
    }
    if (settings.safe) await this.readSafeView(network);
  }

  /** What a casino wallet holds now in the network's coins, in ledger units: the smaller of the two providers' answers for each coin. */
  async walletUnits(network: ChainNetwork, wallet: string): Promise<bigint> {
    const { primary, secondary } = this.rpc(network);
    const held = await Promise.all(network.tokens.map(async token => this.units(min(...await Promise.all([primary, secondary]
      .map(async rpc => word256(await rpc.call(token.contract, balanceOfCall(wallet)))))), token.decimals)));
    return held.reduce((a, b) => a + b, 0n);
  }

  /** Ledger units of a raw token amount, rounded down. */
  private units(raw: bigint, decimals: number) { return ledgerDown(raw, decimals); }

  /** The L1 data fee of an OP Stack network for a transaction like `fields`: the oracle's upper bound for its size plus 8 bytes. On TRON the price of its bytes. */
  async l1Fee(network: ChainNetwork, fields: SweepTxFields) {
    if (isTron(network)) return tronBandwidthFee(unsignedTransaction(fields));
    if (!opStack(network)) return 0n;
    const answer = await this.rpc(network).primary.call(GAS_PRICE_ORACLE, l1FeeCall(unsignedTransaction(fields).length + 8));
    if (!/^0x[0-9a-f]{64}$/.test(answer)) throw new ChainRpcError('Invalid L1 fee');
    return BigInt(answer);
  }

  /**
   * The most coin a transaction like `fields` takes from `sender`: its gas limit at the highest price and the fee for its data. On TRON the
   * energy the account has from staked coin is spent first and costs nothing.
   */
  async mostCoin(network: ChainNetwork, sender: string, fields: SweepTxFields) {
    const energy = isTron(network) ? await this.rpc(network).primary.energy!(sender) : 0n;
    return max(0n, fields.gasLimit - energy) * fields.maxFee + await this.l1Fee(network, fields);
  }

  /** Not enough coin on the payout key for `needed`: the network waits and the owner is told. */
  private gasShort(network: ChainNetwork, needed: bigint, balance: bigint) {
    this.wait(network, 'gas', PAYOUT_FUNDS_WAIT_MS);
    this.alert(network, 'payout-gas-empty', { needed: String(needed), balance: String(balance), symbol: network.payout!.symbol },
      `Chain gateway payouts on ${network.id}: the casino wallet lacks native coin for gas`, true);
  }

  /** The gas of a payment as it would run now; null when it would not pay: the call reverts, or the vault of TRON answers that it refuses. */
  private async estimate(network: ChainNetwork, sender: string, call: { to: string; data: string }): Promise<bigint | null> {
    const rpc = this.rpc(network).primary;
    try {
      if (isTron(network) && await rpc.call(call.to, call.data, sender) !== VAULT_PAID) return null;
      return await rpc.estimateGas(sender, call.to, call.data);
    } catch (error) {
      if (!(error instanceof ChainRpcError) || error.reason !== 'reverted') throw error;
      return null;
    }
  }

  /** The gas limit of the cancel or the pause (`ordinary`): on Arbitrum a third above the estimate, within its ceiling; elsewhere as it is. */
  private async fixedGas(network: ChainNetwork, sender: string, to: string, data: string, ordinary: bigint) {
    const most = gasCeiling(network, ordinary);
    return most === ordinary ? ordinary : min(most, max(ordinary, ceilDiv(await this.rpc(network).primary.estimateGas(sender, to, data) * 13n, 10n)));
  }

  /** TRON: the account that signs, the block the transaction refers to and its end; undefined elsewhere. */
  private async tronPart(network: ChainNetwork, owner: string): Promise<TronPart | undefined> {
    return isTron(network) ? { owner, ...await tronReference(this.rpc(network), this.now()) } : undefined;
  }

  /**
   * The oldest approved payout of the network whose player is within the player's daily limit of money sent, within the casino's: checked
   * again, priced, searched for on the chain, signed, saved and sent.
   */
  private async sendNext(network: ChainNetwork, skip: string[] = []): Promise<void> {
    const settings = network.payout!, db = this.db, rpc = this.rpc(network), state = this.state(network), treasury = settings.treasury;
    const now = this.now(), since = now - DAY, safe = settings.safe;
    // A shortage pauses the entire token, so a later smaller payout of the same coin cannot consume its reserve.
    for (const [contract, until] of state.tokenRetry) if (now >= until) state.tokenRetry.delete(contract);
    const paused = [...state.tokenRetry.keys()];
    // `skip`: payouts of this step that cannot be signed now (unsignable, or a check hit whose chain search was put off); the queue goes on
    // behind them. Such a check hit is tried again only after its pause (hitWaits), so it never holds up the payouts behind it either.
    const passed = [...skip, ...[...this.hitWaits].filter(([id, w]) => now < w.retryAt && !skip.includes(id)).map(([id]) => id)];
    const oldest = await db.prepare(`SELECT id,token FROM chain_payouts WHERE network=? AND state='queued' AND id <> ALL(?::text[])
      ORDER BY created_at,id LIMIT 1`).get(network.id, passed);
    if (!oldest) {
      if (!skip.length) { state.wait = null; state.tokenRetry.clear(); }
      return;
    }
    // Limits of money sent, by the time of signing: a backlog older than a day does not leave at once. An accepted payout above the player's
    // limit (the owner lowered it since) still goes as the only one of its 24 hours, or it would wait for ever.
    const row = await db.prepare(`SELECT p.* FROM chain_payouts p CROSS JOIN LATERAL (SELECT coalesce(sum(q.amount_units),0) AS units
      FROM chain_payouts q WHERE q.network=p.network AND q.account_id=p.account_id AND q.state IN ('sending','sent','paid') AND q.signed_at>?) day
      WHERE p.network=? AND p.state='queued' AND p.id <> ALL(?::text[]) AND p.token <> ALL(?::text[]) AND (day.units=0 OR p.amount_units+day.units<=CAST(? AS numeric))
      AND (SELECT count(*) FROM chain_payouts h WHERE h.account_id=p.account_id
        AND (h.state IN ('sending','sent') OR (h.state='paid' AND h.ended_at>?))) < ?
      ORDER BY p.created_at,p.id LIMIT 1`).get(since, network.id, passed, paused, String((await this.store.limits.payout(network)).playerDailyUnits), since, this.directLimit);
    if (state.tokenRetry.has(String(oldest.token))) {
      if (!row) { this.wait(network, 'tokens', state.tokenRetry.get(String(oldest.token))! - now); return; }
    } else if (!row || row.id !== oldest.id) {
      if (this.onceToday(network, 'payout-limit', String(oldest.id))) {
        this.alert(network, 'payout-limit', { payout: String(oldest.id), scope: 'player' },
          `Chain gateway payout ${oldest.id} on ${network.id}: the player's daily limit of money sent is reached; it waits`, false, String(oldest.id));
      }
      if (!row) { this.wait(network, 'limit', PAYOUT_FUNDS_WAIT_MS); return; }
    }
    if (await this.sent(network, now) + BigInt(row.amount_units) > settings.casinoDailyUnits) {
      this.wait(network, 'limit', PAYOUT_FUNDS_WAIT_MS);
      if (this.onceToday(network, 'payout-limit', 'casino')) {
        this.alert(network, 'payout-limit', { payout: String(row.id), scope: 'casino' },
          `Chain gateway payouts on ${network.id}: the casino's daily limit of money sent is reached; payouts wait`, false, 'casino');
      }
      return;
    }
    const id = String(row.id), address = String(row.address), raw = BigInt(String(row.raw_amount));
    const token = this.token(network, row.token);
    if (!token || token.decimals !== Number(row.decimals)) {
      this.wait(network, 'estimate', PAYOUT_ESTIMATE_WAIT_MS);
      this.alert(network, 'payout-estimate', { payout: id, cause: 'token', token: String(row.symbol) },
        `Chain gateway payout ${id} on ${network.id}: its token is not in the settings of the network any more, or with other decimals`, true, id + ':token');
      return;
    }
    // Do not rely on the bounded recall pass covering every row in the queue.
    if (!this.approved(network, row)) return;
    // Money of a deposit credited at the safe block leaves only once that deposit is final (owner decision of 17.12.2026): a payout the
    // player's balance after its reserve does not cover waits in the queue with its reserve and goes on by itself; the next one goes.
    if (!await this.depositsFinal(id)) {
      this.wait(network, 'deposit', 0);
      return this.sendNext(network, [...skip, id]);
    }
    // The first payout of this pass no longer waits for a deposit: a deposit wait an earlier pass left is over, whatever this payout meets
    // next (one waiting behind it in this pass would have set it again above), so the owner never sees it stale.
    if (!skip.length && state.wait?.reason === 'deposit') state.wait = null;
    // In Safe mode the call carries the round's deadline, so the round starts here. A payout of a Safe network the owner did not approve
    // never falls back to a direct transfer: it waits and the next one in the queue goes.
    const signedAt = safe ? this.now() : null;
    if (safe && row.approval !== 'owner') {
      this.unsignable(network, row);
      return this.sendNext(network, [...skip, id]);
    }
    if (safe) {
      // The payer, the pause, the module's place in the Safe and the key's rights, read again from both providers; then the limits of the
      // module now. A payout that does not fit waits whole: it is never cut down to what fits.
      if (!await this.safeLive(network)) return;
      let q: SafeSnapshot | null;
      try { q = await this.safeSnapshot(network, String(row.account_id)); } catch { this.wait(network, 'safe', PAYOUT_RETRY_MS); return; }
      const units = BigInt(String(row.amount_units));
      if (!q || !q.slots || units < q.minimum || units > min(q.maximum, q.playerLeft, q.casinoLeft, q.surplus)) {
        this.wait(network, 'limit', PAYOUT_FUNDS_WAIT_MS);
        return;
      }
      // The owner's share too: it may have been lowered since the request, or the money of the wallet taken out.
      const share = this.shareRoom(q, await this.store.limits.payout(network));
      if (units > share.left) {
        this.wait(network, 'limit', PAYOUT_FUNDS_WAIT_MS);
        if (this.onceToday(network, 'payout-limit', 'share')) {
          this.alert(network, 'payout-limit', { payout: id, scope: 'share', units: String(units), day: String(share.day) },
            `Chain gateway payout ${id} on ${network.id}: more than what is left of the owner's share of the day; it waits`, false, 'share');
        }
        return;
      }
    }
    // A hold that came after an automatic approval sends the payout to the owner; the owner's own approval stands.
    if (row.approval === 'auto') {
      const back = await this.wallet.chainPayoutLedger(async ledger => {
        if (!await ledger.held(String(row.account_id))) return false;
        const changed = await db.prepare(`UPDATE chain_payouts SET state='approval',approval=NULL,review='["hold"]',updated_at=? WHERE id=? AND state='queued'`)
          .run(now, id);
        if (changed.changes) await ledger.state(id, 'approval');
        return changed.changes > 0;
      });
      if (back) { this.holdAlert(network, row); return; }
    }
    // The destination again: it may have become a deposit address of the gateway since the request. A refused payout whose chain search
    // was put off keeps its reserve and waits (hitLater); the next one in the queue goes, as behind an unsignable one.
    const checks = parse<ChainPayoutChecks>(row.checks, {});
    const refuse = async (check: 'blacklist' | 'sanctions' | 'address') => {
      if (await this.hit(network, row, check, checks)) await this.sendNext(network, [...skip, id]);
    };
    if (await this.forbidden(network, address, String(row.account_id))) return refuse('address');
    // Checks 1 and 2 again when the approval is old: a list may have changed since.
    if (!checks.checkedAt || now - checks.checkedAt >= RECHECK_MS) {
      checks.sanctions = this.sanctions(network, address);
      if (checks.sanctions === 'listed') return refuse('sanctions');
      checks.blacklist = await this.blacklist(network, token, address);
      if (checks.blacklist === 'listed') return refuse('blacklist');
      if (checks.sanctions === 'failed' || checks.blacklist === 'failed') { this.wait(network, 'check', PAYOUT_RETRY_MS); return; }
      checks.checkedAt = now;
      await db.prepare("UPDATE chain_payouts SET checks=?,updated_at=? WHERE id=? AND state='queued'").run(JSON.stringify(checks), now, id);
      this.hitWaits.delete(id);
    }

    const sender = this.sending(network)!, counter = counterOn(network, sender, treasury);
    // Nonce: one request in normal work; the second provider must agree when the saved nonce is missing or older than the chain. The saved
    // nonce counts only for the same casino wallet and sending account (in Safe mode a new payer starts from its own nonce).
    const saved = await db.prepare('SELECT treasury,sender,next_nonce FROM chain_payout_networks WHERE network=?').get(network.id);
    const known = { next: saved && saved.next_nonce !== null && saved.treasury === treasury && String(saved.sender ?? saved.treasury) === sender
      ? BigInt(saved.next_nonce) : null };
    const latest = await rpc.primary.nonce(counter, 'latest');
    let nonce: bigint;
    if (known.next === null) {
      if (await rpc.secondary.nonce(counter, 'latest') !== latest) { this.wait(network, 'nonce', PAYOUT_RETRY_MS); return; }
      nonce = latest;
    } else if (latest === known.next) nonce = latest;
    else if (latest < known.next) { this.wait(network, 'nonce', PAYOUT_RETRY_MS); return; }
    else {
      if (await rpc.secondary.nonce(counter, 'latest') !== latest) { this.wait(network, 'nonce', PAYOUT_RETRY_MS); return; }
      // Both providers count more transactions of the casino wallet than this service made: someone else holds its key, or the database
      // is older than the chain.
      await this.stopNetwork(network, known.next, sender);
      return;
    }
    const call = this.paymentCall(network, row, signedAt ?? now, nonce)!;

    // The casino wallet must hold the tokens: otherwise the payout waits in the queue, the player sees it in processing.
    const balance = word256(await rpc.primary.call(token.contract, balanceOfCall(treasury)));
    await this.saveBalances(network, treasury, { tokens: { [token.symbol]: String(this.units(balance, token.decimals)) } });
    if (balance < raw) {
      state.tokenRetry.set(token.contract, this.now() + PAYOUT_FUNDS_WAIT_MS);
      this.wait(network, 'tokens', PAYOUT_FUNDS_WAIT_MS);
      this.alert(network, 'payout-tokens', { payout: id, token: token.symbol, needed: String(row.amount_units), balance: String(this.units(balance, token.decimals)) },
        `Chain gateway payout ${id} on ${network.id}: the casino wallet lacks ${token.symbol}`, true, token.symbol);
      return;
    }

    // Price within the ceiling.
    let tip: bigint, maxFee: bigint;
    if (settings.txType === 'eip1559') {
      const fees = await rpc.primary.fees('eip1559');
      if (fees.nextBase === null) throw new ChainRpcError('Invalid fee history');
      const T = min(max(fees.tip ?? 0n, settings.minTipWei), settings.maxFeeWei);
      if (fees.nextBase + T > settings.maxFeeWei) return this.feeWait(network, id);
      tip = T; maxFee = min(settings.maxFeeWei, 2n * fees.nextBase + T);
    } else {
      const fees = await rpc.primary.fees(settings.txType);
      if (fees.gasPrice === null) throw new ChainRpcError('Invalid gas price');
      const G = max(fees.gasPrice, settings.minTipWei);
      if (G > settings.maxFeeWei) return this.feeWait(network, id);
      // TRON has one price for everybody: nothing to outbid.
      tip = maxFee = settings.txType === 'tron' ? G : min(settings.maxFeeWei, ceilDiv(G * 11n, 10n));
    }

    // Estimate the exact call that will be signed.
    const estimate = await this.estimate(network, sender, call);
    if (estimate === null) return this.estimateWait(network, id, { cause: 'reverted' });
    let gasLimit = ceilDiv(estimate * 13n, 10n);
    const cap = payoutGasCap(network);
    // The signing below may add a unit of gas for each earlier attempt.
    if (gasLimit + BigInt(MAX_ATTEMPTS) > cap) return this.estimateWait(network, id, { cause: 'gas', gas: String(gasLimit), cap: String(cap) });
    if (gasLimit <= 21_000n) gasLimit = 21_001n;
    maxFee = min(maxFee, feeCap(network) / (gasLimit + BigInt(MAX_ATTEMPTS)));
    tip = min(tip, maxFee);

    // The coin reserve: the gas limit at the highest price, plus the L1 data fee on OP Stack networks (the price of the bytes on TRON).
    let tron = await this.tronPart(network, sender);
    const candidateFor = (gas: bigint) => ({
      ...buildPayoutTransaction(network, token.contract, address, raw, nonce, { tip, maxFee }, gas, tron), ...call,
    });
    const worst = await this.mostCoin(network, sender, candidateFor(gasLimit + BigInt(MAX_ATTEMPTS)));
    const gas = await rpc.primary.balance(sender);
    await this.saveBalances(network, treasury, { gas });
    if (gas < worst) { this.gasShort(network, worst, gas); return; }
    if (gas < settings.lowGasWei && this.onceToday(network, 'payout-gas-low')) {
      this.alert(network, 'payout-gas-low', { balance: String(gas), low: String(settings.lowGasWei), symbol: settings.symbol },
        `Chain gateway payouts on ${network.id}: the casino wallet holds less native coin than the threshold`, false);
    }

    // The chain itself, last before signing: a transfer of this payout the database does not know, or an earlier attempt that ran.
    const scan = await this.search(network, row, false);
    if (scan.paid) { await this.adopt(network, row, scan.paid); return; }
    if (scan.pending) { this.wait(network, 'previous', PAYOUT_RETRY_MS); return; }
    if (scan.evidence) {
      await this.toOwner(network, row, 'transfer', { kind: 'transfer', txHash: scan.evidence.hash, block: Number(scan.evidence.block) }, ['queued']);
      return;
    }

    if (this.atBudget(network) || !this.approved(network, row)) return;
    // The search may have taken minutes of the ten a transaction of TRON has.
    tron = await this.tronPart(network, sender);
    // Bytes equal to an attempt of an earlier round would keep its hash: one more unit of gas limit makes them new.
    let fields: SweepTxFields | undefined, signed = '', hash = '';
    for (let extra = 0n; extra < BigInt(MAX_ATTEMPTS) && !fields; extra++) {
      const candidate = candidateFor(gasLimit + extra);
      const signature = await this.sign(network, candidate);
      if (!signature) return;
      signed = signedRaw(candidate, signature); hash = transactionHash(signed);
      if (!await db.prepare('SELECT 1 AS used FROM chain_payout_txs WHERE hash=?').get(hash)) fields = candidate;
    }
    if (!fields) { this.wait(network, 'retry', PAYOUT_RETRY_MS); return; }
    const at = signedAt ?? this.now();
    let written: 'signed' | 'hold' | false = false;
    try {
      written = await this.write(network, async () => {
        await db.prepare('INSERT INTO chain_payout_networks(network,treasury,updated_at) VALUES (?,?,?) ON CONFLICT DO NOTHING').run(network.id, treasury, at);
        const current = (await db.prepare('SELECT treasury,sender,next_nonce,stopped_reason FROM chain_payout_networks WHERE network=? FOR UPDATE')
          .get(network.id))!;
        const next = current.next_nonce === null || current.treasury !== treasury || String(current.sender ?? current.treasury) !== sender ? null
          : BigInt(current.next_nonce);
        // Another process or a finished payout moved the nonce since it was chosen, or the network was stopped: these bytes are dropped unsent.
        if (next !== known.next || current.stopped_reason !== null) return false;
        if (await db.prepare("SELECT 1 FROM chain_payouts WHERE network=? AND state IN ('sending','sent')").get(network.id)) return false;
        // A queue can contain two approved requests of one player on different networks. Serialize the final decision per player before
        // either signed transaction may be saved or broadcast; the service's count holds in Safe mode too (the module checks its own).
        await db.prepare('SELECT id FROM accounts WHERE id=? FOR UPDATE').get(row.account_id);
        if (!await this.directSlots(String(row.account_id), this.now(), false)) return false;
        // A hold may have come while the providers were asked: read again here, so an automatic approval never signs past it.
        if (row.approval === 'auto' && await db.prepare('SELECT 1 FROM crypto_wallet_holds WHERE account_id=?').get(row.account_id)) {
          const back = await db.prepare(`UPDATE chain_payouts SET state='approval',approval=NULL,review='["hold"]',updated_at=? WHERE id=? AND state='queued'
            AND approval='auto'`).run(at, id);
          if (!back.changes) return false;
          await db.prepare("UPDATE crypto_operations SET state='approval',updated_at=? WHERE id=? AND state NOT IN ('finished','refunded')").run(at, id);
          return 'hold';
        }
        if (this.signerBroken || this.stopped || this.signingHeld || !this.approved(network, row)) return false;
        // A deposit may have rolled back, or the player may have played, while the providers were asked: read again here, so a payout is
        // never signed while it would carry money of a deposit that is not final.
        if (!await this.depositsFinal(id)) return false;
        const changed = await db.prepare(`UPDATE chain_payouts SET state='sending',treasury=?,sender=?,nonce=?,tx_type=?,gas_limit=?,round=round+1,signed_at=?,
          accepted_at=NULL,seen_hash=NULL,seen_block=NULL,seen_block_hash=NULL,receipt_checks=0,misses=0,missed_at=NULL,next_check_at=?,updated_at=?
          WHERE id=? AND state='queued' AND approval=? RETURNING round`).get(treasury, safe ? sender : null, nonce, fields!.type, fields!.gasLimit, at, at, at, id,
          row.approval);
        if (!changed) return false;
        const attempt = await db.prepare('SELECT coalesce(max(attempt),0)+1 AS n FROM chain_payout_txs WHERE payout_id=?').get(id);
        await db.prepare(`INSERT INTO chain_payout_txs(hash,payout_id,round,nonce,attempt,raw,kind,sender,tx_type,gas_limit,max_fee_wei,tip_wei,created_at)
          VALUES (?,?,?,?,?,?,'transfer',?,?,?,?,?,?)`).run(hash, id, Number(changed.round), nonce, Number(attempt!.n), signed, sender, fields!.type,
          fields!.gasLimit, maxFee, tip, at);
        // The nonce is this payout's from now on: the next payout takes the one after it, whatever becomes of this one.
        await db.prepare('UPDATE chain_payout_networks SET treasury=?,sender=?,next_nonce=?,updated_at=? WHERE network=?')
          .run(treasury, safe ? sender : null, String(nonce + 1n), at, network.id);
        // The wallet history shows the payout being sent; no money moves here.
        await db.prepare("UPDATE crypto_operations SET state='sending',updated_at=? WHERE id=? AND state='queued'").run(at, id);
        return 'signed';
      });
    } catch (error) {
      if (!uniqueViolation(error)) throw error;
      written = false;
    }
    if (written === 'hold') { this.holdAlert(network, row); return; }
    if (!written) { this.wait(network, 'retry', PAYOUT_RETRY_MS); return; }
    state.wait = null;
    this.log(`Chain gateway payout ${id} on ${network.id}: nonce ${nonce}, attempt 1 signed`);
    await this.schedule(network, id, await this.send(network, id, hash));
  }

  /**
   * A payout of a Safe network whose module call is not built: it has no approval of the owner ('approval'; an automatic one is never
   * enough in Safe mode). It waits in the queue with its reserve and the owner hears of it; the network shows why (wait 'payment').
   */
  private unsignable(network: ChainNetwork, row: DatabaseRow) {
    const id = String(row.id), cause = 'approval';
    this.wait(network, 'payment', 0);
    this.alert(network, 'payout-call', { payout: id, cause },
      `Chain gateway payout ${id} on ${network.id}: its Safe call cannot be built (${cause}); it waits and the next payout may go`, true, id);
  }

  private holdAlert(network: ChainNetwork, row: DatabaseRow) {
    const id = String(row.id);
    this.alert(network, 'payout-approval', { payout: id, units: String(row.amount_units), token: String(row.symbol), reasons: 'hold' },
      `Chain gateway payout ${id} on ${network.id}: waits for the owner (hold)`, false, id);
  }

  private feeWait(network: ChainNetwork, id: string) {
    this.wait(network, 'fee', PAYOUT_FUNDS_WAIT_MS);
    const since = this.state(network).wait!.since;
    if (this.now() - since >= PAYOUT_FEE_ALERT_MS) {
      this.alert(network, 'payout-fee', { payout: id, cap: priceText(network, network.payout!.maxFeeWei) },
        `Chain gateway payouts on ${network.id}: the gas price is above the ceiling for over an hour`, true);
    }
  }

  /** The transfer reverts in its estimate, or needs more gas than one payout may use on this network: the payout waits in the queue. */
  private estimateWait(network: ChainNetwork, id: string, params: { cause: 'reverted' | 'gas'; gas?: string; cap?: string }) {
    this.wait(network, params.cause === 'gas' ? 'gas-cap' : 'estimate', PAYOUT_ESTIMATE_WAIT_MS);
    this.alert(network, 'payout-estimate', { payout: id, ...params },
      `Chain gateway payout ${id} on ${network.id}: ${params.cause === 'gas' ? 'the estimate is above the gas ceiling of one payout' : 'the transfer reverts in its estimate'}`,
      true, id + ':' + params.cause);
  }

  /** Whether this signer may sign on the network at all: on a production network only a remote one, only in Safe mode. */
  private maySign(network: ChainNetwork) {
    return TEST_CHAIN_IDS.has(network.chainId) || (isMainnetPayout(network) && !!network.payout?.safe && !!this.remoteSigner);
  }

  /**
   * Signs a transaction. A key-file or KMS signer is broken after any fault until a restart and no network signs again; a
   * remote signer waits after an outage and stops every network after a refusal (signerFailed); the own server's allowance of 24 hours holds the
   * payouts of one network only (signerSpent). A pause has an allowance of its own there, so without one the owner hears of the pause alone.
   */
  private async sign(network: ChainNetwork, fields: SweepTxFields, what: 'payout' | 'pause' = 'payout') {
    const signer = this.signer, remote = this.remoteSigner;
    // Asked here again: a payout sent before a restart is replaced or cancelled without block(), and the signer may be another one since.
    if (!signer || this.signerBroken || this.stopped || this.signingHeld || !this.maySign(network)) return null;
    try {
      const signature = remote ? await remote.signTransaction(fields) : await (signer as DigestPayoutSigner).sign(signingDigest(fields));
      if (remote) { this.streak = null; this.signerNear(network, remote); }
      // Networks share one signer and run in parallel. Another request may have stopped it during this call.
      return this.signerBroken || this.stopped || this.signingHeld ? null : signature;
    } catch (error) {
      if (remote && error instanceof SignerUnavailable && error.outage === 'daily') { if (what === 'payout') this.signerSpent(network, remote); return null; }
      if (remote) { await this.signerFailed(error, 'sign'); return null; }
      if (this.signerBroken) return null;
      this.signerBroken = true;
      this.alert('', 'payout-signer', {}, 'Chain gateway payout signing failed its self-check; nothing is signed until the payment service restarts', false);
      return null;
    }
  }

  private signerDaily(network: ChainNetwork, remote: TransactionPayoutSigner) {
    const use = remote.dailyUse?.(network.chainId);
    return use ? { feeWei: use.feeWei, maxFeeWei: use.maxFeeWei, transactions: use.transactions, maxTransactions: use.maxTransactions,
      symbol: network.payout?.symbol ?? '' } : null;
  }

  /** The own signing server has used up its allowance on this network: its payouts wait and are asked for again, the other networks go on. */
  private signerSpent(network: ChainNetwork, remote: TransactionPayoutSigner) {
    this.wait(network, 'signer-daily', SIGNER_WAIT_MAX_MS);
    this.alert(network, 'payout-signer-daily', this.signerDaily(network, remote) ?? {},
      `Chain gateway payouts on ${network.id}: the signing server has used up its allowance of 24 hours; they wait and it is asked again`, true);
  }

  /** Told once a day while most of that allowance is used, before payouts have to wait. */
  private signerNear(network: ChainNetwork, remote: TransactionPayoutSigner) {
    const use = this.signerDaily(network, remote);
    if (!use || !chainSignerDailyNear(use) || !this.onceToday(network, 'payout-signer-daily-near')) return;
    this.alert(network, 'payout-signer-daily-near', use,
      `Chain gateway payouts on ${network.id}: the signing server has used ${use.transactions} of ${use.maxTransactions} transactions and ${use.feeWei} of ${use.maxFeeWei} wei of its allowance of 24 hours`, false);
  }

  /**
   * A thief is found also while nobody asks for a payout: a stolen payout key by its count of transactions, and any money that left the
   * casino wallet without this service by the transfers of the wallet itself, whoever signed them (the Safe's owner too). The key stops the
   * network as before a payout; of the money the owner hears, one alert for each transfer. Only the primary provider is asked about it: it
   * is an alarm, no money is decided by it.
   */
  private async watch(network: ChainNetwork) {
    const state = this.state(network);
    state.watchAt = this.now();
    try {
      await this.watchKey(network);
      // After a long stop the look goes on with the next step instead of the next five minutes.
      if (!await this.watchMoney(network)) state.watchAt = 0;
    } catch (error) {
      // A look that failed comes again with the next one and holds up no payout.
      const detail = error instanceof ChainRpcError ? error.message : 'internal error';
      this.alert(network, 'payout-step', { detail }, `Chain gateway did not look at the casino wallet on ${network.id}: ${detail}`, true);
    }
  }

  /** The saved count of the payout key against the chain, while no payout is in flight (follow looks after those). */
  private async watchKey(network: ChainNetwork) {
    const sender = this.sending(network), { treasury } = network.payout!;
    if (!sender) return;
    const saved = await this.db.prepare(`SELECT next_nonce FROM chain_payout_networks n WHERE network=? AND treasury=? AND coalesce(sender,treasury)=?
      AND next_nonce IS NOT NULL AND stopped_reason IS NULL
      AND NOT EXISTS (SELECT 1 FROM chain_payouts p WHERE p.network=n.network AND p.state IN ('sending','sent'))`).get(network.id, treasury, sender);
    if (!saved) return;
    const rpc = this.rpc(network), counter = counterOn(network, sender, treasury), next = BigInt(saved.next_nonce);
    for (const role of ROLES) if (await rpc[role].nonce(counter, 'latest') <= next) return;
    await this.stopNetwork(network, next, sender);
  }

  /**
   * Transfers of the casino wallet up to the newest block; those after the final one are read again, so a reorganisation hides none. Every
   * range is saved with its alarms, so neither a failure nor a restart loses one. false: older blocks are still to be read.
   */
  private async watchMoney(network: ChainNetwork): Promise<boolean> {
    const { treasury } = network.payout!, rpc = this.rpc(network).primary, range = BigInt(network.maxBlockRange);
    const row = await this.db.prepare('SELECT block FROM chain_wallet_watch WHERE network=? AND treasury=?').get(network.id, treasury);
    const [head, final] = [await rpc.blockNumber(), (await rpc.finalized()).number];
    // The first look at a wallet starts here: what happened before the service watched it is no news.
    let read = row ? BigInt(row.block) : final;
    for (let i = 0; i < WALLET_WATCH_QUERIES && read < head; i++) {
      const fromBlock = read + 1n, toBlock = min(read + range, head);
      const logs = await rpc.transfers({ fromBlock, toBlock, contracts: network.tokens.map(t => t.contract), recipients: [], senders: [treasury] });
      read = toBlock;
      await this.db.transaction(async () => {
        for (const log of logs) await this.outflow(network, treasury, log);
        await this.watched(network, treasury, min(read, final));
      }, { lockKey: 'chain-wallet-watch:' + network.id });
    }
    if (!row) await this.watched(network, treasury, min(read, final));
    return read >= final;
  }
  private async watched(network: ChainNetwork, treasury: string, block: bigint) {
    await this.db.prepare(`INSERT INTO chain_wallet_watch(network,treasury,block,updated_at) VALUES (?,?,?,?) ON CONFLICT (network) DO UPDATE
      SET block=CASE WHEN chain_wallet_watch.treasury=excluded.treasury THEN greatest(chain_wallet_watch.block,excluded.block) ELSE excluded.block END,
        treasury=excluded.treasury,updated_at=excluded.updated_at`).run(network.id, treasury, String(block), this.now());
  }

  /** One transfer out of the casino wallet: ours, one the owner asked for in the cabinet (also when it was carried out on the site of Safe), or an alarm. */
  private async outflow(network: ChainNetwork, treasury: string, log: ChainLog) {
    const token = network.tokens.find(t => t.contract === log.address);
    if (!token || log.removed || log.topics.length !== 3 || log.topics[0] !== TRANSFER_TOPIC || log.topics[1] !== addressTopic(treasury)) return;
    const raw = word256(log.data), address = '0x' + log.topics[2].slice(26), units = this.units(raw, token.decimals);
    // Anybody can write a transfer of nothing in the name of the wallet: the bait of poisoned addresses. It takes no money.
    if (raw === 0n) return;
    const subject = log.transactionHash + ':' + log.logIndex;
    if (await this.db.prepare(`SELECT 1 FROM chain_payout_txs WHERE hash=? UNION ALL SELECT 1 FROM chain_payouts WHERE final_hash=?
      UNION ALL SELECT 1 FROM chain_casino_withdrawals WHERE network=? AND safe=? AND token=? AND address=? AND units=? AND state<>'cancelled'
      UNION ALL SELECT 1 FROM chain_alerts WHERE network=? AND alert_key=? LIMIT 1`)
      .get(log.transactionHash, log.transactionHash, network.id, treasury, token.contract, address, String(units), network.id, 'casino-outflow:' + subject)) return;
    await this.store.recordAlert({ network: network.id, code: 'casino-outflow', subject,
      params: { units: String(units), token: token.symbol, address: showAddress(network.id, address), tx: log.transactionHash } },
    `Chain gateway: ${units} units of ${token.symbol} left the casino wallet on ${network.id} without this service, transaction ${log.transactionHash}`);
  }

  /**
   * Stops payouts on the network: a transaction of the casino wallet that is not ours. Only the owner resumes them. In Safe mode the
   * account is the payout key, which also pauses the module on chain (safePause).
   */
  private async stopNetwork(network: ChainNetwork, nonce: bigint, sender: string) {
    if (!await this.writeStop(network, 'foreign transaction at nonce ' + nonce)) return;
    this.alert(network, 'payout-key', { nonce: String(nonce) },
      `Chain gateway payouts on ${network.id}: nonce ${nonce} of the casino wallet was used outside the payment service; payouts stop`, false, String(nonce));
    if (network.payout?.safe) await this.safePause(network, nonce, sender);
  }

  /**
   * Safe mode: the payout key was used outside the payment service (stopNetwork, foreign) and the network is stopped in the database. A
   * thief holding the key could still call the module, so the key also pauses the module on chain, once: pause() of the module (to the
   * module, value 0, exactly SAFE_PAUSE_CALL), at the pending nonce both providers agree on, at a price within payout.maxFeeGwei. The claim
   * is saved with the stop it answers (pause_seq) before anything is asked, so no process signs it twice; the owner gets a critical alert
   * (payout-safe-pause). When the pause cannot be built, signed or sent, or (safeFollowPause) the module is not paused within
   * SAFE_PAUSE_WAIT_MS, the alert tells the owner to pause from the Safe at once. Never repeated: nothing else is signed for the network
   * until the owner resumes it (safePaused); only the Safe lifts the pause on chain.
   */
  private async safePause(network: ChainNetwork, nonce: bigint, key: string) {
    const settings = network.payout!, module = settings.safe!.module, db = this.db, now = this.now();
    const seq = await this.write(network, async () => {
      const row = await db.prepare(`UPDATE chain_payout_networks SET pause_seq=stop_seq,pause_state='signing',pause_cause=NULL,pause_hash=NULL,pause_nonce=NULL,
        pause_at=?,updated_at=? WHERE network=? AND stopped_reason IS NOT NULL AND pause_seq IS DISTINCT FROM stop_seq RETURNING stop_seq`).get(now, now, network.id);
      return row ? Number(row.stop_seq) : null;
    });
    if (seq === null) return;
    this.pausing.add(network.id);
    try {
      const params = { nonce: String(nonce), module, payer: key, ...(this.signer?.kind === 'server' ? { signer: 'server' } : {}) };
      const failed = async (cause: 'key' | 'nonce' | 'network' | 'signer' | 'send') => {
        await this.write(network, () => db.prepare(`UPDATE chain_payout_networks SET pause_state='failed',pause_cause=?,pause_at=?,updated_at=?
          WHERE network=? AND pause_seq=? AND pause_state IN ('signing','sent')`).run(cause, this.now(), this.now(), network.id, seq));
        this.alert(network, 'payout-safe-pause', { ...params, state: 'failed', cause }, `Chain gateway payouts on ${network.id}: the payout key was used outside `
          + `the payment service and its pause of the Safe module failed (${cause}); the owner must pause the module from the Safe at once`, false, seq + ':failed');
      };
      // Only this service's own key can sign: a key it no longer signs with (replaced by setPayer) cannot be paused from here.
      if (!this.signer || this.signer.address !== key) return failed('key');
      const rpc = this.rpc(network);
      let fields: SweepTxFields;
      try {
        const nonces = await Promise.all(ROLES.map(role => rpc[role].nonce(counterOn(network, key, module), 'pending')));
        if (nonces[0] !== nonces[1]) return failed('nonce');
        const tron = await this.tronPart(network, key), fees = await rpc.primary.fees(tron ? 'tron' : 'eip1559');
        // Without an estimate the ordinary limit goes: a pause that may run short is better than none.
        const ordinary = tron ? TRON_PAUSE_ENERGY : SAFE_PAUSE_GAS;
        const gasLimit = await this.fixedGas(network, key, module, SAFE_PAUSE_CALL, ordinary).catch(error => {
          if (!(error instanceof ChainRpcError)) throw error;
          return ordinary;
        });
        const maxFee = min(settings.maxFeeWei, tron ? fees.gasPrice! : RPC_FEE_CAP_WEI / gasLimit);
        const tip = tron ? maxFee : min(max(fees.tip ?? 0n, settings.minTipWei), maxFee);
        fields = { type: tron ? 41 : 2, chainId: BigInt(network.chainId), nonce: nonces[0], tip, maxFee, gasLimit, to: module, data: SAFE_PAUSE_CALL,
          ...(tron ? { tron } : {}) };
      } catch (error) {
        if (!(error instanceof ChainRpcError)) throw error;
        return failed('network');
      }
      const signature = await this.sign(network, fields, 'pause');
      if (!signature) return failed('signer');
      const raw = signedRaw(fields, signature), hash = transactionHash(raw);
      const sentAt = this.now();
      if (!await this.write(network, async () => (await db.prepare(`UPDATE chain_payout_networks SET pause_state='sent',pause_hash=?,pause_nonce=?,pause_at=?,
        updated_at=? WHERE network=? AND pause_seq=? AND pause_state='signing'`).run(hash, String(fields.nonce), sentAt, sentAt, network.id, seq)).changes > 0)) return;
      let accepted = false;
      for (const role of ROLES) {
        try { await rpc[role].send(raw, hash); accepted = true; } catch (error) { if (!(error instanceof ChainRpcError)) throw error; }
      }
      if (!accepted) return failed('send');
      this.log(`Chain gateway payouts on ${network.id}: the payout key was used outside the payment service; its pause of the Safe module is sent `
        + `at nonce ${fields.nonce}`);
      this.alert(network, 'payout-safe-pause', { ...params, state: 'sent' }, `Chain gateway payouts on ${network.id}: the payout key was used outside the `
        + 'payment service; it paused the Safe module on chain, only the Safe resumes it', false, seq + ':sent');
    } finally { this.pausing.delete(network.id); }
  }

  /**
   * The pause the payout key sent (safePause), followed while the network stays stopped for it: once both providers show the module paused
   * it is done; past SAFE_PAUSE_WAIT_MS without that, the owner is told to pause from the Safe at once. A claim a stopped process left
   * unsigned or unsent ('signing') is never signed again: the owner is told the same. Nothing is sent again here.
   */
  private async safeFollowPause(network: ChainNetwork) {
    const db = this.db, row = await db.prepare(`SELECT stop_seq,stopped_reason,pause_seq,pause_state,pause_at,pause_nonce FROM chain_payout_networks
      WHERE network=?`).get(network.id);
    if (!row || row.stopped_reason === null || row.pause_seq === null || Number(row.pause_seq) !== Number(row.stop_seq)) return;
    const seq = Number(row.pause_seq), now = this.now(), module = network.payout!.safe!.module;
    const params = { nonce: String(row.pause_nonce ?? ''), module, payer: this.sending(network) ?? '' };
    if (row.pause_state === 'signing' && !this.pausing.has(network.id)) {
      if ((await this.write(network, () => db.prepare(`UPDATE chain_payout_networks SET pause_state='failed',pause_cause='restart',pause_at=?,updated_at=?
        WHERE network=? AND pause_seq=? AND pause_state='signing'`).run(now, now, network.id, seq))).changes) {
        this.alert(network, 'payout-safe-pause', { ...params, state: 'failed', cause: 'restart' }, `Chain gateway payouts on ${network.id}: the pause of the `
          + 'Safe module by the payout key was interrupted; the owner must pause the module from the Safe at once', false, seq + ':failed');
      }
      return;
    }
    if (row.pause_state !== 'sent') return;
    const rpc = this.rpc(network);
    let paused = false;
    try {
      const answers = await Promise.all(ROLES.map(role => rpc[role].call(module, MODULE_SELECTORS.paused)));
      paused = answers.every(answer => boolAnswer(answer) === true);
    } catch (error) { if (!(error instanceof ChainRpcError)) throw error; }
    if (paused) {
      await this.write(network, () => db.prepare(`UPDATE chain_payout_networks SET pause_state='paused',pause_at=?,updated_at=? WHERE network=? AND pause_seq=?
        AND pause_state='sent'`).run(now, now, network.id, seq));
      this.log(`Chain gateway payouts on ${network.id}: the Safe module is paused on chain`);
      return;
    }
    if (now - Number(row.pause_at) < SAFE_PAUSE_WAIT_MS) return;
    if ((await this.write(network, () => db.prepare(`UPDATE chain_payout_networks SET pause_state='late',pause_at=?,updated_at=? WHERE network=? AND pause_seq=?
      AND pause_state='sent'`).run(now, now, network.id, seq))).changes) {
      this.alert(network, 'payout-safe-pause', { ...params, state: 'late' }, `Chain gateway payouts on ${network.id}: the pause of the Safe module sent by the `
        + 'payout key is not on chain after 10 minutes; the owner must pause the module from the Safe at once', false, seq + ':late');
    }
  }

  /** Safe mode: the network is stopped for a use of the payout key outside the service and the key paused the module: nothing more is signed. */
  private async safePaused(network: ChainNetwork) {
    return !!network.payout?.safe && !!await this.db.prepare(`SELECT 1 AS n FROM chain_payout_networks WHERE network=? AND stopped_reason IS NOT NULL
      AND pause_seq=stop_seq`).get(network.id);
  }

  /**
   * Saves a stop of the network unless it is already stopped; true when this call stopped it. With `refusedAt` (a refusal of the remote signer at
   * that time) nothing is written once the owner resumed any network after it: the resume lifted that refusal.
   */
  private async writeStop(network: ChainNetwork, reason: string, refusedAt?: number) {
    const now = this.now();
    return this.write(network, async () => {
      if (refusedAt !== undefined && await this.db.prepare('SELECT 1 AS n FROM chain_payout_resumes WHERE created_at>? LIMIT 1').get(refusedAt)) return false;
      await this.db.prepare('INSERT INTO chain_payout_networks(network,treasury,updated_at) VALUES (?,?,?) ON CONFLICT DO NOTHING')
        .run(network.id, network.payout?.treasury ?? '0x' + '0'.repeat(40), now);
      return (await this.db.prepare(`UPDATE chain_payout_networks SET stopped_reason=?,stopped_at=?,stop_seq=stop_seq+1,next_nonce=NULL,updated_at=?
        WHERE network=? AND stopped_reason IS NULL`).run(reason, now, now, network.id)).changes > 0;
    });
  }

  // ---------------------------------------------------------------- the remote signers

  /**
   * The chain ids of the check: every chain id on which a payout would be signed (an enabled EIP-1559 or TRON payout block whose casino
   * wallet is the signer's), each once, in the order of the settings. Turnkey's policies are per chain id, so every one is checked, all in
   * one round: no chain id is signed on before its own probe passed, none goes unchecked longer than the round's interval, and the cost is
   * one whoami and one probe signature per chain id, and two more per Safe module, a round. Without one there is no check, and nothing is signed either.
   */
  private probeChains(signer: TransactionPayoutSigner) {
    return [...new Set(this.probedNetworks(signer).map(n => n.chainId))];
  }

  private probedNetworks(signer: TransactionPayoutSigner) {
    return this.config.networks.filter(n => this.signable(n) && this.sending(n) === signer.address && (signer.kind === 'turnkey' || !!n.payout!.safe));
  }

  /**
   * A network a remote signer signs on: EIP-1559 or TRON, a test chain id or a production network with its Safe. The production switch does not matter: the probe
   * can never be mined, and the owner sees the signer in order before opening payouts.
   */
  private signable(n: ChainNetwork) {
    return !!n.payout?.enabled && n.payout.txType !== 'legacy' && (TEST_CHAIN_IDS.has(n.chainId) || (isMainnetPayout(n) && !!n.payout.safe));
  }

  /** The payout networks the reserve signing server would sign on: the Safe ones, as for the active signer. */
  private standbyNetworks() {
    return this.config.networks.filter(n => this.signable(n) && !!n.payout!.safe);
  }

  /** The Safe payout modules the signer signs a probe call for on `chainId`: those of the networks probeChains checks there, each once. */
  private probeModules(signer: TransactionPayoutSigner, chainId: number) {
    return [...new Set(this.probedNetworks(signer).filter(n => n.chainId === chainId && n.payout!.safe).map(n => n.payout!.safe!.module))];
  }

  private get signerName() { return SIGNER_NAME[this.remoteSigner!.kind]; }

  /**
   * The reserve signing server while Turnkey signs: the same check as the active signer's (its identity and the probe signatures on every
   * chain id and module of the payout networks) and the network coin on its key, daily, or every STANDBY_RETRY_MS while something is
   * missing. The owner gets a warning (payout-standby); payouts go on, and no payout is ever signed here. No step waits for it, however slowly
   * the reserve answers (reserveCheck).
   */
  private async standbyCheck(): Promise<void> {
    const standby = this.standby!, networks = this.standbyNetworks(), now = this.now();
    if (!networks.length || now < this.reserve.nextAt) return;
    this.reserve.nextAt = now + STANDBY_RETRY_MS;
    let chainId = networks[0].chainId, cause: NonNullable<ChainPayoutStandbyStatus['probe']>['cause'] = null;
    try {
      for (chainId of new Set(networks.map(n => n.chainId))) {
        await standby.probe(chainId, [...new Set(networks.filter(n => n.chainId === chainId).map(n => n.payout!.safe!.module))]);
      }
    } catch (error) {
      cause = error instanceof SignerUnavailable ? error.outage : error instanceof SignerFault && error.refusal ? error.refusal : 'answer';
    }
    if (this.stopped) return;
    const before = this.reserve.probe;
    this.reserve.probe = { at: this.now(), ok: cause === null, chainId: cause === null ? null : chainId, cause };
    if (cause !== null) {
      this.alert('', 'payout-standby', { cause }, `Chain gateway reserve payout signer did not pass its check (${cause}); payouts through Turnkey go on`, true, 'standby:' + cause);
    } else if (!before?.ok) this.log(`Chain gateway reserve payout signer ${checksumAddress(standby.address)}: check passed`);
    // The reserve signs nothing while Turnkey does: whoever else holds the shared secret shows in nothing but this.
    if (cause === null) for (const network of networks) {
      const use = this.signerDaily(network, standby);
      if (use?.transactions && this.onceToday(network, 'payout-standby', 'used')) this.alert(network, 'payout-standby', { cause: 'used', ...use },
        `Chain gateway payouts on ${network.id}: the reserve payout signer signed ${use.transactions} transactions in 24 hours while Turnkey is in use`, false, 'used');
    }
    let low = false;
    for (const network of networks) {
      if (this.stopped || this.atBudget(network)) { low = true; continue; }
      const gas = await this.rpc(network).primary.balance(standby.address).catch(() => null), least = network.payout!.lowGasWei;
      if (gas !== null) this.reserve.gas.set(network.id, gas);
      if (gas === null || gas < least) low = true;
      if (gas !== null && gas < least && this.onceToday(network, 'payout-standby', 'gas')) {
        this.alert(network, 'payout-standby', { cause: 'gas', balance: String(gas), low: String(least), symbol: network.payout!.symbol },
          `Chain gateway payouts on ${network.id}: the key of the reserve payout signer holds less native coin than the threshold`, false, 'gas');
      }
    }
    if (cause === null && !low) this.reserve.nextAt = this.now() + SIGNER_PROBE_MS;
  }

  /** The check of this step, shared by every caller while it runs (step, stepNetwork). */
  private signerCheck(): Promise<void> {
    return this.checking ??= this.checkSigner().catch(() => {
      this.log(`Chain gateway payout signer ${this.signerName}: the check failed unexpectedly; nothing new is signed until one passes`);
    }).finally(() => { this.checking = null; });
  }

  /**
   * The remote signer's check at start, again after one passed (Turnkey TURNKEY_PROBE_MS later, the own server SIGNER_PROBE_MS), and after
   * each pause of an outage: its identity (Turnkey's whoami: the configured organization and user; the own server: the configured key) and a
   * probe signature that can never be mined on every chain id of probeChains, checked like a payout's and never sent. After an outage
   * Turnkey signs only the probes its round still lacks (round). Nothing new is signed before a check passed. None runs while a refusal stands: the owner's resume lifts it and the
   * next step checks again; meanwhile a stop that could not be saved is saved again. A result that comes after a refusal or a resume
   * (another epoch) is dropped. At start a refusal saved as a stop is read first (savedRefusal).
   */
  private async checkSigner() {
    const signer = this.remoteSigner!;
    if (!this.refusalLoaded) {
      const epoch = this.signerEpoch;
      let saved: { cause: SignerRefusal; at: number } | null;
      try { saved = await this.savedRefusal(); } catch {
        this.log(`Chain gateway payout signer ${this.signerName}: the saved stops could not be read; nothing is signed until they are`);
        return;
      }
      // A resume or a refusal while they were read: they are read again at the next step.
      if (epoch !== this.signerEpoch) return;
      this.refusalLoaded = true;
      if (saved) {
        this.signerEpoch++;
        this.remote = { ...this.remote, ready: false, outage: null, refused: saved };
        this.log(`Chain gateway payout signer ${this.signerName}: the refusal (${saved.cause}) saved before the restart stands; no network signs until the owner resumes one`);
      }
    }
    if (this.remote.refused) { await this.saveStops(this.remote.refused); return; }
    if (this.now() < this.remote.probeAt) return;
    const chains = this.probeChains(signer);
    if (!chains.length) return;
    const epoch = this.signerEpoch, began = this.now(), turnkey = signer.kind === 'turnkey';
    if (!turnkey || this.round.at === null || began - this.round.at >= TURNKEY_PROBE_MS) this.round = { at: began, proven: new Set() };
    const { proven } = this.round, nextRound = this.round.at! + TURNKEY_PROBE_MS;
    let chainId = chains[0], organizationName = this.remote.last?.organizationName ?? null;
    try {
      for (chainId of chains) {
        const before = proven.size;
        ({ organizationName } = await signer.probe(chainId, this.probeModules(signer, chainId), proven));
        if (epoch !== this.signerEpoch) return;
        // Only the identity was asked when the round had every signature of the chain id already.
        if (!turnkey || proven.size > before) this.probed.set(chainId, this.now());
      }
    } catch (error) {
      if (epoch !== this.signerEpoch) return;
      const cause = error instanceof SignerUnavailable ? error.outage : error instanceof SignerFault && error.refusal ? error.refusal : 'answer';
      this.remote.last = { at: this.now(), ok: false, chainId, organizationName, cause };
      await this.signerFailed(error, 'probe');
      return;
    }
    const at = this.now();
    this.remote = { ready: true, probeAt: turnkey ? nextRound : at + SIGNER_PROBE_MS, outage: null, refused: null,
      last: { at, ok: true, chainId: null, organizationName, cause: null } };
    this.log(`Chain gateway payout signer ${this.signerName}: check passed on chain ids ${chains.join(', ')}`);
    for (const network of this.config.networks.filter(n => n.payout?.enabled)) this.signerNear(network, signer);
  }

  /**
   * At start: a refusal of the signer in use saved as the stop of an enabled payout network, with no resume by the owner after it, still stands
   * (the same as in memory before the restart): nothing is signed on any network until the owner resumes one. So a network whose stop
   * could not be saved never signs again after a restart without the owner. A refusal of the other remote signer, from
   * before the owner switched, is an ordinary stop of its networks. Null: no such refusal.
   */
  private async savedRefusal(): Promise<{ cause: SignerRefusal; at: number } | null> {
    const ids = this.config.networks.filter(n => n.payout?.enabled).map(n => n.id), prefix = SIGNER_STOP[this.remoteSigner!.kind];
    const row = await this.db.prepare(`SELECT stopped_reason,coalesce(stopped_at,0) AS at FROM chain_payout_networks WHERE network = ANY(?::text[])
      AND starts_with(stopped_reason,?) ORDER BY at DESC LIMIT 1`).get(ids, prefix);
    if (!row) return null;
    const at = Number(row.at);
    if (await this.db.prepare('SELECT 1 AS n FROM chain_payout_resumes WHERE created_at>? LIMIT 1').get(at)) return null;
    const code = String(row.stopped_reason).slice(prefix.length);
    return { cause: (code in CHAIN_SIGNER_REFUSAL_TEXT ? code : 'answer') as SignerRefusal, at };
  }

  /**
   * The stop of every enabled payout network after a refusal of the remote signer, for those not stopped yet. A stop that cannot be saved now is
   * tried again at every step while the refusal stands; meanwhile the refusal in memory keeps the network closed (block 'signer').
   */
  private async saveStops(refused: { cause: SignerRefusal; at: number }) {
    let stopped: Map<string, DatabaseRow>;
    try { stopped = await this.stops(); } catch {
      this.log(`Chain gateway payouts: the stops after ${this.signerName}'s refusal were not saved; they are tried again at the next step`);
      return;
    }
    for (const network of this.config.networks.filter(n => n.payout?.enabled && !stopped.has(n.id))) {
      if (this.remote.refused !== refused) return;
      try { await this.writeStop(network, SIGNER_STOP[this.remoteSigner!.kind] + refused.cause, refused.at); } catch {
        this.log(`Chain gateway payouts on ${network.id}: the stop after ${this.signerName}'s refusal was not saved; it is tried again at the next step`);
      }
    }
  }

  /**
   * A fault of the remote signer. SignerUnavailable: new signing waits 1, 2, 4... up to 15 minutes, then a new check; a warning once it lasts
   * CHAIN_SIGNER_WAIT_ALERT_MS, or at once when the signatures of Turnkey's plan are used up (quota). After a payout's signature Turnkey did
   * not give the pauses grow to an hour, also over checks that pass in between (streak): each try may spend one more signature. Anything else is a refusal: no network signs anything new, each enabled payout network is stopped until
   * the owner resumes it, and the owner gets an urgent alert with the cause. A payout's reserve is never touched here.
   */
  private async signerFailed(error: unknown, during: 'probe' | 'sign') {
    const now = this.now();
    if (error instanceof SignerUnavailable) {
      const o = this.remote.outage;
      // Networks sign in parallel: an outage another one already counted is not counted twice.
      if (this.remote.refused || (o && now < o.until)) return;
      const turnkey = this.remoteSigner!.kind === 'turnkey', quota = error.outage === 'quota';
      // An hour after its last pause ended without a new fault the earlier outage is over, whether or not a payout was signed since.
      const before = o ?? (turnkey && this.streak && now - this.streak.until < HOUR ? this.streak : null);
      const failures = (before?.failures ?? 0) + 1, since = before?.since ?? now;
      const signs = (before && this.streak ? this.streak.signs : 0) + (during === 'sign' ? 1 : 0);
      const longest = turnkey && during === 'sign' && !quota ? TURNKEY_SIGN_WAIT_MAX_MS : SIGNER_WAIT_MAX_MS;
      const until = now + Math.min(longest, MINUTE * 2 ** Math.min((turnkey && during === 'sign' ? signs : failures) - 1, 10));
      this.streak = { since, failures, signs, until };
      // Only a signature shows that the plan has some again: the next check makes one of the round's probes once more.
      if (quota && during === 'sign') this.round.proven.delete([...this.round.proven].at(-1) ?? '');
      this.remote = { ...this.remote, ready: false, probeAt: until, outage: { cause: error.outage, since, failures, until } };
      this.log(`Chain gateway payout signer ${this.signerName} did not answer (${error.outage}, ${during}); new payouts wait until ${new Date(until).toISOString()}`);
      // Minutes do not bring a used up quota back: the owner hears of it at once.
      if (quota || now - since >= CHAIN_SIGNER_WAIT_ALERT_MS) {
        this.alert('', 'payout-signer-wait', { cause: error.outage, since, ...(this.remoteSigner!.kind === 'server' ? { kind: 'server' } : {}) },
          `Chain gateway payout signer ${this.signerName} has not answered since `
          + `${new Date(since).toISOString()} (${error.outage}); new payouts wait and it is asked again`, true, quota ? 'quota' : undefined);
      }
      return;
    }
    const cause: SignerRefusal = error instanceof SignerFault && error.refusal ? error.refusal : 'answer';
    if (this.remote.refused) return;
    const refused = { cause, at: now };
    this.signerEpoch++;
    this.remote = { ...this.remote, ready: false, outage: null, refused };
    this.round = { at: null, proven: new Set() };
    const kind = this.remoteSigner!.kind;
    this.alert('', 'payout-signer', { kind, cause, during }, `Chain gateway payout signer ${this.signerName} refused (${cause}, ${during}); `
      + 'no network signs a new payout until the owner resumes it', false, kind + ':' + cause);
    await this.saveStops(refused);
  }

  /** Attempts of the payout's current round, oldest first. */
  private async attempts(row: DatabaseRow) {
    return this.db.prepare('SELECT * FROM chain_payout_txs WHERE payout_id=? AND round=? ORDER BY attempt').all(row.id, row.round);
  }

  /** Sends saved bytes only, alternating which provider goes first; as the sweeper does. */
  private async send(network: ChainNetwork, payoutId: string, hash: string): Promise<SendOutcome> {
    const db = this.db, rpc = this.rpc(network);
    const tx = await db.prepare('SELECT raw,sends,max_fee_wei,gas_limit FROM chain_payout_txs WHERE hash=? AND payout_id=?').get(hash, payoutId);
    if (!tx) return 'failed';
    const bytes = String(tx.raw), order: Role[] = Number(tx.sends) % 2 === 0 ? ['primary', 'secondary'] : ['secondary', 'primary'];
    let rejected = 0, unclassified = 0;
    for (const role of order) {
      const now = this.now();
      await this.write(network, () => db.prepare('UPDATE chain_payout_txs SET sends=sends+1,last_sent_at=? WHERE hash=?').run(now, hash));
      try {
        await rpc[role].send(bytes, hash);
      } catch (error) {
        if (!(error instanceof ChainRpcError)) throw error;
        const reason = error.reason;
        if (reason === 'nonce-low' || reason === 'underpriced' || reason === 'funds') {
          await this.write(network, async () => {
            await db.prepare('UPDATE chain_payout_txs SET refusal=? WHERE hash=?').run(reason, hash);
            if (reason === 'nonce-low') await db.prepare("UPDATE chain_payouts SET next_check_at=?,updated_at=? WHERE id=? AND state='sending'").run(now, now, payoutId);
          });
          if (reason === 'funds' && network.payout) {
            const gas = await rpc.primary.balance(this.sending(network) ?? network.payout.treasury).catch(() => null);
            this.wait(network, 'gas', PAYOUT_FUNDS_WAIT_MS);
            const needed = BigInt(String(tx.max_fee_wei)) * BigInt(tx.gas_limit);
            this.alert(network, 'payout-gas-empty', { needed: String(needed), balance: gas === null ? '0' : String(gas), symbol: network.payout.symbol },
              `Chain gateway payouts on ${network.id}: a provider refused the transfer for lack of native coin`, true);
          }
          return reason;
        }
        if (reason === 'rejected') rejected++;
        else if (reason === 'unclassified') unclassified++;
        await this.write(network, () => db.prepare(`UPDATE chain_payout_txs SET unanswered=unanswered+?,
          refusal=CASE WHEN refusal IN ('underpriced','funds') THEN NULL ELSE refusal END WHERE hash=?`).run(reason === undefined ? 1 : 0, hash));
        continue;
      }
      await this.write(network, async () => {
        await db.prepare('UPDATE chain_payout_txs SET accepted_at=COALESCE(accepted_at,?),refusal=NULL WHERE hash=?').run(now, hash);
        await db.prepare("UPDATE chain_payouts SET accepted_at=COALESCE(accepted_at,?),updated_at=? WHERE id=? AND state='sending'").run(now, now, payoutId);
      });
      return 'accepted';
    }
    if (rejected === order.length) return this.refused(network, payoutId, hash);
    if (rejected + unclassified === order.length) {
      const rounds = await this.write(network, async () => {
        const row = await db.prepare('UPDATE chain_payout_txs SET unclassified=unclassified+1 WHERE hash=? AND accepted_at IS NULL RETURNING unclassified').get(hash);
        return row ? Number(row.unclassified) : 0;
      });
      if (rounds >= UNCLASSIFIED_ROUNDS) return this.refused(network, payoutId, hash);
    }
    return 'failed';
  }

  /**
   * Both providers refused an attempt for good. A signed payout is never released back to the queue: its money stays reserved and
   * its nonce stays its own, so at most one of its transactions can ever run, also if a refused attempt turns up again later (from a
   * pool or a copy of the database). Both providers are asked about every attempt first: one either of them knows is followed as
   * accepted. Otherwise the attempt is marked refused and replace() signs a new one at the same nonce after PAYOUT_PAUSE_MS, under the
   * settings of that time; the owner may also cancel the payout once it is stuck.
   */
  private async refused(network: ChainNetwork, payoutId: string, hash: string): Promise<SendOutcome> {
    const db = this.db, rpc = this.rpc(network);
    const row = await db.prepare("SELECT * FROM chain_payouts WHERE id=? AND state='sending'").get(payoutId);
    if (!row) return 'rejected';
    const known: string[] = [];
    for (const attempt of await this.attempts(row)) {
      const answers = await Promise.all(ROLES.map(role => rpc[role].transaction(String(attempt.hash)).catch(error => {
        if (!(error instanceof ChainRpcError)) throw error;
        return null;
      })));
      if (answers.includes(true)) known.push(String(attempt.hash));
    }
    const now = this.now();
    await this.write(network, async () => {
      if (!known.includes(hash)) await db.prepare("UPDATE chain_payout_txs SET refusal='rejected' WHERE hash=?").run(hash);
      for (const taken of known) await db.prepare('UPDATE chain_payout_txs SET accepted_at=COALESCE(accepted_at,?),refusal=NULL WHERE hash=?').run(now, taken);
      if (known.length) await db.prepare("UPDATE chain_payouts SET accepted_at=COALESCE(accepted_at,?),updated_at=? WHERE id=? AND state='sending'").run(now, now, payoutId);
    });
    if (known.includes(hash)) return 'accepted';
    if (!known.length) {
      this.wait(network, 'rejected', PAYOUT_PAUSE_MS);
      this.alert(network, 'payout-rejected', { payout: payoutId },
        `Chain gateway payout ${payoutId} on ${network.id}: both providers refused the transfer; it is signed again at the same nonce after a pause`, false, payoutId);
    }
    return 'rejected';
  }

  private async schedule(network: ChainNetwork, payoutId: string, outcome?: SendOutcome) {
    if (outcome === 'nonce-low') return;
    const row = await this.db.prepare(`SELECT accepted_at,signed_at,(SELECT t.sends FROM chain_payout_txs t WHERE t.payout_id=p.id AND t.round=p.round
      ORDER BY t.attempt DESC LIMIT 1) AS sends FROM chain_payouts p WHERE p.id=? AND p.state='sending'`).get(payoutId);
    if (!row) return;
    const now = this.now(), age = now - Number(row.signed_at);
    const next = now + (outcome === 'funds' ? PAYOUT_FUNDS_WAIT_MS : row.accepted_at === null ? backoff(UNACCEPTED_CHECK_MS, Number(row.sends ?? 0))
      : age < FIRST_PHASE_MS ? Math.max(UNACCEPTED_CHECK_MS, 2 * network.blockSeconds * 1000) : MINUTE);
    await this.write(network, () => this.db.prepare("UPDATE chain_payouts SET next_check_at=?,updated_at=? WHERE id=? AND state='sending'").run(next, now, payoutId));
  }

  private async follow(network: ChainNetwork, row: DatabaseRow) {
    if (row.state === 'sending') await this.followUnseen(network, row);
    else await this.followSeen(network, row);
  }

  private async missed(network: ChainNetwork, row: DatabaseRow) {
    const now = this.now(), last = time(row.missed_at), counted = last === null || now - last >= PAYOUT_RETRY_MS;
    const misses = Number(row.misses) + (counted ? 1 : 0), at = counted ? now : last!;
    if (misses >= FOREIGN_CHECKS) return true;
    await this.write(network, () => this.db.prepare("UPDATE chain_payouts SET misses=?,missed_at=?,next_check_at=?,updated_at=? WHERE id=? AND state IN ('sending','sent')")
      .run(misses, at, at + PAYOUT_RETRY_MS, now, row.id));
    return false;
  }

  /**
   * True when either provider knows any of the attempts (in a pool or a block), or does not answer: then nothing counts as missing. On TRON a
   * transaction that failed in a block stays known and took no number: one past its end on both providers proves nothing any more.
   */
  private async anyKnown(network: ChainNetwork, attempts: DatabaseRow[]) {
    const rpc = this.rpc(network);
    if (isTron(network)) {
      const heads = await Promise.all(ROLES.map(role => rpc[role].finalized()));
      attempts = attempts.filter(attempt => !past(tronEnd(String(attempt.raw)), heads));
    }
    for (const attempt of attempts) {
      const answers = await Promise.all(ROLES.map(role => rpc[role].transaction(String(attempt.hash)).catch(error => {
        if (!(error instanceof ChainRpcError)) throw error;
        return null;
      })));
      if (answers.some(answer => answer !== false)) return true;
    }
    return false;
  }

  /** Not in a block yet: replace or resend while the nonce is unused, find the receipt once it is used. */
  private async followUnseen(network: ChainNetwork, row: DatabaseRow) {
    const rpc = this.rpc(network), db = this.db, id = String(row.id), nonce = BigInt(row.nonce), counter = this.nonceCounter(network, row);
    const cancelling = row.cancel_requested_at !== null;
    const latest = await rpc.primary.nonce(counter, 'latest');
    if (latest <= nonce) {
      if (await this.releaseExpired(network, row)) return;
      const all = await this.attempts(row);
      if (!all.length) return;
      const replacement = isTron(network) ? await this.renew(network, row, all) : network.payout ? await this.replace(network, row, all) : null;
      if (replacement === 'released') return;
      let outcome: SendOutcome | undefined;
      if (replacement) outcome = await this.send(network, id, replacement);
      else {
        // While the owner's cancel is on its way only cancel transactions are sent again: the payout's own transfers are left to drop out.
        const attempts = cancelling && all.some(a => a.kind === 'cancel') ? all.filter(a => a.kind === 'cancel') : all;
        const newest = [...attempts].reverse(), target = resendTarget(attempts);
        const taken = target.accepted_at === null ? newest.find(a => a !== target && a.accepted_at !== null && a.refusal !== 'rejected') : undefined;
        const due = (attempt: DatabaseRow) => {
          const sent = time(attempt.last_sent_at);
          return sent === null || this.now() - sent >= (attempt.accepted_at === null ? backoff(REBROADCAST_NEW_MS, Number(attempt.sends)) : REBROADCAST_MS);
        };
        if (due(target)) outcome = await this.send(network, id, String(target.hash));
        if (taken && outcome !== 'accepted' && outcome !== 'nonce-low' && outcome !== 'funds' && due(taken)) {
          const other = await this.send(network, id, String(taken.hash));
          if (other === 'nonce-low' || other === 'funds') outcome = other;
        }
      }
      if (this.now() - Number(row.signed_at) >= PAYOUT_STUCK_ALERT_MS && !this.stuckAlerted.has(id + ':' + row.round)) {
        this.stuckAlerted.add(id + ':' + row.round);
        this.alert(network, 'payout-stuck', { payout: id }, `Chain gateway payout ${id} on ${network.id}: nonce ${nonce}, not in a block for over an hour`, false, id);
      }
      await this.schedule(network, id, outcome);
      return;
    }
    // Every attempt the payout ever had, transfers and cancels: earlier rounds share nothing with this nonce unless a foreign transaction
    // took theirs, but a receipt of any of them is this payout's transaction all the same.
    const attempts = await this.db.prepare('SELECT hash,raw FROM chain_payout_txs WHERE payout_id=? ORDER BY round DESC,attempt DESC').all(id);
    for (const role of ROLES) {
      for (const attempt of attempts) {
        const receipt = await rpc[role].receipt(String(attempt.hash), String(row.token), RECEIPT_LOGS, [TRANSFER_TOPIC]);
        if (!receipt) continue;
        const now = this.now();
        await this.write(network, async () => {
          const changed = await db.prepare(`UPDATE chain_payouts SET state='sent',seen_hash=?,seen_block=?,seen_block_hash=?,receipt_checks=0,misses=0,
            missed_at=NULL,next_check_at=?,updated_at=? WHERE id=? AND state='sending'`).run(receipt.transactionHash, receipt.blockNumber, receipt.blockHash,
            now + MINUTE, now, id);
          if (changed.changes && !cancelling) {
            await db.prepare(`UPDATE crypto_operations SET state='sent',detail=jsonb_set(detail::jsonb,'{txHash}',to_jsonb(?::text))::text,updated_at=?
              WHERE id=? AND state NOT IN ('finished','refunded')`).run(receipt.transactionHash, now, id);
          }
        });
        this.log(`Chain gateway payout ${id} on ${network.id}: nonce ${nonce}, in block ${receipt.blockNumber}`);
        return;
      }
    }
    // None of our attempts has a receipt. The nonce counts as used by someone else only on positive evidence: final on both providers,
    // neither provider knows any attempt, over FOREIGN_CHECKS checks. A provider that knows one only lags with its receipt.
    const final = await Promise.all(ROLES.map(role => rpc[role].nonce(counter, 'finalized')));
    const now = this.now();
    if (final.every(n => n > nonce)) {
      if (await this.anyKnown(network, attempts)) {
        await this.write(network, () => db.prepare("UPDATE chain_payouts SET misses=0,missed_at=NULL,next_check_at=?,updated_at=? WHERE id=? AND state='sending'")
          .run(now + PAYOUT_RETRY_MS, now, id));
        return;
      }
      if (!await this.missed(network, row)) return;
      // The nonce went to an expired attempt of another payout of ours (releaseExpired), not to a stranger: nothing is stopped.
      if (await this.ownNonce(network, row)) await this.release(network, row);
      else await this.foreign(network, row);
      return;
    }
    await this.write(network, () => db.prepare("UPDATE chain_payouts SET next_check_at=?,updated_at=? WHERE id=? AND state='sending'").run(now + PAYOUT_RETRY_MS, now, id));
  }

  /**
   * A higher price for the same nonce, signed under the current settings and saved before it is sent: when the newest attempt was refused
   * as underpriced (at most once per replaceAfter), refused by both providers (after PAYOUT_PAUSE_MS), or is older than replaceAfter while
   * the market is above it; after MAX_ATTEMPTS at most once per PAYOUT_PAUSE_MS. The fee and the transaction type may have changed since;
   * the casino wallet, its key and the chain id must not. Once the owner asked to cancel, the transaction is the zero-value transfer of
   * the casino wallet to itself, the first one signed at once.
   */
  private async replace(network: ChainNetwork, row: DatabaseRow, attempts: DatabaseRow[]): Promise<string | null> {
    const settings = network.payout!, newest = attempts[attempts.length - 1], now = this.now();
    if (!this.signer || this.signerBroken || this.signingHeld) return null;
    // In Safe mode the same module call as the round's first attempt, which needs a Safe network still; a direct payout needs a direct one.
    if (this.signer.address !== this.nonceOwner(row) || newest.sender !== this.signer.address || settings.treasury !== row.treasury
      || Number(row.chain_id) !== network.chainId || (row.sender !== null) !== !!settings.safe) return null;
    // The payout key was used outside the service and paused the module: nothing more is signed for the network until the owner resumes it.
    if (await this.safePaused(network)) return null;
    const cancel = row.cancel_requested_at !== null, start = cancel && newest.kind !== 'cancel';
    const underpriced = newest.refusal === 'underpriced', rejected = newest.refusal === 'rejected', age = now - Number(newest.created_at);
    // The own signing server has no signature left for this network today: asked again with the queue's pause; the owner's cancel asks at once.
    const wait = this.state(network).wait;
    if (!start) {
      if (wait?.reason === 'signer-daily' && now < wait.until) return null;
      if (age < (rejected ? PAYOUT_PAUSE_MS : replaceAfter(network))) return null;
      if (attempts.length >= MAX_ATTEMPTS && age < PAYOUT_PAUSE_MS) return null;
    }
    const token = this.token(network, row.token);
    if (!cancel && !token) return null;
    const txType = settings.txType, rpc = this.rpc(network), fees = await rpc.primary.fees(txType);
    const oldTip = BigInt(String(newest.tip_wei)), oldMax = BigInt(String(newest.max_fee_wei)), own = this.nonceOwner(row);
    const gasLimit = cancel ? await this.fixedGas(network, own, own, '0x', CANCEL_GAS) : BigInt(row.gas_limit);
    const cap = min(settings.maxFeeWei, RPC_FEE_CAP_WEI / gasLimit), forced = start || underpriced || rejected;
    let tip: bigint, maxFee: bigint;
    if (txType === 'eip1559') {
      if (fees.nextBase === null) throw new ChainRpcError('Invalid fee history');
      const B = fees.nextBase, T = min(max(fees.tip ?? 0n, settings.minTipWei), settings.maxFeeWei);
      if (!forced && !(oldMax < B + T || oldTip < T)) return null;
      const wanted = max(bump(oldTip), T, settings.minTipWei);
      maxFee = min(cap, max(bump(oldMax), 2n * B + wanted));
      tip = min(wanted, maxFee);
    } else {
      if (fees.gasPrice === null) throw new ChainRpcError('Invalid gas price');
      const G = max(fees.gasPrice, settings.minTipWei);
      if (!forced && !(oldMax < G)) return null;
      tip = maxFee = min(cap, max(bump(oldMax), G));
    }
    // A replacement must be higher in both prices, or the providers keep the attempt they hold.
    if (maxFee < bump(oldMax) || tip < bump(oldTip)) {
      if (now - Number(row.signed_at) >= PAYOUT_FEE_ALERT_MS) {
        this.alert(network, 'payout-fee', { payout: String(row.id), cap: priceText(network, settings.maxFeeWei) },
          `Chain gateway payout ${row.id} on ${network.id}: the price cannot be raised within the ceiling`, true, String(row.id));
      }
      return null;
    }
    let fields: SweepTxFields;
    try {
      if (cancel) {
        fields = buildCancelTransaction(network, String(row.treasury), BigInt(row.nonce), { tip, maxFee }, undefined, gasLimit);
        fields.to = own;
      } else {
        const call = this.paymentCall(network, row, Number(row.signed_at), BigInt(row.nonce));
        if (!call) return null;
        fields = { ...buildPayoutTransaction(network, token!.contract, String(row.address), BigInt(String(row.raw_amount)),
          BigInt(row.nonce), { tip, maxFee }, gasLimit), ...call };
      }
    } catch { return null; }
    return this.another(network, row, newest, fields);
  }

  /** Signs the next attempt of a payout in flight at its nonce and saves it before it is sent; its hash, or null when it was not signed or saved. */
  private async another(network: ChainNetwork, row: DatabaseRow, newest: DatabaseRow, fields: SweepTxFields): Promise<string | null> {
    const signature = await this.sign(network, fields), cancel = row.cancel_requested_at !== null;
    if (!signature) return null;
    const signed = signedRaw(fields, signature), hash = transactionHash(signed), at = this.now(), kind = cancel ? 'cancel' : 'transfer';
    let written: boolean;
    try {
      written = await this.write(network, async () => {
        const open = await this.db.prepare("SELECT round,cancel_requested_at FROM chain_payouts WHERE id=? AND state='sending'").get(row.id);
        const last = await this.db.prepare('SELECT max(attempt) AS n FROM chain_payout_txs WHERE payout_id=?').get(row.id);
        if (!open || Number(open.round) !== Number(row.round) || (open.cancel_requested_at !== null) !== cancel || Number(last?.n) !== Number(newest.attempt)) return false;
        if (this.signerBroken || this.stopped || this.signingHeld) return false;
        await this.db.prepare(`INSERT INTO chain_payout_txs(hash,payout_id,round,nonce,attempt,raw,kind,sender,tx_type,gas_limit,max_fee_wei,tip_wei,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(hash, row.id, row.round, row.nonce, Number(newest.attempt) + 1, signed, kind, this.nonceOwner(row), fields.type,
          fields.gasLimit, fields.maxFee, fields.tip, at);
        if (!cancel) await this.db.prepare("UPDATE chain_payouts SET tx_type=?,gas_limit=?,updated_at=? WHERE id=? AND state='sending'").run(fields.type, fields.gasLimit, at, row.id);
        return true;
      });
    } catch (error) {
      if (!uniqueViolation(error)) throw error;
      written = false;
    }
    if (!written) return null;
    this.log(`Chain gateway payout ${row.id} on ${network.id}: nonce ${row.nonce}, ${cancel ? 'cancel' : 'attempt'} ${Number(newest.attempt) + 1} signed`);
    return hash;
  }

  /**
   * TRON: whether no attempt of a payout in flight can get into a block any more: the final blocks of both providers are past the end of every
   * one, and the final count of the vault, read after them, still stands at the payout's number.
   */
  private async over(network: ChainNetwork, row: DatabaseRow, attempts: DatabaseRow[]) {
    const ends = attempts.map(attempt => tronEnd(String(attempt.raw))), rpc = this.rpc(network), now = BigInt(this.now());
    if (ends.some(end => end === null || now < end)) return false;
    const heads = await Promise.all(ROLES.map(role => rpc[role].finalized()));
    if (!ends.every(end => past(end, heads))) return false;
    const counts = await Promise.all(ROLES.map(role => rpc[role].nonce(this.nonceCounter(network, row), 'finalized')));
    return counts.every(count => count <= BigInt(row.nonce));
  }

  /**
   * TRON: an attempt waits for a block until its own end at the price of the network, and only the owner's cancel is signed beside it: the
   * vault takes the number once, whichever comes first. Once all attempts are over, with no block or with one they failed in, the same payment
   * is signed anew with a new end, by the same pauses as replace(). A payment that cannot be made any more (the vault refuses it, its day has
   * passed, the key or the vault is another one by now) goes back to the owner unsigned: 'released'. Null while an attempt may still run, or
   * while the signer, the coin or the price is waited for.
   */
  private async renew(network: ChainNetwork, row: DatabaseRow, attempts: DatabaseRow[]): Promise<string | 'released' | null> {
    const newest = attempts[attempts.length - 1], settings = network.payout, signer = this.signer?.address, now = this.now(), id = String(row.id);
    const own = !!settings?.safe && settings.treasury === row.treasury && Number(row.chain_id) === network.chainId && signer === newest.sender;
    const cancel = row.cancel_requested_at !== null, handBack = async () => { await this.handBack(network, row, null); return 'released' as const; };
    if (!own) return await this.over(network, row, attempts) ? handBack() : null;
    if (this.signerBroken || this.signingHeld || await this.safePaused(network)) return null;
    if (!cancel || newest.kind === 'cancel') {
      const wait = this.state(network).wait;
      if (wait && now < wait.until && (wait.reason === 'signer-daily' || wait.reason === 'gas' || wait.reason === 'gas-cap')) return null;
      if ((newest.refusal === 'rejected' || attempts.length >= MAX_ATTEMPTS) && now - Number(newest.created_at) < PAYOUT_PAUSE_MS) return null;
      if (!await this.over(network, row, attempts)) return null;
    }
    const rpc = this.rpc(network), { gasPrice: price } = await rpc.primary.fees('tron'), nonce = BigInt(row.nonce);
    if (price === null) throw new ChainRpcError('Invalid gas price');
    if (price > settings.maxFeeWei) {
      if (now - Number(row.signed_at) >= PAYOUT_FEE_ALERT_MS) {
        this.alert(network, 'payout-fee', { payout: id, cap: priceText(network, settings.maxFeeWei) }, `Chain gateway payout ${id} on ${network.id}: the price is above the ceiling`, true, id);
      }
      return null;
    }
    let build: (tron: TronPart | undefined) => SweepTxFields;
    if (cancel) build = tron => ({ ...buildCancelTransaction(network, String(row.treasury), nonce, { tip: price, maxFee: price }, tron) });
    else {
      const call = this.paymentCall(network, row, Number(row.signed_at), nonce), token = this.token(network, row.token);
      const estimate = call && token ? await this.estimate(network, signer!, call) : null;
      if (estimate === null) return handBack();
      const gasLimit = ceilDiv(estimate * 13n, 10n), cap = payoutGasCap(network);
      if (gasLimit > cap) { this.estimateWait(network, id, { cause: 'gas', gas: String(gasLimit), cap: String(cap) }); return null; }
      build = tron => ({ ...buildPayoutTransaction(network, token!.contract, String(row.address), BigInt(String(row.raw_amount)), nonce, { tip: price, maxFee: price },
        gasLimit, tron), ...call! });
    }
    const fields = build(await this.tronPart(network, signer!)), needed = await this.mostCoin(network, signer!, fields), gas = await rpc.primary.balance(signer!);
    await this.saveBalances(network, settings.treasury, { gas });
    if (gas < needed) { this.gasShort(network, needed, gas); return null; }
    return this.another(network, row, newest, fields);
  }

  /** In a block: the payout ends only once both providers have the block final and describe the receipt the same way. */
  private async followSeen(network: ChainNetwork, row: DatabaseRow) {
    const rpc = this.rpc(network), db = this.db, id = String(row.id), seen = BigInt(row.seen_block);
    const heads = await Promise.all([rpc.primary.finalized(), rpc.secondary.finalized()]);
    const final = min(...heads.map(h => h.number));
    const wait = (block: bigint) => Math.min(Math.max(Number(block - final) * network.blockSeconds * 1000, MINUTE), 10 * MINUTE);
    if (final < seen) {
      const now = this.now();
      await this.write(network, () => db.prepare("UPDATE chain_payouts SET next_check_at=?,updated_at=? WHERE id=? AND state='sent'").run(now + wait(seen), now, id));
      return;
    }
    const hash = String(row.seen_hash), token = String(row.token);
    const [a, b] = await Promise.all([rpc.primary.receipt(hash, token, RECEIPT_LOGS, [TRANSFER_TOPIC]), rpc.secondary.receipt(hash, token, RECEIPT_LOGS, [TRANSFER_TOPIC])]);
    const now = this.now();
    if (!a && !b) {
      // Gone from both in a block both count final: after FOREIGN_CHECKS checks the transfer was dropped by a reorganisation before
      // finality, and following starts over (its saved bytes are sent again).
      if (!await this.missed(network, row)) return;
      await this.write(network, async () => {
        const changed = await db.prepare(`UPDATE chain_payouts SET state='sending',seen_hash=NULL,seen_block=NULL,seen_block_hash=NULL,misses=0,missed_at=NULL,
          next_check_at=?,updated_at=? WHERE id=? AND state='sent'`).run(now, now, id);
        if (changed.changes) await db.prepare("UPDATE crypto_operations SET state='sending',updated_at=? WHERE id=? AND state='sent'").run(now, id);
      });
      this.log(`Chain gateway payout ${id} on ${network.id}: nonce ${row.nonce}, reorged out`);
      return;
    }
    if (a && b && sameReceipt(a, b)) {
      if (a.blockNumber <= final && a.from === this.nonceOwner(row)) { await this.complete(network, row, a); return; }
      if (a.blockNumber > final) {
        await this.write(network, () => db.prepare(`UPDATE chain_payouts SET seen_block=?,seen_block_hash=?,misses=0,missed_at=NULL,next_check_at=?,updated_at=?
          WHERE id=? AND state='sent'`).run(a.blockNumber, a.blockHash, now + wait(a.blockNumber), now, id));
        return;
      }
    }
    const checks = Number(row.receipt_checks) + 1;
    await this.write(network, () => db.prepare("UPDATE chain_payouts SET receipt_checks=?,misses=0,missed_at=NULL,next_check_at=?,updated_at=? WHERE id=? AND state='sent'")
      .run(checks, now + (checks > RECEIPT_ALERT_CHECKS ? 10 * MINUTE : MINUTE), now, id));
    if (checks === RECEIPT_ALERT_CHECKS) {
      this.alert(network, 'payout-receipt', { payout: id }, `Chain gateway payout ${id} on ${network.id}: providers disagree on the transfer after ${checks} checks`, false, id);
    }
  }

  /**
   * Safe mode: a payout sent by a payout key the owner has replaced since (setPayer) is not in a block. Only that key could reprice or
   * cancel it, so its saved bytes are sent again until they get into a block (the module refuses them, and the money returns) or their
   * deadline has passed: the final block of both providers is past it and its nonce is unused there, so no attempt ran and none can pay any
   * more wherever it is still held. Then the payout goes to the owner, who approves it again (the new key signs a new call; the module
   * pays one payout id only once) or returns the money; either searches the chain first. Until then the queue of the network waits: one
   * payout is in flight at a time. True when the payout was handled here.
   */
  private async releaseExpired(network: ChainNetwork, row: DatabaseRow): Promise<boolean> {
    if (isTron(network) || row.sender === null || !this.signer || this.signer.address === row.sender
      || this.now() <= Number(safePayDeadline(Number(row.signed_at))) * 1000) return false;
    const rpc = this.rpc(network), heads = await Promise.all(ROLES.map(role => rpc[role].finalized()));
    const attempts = await this.attempts(row);
    if (!attempts.length || !attempts.every(attempt => expiredAttempt(attempt, heads))) return false;
    // Read after the final blocks, so usually at later ones. A node behind them may miss a use: the owner's decision searches the chain again.
    const used = await Promise.all(ROLES.map(role => rpc[role].nonce(String(row.sender), 'finalized')));
    if (used.some(n => n > BigInt(row.nonce))) return false;
    await this.handBack(network, row, null);
    return true;
  }

  /**
   * A payout whose nonce went to an expired attempt of another payout of ours (ownNonce): its own attempts can never run. Like foreign(),
   * the chain is searched once more: a transfer of one of its attempts is followed to its end, an attempt that may still run is waited
   * for, and a transfer no payout explains goes to the owner with it as evidence. Nothing is stopped.
   */
  private async release(network: ChainNetwork, row: DatabaseRow) {
    const scan = await this.search(network, row, false);
    if (scan.paid) { await this.adopt(network, row, scan.paid); return; }
    if (scan.pending) return;
    await this.handBack(network, row, scan.evidence ? { kind: 'transfer', txHash: scan.evidence.hash, block: Number(scan.evidence.block) } : null);
  }

  /** Hands a payout whose attempts cannot pay any more to the owner, unsigned and without a stop of the network; its reserve stays. */
  private async handBack(network: ChainNetwork, row: DatabaseRow, evidence: ChainPayoutEvidence | null) {
    const now = this.now(), reason: ChainPayoutReview = evidence ? 'transfer' : 'expired';
    if (!await this.write(network, () => this.unsign(network, row, reason, evidence, now))) return;
    // The background search proves the blocks since the request at once, so the owner's decision does not wait for it long.
    this.state(network).scanAt = 0;
    const params = { payout: String(row.id), units: String(row.amount_units), token: String(row.symbol) };
    if (evidence) {
      this.alert(network, 'payout-found', params, `Chain gateway payout ${row.id} on ${network.id}: a transfer of it is on the chain without a record; waits for the owner`,
        false, String(row.id));
    } else {
      this.alert(network, 'payout-approval', { ...params, reasons: reason }, `Chain gateway payout ${row.id} on ${network.id}: nonce ${row.nonce}, not in a block `
        + 'and past its end, so it can pay nothing any more; waits for the owner', false, String(row.id));
    }
  }

  /** Inside a write: a payout in flight whose attempts cannot run any more waits for the owner unsigned; its reserve stays. False: it moved on. */
  private async unsign(network: ChainNetwork, row: DatabaseRow, review: ChainPayoutReview, evidence: ChainPayoutEvidence | null, now: number) {
    const db = this.db;
    if (!(await db.prepare(`UPDATE chain_payouts SET state='approval',approval=NULL,review=?,evidence=coalesce(?,evidence),nonce=NULL,treasury=NULL,
      sender=NULL,tx_type=NULL,gas_limit=NULL,accepted_at=NULL,cancel_requested_at=NULL,misses=0,missed_at=NULL,next_check_at=?,updated_at=?
      WHERE id=? AND state='sending'`).run(JSON.stringify([review]), evidence ? JSON.stringify(evidence) : null, now, now, row.id)).changes) return false;
    await db.prepare("UPDATE crypto_operations SET state='approval',updated_at=? WHERE id=? AND state NOT IN ('finished','refunded')").run(now, row.id);
    // The sender's next nonce is asked from the chain again: the released one may still be used by an expired attempt.
    await db.prepare('UPDATE chain_payout_networks SET next_nonce=NULL,updated_at=? WHERE network=? AND coalesce(sender,treasury)=?')
      .run(now, network.id, this.nonceOwner(row));
    return true;
  }

  /** Whether the chain used the nonce of `row` for an attempt of another payout sent from the same account (on TRON to the same vault). */
  private async ownNonce(network: ChainNetwork, row: DatabaseRow): Promise<boolean> {
    const others = await this.db.prepare(`SELECT t.hash,t.raw,p.token FROM chain_payout_txs t JOIN chain_payouts p ON p.id=t.payout_id
      WHERE p.network=? AND t.sender=? AND t.nonce=? AND t.payout_id<>?`).all(network.id, this.nonceOwner(row), row.nonce, row.id);
    const rpc = this.rpc(network);
    for (const other of others) {
      if (isTron(network) && tronTarget(String(other.raw)) !== row.treasury) continue;
      const receipts = await Promise.all(ROLES.map(role => rpc[role].receipt(String(other.hash), String(other.token), RECEIPT_LOGS, [TRANSFER_TOPIC])));
      if (receipts.some(Boolean)) return true;
    }
    return false;
  }

  /**
   * Our nonce was used by a transaction that is not ours, on positive evidence. The chain is searched once more for the payout: a transfer
   * of one of its attempts (a receipt index lagging behind) is followed as usual; a transfer no payout explains sends it to the owner with
   * that evidence. Otherwise the payout waits for the owner unsigned (none of its attempts can be mined any more). Payouts on the network
   * stop either way: the casino wallet sent a transaction this database does not know. Only the owner resumes the network.
   */
  private async foreign(network: ChainNetwork, row: DatabaseRow) {
    const scan = await this.search(network, row, false);
    if (scan.paid) { await this.adopt(network, row, scan.paid); return; }
    if (scan.pending) return;
    const now = this.now(), db = this.db;
    const evidence: ChainPayoutEvidence | null = scan.evidence ? { kind: 'transfer', txHash: scan.evidence.hash, block: Number(scan.evidence.block) } : null;
    const done = await this.write(network, async () => {
      const changed = (await db.prepare(`UPDATE chain_payouts SET state='approval',approval=NULL,review=?,evidence=coalesce(?,evidence),nonce=NULL,treasury=NULL,
        sender=NULL,tx_type=NULL,gas_limit=NULL,accepted_at=NULL,misses=0,missed_at=NULL,next_check_at=?,updated_at=? WHERE id=? AND state='sending'`)
        .run(JSON.stringify([evidence ? 'transfer' : 'foreign']), evidence ? JSON.stringify(evidence) : null, now, now, row.id)).changes > 0;
      if (!changed) return false;
      await db.prepare("UPDATE crypto_operations SET state='approval',updated_at=? WHERE id=? AND state NOT IN ('finished','refunded')").run(now, row.id);
      await db.prepare(`UPDATE chain_payout_networks SET next_nonce=NULL,stopped_reason=?,stopped_at=?,stop_seq=stop_seq+1,updated_at=?
        WHERE network=? AND stopped_reason IS NULL`).run('foreign transaction at nonce ' + row.nonce, now, now, network.id);
      return true;
    });
    if (!done) return;
    this.alert(network, 'payout-key', { nonce: String(row.nonce) },
      `Chain gateway payout ${row.id} on ${network.id}: nonce ${row.nonce} of the casino wallet was used outside the payment service; payouts stop`, false, String(row.nonce));
    if (evidence) {
      this.alert(network, 'payout-found', { payout: String(row.id), units: String(row.amount_units), token: String(row.symbol) },
        `Chain gateway payout ${row.id} on ${network.id}: a transfer of it is on the chain without a record; waits for the owner`, false, String(row.id));
    }
    // Safe mode: the payout key itself was used outside the service; it pauses the module on chain too.
    if (network.payout?.safe && row.sender !== null && row.sender !== undefined) await this.safePause(network, BigInt(row.nonce), String(row.sender));
  }

  /**
   * Ends a payout from its final receipt, once. Status 1 with the exact transfer: the reserve goes to the casino. Status 1 without it:
   * the money stays reserved and the payout goes to the owner. Status 0: the money returns to the player. The owner's cancel transaction
   * returns the money only once the chain shows no transfer of the payout. All of them use up the nonce.
   */
  private async complete(network: ChainNetwork, row: DatabaseRow, receipt: SweepReceipt) {
    const id = String(row.id), nonce = BigInt(row.nonce), now = this.now(), db = this.db;
    const fee = receipt.gasUsed * receipt.effectiveGasPrice + (receipt.l1Fee ?? 0n);
    const attempt = await db.prepare('SELECT kind FROM chain_payout_txs WHERE hash=? AND payout_id=?').get(receipt.transactionHash, id);
    if (attempt?.kind === 'cancel') { await this.cancelled(network, row, receipt, fee); return; }
    const matched = receipt.logs.some(log => exactTransfer(log, String(row.token), String(row.treasury), String(row.address), BigInt(String(row.raw_amount))));
    if (receipt.status && !matched) {
      // The transaction ran but did not move the coins (a token that returns false, another amount): nothing is final without the owner.
      const evidence: ChainPayoutEvidence = { kind: 'log', txHash: receipt.transactionHash, block: Number(receipt.blockNumber) };
      const moved = await this.write(network, async () => {
        const changed = await db.prepare(`UPDATE chain_payouts SET state='approval',approval=NULL,review='["log"]',evidence=?,gas_used=?,fee_wei=?,next_check_at=?,
          updated_at=? WHERE id=? AND state='sent'`).run(JSON.stringify(evidence), receipt.gasUsed, fee, now, now, id);
        if (!changed.changes) return false;
        await db.prepare("UPDATE crypto_operations SET state='approval',updated_at=? WHERE id=? AND state NOT IN ('finished','refunded')").run(now, id);
        await db.prepare(`UPDATE chain_payout_networks SET next_nonce=?,updated_at=? WHERE network=? AND treasury=? AND coalesce(sender,treasury)=?
          AND (next_nonce IS NULL OR next_nonce<=?)`).run(String(nonce + 1n), now, network.id, row.treasury, this.nonceOwner(row), String(nonce));
        return true;
      });
      if (moved) {
        this.alert(network, 'payout-log', { payout: id, units: String(row.amount_units), token: String(row.symbol) },
          `Chain gateway payout ${id} on ${network.id}: the final receipt has no matching transfer log; waits for the owner`, false, id);
      }
      return;
    }
    // A reverted transfer returns the money only once the chain shows no other transfer of the payout (an attempt of an earlier round).
    if (!receipt.status && !await this.refundable(network, row)) return;
    const done = await this.wallet.chainPayoutLedger(async ledger => {
      const changed = await db.prepare(`UPDATE chain_payouts SET state=?,final_hash=?,final_block=?,gas_used=?,fee_wei=?,end_reason=?,ended_at=?,updated_at=?
        WHERE id=? AND state='sent'`).run(receipt.status ? 'paid' : 'failed', receipt.transactionHash, receipt.blockNumber, receipt.gasUsed, fee,
        receipt.status ? null : 'reverted', now, now, id);
      if (!changed.changes) return false;
      if (receipt.status) await ledger.finish(id, receipt.transactionHash);
      else await ledger.refund(id, receipt.transactionHash);
      await db.prepare(`UPDATE chain_payout_networks SET next_nonce=?,updated_at=? WHERE network=? AND treasury=? AND coalesce(sender,treasury)=?
        AND (next_nonce IS NULL OR next_nonce<=?)`).run(String(nonce + 1n), now, network.id, row.treasury, this.nonceOwner(row), String(nonce));
      return true;
    });
    if (!done) return;
    if (!receipt.status) {
      this.alert(network, 'payout-reverted', { payout: id, units: String(row.amount_units), token: String(row.symbol) },
        `Chain gateway payout ${id} on ${network.id}: nonce ${nonce}, the transfer reverted; money returned`, false, id);
      return;
    }
    this.log(`Chain gateway payout ${id} on ${network.id}: nonce ${nonce}, final`);
  }

  /**
   * Before the money of a payout in a final block returns: true when the chain shows no transfer of the payout and none of its attempts can
   * still run. Otherwise it is handled here: a transfer of an earlier attempt is followed to finality and paid, an attempt that may still
   * run is waited for, a transfer no payout explains sends the payout to the owner.
   */
  private async refundable(network: ChainNetwork, row: DatabaseRow) {
    const id = String(row.id), now = this.now(), db = this.db;
    const scan = await this.search(network, row, false);
    if (scan.paid && scan.paid.attempt.hash !== row.seen_hash) {
      const paid = scan.paid;
      await this.write(network, () => db.prepare(`UPDATE chain_payouts SET nonce=?,treasury=?,sender=?,tx_type=?,gas_limit=?,seen_hash=?,seen_block=?,
        seen_block_hash=?,receipt_checks=0,next_check_at=?,updated_at=? WHERE id=? AND state='sent'`).run(paid.attempt.nonce, paid.holder,
        paid.attempt.sender === paid.holder ? null : paid.attempt.sender, paid.attempt.tx_type, paid.attempt.gas_limit, paid.attempt.hash, paid.block,
        paid.blockHash, now, now, id));
      this.log(`Chain gateway payout ${id} on ${network.id}: an earlier attempt is in block ${paid.block}, followed to finality`);
      return false;
    }
    if (scan.pending || scan.paid) {
      await this.write(network, () => db.prepare("UPDATE chain_payouts SET next_check_at=?,updated_at=? WHERE id=? AND state='sent'").run(now + PAYOUT_RETRY_MS, now, id));
      return false;
    }
    if (scan.evidence) {
      await this.toOwner(network, row, 'transfer', { kind: 'transfer', txHash: scan.evidence.hash, block: Number(scan.evidence.block) }, ['sent']);
      return false;
    }
    return true;
  }

  /**
   * The owner's cancel transaction is final at the payout's nonce: none of its transfers can run there any more. The money returns once
   * the chain shows no transfer of the payout (no attempt with the transfer, none by logs); a transfer found is followed or goes to the owner.
   */
  private async cancelled(network: ChainNetwork, row: DatabaseRow, receipt: SweepReceipt, fee: bigint) {
    const id = String(row.id), nonce = BigInt(row.nonce), now = this.now(), db = this.db;
    if (!await this.refundable(network, row)) return;
    const done = await this.wallet.chainPayoutLedger(async ledger => {
      const changed = await db.prepare(`UPDATE chain_payouts SET state='cancelled',gas_used=?,fee_wei=?,end_reason='owner-cancel',ended_at=?,updated_at=?
        WHERE id=? AND state='sent'`).run(receipt.gasUsed, fee, now, now, id);
      if (!changed.changes) return false;
      await ledger.refund(id);
      await db.prepare(`UPDATE chain_payout_networks SET next_nonce=?,updated_at=? WHERE network=? AND treasury=? AND coalesce(sender,treasury)=?
        AND (next_nonce IS NULL OR next_nonce<=?)`).run(String(nonce + 1n), now, network.id, row.treasury, this.nonceOwner(row), String(nonce));
      return true;
    });
    if (!done) return;
    this.alert(network, 'payout-cancelled', { payout: id, units: String(row.amount_units), token: String(row.symbol) },
      `Chain gateway payout ${id} on ${network.id}: nonce ${nonce} taken by the owner's cancel transaction; money returned`, false, id);
  }
}

/**
 * Whether an attempt not in a block can pay nothing any more: a cancel moves no money, and the module refuses a pay call in any block after
 * its deadline, which every block after the final one of both providers is once that one is past it. A direct transfer never expires, and a
 * provider that does not give the block's time proves nothing.
 */
function expiredAttempt(attempt: DatabaseRow, heads: ChainBlock[]) {
  if (attempt.kind === 'cancel') return true;
  const end = tronEnd(String(attempt.raw));
  if (end !== null) return past(end, heads);
  const deadline = safePayExpiry(String(attempt.raw));
  return deadline !== null && heads.every(head => head.timestamp !== undefined && head.timestamp > deadline);
}

/** Whether the final blocks of both providers are past the end of a TRON transaction: no block after them takes it. */
export const past = (end: bigint | null, heads: ChainBlock[]) => end !== null && heads.every(head => head.timestamp !== undefined && head.timestamp * 1000n >= end);

/** Two receipts of the same transaction say the same: block, status, sender, recipient, fee and logs. */
function sameReceipt(a: SweepReceipt, b: SweepReceipt) {
  return a.blockNumber === b.blockNumber && a.blockHash === b.blockHash && a.status === b.status && a.from === b.from && a.to === b.to
    && a.gasUsed === b.gasUsed && a.effectiveGasPrice === b.effectiveGasPrice && a.l1Fee === b.l1Fee && a.logs.length === b.logs.length
    && a.logs.every((log, i) => log.address === b.logs[i].address && log.data === b.logs[i].data && log.logIndex === b.logs[i].logIndex
      && log.topics.join() === b.logs[i].topics.join());
}
