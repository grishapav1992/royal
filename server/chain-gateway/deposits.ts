import { createHash } from 'node:crypto';
import { CryptoError } from '../crypto/config';
import type { CryptoStore } from '../crypto/store';
import { amount } from '../crypto/amounts';
import { applySchemaMigration } from '../database-migrations';
import type { DatabaseRow } from '../database';
import { immutableLedgerTables } from '../finance/pg-ledger-schema';
import { gameAccountId } from '../../src/shared/nileWallet';
import {
  chainResetAt, chainUtcDay, type ChainAlertCode, type ChainAlertRow, type ChainGatewayStatus, type ChainHaltKind, type ChainNetworkStatus,
  type ChainProviderUsage, type ChainReviewRow, type ChainUsageKind, type ChainDepositCheckRow, type ChainDepositCheckCause, CHAIN_DEPOSIT_KEY,
  type ChainRollbackRow,
} from '../../src/shared/chainGatewayAdmin';
import { depositAddressOn, showAddress } from './family';
import { ADDRESS_VERSION_MIGRATION } from './address-schema';
import { HOLD_RECHECK_MIGRATION } from './hold-schema';
import { ALERT_MESSAGE_MIGRATION } from './alert-schema';
import { SANCTIONS_MIGRATION } from './sanctions-schema';
import { LIMITS_MIGRATION, LIMITS_SHARE_MIGRATION } from './limits-schema';
import { AUTO_WRITE_OFF_MIGRATION, LOST_NEARBY_SQL, WRITE_OFF_MIGRATION } from './writeoff-schema';
import { AUTO_WRITE_OFF_AFTER_MS, AUTO_WRITE_OFF_BURST, CHAIN_AUTO_ACTOR, type AutoWriteOffLeft } from '../../src/shared/chainWriteOff';
import { RETURN_MIGRATION } from './return-schema';
import { CASINO_MIGRATION } from './casino-schema';
import { DEPOSIT_SENDER_MIGRATION, transferSender } from './sender-schema';
import { USAGE_AGAIN_MIGRATION } from './usage-schema';
import { TRON_MIGRATION } from './tron-schema';
import { WATCH_MIGRATION } from './watch-schema';
import { PAYOUT_ADDRESS_MIGRATION } from './payout-address-schema';
import { LIFE_MIGRATION } from './life-schema';
import type { ChainProviders } from './providers';
import { ChainLimits } from './limits';
import type { OfficialSanctions } from './sanctions';
import { FINALITY_MIGRATION, PROVISIONAL_UNITS_SQL } from './finality-schema';
import { chainGatewayAvailable, depositRiskSkippable, isTestNetwork, type ChainGatewayConfig, type ChainNetwork, type ChainToken } from './config';
import { ChainRpcError, TRANSFER_TOPIC, type ChainLog, type ChainReader, type ChainReceipt, type ChainTransferReceipt } from './rpc';
import { SWEEP_MIGRATION } from './sweep-schema';
import { PAYOUT_MIGRATION, PAYOUT_SCAN_MIGRATION, PAYOUT_SENDER_MIGRATION } from './payout-schema';
import { bindLedgerEnvironment, ENVIRONMENT_MIGRATION } from './ledger-environment';
import { DEPOSIT_RISK_MIGRATION, DEPOSIT_RISK_USAGE_MIGRATION, SMALL_CHECKS_MIGRATION } from './deposit-risk-schema';
import { MISTTRACK_LEVELS, RiskError, type RiskAnswer, type RiskScorer } from './payout-checks';
import type { ChainSweeper } from './sweeps';
import type { ChainPayouts } from './payouts';
import type { OwnerNotices } from './notices';

// Deposits of the own crypto gateway. The chain is not watched continuously:
// a player presses "I sent the transfer" and only that address is searched for 24 hours.
// A daily safety pass searches every known address, so a forgotten press only delays a credit.
// Only finalized blocks are read, except by searches of a network that credits at the safe block (creditAt safe, owner decision of
// 17.12.2026): they read up to the safe block of both providers and the deposit stays provisional until its block is final at both
// (chain_deposit_finality, checkFinality); the daily pass reads final blocks on every network. Searches read the primary provider, the safety
// pass the secondary one; every found transfer waits in a queue until the other provider confirms it. Then MistTrack scores its sender (the
// deposit risk check, chain_deposit_checks) and only below the network's holdScore is it credited; at or above it, or without an answer,
// the owner decides.

const fail = (status: number, message: string): never => { throw new CryptoError(status, message); };
/** Thrown inside a credit whose transfer rolled back meanwhile: the credit's transaction is undone and the transfer goes to review. */
class DepositGone extends Error {}
/** Thrown inside a credit of pooled transfers whose pool changed meanwhile: the credit's transaction is undone. */
class PoolChanged extends Error {}
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
export const WATCH_MS = DAY;
const FAST_PHASE_MS = 30 * MINUTE, FAST_CHECK_MS = 30_000, SLOW_CHECK_MS = 5 * MINUTE;
const AFTER_FOUND_MS = 30 * MINUTE, REPEAT_PRESS_MS = MINUTE, SAFETY_MS = DAY, RETRY_MS = MINUTE, ALERT_REPEAT_MS = 10 * MINUTE;
/** How often pools are compared with the smallest deposit, and the players credited in one step. */
const POOLS_MS = MINUTE, POOLS_PER_STEP = 50;
const RECIPIENTS_PER_QUERY = 100, MAX_LEDGER_UNITS = 1_000_000_000_000n;
/** Finality checks of deposits credited at the safe block per network and step; each asks both providers once. */
export const FINALITY_ROWS_PER_STEP = 25;
/** A deposit whose block is not final yet is looked at again after about the time the rest needs: at least a minute, at most ten. */
const FINALITY_RETRY_MS = MINUTE, FINALITY_WAIT_MAX_MS = 10 * MINUTE;
/**
 * A transfer both providers no longer show counts as rolled back only once the final block has passed its block by this long (in blocks
 * of the network), so a transaction dropped by a reorganisation has time to come back in a later block, and only after ROLLBACK_MISSES
 * such checks in a row, at least a minute apart.
 */
export const ROLLBACK_MARGIN_MS = 10 * MINUTE, ROLLBACK_MISSES = 3;
/** Finality checks of one deposit in a row without a clear answer before the owner hears of it. */
export const FINALITY_ALERT_ATTEMPTS = 10;
/** Transfers under one cent are not credited (published rule): they cost no confirmation and no ledger write. */
export const DUST_UNITS = 10_000n;
/** Log queries one network may make in one worker step; the rest continues on the next step from saved cursors. */
export const QUERIES_PER_STEP = 40;
/** Part of the log queries kept for the daily pass while it is due, so player searches cannot starve it. */
export const SAFETY_SHARE = 10;
/** Part kept for retrying set-aside blocks while any is due. */
export const SKIPPED_SHARE = 2;
/** Extra queries a block split may use beyond the step budget, so a split that has started can finish without setting innocent addresses aside. */
export const SPLIT_EXTRA = 16;
/** Failures of one single block in a row, not answered in time, before it is treated like a block that is too large. */
const STUCK_RETRIES = 3;
/** Confirmations by the other provider per network and step; the rest waits in the queue. */
export const RECEIPTS_PER_STEP = 50;
const PENDING_ALERT_ATTEMPTS = 10, SKIPPED_ALERT_ATTEMPTS = 5;
/** The deposit risk check: a score of one sender on one network is reused this long; a failed request is never kept. */
export const RISK_CACHE_MS = DAY;
/** A held deposit MistTrack has not scored for this long goes to the owner with the cause no-answer. */
export const RISK_ANSWER_MS = HOUR;
/** MistTrack requests in one worker step, for all networks together; cache hits do not count. */
export const RISK_CALLS_PER_STEP = 10;
/**
 * A check step starts no MistTrack request after it has run this long, so a slow MistTrack keeps the step short (a request itself may
 * take up to its timeout, 15 seconds in MistTrackScorer). The rest waits for the next step; the hour rule still applies to it.
 */
export const RISK_STEP_MS = 5_000;
/** Share of mistTrackDailyRequests that warns the owner; at 100% no request is made until 00:00 UTC. */
export const RISK_BUDGET_WARN_PERCENT = 90;
/**
 * What one player may use of mistTrackDailyRequests in a day, and what all transfers below the smallest deposit together: such transfers cost
 * a sender next to nothing and must never leave the others without a check. A player's small transfers take at most half of the player's share.
 */
export const riskShares = (budget: number) => {
  const player = Math.max(3, Math.floor(budget / 4));
  return { player, playerSmall: Math.floor(player / 2), small: Math.ceil(budget / 2) };
};
/** Held deposits looked at in one worker step. */
const RISK_ROWS_PER_STEP = 50;
/** The sender of coins issued on the network (a mint): MistTrack is never asked about it. */
const ZERO_SENDER = '0x' + '0'.repeat(40);
/** After a failed MistTrack request no request is made for this long, doubling with each failure in a row up to RISK_PAUSE_MAX_MS. */
export const RISK_RETRY_MS = MINUTE, RISK_PAUSE_MAX_MS = 15 * MINUTE;
/** Share of a provider's daily request budget that warns the owner. */
export const BUDGET_WARN_PERCENT = 80;
/** Over the daily budget, player searches of a network run one round per this time, with at most LIMITED_QUERIES log queries. */
export const LIMITED_ROUND_MS = 15 * MINUTE, LIMITED_QUERIES = 10;
/** Distinct alerts kept in memory until the next journal write; more are only counted. */
const ALERT_BUFFER_KEYS = 200, STATUS_ROWS = 50, REVIEW_RECENT_MS = 7 * DAY;
const utcDay = chainUtcDay;
const HALT_CHAIN_ID = 'provider chain id mismatch', HALT_LOG_RANGE = 'provider returned a log outside the finalized range',
  HALT_RECEIPT = 'providers disagree on transfer ';
/** An address nobody sends tokens to: a provider that refuses even this for one block is in trouble, not overloaded. */
const PROBE_ADDRESS = '0x0000000000000000000000000000000000000001';
type Role = 'primary' | 'secondary';
interface Budget { left: number }
interface Candidate {
  token: ChainToken; recipient: string; raw: bigint; units: bigint; accountId: string; depositKey: string;
  /** When a search or the daily pass found the transfer (it then waited for confirmation). */
  foundAt?: number;
}
const isLimit = (error: unknown) => error instanceof ChainRpcError && error.kind === 'limit';
const storedLog = (log: ChainLog) => JSON.stringify({ ...log, blockNumber: String(log.blockNumber) });
const loadLog = (text: string): ChainLog => { const value = JSON.parse(text); return { ...value, blockNumber: BigInt(value.blockNumber) }; };

/** below_minimum: small transfers are pooled per player and credited together once the pool reaches the minimum. */
export type DepositState = 'credited' | 'below_minimum' | 'review';
/**
 * A transfer in the player's history: the states of chain_deposits, and those of a deposit held by the risk check:
 * checking (the sender is being scored), held (waits for the owner) and frozen (the owner refused it: never credited). A credited transfer
 * the chain dropped is lost while the owner reviews it and written_off once it was debited (takenUnits, writtenOffAt).
 */
export type PlayerDepositState = DepositState | 'checking' | 'held' | 'frozen' | 'lost' | 'written_off';
export interface ChainReaders { primary: ChainReader; secondary: ChainReader }

class ChainHalt extends Error {}

/** The kind of a stored halt reason, so the cabinet can explain it. */
export function chainHaltKind(reason: string): ChainHaltKind {
  return reason === HALT_CHAIN_ID ? 'chain-id' : reason === HALT_LOG_RANGE ? 'log-range' : reason.startsWith(HALT_RECEIPT) ? 'receipt-mismatch' : 'unknown';
}

export type ChainAlertInput = { network: string; code: ChainAlertCode; subject?: string; params?: Record<string, string | number> };
interface BufferedAlert { day: string; network: string; key: string; code: ChainAlertCode; params: Record<string, string | number>;
  first: number; last: number; repeats: number }
const detail = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 300);

/** Ledger units (6 decimals) from a token amount; extra decimals beyond six are dropped. */
export function ledgerUnits(raw: bigint, decimals: number): bigint {
  return decimals >= 6 ? raw / 10n ** BigInt(decimals - 6) : raw * 10n ** BigInt(6 - decimals);
}

/**
 * A sweep already sent to the network (open) of the address and token of transfer x moves x when it is mined: it is not mined yet, or
 * mined in a block not before x. x is a row of chain_deposits or chain_deposit_checks (network, contract, address, block_number).
 */
const sweepingSql = (x: string) => `EXISTS (SELECT 1 FROM chain_sweep_items i JOIN chain_sweeps s ON s.id=i.sweep_id WHERE s.state='open'
  AND s.network=${x}.network AND s.token=${x}.contract AND i.address=${x}.address AND (s.seen_block IS NULL OR ${x}.block_number<=s.seen_block))`;
/** Transfer x stays on its address: above the sweep mark m of its address and token, and not moved by a sweep already sent. */
const staysSql = (x: string) => `((m.swept_block IS NULL OR (${x}.block_number,${x}.log_index)>(m.swept_block,m.swept_log)) AND NOT ${sweepingSql(x)})`;
/**
 * The money of the address and token of x (columns network, contract, address) that stays there, with m its sweep mark: credited (credited
 * to the player or pooled for the player), total (every recorded transfer and every one the risk check holds) and gone (what the sweeper's
 * daily balance read found missing since that mark: chain_hold_rechecks). LEAST(credited, GREATEST(0, total - gone)) of it is credited
 * money no sweep will collect.
 */
const pairSql = (x: string) => {
  const same = `d.network=${x}.network AND d.contract=${x}.contract AND d.address=${x}.address`;
  return `(SELECT (SELECT coalesce(sum(d.units),0) FROM chain_deposits d WHERE ${same} AND d.state IN ('credited','below_minimum') AND ${staysSql('d')}) AS credited,
    (SELECT coalesce(sum(d.units),0) FROM chain_deposits d WHERE ${same} AND ${staysSql('d')})
      +(SELECT coalesce(sum(d.units),0) FROM chain_deposit_checks d WHERE ${same} AND d.state<>'released' AND ${staysSql('d')}) AS total,
    coalesce((SELECT h.left_units FROM chain_hold_rechecks h WHERE h.network=${x}.network AND h.token=${x}.contract AND h.address=${x}.address
      AND h.swept_block IS NOT DISTINCT FROM m.swept_block AND h.swept_log IS NOT DISTINCT FROM m.swept_log),0) AS gone)`;
};

/** Transfer logs of a receipt with exactly this amount, in their order; the receipt's own block only. */
const equalTransfers = (receipt: ChainTransferReceipt, data: string) => receipt.logs.filter(l => !l.removed && l.topics.length === 3
  && l.topics[0] === TRANSFER_TOPIC && l.data === data && l.blockHash === receipt.blockHash && l.blockNumber === receipt.blockNumber);
/**
 * Where a provider has the transfer of a finality row now, among the equal transfers (token, recipient and amount) of its transaction.
 * `siblings`: every finality row of the transaction with that token, recipient and amount, the row itself included, by log index and id.
 * In the block where the row is recorded the transfer is the one at its own log index: an equal transfer next to it may not be recorded
 * yet (its confirmation is late) and must keep its own place. In another block (a reorganisation moved the transaction) the rows already
 * there keep their places and the others take the remaining equal transfers in their order; while fewer rows are recorded than the block
 * holds equal transfers, 'order': no place is given, so a move never takes the place of a transfer that is not recorded yet (known() would
 * hide it for good). null when the provider has no receipt, the transaction failed or holds no such transfer for the row.
 */
const transferPlace = (receipt: ChainTransferReceipt | null, row: DatabaseRow, siblings: DatabaseRow[]) => {
  if (!receipt || !receipt.status) return null;
  const logs = equalTransfers(receipt, '0x' + BigInt(String(row.raw_amount)).toString(16).padStart(64, '0'));
  const at = (log: ChainLog | undefined) => log ? { blockNumber: log.blockNumber, blockHash: log.blockHash, logIndex: log.logIndex } : null;
  if (receipt.blockHash === String(row.block_hash)) return at(logs.find(l => l.logIndex === Number(row.log_index)));
  if (siblings.length < logs.length) return 'order' as const;
  const here = siblings.filter(s => String(s.block_hash) === receipt.blockHash && logs.some(l => l.logIndex === Number(s.log_index)));
  const free = logs.filter(l => !here.some(s => Number(s.log_index) === l.logIndex));
  return at(free[siblings.filter(s => !here.includes(s)).findIndex(s => s.id === row.id)]);
};

/** Deterministic UUID-shaped operation id, so a replayed transfer maps to the same ledger operation. */
export function depositOperationId(depositKey: string): string {
  const h = createHash('sha256').update('royal-chain-deposit:' + depositKey).digest('hex').split('');
  h[12] = '4'; h[16] = '89ab'[parseInt(h[16], 16) & 3];
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

const nextCheck = (createdAt: number, now: number) => now + (now - createdAt < FAST_PHASE_MS ? FAST_CHECK_MS : SLOW_CHECK_MS);

export class ChainDepositStore {
  readonly ready: Promise<void>;
  private verifiedChains = new Set<string>();
  private warned = new Map<string, number>();
  /** Current block width per provider role; it halves when a provider refuses a request as too large and grows back after successes. */
  private widths = new Map<string, bigint>();
  /** Single block that keeps failing with transport errors, per provider role. */
  private stuck = new Map<string, { block: bigint; count: number }>();
  /** UTC day of usageTotals. */
  private usageDay = '';
  /** `${network}|${role}` -> provider requests of usageDay, saved and unsaved. */
  private usageTotals = new Map<string, number>();
  /** `${day}|${network}|${role}|${kind}` -> requests not yet written by flush(). */
  private usageDelta = new Map<string, { requests: number; failed: number }>();
  /** `${network}|${role}|80` and `|100`: budget notices already given for usageDay. */
  private budgetNotified = new Set<string>();
  /** Network -> start of its last search round while over the budget. */
  private searchRounds = new Map<string, number>();
  /** Network -> time before which a step does nothing, after the chain id or block height request failed. */
  private retryAt = new Map<string, number>();
  /** Network that credits at the safe block -> time before which its final head is not asked again, after that request failed. */
  private finalRetryAt = new Map<string, number>();
  /** `${day}|${network}|${key}` -> alert not yet written by flush(). */
  private alertBuffer = new Map<string, BufferedAlert>();
  private droppedAlerts = 0;
  private flushing: Promise<void> = Promise.resolve();
  /** MistTrack, set by the payment service process only (useRiskScorer); without it a held deposit never passes the check. */
  private risk: RiskScorer | null = null;
  /** The provider places of the networks, set by the payment service process (useProviders). */
  providers: ChainProviders | null = null;
  /** Failed MistTrack requests in a row, and the time before which none is made. */
  private riskFails = 0;
  private riskPauseUntil = 0;
  private riskPrunedAt = 0;
  /** UTC day whose mistTrackDailyRequests is spent (no request until the next day), and the budget notices given: `${day}|90`, `${day}|100`. */
  private riskSpentDay = '';
  private riskNotified = new Set<string>();
  /** Deposit key -> its release running in this process, so the owner's credit and the worker never settle one deposit side by side. */
  private releasing = new Map<string, Promise<void>>();
  /** The limits the owner changes in the cabinet: the smallest deposit here, those of withdrawals in ChainPayouts. */
  readonly limits: ChainLimits;
  private poolsAt = 0; private smallAt = 0;
  constructor(private wallet: CryptoStore, readonly config: ChainGatewayConfig, private readers: (network: ChainNetwork) => ChainReaders,
    readonly now = Date.now, private alert: (message: string) => void = message => console.error(message)) {
    this.limits = new ChainLimits(wallet.db, config, () => this.now());
    this.ready = wallet.ready.then(() => applySchemaMigration(wallet.db, { id: 'chain-gateway-deposits-v1', statements: [
      `CREATE TABLE chain_addresses(network TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts(id),address TEXT NOT NULL,
        created_at BIGINT NOT NULL,PRIMARY KEY(network,account_id),UNIQUE(network,address))`,
      `CREATE TABLE chain_watches(id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),
        network TEXT NOT NULL,address TEXT NOT NULL,cursor_block BIGINT,state TEXT NOT NULL CHECK(state IN ('active','done')),
        created_at BIGINT NOT NULL,expires_at BIGINT NOT NULL,next_check_at BIGINT NOT NULL,found_at BIGINT)`,
      `CREATE UNIQUE INDEX chain_watches_one_active ON chain_watches(account_id,network) WHERE state='active'`,
      `CREATE INDEX chain_watches_due ON chain_watches(network,next_check_at) WHERE state='active'`,
      `CREATE INDEX chain_watches_account ON chain_watches(account_id,created_at DESC)`,
      `CREATE TABLE chain_networks(network TEXT PRIMARY KEY,halted_reason TEXT,safety_cursor BIGINT,safety_next_at BIGINT NOT NULL DEFAULT 0,
        pass_from BIGINT,pass_to BIGINT,pass_address TEXT,pass_block BIGINT,pass_started_at BIGINT,updated_at BIGINT NOT NULL)`,
      `CREATE TABLE chain_deposits(id TEXT PRIMARY KEY,network TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts(id),address TEXT NOT NULL,
        token TEXT NOT NULL,contract TEXT NOT NULL,tx_hash TEXT NOT NULL,log_index INTEGER NOT NULL,block_number BIGINT NOT NULL,block_hash TEXT NOT NULL,
        raw_amount TEXT NOT NULL,units BIGINT NOT NULL CHECK(units>=0),
        state TEXT NOT NULL CHECK(state IN ('credited','below_minimum','review')),operation_id TEXT,created_at BIGINT NOT NULL)`,
      `CREATE INDEX chain_deposits_account ON chain_deposits(account_id,created_at DESC)`,
      `CREATE INDEX chain_deposits_pool ON chain_deposits(account_id) WHERE state='below_minimum'`,
      `CREATE TABLE chain_pending(id TEXT PRIMARY KEY,network TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts(id),log_json TEXT NOT NULL,
        confirm_with TEXT NOT NULL CHECK(confirm_with IN ('primary','secondary')),attempts INTEGER NOT NULL DEFAULT 0,next_try_at BIGINT NOT NULL,
        created_at BIGINT NOT NULL)`,
      `CREATE INDEX chain_pending_due ON chain_pending(network,next_try_at)`,
      `CREATE TABLE chain_skipped(id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,network TEXT NOT NULL,
        reader TEXT NOT NULL CHECK(reader IN ('primary','secondary')),block_number BIGINT NOT NULL,address TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,next_try_at BIGINT NOT NULL,state TEXT NOT NULL CHECK(state IN ('open','resolved')),
        created_at BIGINT NOT NULL,UNIQUE(network,reader,block_number,address))`,
      `CREATE INDEX chain_skipped_due ON chain_skipped(network,next_try_at) WHERE state='open'`,
    ] }).then(() => applySchemaMigration(wallet.db, { id: 'chain-gateway-deposits-v2', statements: [
      // A search that replaces an earlier one which never ran keeps that one's start (see requestSearch).
      `ALTER TABLE chain_watches ADD COLUMN search_from BIGINT`,
    ] })))
      // Halt numbers, so a late resume never lifts a newer halt; daily request counts per provider; saved alerts; the owner's resumes.
      // A network id of '' in chain_alerts is the whole gateway (NULL would not merge under UNIQUE).
      .then(() => applySchemaMigration(wallet.db, { id: 'chain-gateway-deposits-v3',
        indexes: [{ name: 'chain_deposits_review', table: 'chain_deposits', columns: ['created_at DESC'], where: "state='review'" }],
        statements: [
          `ALTER TABLE chain_networks ADD COLUMN halted_at BIGINT, ADD COLUMN halt_seq BIGINT NOT NULL DEFAULT 0`,
          `UPDATE chain_networks SET halted_at=updated_at,halt_seq=1 WHERE halted_reason IS NOT NULL`,
          `CREATE TABLE chain_usage(day TEXT NOT NULL CHECK(day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),network TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('primary','secondary')),
            kind TEXT NOT NULL CHECK(kind IN ('chain','head','search','safety','retry','receipt')),
            requests BIGINT NOT NULL CHECK(requests>=0),failed BIGINT NOT NULL CHECK(failed>=0),updated_at BIGINT NOT NULL,
            PRIMARY KEY(day,network,role,kind))`,
          `CREATE TABLE chain_alerts(id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,day TEXT NOT NULL CHECK(day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
            network TEXT NOT NULL,alert_key TEXT NOT NULL,code TEXT NOT NULL,params TEXT NOT NULL,first_at BIGINT NOT NULL,last_at BIGINT NOT NULL,
            repeats INTEGER NOT NULL CHECK(repeats>=1),UNIQUE(day,network,alert_key))`,
          `CREATE INDEX chain_alerts_recent ON chain_alerts(last_at DESC)`,
          `CREATE TABLE chain_resumes(command_id TEXT PRIMARY KEY,network TEXT NOT NULL,halt_seq BIGINT NOT NULL,halted_reason TEXT NOT NULL,
            halted_at BIGINT,actor_id TEXT NOT NULL,reason TEXT NOT NULL,created_at BIGINT NOT NULL,UNIQUE(network,halt_seq))`,
        ] }))
      // The sweeper's tables and the request kind 'sweep' (server/chain-gateway/sweep-schema.ts); applied also while the gateway is off.
      .then(() => applySchemaMigration(wallet.db, SWEEP_MIGRATION))
      // Player payouts and the request kind 'payout' (server/chain-gateway/payout-schema.ts); applied also while the gateway is off.
      .then(() => applySchemaMigration(wallet.db, PAYOUT_MIGRATION))
      .then(() => applySchemaMigration(wallet.db, ENVIRONMENT_MIGRATION))
      // Where the chain search of each waiting payout has got to (server/chain-gateway/payout-schema.ts).
      .then(() => applySchemaMigration(wallet.db, PAYOUT_SCAN_MIGRATION))
      // Deposits held by the risk check and the 24-hour cache of sender scores (server/chain-gateway/deposit-risk-schema.ts).
      .then(() => applySchemaMigration(wallet.db, DEPOSIT_RISK_MIGRATION))
      // The mint cause and the daily count of MistTrack requests of the deposit check (server/chain-gateway/deposit-risk-schema.ts).
      .then(() => applySchemaMigration(wallet.db, DEPOSIT_RISK_USAGE_MIGRATION))
      // Several deposit addresses per account and network, one current: a freeze by the owner gives the player a new one (address-schema.ts).
      .then(() => applySchemaMigration(wallet.db, ADDRESS_VERSION_MIGRATION))
      // Daily balance reads of addresses a frozen deposit keeps out of sweeps: the casino wallet can still sweep them itself (hold-schema.ts).
      .then(() => applySchemaMigration(wallet.db, HOLD_RECHECK_MIGRATION))
      // Deposits credited at the safe block and their finality (finality-schema.ts).
      .then(() => applySchemaMigration(wallet.db, FINALITY_MIGRATION))
      // The account whose nonce a payout holds, for Safe mode where the module's payer sends and can be replaced (payout-schema.ts).
      .then(() => applySchemaMigration(wallet.db, PAYOUT_SENDER_MIGRATION))
      // Which alerts the owner was written to about in Telegram (alert-schema.ts).
      .then(() => applySchemaMigration(wallet.db, ALERT_MESSAGE_MIGRATION))
      // Copies of the official sanctions lists for the payout check (sanctions-schema.ts).
      .then(() => applySchemaMigration(wallet.db, SANCTIONS_MIGRATION))
      // Limits changed by the owner in the cabinet (limits-schema.ts).
      .then(() => applySchemaMigration(wallet.db, LIMITS_MIGRATION))
      // What the owner debited for a deposit that disappeared (writeoff-schema.ts).
      .then(() => applySchemaMigration(wallet.db, WRITE_OFF_MIGRATION))
      // A written-off deposit the owner gave back to the player (return-schema.ts).
      .then(() => applySchemaMigration(wallet.db, RETURN_MIGRATION))
      // Lost deposits left to the owner by the automatic write-off (writeoff-schema.ts).
      .then(() => applySchemaMigration(wallet.db, AUTO_WRITE_OFF_MIGRATION))
      // The casino's own money the owner takes out of the Safe (casino-schema.ts).
      .then(() => applySchemaMigration(wallet.db, CASINO_MIGRATION))
      // The wallet a deposit came from, offered as the address of a withdrawal (sender-schema.ts).
      .then(() => applySchemaMigration(wallet.db, DEPOSIT_SENDER_MIGRATION))
      // Requests repeated by the provider places (usage-schema.ts).
      .then(() => applySchemaMigration(wallet.db, USAGE_AGAIN_MIGRATION))
      // Transactions of TRON (tron-schema.ts).
      .then(() => applySchemaMigration(wallet.db, TRON_MIGRATION))
      // How far the casino wallets were looked at for transfers of somebody else (watch-schema.ts).
      .then(() => applySchemaMigration(wallet.db, WATCH_MIGRATION))
      // Small transfers wait for the check until they reach the smallest deposit together (deposit-risk-schema.ts).
      .then(() => applySchemaMigration(wallet.db, SMALL_CHECKS_MIGRATION))
      // Wallets confirmed for withdrawals with a code from a letter (payout-address-schema.ts).
      .then(() => applySchemaMigration(wallet.db, PAYOUT_ADDRESS_MIGRATION))
      // The starts and ends of the payment service (life-schema.ts).
      .then(() => applySchemaMigration(wallet.db, LIFE_MIGRATION))
      // What all players withdraw in 24 hours as a share of the money of the network (limits-schema.ts).
      .then(() => applySchemaMigration(wallet.db, LIMITS_SHARE_MIGRATION))
      .then(() => wallet.db.transaction(() => immutableLedgerTables(wallet.db, ['chain_ledger_environment'], 'immutable chain environment')))
      .then(() => bindLedgerEnvironment(wallet.db, config))
      .then(() => wallet.db.transaction(() => immutableLedgerTables(wallet.db, ['chain_resumes'], 'immutable chain resume')))
      .then(() => wallet.db.transaction(() => immutableLedgerTables(wallet.db, ['chain_limit_changes'], 'immutable chain limit change')))
      .then(() => wallet.db.transaction(() => immutableLedgerTables(wallet.db, ['chain_payout_resumes', 'chain_payout_commands', 'chain_payout_voids'], 'immutable chain payout command')))
      .then(() => this.loadUsage());
  }

  /** Today's request counts and budget notices, so the daily budget and the slow-down survive a restart. */
  private async loadUsage() {
    const day = this.today(this.now()), db = this.wallet.db;
    for (const row of await db.prepare('SELECT network,role,sum(requests)::bigint AS requests FROM chain_usage WHERE day=? GROUP BY network,role').all(day)) {
      this.usageTotals.set(row.network + '|' + row.role, Number(row.requests));
    }
    for (const row of await db.prepare("SELECT network,alert_key FROM chain_alerts WHERE day=? AND code IN ('budget-80','budget-100')").all(day)) {
      const [code, role] = String(row.alert_key).split(':');
      this.budgetNotified.add(`${row.network}|${role}|${code === 'budget-100' ? 100 : 80}`);
    }
    for (const row of await db.prepare("SELECT code FROM chain_alerts WHERE day=? AND network='' AND code IN ('risk-budget-90','risk-budget-100')").all(day)) {
      this.riskNotified.add(`${day}|${row.code === 'risk-budget-100' ? 100 : 90}`);
    }
  }

  private network(id: unknown) {
    const network = this.config.networks.find(n => n.id === id);
    if (!network) fail(400, 'Неизвестная сеть.');
    return network!;
  }

  /**
   * The player's current address on the network, written on first use. Versions are numbered per account, not per network, so where the
   * factories match the player sees one address on every network. An address retired on any network is never current on any network:
   * a freeze retires it everywhere in its transaction (retireAddress), and a network written later takes the version current on the other
   * networks only when its address is not retired anywhere; otherwise the version after the highest of the account (version 0 for a new
   * account). Stored addresses are the ones the scanner credits. If the configured factory no longer derives every stored address of the
   * account on this network (a factory changed under the same network id), the address is not shown and no search starts.
   * changedAt: when the last earlier address of this network was retired, so the cashier can say that the address changed; null again
   * once a deposit to the current address was credited (the player uses the new address).
   */
  private async ensureAddress(accountId: string, network: ChainNetwork): Promise<{ address: string; changedAt: number | null }> {
    const db = this.wallet.db;
    await db.prepare('INSERT INTO accounts(id) VALUES (?) ON CONFLICT DO NOTHING').run(accountId);
    const rows = () => db.prepare('SELECT network,address,version,retired_at,retired_by FROM chain_addresses WHERE account_id=? ORDER BY version,network')
      .all(accountId);
    const derive = (version: number) => depositAddressOn(network, accountId, version);
    const hidden = () => {
      this.notify({ network: network.id, code: 'address' },
        `Chain gateway: the factory of ${network.id} no longer derives stored deposit addresses; addresses on this network are hidden`, true);
      return fail(503, 'Адрес пополнения в этой сети временно недоступен.');
    };
    const verified = (list: DatabaseRow[]) => {
      for (const row of list) if (row.network === network.id && derive(Number(row.version)) !== String(row.address)) hidden();
      return list;
    };
    // The current row of this network, unless its address was retired on another network.
    const usable = (list: DatabaseRow[]) => {
      const retired = new Set(list.filter(row => row.retired_at !== null).map(row => String(row.address)));
      const current = list.find(row => row.network === network.id && row.retired_at === null);
      return current && !retired.has(String(current.address)) ? current : undefined;
    };
    let stored = verified(await rows());
    if (!usable(stored)) {
      // Under the account's row lock, as retireAddress: a freeze and a network written at the same moment never cross.
      await db.transaction(async () => {
        await db.prepare('SELECT id FROM accounts WHERE id=? FOR UPDATE').get(accountId);
        const list = verified(await rows());
        if (usable(list)) return;
        const retired = list.filter(row => row.retired_at !== null), gone = new Set(retired.map(row => String(row.address)));
        const here = list.filter(row => row.network === network.id), stale = here.find(row => row.retired_at === null);
        if (stale) {
          // Written before a freeze on another network retired the same address: retired here too, by that freeze.
          const by = retired.find(row => row.address === stale.address)!;
          await db.prepare('UPDATE chain_addresses SET retired_at=?,retired_by=? WHERE network=? AND account_id=? AND version=? AND retired_at IS NULL')
            .run(by.retired_at, by.retired_by, network.id, accountId, stale.version);
        }
        const taken = new Set(here.map(row => Number(row.version)));
        // The version the player has on the other networks, one with the same address here first (the same factory).
        const shared = list.filter(row => row.network !== network.id && row.retired_at === null)
          .sort((a, b) => Number(derive(Number(b.version)) === String(b.address)) - Number(derive(Number(a.version)) === String(a.address))
            || Number(b.version) - Number(a.version))
          .map(row => Number(row.version));
        const version = shared.find(v => !taken.has(v) && !gone.has(derive(v)))
          ?? (list.length ? Math.max(...list.map(row => Number(row.version))) + 1 : 0);
        await db.prepare('INSERT INTO chain_addresses(network,account_id,address,version,created_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING')
          .run(network.id, accountId, derive(version), version, this.now());
      }, { lockKey: 'chain-address:' + accountId });
      stored = verified(await rows());
    }
    const current = usable(stored);
    if (!current) return fail(503, 'Адрес пополнения в этой сети временно недоступен.');
    const retired = stored.filter(row => row.network === network.id && row.retired_at !== null).map(row => Number(row.retired_at));
    if (!retired.length) return { address: String(current.address), changedAt: null };
    const used = await db.prepare("SELECT 1 FROM chain_deposits WHERE account_id=? AND network=? AND address=? AND state='credited' LIMIT 1")
      .get(accountId, network.id, current.address);
    return { address: String(current.address), changedAt: used ? null : Math.max(...retired) };
  }

  async snapshot(accountId: string) {
    await this.ready;
    if (!gameAccountId(accountId)) fail(400, 'Неверный аккаунт.');
    const enabled = chainGatewayAvailable(this.config, accountId);
    const halted = new Set((await this.wallet.db.prepare('SELECT network FROM chain_networks WHERE halted_reason IS NOT NULL').all()).map(r => String(r.network)));
    const networks = [];
    for (const network of enabled ? this.config.networks : []) {
      let current: { address: string; changedAt: number | null };
      try { current = await this.ensureAddress(accountId, network); }
      catch (error) { if (error instanceof CryptoError) continue; throw error; }
      // Only the current address is shown; addressChangedAt tells the cashier that an earlier one must no longer be used.
      // creditAt: where the network credits, so the cashier states the right time (and that a fresh deposit may hold a withdrawal).
      networks.push({ id: network.id, name: network.name, paused: halted.has(network.id), lookbackMinutes: Math.ceil(network.lookbackSeconds / 60),
        tokens: network.tokens.map(t => ({ symbol: t.symbol, contract: showAddress(network.id, t.contract) })), address: showAddress(network.id, current.address),
        addressChangedAt: current.changedAt, creditAt: network.creditAt ?? 'finalized', ...(isTestNetwork(network.id, network.chainId) ? { test: true } : {}) });
    }
    const pool = await this.pool(accountId), now = this.now();
    // Small transfers not checked yet because they do not reach the smallest deposit are saved up like the checked ones.
    const waiting = await this.wallet.db.prepare("SELECT coalesce(sum(units),0) AS units FROM chain_deposit_checks WHERE account_id=? AND state='checking' AND waits='small'").get(accountId);
    // The latest search per network, also one that ended in the last day, so the cashier can say it found nothing.
    const watches = await this.wallet.db.prepare(`SELECT DISTINCT ON (network) network,created_at,expires_at,found_at,state FROM chain_watches
      WHERE account_id=? AND (state='active' OR expires_at>?) ORDER BY network,created_at DESC`).all(accountId, now - DAY);
    // Deposits held by the risk check are listed with the others until they go the normal way (then their chain_deposits row is listed).
    // A credited one the chain dropped says so: lost while the owner reviews it, written_off once it was debited, credited again once the
    // owner gave the money back.
    const deposits = await this.wallet.db.prepare(`SELECT * FROM (
        SELECT d.id,d.network,d.token,d.units,CASE WHEN d.state='credited' AND f.state='rolled_back' THEN 'lost'
            WHEN d.state='credited' AND f.taken_units IS NOT NULL AND f.return_id IS NULL THEN 'written_off' ELSE d.state END AS state,d.tx_hash,d.operation_id,d.created_at,
            f.taken_units,f.resolved_at
          FROM chain_deposits d LEFT JOIN chain_deposit_finality f ON f.id=d.id WHERE d.account_id=?
        UNION ALL SELECT id,network,token,units,CASE WHEN state='review' THEN 'held' WHEN state='checking' AND waits='small' THEN 'below_minimum' ELSE state END,tx_hash,NULL,created_at,NULL,NULL
          FROM chain_deposit_checks WHERE account_id=? AND state<>'released'
      ) q ORDER BY created_at DESC,id LIMIT 50`).all(accountId, accountId);
    const names = new Map(this.config.networks.map(n => [n.id, n.name]));
    return {
      enabled, minDepositUnits: String(await this.limits.depositMin()), pooledUnits: String(pool.units + BigInt(String(waiting!.units))), networks,
      searches: watches.map(w => ({ network: String(w.network), startedAt: Number(w.created_at), expiresAt: Number(w.expires_at), found: w.found_at !== null,
        active: w.state === 'active' && Number(w.expires_at) > now })),
      deposits: deposits.map(d => ({ network: String(d.network), networkName: names.get(String(d.network)) ?? String(d.network), token: String(d.token),
        units: String(d.units), state: String(d.state) as PlayerDepositState, txHash: String(d.tx_hash),
        operationId: d.operation_id === null ? null : String(d.operation_id), createdAt: Number(d.created_at),
        ...(d.state === 'written_off' ? { takenUnits: String(d.taken_units), writtenOffAt: Number(d.resolved_at) } : {}) })),
    };
  }

  /**
   * The player says the transfer was sent: search this address for the next 24 hours.
   * A press during a running search only checks sooner. After a credit, or once the search time is over,
   * a press means another transfer, so a new 24-hour search starts.
   */
  async requestSearch(accountId: string, networkId: unknown) {
    await this.ready;
    if (!gameAccountId(accountId)) fail(400, 'Неверный аккаунт.');
    if (!chainGatewayAvailable(this.config, accountId)) fail(503, 'Пополнение криптовалютой пока не подключено для этого аккаунта.');
    const network = this.network(networkId), now = this.now();
    // The watch keeps the current address; its search covers every address of the player on the network (pollWatches).
    const { address } = await this.ensureAddress(accountId, network);
    return this.wallet.db.transaction(async () => {
      let active = await this.wallet.db.prepare("SELECT * FROM chain_watches WHERE account_id=? AND network=? AND state='active'").get(accountId, network.id);
      // A new search continues where the replaced one stopped: blocks it already read for this address are not read again,
      // and blocks it had not reached yet (after a provider outage or a halt) are not skipped.
      let carry: { cursor: unknown; from: unknown } = { cursor: null, from: null };
      if (active && (active.found_at !== null || Number(active.expires_at) <= now)) {
        await this.wallet.db.prepare("UPDATE chain_watches SET state='done',expires_at=LEAST(expires_at,?) WHERE id=?").run(now, active.id);
        carry = active.cursor_block !== null ? { cursor: active.cursor_block, from: null } : { cursor: null, from: active.search_from ?? active.created_at };
        active = undefined;
      }
      if (active) {
        // A repeated press re-checks soon, but no more often than once a minute.
        if (Number(active.next_check_at) - now > REPEAT_PRESS_MS) {
          await this.wallet.db.prepare('UPDATE chain_watches SET next_check_at=? WHERE id=?').run(now + REPEAT_PRESS_MS, active.id);
        }
        return { network: network.id, startedAt: Number(active.created_at), expiresAt: Number(active.expires_at), found: false, active: true };
      }
      const recent = await this.wallet.db.prepare('SELECT count(*) AS n FROM chain_watches WHERE account_id=? AND created_at>?').get(accountId, now - DAY);
      if (Number(recent?.n) >= 20) fail(429, 'Слишком много проверок за сутки. Если перевод отправлен, он будет найден автоматически.');
      await this.wallet.db.prepare(`INSERT INTO chain_watches(account_id,network,address,state,created_at,expires_at,next_check_at,cursor_block,search_from)
        VALUES (?,?,?,'active',?,?,?,?,?)`).run(accountId, network.id, address, now, now + WATCH_MS, now, carry.cursor, carry.from);
      return { network: network.id, startedAt: now, expiresAt: now + WATCH_MS, found: false, active: true };
    });
  }

  /**
   * The owner's report: networks, request counts against the budget, queues, reviews and saved alerts.
   * Read in one snapshot without locks; it never asks a provider. Network objects are never sent: their provider URLs carry API keys.
   */
  async status(): Promise<ChainGatewayStatus> {
    await this.ready;
    await this.flush().catch(() => {});
    const db = this.wallet.db, now = this.now(), day = utcDay(now);
    // A finality row of a network no longer in the settings (outsideSettings); the networks in the settings are its one parameter.
    const configured = this.config.networks.map(n => n.id), outsideArgs = configured.length ? [configured] : [];
    const outside = configured.length ? 'NOT (f.network=ANY(?::text[]))' : 'false';
    const data = await db.transaction(async () => ({
      states: await db.prepare('SELECT network,halted_reason,halted_at,halt_seq,safety_next_at,pass_to,pass_started_at FROM chain_networks').all(),
      // Watches past their time still read up to the tip on their next round, so they count here.
      watches: await db.prepare(`SELECT network,count(*) AS active,count(*) FILTER (WHERE next_check_at<=?) AS due FROM chain_watches
        WHERE state='active' GROUP BY network`).all(now),
      pending: await db.prepare(`SELECT network,count(*) AS n,count(*) FILTER (WHERE attempts>=${PENDING_ALERT_ATTEMPTS}) AS stuck,min(created_at) AS oldest
        FROM chain_pending GROUP BY network`).all(),
      skipped: await db.prepare(`SELECT network,count(*) AS n,count(*) FILTER (WHERE attempts>=${SKIPPED_ALERT_ATTEMPTS}) AS stuck,min(created_at) AS oldest
        FROM chain_skipped WHERE state='open' GROUP BY network`).all(),
      review: await db.prepare(`SELECT network,count(*) AS n,coalesce(sum(units),0)::text AS units,count(*) FILTER (WHERE created_at>?) AS recent
        FROM chain_deposits WHERE state='review' GROUP BY network`).all(now - REVIEW_RECENT_MS),
      reviews: await db.prepare(`SELECT id,network,account_id,token,units,tx_hash,created_at FROM chain_deposits WHERE state='review'
        ORDER BY created_at DESC,id LIMIT ${STATUS_ROWS}`).all(),
      usage: await db.prepare('SELECT network,role,kind,requests,failed FROM chain_usage WHERE day=?').all(day),
      alerts: await db.prepare(`SELECT * FROM chain_alerts ORDER BY last_at DESC,id DESC LIMIT ${STATUS_ROWS}`).all(),
      // Deposits held by the risk check: counts per network, also of the addresses the sweeper leaves alone because of them (a deposit a sweep
      // already moved, at or below the sweep mark of its address and token, no longer stops sweeps there). Waiting for the owner means no
      // decision yet; a credit the owner decided and the service still finishes is counted apart.
      checks: await db.prepare(`SELECT k.network,count(*) FILTER (WHERE k.state='checking' AND k.waits IS NULL) AS checking,count(*) FILTER (WHERE k.waits='small' AND k.state='checking') AS small,
          count(*) FILTER (WHERE k.waits='share' AND k.state='checking') AS tomorrow,
          count(*) FILTER (WHERE k.state='review' AND k.decision IS NULL) AS review,count(*) FILTER (WHERE k.state='review' AND k.decision='credit') AS crediting,
          count(*) FILTER (WHERE k.state='frozen') AS frozen,coalesce(sum(k.units) FILTER (WHERE k.state='review' AND k.decision IS NULL),0)::text AS units,
          count(DISTINCT k.contract||k.address) FILTER (WHERE (k.state<>'checking' OR k.waits IS NULL) AND (m.swept_block IS NULL OR (k.block_number,k.log_index)>(m.swept_block,m.swept_log))) AS addresses
        FROM chain_deposit_checks k LEFT JOIN chain_sweep_marks m ON m.network=k.network AND m.token=k.contract AND m.address=k.address
        WHERE k.state<>'released' GROUP BY k.network`).all(),
      riskUsage: await db.prepare('SELECT requests FROM chain_risk_usage WHERE day=?').get(day),
      // Money credited to players (or pooled for them) that lies on an address and token kept out of sweeps for good by a frozen deposit,
      // both staying there (staysSql): no sweep will bring it to the casino wallet, the casino covers it. A deposit a sweep already moved, or
      // one a sweep already sent moves, is in the casino wallet and counts on neither side; so is what left the address without a sweep of
      // the casino (the sweeper's daily balance read): of the money on the address, at most the credited part counts.
      stranded: await db.prepare(`WITH f AS (SELECT DISTINCT k.network,k.contract,k.address FROM chain_deposit_checks k
          LEFT JOIN chain_sweep_marks m ON m.network=k.network AND m.token=k.contract AND m.address=k.address
          WHERE k.state='frozen' AND ${staysSql('k')})
        SELECT f.network,coalesce(sum(q.units),0)::text AS units,count(*) FILTER (WHERE q.units>0) AS addresses FROM f
          LEFT JOIN chain_sweep_marks m ON m.network=f.network AND m.token=f.contract AND m.address=f.address
          CROSS JOIN LATERAL (SELECT LEAST(p.credited,GREATEST(0,p.total-p.gone)) AS units FROM ${pairSql('f')} p) q
        GROUP BY f.network`).all(),
      // Those waiting for the owner first, then those being checked, then the owner's freezes of the last 7 days. swept: a sweep moved the
      // transfer to the casino wallet before it was found (at or below the sweep mark of its address and token); sweeping: a sweep already
      // sent moves it. The address row tells whether the player's address was replaced, whether by this deposit's freeze, and when the next
      // address of the network was written. uncollected: the credited money of the address and token a freeze leaves there (none when the
      // transfer does not stay); address_frozen: another frozen deposit already keeps them out of sweeps.
      checkRows: await db.prepare(`SELECT k.id,k.network,k.account_id,k.token,k.units,k.sender,k.tx_hash,k.state,k.score,k.level,k.cause,k.error,
          k.attempts,k.found_at,k.created_at,k.held_at,k.decision,k.decided_at,
          (m.swept_block IS NOT NULL AND (k.block_number,k.log_index)<=(m.swept_block,m.swept_log)) AS swept,
          ((m.swept_block IS NULL OR (k.block_number,k.log_index)>(m.swept_block,m.swept_log)) AND ${sweepingSql('k')}) AS sweeping,
          a.retired_at,a.retired_by,
          (SELECT min(n.created_at) FROM chain_addresses n WHERE n.network=a.network AND n.account_id=a.account_id AND n.version>a.version) AS new_address_at,
          (CASE WHEN ${staysSql('k')} THEN (SELECT LEAST(p.credited,GREATEST(0,p.total-p.gone)) FROM ${pairSql('k')} p) ELSE 0 END)::text AS uncollected,
          EXISTS (SELECT 1 FROM chain_deposit_checks o WHERE o.network=k.network AND o.contract=k.contract AND o.address=k.address AND o.id<>k.id
            AND o.state='frozen' AND ${staysSql('o')}) AS address_frozen
        FROM chain_deposit_checks k LEFT JOIN chain_sweep_marks m ON m.network=k.network AND m.token=k.contract AND m.address=k.address
          LEFT JOIN chain_addresses a ON a.network=k.network AND a.address=k.address
        WHERE k.state='review' OR (k.state='checking' AND k.waits IS NULL) OR (k.state='frozen' AND k.decided_at>?)
        ORDER BY CASE k.state WHEN 'review' THEN 0 WHEN 'checking' THEN 1 ELSE 2 END,k.created_at DESC,k.id LIMIT ${STATUS_ROWS}`).all(now - REVIEW_RECENT_MS),
      // Deposits credited at the safe block that are not final yet, and rolled back ones the owner has not closed, per network (also
      // networks no longer in the settings, so the total of rollbacks counts them).
      finality: await db.prepare(`SELECT f.network,count(*) FILTER (WHERE f.state='provisional') AS provisional,
          coalesce(sum(d.units) FILTER (WHERE f.state='provisional' AND d.state='credited'),0)::text AS units,
          count(*) FILTER (WHERE f.state='provisional' AND f.attempts>=${FINALITY_ALERT_ATTEMPTS}) AS stuck,
          min(f.created_at) FILTER (WHERE f.state='provisional') AS oldest,count(*) FILTER (WHERE f.state='rolled_back') AS rolled_back
        FROM chain_deposit_finality f LEFT JOIN chain_deposits d ON d.id=f.id WHERE f.state IN ('provisional','rolled_back') GROUP BY f.network`).all(),
      // Rolled back deposits the owner has not closed and credited provisional ones of networks no longer in the settings (outsideSettings)
      // first, then those closed in the last 7 days.
      rollbacks: await db.prepare(`SELECT f.id,f.network,f.account_id,f.token,f.units,f.tx_hash,f.block_number,f.state,f.rolled_back_at,f.resolved_at,
          f.resolve_reason,f.taken_units,f.returned_at,f.created_at,d.state AS deposit_state,k.state AS check_state,f.resolved_by,f.owner_needed,
          CASE WHEN f.state='rolled_back' THEN ${LOST_NEARBY_SQL('f')} ELSE 0 END AS nearby
        FROM chain_deposit_finality f LEFT JOIN chain_deposits d ON d.id=f.id LEFT JOIN chain_deposit_checks k ON k.id=f.id
        WHERE f.state='rolled_back' OR (f.state='resolved' AND f.resolved_at>?) OR (${outside} AND f.state='provisional' AND d.state='credited')
        ORDER BY CASE f.state WHEN 'resolved' THEN 1 ELSE 0 END,coalesce(f.rolled_back_at,f.created_at) DESC,f.id LIMIT ${STATUS_ROWS}`)
        .all(now - REVIEW_RECENT_MS, ...outsideArgs),
      outside: await db.prepare(`SELECT count(*) AS n FROM chain_deposit_finality f JOIN chain_deposits d ON d.id=f.id
        WHERE ${outside} AND f.state='provisional' AND d.state='credited'`).get(...outsideArgs),
    }), { readOnly: true });
    // Counts not written yet (only when the last write failed, or made after it) join the saved ones.
    const usage = new Map<string, { requests: number; failed: number }>();
    const add = (network: string, role: string, kind: string, requests: number, failed: number) => {
      const key = `${network}|${role}|${kind}`, known = usage.get(key) ?? { requests: 0, failed: 0 };
      known.requests += requests; known.failed += failed; usage.set(key, known);
    };
    for (const row of data.usage) add(String(row.network), String(row.role), String(row.kind), Number(row.requests), Number(row.failed));
    for (const [key, d] of this.usageDelta) {
      const [rowDay, network, role, kind] = key.split('|');
      if (rowDay === day) add(network, role, kind, d.requests, d.failed);
    }
    const byNetwork = (rows: DatabaseRow[]) => new Map(rows.map(row => [String(row.network), row]));
    const states = byNetwork(data.states), watches = byNetwork(data.watches), pending = byNetwork(data.pending);
    const skipped = byNetwork(data.skipped), review = byNetwork(data.review), checks = byNetwork(data.checks), stranded = byNetwork(data.stranded);
    const finality = byNetwork(data.finality);
    const time = (value: unknown) => value === null || value === undefined ? null : Number(value);
    const kinds: ChainUsageKind[] = ['chain', 'head', 'search', 'safety', 'retry', 'receipt', 'sweep', 'payout', 'again'];
    const provider = (network: ChainNetwork, role: Role): ChainProviderUsage => {
      const byKind = Object.fromEntries(kinds.map(kind => [kind, usage.get(`${network.id}|${role}|${kind}`)?.requests ?? 0])) as Record<ChainUsageKind, number>;
      return { budget: network.dailyRequestBudget[role], requests: kinds.reduce((sum, kind) => sum + byKind[kind], 0),
        failed: kinds.reduce((sum, kind) => sum + (usage.get(`${network.id}|${role}|${kind}`)?.failed ?? 0), 0), byKind,
        ...(this.providers ? { spare: this.providers.place(network, role).status() } : {}) };
    };
    const networks = (this.config.enabled ? this.config.networks : []).map((network): ChainNetworkStatus => {
      const state = states.get(network.id), w = watches.get(network.id), p = pending.get(network.id), k = skipped.get(network.id), r = review.get(network.id);
      const held = checks.get(network.id), policy = this.riskPolicy(network), f = finality.get(network.id);
      const used = { primary: provider(network, 'primary'), secondary: provider(network, 'secondary') };
      return {
        id: network.id, name: network.name, ...(isTestNetwork(network.id, network.chainId) ? { test: true } : {}),
        halt: state && state.halted_reason !== null ? { seq: Number(state.halt_seq), kind: chainHaltKind(String(state.halted_reason)),
          reason: String(state.halted_reason), at: time(state.halted_at) } : null,
        limited: used.primary.requests >= used.primary.budget || used.secondary.requests >= used.secondary.budget, usage: used,
        searches: { active: Number(w?.active ?? 0), due: Number(w?.due ?? 0) },
        pending: { count: Number(p?.n ?? 0), stuck: Number(p?.stuck ?? 0), oldestAt: time(p?.oldest) },
        skipped: { open: Number(k?.n ?? 0), stuck: Number(k?.stuck ?? 0), oldestAt: time(k?.oldest) },
        review: { count: Number(r?.n ?? 0), units: String(r?.units ?? '0'), recent: Number(r?.recent ?? 0) },
        // A network that never ran its daily pass has no next time yet: it runs on the next step.
        safety: { running: !!state && state.pass_to !== null, startedAt: time(state?.pass_started_at),
          nextAt: state && Number(state.safety_next_at) > 0 ? Number(state.safety_next_at) : null },
        risk: { mode: policy?.mode ?? null, holdScore: policy?.holdScore ?? null, checking: Number(held?.checking ?? 0), small: Number(held?.small ?? 0),
          tomorrow: Number(held?.tomorrow ?? 0), review: Number(held?.review ?? 0),
          crediting: Number(held?.crediting ?? 0), frozen: Number(held?.frozen ?? 0), units: String(held?.units ?? '0'), addresses: Number(held?.addresses ?? 0),
          stranded: { units: String(stranded.get(network.id)?.units ?? '0'), addresses: Number(stranded.get(network.id)?.addresses ?? 0) } },
        ...(network.creditAt === 'safe' || f ? { finality: { creditAt: network.creditAt ?? 'finalized', provisional: Number(f?.provisional ?? 0),
          units: String(f?.units ?? '0'), stuck: Number(f?.stuck ?? 0), oldestAt: time(f?.oldest), rolledBack: Number(f?.rolled_back ?? 0) } } : {}),
      };
    });
    const params = (text: unknown) => { try { const value = JSON.parse(String(text)); return value && typeof value === 'object' ? value : {}; } catch { return {}; } };
    return {
      enabled: this.config.enabled, generatedAt: now, day, resetAt: chainResetAt(now), networks,
      reviews: data.reviews.map((row): ChainReviewRow => ({ id: String(row.id), network: String(row.network), playerId: String(row.account_id),
        token: String(row.token), units: String(row.units), txHash: String(row.tx_hash), createdAt: Number(row.created_at) })),
      reviewTotal: data.review.reduce((sum, row) => sum + Number(row.n), 0),
      depositChecks: data.checkRows.map((row): ChainDepositCheckRow => ({ id: String(row.id), network: String(row.network), playerId: String(row.account_id),
        token: String(row.token), units: String(row.units), sender: String(row.sender), txHash: String(row.tx_hash),
        state: String(row.state) as ChainDepositCheckRow['state'], score: row.score === null ? null : Number(row.score), level: String(row.level),
        cause: row.cause === null ? null : String(row.cause) as ChainDepositCheckCause, error: row.error === null ? null : String(row.error),
        attempts: Number(row.attempts), createdAt: Number(row.created_at), heldAt: time(row.held_at),
        decision: row.decision === null ? null : String(row.decision) as 'credit' | 'freeze', decidedAt: time(row.decided_at),
        swept: row.swept === true, sweeping: row.sweeping === true, addressReplacedAt: time(row.retired_at), addressReplacedByThis: row.retired_by === row.id,
        newAddressAt: time(row.new_address_at), foundAt: Number(row.found_at), uncollectedUnits: String(row.uncollected),
        addressFrozen: row.address_frozen === true })),
      depositCheckTotal: data.checks.reduce((sum, row) => sum + Number(row.review), 0),
      rollbacks: data.rollbacks.map((row): ChainRollbackRow => {
        const deposit = row.deposit_state !== null ? String(row.deposit_state) : row.check_state === null ? null
          : row.check_state === 'review' ? 'held' : String(row.check_state);
        return { id: String(row.id), network: String(row.network), playerId: String(row.account_id), token: String(row.token), units: String(row.units),
          txHash: String(row.tx_hash), block: Number(row.block_number), state: String(row.state) as ChainRollbackRow['state'],
          cause: row.rolled_back_at === null ? 'settings' : 'rollback', deposit: deposit as ChainRollbackRow['deposit'], createdAt: Number(row.created_at),
          rolledBackAt: time(row.rolled_back_at), resolvedAt: time(row.resolved_at), resolveReason: row.resolve_reason === null ? null : String(row.resolve_reason),
          takenUnits: row.taken_units === null ? null : String(row.taken_units), returnedAt: time(row.returned_at), ...this.autoWriteOff(row) };
      }),
      rollbackTotal: data.finality.reduce((sum, row) => sum + Number(row.rolled_back), 0), autoWriteOff: this.config.autoWriteOff !== false,
      outsideTotal: Number(data.outside?.n ?? 0),
      ...(networks.some(n => n.risk?.mode === 'misttrack')
        ? { depositRiskUsage: { requests: Number(data.riskUsage?.requests ?? 0), budget: this.config.mistTrackDailyRequests ?? null } } : {}),
      alerts: data.alerts.map((row): ChainAlertRow => ({ id: Number(row.id), day: String(row.day), network: String(row.network), key: String(row.alert_key),
        code: String(row.code) as ChainAlertCode, params: params(row.params), firstAt: Number(row.first_at), lastAt: Number(row.last_at), repeats: Number(row.repeats) })),
      unsavedAlerts: this.alertBuffer.size + this.droppedAlerts,
      telegram: null,
    };
  }

  private async networkState(network: ChainNetwork) {
    await this.wallet.db.prepare('INSERT INTO chain_networks(network,updated_at) VALUES (?,?) ON CONFLICT DO NOTHING').run(network.id, this.now());
    return (await this.wallet.db.prepare('SELECT * FROM chain_networks WHERE network=?').get(network.id))!;
  }

  /** The first reason wins; the same statement numbers the halt, so a resume of an earlier halt cannot lift this one. */
  private async halt(network: ChainNetwork, reason: string): Promise<never> {
    const now = this.now(), stored = reason.slice(0, 200), message = 'Chain gateway halted on ' + network.id + ': ' + reason;
    const row = await this.wallet.db.prepare(`UPDATE chain_networks SET halted_reason=?,halted_at=?,halt_seq=halt_seq+1,updated_at=?
      WHERE network=? AND halted_reason IS NULL RETURNING halt_seq`).get(stored, now, now, network.id);
    if (row) {
      const seq = Number(row.halt_seq);
      this.notify({ network: network.id, code: 'halt', subject: String(seq), params: { seq, kind: chainHaltKind(stored), reason: stored } }, message, false);
    } else this.alert(message);
    throw new ChainHalt(reason);
  }

  /**
   * Owner action after investigating a halt. It names the halt it lifts, so a repeated or late request never lifts a newer one,
   * and it is idempotent per command: the same command answers replayed, whatever the network does now.
   */
  async resumeHalt(actorId: string, value: unknown): Promise<{ network: string; haltSeq: number; resumed: true; replayed: boolean }> {
    await this.ready;
    const v = value as Record<string, unknown>, invalid = () => fail(400, 'Некорректный запрос возобновления сети.');
    if (!gameAccountId(actorId) || !v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'commandId,haltSeq,network,reason'
      || !gameAccountId(v.commandId) || !Number.isSafeInteger(v.haltSeq) || (v.haltSeq as number) < 1
      || typeof v.network !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(v.network)) invalid();
    const networkId = v.network as string, commandId = v.commandId as string, haltSeq = v.haltSeq as number;
    const reason = typeof v.reason === 'string' ? v.reason.trim() : '';
    if (reason.length < 5 || reason.length > 500 || /[\x00-\x1f\x7f]/.test(reason)) invalid();
    const db = this.wallet.db, now = this.now();
    const replayed = await db.transaction(async () => {
      // The command is checked before the state: a resume that took place is answered as done, never as a refusal.
      const done = await db.prepare('SELECT network,halt_seq,actor_id,reason FROM chain_resumes WHERE command_id=?').get(commandId);
      if (done) {
        if (done.network === networkId && Number(done.halt_seq) === haltSeq && done.actor_id === actorId && done.reason === reason) return true;
        fail(409, 'Номер действия уже использован с другими параметрами.');
      }
      // Only a new command needs the network in the settings; a recorded one replays even after the network was removed.
      this.network(networkId);
      const state = await db.prepare('SELECT halted_reason,halted_at,halt_seq FROM chain_networks WHERE network=? FOR UPDATE').get(networkId);
      if (!state || state.halted_reason === null) fail(409, 'Сеть уже работает. Обнови состояние шлюза.');
      if (Number(state!.halt_seq) !== haltSeq) fail(409, 'Сеть остановлена заново по другой причине. Обнови состояние шлюза и проверь новую причину.');
      await db.prepare('UPDATE chain_networks SET halted_reason=NULL,halted_at=NULL,updated_at=? WHERE network=? AND halt_seq=?').run(now, networkId, haltSeq);
      await db.prepare(`INSERT INTO chain_resumes(command_id,network,halt_seq,halted_reason,halted_at,actor_id,reason,created_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(commandId, networkId, haltSeq, state!.halted_reason, state!.halted_at, actorId, reason, now);
      return false;
    }, { lockKey: 'chain-resume' });
    if (!replayed) {
      // Both providers prove the chain id again, and alerts of the network are reported afresh.
      this.verifiedChains.delete(networkId);
      for (const key of [...this.warned.keys()]) if (key.startsWith(networkId + ':')) this.warned.delete(key);
      this.notify({ network: networkId, code: 'resume', subject: commandId, params: { seq: haltSeq, reason } },
        `Chain gateway on ${networkId} resumed by the owner (command ${commandId}, halt ${haltSeq})`, false);
    }
    return { network: networkId, haltSeq, resumed: true, replayed };
  }

  /**
   * Console line now, saved with the next flush(). Nothing here touches the database: a call inside a transaction
   * would otherwise join it. Gated alerts repeat at most every ten minutes per network, code and subject.
   */
  private notify(alert: ChainAlertInput, message: string, gated: boolean) {
    const key = alert.subject ? alert.code + ':' + alert.subject : alert.code, now = this.now();
    if (gated) {
      const last = this.warned.get(alert.network + ':' + key);
      if (last !== undefined && now - last < ALERT_REPEAT_MS) return;
      this.warned.set(alert.network + ':' + key, now);
    }
    this.alert(message);
    this.remember(alert, key, now);
  }

  private remember(alert: ChainAlertInput, key: string, now: number) {
    const day = utcDay(now), id = `${day}|${alert.network}|${key}`, params = alert.params ?? {}, known = this.alertBuffer.get(id);
    if (known) { known.repeats++; known.last = Math.max(known.last, now); known.params = params; return; }
    if (this.alertBuffer.size >= ALERT_BUFFER_KEYS) { this.droppedAlerts++; return; }
    this.alertBuffer.set(id, { day, network: alert.network, key, code: alert.code, params, first: now, last: now, repeats: 1 });
  }

  /**
   * UTC day of the request counters; a new day starts them from zero and lifts the slow-down. The day only moves forward:
   * networks step side by side, and a step that read its time before midnight must not reset the totals of the new day.
   */
  private today(now: number) {
    const day = utcDay(now);
    if (day > this.usageDay) { this.usageDay = day; this.usageTotals.clear(); this.budgetNotified.clear(); }
    return day;
  }

  /** Counts one provider request in memory and warns at 80% and 100% of the network's daily budget for that provider. */
  private count(network: ChainNetwork, role: Role, kind: ChainUsageKind): string {
    const day = this.today(this.now()), key = `${day}|${network.id}|${role}|${kind}`, delta = this.usageDelta.get(key);
    if (delta) delta.requests++; else this.usageDelta.set(key, { requests: 1, failed: 0 });
    const totalKey = network.id + '|' + role, total = (this.usageTotals.get(totalKey) ?? 0) + 1;
    this.usageTotals.set(totalKey, total);
    const budget = network.dailyRequestBudget[role], warnAt = Math.ceil(budget * BUDGET_WARN_PERCENT / 100);
    // Once the budget is reached the 80% notice is moot, also after a restart that starts over the budget.
    if (total >= budget) {
      if (!this.budgetNotified.has(totalKey + '|100')) {
        this.budgetNotified.add(totalKey + '|100');
        this.notify({ network: network.id, code: 'budget-100', subject: role, params: { role, used: total, budget } },
          `Chain gateway on ${network.id} reached the daily request budget of its ${role} provider (${budget}); player searches run every 15 minutes until 00:00 UTC`, false);
      }
    } else if (total >= warnAt && !this.budgetNotified.has(totalKey + '|80')) {
      this.budgetNotified.add(totalKey + '|80');
      this.notify({ network: network.id, code: 'budget-80', subject: role, params: { role, used: total, budget } },
        `Chain gateway on ${network.id} used ${total} of ${budget} daily requests of its ${role} provider`, false);
    }
    return key;
  }

  /** A failed attempt is counted on the day of the attempt, also when its request was already written. */
  private countFailure(key: string) {
    const delta = this.usageDelta.get(key);
    if (delta) delta.failed++; else this.usageDelta.set(key, { requests: 0, failed: 1 });
  }

  /** Readers that count every attempt per provider and purpose; methods run on the original reader and its errors pass through unchanged. */
  private metered(network: ChainNetwork, readers: ChainReaders, purpose: 'search' | 'safety' | 'retry'): ChainReaders {
    const wrap = (role: Role): ChainReader => {
      const reader = readers[role];
      const call = <T>(kind: ChainUsageKind, run: () => Promise<T>) => {
        const key = this.count(network, role, kind);
        return run().catch(error => { this.countFailure(key); throw error; });
      };
      return { chainId: () => call('chain', () => reader.chainId()), finalized: () => call('head', () => reader.finalized()),
        safe: () => call('head', () => reader.safe()), transfers: f => call(purpose, () => reader.transfers(f)),
        receipt: (h, i) => call('receipt', () => reader.receipt(h, i)),
        transferReceipt: (h, c, r) => call('receipt', () => reader.transferReceipt(h, c, r)) };
    };
    return { primary: wrap('primary'), secondary: wrap('secondary') };
  }

  /** Over the daily budget of either provider, player searches slow down until 00:00 UTC. */
  private limited(network: ChainNetwork, now: number) {
    this.today(now);
    return (['primary', 'secondary'] as const).some(r => (this.usageTotals.get(network.id + '|' + r) ?? 0) >= network.dailyRequestBudget[r]);
  }

  /** Counts one sweeper (kind 'sweep') or payout (kind 'payout') request against the same daily budget; a rejection also counts as failed. */
  meter<T>(network: ChainNetwork, role: 'primary' | 'secondary', run: () => Promise<T>, kind: 'sweep' | 'payout' = 'sweep'): Promise<T> {
    const key = this.count(network, role, kind);
    return run().catch(error => { this.countFailure(key); throw error; });
  }

  /** The sweeper's alerts: the same console line and saved journal; never touches the database. */
  report(alert: ChainAlertInput, message: string, gated: boolean): void {
    this.notify(alert, message, gated);
  }

  /** An alert that must not be lost: saved in the caller's transaction, together with what it tells about. */
  async recordAlert(alert: ChainAlertInput, message: string): Promise<void> {
    if (!this.wallet.db.inTransaction) throw new Error('This alert is written with its event');
    const now = this.now();
    await this.saveAlert({ day: utcDay(now), network: alert.network, key: alert.subject ? alert.code + ':' + alert.subject : alert.code, code: alert.code,
      params: alert.params ?? {}, first: now, last: now, repeats: 1 });
    this.alert(message);
  }

  private async saveAlert(a: BufferedAlert) {
    await this.wallet.db.prepare(`INSERT INTO chain_alerts(day,network,alert_key,code,params,first_at,last_at,repeats) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT (day,network,alert_key) DO UPDATE SET code=excluded.code,params=excluded.params,
      last_at=GREATEST(chain_alerts.last_at,excluded.last_at),repeats=chain_alerts.repeats+excluded.repeats`)
      .run(a.day, a.network, a.key, a.code, JSON.stringify(a.params), a.first, a.last, a.repeats);
  }

  /** Highest share of today's budget used by either provider, in percent. */
  budgetUsedPercent(network: ChainNetwork): number {
    this.today(this.now());
    return Math.max(...(['primary', 'secondary'] as const).map(r => (this.usageTotals.get(network.id + '|' + r) ?? 0) * 100 / network.dailyRequestBudget[r]));
  }

  /**
   * Writes request counts and alerts kept in memory, in one transaction of its own.
   * On failure everything stays in memory for the next attempt and the error is passed on.
   */
  async flush(): Promise<void> {
    if (this.wallet.db.inTransaction) throw new Error('Chain gateway journal is written outside transactions');
    this.flushing = this.flushing.catch(() => {}).then(() => this.writeJournal());
    return this.flushing;
  }

  private async writeJournal() {
    await this.ready;
    const usage = this.usageDelta, alerts = this.alertBuffer, dropped = this.droppedAlerts;
    if (!usage.size && !alerts.size && !dropped) return;
    this.usageDelta = new Map(); this.alertBuffer = new Map(); this.droppedAlerts = 0;
    const db = this.wallet.db, now = this.now();
    try {
      await db.transaction(async () => {
        for (const [key, d] of usage) {
          const [day, network, role, kind] = key.split('|');
          await db.prepare(`INSERT INTO chain_usage(day,network,role,kind,requests,failed,updated_at) VALUES (?,?,?,?,?,?,?)
            ON CONFLICT (day,network,role,kind) DO UPDATE SET requests=chain_usage.requests+excluded.requests,
            failed=chain_usage.failed+excluded.failed,updated_at=excluded.updated_at`).run(day, network, role, kind, d.requests, d.failed, now);
        }
        for (const alert of alerts.values()) await this.saveAlert(alert);
        if (dropped) await this.saveAlert({ day: utcDay(now), network: '', key: 'dropped', code: 'dropped', params: {}, first: now, last: now, repeats: dropped });
      }, { lockKey: 'chain-gateway-journal' });
    } catch (error) {
      for (const [key, d] of this.usageDelta) {
        const kept = usage.get(key);
        if (kept) { kept.requests += d.requests; kept.failed += d.failed; } else usage.set(key, d);
      }
      this.usageDelta = usage;
      // The older alerts keep their places; newer ones merge into them under the same limit.
      let lost = dropped + this.droppedAlerts;
      for (const [id, a] of this.alertBuffer) {
        const kept = alerts.get(id);
        if (kept) { kept.repeats += a.repeats; kept.last = Math.max(kept.last, a.last); kept.params = a.params; }
        else if (alerts.size < ALERT_BUFFER_KEYS) alerts.set(id, a);
        else lost += a.repeats;
      }
      this.alertBuffer = alerts; this.droppedAlerts = lost;
      throw error;
    }
  }

  /** One step of every network: searches, the daily pass, set-aside blocks and confirmations. Errors of one network do not stop the others. */
  async scan() {
    await this.ready;
    // The spares are checked beside the networks: none waits for them.
    void this.providers?.checkSpares().catch(() => this.alert('Chain gateway: the check of the spare providers failed unexpectedly; it is repeated'));
    // Networks run side by side: a slow provider on one network does not hold up the others.
    await Promise.all(this.config.networks.map(network => this.pollNetwork(network).catch(error => {
      if (!(error instanceof ChainHalt)) {
        this.notify({ network: network.id, code: 'poll', params: { detail: detail(error) } }, 'Chain gateway poll failed on ' + network.id + ': ' + (error as Error).message, true);
      }
    })));
  }

  /**
   * One step of the deposit risk check. The worker runs it beside scan() (startChainGatewayWorker), so a slow MistTrack never delays a
   * search or a confirmation. It asks MistTrack, never a chain provider. A failure of the step as a whole has an alert of its own.
   */
  async checkStep() {
    await this.ready;
    await this.checkDeposits().catch(error => {
      this.notify({ network: '', code: 'deposit-check', params: { detail: detail(error) } }, 'Chain gateway deposit check failed: ' + (error as Error).message, true);
    });
    await this.creditPools().catch(error => {
      this.notify({ network: '', code: 'deposit-check', subject: 'pools', params: { detail: detail(error) } }, 'Chain gateway could not credit pooled transfers: ' + (error as Error).message, true);
    });
  }

  /** One scan step, then one check step (tests and tools; the worker runs the two side by side). */
  async poll() {
    await this.scan();
    await this.checkStep();
  }

  /** The provider places the readers of this store ask: their repeats count against the daily budget and their changes are alerts here. */
  useProviders(providers: ChainProviders) {
    this.providers = providers;
    providers.listen((network, role) => ({
      again: (requests, failed) => {
        for (let i = 0; i < requests; i++) this.count(network, role, 'again');
        for (let i = 0; i < failed; i++) this.countFailure(`${this.today(this.now())}|${network.id}|${role}|again`);
      },
      alert: (code, params, message) => this.notify({ network: network.id, code, subject: role, params }, message, true),
    }));
  }

  /** MistTrack of the payment service process (server/payments/runtime.ts createRiskScorer); without it a held deposit never passes. */
  useRiskScorer(scorer: RiskScorer | null) {
    this.risk = scorer;
  }

  /**
   * The deposit risk settings of a network, or null when they do not allow the check (a network built without them in code, or a skip
   * outside test chain ids): its deposits then wait for the owner, never credited unchecked.
   */
  private riskPolicy(network: ChainNetwork) {
    const policy = network.depositRisk as ChainNetwork['depositRisk'] | undefined;
    if (!policy || !Number.isInteger(policy.holdScore) || policy.holdScore < 1 || policy.holdScore > 100) return null;
    if (policy.mode === 'misttrack') return policy;
    return policy.mode === 'testnet-skip' && depositRiskSkippable(network.id, network.chainId) ? policy : null;
  }

  /**
   * The risk check of held deposits, for every network that is not halted. First deposits being checked on a network no longer in the
   * settings go to the owner. Then the owner's credits not finished yet (a failure or a restart after the decision), then due checks,
   * players in turns so one player's flood of transfers cannot delay the others: the sender's score from the 24-hour cache or from
   * MistTrack, at most RISK_CALLS_PER_STEP requests per step, none after RISK_STEP_MS and none once mistTrackDailyRequests is spent.
   * Below the network's holdScore the deposit goes the normal way at once; at or above it, or without a score for RISK_ANSWER_MS
   * (also when no request was left for it), it waits for the owner. A failed request pauses all requests, a minute doubling up to 15 minutes.
   */
  private async checkDeposits() {
    const db = this.wallet.db, now = this.now();
    // Such a deposit can be neither scored nor credited: the owner can freeze it now, or credit it once the network is back. Only while the
    // settings list networks, so a gateway switched off holds nothing.
    const configured = this.config.networks.map(n => n.id);
    if (configured.length) {
      const removed = await db.prepare(`SELECT * FROM chain_deposit_checks WHERE state='checking' AND NOT (network=ANY(?))
        ORDER BY created_at,id LIMIT ${RISK_ROWS_PER_STEP}`).all(configured);
      for (const row of removed) await this.hold(String(row.network), row, 'settings', null, null);
    }
    const halted = new Set((await db.prepare('SELECT network FROM chain_networks WHERE halted_reason IS NOT NULL').all()).map(r => String(r.network)));
    const networks = new Map(this.config.networks.filter(n => !halted.has(n.id)).map(n => [n.id, n]));
    if (!networks.size) return;
    if (now - this.riskPrunedAt >= HOUR) {
      this.riskPrunedAt = now;
      await db.prepare('DELETE FROM chain_sender_risk WHERE checked_at<=?').run(now - RISK_CACHE_MS);
      await db.prepare('DELETE FROM chain_risk_players WHERE day<?').run(utcDay(now));
    }
    const ids = [...networks.keys()];
    const decided = await db.prepare(`SELECT * FROM chain_deposit_checks WHERE state='review' AND decision='credit' AND network=ANY(?)
      ORDER BY decided_at,id LIMIT ${RISK_ROWS_PER_STEP}`).all(ids);
    for (const row of decided) {
      try { await this.release(networks.get(String(row.network))!, row); } catch (error) {
        this.notify({ network: String(row.network), code: 'confirm', params: { deposit: String(row.id), detail: detail(error) } },
          `Chain gateway could not credit held transfer ${row.id}: ${(error as Error).message}`, true);
      }
    }
    const least = await this.limits.creditMin();
    if (now >= this.smallAt) {
      this.smallAt = now + POOLS_MS;
      await this.wakeSmall(least);
    }
    const due = await db.prepare(`SELECT * FROM (SELECT k.*,row_number() OVER (PARTITION BY account_id ORDER BY units<?,next_try_at,id) AS turn
      FROM chain_deposit_checks k WHERE state='checking' AND network=ANY(?) AND next_try_at<=?) q ORDER BY units<?,turn,next_try_at,id LIMIT ${RISK_ROWS_PER_STEP}`)
      .all(String(least), ids, now, String(least));
    const step = { calls: RISK_CALLS_PER_STEP, until: now + RISK_STEP_MS };
    for (const row of due) {
      try { await this.checkOne(networks.get(String(row.network))!, row, step, least); } catch (error) {
        await db.prepare("UPDATE chain_deposit_checks SET next_try_at=?,updated_at=? WHERE id=? AND state='checking'").run(this.now() + RETRY_MS, this.now(), row.id);
        this.notify({ network: String(row.network), code: 'confirm', params: { deposit: String(row.id), detail: detail(error) } },
          `Chain gateway could not finish transfer ${row.id}: ${(error as Error).message}`, true);
      }
    }
  }

  /**
   * One held deposit: released, held for the owner, retried later, or left due when this step has no MistTrack request left (its share,
   * its time or today's budget); an hour after its confirmation such a deposit goes to the owner all the same.
   */
  private async checkOne(network: ChainNetwork, row: DatabaseRow, step: { calls: number; until: number }, least: bigint) {
    const db = this.wallet.db, id = String(row.id), policy = this.riskPolicy(network), now = this.now();
    const c = await this.candidate(network, loadLog(String(row.log_json)));
    // Settings changed under the deposit (a token or the address no longer configured) or do not allow the check: the owner decides.
    if (!policy || !c || c.depositKey !== id) { await this.hold(network.id, row, 'settings', null, null); return; }
    if (policy.mode === 'testnet-skip') { await this.release(network, row); return; }
    const sender = String(row.sender);
    const cached = await db.prepare('SELECT score,level,checked_at FROM chain_sender_risk WHERE network=? AND address=? AND checked_at>?')
      .get(network.id, sender, now - RISK_CACHE_MS);
    let answer: (RiskAnswer & { at: number }) | null = cached ? { score: Number(cached.score), level: String(cached.level), at: Number(cached.checked_at) } : null;
    // Below the smallest deposit nothing is credited until the player's small transfers reach it together: till then nobody is asked, and the
    // owner hears nothing. Dust sent to the players' addresses costs the casino no request.
    const small = BigInt(row.units) < least;
    if (!answer && small) {
      if (await this.smallUnits(String(row.account_id), least) < least) { await this.waitSmall(row, 'small', now + DAY); return; }
      await this.wakeSmall(least, String(row.account_id));
    }
    // Coins issued on this network (a Transfer from the zero address, as when Circle's CCTP mints USDC sent from another network) have no
    // sender to score: MistTrack is never asked about the zero address and nothing is cached for it, so one answer cannot pass every mint.
    if (sender === ZERO_SENDER) { await this.hold(network.id, row, 'mint', null, null); return; }
    if (!answer) {
      // The hour counts from the end of a wait for the smallest deposit or for a new day (waitSmall).
      if (row.waits !== null) {
        await db.prepare("UPDATE chain_deposit_checks SET waits=NULL,asked_from=?,updated_at=? WHERE id=? AND state='checking'").run(now, now, id);
      }
      const created = row.waits !== null ? now : Number(row.asked_from ?? row.created_at), late = now - created >= RISK_ANSWER_MS;
      // MistTrack failed a moment ago: nobody is asked until the pause ends.
      if (now < this.riskPauseUntil) {
        if (late) await this.hold(network.id, row, 'no-answer', null, row.error === null ? null : String(row.error));
        else await this.later(row, Math.min(this.riskPauseUntil, created + RISK_ANSWER_MS));
        return;
      }
      // No request is left in this step (its share or its time): the deposit stays due for the next step, unless its hour is over.
      if (step.calls <= 0 || this.now() >= step.until) {
        if (late) await this.hold(network.id, row, 'no-answer', null, row.error === null ? 'queue' : String(row.error));
        return;
      }
      // Today's MistTrack budget is spent (or not set): nobody is asked until 00:00 UTC, and the deposit waits for its hour at most.
      // Without a scorer no request is made, so none is counted.
      const refused = this.risk ? await this.takeRiskRequest(now, String(row.account_id), small) : null;
      if (refused) {
        // Small transfers wait for the requests of the next day instead of going to the owner one by one.
        if (small && refused !== 'no-budget') await this.waitSmall(row, 'share', chainResetAt(now));
        else if (late) await this.hold(network.id, row, 'no-answer', null, refused);
        else {
          await db.prepare("UPDATE chain_deposit_checks SET error=?,next_try_at=?,updated_at=? WHERE id=? AND state='checking'")
            .run(refused, Math.min(created + RISK_ANSWER_MS, chainResetAt(now)), now, id);
        }
        return;
      }
      step.calls--;
      const symbol = c.token.symbol === 'USDT' ? 'USDT' : 'USDC';
      try {
        if (!this.risk) throw new RiskError('no-key');
        const scored = await this.risk.score(network, symbol, showAddress(network.id, sender));
        // Only a whole score 0..100 and one of MistTrack's own levels are kept; anything else counts as no answer.
        if (!Number.isInteger(scored?.score) || scored.score < 0 || scored.score > 100) throw new RiskError('invalid');
        answer = { score: scored.score, level: MISTTRACK_LEVELS.find(l => l === scored.level) ?? '', at: this.now() };
        this.riskFails = 0;
      } catch (error) {
        if (!(error instanceof RiskError)) throw error;
        this.riskFails++;
        const at = this.now();
        this.riskPauseUntil = at + Math.min(RISK_PAUSE_MAX_MS, RISK_RETRY_MS * 2 ** Math.min(this.riskFails - 1, 10));
        // The scorer's codes are fixed words without the URL or the key; anything else is not kept.
        const code = /^[A-Za-z0-9-]{1,40}$/.test(error.code) ? error.code : 'refused';
        if (at - created >= RISK_ANSWER_MS) { await this.hold(network.id, row, 'no-answer', null, code, 1); return; }
        await db.prepare(`UPDATE chain_deposit_checks SET attempts=attempts+1,error=?,next_try_at=?,updated_at=? WHERE id=? AND state='checking'`)
          .run(code, Math.min(this.riskPauseUntil, created + RISK_ANSWER_MS), at, id);
        return;
      }
      // Only an answer is kept, for this sender on this network.
      await db.prepare(`INSERT INTO chain_sender_risk(network,address,score,level,checked_at) VALUES (?,?,?,?,?)
        ON CONFLICT (network,address) DO UPDATE SET score=excluded.score,level=excluded.level,checked_at=excluded.checked_at`)
        .run(network.id, sender, answer.score, answer.level, answer.at);
    }
    if (answer.score >= policy.holdScore) { await this.hold(network.id, row, 'score', answer, null, cached ? 0 : 1); return; }
    await db.prepare(`UPDATE chain_deposit_checks SET score=?,level=?,scored_at=?,attempts=attempts+?,error=NULL,updated_at=? WHERE id=? AND state='checking'`)
      .run(answer.score, answer.level, answer.at, cached ? 0 : 1, this.now(), id);
    await this.release(network, row);
  }

  private async later(row: DatabaseRow, at: number) {
    await this.wallet.db.prepare("UPDATE chain_deposit_checks SET next_try_at=?,updated_at=? WHERE id=? AND state='checking'").run(at, this.now(), row.id);
  }

  /**
   * Takes one MistTrack request of today's mistTrackDailyRequests, counted in the database before it is made: null when taken, 'budget'
   * once the budget is spent, 'no-budget' when the settings have none. The owner hears of 90% and of 100% once a day.
   */
  private async takeRiskRequest(now: number, accountId: string, small: boolean): Promise<'budget' | 'share' | 'no-budget' | null> {
    const budget = this.config.mistTrackDailyRequests, day = utcDay(now), db = this.wallet.db;
    if (budget === undefined) return 'no-budget';
    if (this.riskSpentDay === day) return 'budget';
    const share = riskShares(budget);
    const mine = Number((await db.prepare('SELECT requests FROM chain_risk_players WHERE day=? AND account_id=?').get(day, accountId))?.requests ?? 0);
    if (mine >= (small ? share.playerSmall : share.player)) return 'share';
    if (small && Number((await db.prepare('SELECT small FROM chain_risk_usage WHERE day=?').get(day))?.small ?? 0) >= share.small) return 'share';
    const row = await db.prepare(`INSERT INTO chain_risk_usage(day,requests,small,updated_at) VALUES (?,1,?,?) ON CONFLICT (day) DO UPDATE
      SET requests=chain_risk_usage.requests+1,small=chain_risk_usage.small+excluded.small,updated_at=excluded.updated_at
      WHERE chain_risk_usage.requests<? RETURNING requests`).get(day, small ? 1 : 0, now, budget);
    const used = row ? Number(row.requests) : Number((await db.prepare('SELECT requests FROM chain_risk_usage WHERE day=?').get(day))?.requests ?? budget);
    const level = used >= budget ? 100 : used >= Math.ceil(budget * RISK_BUDGET_WARN_PERCENT / 100) ? 90 : 0;
    if (level === 100) this.riskSpentDay = day;
    if (level && !this.riskNotified.has(day + '|' + level)) {
      this.riskNotified.add(day + '|' + level);
      this.notify({ network: '', code: level === 100 ? 'risk-budget-100' : 'risk-budget-90', params: { used, budget } }, level === 100
        ? `Chain gateway reached the daily MistTrack budget of the deposit check (${budget}); deposits are not scored until 00:00 UTC and go to the owner after an hour`
        : `Chain gateway used ${used} of ${budget} daily MistTrack requests of the deposit check`, false);
    }
    if (!row) return 'budget';
    await db.prepare(`INSERT INTO chain_risk_players(day,account_id,requests) VALUES (?,?,1) ON CONFLICT (day,account_id) DO UPDATE
      SET requests=chain_risk_players.requests+1`).run(day, accountId);
    return null;
  }

  /** The player's transfers below the smallest deposit, checked and pooled or still waiting for the check. */
  private async smallUnits(accountId: string, least: bigint) {
    const row = await this.wallet.db.prepare(`SELECT (SELECT coalesce(sum(units),0) FROM chain_deposits WHERE account_id=? AND state='below_minimum')
      +(SELECT coalesce(sum(units),0) FROM chain_deposit_checks WHERE account_id=? AND state='checking' AND units<?) AS units`).get(accountId, accountId, String(least));
    return BigInt(String(row!.units));
  }

  /** A small transfer waits: 'small' until the player sends more (wakeSmall), 'share' until the requests of a new day. */
  private async waitSmall(row: DatabaseRow, waits: 'small' | 'share', until: number) {
    await this.wallet.db.prepare("UPDATE chain_deposit_checks SET waits=?,error=NULL,next_try_at=?,updated_at=? WHERE id=? AND state='checking'")
      .run(waits, until, this.now(), row.id);
  }

  /** Small transfers that reach the smallest deposit together, by a new one or because the owner lowered it, are checked from now on. */
  private async wakeSmall(least: bigint, accountId?: string) {
    const now = this.now(), one = accountId === undefined ? '' : ' AND account_id=?', id = accountId === undefined ? [] : [accountId];
    await this.wallet.db.prepare(`UPDATE chain_deposit_checks SET waits=NULL,asked_from=?,next_try_at=?,updated_at=? WHERE state='checking' AND waits='small'${one}
      AND account_id IN (SELECT account_id FROM (SELECT account_id,units FROM chain_deposit_checks WHERE state='checking' AND (waits='small' OR units<?)${one}
        UNION ALL SELECT account_id,units FROM chain_deposits WHERE state='below_minimum'${one}) q GROUP BY account_id HAVING sum(units)>=?)`)
      .run(now, now, now, ...id, String(least), ...id, ...id, String(least));
  }

  /** A deposit being checked waits for the owner from now on; the owner hears of it once. */
  private async hold(network: string, row: DatabaseRow, cause: ChainDepositCheckCause, answer: (RiskAnswer & { at: number }) | null,
    error: string | null, attempts = 0) {
    const id = String(row.id), now = this.now();
    const changed = await this.wallet.db.prepare(`UPDATE chain_deposit_checks SET state='review',cause=?,score=coalesce(?,score),level=coalesce(?,level),
      scored_at=coalesce(?,scored_at),error=?,attempts=attempts+?,held_at=?,updated_at=? WHERE id=? AND state='checking'`)
      .run(cause, answer?.score ?? null, answer?.level ?? null, answer?.at ?? null, error, attempts, now, now, id);
    if (!changed.changes) return;
    // No URL, key or provider text: the cause, the score and a fixed error code at most.
    this.notify({ network, code: 'deposit-held', subject: id, params: { deposit: id, units: String(row.units), token: String(row.token), cause,
      ...(answer ? { score: answer.score, level: answer.level } : {}), ...(error ? { error } : {}) } },
    `Chain deposit ${id} on ${network} waits for the owner: ${cause === 'score' ? 'risk score ' + answer?.score : cause}`, true);
  }

  /**
   * A held deposit goes the normal way: credited, pooled under the minimum, or a ledger review, exactly as one that was never held.
   * One release per deposit at a time in this process; store() takes the row out of the check in the same transaction.
   */
  private release(network: ChainNetwork, row: DatabaseRow): Promise<void> {
    const id = String(row.id), running = this.releasing.get(id);
    if (running) return running;
    const run = (async () => {
      const log = loadLog(String(row.log_json)), c = await this.candidate(network, log);
      if (!c || c.depositKey !== id) throw new Error('held transfer no longer matches the configuration');
      c.foundAt = Number(row.found_at);
      await this.settle(network, log, c);
    })().finally(() => this.releasing.delete(id));
    this.releasing.set(id, run);
    return run;
  }

  /**
   * The owner's decision on a deposit the risk check holds: { commandId, depositId, playerId, reason }. credit sends it the normal way,
   * exactly as a deposit below the threshold: credited, or pooled while the player's small transfers are under the minimum. freeze is
   * final: the deposit is never credited and its address is never swept for that token. Idempotent per command: the same command answers
   * replayed, and a credit not finished before (a failure or a restart) is finished.
   */
  async decideDeposit(actorId: string, action: 'credit' | 'freeze', value: unknown) {
    await this.ready;
    const v = value as Record<string, unknown>, invalid = () => fail(400, 'Некорректный запрос владельца.');
    if (!gameAccountId(actorId) || !v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'commandId,depositId,playerId,reason'
      || !gameAccountId(v.commandId) || !gameAccountId(v.playerId) || typeof v.depositId !== 'string' || !CHAIN_DEPOSIT_KEY.test(v.depositId)) invalid();
    const reason = typeof v.reason === 'string' ? v.reason.trim() : '';
    if (reason.length < 5 || reason.length > 500 || /[\x00-\x1f\x7f]/.test(reason)) invalid();
    const id = v.depositId as string, commandId = v.commandId as string, db = this.wallet.db;
    const missing = () => fail(404, 'Пополнение не найдено. Обнови список.');
    const before = await db.prepare('SELECT * FROM chain_deposit_checks WHERE id=?').get(id);
    if (!before || before.account_id !== v.playerId) missing();
    const network = this.config.networks.find(n => n.id === before!.network);
    const halted = async () => !!network && (await db.prepare('SELECT halted_reason FROM chain_networks WHERE network=?').get(network.id))?.halted_reason != null;
    // A new credit needs what crediting needs: the network running, its token and the player's address in the settings.
    if (action === 'credit' && before!.decision_id !== commandId) {
      if (!network) fail(409, 'Сети этого пополнения нет в настройках. Зачислить его можно, когда сеть вернётся в настройки.');
      if (await halted()) fail(409, 'Сеть остановлена. Зачислить пополнение можно после её возобновления.');
      const c = await this.candidate(network!, loadLog(String(before!.log_json)));
      if (!c || c.depositKey !== id) fail(409, 'Монеты или адреса этого перевода больше нет в настройках сети. Зачислить его можно, когда настройки вернутся.');
      if (await db.prepare("SELECT 1 FROM chain_deposit_finality WHERE id=? AND state IN ('rolled_back','resolved')").get(id)) {
        fail(409, 'Перевод этого пополнения пропал из сети после отката блока. Зачислить его нельзя, его можно только заморозить.');
      }
    }
    const replayed = await db.transaction(async () => {
      const row = await db.prepare('SELECT * FROM chain_deposit_checks WHERE id=? FOR UPDATE').get(id);
      if (!row || row.account_id !== v.playerId) missing();
      if (row!.decision_id === commandId) {
        if (row!.decision !== action || row!.decided_by !== actorId || row!.decision_reason !== reason) fail(409, 'Номер действия уже использован с другими параметрами.');
        return true;
      }
      if (row!.state === 'checking') fail(409, 'Пополнение ещё проверяется. Обнови список.');
      if (row!.state !== 'review' || row!.decision !== null) fail(409, 'Решение по этому пополнению уже принято. Обнови список.');
      const now = this.now();
      await db.prepare(`UPDATE chain_deposit_checks SET decision=?,decision_id=?,decided_by=?,decided_at=?,decision_reason=?,state=?,updated_at=? WHERE id=?`)
        .run(action, commandId, actorId, now, reason, action === 'freeze' ? 'frozen' : 'review', now, id);
      // The player gets a new deposit address with the freeze, in this transaction: a replayed command returned above, so it rotates once.
      if (action === 'freeze') await this.retireAddress(row!, now);
      return false;
    }, { lockKey: 'crypto-ledger' });
    // A credit decided but not finished goes the normal way now; while its network is halted or removed the worker finishes it later.
    let row = (await db.prepare('SELECT * FROM chain_deposit_checks WHERE id=?').get(id))!;
    if (action === 'credit' && row.state === 'review' && network && !await halted()) {
      await this.release(network, row);
      row = (await db.prepare('SELECT * FROM chain_deposit_checks WHERE id=?').get(id))!;
    }
    const deposit = await db.prepare('SELECT state FROM chain_deposits WHERE id=?').get(id);
    return { id, decision: action, state: String(row.state) as 'review' | 'frozen' | 'released',
      deposit: deposit ? String(deposit.state) as DepositState : null, replayed };
  }

  /**
   * A freeze retires the player's current address when the frozen deposit went to it (owner decision of 16.12: the player gets a new
   * deposit address), on every network that shows the same address (the same factory), so a retired address is never current anywhere.
   * Called in the decision's transaction, under the account's row lock that ensureAddress takes too. A deposit on an address retired before
   * changes nothing, so freezing several deposits of one address rotates it once. Every network it retired gets one next version, after the
   * highest version of the account on any network, so the player keeps one shared address: written now on networks that are configured
   * and whose factory still derives the retired address; otherwise ensureAddress writes it when the player next opens the cashier. The old
   * address keeps working: transfers to it are found, checked and credited, and the frozen deposit keeps it out of sweeps for its token.
   */
  private async retireAddress(check: DatabaseRow, now: number) {
    const db = this.wallet.db, accountId = String(check.account_id), address = String(check.address);
    await db.prepare('SELECT id FROM accounts WHERE id=? FOR UPDATE').get(accountId);
    const retired = await db.prepare(`UPDATE chain_addresses SET retired_at=?,retired_by=? WHERE account_id=? AND address=? AND retired_at IS NULL
      RETURNING network,version`).all(now, check.id, accountId, address);
    if (!retired.length) return;
    const version = Number((await db.prepare('SELECT max(version) AS top FROM chain_addresses WHERE account_id=?').get(accountId))?.top) + 1;
    for (const row of retired) {
      const network = this.config.networks.find(n => n.id === row.network);
      if (!network || depositAddressOn(network, accountId, Number(row.version)) !== address) continue;
      await db.prepare('INSERT INTO chain_addresses(network,account_id,address,version,created_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(network.id, accountId, depositAddressOn(network, accountId, version), version, now);
    }
  }

  private async pollNetwork(network: ChainNetwork) {
    // A provider that failed the chain id or block height request is left alone for a minute, not asked every step.
    if (this.now() < (this.retryAt.get(network.id) ?? 0)) return;
    const state = await this.networkState(network), now = this.now(), db = this.wallet.db;
    if (state.halted_reason !== null) return;
    let due = await db.prepare(`SELECT * FROM chain_watches WHERE network=? AND state='active' AND next_check_at<=?
      ORDER BY next_check_at LIMIT 100`).all(network.id, now);
    // Over the daily budget player searches make one round per LIMITED_ROUND_MS; a round takes the 100 longest-waiting searches,
    // so all players take turns. Cursors stay, so a skipped round loses nothing.
    const limited = this.limited(network, now);
    if (limited && due.length && now - (this.searchRounds.get(network.id) ?? -Infinity) < LIMITED_ROUND_MS) due = [];
    const safetyDue = Number(state.safety_next_at) <= now;
    const queued = await db.prepare('SELECT 1 FROM chain_pending WHERE network=? AND next_try_at<=? LIMIT 1').get(network.id, now);
    const skipped = await db.prepare("SELECT 1 FROM chain_skipped WHERE network=? AND state='open' AND next_try_at<=? LIMIT 1").get(network.id, now);
    // Deposits credited at the safe block whose finality check is due; also on a network switched back to finalized since, so none stays
    // provisional for good.
    const unsure = await db.prepare("SELECT 1 FROM chain_deposit_finality WHERE network=? AND state='provisional' AND next_try_at<=? LIMIT 1")
      .get(network.id, now);
    if (!due.length && !safetyDue && !queued && !skipped && !unsure) return;
    // Set before any request, so a failing provider also waits for the next round.
    if (limited && due.length) this.searchRounds.set(network.id, now);

    const raw = this.readers(network), readers = this.metered(network, raw, 'search');
    const lower = (a: bigint, b: bigint) => a < b ? a : b;
    // tip: the last block player searches read; final: the last final block of both providers (the daily pass and the finality check),
    // null when it was not read this round: those two then wait, a missing head is never taken for any block.
    let tip = 0n, final: bigint | null = null, finalError: unknown = null;
    try {
      if (!this.verifiedChains.has(network.id)) {
        const [a, b] = await Promise.all([readers.primary.chainId(), readers.secondary.chainId()]);
        if (a !== network.chainId || b !== network.chainId) await this.halt(network, HALT_CHAIN_ID);
        this.verifiedChains.add(network.id);
      }
      if (network.creditAt !== 'safe') {
        // Both providers must already consider the range final. Confirmations and set-aside blocks do not need the height.
        if (due.length || safetyDue || unsure) {
          const [p, s] = await Promise.all([readers.primary.finalized(), readers.secondary.finalized()]);
          tip = final = lower(p.number, s.number);
        }
      } else {
        // Searches read up to the safe block of both providers; the daily pass and the finality check only up to the final one. The final
        // head is asked side by side but apart: its failure skips only the daily pass and the finality check of this round (paced by
        // finalRetryAt), never a search.
        const heads = (safetyDue || unsure) && now >= (this.finalRetryAt.get(network.id) ?? 0)
          ? Promise.all([readers.primary.finalized(), readers.secondary.finalized()]).then(([p, s]) => lower(p.number, s.number), (error: unknown) => {
            finalError = error;
            return null;
          }) : null;
        try {
          if (due.length) {
            const [p, s] = await Promise.all([readers.primary.safe(), readers.secondary.safe()]);
            tip = lower(p.number, s.number);
          }
        } finally { final = await heads; }
        if (finalError !== null) this.finalRetryAt.set(network.id, now + RETRY_MS);
      }
    } catch (error) {
      if (!(error instanceof ChainHalt)) this.retryAt.set(network.id, now + RETRY_MS);
      throw error;
    }
    // The last final head both providers gave: a network that credits at the final block makes a transfer above it provisional (provisional).
    if (final !== null) await db.prepare('UPDATE chain_networks SET final_block=GREATEST(final_block,?) WHERE network=?').run(String(final), network.id);
    if (finalError !== null) {
      const message = finalError instanceof Error ? finalError.message : 'internal error';
      if (safetyDue) {
        this.notify({ network: network.id, code: 'safety', params: { detail: detail(finalError) } },
          'Chain gateway safety pass failed on ' + network.id + ': ' + message, true);
      }
      if (unsure) {
        this.notify({ network: network.id, code: 'deposit-finality', params: { detail: detail(finalError) } },
          'Chain gateway finality check failed on ' + network.id + ': ' + message, true);
      }
    }

    // Player searches first, but shares stay for the daily pass and for set-aside blocks while they are due.
    // Over the budget a search round takes at most LIMITED_QUERIES; what it leaves goes to the daily pass.
    const keepSafety = safetyDue ? SAFETY_SHARE : 0, keepSkipped = skipped ? SKIPPED_SHARE : 0;
    const shared = QUERIES_PER_STEP - keepSafety - keepSkipped;
    const searchCap = limited ? Math.min(LIMITED_QUERIES, shared) : shared;
    const searchBudget = { left: searchCap };
    if (due.length) {
      try { await this.pollWatches(network, readers, due, tip, now, searchBudget); } catch (error) {
        if (error instanceof ChainHalt) throw error;
        // The provider is failing: back off instead of hammering it every step.
        await db.prepare(`UPDATE chain_watches SET next_check_at=? WHERE network=? AND state='active' AND next_check_at<=?`)
          .run(now + RETRY_MS, network.id, now);
        this.notify({ network: network.id, code: 'search', params: { detail: detail(error) } },
          'Chain gateway search failed on ' + network.id + ': ' + (error as Error).message, true);
      }
    }
    const safetyBudget = { left: Math.max(shared - (searchCap - searchBudget.left), 0) + keepSafety };
    if (safetyDue && final !== null) {
      try { await this.pollSafety(network, this.metered(network, raw, 'safety'), state, final, now, safetyBudget); } catch (error) {
        if (error instanceof ChainHalt) throw error;
        await db.prepare('UPDATE chain_networks SET safety_next_at=?,updated_at=? WHERE network=?').run(now + RETRY_MS, now, network.id);
        this.notify({ network: network.id, code: 'safety', params: { detail: detail(error) } },
          'Chain gateway safety pass failed on ' + network.id + ': ' + (error as Error).message, true);
      }
    }
    const skippedBudget = { left: Math.max(safetyBudget.left, 0) + keepSkipped };
    if (skipped && skippedBudget.left > 0) {
      try { await this.retrySkipped(network, this.metered(network, raw, 'retry'), now, skippedBudget); } catch (error) {
        if (error instanceof ChainHalt) throw error;
        this.notify({ network: network.id, code: 'skipped-retry', params: { detail: detail(error) } },
          'Chain gateway could not retry set-aside blocks on ' + network.id + ': ' + (error as Error).message, true);
      }
    }
    await this.confirmPending(network, readers, now);
    if (unsure && final !== null) {
      try { await this.checkFinality(network, readers, final, now); } catch (error) {
        if (error instanceof ChainHalt) throw error;
        this.notify({ network: network.id, code: 'deposit-finality', params: { detail: detail(error) } },
          'Chain gateway finality check failed on ' + network.id + ': ' + (error as Error).message, true);
      }
    }
  }

  private width(network: ChainNetwork, role: Role) {
    return this.widths.get(network.id + ':' + role) ?? BigInt(network.maxBlockRange);
  }

  /**
   * Reads transfers to the addresses from block `low` on, as wide as the provider accepts, and queues them for confirmation.
   * Returns the last block fully read, or null when the budget is spent first.
   */
  private async fetchFrom(network: ChainNetwork, role: Role, reader: ChainReader, low: bigint, tip: bigint, addresses: string[], budget: Budget) {
    const key = network.id + ':' + role, max = BigInt(network.maxBlockRange);
    let width = this.width(network, role);
    while (budget.left > 0) {
      const high = low + width - 1n < tip ? low + width - 1n : tip;
      budget.left--;
      try {
        await this.read(network, role, reader, low, high, addresses);
        this.widths.set(key, width * 2n < max ? width * 2n : max);
        this.stuck.delete(key);
        return high;
      } catch (error) {
        if (!isLimit(error)) {
          // Retried after a pause; a range that keeps timing out gets narrower with every retry.
          this.widths.set(key, width > 1n ? width / 2n : 1n);
          // One block that keeps failing while the provider answers others is split like a block that is too large,
          // so a flood that makes the provider time out cannot hold the cursor forever.
          const stuck = high === low ? this.stuck.get(key) : undefined;
          const count = stuck && stuck.block === low ? stuck.count + 1 : 1;
          if (high === low) this.stuck.set(key, { block: low, count });
          if (high !== low || count < STUCK_RETRIES || !(error instanceof ChainRpcError)) throw error;
          // A timeout or refusal of a group counts as its volume; malformed answers and database errors still stop the step.
          await this.splitWhenHealthy(network, role, reader, low, addresses, budget, e => e instanceof ChainRpcError && e.kind !== 'invalid');
          this.stuck.delete(key);
          return low;
        }
        if (high > low) { width = (high - low + 1n) / 2n; this.widths.set(key, width); continue; }
        await this.splitWhenHealthy(network, role, reader, low, addresses, budget, isLimit);
        return low;
      }
    }
    return null;
  }

  /**
   * A single block is still refused. Only when the provider answers a small request for the same block is it really
   * our addresses' volume; otherwise it is provider trouble and the step backs off without setting anything aside.
   * A started split may go a little over the step budget so it can finish.
   */
  private async splitWhenHealthy(network: ChainNetwork, role: Role, reader: ChainReader, block: bigint, addresses: string[], budget: Budget,
    refused: (error: unknown) => boolean) {
    const split = { left: Math.max(budget.left, 0) + SPLIT_EXTRA - 1 };
    try {
      await this.read(network, role, reader, block, block, [PROBE_ADDRESS]);
    } catch (error) {
      if (error instanceof ChainHalt) throw error;
      throw new ChainRpcError('provider refuses even a small request', 'transport');
    }
    await this.splitBlock(network, role, reader, block, addresses, split, refused);
    budget.left = split.left - SPLIT_EXTRA;
  }

  private async read(network: ChainNetwork, role: Role, reader: ChainReader, low: bigint, high: bigint, addresses: string[]) {
    const logs = await reader.transfers({ fromBlock: low, toBlock: high, contracts: network.tokens.map(t => t.contract), recipients: addresses });
    await this.enqueue(network, role, logs, low, high);
  }

  /**
   * One block, address group halves; an address whose transfers alone exceed the provider limit is set aside and retried.
   * Groups left when the budget is spent are set aside too, so the step stays bounded and the block is never skipped silently.
   */
  private async splitBlock(network: ChainNetwork, role: Role, reader: ChainReader, block: bigint, addresses: string[], budget: Budget,
    refused: (error: unknown) => boolean) {
    if (addresses.length === 1 || budget.left <= 0) {
      for (const address of addresses) await this.setAside(network, role, block, address);
      return;
    }
    const half = Math.ceil(addresses.length / 2);
    for (const group of [addresses.slice(0, half), addresses.slice(half)]) {
      if (budget.left <= 0) { await this.splitBlock(network, role, reader, block, group, budget, refused); continue; }
      budget.left--;
      try { await this.read(network, role, reader, block, block, group); } catch (error) {
        if (error instanceof ChainHalt || !refused(error)) throw error;
        await this.splitBlock(network, role, reader, block, group, budget, refused);
      }
    }
  }

  private async setAside(network: ChainNetwork, role: Role, block: bigint, address: string) {
    const now = this.now();
    // A block read once on retry and refused again is opened again.
    await this.wallet.db.prepare(`INSERT INTO chain_skipped(network,reader,block_number,address,attempts,next_try_at,state,created_at)
      VALUES (?,?,?,?,0,?,'open',?) ON CONFLICT (network,reader,block_number,address)
      DO UPDATE SET state='open',attempts=0,next_try_at=excluded.next_try_at WHERE chain_skipped.state='resolved'`)
      .run(network.id, role, String(block), address, now + HOUR, now);
    this.notify({ network: network.id, code: 'set-aside', params: { block: String(block), address } },
      `Chain gateway set aside block ${block} for ${address} on ${network.id}: too many transfers for one request; retried hourly`, true);
  }

  /** Set-aside blocks are retried with a growing pause; a provider limit that persists needs the owner. */
  private async retrySkipped(network: ChainNetwork, readers: ChainReaders, now: number, budget: Budget) {
    const rows = await this.wallet.db.prepare(`SELECT * FROM chain_skipped WHERE network=? AND state='open' AND next_try_at<=?
      ORDER BY next_try_at,id LIMIT 100`).all(network.id, now);
    for (const row of rows) {
      if (budget.left <= 0) return;
      budget.left--;
      const role = String(row.reader) as Role, block = BigInt(String(row.block_number));
      try {
        await this.read(network, role, readers[role], block, block, [String(row.address)]);
        await this.wallet.db.prepare("UPDATE chain_skipped SET state='resolved' WHERE id=?").run(row.id);
      } catch (error) {
        if (error instanceof ChainHalt) throw error;
        const attempts = Number(row.attempts) + 1;
        const wait = isLimit(error) ? Math.min(HOUR * 2 ** Math.min(attempts, 5), DAY) : RETRY_MS;
        await this.wallet.db.prepare('UPDATE chain_skipped SET attempts=?,next_try_at=? WHERE id=?').run(attempts, now + wait, row.id);
        if (attempts >= SKIPPED_ALERT_ATTEMPTS) {
          this.notify({ network: network.id, code: 'set-aside-stuck', subject: String(row.id),
            params: { block: String(row.block_number), address: String(row.address), attempts } },
            `Chain gateway still cannot read set-aside block ${row.block_number} for ${row.address} on ${network.id} `
            + `after ${attempts} attempts; transfers there need the owner`, true);
        }
        if (!isLimit(error)) return;
      }
    }
  }

  /** Searches due watches from their own start, saving each watch cursor after every completed block range. */
  private async pollWatches(network: ChainNetwork, readers: ChainReaders, due: DatabaseRow[], tip: bigint, now: number, budget: Budget) {
    const lookback = BigInt(Math.ceil(network.lookbackSeconds / network.blockSeconds));
    // The first search starts an hour before the press itself (or the press of the search it replaced), however late the first step runs.
    const startOf = (w: DatabaseRow) => {
      if (w.cursor_block !== null) return BigInt(String(w.cursor_block)) + 1n;
      const since = BigInt(Math.max(0, Math.floor((now - Number(w.search_from ?? w.created_at)) / 1000 / network.blockSeconds)));
      const first = tip - lookback - since;
      return first < 0n ? 0n : first;
    };
    // A search covers every address of the player on the network, not only the one shown when the button was pressed: a transfer to an
    // address retired after a freeze is still found, checked and credited.
    const owned = new Map<string, string[]>();
    const accounts = [...new Set(due.map(w => String(w.account_id)))];
    for (const row of await this.wallet.db.prepare('SELECT account_id,address FROM chain_addresses WHERE network=? AND account_id=ANY(?) ORDER BY account_id,version')
      .all(network.id, accounts)) owned.set(String(row.account_id), [...owned.get(String(row.account_id)) ?? [], String(row.address)]);
    const watches = due.map(w => ({ row: w, next: startOf(w), addresses: [...new Set([String(w.address), ...owned.get(String(w.account_id)) ?? []])] }));
    while (budget.left > 0) {
      const open = watches.filter(w => w.next <= tip);
      if (!open.length) break;
      const low = open.map(w => w.next).reduce((a, b) => a < b ? a : b);
      const reach = low + this.width(network, 'primary') - 1n;
      const covered = open.filter(w => w.next <= reach);
      const done = await this.fetchFrom(network, 'primary', readers.primary, low, tip, [...new Set(covered.flatMap(w => w.addresses))], budget);
      if (done === null) break;
      const advanced = covered.filter(w => w.next <= done);
      for (const w of advanced) w.next = done + 1n;
      await this.wallet.db.prepare(`UPDATE chain_watches SET cursor_block=? WHERE id IN (${advanced.map(() => '?').join(',')})`)
        .run(String(done), ...advanced.map(w => w.row.id));
    }
    for (const w of watches) {
      if (w.next <= tip) continue; // budget spent: still due, continues on the next step
      // A press made during this step changed next_check_at; keep it.
      await this.wallet.db.prepare(`UPDATE chain_watches SET next_check_at=CASE WHEN next_check_at=? THEN ? ELSE next_check_at END,
        state=CASE WHEN expires_at<=? THEN 'done' ELSE state END WHERE id=? AND state='active'`)
        .run(w.row.next_check_at, nextCheck(Number(w.row.created_at), now), now, w.row.id);
    }
  }

  /**
   * Daily pass over every known address on the secondary provider, so a transfer the primary provider missed is still found.
   * Resumable: one group of addresses at a time, block range by block range, with the position saved after each range.
   */
  private async pollSafety(network: ChainNetwork, readers: ChainReaders, state: DatabaseRow, tip: bigint, now: number, budget: Budget) {
    const db = this.wallet.db;
    let pass = state;
    if (pass.pass_to === null) {
      const daily = BigInt(Math.ceil(SAFETY_MS / 1000 / network.blockSeconds));
      let from = state.safety_cursor === null ? tip - daily : BigInt(String(state.safety_cursor)) + 1n;
      if (from < 0n) from = 0n;
      await db.prepare(`UPDATE chain_networks SET pass_from=?,pass_to=?,pass_address='',pass_block=?,pass_started_at=?,updated_at=? WHERE network=?`)
        .run(String(from), String(tip), String(from), now, now, network.id);
      pass = { ...state, pass_from: String(from), pass_to: String(tip), pass_address: '', pass_block: String(from), pass_started_at: now };
    }
    const from = BigInt(String(pass.pass_from)), to = BigInt(String(pass.pass_to)), started = Number(pass.pass_started_at);
    let address = String(pass.pass_address), block = BigInt(String(pass.pass_block));
    const save = () => db.prepare('UPDATE chain_networks SET pass_address=?,pass_block=?,updated_at=? WHERE network=?')
      .run(address, String(block), now, network.id);
    while (from <= to) {
      // Addresses created after the pass started are not in it; their transfers are newer than its last block.
      const group = (await db.prepare(`SELECT address FROM chain_addresses WHERE network=? AND address>? AND created_at<=?
        ORDER BY address LIMIT ${RECIPIENTS_PER_QUERY}`).all(network.id, address, started)).map(r => String(r.address));
      if (!group.length) break;
      if (block > to) { address = group[group.length - 1]; block = from; await save(); continue; }
      if (budget.left <= 0) return;
      const done = await this.fetchFrom(network, 'secondary', readers.secondary, block, to, group, budget);
      if (done === null) return;
      block = done + 1n;
      await save();
    }
    await db.prepare(`UPDATE chain_networks SET safety_cursor=?,safety_next_at=?,pass_from=NULL,pass_to=NULL,pass_address=NULL,pass_block=NULL,
      pass_started_at=NULL,updated_at=? WHERE network=?`).run(String(to), now + SAFETY_MS, now, network.id);
  }

  /** Our transfer, from a log a provider returned; null for foreign tokens, malformed logs, dust and unknown recipients. */
  private async candidate(network: ChainNetwork, log: ChainLog): Promise<Candidate | null> {
    const token = network.tokens.find(t => t.contract === log.address);
    if (!token || log.topics.length !== 3 || log.topics[0] !== TRANSFER_TOPIC || !/^0x0{24}[0-9a-f]{40}$/.test(log.topics[2])
      || !/^0x[0-9a-f]{64}$/.test(log.data)) return null;
    const recipient = '0x' + log.topics[2].slice(26), raw = BigInt(log.data), units = ledgerUnits(raw, token.decimals);
    if (units < DUST_UNITS) return null;
    const owner = await this.wallet.db.prepare('SELECT account_id FROM chain_addresses WHERE network=? AND address=?').get(network.id, recipient);
    if (!owner) return null;
    return { token, recipient, raw, units, accountId: String(owner.account_id), depositKey: `${network.id}:${log.transactionHash}:${log.logIndex}` };
  }

  /** Found transfers wait in a queue for the other provider's confirmation, so one slow confirmation never holds up a search. */
  private async enqueue(network: ChainNetwork, found: Role, logs: ChainLog[], low: bigint, high: bigint) {
    for (const log of logs) {
      if (log.removed || log.blockNumber < low || log.blockNumber > high) await this.halt(network, HALT_LOG_RANGE);
    }
    const db = this.wallet.db, now = this.now();
    for (const log of logs) {
      const c = await this.candidate(network, log);
      if (!c || await this.known(c.depositKey)) continue;
      await db.prepare(`INSERT INTO chain_pending(id,network,account_id,log_json,confirm_with,attempts,next_try_at,created_at)
        VALUES (?,?,?,?,?,0,?,?) ON CONFLICT DO NOTHING`)
        .run(c.depositKey, network.id, c.accountId, storedLog(log), found === 'primary' ? 'secondary' : 'primary', now, now);
    }
  }

  /**
   * A transfer already recorded, or held by the risk check: found again, it is not queued or confirmed again. A deposit credited at the
   * safe block whose transaction moved to another block is known by its current place too (chain_deposit_finality), so the transfer found
   * there is never recorded a second time.
   */
  private async known(depositKey: string) {
    const [network, tx, index] = depositKey.split(':');
    return !!await this.wallet.db.prepare(`SELECT 1 FROM chain_deposits WHERE id=? UNION ALL SELECT 1 FROM chain_deposit_checks WHERE id=?
      UNION ALL SELECT 1 FROM chain_deposit_finality WHERE network=? AND tx_hash=? AND log_index=? LIMIT 1`)
      .get(depositKey, depositKey, network, tx, Number(index));
  }

  /** Confirms queued transfers, taking players in turns so one player's flood of transfers cannot delay the others. */
  private async confirmPending(network: ChainNetwork, readers: ChainReaders, now: number) {
    const rows = await this.wallet.db.prepare(`SELECT * FROM (SELECT p.*,row_number() OVER (PARTITION BY account_id ORDER BY next_try_at,id) AS turn
      FROM chain_pending p WHERE network=? AND next_try_at<=?) q ORDER BY turn,next_try_at,id LIMIT ${RECEIPTS_PER_STEP}`).all(network.id, now);
    // After a provider fails to answer once, the rest of its confirmations wait for the next step instead of each waiting for a timeout.
    const failing = new Set<string>(), waiting: unknown[] = [];
    for (const row of rows) {
      if (failing.has(String(row.confirm_with))) { waiting.push(row.id); continue; }
      try { if (!await this.confirmOne(network, readers, row, now)) failing.add(String(row.confirm_with)); } catch (error) {
        if (error instanceof ChainHalt) throw error;
        await this.postpone(row, now);
        this.notify({ network: network.id, code: 'confirm', params: { deposit: String(row.id), detail: detail(error) } },
          `Chain gateway could not finish transfer ${row.id}: ${(error as Error).message}`, true);
      }
    }
    // Moved back without counting an attempt, so the next step reaches the rows behind them.
    if (waiting.length) {
      await this.wallet.db.prepare(`UPDATE chain_pending SET next_try_at=? WHERE id IN (${waiting.map(() => '?').join(',')})`).run(now + RETRY_MS, ...waiting);
    }
  }

  private async postpone(row: DatabaseRow, now: number) {
    const attempts = Number(row.attempts) + 1;
    await this.wallet.db.prepare('UPDATE chain_pending SET attempts=?,next_try_at=? WHERE id=?')
      .run(attempts, now + Math.min(RETRY_MS * 2 ** Math.min(attempts - 1, 10), HOUR), row.id);
    return attempts;
  }

  /** False when the confirming provider did not answer. */
  private async confirmOne(network: ChainNetwork, readers: ChainReaders, row: DatabaseRow, now: number): Promise<boolean> {
    const db = this.wallet.db, depositKey = String(row.id);
    if (await this.known(depositKey)) {
      await db.prepare('DELETE FROM chain_pending WHERE id=?').run(depositKey);
      return true;
    }
    const log = loadLog(String(row.log_json)), c = await this.candidate(network, log);
    if (!c || c.depositKey !== depositKey) throw new Error('queued transfer no longer matches the configuration');
    c.foundAt = Number(row.created_at);
    // No receipt or no answer is a provider hiccup, retried with a growing pause; a receipt that disagrees halts the network.
    let receipt: ChainReceipt | null = null, answered = true;
    try { receipt = await readers[row.confirm_with === 'primary' ? 'primary' : 'secondary'].receipt(log.transactionHash, log.logIndex); } catch (error) {
      if (!(error instanceof ChainRpcError)) throw error;
      answered = false;
    }
    if (!receipt) {
      await this.slow(network, row, now);
      return answered;
    }
    const same = receipt.log;
    if (!receipt.status || receipt.blockHash !== log.blockHash || receipt.blockNumber !== log.blockNumber || !same
      || same.address !== log.address || same.data !== log.data || same.topics.join() !== log.topics.join()) {
      // Searches of a network that credits at the safe block read blocks that are not final: the transaction may have moved to another
      // block since it was found. The same block with other contents still halts the network.
      if (network.creditAt === 'safe' && receipt.blockHash !== log.blockHash) return this.movePending(network, readers, row, log, now);
      if (await this.settled(network, readers, row, log, receipt)) return true;
      await this.halt(network, HALT_RECEIPT + depositKey);
    }
    // A transfer recorded earlier in another block (a reorganisation moved its transaction) is not a new deposit: the finality check
    // moves the recorded one to this block.
    const copy = await this.movedCopy(network, readers, row, log, c);
    if (copy === 'later') { await this.postpone(row, now); return true; }
    if (copy) {
      await db.prepare('DELETE FROM chain_pending WHERE id=?').run(depositKey);
      return true;
    }
    // Money of the casino and amounts the ledger cannot take keep their review. Every other transfer, a small one too, has its sender
    // scored first, unless the network's settings skip the check (test chain ids only).
    if (!this.reviewCause(network, log, c) && this.riskPolicy(network)?.mode !== 'testnet-skip') {
      await this.startCheck(network, log, c);
      return true;
    }
    await this.settle(network, log, c);
    return true;
  }

  /**
   * The queued transfer halted the network before and the owner let it go on. The false side may be the provider that found it, and its
   * words would halt the network at every resume. The finding provider is asked again: once it tells of this place in the transaction what
   * the confirming one does, their common answer takes the place in the queue (or nothing does, when neither shows a transfer to a player
   * there: the owner is told), and the finding provider confirms it as any other transfer. While the finding provider has no receipt now,
   * the transfer waits as one without a receipt. False: they still disagree, or the owner has not looked yet.
   */
  private async settled(network: ChainNetwork, readers: ChainReaders, row: DatabaseRow, log: ChainLog, receipt: ChainReceipt): Promise<boolean> {
    const db = this.wallet.db, depositKey = String(row.id), confirming: Role = row.confirm_with === 'primary' ? 'primary' : 'secondary';
    const finding: Role = confirming === 'primary' ? 'secondary' : 'primary';
    if (!await db.prepare('SELECT 1 FROM chain_resumes WHERE network=? AND halted_reason=? LIMIT 1').get(network.id, (HALT_RECEIPT + depositKey).slice(0, 200))) return false;
    const told = (r: ChainReceipt | null) => r && JSON.stringify([r.status, r.blockHash, String(r.blockNumber), r.log && [r.log.address, r.log.topics, r.log.data]]);
    const again = await readers[finding].receipt(log.transactionHash, log.logIndex);
    if (!again) { await this.slow(network, row, this.now()); return true; }
    if (told(again) !== told(receipt)) return false;
    // A provider that numbers the logs otherwise shows the player's transfer at another place of the same transaction.
    const others = receipt.status ? await readers[confirming].transferReceipt(log.transactionHash, log.address, '0x' + log.topics[2].slice(26)) : null;
    if (receipt.status && !others) throw new ChainRpcError('The confirming provider lost the receipt it gave');
    const logs = new Map((receipt.status ? [...receipt.log ? [receipt.log] : [], ...others?.logs ?? []] : []).map(l => [l.logIndex, l]));
    let kept = 0;
    await db.transaction(async () => {
      kept = 0;
      await db.prepare('DELETE FROM chain_pending WHERE id=?').run(depositKey);
      for (const next of logs.values()) {
        const c = await this.candidate(network, next);
        if (!c) continue;
        kept++;
        if (await this.known(c.depositKey)) continue;
        await db.prepare(`INSERT INTO chain_pending(id,network,account_id,log_json,confirm_with,attempts,next_try_at,created_at)
          VALUES (?,?,?,?,?,0,?,?) ON CONFLICT DO NOTHING`).run(c.depositKey, network.id, c.accountId, storedLog(next), finding, this.now(), Number(row.created_at));
      }
    });
    if (kept) this.alert(`Chain gateway on ${network.id}: both providers now agree on ${depositKey}, the queue took their answer`);
    // The place of the player's transfer may have been told wrongly together with the player: only a person can look it up now.
    else this.notify({ network: network.id, code: 'confirm-slow', subject: depositKey, params: { deposit: depositKey, attempts: Number(row.attempts) + 1 } },
      `Chain gateway on ${network.id}: both providers now agree that ${depositKey} is no transfer to a player, it left the queue`, false);
    return true;
  }

  /** A queued transfer the other provider did not confirm this time: retried with a growing pause, the owner hears of it at the 10th. */
  private async slow(network: ChainNetwork, row: DatabaseRow, now: number) {
    const attempts = await this.postpone(row, now), depositKey = String(row.id);
    if (attempts === PENDING_ALERT_ATTEMPTS) {
      this.notify({ network: network.id, code: 'confirm-slow', subject: depositKey, params: { deposit: depositKey, attempts } },
        `Chain transfer ${depositKey} is still not confirmed by the other provider after ${attempts} attempts`, false);
    }
  }

  /**
   * The confirming provider has the transaction in another block than the provider that found it (a network that credits at the safe
   * block). The queued transfers of that transaction with this token, recipient and amount in the old block move together to where the
   * confirming provider has them, in their order, and wait there for the other provider, one attempt more each; so two providers that keep
   * disagreeing reach confirm-slow and are never credited. A transfer the confirming provider does not show elsewhere waits as one without
   * a receipt. False when the confirming provider did not answer.
   */
  private async movePending(network: ChainNetwork, readers: ChainReaders, row: DatabaseRow, log: ChainLog, now: number): Promise<boolean> {
    const db = this.wallet.db, role: Role = row.confirm_with === 'primary' ? 'primary' : 'secondary', other: Role = role === 'primary' ? 'secondary' : 'primary';
    let moved: ChainTransferReceipt | null;
    try { moved = await readers[role].transferReceipt(log.transactionHash, log.address, '0x' + log.topics[2].slice(26)); } catch (error) {
      if (!(error instanceof ChainRpcError)) throw error;
      await this.postpone(row, now);
      return false;
    }
    const logs = moved && moved.status && moved.blockHash !== log.blockHash ? equalTransfers(moved, log.data) : [];
    if (!logs.length) { await this.slow(network, row, now); return true; }
    const prefix = `${network.id}:${log.transactionHash}:`;
    const alerts: [string, number][] = [];
    await db.transaction(async () => {
      const queued = (await db.prepare('SELECT * FROM chain_pending WHERE network=? AND id LIKE ? FOR UPDATE').all(network.id, prefix + '%'))
        .map(r => ({ row: r, log: loadLog(String(r.log_json)) }))
        .filter(x => x.log.blockHash === log.blockHash && x.log.address === log.address && x.log.topics[2] === log.topics[2] && x.log.data === log.data)
        .sort((a, b) => a.log.logIndex - b.log.logIndex);
      for (const [i, x] of queued.entries()) {
        const target = logs[i];
        if (!target) continue;
        await db.prepare('DELETE FROM chain_pending WHERE id=?').run(x.row.id);
        const key = prefix + target.logIndex;
        if (await this.known(key)) continue;
        const attempts = Number(x.row.attempts) + 1;
        await db.prepare(`INSERT INTO chain_pending(id,network,account_id,log_json,confirm_with,attempts,next_try_at,created_at) VALUES (?,?,?,?,?,?,?,?)
          ON CONFLICT DO NOTHING`).run(key, network.id, x.row.account_id, storedLog(target), other, attempts,
          now + Math.min(RETRY_MS * 2 ** Math.min(attempts - 1, 10), HOUR), Number(x.row.created_at));
        if (attempts === PENDING_ALERT_ATTEMPTS) alerts.push([key, attempts]);
      }
    });
    for (const [key, attempts] of alerts) {
      this.notify({ network: network.id, code: 'confirm-slow', subject: key, params: { deposit: key, attempts } },
        `Chain transfer ${key} is still not confirmed by the other provider after ${attempts} attempts (its block changed)`, false);
    }
    return true;
  }

  /**
   * Whether a confirmed transfer is one recorded earlier in another block: its transaction moved, and every transfer of the transaction here
   * with the same token, recipient and amount is recorded already (some of them in the block it left), so this one is one of them. While
   * fewer are recorded than the transaction holds here, it is not a copy: an equal transfer whose confirmation was late is still recorded.
   * 'later' when the confirming provider gives no clear answer about the transaction now.
   */
  private async movedCopy(network: ChainNetwork, readers: ChainReaders, row: DatabaseRow, log: ChainLog, c: Candidate): Promise<boolean | 'later'> {
    const recorded = await this.wallet.db.prepare(`SELECT block_hash FROM chain_deposit_finality WHERE network=? AND tx_hash=? AND contract=?
      AND address=? AND raw_amount=?`).all(network.id, log.transactionHash, c.token.contract, c.recipient, String(c.raw));
    if (!recorded.some(r => r.block_hash !== log.blockHash)) return false;
    let found: ChainTransferReceipt | null;
    try { found = await readers[row.confirm_with === 'primary' ? 'primary' : 'secondary'].transferReceipt(log.transactionHash, c.token.contract, c.recipient); }
    catch (error) { if (!(error instanceof ChainRpcError)) throw error; return 'later'; }
    if (!found || !found.status || found.blockHash !== log.blockHash) return 'later';
    const equal = equalTransfers(found, log.data);
    return equal.some(l => l.logIndex === log.logIndex) ? recorded.length >= equal.length : 'later';
  }

  /**
   * The finality check of deposits credited at the safe block, once the final block of both providers has reached them. Both providers are
   * asked for the transaction. Both show the transfer in a final block: it is final (at its new place, if the transaction moved). Both show
   * it in a later block: the new place is kept and it waits. Both no longer show it, once the final block has passed its block by
   * ROLLBACK_MARGIN_MS and in ROLLBACK_MISSES checks in a row: it rolled back, the owner is alerted at once and reviews it, nothing is
   * debited. Any other answer (a provider error, providers that disagree) is unclear: asked again with a growing pause, never counted as a
   * rollback, and the owner hears of it from FINALITY_ALERT_ATTEMPTS on. After a provider error the rest of the step waits for the next one.
   * A transaction with several equal transfers to the address moves only once all of them are recorded (transferPlace): until then it waits.
   */
  private async checkFinality(network: ChainNetwork, readers: ChainReaders, final: bigint, now: number) {
    const db = this.wallet.db;
    const rows = await db.prepare(`SELECT * FROM chain_deposit_finality WHERE network=? AND state='provisional' AND next_try_at<=?
      ORDER BY next_try_at,id LIMIT ${FINALITY_ROWS_PER_STEP}`).all(network.id, now);
    const margin = BigInt(Math.ceil(ROLLBACK_MARGIN_MS / 1000 / network.blockSeconds));
    // About the time the final block needs to reach `block`, within FINALITY_RETRY_MS and FINALITY_WAIT_MAX_MS.
    const until = (block: bigint) => now + Math.min(Math.max(Number(block - final) * network.blockSeconds * 1000, FINALITY_RETRY_MS), FINALITY_WAIT_MAX_MS);
    const wait = (row: DatabaseRow, at: number) => db.prepare("UPDATE chain_deposit_finality SET next_try_at=?,updated_at=? WHERE id=? AND state='provisional'")
      .run(at, now, row.id);
    let failing = false;
    for (const row of rows) {
      const block = BigInt(String(row.block_number));
      if (failing) { await wait(row, now + RETRY_MS); continue; }
      // Not final at both providers yet: nothing is asked.
      if (block > final) { await wait(row, until(block)); continue; }
      const ask = async (role: Role) => {
        try { return { receipt: await readers[role].transferReceipt(String(row.tx_hash), String(row.contract), String(row.address)) }; } catch (error) {
          if (!(error instanceof ChainRpcError)) throw error;
          return null;
        }
      };
      const [p, s] = await Promise.all([ask('primary'), ask('secondary')]);
      if (!p || !s) { failing = true; await this.unclear(network, row, 'provider', now); continue; }
      const siblings = await db.prepare(`SELECT * FROM chain_deposit_finality WHERE network=? AND tx_hash=? AND contract=? AND address=? AND raw_amount=?
        ORDER BY log_index,id`).all(row.network, row.tx_hash, row.contract, row.address, row.raw_amount);
      const a = transferPlace(p.receipt, row, siblings), b = transferPlace(s.receipt, row, siblings);
      if (a === 'order' || b === 'order') {
        // The transaction is in another block, where an equal transfer is not recorded yet: no move until it is (it is not missing either).
        await db.prepare("UPDATE chain_deposit_finality SET misses=0,next_try_at=?,updated_at=? WHERE id=? AND state='provisional'")
          .run(now + FINALITY_RETRY_MS, now, row.id);
        continue;
      }
      if (!a && !b) {
        // Both no longer show the transfer: a reorganisation dropped it, and it may still come back in a later block for a while.
        if (final < block + margin) {
          await db.prepare("UPDATE chain_deposit_finality SET attempts=0,error=NULL,next_try_at=?,updated_at=? WHERE id=? AND state='provisional'")
            .run(now + FINALITY_RETRY_MS, now, row.id);
          continue;
        }
        const misses = Number(row.misses) + 1;
        if (misses >= ROLLBACK_MISSES) { await this.rollBack(network, row, misses, now); continue; }
        await db.prepare("UPDATE chain_deposit_finality SET misses=?,attempts=0,error=NULL,next_try_at=?,updated_at=? WHERE id=? AND state='provisional'")
          .run(misses, now + FINALITY_RETRY_MS, now, row.id);
        continue;
      }
      if (!a || !b || a.blockHash !== b.blockHash || a.blockNumber !== b.blockNumber || a.logIndex !== b.logIndex) {
        await this.unclear(network, row, 'disagree', now);
        continue;
      }
      const moved = a.blockHash !== String(row.block_hash) || a.logIndex !== Number(row.log_index);
      await db.transaction(async () => {
        const changed = a.blockNumber <= final
          ? await db.prepare(`UPDATE chain_deposit_finality SET state='final',final_at=?,block_number=?,block_hash=?,log_index=?,moves=moves+?,attempts=0,
              misses=0,error=NULL,updated_at=? WHERE id=? AND state='provisional'`).run(now, String(a.blockNumber), a.blockHash, a.logIndex, moved ? 1 : 0, now, row.id)
          : await db.prepare(`UPDATE chain_deposit_finality SET block_number=?,block_hash=?,log_index=?,moves=moves+?,attempts=0,misses=0,error=NULL,
              next_try_at=?,updated_at=? WHERE id=? AND state='provisional'`).run(String(a.blockNumber), a.blockHash, a.logIndex, moved ? 1 : 0,
              until(a.blockNumber), now, row.id);
        // The recorded rows keep their id and the found log; their place follows the transfer, so sweep marks compare the real place.
        if (changed.changes && moved) {
          for (const table of ['chain_deposits', 'chain_deposit_checks']) {
            await db.prepare(`UPDATE ${table} SET block_number=?,block_hash=?,log_index=? WHERE id=?`).run(String(a.blockNumber), a.blockHash, a.logIndex, row.id);
          }
        }
      });
    }
  }

  /** A finality check without a clear answer: asked again with a growing pause; the owner hears of it from FINALITY_ALERT_ATTEMPTS on. */
  private async unclear(network: ChainNetwork, row: DatabaseRow, cause: 'provider' | 'disagree', now: number) {
    const id = String(row.id), attempts = Number(row.attempts) + 1;
    await this.wallet.db.prepare("UPDATE chain_deposit_finality SET attempts=?,misses=0,error=?,next_try_at=?,updated_at=? WHERE id=? AND state='provisional'")
      .run(attempts, cause, now + Math.min(FINALITY_RETRY_MS * 2 ** Math.min(attempts - 1, 10), FINALITY_WAIT_MAX_MS), now, id);
    if (attempts >= FINALITY_ALERT_ATTEMPTS) {
      this.notify({ network: network.id, code: 'deposit-finality', subject: id, params: { deposit: id, attempts, cause } },
        `Chain deposit ${id} on ${network.id} has no clear finality answer after ${attempts} checks (${cause}); it stays provisional`, true);
    }
  }

  /**
   * Both providers no longer show the transfer of a provisional deposit: it rolled back. Nothing is debited here: money already credited keeps
   * payouts of the player waiting until the review is closed (resolveRollback, the owner's write-off, or the automatic one AUTO_WRITE_OFF_AFTER_MS
   * later, ChainWriteOff), and a pooled transfer leaves the pool, so no later credit takes it along. Under the ledger lock, as pooling.
   * The owner is alerted at once.
   */
  private async rollBack(network: ChainNetwork, row: DatabaseRow, misses: number, now: number) {
    const db = this.wallet.db, id = String(row.id);
    const credited = await db.transaction(async () => {
      const changed = await db.prepare(`UPDATE chain_deposit_finality SET state='rolled_back',rolled_back_at=?,misses=?,attempts=0,error=NULL,updated_at=?
        WHERE id=? AND state='provisional'`).run(now, misses, now, id);
      if (!changed.changes) return null;
      await db.prepare("UPDATE chain_deposits SET state='review' WHERE id=? AND state='below_minimum'").run(id);
      return (await db.prepare('SELECT state FROM chain_deposits WHERE id=?').get(id))?.state === 'credited';
    }, { lockKey: 'crypto-ledger' });
    if (credited === null) return;
    this.notify({ network: network.id, code: 'deposit-rollback', subject: id,
      params: { deposit: id, units: String(row.units), token: String(row.token), block: String(row.block_number), credited: credited ? 1 : 0,
        ...(credited && this.config.autoWriteOff !== false ? { auto: 1 } : {}) } },
    `Chain deposit ${id} on ${network.id} is no longer in the chain at both providers${credited ? ' although it was credited' : ''}; `
      + (credited && this.config.autoWriteOff !== false ? 'it is written off by itself later unless the owner closes it first' : 'the owner reviews it, nothing is debited'), false);
  }

  /**
   * The owner closes a rolled back deposit without a debit: { commandId, depositId, playerId, reason }. For a deposit that was never credited,
   * or one whose money did arrive, checked in a block explorer; a credited one whose money never arrived is written off (ChainWriteOff).
   * Closing only lets payouts of the player go again: it moves no money.
   */
  async resolveRollback(actorId: string, value: unknown) {
    await this.ready;
    const id = (value as { depositId: string } | null)?.depositId as string;
    const replayed = await this.wallet.db.transaction(() => this.closeRollback(actorId, value, null), { lockKey: 'crypto-ledger' });
    return { id, state: 'resolved' as const, replayed };
  }

  /**
   * The automatic write-off of a row of the review list: closed by it, when it is due, or why the lost deposit waits for the owner (left by
   * the game server, or a burst on its network). Nothing for a review it never takes: not credited, or not lost but outside the settings.
   */
  private autoWriteOff(row: DatabaseRow): Pick<ChainRollbackRow, 'auto' | 'autoAt' | 'ownerNeeded'> {
    if (row.state === 'resolved') return { auto: row.resolved_by === CHAIN_AUTO_ACTOR };
    if (row.state !== 'rolled_back' || row.deposit_state !== 'credited' || this.config.autoWriteOff === false) return {};
    const left = row.owner_needed !== null ? String(row.owner_needed) as AutoWriteOffLeft : Number(row.nearby) > AUTO_WRITE_OFF_BURST ? 'burst' as const : null;
    return { ownerNeeded: left, autoAt: left ? null : Number(row.rolled_back_at) + AUTO_WRITE_OFF_AFTER_MS };
  }

  /** The review of this row waits for the owner: the deposit rolled back, or nobody checks its finality any more (outsideSettings). */
  reviewOpen(row: DatabaseRow) { return row.state === 'rolled_back' || row.state === 'provisional' && this.outsideSettings(String(row.network)); }

  /**
   * Closes the review of a deposit; the caller holds the ledger lock. taken: what the owner debited for it in the same transaction, null when
   * nothing was to be debited. Idempotent per command: the same command answers true and changes nothing. The same command closes a credited
   * deposit still provisional on a network no longer in the settings: nobody checks its finality any more, so it would hold the player's
   * payouts for good. A network in the settings closes its provisional deposits by itself, never by the owner.
   */
  async closeRollback(actorId: string, value: unknown, taken: bigint | null): Promise<boolean> {
    const v = value as Record<string, unknown>, invalid = () => fail(400, 'Некорректный запрос владельца.');
    if (!gameAccountId(actorId) || !v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).sort().join(',') !== 'commandId,depositId,playerId,reason'
      || !gameAccountId(v.commandId) || !gameAccountId(v.playerId) || typeof v.depositId !== 'string' || !CHAIN_DEPOSIT_KEY.test(v.depositId)) invalid();
    const reason = typeof v.reason === 'string' ? v.reason.trim() : '';
    if (reason.length < 5 || reason.length > 500 || /[\x00-\x1f\x7f]/.test(reason)) invalid();
    const id = v.depositId as string, commandId = v.commandId as string, db = this.wallet.db;
    if (!db.inTransaction) throw new Error('A deposit review closes in the ledger transaction');
    const row = await db.prepare('SELECT * FROM chain_deposit_finality WHERE id=? FOR UPDATE').get(id);
    if (!row || row.account_id !== v.playerId) fail(404, 'Пополнение не найдено. Обнови список.');
    if (row!.resolve_id === commandId) {
      if (row!.resolved_by !== actorId || row!.resolve_reason !== reason || (row!.taken_units === null) !== (taken === null)) {
        fail(409, 'Номер действия уже использован с другими параметрами.');
      }
      return true;
    }
    if (row!.state === 'provisional') {
      if (!this.outsideSettings(String(row!.network))) {
        fail(409, 'Это пополнение ещё ждёт окончательного подтверждения сети и закроется само. Обнови список.');
      }
    } else if (row!.state !== 'rolled_back') fail(409, 'Это пополнение не ждёт разбора отката. Обнови список.');
    if ((row!.state === 'provisional' || taken !== null) && (await db.prepare('SELECT state FROM chain_deposits WHERE id=?').get(id))?.state !== 'credited') {
      fail(409, 'Это пополнение не зачислено и выводы игрока не задерживает. Обнови список.');
    }
    const now = this.now();
    await db.prepare(`UPDATE chain_deposit_finality SET state='resolved',resolve_id=?,resolved_by=?,resolved_at=?,resolve_reason=?,taken_units=?,updated_at=?
      WHERE id=? AND state=?`).run(commandId, actorId, now, reason, taken === null ? null : String(taken), now, id, row!.state);
    return false;
  }

  /**
   * A network no longer in the settings, while the settings list networks (a gateway switched off closes nothing): its provisional
   * deposits are never checked for finality again and wait for the owner (resolveRollback).
   */
  private outsideSettings(network: string) {
    return this.config.networks.length > 0 && !this.config.networks.some(n => n.id === network);
  }

  /**
   * Money credited to the player from deposits that are not final: provisional (their block is not final at both providers yet) or rolled
   * back and not closed by the owner. A payout is signed only while the player's available balance, its own reserve already taken, is at
   * least this much (ChainPayouts.sendNext), so no payout ever carries money of a deposit that may still disappear.
   */
  async provisionalUnits(accountId: string): Promise<bigint> {
    const row = await this.wallet.db.prepare(`SELECT ${PROVISIONAL_UNITS_SQL('?')}::text AS units`).get(accountId);
    return BigInt(String(row?.units ?? '0'));
  }

  /** A confirmed transfer waits for the risk check of its sender; it leaves the queue in the same transaction. */
  private async startCheck(network: ChainNetwork, log: ChainLog, c: Candidate) {
    const db = this.wallet.db, now = this.now();
    await db.transaction(async () => {
      await db.prepare(`INSERT INTO chain_deposit_checks(id,network,account_id,address,token,contract,sender,tx_hash,log_index,block_number,block_hash,
        raw_amount,units,log_json,state,next_try_at,found_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'checking',?,?,?,?) ON CONFLICT DO NOTHING`)
        .run(c.depositKey, network.id, c.accountId, c.recipient, c.token.symbol, c.token.contract, '0x' + log.topics[1].slice(26), log.transactionHash,
          log.logIndex, String(log.blockNumber), log.blockHash, String(c.raw), String(c.units), storedLog(log), now, c.foundAt ?? now, now, now);
      await this.provisional(network, log, c, now);
      await db.prepare('DELETE FROM chain_pending WHERE id=?').run(c.depositKey);
    }, { lockKey: 'crypto-ledger' });
  }

  /**
   * On a network that credits at the safe block, a confirmed transfer is provisional until its block is final at both providers. Called in
   * the transaction that records it (startCheck or store); a transfer already provisional keeps its row. A network that credits at the
   * final block may still confirm a transfer found at the safe block before its settings changed (queued, set aside): such a transfer is
   * provisional too when its block is above the last final head both providers gave (chain_networks.final_block), or no head is known yet.
   */
  private async provisional(network: ChainNetwork, log: ChainLog, c: Candidate, now: number) {
    if (network.creditAt !== 'safe') {
      const head = await this.wallet.db.prepare('SELECT final_block FROM chain_networks WHERE network=?').get(network.id);
      if (head && head.final_block !== null && BigInt(String(head.final_block)) >= log.blockNumber) return;
    }
    await this.wallet.db.prepare(`INSERT INTO chain_deposit_finality(id,network,account_id,token,contract,address,tx_hash,raw_amount,units,block_number,
      block_hash,log_index,state,next_try_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'provisional',?,?,?) ON CONFLICT DO NOTHING`)
      .run(c.depositKey, network.id, c.accountId, c.token.symbol, c.token.contract, c.recipient, log.transactionHash, String(c.raw), String(c.units),
        String(log.blockNumber), log.blockHash, log.logIndex, now, now, now);
  }

  /** The normal way of a confirmed transfer: credited, pooled or a review. A deterministic ledger refusal also ends in a review. */
  private async settle(network: ChainNetwork, log: ChainLog, c: Candidate) {
    try {
      await this.record(network, log, c);
    } catch (error) {
      // A deterministic ledger refusal must not block every later deposit of the network.
      if (!(error instanceof CryptoError)) throw error;
      await this.store(network, log, c, 'review', null);
      this.notify({ network: network.id, code: 'review', subject: c.depositKey,
        params: { deposit: c.depositKey, units: String(c.units), token: c.token.symbol, cause: 'ledger', detail: detail(error) } },
        `Chain deposit ${c.depositKey} needs review: ledger refused (${error.message})`, false);
    }
  }

  private async store(network: ChainNetwork, log: ChainLog, c: Candidate, state: DepositState, operationId: string | null) {
    const now = this.now(), db = this.wallet.db;
    const run = async () => {
      // A deposit the risk check holds goes the normal way only once checked or credited by the owner, never once frozen; its check row
      // is released in the same transaction as the row here, so the two tables never both hold it as open.
      const check = await db.prepare('SELECT state,decision FROM chain_deposit_checks WHERE id=? FOR UPDATE').get(c.depositKey);
      if (check && check.state !== 'released') {
        if (check.state !== 'checking' && check.decision !== 'credit') throw new Error('Chain deposit ' + c.depositKey + ' is not released by the risk check');
        await db.prepare("UPDATE chain_deposit_checks SET state='released',released_at=?,updated_at=? WHERE id=?").run(now, now, c.depositKey);
      }
      await db.prepare(`INSERT INTO chain_deposits(id,network,account_id,address,token,contract,tx_hash,log_index,block_number,
        block_hash,raw_amount,units,state,operation_id,created_at,sender) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
        .run(c.depositKey, network.id, c.accountId, c.recipient, c.token.symbol, c.token.contract, log.transactionHash, log.logIndex,
          String(log.blockNumber), log.blockHash, String(c.raw), String(c.units), state, operationId, now, transferSender(log.topics[1]));
      await this.provisional(network, log, c, now);
      // The finality check may have found the transfer of a held deposit in another block meanwhile: the row keeps its id, the place is the
      // current one.
      await db.prepare(`UPDATE chain_deposits d SET block_number=f.block_number,block_hash=f.block_hash,log_index=f.log_index FROM chain_deposit_finality f
        WHERE d.id=? AND f.id=d.id AND (d.block_hash<>f.block_hash OR d.log_index<>f.log_index)`).run(c.depositKey);
      await db.prepare('DELETE FROM chain_pending WHERE id=?').run(c.depositKey);
      // Only a credit ends the search early: a small or doubtful transfer, possibly sent by someone else, must not.
      // A search the player started after this transfer was already found is for a later transfer and runs on.
      if (state === 'credited') {
        await db.prepare(`UPDATE chain_watches SET found_at=COALESCE(found_at,?),expires_at=LEAST(expires_at,?)
          WHERE account_id=? AND network=? AND state='active' AND created_at<=?`).run(now, now + AFTER_FOUND_MS, c.accountId, network.id, c.foundAt ?? now);
      }
    };
    // The same lock as crediting: a pooled row cannot appear between a credit's pool check and its settlement.
    if (db.inTransaction) await run(); else await db.transaction(run, { lockKey: 'crypto-ledger' });
  }

  /** The player's pooled small transfers, as one sum. */
  private async pool(accountId: string) {
    const row = await this.wallet.db.prepare(`SELECT coalesce(sum(units),0) AS units,count(*) AS n FROM chain_deposits
      WHERE account_id=? AND state='below_minimum'`).get(accountId);
    return { units: BigInt(String(row?.units ?? 0)), count: Number(row?.n ?? 0) };
  }

  /** Pools are looked at on the next step: the smallest deposit went down. */
  poolsDue() { this.poolsAt = 0; }

  /**
   * Pooled small transfers that reach the smallest deposit by themselves: the owner lowered it after they were pooled. The whole pool is
   * credited with its newest transfer, as if that one had just arrived. A pool with a transfer of a halted network waits for its resume.
   */
  private async creditPools() {
    const db = this.wallet.db, now = this.now();
    if (!this.config.enabled || now < this.poolsAt) return;
    this.poolsAt = now + POOLS_MS;
    const least = await this.limits.creditMin();
    const full = await db.prepare(`SELECT d.account_id FROM chain_deposits d LEFT JOIN chain_networks n ON n.network=d.network WHERE d.state='below_minimum'
      GROUP BY d.account_id HAVING sum(d.units)>=? AND NOT bool_or(n.halted_reason IS NOT NULL) ORDER BY min(d.created_at),d.account_id LIMIT ${POOLS_PER_STEP}`).all(String(least));
    // More than one step takes: the rest goes on the next one.
    if (full.length === POOLS_PER_STEP) this.poolsAt = now;
    for (const { account_id } of full) {
      const accountId = String(account_id), pool = await this.pool(accountId);
      const newest = await db.prepare("SELECT * FROM chain_deposits WHERE account_id=? AND state='below_minimum' ORDER BY created_at DESC,id DESC LIMIT 1").get(accountId);
      if (!newest || pool.units < least) continue;
      const id = String(newest.id), operationId = depositOperationId(id);
      try {
        await this.wallet.creditChainDeposit(accountId, operationId, id, String(pool.units),
          { currency: String(newest.token).toLowerCase(), txHash: String(newest.tx_hash), address: showAddress(String(newest.network), String(newest.address)), network: String(newest.network),
            pooledTransfers: String(pool.count - 1) },
          async () => {
            const current = await this.pool(accountId);
            // A transfer joined or left the pool meanwhile: the next step counts again.
            if (current.units !== pool.units || current.count !== pool.count) throw new PoolChanged();
            await db.prepare("UPDATE chain_deposits SET state='credited',operation_id=? WHERE account_id=? AND state='below_minimum'").run(operationId, accountId);
          });
      } catch (error) {
        if (error instanceof PoolChanged) continue;
        // One player's pool that cannot be credited never holds up the others.
        this.notify({ network: String(newest.network), code: 'confirm', params: { deposit: id, detail: detail(error) } },
          `Chain gateway could not credit the pooled transfers of ${id}: ${(error as Error).message}`, true);
      }
    }
  }

  /** True when the transfer comes from an address of the casino: a casino wallet (on TRON also without sweeps and payouts), the gas payer or the factory. */
  private fromCasino(network: ChainNetwork, log: ChainLog) {
    // A sender topic that is not an address cannot be checked: it is treated as the casino's, so it waits for the owner.
    if (!/^0x0{24}[0-9a-f]{40}$/.test(log.topics[1] ?? '')) return true;
    const sender = '0x' + log.topics[1].slice(26);
    return [network.treasury, network.sweep?.treasury, network.payout?.treasury, this.config.gasPayer, network.factory].includes(sender);
  }

  /**
   * Why a transfer is never credited by itself: money of the casino coming back to a deposit address (a payout sent there, a mistaken
   * transfer; crediting it would let a payout return as a deposit), a coin not in dollars, or an amount over the ledger's limit.
   */
  private reviewCause(network: ChainNetwork, log: ChainLog, c: Candidate) {
    return this.fromCasino(network, log) ? 'casino' : c.token.currency !== 'USD' ? 'currency' : c.units > MAX_LEDGER_UNITS ? 'amount' : null;
  }

  private async record(network: ChainNetwork, log: ChainLog, c: Candidate) {
    const cause = this.reviewCause(network, log, c);
    if (cause) {
      await this.store(network, log, c, 'review', null);
      this.notify({ network: network.id, code: 'review', subject: c.depositKey,
        params: { deposit: c.depositKey, units: String(c.units), token: c.token.symbol, cause } },
        `Chain deposit ${c.depositKey} needs review (${amount(c.units)} ${c.token.symbol}, ${cause})`, false);
      return;
    }
    // Small transfers are pooled per player, never kept by the casino: the pool joins the next credit once the sum reaches the minimum.
    // The decision to pool is taken under the ledger lock, so two networks cannot both pool parts that together reach the minimum.
    const pool = await this.wallet.db.transaction(async () => {
      // Recorded meanwhile (a release of a held deposit by the owner and by the worker): nothing more to do.
      if (await this.wallet.db.prepare('SELECT 1 FROM chain_deposits WHERE id=?').get(c.depositKey)) return 'recorded' as const;
      // A held deposit whose transaction left the chain while it was checked is never credited: the owner reviews it (checkFinality).
      if (await this.wallet.db.prepare("SELECT 1 FROM chain_deposit_finality WHERE id=? AND state IN ('rolled_back','resolved')").get(c.depositKey)) {
        await this.store(network, log, c, 'review', null);
        return 'gone' as const;
      }
      const current = await this.pool(c.accountId);
      if (c.units + current.units >= await this.limits.creditMin()) return current;
      await this.store(network, log, c, 'below_minimum', null);
      return null;
    }, { lockKey: 'crypto-ledger' });
    if (pool === 'gone') return this.gone(network, c);
    if (!pool || pool === 'recorded') return;
    const total = c.units + pool.units, operationId = depositOperationId(c.depositKey);
    try {
      await this.wallet.creditChainDeposit(c.accountId, operationId, c.depositKey, String(total),
        { currency: c.token.symbol.toLowerCase(), txHash: log.transactionHash, address: showAddress(network.id, c.recipient), network: network.id, pooledTransfers: String(pool.count) },
        async () => {
          // The finality check may have rolled the transfer back since the check above: read again under the same ledger lock, so a
          // transfer gone from the chain is never credited (the whole credit is undone and the owner reviews it).
          if (await this.wallet.db.prepare("SELECT 1 FROM chain_deposit_finality WHERE id=? AND state IN ('rolled_back','resolved')").get(c.depositKey)) {
            throw new DepositGone();
          }
          const current = await this.pool(c.accountId);
          if (current.units !== pool.units || current.count !== pool.count) throw new Error('Pooled small deposits changed during crediting');
          await this.store(network, log, c, 'credited', operationId);
          if (pool.count) {
            await this.wallet.db.prepare("UPDATE chain_deposits SET state='credited',operation_id=? WHERE account_id=? AND state='below_minimum'")
              .run(operationId, c.accountId);
          }
        });
    } catch (error) {
      if (!(error instanceof DepositGone)) throw error;
      await this.store(network, log, c, 'review', null);
      this.gone(network, c);
    }
  }

  /** A transfer that left the chain before it was credited goes to the owner's review, never to the balance (rollBack alerts the owner too). */
  private gone(network: ChainNetwork, c: Candidate) {
    this.notify({ network: network.id, code: 'review', subject: c.depositKey,
      params: { deposit: c.depositKey, units: String(c.units), token: c.token.symbol, cause: 'rollback' } },
      `Chain deposit ${c.depositKey} needs review (${amount(c.units)} ${c.token.symbol}, rollback)`, false);
  }
}

/**
 * Runs the scanner, the deposit risk check and, when given, the sweeper, the payouts, the owner's Telegram notices and the sanctions lists on the same timer,
 * each with its own guard: a long search for a frozen address does not delay crediting, a slow MistTrack does not delay a search or a
 * confirmation, a slow scan does not delay a sweep, neither delays a payout, and Telegram delays nothing.
 */
export function startChainGatewayWorker(store: Pick<ChainDepositStore, 'scan' | 'checkStep' | 'flush' | 'config'>, intervalMs = 5000, flushMs = 60_000,
  sweeper?: Pick<ChainSweeper, 'step' | 'stop'>, payouts?: Pick<ChainPayouts, 'step' | 'stop'>,
  notices?: Pick<OwnerNotices, 'step' | 'stop'>, sanctions?: Pick<OfficialSanctions, 'step' | 'stop'>, casino?: { step(): Promise<void>; stop(): void }) {
  if (!store.config.enabled) return async () => {};
  let running: Promise<void> | undefined, checking: Promise<void> | undefined, flushing: Promise<void> | undefined, sweeping: Promise<void> | undefined,
    paying: Promise<void> | undefined, writing: Promise<void> | undefined, listing: Promise<void> | undefined, taking: Promise<void> | undefined;
  const unsaved = () => console.error('Chain gateway could not save request counts and alerts; they stay in memory and are retried.');
  const timer = setInterval(() => {
    if (!running) running = store.scan().catch(() => console.error('Chain gateway poll failed; it will be retried.')).finally(() => { running = undefined; });
    if (!checking) checking = store.checkStep().catch(() => console.error('Chain gateway deposit check failed; it will be retried.'))
      .finally(() => { checking = undefined; });
    if (sweeper && !sweeping) sweeping = sweeper.step().catch(() => console.error('Chain gateway sweep step failed; it will be retried.'))
      .finally(() => { sweeping = undefined; });
    if (payouts && !paying) paying = payouts.step().catch(() => console.error('Chain gateway payout step failed; it will be retried.'))
      .finally(() => { paying = undefined; });
    if (notices && !writing) writing = notices.step().catch(() => console.error('Chain gateway Telegram notice step failed; it will be retried.'))
      .finally(() => { writing = undefined; });
    if (sanctions && !listing) listing = sanctions.step().catch(() => console.error('Chain gateway sanctions list step failed; it will be retried.'))
      .finally(() => { listing = undefined; });
    if (casino && !taking) taking = casino.step().catch(() => console.error('Chain gateway casino money step failed; it will be retried.'))
      .finally(() => { taking = undefined; });
  }, intervalMs);
  // Counts and alerts are saved on their own timer: a step with provider timeouts can take minutes.
  const saver = setInterval(() => {
    if (!flushing) flushing = store.flush().catch(unsaved).finally(() => { flushing = undefined; });
  }, flushMs);
  return async () => {
    clearInterval(timer); clearInterval(saver); sweeper?.stop(); payouts?.stop(); notices?.stop(); sanctions?.stop(); casino?.stop();
    await running; await checking; await sweeping; await paying; await writing; await listing; await taking; await flushing; await store.flush().catch(unsaved);
  };
}
