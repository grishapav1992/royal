// The owner's view of the own crypto gateway: types of the payment service report and the Russian texts of the cabinet.
// The payment service builds the report (server/chain-gateway/deposits.ts); the texts are chosen by codes here,
// so a saved alert keeps its meaning when the wording changes.

import type { DuelPair } from './cashClub';
import { inNetworkWords, isTronNetwork } from './chainTron';
import { chainLimitChangeText, type ChainLimitName, type ChainLimitsStatus } from './chainLimits';
import { AUTO_WRITE_OFF_AFTER_MS, AUTO_WRITE_OFF_BURST, AUTO_WRITE_OFF_LATE_MS, AUTO_WRITE_OFF_TRIES, type AutoWriteOffLeft } from './chainWriteOff';

export type ChainUsageKind = 'chain' | 'head' | 'search' | 'safety' | 'retry' | 'receipt' | 'sweep' | 'payout' | 'again';
export type ChainHaltKind = 'chain-id' | 'log-range' | 'receipt-mismatch' | 'unknown';
export type ChainAlertCode = 'halt' | 'resume' | 'address' | 'budget-80' | 'budget-100' | 'poll' | 'search' | 'safety'
  | 'skipped-retry' | 'set-aside' | 'set-aside-stuck' | 'confirm' | 'confirm-slow' | 'review' | 'dropped' | 'deposit-held' | 'deposit-check'
  | 'risk-budget-90' | 'risk-budget-100' | 'deposit-rollback' | 'deposit-finality' | 'sanctions-late' | 'sanctions-stale' | 'sanctions-removed'
  | 'sweep-factory' | 'sweep-frozen' | 'sweep-unfrozen' | 'sweep-token' | 'sweep-gas-empty' | 'sweep-gas-low' | 'sweep-key' | 'sweep-rejected'
  | 'sweep-signer' | 'sweep-fee' | 'sweep-stuck' | 'sweep-reverted' | 'sweep-receipt' | 'sweep-estimate' | 'sweep-short' | 'sweep-unmatched' | 'sweep-step'
  | 'sweep-refused' | 'sweep-unknown' | 'sweep-blocked' | 'sweep-emptied' | 'sweep-reconcile' | 'sweep-held' | 'sweep-hold-moved' | 'sweep-sweeper'
  | 'payout-settings' | 'payout-factory' | 'payout-signer' | 'payout-key' | 'payout-resume' | 'payout-approval' | 'payout-hit' | 'payout-check'
  | 'payout-risk' | 'payout-tokens' | 'payout-gas-empty' | 'payout-gas-low' | 'payout-fee' | 'payout-estimate' | 'payout-stuck' | 'payout-rejected'
  | 'payout-reverted' | 'payout-receipt' | 'payout-log' | 'payout-step' | 'payout-found' | 'payout-limit' | 'payout-cancelled'
  | 'payout-provider' | 'payout-hit-wait' | 'payout-call' | 'payout-signer-wait' | 'payout-signer-daily' | 'payout-signer-daily-near' | 'payout-standby'
  | 'payout-safe' | 'payout-safe-pause' | 'payout-safe-owner' | 'limit-changed' | 'balance-credit' | 'writeoff-auto' | 'writeoff-owner' | 'writeoff-burst'
  | 'casino-request' | 'casino-cancelled' | 'casino-slow' | 'casino-paid' | 'casino-outflow'
  | 'provider-spare' | 'provider-back' | 'provider-down' | 'provider-spare-bad' | 'payout-slow' | 'service-restarted' | 'service-failing';
export type ChainAlertLevel = 'critical' | 'warning' | 'info';
export type ChainProviderRole = 'primary' | 'secondary';
/**
 * The spare of a provider: none in the settings, ready, bad (it did not pass its check) or works (in place of the provider, since then).
 * failingSince: requests have gone unanswered since then, at the provider and at its spare.
 */
export type ChainProviderSpare = { state: 'none' | 'ready' | 'bad' | 'works'; since: number | null; failingSince: number | null };
/** spare: absent in the report of an older payment service. */
export type ChainProviderUsage = { budget: number; requests: number; failed: number; byKind: Record<ChainUsageKind, number>; spare?: ChainProviderSpare };
export type ChainNetworkStatus = { id: string; name: string;
  /** A test network: its coins are worth nothing. Absent on a production one. */
  test?: boolean;
  halt: { seq: number; kind: ChainHaltKind; reason: string; at: number | null } | null;
  limited: boolean; usage: { primary: ChainProviderUsage; secondary: ChainProviderUsage };
  searches: { active: number; due: number }; pending: { count: number; stuck: number; oldestAt: number | null };
  skipped: { open: number; stuck: number; oldestAt: number | null }; review: { count: number; units: string; recent: number };
  safety: { running: boolean; startedAt: number | null; nextAt: number | null };
  /**
   * The deposit risk check (MistTrack scores the sender before a deposit is credited): the network's settings (mode and holdScore are
   * null when they do not allow the check: its deposits then wait for the owner), deposits being checked, waiting for the owner's decision
   * (units is their sum), credited by the owner and still being finished (crediting: the network is halted or the credit is retried),
   * frozen by the owner, and the addresses the sweeper leaves alone for them. Absent in the report of an older service.
   * stranded: money credited to players (or pooled for them) on addresses and tokens a frozen deposit keeps out of sweeps for good, both
   * above the sweep mark: no sweep brings it to the casino wallet, the casino covers it from its own money. Money a sweep already sent moves
   * (an open sweep of the address and token) and money that left the address without a sweep of the casino (the daily balance read) are
   * not counted. Absent in an older report.
   */
  risk?: { mode: 'misttrack' | 'testnet-skip' | null; holdScore: number | null; checking: number; review: number; crediting: number; frozen: number;
    /** Transfers below the smallest deposit nobody is asked about: until they reach it together, or until the checks of a new day. Absent in an older report. */
    small?: number; tomorrow?: number; units: string; addresses: number; stranded?: { units: string; addresses: number } };
  /**
   * Deposits credited at the safe block (owner decision of 17.12.2026), present while the network credits there (creditAt) or has such
   * deposits: provisional ones not final yet (units: their credited money, stuck: those without a clear finality answer after 10 checks,
   * oldestAt: the oldest of them) and rolled back ones the owner has not closed. Absent in the report of an older payment service.
   */
  finality?: { creditAt: 'safe' | 'finalized'; provisional: number; units: string; stuck: number; oldestAt: number | null; rolledBack: number };
  /** Sweeping to the casino wallet; added by the sweeper (server/chain-gateway/sweeps.ts), absent without a sweep block. */
  sweep?: ChainSweepNetworkStatus };
/**
 * Why no new sweep starts: off and signer from the settings and the process, reverted and rejected from the database, the rest from memory.
 * retry: a step of the sweeper failed or could not finish and is repeated every minute.
 */
export type ChainSweepWaitReason = 'amount' | 'fee' | 'gas' | 'budget' | 'factory' | 'sweeper' | 'estimate' | 'reverted' | 'rejected' | 'signer' | 'off'
  | 'retry';
/**
 * Amounts in ledger units and wei are decimal strings.
 * gas.balanceWei is null when the saved reading belongs to another gas payer or there is none yet; gas.reserveWei is what the sweeper
 * requires on the gas payer before it signs one sweep (gas limit at the highest price plus the L1 fee), from its last decision or else
 * from the newest signed attempt; perSweepWei is the average fee of the last 5 final sweeps.
 * foreign.recent: sweeps released in the last 7 days because another transaction of the gas payer took their number (alert sweep-key).
 * key.recent: rows of the sweep-key alert saved in the last 7 days, whatever their place in the report's alert list.
 * frozen.emptied: addresses of configured tokens with a shortfall detected in the last 7 days (alert sweep-emptied), also those whose freeze
 * was lifted since, whatever their place in the frozen list.
 * key and frozen.emptied are absent in the report of an older payment service: the cabinet then counts the lists it has.
 */
export type ChainSweepNetworkStatus = {
  enabled: boolean; payer: string; treasury: string; symbol: string; batchUnits: string; maxWaitHours: number; maxFeeGwei: string;
  wait: { reason: ChainSweepWaitReason; since: number | null; until: number | null } | null;
  tokenWaits: { token: string; until: number }[];
  gas: { balanceWei: string | null; checkedAt: number | null; lowWei: string; perSweepWei: string | null; reserveWei: string | null };
  waiting: { token: string; units: string; addresses: number; oldestAt: number | null }[];
  open: { id: number; token: string; nonce: number; addresses: number; expectedUnits: string; attempts: number; txHash: string;
    createdAt: number; acceptedAt: number | null; minedBlock: number | null } | null;
  frozen: { count: number; recent: number; emptied?: number };
  foreign: { recent: number };
  key?: { recent: number };
  week: { sweeps: number; units: string; feeWei: string } };
export type ChainSweepRow = { id: number; network: string; token: string; addresses: number; expectedUnits: string; sweptUnits: string | null;
  feeWei: string | null; state: 'open' | 'final' | 'reverted' | 'released'; endReason: 'rejected' | 'foreign' | null; txHash: string | null;
  createdAt: number; endedAt: number | null };
/** emptiedAt: when the address was found holding less than the deposits recorded after its last sweep (alert sweep-emptied). */
export type ChainFrozenRow = { network: string; token: string; address: string; playerId: string; units: string; since: number; checkedAt: number; emptiedAt?: number;
  playerName?: string; playerEmail?: string };
export type ChainReviewRow = { id: string; network: string; playerId: string; token: string; units: string; txHash: string; createdAt: number;
  playerName?: string; playerEmail?: string };
/**
 * A deposit credited at the safe block whose transaction both providers no longer show (rolled_back), a credited one still provisional on
 * a network no longer in the settings (provisional: nobody checks its finality any more), or one the owner closed in the last 7 days
 * (resolved). cause: rollback for the first kind, settings for the second (absent in an older report: rollback). block: where the transfer
 * was last seen. deposit: what became of it, as the player's history says (credited, pooled below_minimum, review, or the risk check states
 * checking, held and frozen); null when it is still being recorded. createdAt: when it was recorded; rolledBackAt: null for cause settings.
 * Nothing is debited by the service itself: money credited keeps the player's payouts waiting until the owner closes the row. takenUnits:
 * what the owner debited when closing it (ChainWriteOff); null when it was closed without a debit, absent in an older report.
 */
export type ChainRollbackRow = { id: string; network: string; playerId: string; token: string; units: string; txHash: string; block: number;
  state: 'rolled_back' | 'provisional' | 'resolved'; cause?: 'rollback' | 'settings';
  deposit: 'credited' | 'below_minimum' | 'review' | 'checking' | 'held' | 'frozen' | 'released' | null;
  createdAt?: number; rolledBackAt: number | null; resolvedAt: number | null; resolveReason: string | null; takenUnits?: string | null;
  /** When the owner gave the debited sum back to the player. Absent in an older report. */
  returnedAt?: number | null; playerName?: string; playerEmail?: string;
  /** Closed by the automatic write-off (src/shared/chainWriteOff.ts). */
  auto?: boolean;
  /**
   * A lost credited deposit not closed yet, with the automatic write-off on: when it is written off by itself, or null and why it waits for
   * the owner instead (burst: more than AUTO_WRITE_OFF_BURST lost at once on its network). Absent when the write-off never takes it.
   */
  autoAt?: number | null; ownerNeeded?: AutoWriteOffLeft | 'burst' | null };
/** The key of a deposit: network, transaction hash and log index (network:0x...:3). */
export const CHAIN_DEPOSIT_KEY = /^[a-z][a-z0-9-]{1,31}:0x[0-9a-f]{64}:\d{1,6}$/;
/**
 * Why the risk check holds a deposit for the owner: a score at or above the network's holdScore, no score within an hour, settings (the
 * network, token or address of the transfer is no longer configured, or the network's settings do not allow the check), or a mint (coins
 * issued on the network: the sender is the zero address, which MistTrack cannot score).
 */
export type ChainDepositCheckCause = 'score' | 'no-answer' | 'settings' | 'mint';
/**
 * A deposit the risk check holds: checking (the sender is being scored), review (waits for the owner's decision) or frozen (the owner
 * refused it; never credited, its address never swept for that token). score and level come from MistTrack; error is a fixed code of the
 * last failed request. decision credit with state review: the owner chose to credit it and the crediting is being finished.
 * swept: a sweep moved the transfer to the casino wallet before it was found (it is at or below the sweep mark of its address and token),
 * so a freeze keeps nothing on the address. sweeping: a sweep already sent to the network (open) includes its address and token and moves
 * the transfer to the casino wallet when it is mined. addressReplacedAt: when the deposit address the transfer went to stopped being the
 * player's current one (null while it is current); addressReplacedByThis: this deposit's freeze replaced it; newAddressAt: when the next
 * address of the player on this network was written (null while none is: the network was out of the settings at the freeze).
 * foundAt: when the scanner found the transfer. uncollectedUnits: money credited to the player (or pooled) on the same address and token
 * above the sweep mark that a freeze leaves on the address, never collected (0 when a sweep took or takes the address); addressFrozen:
 * another deposit frozen by the owner already keeps the address and token out of sweeps, so whatever is credited there stays uncollected.
 * The fields are absent in an older report.
 */
export type ChainDepositCheckRow = { id: string; network: string; playerId: string; token: string; units: string; sender: string; txHash: string;
  state: 'checking' | 'review' | 'frozen'; score: number | null; level: string; cause: ChainDepositCheckCause | null; error: string | null;
  attempts: number; createdAt: number; heldAt: number | null; decision: 'credit' | 'freeze' | null; decidedAt: number | null;
  swept?: boolean; sweeping?: boolean; addressReplacedAt?: number | null; addressReplacedByThis?: boolean; newAddressAt?: number | null;
  foundAt?: number; uncollectedUnits?: string; addressFrozen?: boolean;
  playerName?: string; playerEmail?: string };
export type ChainAlertRow = { id: number; day: string; network: string; key: string; code: ChainAlertCode;
  params: Record<string, string | number>; firstAt: number; lastAt: number; repeats: number };
export type ChainGatewayStatus = { enabled: boolean; generatedAt: number;
  /** UTC day the request counters belong to. */
  day: string;
  /** Next 00:00 UTC, when the counters start from zero. */
  resetAt: number;
  networks: ChainNetworkStatus[]; reviews: ChainReviewRow[]; reviewTotal: number; alerts: ChainAlertRow[]; unsavedAlerts: number;
  /**
   * Deposits the risk check holds: those waiting for the owner first, then those being checked, then the owner's freezes of the last
   * 7 days (at most 50 rows); depositCheckTotal counts all that wait for the owner. Absent in the report of an older payment service.
   */
  depositChecks?: ChainDepositCheckRow[]; depositCheckTotal?: number;
  /**
   * Rolled back deposits the owner has not closed and credited provisional ones of networks no longer in the settings first, then those
   * closed in the last 7 days (at most 50 rows); rollbackTotal counts the rolled back ones not closed, on every network, outsideTotal the
   * provisional ones outside the settings. Absent in the report of an older payment service.
   */
  rollbacks?: ChainRollbackRow[]; rollbackTotal?: number; outsideTotal?: number;
  /** The automatic write-off of lost deposits is on (src/shared/chainWriteOff.ts). Absent in an older report. */
  autoWriteOff?: boolean;
  /**
   * MistTrack requests of the deposit check today (UTC day `day`) against mistTrackDailyRequests of the gateway file (null when not set);
   * present while some network checks deposits with MistTrack. Absent in the report of an older payment service.
   */
  depositRiskUsage?: { requests: number; budget: number | null };
  /** Latest sweeps and addresses the issuer froze; added by the sweeper. */
  sweeps?: ChainSweepRow[]; frozen?: ChainFrozenRow[];
  /** Limits the owner changes in the cabinet (chainLimits.ts). Absent in the report of an older payment service. */
  limits?: ChainLimitsStatus;
  /** Player payouts; added by server/chain-gateway/payouts.ts while some network has a payout block or an open payout. */
  payouts?: ChainPayoutStatus;
  /** The owner's notices in Telegram (server/chain-gateway/notices.ts); null: not set up. Absent in the report of an older payment service. */
  telegram?: ChainTelegramStatus | null };

/**
 * Why Telegram did not accept a message (server/chain-gateway/telegram.ts): network (no connection, or something on the way answered),
 * timeout, server (5xx), busy (429), token (401 or 404: the bot token is revoked or wrong), blocked (403: the owner blocked the bot or never
 * started it), chat (no such chat), request (another refusal).
 */
export type ChainTelegramFault = 'network' | 'timeout' | 'server' | 'busy' | 'token' | 'blocked' | 'chat' | 'request';
/** lastSentAt: the last message Telegram accepted; waiting: alerts not sent yet; fault: the last try failed, retryAt is the next one. */
export type ChainTelegramStatus = { lastSentAt: number | null; waiting: number; fault: { cause: ChainTelegramFault; since: number; retryAt: number } | null };
/** Notices that have not reached Telegram for this long are put under attention in the cabinet. */
export const CHAIN_TELEGRAM_ALERT_MS = 15 * 60_000;

export type ChainPayoutState = 'checking' | 'approval' | 'queued' | 'sending' | 'sent' | 'paid' | 'rejected' | 'cancelled' | 'failed';
/**
 * Why no new payout request is accepted on a network: off (gateway or payout block switched off), settings (the payout block was refused,
 * blockDetail says why), signer (no treasury key, a signing fault, or Turnkey refused), kms (a production chain id without the Safe payout
 * module or with a key no remote signer holds, a key file for example), treasury (the key is not the casino wallet's), risk-key (MistTrack without
 * MISTTRACK_API_KEY_FILE), sanctions (no list, an unreadable or an empty one on a production chain id), stopped (a transaction of the
 * casino wallet that is not ours, or a refusal of the remote signer; the owner resumes), safe (Safe mode: the module, the Safe or the payout key on
 * chain do not fit together, blockDetail is the ChainPayoutSafeCause; it lifts by itself once the check passes), mainnet (everything is in order
 * on a production network and the owner has not opened its payouts: CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED; a choice, not a fault, so nothing alarms).
 */
export type ChainPayoutBlock = 'off' | 'settings' | 'withdrawals' | 'signer' | 'kms' | 'treasury' | 'risk-key' | 'sanctions' | 'stopped' | 'safe' | 'mainnet';
/**
 * What the Safe check found (server/chain-gateway/payouts.ts, checkSafe): code (at payout.safe.module there is no payout module v3 of this
 * Safe, token and build), safe (the module belongs to another Safe than payout.treasury), token (it pays another token than the network's
 * payout token), safe-code (no Safe at payout.treasury), delay (the module's delay is not payout.safe.delay), module (the Safe has not enabled the
 * module), payer (the module's payer is not the payout key), owner (the payout key is an owner of the Safe), limits (the module lets out more
 * a day than payout.casinoDailyUnits), paused (the module is paused).
 */
export type ChainPayoutSafeCause = 'code' | 'safe' | 'token' | 'safe-code' | 'delay' | 'module' | 'payer' | 'owner' | 'limits' | 'paused';
/**
 * Safe mode: the pause of the module the payout key sent once after it was found used outside the payment service (payouts.ts, safePause).
 * state: signing (claimed, not sent yet), sent, paused (both providers show the module paused), failed (not built, signed or sent; cause:
 * key, nonce, network, signer, send or restart), late (sent, the module not paused after 10 minutes).
 */
export type ChainPayoutSafePause = { state: 'signing' | 'sent' | 'paused' | 'failed' | 'late'; cause: string | null; txHash: string | null;
  nonce: number | null; at: number };
/**
 * The Safe part of a network's card in Safe mode: the Safe (the treasury), the module, the payout key (sender, its address; null without a
 * signer), the last check (status unchecked, ok, mismatch or outage, with its cause and time, and the next one), and what the module showed
 * last (view, read with the balances): its payer, pause, limits (ledger units and shares in hundredths of a percent) and
 * what is left now for the whole casino: one payout at most (maximum), the casino's day (casinoDay and casinoLeft) and above the reserve
 * (surplus). Null on a network without Safe mode.
 */
export type ChainPayoutSafeStatus = {
  /** The symbol of the coin the module pays; absent from an older payment service, which had USDC only. */
  token?: string;
  safe: string; module: string; sender: string | null;
  check: { status: 'unchecked' | 'ok' | 'mismatch' | 'outage'; cause: ChainPayoutSafeCause | null; at: number | null; nextAt: number | null };
  view: { payer: string | null; paused: boolean | null; at: number;
    limits: { minimum: string; maximum: string; playerDay: string; casinoDay: string; reserve: string; withdrawals: number; singleBps: number;
      playerBps: number; casinoBps: number } | null;
    left: { maximum: string; casinoDay: string; casinoLeft: string; surplus: string } | null } | null;
};
/**
 * Why the next approved payout is not signed now; the payout stays in the queue. limit: a daily limit of money sent is reached;
 * gas-cap: the transfer needs more gas than one payout may use on the network; previous: an earlier transaction of the payout may still run;
 * signer: the remote signer did not answer (the payment service asks again by itself); signer-daily: the own signing server has used up its
 * allowance of 24 hours on this network; safe: the Safe check of Safe mode has not passed yet or the
 * providers did not answer it (asked again by itself).
 */
export type ChainPayoutWait = 'budget' | 'tokens' | 'gas' | 'fee' | 'estimate' | 'gas-cap' | 'factory' | 'nonce' | 'rejected' | 'check' | 'retry' | 'limit' | 'previous'
  | 'payment' | 'deposit' | 'signer' | 'signer-daily' | 'safe';
/** The remote payout signers: Turnkey, or the own signing server (server/payout-signer) kept in reserve for when Turnkey fails. */
export type ChainRemoteSigner = 'turnkey' | 'server';
/**
 * Why a remote signer refused, in the words of Turnkey's API; the own signing server uses the codes that fit it
 * (server/chain-gateway/signing-server.ts). For Turnkey (server/chain-gateway/signer.ts): credentials (HTTP 401, the API key is unknown or revoked), permission (403, the
 * policy does not allow the signature), not-found (404, organization or wallet account), request (another refusal of the request),
 * failed, rejected, consensus (the activity's status), answer (an answer of a shape the service does not accept), mismatch (a signature
 * of another transaction or another key), identity (the API key belongs to another organization or user).
 */
export type ChainSignerRefusal = 'credentials' | 'permission' | 'not-found' | 'request' | 'failed' | 'rejected' | 'consensus' | 'answer' | 'mismatch'
  | 'identity';
/**
 * Why Turnkey did not answer now: network (no connection, a redirect, or a 200 that is not JSON: something on the way answered, such as a
 * proxy or a captive portal), timeout (also HTTP 408), server (5xx), busy (429 or 425), pending (the activity did not finish in time),
 * quota (429 with Turnkey's text about its quota: the signatures of the plan are used up, and waiting a few minutes does not help).
 * Of the own signing server only: clock and path (CHAIN_SERVER_OUTAGE_TEXT), and daily, its allowance of 24 hours on one chain id is used up.
 */
export type ChainSignerOutage = 'network' | 'timeout' | 'server' | 'busy' | 'quota' | 'pending' | 'clock' | 'path' | 'daily';
/**
 * What the own signing server signed on a chain id in the last 24 hours, against its own allowance (server/payout-signer/ledger.ts): the most
 * those transactions can cost, in wei, and their number, one for each nonce.
 */
export type ChainSignerDaily = { feeWei: string; maxFeeWei: string; transactions: number; maxTransactions: number };
/** From this share of the allowance on, in percent, the owner is told that it is running out. */
export const CHAIN_SIGNER_DAILY_NEAR_PERCENT = 80;
/**
 * The payout signer of the casino wallet, one for every network. For Turnkey: its organization, the last weekly check (whoami and a probe
 * signature that can never be mined on every chain id payouts are signed on: probe, chainId being the chain id whose probe failed), a
 * temporary outage (new payouts wait and the service asks again: outage), a refusal (new payouts stop on every network until the owner
 * resumes them: refused; a refusal saved as a stop holds after a restart too) and the chain ids of the check with the time each last
 * passed (chains, absent in an older report). Kept in memory: after a restart the check runs again.
 */
export type ChainPayoutSignerStatus = {
  kind: 'key-file' | 'kms' | ChainRemoteSigner; organizationId: string | null;
  probe: { at: number; ok: boolean; chainId: number | null; organizationName: string | null; cause: string | null } | null;
  outage: { cause: ChainSignerOutage; since: number; retryAt: number } | null;
  refused: { cause: ChainSignerRefusal; at: number } | null;
  chains?: { chainId: number; at: number | null }[];
  /** The allowance of the own signing server by payout network, as it last told it; absent without that server and in an older report. */
  daily?: ({ network: string; at: number } & ChainSignerDaily)[];
  /** The own signing server while Turnkey signs (absent without one and in an older report). */
  standby?: ChainPayoutStandbyStatus | null;
};
/**
 * The reserve signer that does not sign now, checked so the owner learns of a fault before it is needed: its address, the last check (the
 * identity and the same probe signatures as the active signer's; null before the first) and the network coin on its address per payout
 * network, which it needs for gas from the minute the owner switches to it.
 */
export type ChainPayoutStandbyStatus = { kind: 'server'; address: string;
  probe: { at: number; ok: boolean; chainId: number | null; cause: ChainSignerRefusal | ChainSignerOutage | null } | null;
  gas: { network: string; wei: string; lowWei: string; address?: string }[] };
/** Results of the checks: clean, listed, skipped (allowed only on test chain ids) or failed (asked again later, never passes). */
/** absent: the coin keeps no blacklist, so there is nothing to ask. */
export type ChainPayoutCheck = 'clean' | 'listed' | 'skipped' | 'absent' | 'failed';
export type ChainPayoutChecks = { blacklist?: ChainPayoutCheck; sanctions?: ChainPayoutCheck;
  risk?: { score: number; level: string } | 'skipped' | 'failed'; riskError?: string; checkedAt?: number };
/**
 * Why a payout waits for the owner: manual approval required, amount above autoApproveUnits, risk score at or above riskReviewScore, risk check failed, a hold, foreign
 * nonce, a transfer of the payout found on the chain without a record (transfer), a final transaction without the exact transfer (log), a
 * check hit of a payout with signed transactions (address, sanctions, blacklist), or a payout sent and not in a block before its end, which can
 * pay nothing any more (expired): by a payout key the owner has replaced since, or on TRON one the vault would refuse now.
 */
export type ChainPayoutReview = 'manual' | 'amount' | 'risk' | 'risk-failed' | 'hold' | 'foreign' | 'transfer' | 'log' | 'address' | 'sanctions' | 'blacklist'
  | 'expired';
/** What the chain showed that the database did not explain: a transfer to the payout's address, or a final transaction of the payout without it. */
export type ChainPayoutEvidence = { kind: 'transfer' | 'log'; txHash: string; block: number };
/**
 * signed: a transaction of the payout was signed, so the player cannot cancel it and a rejection first checks the chain.
 * cancelRequestedAt: the owner asked to cancel the stuck payout with a transfer of the casino wallet to itself.
 * depositWait: the payout is not signed yet and would need money of a deposit credited at the safe block that is not final yet (or rolled
 * back and not closed by the owner); it goes on by itself once enough deposits are final. Absent in an older report.
 */
export type ChainPayoutRow = { id: string; network: string; playerId: string; token: string; address: string; units: string; state: ChainPayoutState;
  approval: 'auto' | 'owner' | null; review: ChainPayoutReview[]; checks: ChainPayoutChecks; txHash: string | null; endReason: string | null;
  createdAt: number; endedAt: number | null; signed: boolean; evidence: ChainPayoutEvidence | null; cancelRequestedAt: number | null;
  /** Only while waiting for the owner: deposits of the player from this very address, in all, and those whose sender is not known. */
  deposited?: { from: string; total: string; unknown: string };
  depositWait?: boolean; playerName?: string; playerEmail?: string;
  /** While waiting for the owner: an opponent this player keeps winning from (added by the game server). */
  duels?: DuelPair };
export type ChainPayoutNetworkStatus = { id: string; name: string; enabled: boolean; block: ChainPayoutBlock | null; blockDetail: string | null;
  treasury: string | null; signer: 'key-file' | 'kms' | ChainRemoteSigner | null; risk: 'misttrack' | 'testnet-skip' | null; symbol: string;
  /**
   * signer: the stop came from a refusal of the remote signer signerKind (Turnkey when absent) with this code, not from a transaction of the
   * casino wallet (absent in an older report).
   * pause: Safe mode, the payout key's own pause of the module for this stop (absent when none was made).
   */
  stop: { seq: number; reason: string; at: number | null; signer?: ChainSignerRefusal; signerKind?: ChainRemoteSigner;
    pause?: ChainPayoutSafePause } | null;
  wait: { reason: ChainPayoutWait; since: number } | null;
  balances: { tokens: { token: string; units: string }[]; gasWei: string | null; lowGasWei: string | null; checkedAt: number | null };
  /**
   * inflight.payout: the row of the payout in flight itself, so the owner can act on it whatever the list of recent payouts holds.
   * depositWait: queued payouts that wait for deposits to become final (absent in an older report).
   */
  queue: { checking: number; approval: number; queued: number; queuedUnits: string; depositWait?: number;
    inflight: { id: string; nonce: number; attempts: number; txHash: string | null; signedAt: number | null; seenBlock: number | null;
      cancelRequestedAt: number | null; payout: ChainPayoutRow } | null };
  /**
   * Ledger units; the limits are test values until the owner approves them. casinoUsedUnits: requested in rolling 24 hours, money not
   * returned; casinoSentUnits: signed in rolling 24 hours (the daily limit at signing counts these). casinoShareUnits: the owner's share of the
   * day in percent (chainLimits.ts), null without a Safe; casinoDayUnits: what all players may withdraw in 24 hours by it and by every ceiling
   * now, null until the wallet was read. Both absent in an older report.
   */
  limits: { minUnits: string; maxUnits: string; playerDailyUnits: string; casinoDailyUnits: string; autoApproveUnits: string; riskReviewScore: number;
    casinoUsedUnits: string; casinoSentUnits: string; casinoShareUnits?: string | null; casinoDayUnits?: string | null } | null;
  /** Safe mode (absent in an older report). */
  safe?: ChainPayoutSafeStatus | null };
/** The owner's list file: addresses loaded, its modification time and when it was read; error: why it cannot be used now. */
export type ChainSanctionsFileStatus = { configured: boolean; count: number | null; fileAt: number | null; loadedAt: number | null; error: string | null };
export const CHAIN_SANCTIONS_LISTS = ['ofac', 'uk'] as const;
export type ChainSanctionsListId = typeof CHAIN_SANCTIONS_LISTS[number];
/**
 * none: never read; stale: its publisher has not confirmed the copy for maxAgeHours, so payouts wait; unconfirmed: on the way there;
 * frozen: confirmed, but nothing new was published for CHAIN_SANCTIONS_FROZEN_DAYS, which may mean the list moved to another address.
 */
export type ChainSanctionsListState = 'fresh' | 'unconfirmed' | 'frozen' | 'stale' | 'none';
/** Why the last update failed: no answer (unreachable, timeout), an error answer, a document that is not the whole list, an older one, or our database. */
export type ChainSanctionsFault = 'unreachable' | 'timeout' | 'refused' | 'invalid' | 'empty' | 'older' | 'too-large' | 'storage';
export type ChainSanctionsListStatus = { list: ChainSanctionsListId; state: ChainSanctionsListState; count: number | null; published: string | null;
  checkedAt: number | null; staleAt: number | null; fault: ChainSanctionsFault | null };
/** Why check 2 can pass no address on a production chain id (blockDetail of the block sanctions): no official lists, the owner's file, or a stale list. */
export type ChainSanctionsProblem = 'lists' | 'file' | 'stale';
export const CHAIN_SANCTIONS_FROZEN_DAYS = 45;
/** A copy unconfirmed for a third of its allowed age is a warning: two thirds are left to look into it. */
export const chainSanctionsWarnMs = (maxAgeMs: number) => maxAgeMs / 3;

export type ChainPayoutStatus = { networks: ChainPayoutNetworkStatus[]; approvals: ChainPayoutRow[]; approvalTotal: number; recent: ChainPayoutRow[];
  /** The owner's own list file and the official lists (absent in an older report and when the settings name none). */
  sanctions: ChainSanctionsFileStatus & { lists?: ChainSanctionsListStatus[] };
  /** The signer of the casino wallet; null without one (absent in an older report). */
  signer?: ChainPayoutSignerStatus | null };
/** A Turnkey outage this long gets a warning: payouts keep waiting and the service keeps asking. */
export const CHAIN_SIGNER_WAIT_ALERT_MS = 15 * 60_000;

const DAY_MS = 24 * 3600_000;
export const chainUtcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const chainResetAt = (ms: number) => (Math.floor(ms / DAY_MS) + 1) * DAY_MS;

/** The report when the payment service has no gateway store. */
export function chainStatusDisabled(now: number): ChainGatewayStatus {
  return { enabled: false, generatedAt: now, day: chainUtcDay(now), resetAt: chainResetAt(now), networks: [], reviews: [], reviewTotal: 0, alerts: [], unsavedAlerts: 0 };
}

export const CHAIN_ALERT_LEVEL: Record<ChainAlertCode, ChainAlertLevel> = {
  halt: 'critical', address: 'critical', 'set-aside-stuck': 'critical', review: 'critical', dropped: 'critical', 'deposit-held': 'warning',
  'deposit-check': 'warning', 'risk-budget-90': 'warning', 'risk-budget-100': 'critical', 'deposit-rollback': 'critical', 'deposit-finality': 'warning',
  'sanctions-late': 'warning', 'sanctions-stale': 'critical', 'sanctions-removed': 'warning',
  'budget-80': 'warning', 'budget-100': 'warning', poll: 'warning', search: 'warning', safety: 'warning', 'skipped-retry': 'warning',
  'set-aside': 'warning', confirm: 'warning', 'confirm-slow': 'warning',
  resume: 'info',
  'sweep-factory': 'critical', 'sweep-frozen': 'critical', 'sweep-token': 'critical', 'sweep-gas-empty': 'critical', 'sweep-key': 'critical',
  'sweep-rejected': 'critical', 'sweep-signer': 'critical', 'sweep-refused': 'critical', 'sweep-unknown': 'critical', 'sweep-emptied': 'critical',
  'sweep-hold-moved': 'critical', 'sweep-sweeper': 'critical', 'sweep-held': 'warning',
  'sweep-gas-low': 'warning', 'sweep-blocked': 'warning', 'sweep-fee': 'warning', 'sweep-stuck': 'warning', 'sweep-reverted': 'warning', 'sweep-receipt': 'warning',
  'sweep-estimate': 'warning', 'sweep-short': 'warning', 'sweep-unmatched': 'warning', 'sweep-step': 'warning', 'sweep-reconcile': 'warning',
  'sweep-unfrozen': 'info',
  'payout-settings': 'critical', 'payout-factory': 'critical', 'payout-signer': 'critical', 'payout-key': 'critical', 'payout-hit': 'critical',
  'payout-tokens': 'critical', 'payout-gas-empty': 'critical', 'payout-rejected': 'critical', 'payout-reverted': 'critical', 'payout-log': 'critical',
  'payout-approval': 'warning', 'payout-check': 'warning', 'payout-risk': 'warning', 'payout-gas-low': 'warning', 'payout-fee': 'warning',
  'payout-found': 'critical',
  'payout-estimate': 'warning', 'payout-stuck': 'warning', 'payout-receipt': 'warning', 'payout-step': 'warning', 'payout-limit': 'warning',
  'payout-provider': 'warning', 'payout-hit-wait': 'warning', 'payout-call': 'warning', 'payout-signer-wait': 'warning', 'payout-standby': 'warning', 'payout-safe': 'critical',
  'payout-signer-daily': 'critical', 'payout-signer-daily-near': 'warning',
  'payout-safe-pause': 'critical', 'payout-safe-owner': 'critical',
  'payout-resume': 'info', 'payout-cancelled': 'info', 'limit-changed': 'warning', 'balance-credit': 'warning',
  'writeoff-auto': 'warning', 'writeoff-owner': 'critical', 'writeoff-burst': 'critical',
  'casino-request': 'warning', 'casino-cancelled': 'info', 'casino-slow': 'warning', 'casino-paid': 'info', 'casino-outflow': 'critical',
  'provider-spare': 'warning', 'provider-back': 'info', 'provider-down': 'critical', 'provider-spare-bad': 'warning', 'payout-slow': 'warning',
  'service-restarted': 'warning', 'service-failing': 'critical',
};

/**
 * The owner's Telegram gets every alert at once, except these: the number is how many repeats within one UTC day it takes (a failed step
 * is usually a passing hiccup of a provider), 0 keeps the alert in the cabinet only (budget-100, set-aside-stuck and payout-approval
 * follow when the owner is needed).
 */
export const CHAIN_ALERT_TELEGRAM_AFTER: Partial<Record<ChainAlertCode, number>> = {
  poll: 3, search: 3, safety: 3, 'skipped-retry': 3, confirm: 3, 'deposit-check': 3, 'deposit-finality': 3, 'sweep-step': 3, 'payout-step': 3,
  'provider-spare-bad': 2, 'budget-80': 0, 'set-aside': 0, 'payout-risk': 0,
};

/**
 * Alerts that tell one event each: raised again for the same subject, they tell a new one (a payout back to the owner, a signer that failed
 * again after it was resumed or restarted, one more restart of the service). Every other alert tells a condition that is raised again while it holds.
 */
export const CHAIN_ALERT_EVENTS: readonly ChainAlertCode[] = ['payout-approval', 'payout-signer', 'sweep-signer', 'sanctions-removed', 'service-restarted', 'service-failing'];

/** The parts of the payment service that may hang (server/payments/index.ts), for the owner. */
const CHAIN_SERVICE_PART_TEXT: Record<string, string> = { games: 'перевод денег в игры', events: 'сообщения игровому серверу', deposits: 'поиск пополнений', checks: 'проверка пополнений',
  journal: 'запись журнала', sweeps: 'сбор', payouts: 'выводы', notices: 'сообщения владельцу', sanctions: 'санкционные списки', casino: 'вывод денег казино' };

export const CHAIN_TELEGRAM_FAULT_TEXT: Record<ChainTelegramFault, string> = {
  network: 'нет связи с Telegram', timeout: 'Telegram не отвечает', server: 'ошибка на стороне Telegram', busy: 'Telegram просит подождать',
  token: 'токен бота отозван или неверен, замени файл CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE и перезапусти платёжный сервис',
  blocked: 'бот заблокирован или не запущен, открой чат с ботом и нажми «Запустить»',
  chat: 'чат не найден, проверь telegram.chatId в настройках шлюза и нажми «Запустить» в чате с ботом',
  request: 'Telegram отклонил сообщение, подробности в журнале платёжного сервиса',
};
/** One line about the owner's Telegram notices for the cabinet; null for the report of an older payment service. */
export function chainTelegramText(telegram: ChainTelegramStatus | null | undefined, date: (at: number) => string): string | null {
  if (telegram === undefined) return null;
  if (telegram === null) return 'Уведомления в Telegram не настроены: о событиях шлюза можно узнать только здесь.';
  const last = telegram.lastSentAt === null ? 'Сообщений в Telegram ещё не было.' : `Последнее сообщение в Telegram: ${date(telegram.lastSentAt)}.`;
  return telegram.fault ? `Уведомления в Telegram не доходят с ${date(telegram.fault.since)}: ${CHAIN_TELEGRAM_FAULT_TEXT[telegram.fault.cause] ?? 'причина в журнале платёжного сервиса'}. `
    + `Ждут отправки: ${telegram.waiting}, следующая попытка ${date(telegram.fault.retryAt)}. ${last}`
    : `Уведомления приходят владельцу в Telegram. ${last}`;
}

export const CHAIN_USAGE_LABELS: Record<ChainUsageKind, string> = {
  search: 'поиск по нажатию', safety: 'страховка', retry: 'отложенные блоки', receipt: 'подтверждения', head: 'высота блока', chain: 'проверка сети',
  sweep: 'сбор', payout: 'вывод', again: 'повторы и запасной узел',
};

/** The same thresholds as the sweeper's alerts (FEE_ALERT_MS and STUCK_ALERT_MS in server/chain-gateway/sweeps.ts). */
export const CHAIN_SWEEP_FEE_ALERT_MS = 6 * 3600_000, CHAIN_SWEEP_STUCK_MS = 3600_000;
/** A retry wait this long is a failing step, not a passing provider hiccup: the cabinet lists it under attention. */
export const CHAIN_SWEEP_RETRY_ALERT_MS = 30 * 60_000;
/** Freezes, emptied addresses and foreign transactions of the gas payer stay under attention this long; older ones only in the lists. */
const RECENT_MS = 7 * 24 * 3600_000;

/** Why no new sweep starts, in the cabinet card; the wording follows the advice of the matching alerts. */
export const CHAIN_SWEEP_WAIT_TEXT: Record<ChainSweepWaitReason, string> = {
  amount: 'Сбор начнётся, когда наберётся сумма или перевод пролежит срок из настроек. Адрес, деньги на котором не окупают свою долю комиссии (maxFeeShareBps), '
    + 'ждёт без срока и в сумму не входит: он уйдёт в сбор, когда газ подешевеет или на него придёт больше денег.',
  fee: 'Комиссия сети выше предела из настроек. Сбор начнётся сам, когда она снизится.',
  gas: 'На адресе оплаты комиссий не хватает монеты сети. Пополни адрес, сбор продолжится сам.',
  budget: 'Израсходовано 90% суточного предела запросов. Новый сбор начнётся после 03:00 по Москве, начатый идёт дальше.',
  factory: 'Проверка фабрики и провайдеров не пройдена. Сверь настройки сети. Проверка раз в час.',
  sweeper: 'Фабрика не принимает сбор от адреса оплаты комиссий сервера. Если сборщика в фабрике сменили, потому что ключ сервера утерян или утёк, '
    + 'укажи в настройках шлюза адрес и ключ нового сборщика. Если ключ сервера заменили намеренно, отправь из кошелька казино вызов setSweeper '
    + 'фабрики с адресом сервера. Что именно указано в фабрике, сказано в уведомлении шлюза. Проверка раз в час, газ не тратится.',
  estimate: 'Сбор требует подозрительно много газа. Проверка через час.',
  reverted: 'Последняя транзакция откатилась. Новая попытка через 6 часов, если фабрика по-прежнему принимает сбор от адреса оплаты комиссий сервера.',
  rejected: 'Провайдеры отвергли транзакцию. Повтор через 6 часов.',
  signer: 'Подпись не прошла самопроверку. Нужен разбор и перезапуск платёжного сервиса.',
  off: 'Новые сборы выключены в настройках сети. Начатый сбор доводится до конца.',
  retry: 'Шаг сбора не выполнен, повтор через минуту. Если так больше 30 минут, проверь провайдеров сети.',
};
/** A wait reason of a newer payment service that this cabinet does not know yet. */
export const CHAIN_SWEEP_WAIT_FALLBACK = 'Новый сбор пока не начинается. Причина в «Событиях сетей» ниже.';

/** Why the price of an open sweep cannot be raised (alert sweep-blocked): the cause in the title, then what to do. */
const SWEEP_BLOCKED_CAUSE: Record<string, readonly [string, string]> = {
  signer: ['ключ оплаты комиссий не загружен', 'Чтобы цена повышалась, укажи файл ключа (CHAIN_GATEWAY_GAS_KEY_FILE) и перезапусти платёжный сервис.'],
  payer: ['транзакцию подписал прежний адрес оплаты комиссий', 'Чтобы цена повышалась, верни прежние gasPayer и ключ до конца этого сбора.'],
  settings: ['настройки сети изменились после подписи (фабрика, номер сети, вид транзакции или монета)',
    'Чтобы цена повышалась, верни прежние значения до конца этого сбора.'],
  build: ['замену не удалось собрать', 'Нужен разбор журнала платёжного сервиса.'],
  removed: ['в настройках сети нет блока сбора (sweep)', 'Начатый сбор всё равно доводится до конца. Чтобы цена могла повышаться, верни блок sweep, можно с enabled: false.'],
};

/** The provider in the genitive case, as the alert texts use it. */
export const CHAIN_ROLE_TEXT: Record<ChainProviderRole, string> = { primary: 'основного провайдера', secondary: 'второго провайдера' };

export const CHAIN_HALT_TEXT: Record<ChainHaltKind, { title: string; advice: string }> = {
  'chain-id': { title: 'Провайдер отвечает данными другой сети.',
    advice: 'Проверь адреса провайдеров в настройках сети. Пока адрес неверный, после возобновления сеть остановится снова.' },
  'log-range': { title: 'Провайдер вернул перевод вне запрошенных блоков.',
    advice: 'Замени провайдера или дождись исправления у него, затем возобнови сеть.' },
  'receipt-mismatch': { title: 'Провайдеры по-разному описывают один перевод.',
    advice: 'Сверь перевод в обозревателе блоков. Если ошибается провайдер, замени его. Пока спорный перевод в очереди, после возобновления сеть остановится снова.' },
  unknown: { title: 'Сеть остановлена.', advice: 'Причина в подробностях. Разберись в ней, затем возобнови сеть.' },
};

/** Why a deposit waits for the owner, in the cabinet list. */
export const CHAIN_DEPOSIT_HOLD_TEXT: Record<ChainDepositCheckCause, string> = {
  score: 'Оценка риска отправителя не ниже порога сети.',
  'no-answer': 'MistTrack не ответил за час.',
  settings: 'Сети, монеты или адреса перевода нет в настройках шлюза, или настройки сети не позволяют проверить отправителя.',
  mint: 'Отправителя нет: монеты выпущены прямо на адрес игрока, обычно при переводе из другой сети. Проверить отправителя в MistTrack нельзя.',
};
/**
 * The cabinet's reading of the code a no-answer hold keeps (error): no MistTrack request was left for the deposit within its hour. Other
 * codes come from MistTrack or the request itself and are shown as they are.
 */
export const CHAIN_DEPOSIT_NO_REQUEST_TEXT: Record<string, string> = {
  budget: 'Суточный лимит запросов к MistTrack (mistTrackDailyRequests) исчерпан.',
  'no-budget': 'В файле настроек шлюза нет суточного лимита запросов к MistTrack (mistTrackDailyRequests).',
  queue: 'Очередь проверки не дошла до этого пополнения за час.',
  share: 'Игрок сегодня пополнял со слишком многих разных кошельков: его доля проверок MistTrack за сутки кончилась.',
};
/**
 * What «Заморозить» does to this deposit, for the confirmation in the cabinet. A transfer a sweep already moved (swept) is in the casino
 * wallet, not on the address, and sweeps of the address go on; one a sweep already sent to the network moves (sweeping) goes there when
 * that sweep is mined, which cannot be undone. Otherwise the money stays on the address, and what is credited to the player on the same
 * address and token is never collected (uncollectedUnits): the casino covers it. A transfer to the player's current address gives the
 * player a new one, on every network that shows the same address; on a network out of the settings (configured false) once it is back.
 * On an address replaced before no new address is given. Without the fields (an older report) only the general rule is said.
 * money formats ledger units as dollars.
 */
export function chainDepositFreezeText(r: Pick<ChainDepositCheckRow, 'swept' | 'sweeping' | 'addressReplacedAt' | 'uncollectedUnits'>,
  date: (at: number) => string, money: (units: string) => string, configured = true): string {
  const where = r.swept
    ? 'Решение окончательное: пополнение не зачислится игроку. Деньги этого перевода уже в кошельке казино: сбор перенёс их туда раньше, '
      + 'чем перевод нашёлся. Сбор с адреса по этой монете продолжится.'
    : r.sweeping
      ? 'Решение окончательное: пополнение не зачислится игроку. Деньги этого перевода переносит в кошелёк казино сбор, который уже отправлен '
        + 'в сеть, раньше чем перевод нашёлся. Отменить отправленный сбор нельзя. После него адрес собирается по этой монете как обычно.'
      : 'Решение окончательное: пополнение не зачислится игроку, а деньги останутся на его адресе пополнения. Адрес не будет собираться '
        + 'в кошелёк казино по этой монете.';
  const cost = r.uncollectedUnits !== undefined && BigInt(r.uncollectedUnits) > 0n
    ? ` Уже зачислено игроку и не будет собрано: ${money(r.uncollectedUnits)} USD, это покроет казино.` : '';
  const address = r.addressReplacedAt === undefined ? ''
    : r.addressReplacedAt === null
      ? configured ? ' Игрок получит новый адрес пополнения во всех сетях, где касса показывала этот адрес, и касса будет показывать только новый.'
        : ' Игрок получит новый адрес пополнения: в других сетях, где касса показывала этот адрес, сразу, а в этой сети, когда она вернётся в настройки.'
      : ` Этот адрес игрока уже заменён ${date(r.addressReplacedAt)}, новый адрес из-за этой заморозки не выдаётся.`;
  return where + cost + address;
}
/** What became of a deposit that rolled back after the safe block, or waits because its network left the settings, in the cabinet's list. */
/** A lost deposit the automatic write-off could not take in time. */
const LATE_TEXT = `Автоматическое списание не прошло за ${AUTO_WRITE_OFF_LATE_MS / 3_600_000} часа после срока: у игрока всё время шёл раунд, деньги были в пути или сервис не отвечал.`;

export function chainRollbackText(r: Pick<ChainRollbackRow, 'deposit' | 'state' | 'cause' | 'takenUnits' | 'returnedAt' | 'auto' | 'autoAt' | 'ownerNeeded'>): string {
  const how = r.auto ? ' автоматически' : '';
  const closed = r.returnedAt ? ` Пополнение списали${how}, а потом вернули деньги игроку.` : r.deposit !== 'credited' || r.takenUnits === undefined ? ' Разбор завершён.'
    : r.takenUnits === null ? ' Разбор завершён без списания.' : ` Пополнение списано${how}, разбор завершён.`;
  if (r.cause === 'settings') {
    const why = 'Сети этого пополнения больше нет в настройках шлюза, поэтому его окончательное подтверждение больше не проверяется. Пополнение было зачислено игроку.';
    return why + (r.state === 'resolved' ? closed : ' Сервис ничего не списал, выводы игрока ждут, пока разбор не завершён.');
  }
  const what = r.deposit === 'credited' ? 'Пополнение было зачислено игроку.' : r.deposit === 'frozen' ? 'Пополнение заморожено и не зачислялось.'
    : 'Пополнение не зачислено и само уже не зачислится.';
  if (r.state === 'resolved') return what + closed;
  if (r.deposit !== 'credited') return what;
  // The automatic write-off (src/shared/chainWriteOff.ts): when it comes, or why it leaves this one to the owner.
  const auto = typeof r.autoAt === 'number' ? ' Он спишет пополнение и выигрыш на нём сам в указанное время, если до этого ты не завершишь разбор.'
    : r.ownerNeeded === 'choice' ? ' Само оно не списывается: у игрока есть свои деньги, и выиграно вперемешку с ними. Выбери, что списать.'
    : r.ownerNeeded === 'failed' ? ` Автоматическое списание не прошло ${AUTO_WRITE_OFF_TRIES} раза подряд, спиши сам: форма назовёт причину, если списать нельзя.`
    : r.ownerNeeded === 'late' ? ` ${LATE_TEXT} Спиши сам: форма назовёт причину, если списать нельзя.`
    : r.ownerNeeded === 'burst' ? ` Само оно не списывается: в этой сети пропало сразу больше ${AUTO_WRITE_OFF_BURST} пополнений. Проверь провайдеров сети.` : '';
  return what + (auto ? ' Сервис пока ничего не списал.' + auto + ' Выводы игрока ждут.' : ' Сервис ничего не списал, выводы игрока ждут, пока разбор не завершён.');
}
/** A written-off deposit the owner can give back: something was debited for it and nothing came back yet. An older report cannot tell. */
export const chainRollbackReturnable = (r: Pick<ChainRollbackRow, 'state' | 'takenUnits' | 'returnedAt'>) =>
  r.state === 'resolved' && r.returnedAt === null && BigInt(r.takenUnits ?? 0) > 0n;
/** What giving a written-off deposit back does, for the confirmation in the cabinet. */
export const CHAIN_ROLLBACK_RETURN_TEXT = 'Возвращай, если перевод всё-таки пришёл или списание было ошибкой: проверь транзакцию в обозревателе блоков. Игрок получит ровно '
  + 'столько, сколько было списано, один раз. Деньги возьмутся из свободного резерва казино. Отменённые заявки на вывод не восстановятся, игрок создаст новую.';
/** What closing the review without a debit does, for the confirmation in the cabinet: it depends on whether the player has the money. */
export function chainRollbackCloseText(r: Pick<ChainRollbackRow, 'deposit'>): string {
  return r.deposit === 'credited' ? 'Закрывай без списания, только если деньги всё-таки дошли: проверь транзакцию в обозревателе блоков. Пополнение и выигрыш на нём '
      + 'останутся у игрока, а его выводы пойдут дальше. Если перевода в сети нет, вернись в список и нажми «Списать и закрыть».'
    : 'Игроку это пополнение не зачислено, списывать нечего. Проверь транзакцию в обозревателе блоков. Деньги никуда не двигаются, пополнение уйдёт из списка.';
}
/** Above the calculation of the write-off in the cabinet. */
export const CHAIN_WRITE_OFF_TEXT = 'Сначала проверь транзакцию в обозревателе блоков: списывай, только если перевода в сети нет. Его деньги остались у игрока в кошельке. '
  + 'Списание, отмена вывода и закрытие разбора проходят одним действием. Если игрок в это время играет, сумма пересчитается в момент списания.';

/**
 * What «Зачислить» does, for the confirmation in the cabinet: the general rule, and for a transfer to an address and token another frozen
 * deposit keeps out of sweeps (addressFrozen) that its money is never collected either: the casino covers it.
 */
export function chainDepositCreditText(r: Pick<ChainDepositCheckRow, 'addressFrozen' | 'units' | 'token'>, money: (units: string) => string): string {
  return 'Пополнение пойдёт обычным путём: сумма зачислится на баланс игрока, а если она меньше минимума, добавится к накоплению до минимума. '
    + 'Отменить зачисление нельзя.'
    + (r.addressFrozen ? ` Адрес этого перевода не собирается по этой монете из-за замороженного пополнения, поэтому сбор не возьмёт и эти `
      + `${money(r.units)} ${r.token}: их покроет казино.` : '');
}
/**
 * The line of a frozen deposit's card: what the freeze did to the money and to the player's address. The new address is reported when it
 * was written (newAddressAt); until then the player gets it when the network is back in the settings, or when the player next opens the
 * cashier if the network is configured again (configured).
 */
export function chainDepositFrozenText(r: Pick<ChainDepositCheckRow, 'swept' | 'sweeping' | 'addressReplacedAt' | 'addressReplacedByThis' | 'newAddressAt' | 'decidedAt'>,
  date: (at: number) => string, configured = true): string {
  const at = r.decidedAt === null ? 'Заморожено.' : `Заморожено ${date(r.decidedAt)}.`;
  const money = r.swept ? ' Пополнение не зачислится. Его деньги уже в кошельке казино: сбор перенёс их раньше, чем перевод нашёлся.'
    : r.sweeping ? ' Пополнение не зачислится. Его деньги переносит в кошелёк казино сбор, отправленный раньше, чем перевод нашёлся.'
      : ' Пополнение не зачислится, адрес не собирается по этой монете.';
  const written = r.newAddressAt === undefined ? r.addressReplacedAt : r.newAddressAt;
  const address = r.addressReplacedAt === undefined || r.addressReplacedAt === null ? ''
    : !r.addressReplacedByThis ? ` Адрес был заменён раньше, ${date(r.addressReplacedAt)}, после другой заморозки.`
      : typeof written === 'number' ? ` Игрок получил новый адрес пополнения ${date(written)}.`
        : configured ? ' Игрок получит новый адрес, когда откроет кассу.' : ' Игрок получит новый адрес, когда сеть вернётся в настройки.';
  return at + money + address;
}
/**
 * A held deposit on an address of the player replaced before: the owner should know it. The transfer came to an old address only when it
 * was found after the replacement (foundAt, or createdAt in an older report); an earlier one went to the current address of the time.
 */
export function chainDepositOldAddressText(r: Pick<ChainDepositCheckRow, 'state' | 'addressReplacedAt' | 'foundAt' | 'createdAt'>,
  date: (at: number) => string): string {
  if (r.state === 'frozen' || typeof r.addressReplacedAt !== 'number') return '';
  return (r.foundAt ?? r.createdAt) > r.addressReplacedAt ? `Перевод пришёл на старый адрес игрока, заменённый ${date(r.addressReplacedAt)}.`
    : `Адрес этого перевода заменён ${date(r.addressReplacedAt)} после другой заморозки.`;
}
/**
 * Money credited to players that lies on addresses a frozen deposit keeps out of sweeps: the casino covers it from its own money.
 * money formats ledger units as dollars.
 */
export function chainStrandedText(stranded: { units: string; addresses: number }, money: (units: string) => string): string {
  if (stranded.addresses === 0) return 'нет денег, которые сбор не возьмёт.';
  return `${money(stranded.units)} USD на адресах с замороженными пополнениями: ${stranded.addresses}. Сбор их не возьмёт, `
    + 'казино покрывает эту сумму из своих денег. Учитывай её при сверке кошелька казино.';
}
/** What to do about a held deposit, by its cause; the alert deposit-held and the cabinet list end with it. */
const DEPOSIT_HOLD_ADVICE: Record<ChainDepositCheckCause, string> = {
  score: 'Проверь отправителя в обозревателе блоков и MistTrack, затем на «Главной» кабинета зачисли пополнение или заморозь его.',
  'no-answer': 'Проверь ключ MistTrack (MISTTRACK_API_KEY_FILE) и доступ к сервису. Пополнение само не зачислится: реши на «Главной» кабинета.',
  settings: 'Верни сеть, монету и адрес в настройки шлюза или исправь в них блок depositRisk. Заморозить пополнение можно сразу, зачислить можно, '
    + 'когда сеть, монета и адрес есть в настройках. Реши на «Главной» кабинета.',
  mint: 'Найди в обозревателе блоков исходный перевод в другой сети и проверь его отправителя в MistTrack, затем на «Главной» кабинета '
    + 'зачисли пополнение или заморозь его.',
};
/** Advice for a no-answer hold whose code says no request was left, instead of the advice about the key. */
const DEPOSIT_NO_REQUEST_ADVICE: Record<string, string> = {
  budget: 'Если тариф MistTrack позволяет, подними mistTrackDailyRequests в файле настроек шлюза и перезапусти платёжный сервис. Пополнение само '
    + 'не зачислится: реши на «Главной» кабинета.',
  'no-budget': 'Добавь mistTrackDailyRequests в файл настроек шлюза и перезапусти платёжный сервис. Пополнение само не зачислится: реши '
    + 'на «Главной» кабинета.',
  share: 'Один игрок может занять не больше четверти суточных проверок, чтобы их хватило остальным. Пополнение само не зачислится: реши на «Главной» кабинета.',
  queue: 'Переводов на проверку больше, чем запросов к MistTrack за шаг. Пополнение само не зачислится: реши на «Главной» кабинета.',
};

const REVIEW_CAUSE: Record<string, string> = {
  ledger: 'Журнал отказал в зачислении.', currency: 'Монета не в долларах.', amount: 'Сумма больше предела журнала.',
  casino: 'Перевод пришёл с адреса казино (кошелёк казино, адрес оплаты комиссий или фабрика), например вывод на адрес пополнения. Такой перевод сам не зачисляется.',
  rollback: 'Перевод пропал из сети после отката блока, пока ждал проверки отправителя или накопления до минимума. Он не зачислен и сам не зачислится.',
};

const count = (value: unknown) => String(value ?? 0).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
const moscow = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
/** «18.12, 15:40 по Москве» of a saved time. */
const moscowTime = (value: unknown) => Number.isFinite(Number(value)) && value !== undefined ? moscow.format(Number(value)) + ' по Москве' : 'неизвестного времени';
/** «18.12.2026» of a UTC day. */
const day = (value: string) => /^\d{4}-\d\d-\d\d$/.test(value) ? value.split('-').reverse().join('.') : 'неизвестной даты';

const SANCTIONS_LIST_NAME: Record<ChainSanctionsListId, string> = { ofac: 'OFAC (США)', uk: 'Великобритании' };
const sanctionsListName = (list: unknown) => SANCTIONS_LIST_NAME[list as ChainSanctionsListId] ?? 'из настроек';
const SANCTIONS_FAULT_TEXT: Record<ChainSanctionsFault, string> = {
  unreachable: 'сайт издателя недоступен', timeout: 'сайт издателя не успевает отдать файл', refused: 'сайт издателя отказал в файле',
  invalid: 'файл пришёл не целиком или в другом виде', empty: 'в файле нет ни одного адреса кошелька', older: 'сайт отдаёт файл старше сохранённого',
  'too-large': 'файл больше допустимого размера', storage: 'база платёжного сервиса не сохранила новую копию',
};
const sanctionsFaultText = (fault: unknown) => SANCTIONS_FAULT_TEXT[fault as ChainSanctionsFault] ?? 'загрузка ещё не прошла';

/**
 * A native-coin amount (ETH, POL, BNB) from wei, written like the dollar amounts of the cabinet: a decimal comma and the whole part
 * grouped by non-breaking spaces. From 0.001 at most six decimals, below it three significant digits, so a real fee of a fraction
 * of a gwei never reads as 0; only 0 wei is '0'. Rounded half up; up for an amount the owner must have at least (a need, a threshold),
 * down for a balance said to be below such an amount: the balance then always prints lower than the amount, never equal.
 */
export function chainNativeAmount(wei: unknown, round: 'half' | 'up' | 'down' = 'half'): string {
  const text = String(wei ?? '');
  if (!/^[0-9]{1,78}$/.test(text)) return '0';
  const value = BigInt(text);
  if (value === 0n) return '0';
  const scale = value >= 10n ** 15n ? 12 : Math.max(0, text.replace(/^0+/, '').length - 3), unit = 10n ** BigInt(scale);
  const shown = round === 'up' ? (value + unit - 1n) / unit : round === 'down' ? value / unit : (value + unit / 2n) / unit;
  const decimals = 18 - scale, base = 10n ** BigInt(decimals);
  const fraction = (shown % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return count(shown / base) + (fraction ? ',' + fraction : '');
}

/**
 * When a new sweep starts, for the card of a network with sweeping on and no sweep open (decide and select in
 * server/chain-gateway/sweeps.ts): a token waits for its amount or for the age of its oldest transfer, and only addresses whose amount
 * pays its own share of the fee together with a part of the transaction's own cost go; smaller amounts have no deadline. The date only
 * while it is ahead.
 */
export function chainSweepRule(sweep: ChainSweepNetworkStatus, now: number, money: (units: string) => string, date: (ms: number) => string): string {
  const oldest = Math.min(...sweep.waiting.map(t => t.oldestAt ?? Infinity)), due = oldest + sweep.maxWaitHours * 3600_000;
  return `Сбор начнётся при ${money(sweep.batchUnits)} USD по одной монете или через ${count(sweep.maxWaitHours)} ч после перевода`
    + (Number.isFinite(due) && due > now ? ` (для самого старого перевода это ${date(due)})` : '')
    + '. Сумма и срок считаются только по адресам, которые окупают свою долю комиссии вместе с частью платы за саму транзакцию.';
}

const SWEEP_FACTORY_CAUSE: Record<string, string> = {
  'chain-id': 'провайдер отвечает данными другой сети',
  factory: 'по адресу фабрики нет нашего контракта или в нём другой кошелёк казино',
  legacy: 'фабрика в настройках старой сборки: сбор с неё может запустить кто угодно',
  forwarder: 'логика адресов игроков у фабрики не совпадает с проверенной',
};

/** What to do about a factory of the build before 17.12.2026 (alerts sweep-factory and payout-factory with cause legacy). */
const LEGACY_FACTORY_ADVICE = 'Разверни новую фабрику, в которой сбор запускают только сервер и кошелёк казино, и укажи её адрес в настройках сети. '
  + 'Адреса пополнения игроков в этой сети станут новыми, поэтому запускай платёжный сервис с новой платёжной базой: в старой касса скроет сеть '
  + 'от игроков с записанными адресами. Пополнения ищутся и зачисляются как обычно, проверка раз в час.';

/** «0x12ab…cdef, запись 3» from the transfer key network:transaction:log. */
export function shortDeposit(key: unknown) {
  const [, tx = '', log = ''] = String(key ?? '').split(':');
  const hash = tx.length > 12 ? tx.slice(0, 6) + '…' + tx.slice(-4) : tx;
  return log ? `${hash}, запись ${log}` : hash;
}

/** Title and advice of one saved alert, in Russian, from its code and parameters, in the words of its network. */
export function chainAlertText(alert: ChainAlertRow, networkName: string, money: (units: string) => string): { title: string; advice: string } {
  const { title, advice } = alertText(alert, networkName, money);
  return { title: inNetworkWords(alert.network, title), advice: inNetworkWords(alert.network, advice) };
}
function alertText(alert: ChainAlertRow, networkName: string, money: (units: string) => string): { title: string; advice: string } {
  const p = alert.params ?? {}, name = networkName || alert.network;
  const text = (key: string) => String(p[key] ?? '');
  const role = CHAIN_ROLE_TEXT[text('role') as ChainProviderRole] ?? 'провайдера', node = text('role') === 'primary' ? 'основной узел' : 'второй узел';
  switch (alert.code) {
    case 'halt': {
      const halt = CHAIN_HALT_TEXT[text('kind') as ChainHaltKind] ?? CHAIN_HALT_TEXT.unknown;
      return { title: `Сеть ${name} остановлена. ${halt.title}`,
        advice: `${halt.advice} Пополнения в этой сети не ищутся и не зачисляются до возобновления.` };
    }
    case 'resume': return { title: `Сеть ${name} возобновлена владельцем.`, advice: `Что проверено: ${text('reason')}` };
    case 'address': return { title: `Сеть ${name}: адреса пополнения скрыты от игроков.`,
      advice: 'Фабрика адресов в настройках сети больше не выводит записанные адреса. Верни прежнюю фабрику или перенеси адреса.' };
    case 'budget-80': return { title: `Сеть ${name}: израсходовано 80% суточного предела запросов ${role}, ${count(p.used)} из ${count(p.budget)}.`,
      advice: 'Поиск пока идёт как обычно. При 100% он замедлится до 03:00 по Москве.' };
    case 'budget-100': return { title: `Сеть ${name}: суточный предел запросов ${role} исчерпан, ${count(p.used)} из ${count(p.budget)}.`,
      advice: 'До 03:00 по Москве поиск по нажатию идёт раз в 15 минут. Подтверждения, страховка и зачисления идут как обычно. '
        + 'Если так каждый день, подними предел в настройках или тариф провайдера.' };
    case 'provider-spare': return { title: `Сеть ${name}: ${node} не отвечает, касса работает через запасной.`,
      advice: 'Делать ничего не нужно: пополнения и выводы идут как обычно, каждый ответ по-прежнему сверяется у двух узлов. Касса сама вернётся к прежнему '
        + 'узлу, когда он ответит. Если это повторяется, проверь у его компании оплату и предел запросов.' };
    case 'service-restarted': case 'service-failing': {
      const parts = text('parts').split(',').filter(Boolean).map(part => CHAIN_SERVICE_PART_TEXT[part] ?? part).join(', '), hung = text('ending') === 'repair';
      const kept = 'Начатые переводы продолжаются с того же места, второй раз ничего не отправляется.';
      if (alert.code === 'service-restarted') return { title: hung ? 'Касса перестала работать и перезапустилась сама.' : 'Касса неожиданно остановилась и сразу запустилась снова.',
        advice: `Делать ничего не нужно. ${hung ? `Не работало: ${parts}.` : 'Так бывает, если программа замерла целиком, ей не хватило памяти или сервер отключился.'} ${kept}` };
      return { title: `Касса останавливается раз за разом: за сутки ${count(p.times)}.`,
        advice: `${hung ? `Последний раз не работало: ${parts}. ` : ''}Перезапуск помогает ненадолго, нужен разработчик: причина в журнале платёжного сервиса. ${kept} `
          + 'Если перестанет работать ещё раз, сама она перезапустится не раньше чем через 6 часов.' };
    }
    case 'provider-back': return { title: `Сеть ${name}: ${node} снова отвечает, касса вернулась к нему.`, advice: 'Делать ничего не нужно.' };
    case 'provider-down': return { title: `Сеть ${name}: ${node}${Number(p.spare) ? ' и его запасной не отвечают' : ' не отвечает'} уже ${count(p.minutes)} мин.`,
      advice: 'Пополнения и выводы в этой сети ждут, деньги игроков в резерве и не теряются. Касса повторяет запросы сама. '
        + (Number(p.spare) ? 'Нужен другой узел в настройках кассы.' : 'Запасного узла в настройках нет, добавь его или замени этот узел.') };
    case 'provider-spare-bad': return { title: `Сеть ${name}: запасной узел для ${text('role') === 'primary' ? 'основного' : 'второго'} не прошёл проверку.`,
      advice: `Касса работает как обычно, но если ${node} откажет, подменить его будет нечем. Проверка повторяется раз в час. Если так весь день, `
        + `замени запасной узел в настройках кассы. Ответ проверки: ${text('detail')}.` };
    case 'poll': return { title: `Сеть ${name}: шаг проверки не выполнен.`,
      advice: 'Шаг повторяется сам, после сбоя провайдера через минуту. Если сообщение повторяется больше часа, проверь провайдеров.' };
    case 'search': return { title: `Сеть ${name}: поиск по нажатию не выполнен.`,
      advice: 'Повтор через минуту. Если повторяется больше часа, проверь основного провайдера и его тариф.' };
    case 'safety': return { title: `Сеть ${name}: страховка не выполнена.`,
      advice: 'Повтор через минуту. Если повторяется больше часа, проверь второго провайдера и его тариф.' };
    case 'skipped-retry': return { title: `Сеть ${name}: отложенные блоки не перечитаны.`,
      advice: 'Повтор на следующих шагах. Если повторяется, проверь провайдеров.' };
    case 'set-aside': return { title: `Сеть ${name}: блок ${text('block')} для адреса ${text('address')} отложен.`,
      advice: 'У провайдера слишком много записей для одного запроса. Блок перечитывается через час, затем с растущей паузой до суток. Вмешательство пока не нужно.' };
    case 'set-aside-stuck': return {
      title: `Сеть ${name}: отложенный блок ${text('block')} для адреса ${text('address')} не читается после ${text('attempts')} попыток.`,
      advice: 'Переводы на этот адрес в этом блоке могут быть не найдены. Нужен другой провайдер или ручная проверка блока.' };
    case 'confirm': return { title: `Сеть ${name}: найденный перевод ${shortDeposit(p.deposit)} не обработан.`,
      advice: 'Повтор с растущей паузой. Если повторяется, нужен разбор журнала платёжного сервиса.' };
    case 'confirm-slow': return {
      title: `Сеть ${name}: перевод ${shortDeposit(p.deposit)} не подтверждён другим провайдером после ${text('attempts')} попыток.`,
      advice: 'Проверки продолжаются. Сверь перевод в обозревателе блоков: если он есть, провайдер отстаёт или теряет данные.' };
    case 'review': return { title: `Сеть ${name}: пополнение ${money(text('units') || '0')} ${text('token')} ждёт ручного разбора.`,
      advice: `${REVIEW_CAUSE[text('cause')] ?? ''} Проверь перевод и при необходимости начисли игроку корректировкой в его карточке.`.trim() };
    case 'deposit-held': {
      const cause = text('cause') as ChainDepositCheckCause, score = p.score !== undefined ? ` Оценка риска ${text('score')}${text('level') ? ', ' + text('level') : ''}.` : '';
      // No request was left for the deposit: say why, instead of a response code and advice about the key.
      const unasked = cause === 'no-answer' ? CHAIN_DEPOSIT_NO_REQUEST_TEXT[text('error')] : undefined;
      const code = unasked ? ' ' + unasked : text('error') ? ` Код ответа: ${text('error')}.` : '';
      const advice = unasked ? DEPOSIT_NO_REQUEST_ADVICE[text('error')] : DEPOSIT_HOLD_ADVICE[cause] ?? DEPOSIT_HOLD_ADVICE.score;
      return { title: `Сеть ${name}: пополнение ${money(text('units') || '0')} ${text('token')} ждёт твоего решения.`,
        advice: `${CHAIN_DEPOSIT_HOLD_TEXT[cause] ?? 'Проверка риска не пропустила пополнение.'}${score}${code} ${advice}` };
    }
    case 'deposit-rollback': {
      const seen = `Оба провайдера больше не показывают перевод ${shortDeposit(p.deposit)} (последний раз в блоке ${text('block')}), `
        + `хотя окончательный блок прошёл его больше 10 минут назад.${text('auto') === '1' ? '' : ' Сервис ничего не списывает сам.'}`;
      // With the automatic write-off (src/shared/chainWriteOff.ts) the owner only looks: the service writes it off after the wait.
      if (text('credited') === '1' && text('auto') === '1') return {
        title: `Сеть ${name}: зачисленное пополнение ${money(text('units') || '0')} ${text('token')} пропало из сети после отката блока.`,
        advice: `${seen} Выводы этого игрока ждут. Через ${AUTO_WRITE_OFF_AFTER_MS / 60_000} минут сервис спишет пополнение и выигрыш на нём сам, `
          + 'если у игрока нет своих денег вперемешку с выигрышем, и вывод на эти деньги отменится. Если перевод в обозревателе блоков есть, '
          + 'до этого нажми «Закрыть без списания» на «Главной» кабинета.' };
      return text('credited') === '1' ? {
        title: `Сеть ${name}: зачисленное пополнение ${money(text('units') || '0')} ${text('token')} пропало из сети после отката блока.`,
        advice: `${seen} Выводы этого игрока ждут, пока ты не завершишь разбор. Проверь транзакцию в обозревателе блоков. Если перевода в сети нет, `
          + 'открой «Главную» кабинета и нажми «Списать и закрыть»: там видно, сколько у игрока этих денег, и вывод на них отменится сам.' } : {
        title: `Сеть ${name}: пополнение ${money(text('units') || '0')} ${text('token')} пропало из сети до зачисления.`,
        advice: `${seen} Пополнение не зачислено и само уже не зачислится. Проверь транзакцию в обозревателе блоков и нажми «Разбор завершён» `
          + 'на «Главной» кабинета.' };
    }
    case 'deposit-finality': return p.deposit === undefined ? { title: `Сеть ${name}: проверка окончательности пополнений не выполнена.`,
      advice: 'Повтор на следующем шаге. Пока проверка не проходит, пополнения, зачисленные до окончательного подтверждения, остаются предварительными, '
        + 'а выводы, которым нужны эти деньги, ждут. Если сообщение повторяется больше часа, проверь провайдеров сети и журнал платёжного сервиса.' } : {
      title: `Сеть ${name}: окончательность пополнения ${shortDeposit(p.deposit)} не подтверждается после ${text('attempts')} проверок.`,
      advice: `${text('cause') === 'disagree' ? 'Провайдеры по-разному показывают этот перевод.' : 'Провайдер не отвечает на проверку.'} `
        + 'Проверки продолжаются, пополнение остаётся предварительным, а выводы игрока, которым нужны эти деньги, ждут. Сверь перевод в обозревателе блоков: '
        + 'если ошибается провайдер, замени его.' };
    case 'deposit-check': return { title: 'Проверка отправителей пополнений не выполнена.',
      advice: 'Шаг повторяется сам через несколько секунд. Пока он не проходит, пополнения на проверке MistTrack не зачисляются и не переходят к тебе на решение. '
        + 'Если сообщение повторяется больше часа, проверь базу платёжного сервиса и его журнал.' };
    case 'risk-budget-90': return {
      title: `Израсходовано 90% суточного лимита запросов к MistTrack на проверку пополнений, ${count(p.used)} из ${count(p.budget)}.`,
      advice: 'Проверка идёт как обычно. При 100% новые пополнения до 03:00 по Москве не проверяются: каждое через час после подтверждения перейдёт к тебе '
        + 'на решение. Если так каждый день и тариф MistTrack позволяет, подними mistTrackDailyRequests в файле настроек шлюза.' };
    case 'risk-budget-100': return {
      title: `Суточный лимит запросов к MistTrack на проверку пополнений исчерпан, ${count(p.used)} из ${count(p.budget)}.`,
      advice: 'До 03:00 по Москве новые пополнения не проверяются и не зачисляются сами: каждое через час после подтверждения перейдёт к тебе '
        + 'на «Главную» кабинета. Если тариф MistTrack позволяет, подними mistTrackDailyRequests в файле настроек шлюза и перезапусти платёжный сервис.' };
    case 'sanctions-late': {
      const list = sanctionsListName(p.list), published = text('published');
      return text('state') === 'frozen' ? { title: `Санкционный список ${list}: нет новых публикаций с ${day(published)}.`,
        advice: 'Сервер отвечает, что список не менялся. Обычно он обновляется несколько раз в месяц: проверь на сайте издателя, не переехал ли он. Выводы пока идут.' }
        : { title: `Санкционный список ${list} не обновляется с ${moscowTime(p.checkedAt)}: ${sanctionsFaultText(p.fault)}.`,
          advice: `Проверка идёт по сохранённой копии. Если список не обновится до ${moscowTime(p.staleAt)}, выводы остановятся. Попытки повторяются каждый час.` };
    }
    case 'sanctions-stale': return {
      title: text('state') === 'none' ? `Санкционный список ${sanctionsListName(p.list)} не загружен: ${sanctionsFaultText(p.fault)}.`
        : `Санкционный список ${sanctionsListName(p.list)} устарел, последнее обновление ${moscowTime(p.checkedAt)}: ${sanctionsFaultText(p.fault)}.`,
      advice: 'Выводы ждут, деньги игроков в резерве. Попытки повторяются сами, после удачной выводы пойдут дальше. Если это длится, проверь, открывается ли '
        + 'сайт издателя с сервера платежей.' };
    case 'sanctions-removed': return {
      title: `Из санкционного списка ${sanctionsListName(p.list)} убрали ${count(p.removed)} из ${count(p.before)} адресов, осталось ${count(p.left)}.`,
      advice: `Так бывает, когда санкции снимают. До ${moscowTime(p.until)} выводы на эти адреса ещё отклоняются. Если новостей об этом нет, проверь до тех пор список `
        + `на сайте издателя (публикация от ${day(text('published'))}).` };
    case 'dropped': return { title: `Часть уведомлений шлюза не сохранена: ${count(alert.repeats)}.`,
      advice: 'База платёжного сервиса не принимала записи. Подробности в журнале платёжного сервиса.' };
    case 'sweep-factory': return {
      title: `Сеть ${name}: сбор в кошелёк казино не запускается, ${SWEEP_FACTORY_CAUSE[text('cause')] ?? 'проверка фабрики не пройдена'}.`,
      advice: text('cause') === 'legacy' ? `${LEGACY_FACTORY_ADVICE} Уже отправленный сбор доводится до конца, новый не начинается.`
        : 'Сверь адрес фабрики, кошелёк казино (treasury) и адреса провайдеров в настройках сети. Проверка повторяется раз в час. '
          + 'Пополнения ищутся и зачисляются как обычно.' };
    // By which side changed: a new sweeper in the factory after a lost or leaked server key must never be set back to that key.
    case 'sweep-sweeper': return text('cause') === 'missing' ? {
      title: `Сеть ${name}: сбор в кошелёк казино остановлен, фабрика не назвала адрес, от которого принимает сбор.`,
      advice: 'Провайдер не вернул адрес сборщика из фабрики. Сверь адрес фабрики в настройках сети и проверь провайдеров. Пока фабрика не назовёт '
        + `адрес оплаты комиссий ${text('payer')}, сбор не отправляется и газ не тратится, деньги остаются на адресах игроков. Проверка раз в час.` }
      : text('cause') === 'treasury' ? {
        title: `Сеть ${name}: сбор в кошелёк казино остановлен, в фабрике сборщиком указан сам кошелёк казино.`,
        advice: `Фабрика принимает сбор только от кошелька казино ${text('sweeper')}, поэтому сервер собирать не может. Чтобы сбор снова шёл сам, `
          + `отправь из кошелька казино вызов setSweeper фабрики с адресом оплаты комиссий сервера ${text('payer')}. Если ключ сервера утерян или утёк, `
          + 'сначала создай новый ключ, укажи его адрес в настройках шлюза (gasPayer), перезапусти платёжный сервис и в setSweeper укажи этот новый адрес. '
          + 'Пока адреса не совпадут, сбор не отправляется и газ не тратится, деньги остаются на адресах игроков. Пополнения ищутся и зачисляются '
          + 'как обычно. Проверка раз в час.' } : {
        title: `Сеть ${name}: сбор в кошелёк казино остановлен, фабрика принимает сбор не от адреса оплаты комиссий сервера.`,
        advice: `В фабрике указан сборщик ${text('sweeper')}, а сервер платит комиссии с адреса ${text('payer')}. Если ты сменил сборщика в фабрике, `
          + 'потому что ключ сервера утерян или утёк, не возвращай в фабрику прежний адрес: укажи в настройках шлюза gasPayer '
          + `${text('sweeper')}, положи ключ этого адреса в файл ключа и перезапусти платёжный сервис. Если ключ сервера заменили намеренно `
          + `и новый адрес сервера ${text('payer')}, отправь из кошелька казино вызов setSweeper фабрики с адресом ${text('payer')}. Пока адреса не совпадут, `
          + 'сбор не отправляется и газ не тратится, деньги остаются на адресах игроков. Пополнения ищутся и зачисляются как обычно. Проверка раз в час.' };
    case 'sweep-frozen': return {
      title: `Сеть ${name}: с адреса ${text('address')} нельзя собрать ${money(text('units') || '0')} ${text('token')}, эмитент монеты заморозил адрес.`,
      advice: 'Остальные адреса собираются без него. Адрес проверяется раз в сутки и вернётся в сбор сам, когда заморозку снимут. '
        + 'Зачисления игроку не меняются. Проверь игрока: эмитент замораживает адреса из-за подозрительных денег.' };
    case 'sweep-unfrozen': return { title: `Сеть ${name}: адрес ${text('address')} снова собирается (${text('token')}).`,
      advice: 'Заморозка снята, деньги уйдут со следующим сбором.' };
    case 'sweep-emptied': return {
      title: `Сеть ${name}: на адресе ${text('address')} не хватает ${money(text('units') || '0')} ${text('token')} по сравнению с учтёнными пополнениями.`,
      advice: 'Проверь операции в обозревателе блоков. После снятия заморозки сбор в кошелёк казино мог отправить сам кошелёк казино или ключ оплаты '
        + 'комиссий не через платёжный сервис. Возможно и списание эмитентом. '
        + 'Зачисления игроку не меняются. Если расхождение увеличится, придёт новое уведомление.' };
    case 'sweep-hold-moved': return {
      title: `Сеть ${name}: с адреса ${text('address')} с замороженным пополнением ушло ${money(text('units') || '0')} ${text('token')}, сервер этот адрес не собирал.`,
      advice: 'Сбор с адреса запускают только сервер и кошелёк казино. Сервер адрес с замороженным пополнением не собирает, поэтому деньги унёс сбор, '
        + 'отправленный из кошелька казино или ключом оплаты комиссий не через платёжный сервис, либо их списал эмитент монеты. Проверь переводы адреса '
        + 'в обозревателе блоков: сбор переносит деньги только в кошелёк казино. Если сбор отправлял не ты, проверь, кто распоряжается кошельком '
        + 'казино и ключом оплаты комиссий. Если деньги в кошельке казино, '
        + 'там теперь и деньги замороженного пополнения: учитывай их при сверке и реши, что с ними делать. Ушедшая сумма больше не входит '
        + 'в строку «Зачислено, но не соберётся». Если расхождение увеличится, придёт новое уведомление.' };
    case 'sweep-held': return {
      title: `Сеть ${name}: отправленный сбор ${text('sweep')} перенесёт в кошелёк казино и перевод ${text('token')} на адрес ${text('address')}, `
        + 'который проверяется, ждёт решения или заморожен.',
      advice: 'Сбор отправлен в сеть раньше, чем перевод нашёлся, и отменить его нельзя: сбор забирает с адреса всё. Если пополнение ещё ждёт '
        + 'решения, решай как обычно, окно решения покажет, где его деньги. Если ты его уже заморозил, после сбора его деньги будут в кошельке '
        + 'казино: учитывай их при сверке и реши, что с ними делать.' };
    case 'sweep-token': return { title: `Сеть ${name}: ${text('token')} не переводится в кошелёк казино ни с одного адреса.`,
      advice: 'Возможно, эмитент приостановил монету или заморозил кошелёк казино, или контракт монеты в настройках неверный. '
        + 'Проверка раз в час, адреса игроков не исключаются.' };
    case 'sweep-gas-empty': {
      // The need is rounded up and the balance down, so a balance below the need never prints as the same figure. A provider may refuse
      // for funds although the last reading covered the sweep: that reading is not shown as if it were short.
      const needed = weiValue(p.needed), balance = weiValue(p.balance), symbol = text('symbol');
      const held = needed !== null && balance !== null && balance >= needed
        ? 'провайдер отказал в отправке из-за нехватки денег, хотя при последней проверке их хватало'
        : `на адресе ${chainNativeAmount(p.balance, 'down')} ${symbol}`;
      return { title: `Сеть ${name}: на адресе оплаты комиссий не хватает ${symbol} на сбор.`,
        advice: `Нужно не меньше ${chainNativeAmount(p.needed, 'up')} ${symbol}, ${held}. `
          + 'Пополни адрес оплаты комиссий из карточки сети, сбор продолжится сам. Деньги игроков остаются на их адресах.' };
    }
    // Raised when the balance itself is below the threshold, as the card and the attention list compare it.
    case 'sweep-gas-low': return {
      title: `Сеть ${name}: на адресе оплаты комиссий ${chainNativeAmount(p.balance, 'down')} ${text('symbol')}, это ниже порога ${chainNativeAmount(p.low, 'up')} ${text('symbol')}.`,
      advice: 'Сбор пока идёт. Пополни адрес из карточки сети. Держи там только запас на комиссии: при утечке ключа теряется весь остаток на этом адресе.' };
    case 'sweep-key': return { title: `Сеть ${name}: ключ оплаты комиссий использован вне платёжного сервиса.`,
      advice: 'Если это не второй экземпляр платёжного сервиса и не восстановление базы из копии, ключ мог утечь: создай новый ключ и адрес оплаты '
        + 'и перенеси на него остаток. Деньги игроков этим ключом не перевести, сбор идёт только в кошелёк казино. Сбор продолжается.' };
    case 'sweep-rejected': return { title: `Сеть ${name}: оба провайдера отвергли транзакцию сбора ${text('sweep')}.`,
      advice: 'Деньги остались на адресах игроков. Сбор в сети повторится через 6 часов. Если отказ повторяется, нужен разбор журнала платёжного сервиса.' };
    case 'sweep-signer': return { title: 'Подпись транзакций сбора не прошла самопроверку.',
      advice: 'Сбор во всех сетях остановлен до перезапуска платёжного сервиса. Пополнения ищутся и зачисляются как обычно. Нужен разбор журнала платёжного сервиса.' };
    case 'sweep-fee': return { title: `Сеть ${name}: сбор ждёт больше 6 часов, комиссия сети выше предела.`,
      advice: `Сбор начнётся сам, когда цена газа опустится ниже ${text('cap')} Gwei или денег на адресах станет больше. Деньги остаются на адресах игроков. `
        + 'Если так часто, подними maxFeeGwei или maxFeeShareBps в настройках сети.' };
    // Taken by a provider, or the attempt being sent was last refused for its price: it waits for the market (unseenCause in
    // server/chain-gateway/sweeps.ts).
    case 'sweep-stuck': return { title: `Сеть ${name}: транзакция сбора ${text('sweep')} не попадает в блок больше часа.`,
      advice: 'Транзакция ждёт, когда цена газа в сети опустится до её цены, и отправляется повторно сама; пока её цена ниже рыночной, провайдеры могут и не принимать её. '
        + 'Цена повышается сама, но не выше maxFeeGwei и доли комиссии maxFeeShareBps от суммы сбора; если повышению мешает что-то другое, придёт отдельное уведомление. '
        + 'Деньги в безопасности на адресах игроков. Другие сборы в этой сети ждут эту транзакцию.' };
    // Never taken, and the attempt being sent is refused in other words, not answered, or refused for gas the saved balance covers; an
    // older attempt may have been refused for its price. It is released only after both providers refused it and neither holds an
    // attempt; a provider that does not answer, or cannot be asked about an attempt, keeps it open.
    case 'sweep-unknown': return { title: `Сеть ${name}: сбор ${text('sweep')} ждёт больше часа. Не удалось проверить все попытки отправки.`,
      advice: 'Оба провайдера отказали в отправке, но хотя бы один не ответил на проверку транзакций. Проверь доступность обоих провайдеров. '
        + 'Сервис повторит проверку сам. До выяснения результата другие сборы в этой сети ждут.' };
    case 'sweep-refused': return { title: `Сеть ${name}: провайдеры больше часа не принимают транзакцию сбора ${text('sweep')}.`,
      advice: 'Ни один провайдер сети не принял транзакцию: они отказывают или не отвечают. Отправляемую сейчас попытку отвергают не из-за низкой цены газа, повышать maxFeeGwei не нужно. '
        + 'Деньги остаются на адресах игроков, другие сборы в этой сети ждут. Проверь, отвечают ли провайдеры и не ограничивают ли они комиссию одной транзакции; '
        + 'при необходимости замени провайдера. Сбор освободится сам, только если оба провайдера откажут и ни один не держит его попыток; тогда он повторится через 6 часов. '
        + 'Пока провайдер не отвечает, сбор ждёт.' };
    case 'sweep-blocked': {
      const cause = SWEEP_BLOCKED_CAUSE[text('cause')] ?? SWEEP_BLOCKED_CAUSE.build;
      return { title: `Сеть ${name}: цену транзакции сбора ${text('sweep')} нельзя повысить, ${cause[0]}.`,
        advice: 'Транзакция отправляется повторно по прежней цене и уйдёт, когда цена газа опустится до неё. Деньги остаются на адресах игроков. ' + cause[1] };
    }
    case 'sweep-reverted': return { title: `Сеть ${name}: транзакция сбора ${text('sweep')} откатилась.`,
      advice: Number(p.outOfGas) === 1 ? 'Не хватило газа. Комиссия списана, деньги остались на адресах игроков. Сбор повторится через 6 часов.'
        : 'Комиссия списана, деньги остались на адресах игроков. Через 6 часов сбор попробует снова и исключит адреса, замороженные эмитентом. '
          + 'Если откат вызван сменой сборщика в фабрике, сбор не начнётся, пока фабрика не примет адрес оплаты комиссий сервера: '
          + 'об этом придёт отдельное уведомление с тем, что сделать.' };
    case 'sweep-receipt': return { title: `Сеть ${name}: провайдеры по-разному описывают транзакцию сбора ${text('sweep')}.`,
      advice: 'Сбор не считается завершённым, пока провайдеры не совпадут, проверка повторяется. Сверь транзакцию в обозревателе блоков; если ошибается провайдер, замени его.' };
    case 'sweep-estimate': return {
      title: `Сеть ${name}: сбор${p.token ? ' ' + text('token') : ''} требует подозрительно много газа: ${count(p.gas)} при пределе ${count(p.limit)}.`,
      advice: 'Транзакция не подписана, проверка через час. Если повторяется, нужен разбор: возможно, контракт монеты изменился.' };
    case 'sweep-short': return {
      title: `Сеть ${name}: сбор ${text('sweep')} перенёс ${money(text('swept') || '0')} ${text('token')} из ожидаемых ${money(text('expected') || '0')}.`,
      advice: 'Части денег на адресах уже не было. Их могли собрать раньше через открытую функцию сбора, тогда они в кошельке казино, '
        + 'или их списал эмитент монеты. Сверь адреса сбора в обозревателе блоков. Если повторяется, нужен разбор журнала платёжного сервиса.' };
    case 'sweep-unmatched': return {
      title: `Сеть ${name}: с адреса ${text('address')} собрано на ${money(text('units') || '0')} ${text('token')} больше найденных пополнений.`,
      advice: 'Страховка уже прочитала блок сбора, и в очереди подтверждения нет перевода этой монеты на этот адрес за время сбора, поэтому перевод, скорее всего, пропущен. '
        + 'Сверь адрес в обозревателе блоков с пополнениями игрока в его карточке. Начисляй корректировкой только перевод, которого нет ни среди пополнений игрока, '
        + 'ни среди ждущих подтверждения в карточке сети: перевод, найденный позже, шлюз зачислит сам, и игрок получит деньги дважды.' };
    case 'sweep-reconcile': {
      const address = text('address');
      const cause = text('cause') === 'pending' ? `Перевод на адрес ${address} ждёт подтверждения другим провайдером. `
        + 'Сверь его в обозревателе блоков и среди ждущих подтверждения в карточке сети. Адреса без таких препятствий уже сверены.'
        : text('cause') === 'set-aside' ? `Блок с переводами на адрес ${address} отложен и не перечитан. `
          + 'Нужен другой провайдер или ручная проверка блока. Адреса без таких препятствий уже сверены.'
          : 'Страховка ещё не прочитала блок сбора. Проверь второго провайдера и его тариф.';
      return { title: `Сеть ${name}: сверка сбора ${text('sweep')} отложена больше 7 дней.`,
        advice: `${cause} Сбор завершён, деньги в кошельке казино. Сверка повторяется раз в час.` };
    }
    // RETRY_MS for a failed step and a nonce the providers disagree on or the primary lags behind; only the frozen recheck doubles its
    // wait up to CHECK_WAIT_MS. The 30 minutes are those of the retry wait text and the attention item.
    case 'sweep-step': return { title: `Сеть ${name}: шаг сбора не выполнен.`,
      advice: 'Шаг повторяется сам через минуту; только перепроверка замороженных адресов после сбоев повторяется реже, до раза в час. '
        + 'Если сбой длится больше 30 минут, проверь провайдеров сети.' };
    default: {
      const payout = chainPayoutAlertText(alert, name, money);
      return payout ?? { title: `Сеть ${name}: событие шлюза.`, advice: 'Подробности в журнале платёжного сервиса.' };
    }
  }
}

/** «a1b2c3d4» from a payout id: the first block of its UUID, enough to find it in the cabinet list. */
export const shortPayout = (id: unknown) => String(id ?? '').slice(0, 8);

/** Why payouts on a network are off (alert payout-settings and the network card). */
export const CHAIN_PAYOUT_BLOCK_TEXT: Record<ChainPayoutBlock, string> = {
  off: 'Вывод выключен в настройках.',
  settings: 'Блок payout в настройках сети не принят, вывод в сети выключен.',
  withdrawals: 'В файле сетей нет числа выводов за 24 часа (playerDailyWithdrawals). Добавь его и перезапусти платёжный сервис.',
  signer: 'Подпись кошелька казино не настроена, не прошла самопроверку или Turnkey отказал в подписи. Нужен файл CHAIN_GATEWAY_TREASURY_KEY_FILE, '
    + 'настройки turnkey с файлом TURNKEY_API_KEY_FILE или запасной сервер подписи (signingServer с файлом PAYOUT_SIGNER_SECRET_FILE). После исправления перезапусти платёжный сервис или возобнови вывод.',
  kms: 'В основной сети вывод идёт только через модуль вывода Safe с лимитами владельца, а подписывает его Turnkey или запасной сервер подписи. '
    + 'Ключ из файла разрешён только в тестовых сетях.',
  mainnet: 'Вывод в основной сети закрыт выключателем, заявки не принимаются. Safe и подпись уже проверяются. Когда всё готово, открой вывод настройкой '
    + 'CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED=true и перезапусти платёжный сервис.',
  treasury: 'Подписывающий кошелёк не совпадает с кошельком казино этой сети. Проверь treasury, файл ключа, turnkey.signWith или signingServer.address. В режиме Safe '
    + 'ключ выводов должен быть отдельным счётом, плательщиком модуля (payer), а не самим Safe, модулем или фабрикой.',
  'risk-key': 'Проверка риска MistTrack включена, но ключ MISTTRACK_API_KEY_FILE не задан.',
  sanctions: 'Санкционные списки не готовы к проверке адресов. Нужен блок sanctions в файле сетей, списки загружаются сами.',
  stopped: 'Вывод в сети остановлен: кошелёк казино отправил транзакцию не через платёжный сервис. Возобнови после разбора.',
  safe: 'Safe, модуль вывода или ключ выводов в сети не сходятся с настройками. Новые выводы не подписываются, заявки ждут в очереди, деньги игроков '
    + 'в резерве. Что исправить, написано ниже; после исправления вывод продолжится сам при следующей проверке (раз в 10 минут).',
};
const CHAIN_SANCTIONS_PROBLEM_TEXT: Record<ChainSanctionsProblem, string> = {
  lists: 'Для основной сети нужны санкционные списки, которые обновляются сами: добавь блок sanctions в файл сетей и перезапусти платёжный сервис.',
  file: 'Свой санкционный список CHAIN_GATEWAY_SANCTIONS_FILE не читается. Исправь файл, выводы пойдут дальше сами.',
  stale: 'Санкционный список не загружен или устарел. Сервис повторяет загрузку сам, после удачной выводы пойдут дальше.',
};
/** Why payouts on a network are off, with the cause when the block has several. */
export const chainPayoutBlockText = (block: ChainPayoutBlock, detail: string | null) =>
  (block === 'sanctions' ? CHAIN_SANCTIONS_PROBLEM_TEXT[detail as ChainSanctionsProblem] : undefined) ?? CHAIN_PAYOUT_BLOCK_TEXT[block] ?? 'Вывод в сети выключен.';

/** The cabinet's line about check 2: each official list and the owner's own file. */
export function chainSanctionsLines(s: ChainPayoutStatus['sanctions'], date: (at: number) => string): { text: string; failed: boolean }[] {
  const lines = (s.lists ?? []).map(l => l.state === 'none' ? { failed: l.fault !== null, text: `Санкционный список ${sanctionsListName(l.list)}: `
    + (l.fault ? `не загружен, ${sanctionsFaultText(l.fault)}.` : 'загружается.') }
    : { failed: l.state !== 'fresh', text: `Санкционный список ${sanctionsListName(l.list)}: адресов ${l.count}, публикация ${day(l.published ?? '')}, сверен ${date(l.checkedAt!)}.`
      + (l.state === 'stale' ? ` Устарел, ${sanctionsFaultText(l.fault)}: выводы ждут.` : l.state === 'unconfirmed' ? ` Не обновляется, ${sanctionsFaultText(l.fault)}: с ${date(l.staleAt!)} выводы остановятся.`
        : l.state === 'frozen' ? ' Давно нет новых публикаций, проверь сайт издателя.' : '') });
  if (s.error) lines.push({ failed: true, text: `Свой санкционный список не читается: ${s.error}` });
  else if (s.configured) lines.push({ failed: false, text: `Свой санкционный список: адресов ${s.count ?? 0}${s.fileAt !== null ? `, файл от ${date(s.fileAt)}` : ''}.` });
  return lines.length ? lines : [{ failed: false, text: 'Санкционные списки не заданы.' }];
}

/**
 * Safe mode, after the owner replaced the payout key (setPayer) while a payout sent by the previous key is still in flight: only that key
 * can reprice or cancel it at its nonce.
 */
export const SAFE_OLD_KEY_TEXT = 'вывод, отправленный прежним ключом, ещё идёт: верни прежний ключ выводов в модуле (setPayer), пока он не завершится, '
  + 'или дождись его: до этого следующие выводы сети ждут. Если он не пройдёт за сутки после подписи, он сам вернётся к тебе на решение.';
/** Safe mode: what the check found and what the owner does about it (network card, alert payout-safe). */
export const CHAIN_PAYOUT_SAFE_TEXT: Record<ChainPayoutSafeCause, { title: string; fix: string }> = {
  code: { title: 'по адресу payout.safe.module нет модуля вывода этой сборки для этого Safe и этой монеты.', fix: 'Сверь адрес модуля в настройках сети '
    + 'с адресом развёрнутого модуля версии 3. Модуль другой сборки или другой контракт платёжный сервис не вызывает.' },
  safe: { title: 'модуль привязан к другому Safe.', fix: 'В payout.treasury и sweep.treasury должен быть адрес того Safe, для которого развёрнут модуль. '
    + 'Сверь адреса в настройках сети.' },
  token: { title: 'модуль выплачивает другую монету.', fix: 'Монета вывода в настройках сети должна быть той, для которой развёрнут модуль. '
    + 'Сверь адрес монеты в настройках сети.' },
  'safe-code': { title: 'по адресу payout.treasury нет Safe.', fix: 'Сверь адрес Safe в payout.treasury с адресом из приложения Safe.' },
  module: { title: 'Safe не включил модуль вывода.', fix: 'Включи модуль транзакцией Safe (enableModule) с телефона владельца.' },
  delay: { title: 'задержка модуля не совпадает с payout.safe.delay.', fix: 'Модуль развёрнут с другой задержкой изменений, чем записано в настройках. '
    + 'Сверь задержку развёрнутого модуля с payout.safe.delay: если модуль тот, исправь настройки; если задержка короче нужной, разверни новый модуль '
    + 'с нужной задержкой.' },
  payer: { title: 'плательщик модуля (payer) не совпадает с ключом выводов.', fix: 'Назначь ключ выводов плательщиком транзакцией Safe '
    + '(setPayer) или укажи в настройках ключ текущего плательщика модуля: turnkey.signWith, а для запасного сервера подписи signingServer.address '
    + 'и payoutSigner "server". Если ' + SAFE_OLD_KEY_TEXT },
  owner: { title: 'ключ выводов стал владельцем Safe.', fix: 'Ключ выводов не должен иметь прав в Safe: убери его из владельцев Safe или назначь '
    + 'плательщиком модуля другой ключ (setPayer).' },
  limits: { title: 'модуль выпускает за сутки больше, чем разрешено в настройках.', fix: 'Лимит всех игроков за 24 часа в модуле (casinoDay) выше payout.casinoDailyUnits. '
    + 'Если больший лимит выбран намеренно, запиши его и в настройки. Если нет, верни прежний лимит в модуле транзакцией Safe: до этого укравший ключ выводов '
    + 'смог бы вывести больше, чем ты решил.' },
  paused: { title: 'модуль вывода на паузе.', fix: 'Снять паузу может только Safe: транзакцией Safe запланируй лимиты с возобновлением (schedule с '
    + 'resume) и после задержки модуля примени их (applyPending).' },
};
/** Why the next payout waits (network card). */
/**
 * A new gas price for a transfer already sent and the owner's cancel of a stuck payout are signatures too: while Turnkey does not answer or
 * refuses they wait like new payouts, so a transfer sent too cheaply is repriced only once Turnkey signs again.
 */
const SIGNER_LATER = 'Новая цена газа для уже отправленного перевода и отмена зависшего вывода тоже подписываются через Turnkey. Поэтому отправленный '
  + 'перевод с низкой ценой газа получит новую цену, а зависший вывод отменится, только когда Turnkey снова подпишет: до этого такой перевод может '
  + 'долго не попадать в блок.';
export const CHAIN_PAYOUT_WAIT_TEXT: Record<ChainPayoutWait, string> = {
  budget: 'Израсходовано 90% суточного предела запросов. Новые выводы ждут обновления счётчика в 03:00 по Москве. Уже отправленные переводы проверяем до конца.',
  tokens: 'В кошельке казино не хватает монет на следующий вывод. Пополни кошелёк, вывод продолжится сам. Игрок видит «в обработке».',
  gas: 'В кошельке казино не хватает монеты сети на комиссию. Пополни кошелёк, вывод продолжится сам.',
  fee: 'Комиссия сети выше предела из настроек. Вывод продолжится, когда она снизится.',
  estimate: 'Перевод не проходит пробный запуск. Проверь монету и кошелёк казино. Повтор через 15 минут.',
  'gas-cap': 'Перевод требует больше газа, чем разрешено на один вывод в этой сети. Повтор через 15 минут.',
  factory: 'Проверка фабрики, кошелька казино и провайдеров не пройдена. Проверка раз в час.',
  nonce: 'Провайдеры по-разному считают транзакции кошелька казино. Повтор через минуту.',
  rejected: 'Провайдеры отвергли транзакцию вывода. Через 6 часов она будет подписана заново с тем же номером.',
  check: 'Повторная проверка адреса не ответила. Повтор через минуту.',
  retry: 'Шаг вывода не выполнен, повтор через минуту. Если так больше 30 минут, проверь провайдеров сети.',
  limit: 'Суточный лимит отправленных выводов исчерпан. Следующий вывод уйдёт, когда за последние сутки отправлено меньше лимита.',
  previous: 'Прежняя транзакция этого вывода ещё может пройти в сети. Новая не подписывается, пока её номер не займёт окончательная транзакция.',
  payment: 'Вывод из очереди нельзя подписать: в режиме Safe каждый вывод одобряет владелец, а у этого вывода нет одобрения владельца. Он ждёт '
    + 'в очереди, следующие выводы уходят без него.',
  deposit: 'Вывод ждёт, пока станет окончательным недавнее пополнение игрока, зачисленное до окончательного подтверждения: без него на балансе '
    + 'не хватает денег на вывод. Обычно это до 30 минут, потом вывод уйдёт сам. Следующие выводы уходят без него.',
  signer: 'Ждёт Turnkey: сервис подписи не ответил. Платёжный сервис спрашивает снова сам, пауза растёт до часа. Деньги игроков в резерве, '
    + 'уже отправленные переводы доводятся до конца. ' + SIGNER_LATER,
  'signer-daily': 'Запасной сервер подписи исчерпал свой предел на 24 часа в этой сети. Сервис спрашивает его раз в 15 минут, вывод продолжится сам, когда '
    + 'ранние подписи станут старше суток. Деньги игроков в резерве. Что проверить, сказано в уведомлении шлюза.',
  safe: 'Ждёт проверки Safe и модуля вывода в сети: проверка ещё не прошла или провайдеры не ответили. Повтор через минуту. Если так больше 30 минут, '
    + 'проверь провайдеров сети.',
};
/** The same for the own signing server. */
const SERVER_LATER = 'Новую цену газа для уже отправленного перевода и отмену зависшего вывода тоже подписывает запасной сервер. Поэтому отправленный '
  + 'перевод с низкой ценой газа получит новую цену, а зависший вывод отменится, только когда сервер снова подпишет: до этого такой перевод может '
  + 'долго не попадать в блок.';
const signerLater = (kind: unknown) => kind === 'server' ? SERVER_LATER : SIGNER_LATER;
/** Why the next payout waits, by the signer of the network (the wait signer names it). */
export const chainPayoutWaitText = (reason: ChainPayoutWait, signer: ChainPayoutNetworkStatus['signer']) => reason === 'signer' && signer === 'server'
  ? 'Ждёт запасной сервер подписи: он не ответил. Платёжный сервис спрашивает снова сам, пауза растёт до 15 минут. Деньги игроков в резерве, '
    + 'уже отправленные переводы доводятся до конца. ' + SERVER_LATER
  : CHAIN_PAYOUT_WAIT_TEXT[reason] as string | undefined;
/** Why Turnkey did not answer, for the cabinet and the alert. */
export const CHAIN_SIGNER_OUTAGE_TEXT: Record<Exclude<ChainSignerOutage, 'clock' | 'path' | 'daily'>, string> = {
  network: 'нет связи с Turnkey или вместо Turnkey ответил посредник по пути (прокси, страница входа в сеть)', timeout: 'Turnkey не ответил вовремя',
  server: 'ошибка на стороне Turnkey', busy: 'Turnkey ограничил число запросов или попросил повторить позже',
  quota: 'закончились подписи по тарифу Turnkey', pending: 'подпись в Turnkey не завершилась вовремя',
};
const CHAIN_SERVER_OUTAGE_TEXT: Record<Exclude<ChainSignerOutage, 'quota'>, string> = {
  network: 'нет связи с запасным сервером подписи или вместо него ответил посредник по пути', timeout: 'запасной сервер подписи не ответил вовремя',
  server: 'ошибка на запасном сервере подписи, подробности в его журнале', busy: 'запасной сервер подписи попросил повторить позже', pending: 'подпись не завершилась вовремя',
  clock: 'часы платёжного сервиса и запасного сервера подписи расходятся больше чем на минуту: сверь время на обоих серверах',
  path: 'по адресу signingServer.url запросы платёжного сервиса не принимают: сверь этот адрес, а на сервере подписи адрес платёжного сервера (PAYMENTS_HOST_IP)',
  daily: 'запасной сервер подписи исчерпал свой предел на 24 часа',
};
const SIGNER_RESUME = 'Затем возобнови вывод в карточке сети: перед первой подписью сервис сделает пробную подпись.';
/** What a refusal of Turnkey means and what the owner does about it. */
export const CHAIN_SIGNER_REFUSAL_TEXT: Record<ChainSignerRefusal, { title: string; fix: string }> = {
  credentials: { title: 'Turnkey не узнал ключ API платёжного сервиса.', fix: 'Ключ API отозван, удалён или принадлежит другой организации. '
    + 'Создай новый ключ API для пользователя платёжного сервиса, положи его в файл TURNKEY_API_KEY_FILE, впиши его открытую часть в '
    + 'turnkey.apiPublicKey и перезапусти платёжный сервис. ' + SIGNER_RESUME },
  permission: { title: 'Политика Turnkey не разрешает эту подпись.', fix: 'Политика, разрешающая пользователю платёжного сервиса подписывать '
    + 'транзакции кошелька казино в сетях вывода, удалена или изменена. Верни её: действие sign_transaction для счёта turnkey.signWith на номерах '
    + 'сетей вывода. ' + SIGNER_RESUME },
  'not-found': { title: 'Turnkey не нашёл организацию или кошелёк из настроек.', fix: 'Сверь turnkey.organizationId и turnkey.signWith '
    + 'с консолью Turnkey и перезапусти платёжный сервис. ' + SIGNER_RESUME },
  request: { title: 'Turnkey отклонил запрос подписи.', fix: 'Частая причина: часы сервера расходятся с точным временем больше чем на 5 минут. '
    + 'Проверь синхронизацию времени на сервере и настройки turnkey. ' + SIGNER_RESUME },
  failed: { title: 'Turnkey не смог подписать транзакцию.', fix: 'Причина в журнале действий Turnkey. ' + SIGNER_RESUME },
  rejected: { title: 'Подпись в Turnkey отклонена.', fix: 'Запрос отклонил участник организации или политика. Проверь журнал действий и '
    + 'политики Turnkey. ' + SIGNER_RESUME },
  consensus: { title: 'Turnkey требует одобрить подпись другим участником.', fix: 'Платёжный сервис не ждёт ручного одобрения. Измени политику '
    + 'так, чтобы пользователь платёжного сервиса подписывал выводы кошелька казино без одобрения, а ожидающее действие в Turnkey отклони. '
    + SIGNER_RESUME },
  answer: { title: 'Ответ Turnkey не прошёл проверку.', fix: 'Ответ не похож на ответ Turnkey: изменился интерфейс Turnkey или ответ подменён '
    + 'по пути. Ничего не подписано и не отправлено. Нужен разбор журнала платёжного сервиса. ' + SIGNER_RESUME },
  mismatch: { title: 'Turnkey вернул подпись другой транзакции или другого ключа.', fix: 'Ничего не отправлено. Ответ мог быть подменён, '
    + 'или turnkey.signWith указывает не на кошелёк казино. Проверь журнал действий Turnkey и настройки. ' + SIGNER_RESUME },
  identity: { title: 'Ключ API принадлежит другой организации или другому пользователю Turnkey.', fix: 'Сверь turnkey.organizationId, '
    + 'turnkey.userId и файл TURNKEY_API_KEY_FILE с консолью Turnkey и перезапусти платёжный сервис. ' + SIGNER_RESUME },
};
/** The same for the own signing server, with the codes it gives (server/payout-signer/app.ts, server/chain-gateway/signing-server.ts). */
const CHAIN_SERVER_REFUSAL_TEXT: Partial<Record<ChainSignerRefusal, { title: string; fix: string }>> = {
  credentials: { title: 'Запасной сервер подписи не признал запрос платёжного сервиса.', fix: 'Файл PAYOUT_SIGNER_SECRET_FILE у платёжного сервиса '
    + 'и у сервера подписи должен быть одним и тем же. После правки файла перезапусти обе службы. ' + SIGNER_RESUME },
  permission: { title: 'Правила запасного сервера подписи не разрешают эту подпись.', fix: 'В его файле настроек PAYOUT_SIGNER_CONFIG_FILE должны '
    + 'быть эта сеть, модуль из payout.safe.module и предел цены газа maxFeeGwei не меньше payout.maxFeeGwei. Точная причина в журнале сервера '
    + 'подписи. Если настройки верны, нужен разбор: сервер попросили подписать то, чего он не подписывает. ' + SIGNER_RESUME },
  request: { title: 'Запасной сервер подписи отклонил запрос.', fix: 'Частая причина: платёжный сервис и сервер подписи собраны из разных версий. '
    + 'Обнови сервер подписи. ' + SIGNER_RESUME },
  failed: { title: 'Ключ запасного сервера подписи не прошёл самопроверку.', fix: 'Перезапусти сервер подписи. Если повторится, создай на нём новый '
    + 'ключ, назначь его плательщиком модуля (setPayer) и впиши его адрес в signingServer.address. ' + SIGNER_RESUME },
  answer: { title: 'Ответ запасного сервера подписи не прошёл проверку.', fix: 'Ответ не похож на ответ сервера подписи: другая версия или ответ '
    + 'подменён по пути. Ничего не отправлено. Нужен разбор журнала платёжного сервиса. ' + SIGNER_RESUME },
  mismatch: { title: 'Запасной сервер подписи вернул подпись другой транзакции или другого ключа.', fix: 'Ничего не отправлено. Ответ мог быть '
    + 'подменён. Проверь сервер подписи и его журнал. ' + SIGNER_RESUME },
  identity: { title: 'На запасном сервере подписи лежит другой ключ.', fix: 'Адрес его ключа не совпадает с signingServer.address. Сверь адрес в '
    + 'настройках с плательщиком модуля в Safe и исправь тот, что неверен. ' + SIGNER_RESUME },
};
/** What a refusal of the active remote signer means and what the owner does; undefined for a code this cabinet does not know. */
export const chainSignerRefusal = (signer: unknown, code: unknown): { title: string; fix: string } | undefined =>
  (signer === 'server' ? CHAIN_SERVER_REFUSAL_TEXT : CHAIN_SIGNER_REFUSAL_TEXT)[code as ChainSignerRefusal];
/** Why the remote signer did not answer. */
export const chainSignerOutage = (signer: unknown, code: unknown): string | undefined =>
  ((signer === 'server' ? CHAIN_SERVER_OUTAGE_TEXT : CHAIN_SIGNER_OUTAGE_TEXT) as Partial<Record<ChainSignerOutage, string>>)[code as ChainSignerOutage];
/** What lifts the quota of Turnkey: nothing the service can do, so the owner is told at once and not after 15 minutes. */
const SIGNER_QUOTA_FIX = 'Подключи платный тариф в настройках организации Turnkey (Account Settings) или переключи выводы на запасной сервер подписи. '
  + 'Бесплатный лимит считается за месяц.';
const signerStopped = (signer: unknown) => 'Вывод во всех сетях остановлен: новые выводы не подписываются, заявки ждут в очереди, деньги игроков в резерве. '
  + 'Уже отправленные переводы доводятся до конца. ' + signerLater(signer);
/** What the owner does at once when the payout key could not pause the module itself (alert payout-safe-pause, network card). */
const SAFE_PAUSE_NOW = 'Немедленно поставь модуль на паузу в Safe: транзакция Safe pause с телефона владельца. Пока модуль не на паузе, ключ выводов '
  + 'может платить из Safe в пределах лимитов модуля.';
/** How the owner brings payouts back after the payout key paused the module: a new key, a resume through the delay, the stop lifted. */
const SAFE_PAUSE_AFTER = 'Снять паузу может только Safe. Ключ выводов мог утечь: назначь новый ключ выводов транзакцией Safe (setPayer) и укажи его '
  + 'в turnkey.signWith (для запасного сервера подписи в signingServer.address), затем запланируй лимиты с возобновлением (schedule с resume) и после задержки модуля примени их (applyPending). После этого '
  + 'возобнови вывод в карточке сети.';
/** Safe mode: the payout key's pause of the module by its state, for the network card. */
const SAFE_PAUSE_STATE_TEXT: Record<ChainPayoutSafePause['state'], string> = {
  signing: 'Ключ выводов ставит модуль на паузу.',
  sent: 'Ключ выводов отправил паузу модуля, она ещё не видна в сети.',
  paused: 'Модуль на паузе: его поставил ключ выводов.',
  failed: 'Поставить модуль на паузу ключом выводов не вышло.',
  late: 'Пауза модуля, отправленная ключом выводов, не появилась в сети за 10 минут.',
};
/** Why the pause by the payout key failed (ChainPayoutSafePause.cause). */
const SAFE_PAUSE_CAUSE_TEXT: Record<string, string> = {
  key: 'платёжный сервис подписывает другим ключом, не тем, что использован',
  nonce: 'провайдеры сети назвали разные номера транзакций ключа',
  network: 'провайдеры сети не ответили',
  signer: 'Turnkey не подписал паузу: отказал или не ответил',
  send: 'ни один провайдер сети не принял транзакцию паузы',
  restart: 'платёжный сервис прервался (перезапуск или сбой), не отправив паузу; повторно он её не подписывает',
};
const safePauseCause = (cause: string | null | undefined, signer: unknown): string | undefined => cause === 'signer' && signer === 'server'
  ? 'запасной сервер подписи не подписал паузу: отказал или не ответил' : SAFE_PAUSE_CAUSE_TEXT[cause ?? ''];
/** Why payouts in a network are stopped, by the cause of the stop (network card, resume form, attention list). */
export const chainPayoutStopText = (stop: { signer?: ChainSignerRefusal; signerKind?: ChainRemoteSigner; pause?: ChainPayoutSafePause } | null | undefined,
  signer?: ChainPayoutNetworkStatus['signer']) => {
  const by = stop?.signerKind ?? 'turnkey', name = by === 'server' ? 'запасной сервер подписи' : 'Turnkey';
  const refusal = stop?.signer ? chainSignerRefusal(by, stop.signer) : undefined;
  // The owner has switched to the other signer since: nothing to fix at the one that refused, only the stop to lift.
  if (refusal && signer && signer !== by) {
    return `Вывод в сети остановлен: ${name} отказал в подписи. ${refusal.title} Теперь выводы подписывает ${signer === 'server' ? 'запасной сервер подписи'
      : signer === 'turnkey' ? 'Turnkey' : 'другой ключ'}. Возобнови вывод в карточке сети${signer === 'server' || signer === 'turnkey'
      ? ': перед первой подписью сервис сделает пробную подпись.' : '.'}`;
  }
  if (refusal) return `Вывод в сети остановлен: ${name} отказал в подписи. ${refusal.title} ${signerLater(by)} ${refusal.fix}`;
  const pause = stop?.pause;
  if (!pause) return CHAIN_PAYOUT_BLOCK_TEXT.stopped;
  const failed = pause.state === 'failed' || pause.state === 'late';
  return `${CHAIN_PAYOUT_BLOCK_TEXT.stopped} ${SAFE_PAUSE_STATE_TEXT[pause.state]}${pause.state === 'failed' && pause.cause
    ? ` Причина: ${safePauseCause(pause.cause, signer) ?? pause.cause}.` : ''} ${failed ? SAFE_PAUSE_NOW : SAFE_PAUSE_AFTER}`;
};
/**
 * Safe mode, alert payout-safe-pause: the payout key was used outside the payment service, the network stopped and the key paused the
 * module on chain (state sent), or could not (failed, with the cause) or the pause is not on chain after 10 minutes (late).
 */
export function chainSafePauseText(name: string, p: { state: ChainPayoutSafePause['state']; cause: string | null; nonce: string; module: string;
  signer?: string }) {
  const used = `Сеть ${name}: ключ выводов использован не через платёжный сервис${p.nonce ? `, номер ${p.nonce}` : ''}.`;
  if (p.state === 'sent' || p.state === 'paused' || p.state === 'signing') {
    return { title: `${used} Ключ выводов поставил модуль вывода на паузу.`,
      advice: `Вывод в сети остановлен, выплаты модуля ${p.module} в сети приостановлены. ${SAFE_PAUSE_AFTER} Если пауза не появится в сети за `
        + '10 минут, придёт отдельное оповещение.' };
  }
  const why = p.state === 'late' ? 'пауза, отправленная ключом выводов, не появилась в сети за 10 минут'
    : `поставить модуль на паузу ключом выводов не вышло: ${safePauseCause(p.cause, p.signer) ?? 'причина в журнале платёжного сервиса'}`;
  return { title: `${used} Модуль вывода не на паузе: ${why}.`,
    advice: `${SAFE_PAUSE_NOW} Вывод в сети остановлен, платёжный сервис паузу больше не подписывает. ${SAFE_PAUSE_AFTER}` };
}
/**
 * Safe mode: the most a thief holding the payout key could take from the Safe within 24 hours, from what the module showed (ledger units).
 * Each payment of the thief can name a new invented player, so the limits of a player do not hold; every payment within one 24 hours falls
 * into one window of the casino day, so together they stay within the casino's day at this balance (casinoDay, its whole day: payments
 * older than 24 hours leave the window meanwhile), and the Safe never goes below the reserve (surplus, zero while paused). The balance
 * grows with deposits swept in; the bound is for the balance read now.
 */
export const safeWorstDay = (left: { casinoDay: string; surplus: string }) => {
  const day = BigInt(left.casinoDay), surplus = BigInt(left.surplus);
  return String(day < surplus ? day : surplus);
};
/** A share of hundredths of a percent as the cabinet writes it: 500 is «5%», 1250 is «12,5%». */
const percent = (bps: number) => (bps / 100).toString().replace('.', ',') + '%';
/**
 * The Safe part of a network's card in Safe mode, as lines of a title, a value and a level (critical, warning or none): the Safe, the
 * module and the payout key, the module's state and limits, what is left today and the last check with what to do. `money` writes ledger
 * units, `date` a time and `coin` is the symbol of the coin the module pays.
 */
export function chainSafeLines(s: ChainPayoutSafeStatus, money: (units: string) => string, date: (ms: number) => string) {
  const coin = s.token ?? 'USDC';
  const lines: { title: string; value: string; level: '' | 'warning' | 'critical' }[] = [];
  const add = (title: string, value: string, level: '' | 'warning' | 'critical' = '') => lines.push({ title, value, level });
  const v = s.view, c = s.check;
  add('Safe с деньгами игроков', s.safe);
  add('Модуль вывода', s.module);
  add('Ключ выводов (плательщик модуля)', s.sender ?? 'не загружен');
  if (v?.payer && s.sender && v.payer !== s.sender) add('Плательщик в модуле', `${v.payer}: это не ключ выводов`, 'critical');
  add('Состояние модуля', !v || v.paused === null ? 'ещё не читалось' : v.paused ? 'на паузе: выплаты остановлены, снять паузу может только Safe' : 'работает',
    v?.paused ? 'critical' : '');
  if (v?.limits) {
    const l = v.limits;
    add('Лимиты модуля', `одна выплата от ${money(l.minimum)} до ${money(l.maximum)} ${coin} и не больше ${percent(l.singleBps)} баланса Safe; игрок за 24 часа `
      + `до ${money(l.playerDay)} ${coin} (${percent(l.playerBps)}) и не больше ${l.withdrawals} ${l.withdrawals === 1 ? 'вывода' : 'выводов'}; казино за 24 часа `
      + `до ${money(l.casinoDay)} ${coin} (${percent(l.casinoBps)}); неприкосновенный остаток ${money(l.reserve)} ${coin}`);
  }
  if (v?.left) {
    const left = v.left, empty = BigInt(left.casinoLeft) === 0n || BigInt(left.surplus) === 0n;
    add('Осталось сейчас', `казино за 24 часа ${money(left.casinoLeft)} из ${money(left.casinoDay)} ${coin}, сверх остатка ${money(left.surplus)} ${coin}, `
      + `одна выплата до ${money(left.maximum)} ${coin}`, empty ? 'warning' : '');
    add('Если ключ выводов украдут', `за 24 часа можно потерять не больше ${money(safeWorstDay(left))} ${coin}: так устроены лимиты модуля. Лимиты `
      + 'игрока не защищают, вор может придумать сколько угодно игроков; держат суточный лимит казино и неприкосновенный остаток. Расчёт '
      + 'по нынешнему балансу Safe: пополнения его увеличивают.');
  }
  if (v) add('Модуль прочитан', date(v.at));
  const found = c.cause ? CHAIN_PAYOUT_SAFE_TEXT[c.cause] : undefined;
  const check = c.status === 'ok' ? `пройдена ${c.at === null ? '' : date(c.at)}`.trim()
    : c.status === 'mismatch' ? `не пройдена${c.at === null ? '' : ' ' + date(c.at)}: ${found ? `${found.title} ${found.fix}` : 'причина в журнале платёжного сервиса.'}`
    : c.status === 'outage' ? 'провайдеры не ответили или ответили по-разному, повтор через минуту' : 'ещё не было';
  add('Проверка в сети', check, c.status === 'mismatch' ? 'critical' : c.status === 'ok' ? '' : 'warning');
  return lines;
}
/**
 * Who signs payouts, for the network card: for Turnkey its organization and the probe signatures (a transaction that can never be mined)
 * on the chain ids payouts are signed on, with the oldest time they last passed, or the one that failed and why. `date` formats a time.
 */
export function chainSignerText(kind: ChainPayoutNetworkStatus['signer'], s: ChainPayoutSignerStatus | null | undefined, date: (ms: number) => string) {
  if (kind !== 'turnkey' && kind !== 'server') return kind === 'kms' ? 'AWS KMS' : kind === 'key-file' ? 'ключ из файла (только тестовые сети)' : 'ключ не загружен';
  const org = kind === 'server' ? '' : s?.probe?.organizationName ? `организация «${s.probe.organizationName}»` : s?.organizationId ? `организация ${s.organizationId}` : 'организация не известна';
  const name = kind === 'server' ? 'запасной сервер подписи' : `Turnkey, ${org}`;
  const numbers = (ids: number[]) => (ids.length === 1 ? 'номер сети ' : 'номера сетей ') + ids.join(', ');
  const probe = s?.probe, chains = s?.chains ?? [], passed = chains.filter(c => c.at !== null), never = chains.filter(c => c.at === null);
  if (!probe) return `${name}, пробной подписи ещё не было`;
  if (!probe.ok) {
    const cause = chainSignerRefusal(kind, probe.cause)?.title ?? chainSignerOutage(kind, probe.cause) ?? 'причина в журнале';
    return `${name}, пробная подпись ${date(probe.at)}${probe.chainId === null ? '' : ` (${numbers([probe.chainId])})`} не прошла: ${cause.replace(/\.$/, '')}`;
  }
  const oldest = passed.length ? Math.min(...passed.map(c => c.at!)) : probe.at;
  return `${name}, последняя пробная подпись ${date(oldest)}${passed.length ? ` (${numbers(passed.map(c => c.chainId))})` : ''}`
    + (never.length ? `, на ${never.length === 1 ? 'номере сети' : 'номерах сетей'} ${never.map(c => c.chainId).join(', ')} пробной подписи ещё не было` : '');
}
/**
 * The reserve signing server of a network card while Turnkey signs: ready or not, when it was checked, its address and its coin for gas.
 * Null without one. `date` formats a time and `coin` an amount in wei.
 */
export function chainStandbyLine(standby: ChainPayoutStandbyStatus | null | undefined, network: string, date: (ms: number) => string,
  coin: (wei: string) => string): { text: string; level: '' | 'warning' } | null {
  if (!standby) return null;
  const { probe } = standby, gas = standby.gas.find(g => g.network === network), low = !!gas && BigInt(gas.wei) < BigInt(gas.lowWei);
  // The key has its own form of address on TRON, told with its balance: until then none is shown, for nobody to pay to the other one.
  const key = !gas && isTronNetwork(network) ? '' : `Ключ ${gas?.address ?? standby.address}` + (gas ? `, на комиссии ${coin(gas.wei)}${low ? ` при пороге ${coin(gas.lowWei)}: пополни его заранее` : ''}` : '') + '.';
  if (!probe) return { text: `ещё не проверялся. ${key}`, level: '' };
  if (probe.ok) return { text: `готов, проверен ${date(probe.at)}. ${key}`, level: low ? 'warning' : '' };
  const refusal = chainSignerRefusal('server', probe.cause);
  return { text: `не готов, проверен ${date(probe.at)}: ${standbyFault(probe.cause)}. ${refusal ? refusal.fix.replace(SIGNER_RESUME, '').trim() + ' ' : ''}${key}`, level: 'warning' };
}
/**
 * The allowance of the own signing server in a network card; null when the server has not told it. It covers what any caller with the shared
 * secret had signed, so more than the casino has paid out is a sign of a theft. The server tells it with a signature and with its daily check,
 * so the time of the answer is shown. `coin` formats an amount in wei.
 */
export function chainSignerDailyLine(daily: ChainPayoutSignerStatus['daily'], network: string, date: (ms: number) => string,
  coin: (wei: string, round: 'up' | 'down') => string): { text: string; level: '' | 'warning' } | null {
  const d = daily?.find(item => item.network === network);
  return d ? { text: `${signerDailyText(d, coin)} (по ответу ${date(d.at)})`, level: chainSignerDailyNear(d) ? 'warning' : '' } : null;
}
/** Whether the allowance is used from CHAIN_SIGNER_DAILY_NEAR_PERCENT on, by fees or by number. */
export const chainSignerDailyNear = (d: ChainSignerDaily) => BigInt(d.feeWei) * 100n >= BigInt(d.maxFeeWei) * BigInt(CHAIN_SIGNER_DAILY_NEAR_PERCENT)
  || d.transactions * 100 >= d.maxTransactions * CHAIN_SIGNER_DAILY_NEAR_PERCENT;
const signerDailyText = (d: ChainSignerDaily, coin: (wei: string, round: 'up' | 'down') => string) => `переводов ${d.transactions} из ${d.maxTransactions}, `
  + `комиссии не больше ${coin(d.feeWei, 'up')} из ${coin(d.maxFeeWei, 'down')}`;
/** Why the reserve signer did not pass its check, in lower case as a part of a sentence. */
const standbyFault = (cause: unknown) => {
  const text = chainSignerRefusal('server', cause)?.title.replace(/\.$/, '') ?? chainSignerOutage('server', cause) ?? 'причина в журнале платёжного сервиса';
  return text[0].toLowerCase() + text.slice(1);
};
const REVIEW_TEXT: Record<string, string> = {
  manual: 'каждый вывод требует одобрения владельца',
  amount: 'сумма выше порога автоматического вывода', risk: 'высокая оценка риска адреса', 'risk-failed': 'оценка риска не получена',
  hold: 'на кошельке игрока стоит ограничение', foreign: 'номер транзакции занят чужой транзакцией',
  transfer: 'в сети найден перевод на этот адрес на эту сумму, которого нет в базе', log: 'транзакция прошла, но перевода на адрес вывода в ней нет',
  address: 'адрес стал адресом шлюза или пополнения', sanctions: 'адрес попал в санкционный список', blacklist: 'адрес попал в чёрный список эмитента монеты',
  expired: 'отправленный вывод не попал в блок, пока действовал, и больше пройти не может',
};
/** Why a payout waits for the owner, joined for the cabinet. */
export const chainPayoutReviewText = (reasons: unknown) => String(reasons ?? '').split(',').filter(Boolean).map(r => REVIEW_TEXT[r] ?? r).join(', ');

/** What check 1 or 2 found about a payout address, as the alerts write it. */
const hitCheckText = (check: string) => check === 'sanctions' ? 'в санкционном списке' : check === 'blacklist' ? 'в чёрном списке эмитента монеты'
  : check === 'address' ? 'стал адресом шлюза или пополнения' : 'не прошёл проверку';

function chainPayoutAlertText(alert: ChainAlertRow, name: string, money: (units: string) => string): { title: string; advice: string } | null {
  const p = alert.params ?? {}, text = (key: string) => String(p[key] ?? ''), payout = shortPayout(p.payout);
  const amount = `${money(text('units') || '0')} ${text('token')}`;
  switch (alert.code) {
    case 'payout-settings': return { title: `Сеть ${name}: вывод игрокам выключен.`,
      advice: text('cause') === 'sanctions' ? chainPayoutBlockText('sanctions', text('detail')) : (CHAIN_PAYOUT_BLOCK_TEXT[text('cause') as ChainPayoutBlock]
        ?? 'Причина в журнале платёжного сервиса.') + (text('detail') ? ` Подробности: ${text('detail')}` : '') };
    case 'payout-factory': return text('cause') === 'legacy' ? {
      title: `Сеть ${name}: вывод не запускается, фабрика в настройках старой сборки: сбор с неё может запустить кто угодно.`,
      advice: `${LEGACY_FACTORY_ADVICE} Уже отправленный вывод доводится до конца, новые заявки ждут в очереди.` } : {
      title: `Сеть ${name}: вывод не запускается, проверка ${text('cause') === 'chain-id' ? 'номера сети у провайдеров' : 'фабрики и кошелька казино'} не пройдена.`,
      advice: 'Сверь адрес фабрики, treasury и провайдеров в настройках сети. Заявки ждут в очереди, проверка повторяется раз в час.' };
    case 'payout-signer': {
      const kind = text('kind');
      if (kind === 'turnkey' || kind === 'server') {
        const refusal = chainSignerRefusal(kind, text('cause'));
        return { title: `${text('during') === 'probe' ? 'Пробная подпись: ' : ''}${refusal?.title ?? (kind === 'server' ? 'Запасной сервер подписи' : 'Turnkey') + ' отказал в подписи.'}`,
          advice: `${signerStopped(kind)} ${refusal?.fix ?? 'Нужен разбор журнала платёжного сервиса. ' + SIGNER_RESUME}` };
      }
      return { title: 'Подпись выводов не прошла самопроверку.',
        advice: 'Вывод во всех сетях остановлен до перезапуска платёжного сервиса. Заявки ждут в очереди, деньги игроков в резерве. Нужен разбор журнала платёжного сервиса.' };
    }
    case 'payout-signer-wait': return text('kind') === 'server' ? {
      title: `Запасной сервер подписи не отвечает дольше 15 минут: ${chainSignerOutage('server', text('cause')) ?? 'причина в журнале платёжного сервиса'}.`,
      advice: `Новые выводы ждут в очереди, деньги игроков в резерве, уже отправленные переводы доводятся до конца. ${SERVER_LATER} Платёжный сервис спрашивает `
        + 'снова сам, пауза растёт до 15 минут. Проверь, что сервер подписи запущен и доступен по адресу signingServer.url. Когда он ответит, вывод продолжится сам.' }
      : text('cause') === 'quota' ? {
      title: `Turnkey не подписывает выводы: ${CHAIN_SIGNER_OUTAGE_TEXT.quota}.`,
      advice: `Новые выводы ждут в очереди, деньги игроков в резерве, уже отправленные переводы доводятся до конца. ${SIGNER_LATER} ${SIGNER_QUOTA_FIX} `
        + 'Платёжный сервис спрашивает Turnkey снова сам, пауза растёт до 15 минут. Когда подписи снова доступны, вывод продолжится сам.' } : {
      title: `Turnkey не отвечает дольше 15 минут: ${chainSignerOutage('turnkey', text('cause')) ?? 'причина в журнале платёжного сервиса'}.`,
      advice: `Новые выводы ждут в очереди, деньги игроков в резерве, уже отправленные переводы доводятся до конца. ${SIGNER_LATER} Платёжный сервис спрашивает `
        + 'снова сам, пауза растёт до часа. Проверь страницу состояния Turnkey и выход сервера в интернет. Когда Turnkey ответит, вывод продолжится сам.' };
    case 'payout-signer-daily': case 'payout-signer-daily-near': {
      const used = p.maxFeeWei === undefined ? '' : 'Подписано за 24 часа: ' + signerDailyText({ feeWei: text('feeWei'), maxFeeWei: text('maxFeeWei'),
        transactions: Number(p.transactions), maxTransactions: Number(p.maxTransactions) }, (wei, round) => `${chainNativeAmount(wei, round)} ${text('symbol')}`) + '. ';
      const reached = alert.code === 'payout-signer-daily';
      return { title: `Сеть ${name}: запасной сервер подписи ${reached ? 'исчерпал свой предел на 24 часа, выводы ждут'
        : `использовал больше ${CHAIN_SIGNER_DAILY_NEAR_PERCENT}% своего предела на 24 часа`}.`,
      advice: used + (reached ? 'Деньги игроков в резерве, сервис спрашивает раз в 15 минут, и вывод продолжится сам, когда ранние подписи станут старше суток. '
        : 'Выводы пока идут. ') + 'Сравни число подписанных переводов с выводами казино за сутки. Если выводов столько и было, подними dailyFees или dailyTransactions в '
        + 'настройках сервера подписи (PAYOUT_SIGNER_CONFIG_FILE) и перезапусти его. Если их было меньше, подписи просит кто-то ещё: сразу поставь модуль '
        + 'на паузу из Safe, затем замени общий секрет и ключ сервера подписи.' };
    }
    case 'payout-standby': if (text('cause') === 'used') return {
      title: `Сеть ${name}: запасной сервер подписи подписывал переводы, хотя выводы идут через Turnkey. За 24 часа: ${text('transactions')}.`,
      advice: 'Если в последние сутки ты переключал подпись на него, всё в порядке. Если нет, подписи просит кто-то ещё, значит, общий секрет украден. Деньги в Safe '
        + 'он так не выведет: модуль принимает вызовы только от ключа Turnkey. Но он может сжечь монету сети на ключе запасного сервера. Замени общий секрет '
        + '(PAYOUT_SIGNER_SECRET_FILE на обеих сторонах) и не переключайся на этот сервер, пока не заменишь и его ключ.',
    };
    return text('cause') === 'gas' ? {
      title: `Сеть ${name}: на ключе запасного сервера подписи мало монеты сети: ${chainNativeAmount(p.balance, 'down')} при пороге ${chainNativeAmount(p.low, 'up')} ${text('symbol')}.`,
      advice: 'Вывод через Turnkey идёт как обычно. Пополни ключ запасного сервера заранее: без монеты сети он не сможет выводить сразу после переключения.' } : {
      title: `Запасной сервер подписи не готов: ${standbyFault(text('cause'))}.`,
      advice: `Вывод через Turnkey идёт как обычно, но переключиться на запасной сервер сейчас нельзя. `
        + `${chainSignerRefusal('server', text('cause'))?.fix.replace(SIGNER_RESUME, '').trim() ?? 'Проверь, что он запущен и доступен по адресу signingServer.url.'} Сервис проверяет его снова раз в час.` };
    case 'payout-key': return { title: `Сеть ${name}: кошелёк казино отправил транзакцию не через платёжный сервис, номер ${text('nonce')}.`,
      advice: 'Вывод в сети остановлен. Если это не второй экземпляр платёжного сервиса и не восстановление базы, ключ кошелька казино мог утечь: '
        + 'переведи остаток на новый кошелёк. Если с этим номером отправлялся вывод, он ждёт твоего решения. После разбора возобнови вывод в карточке сети.' };
    case 'limit-changed': return {
      title: `Лимит кассы изменён${name ? ` в сети ${name}` : ''}. ${chainLimitChangeText({ name: text('name') as ChainLimitName, networkName: '', beforeUnits: text('before'), units: text('after') }, money)}.`,
      advice: 'Касса уже работает по новому числу. Если это сделал не ты, смени пароль от своей почты и верни число в «Настройках», вкладка «Лимиты».' };
    case 'writeoff-auto': {
      const cancelled = Number(text('cancelled') || '0');
      return { title: `Сеть ${name}: пропавшее пополнение ${money(text('units') || '0')} ${text('token')} списано автоматически.`,
        advice: `Перевод ${shortDeposit(p.deposit)} так и не появился в сети. С игрока ${text('player')} списано ${money(text('taken') || '0')} USD`
          + `${cancelled ? `, отменено выводов: ${cancelled}` : ''}. Если перевод всё-таки есть в обозревателе блоков, нажми «Вернуть игроку» `
          + 'в кабинете: «Настройки», «Сети», «Разобранные пополнения». Кнопка видна неделю.' };
    }
    case 'writeoff-owner': return { title: `Сеть ${name}: пропавшее пополнение ${money(text('units') || '0')} ${text('token')} ждёт твоего решения.`,
      advice: (text('cause') === 'choice' ? 'Само оно не списывается: у игрока есть свои деньги, и выиграно вперемешку с ними. '
        : text('cause') === 'late' ? LATE_TEXT + ' ' : `Автоматическое списание не прошло ${AUTO_WRITE_OFF_TRIES} раза подряд. `)
        + `Игрок: ${text('player')}. Выводы этого игрока ждут. Открой «Главную» кабинета и нажми «Списать и закрыть»`
        + (text('cause') === 'choice' ? ': там видно, сколько выиграно, и ты выбираешь, что списать.' : ': если списать нельзя, форма назовёт причину.') };
    case 'writeoff-burst': return { title: `Сеть ${name}: из сети пропало сразу больше ${text('limit') || AUTO_WRITE_OFF_BURST} пополнений.`,
      advice: `Настоящий откат окончательного блока бывает очень редко, скорее неисправны провайдеры сети или её настройки. Сам сервис эти пополнения `
        + `не списывает, ждут разбора: ${text('count')}. Проверь провайдеров сети и транзакции в обозревателе блоков, потом разбери каждое пополнение `
        + 'на «Главной» кабинета.' };
    case 'casino-request': return { title: `Сеть ${name}: запрошен вывод денег казино, ${money(text('units') || '0')} ${text('token') || 'USDC'}.`,
      advice: `Адрес: ${text('address')}. Без подписи с твоего телефона деньги не уйдут. Если это сделал не ты, ничего не подписывай в Safe, смени пароль от своей почты `
        + 'и отмени заявку во вкладке «Деньги казино».' };
    case 'casino-cancelled': return { title: `Сеть ${name}: вывод денег казино отменён, ${money(text('units') || '0')} ${text('token') || 'USDC'}.`,
      advice: `Адрес: ${text('address')}. Если отменил не ты, смени пароль от своей почты.` };
    case 'casino-slow': return { title: `Сеть ${name}: вывод денег казино, ${money(text('units') || '0')} ${text('token') || 'USDC'}, давно не попадает в блок.`,
      advice: `Адрес: ${text('address')}. Транзакция ${text('tx')}. Скорее всего, комиссия сети выше предела из настроек, на ключе отправки кончился ${text('native') || 'ETH'} или узлы сети `
        + 'отвечают по-разному. Сервер повторяет отправку сам, второго перевода не будет. Посмотри вкладку «Деньги казино».' };
    case 'casino-paid': return { title: `Сеть ${name}: деньги казино выведены, ${money(text('units') || '0')} ${text('token') || 'USDC'}.`,
      advice: `Адрес: ${text('address')}. Транзакция ${text('tx')}. Делать ничего не нужно.` };
    case 'casino-outflow': return { title: `Сеть ${name}: из кошелька казино ушло ${money(text('units') || '0')} ${text('token')} не через кассу.`,
      advice: `Адрес: ${text('address')}. Транзакция ${text('tx')}. Если это твой перевод на сайте Safe, делать ничего не нужно. Если нет, ключ выводов или твой телефон в чужих руках: `
        + 'сразу поставь модуль вывода на паузу в Safe и переведи остаток на новый кошелёк.' };
    case 'balance-credit': return {
      title: text('kind') === 'return' ? `Игроку вернули списанное пополнение: ${money(text('units') || '0')} USD.` : `Игроку начислили ${money(text('units') || '0')} USD из кабинета.`,
      advice: `Игрок: ${text('player')}. Деньги взяты из свободного резерва казино. Если это сделал не ты, сразу смени пароль от своей почты, `
        + 'приостанови денежные операции этого игрока и отклони его выводы.' };
    case 'payout-resume': return { title: `Сеть ${name}: вывод возобновлён владельцем.`, advice: `Что проверено: ${text('reason')}` };
    case 'payout-approval': return { title: `Сеть ${name}: вывод ${payout} на ${amount} ждёт решения.`,
      advice: `Причина: ${chainPayoutReviewText(p.reasons) || 'не указана'}. Одобри или отклони вывод на «Главной» кабинета. Отклонение вернёт деньги игроку.` };
    case 'payout-hit': return { title: `Сеть ${name}: вывод ${payout} на ${amount} отклонён, адрес ${text('check') === 'sanctions' ? 'в санкционном списке'
      : text('check') === 'blacklist' ? 'в чёрном списке эмитента монеты' : 'нельзя использовать для вывода'}.`,
      advice: 'Деньги вернулись на баланс игрока. Проверь игрока и его другие заявки.' };
    case 'payout-check': return { title: `Сеть ${name}: проверка адреса вывода ${payout} не отвечает, попыток ${text('fails')}.`,
      advice: 'Заявка не пройдёт без проверки, проверка повторяется сама. Если так долго, проверь провайдеров сети и санкционный список.' };
    case 'payout-risk': return { title: `Сеть ${name}: оценка риска адреса вывода ${payout} не получена (${text('code') || 'ошибка'}).`,
      advice: 'Заявка ждёт твоего решения. Проверь адрес вручную и тариф MistTrack.' };
    case 'payout-tokens': return { title: `Сеть ${name}: в кошельке казино не хватает ${text('token')} на вывод ${payout}.`,
      advice: `Нужно ${money(text('needed') || '0')} ${text('token')}, в кошельке ${money(text('balance') || '0')}. Пополни кошелёк казино, вывод продолжится сам. Игрок видит «в обработке».` };
    case 'payout-gas-empty': return { title: `Сеть ${name}: в кошельке казино не хватает ${text('symbol')} на комиссию вывода.`,
      advice: `Нужно не меньше ${chainNativeAmount(p.needed, 'up')} ${text('symbol')}, в кошельке ${chainNativeAmount(p.balance, 'down')}. Пополни кошелёк, вывод продолжится сам.` };
    case 'payout-gas-low': return {
      title: `Сеть ${name}: в кошельке казино ${chainNativeAmount(p.balance, 'down')} ${text('symbol')}, это ниже порога ${chainNativeAmount(p.low, 'up')} ${text('symbol')}.`,
      advice: 'Вывод пока идёт. Пополни монету сети в кошельке казино, иначе выводы остановятся.' };
    case 'payout-fee': return { title: `Сеть ${name}: вывод ${payout} ждёт, нужная цена транзакции выше предела ${text('cap')} gwei.`,
      advice: 'Вывод продолжится, когда комиссия снизится. Если ждать нельзя, подними maxFeeGwei в блоке payout. '
        + 'Отмена зависшего вывода тоже ждёт этого: её транзакция должна быть дороже последней попытки.' };
    case 'payout-estimate': return text('cause') === 'token'
      ? { title: `Сеть ${name}: вывод ${payout} не отправить, монеты ${text('token')} больше нет в настройках сети.`,
        advice: 'Верни монету в настройки кассы с прежним адресом и числом знаков и перезапусти платёжный сервис. Деньги игрока в резерве, заявка и следующие за ней ждут.' }
      : text('cause') === 'gas'
      ? { title: `Сеть ${name}: перевод вывода ${payout} требует ${text('gas')} газа, а на один вывод разрешено не больше ${text('cap')}.`,
        advice: 'Заявка ждёт в очереди, повтор через 15 минут. Если так долго, проверь монету в обозревателе блоков: обычный вывод требует меньше 300 000 газа, в Ethereum меньше 900 000.' }
      : { title: `Сеть ${name}: перевод вывода ${payout} не проходит пробный запуск.`,
        advice: 'Монета может быть на паузе у эмитента или кошелёк казино заморожен. Проверь в обозревателе блоков. Заявка ждёт в очереди, повтор через 15 минут.' };
    case 'payout-stuck': return { title: `Сеть ${name}: транзакция вывода ${payout} не попадает в блок больше часа.`,
      advice: 'Цена повышается сама в пределах maxFeeGwei. Если так долго, проверь комиссию сети и провайдеров. Если вывод нужно остановить, отмени зависший вывод: '
        + 'кошелёк казино отправит себе пустую транзакцию с тем же номером, деньги вернутся игроку, когда она станет окончательной.' };
    case 'payout-rejected': return { title: `Сеть ${name}: оба провайдера отвергли транзакцию вывода ${payout}.`,
      advice: 'Деньги игрока в резерве, номер транзакции закреплён за этим выводом. Через 6 часов она будет подписана заново по текущей цене. '
        + 'Если отказ повторяется, нужен разбор журнала; вывод можно отменить как зависший.' };
    case 'payout-reverted': return { title: `Сеть ${name}: перевод вывода ${payout} на ${amount} откатился.`,
      advice: 'Деньги вернулись на баланс игрока, монеты остались в кошельке казино. Проверь монету и кошелёк казино в обозревателе блоков.' };
    case 'payout-receipt': return { title: `Сеть ${name}: провайдеры по-разному описывают транзакцию вывода ${payout}.`,
      advice: 'Вывод не завершится, пока провайдеры не сойдутся. Если так долго, замени провайдера.' };
    case 'payout-log': return { title: `Сеть ${name}: транзакция вывода ${payout} на ${amount} прошла, но перевода на адрес вывода в ней нет.`,
      advice: 'Деньги игрока остаются в резерве, вывод ждёт твоего решения. Сверь транзакцию в обозревателе блоков: если монеты дошли, отметь вывод '
        + 'выплаченным с хешем перевода; если нет, отклони вывод, деньги вернутся игроку.' };
    case 'payout-found': return { title: `Сеть ${name}: в сети найден перевод вывода ${payout} на ${amount}, которого нет в базе.`,
      advice: 'Вывод не отправляется заново и деньги игроку сами не вернутся. Скорее всего база восстановлена из старой копии. Сверь перевод в '
        + 'обозревателе блоков и отметь вывод выплаченным с его хешем.' };
    case 'payout-limit': return text('scope') === 'share'
      ? { title: `Сеть ${name}: вывод ${payout} на ${money(text('units') || '0')} USD ждёт, он не помещается в процент на сутки.`,
        advice: `Сейчас все игроки вместе могут вывести за 24 часа ${money(text('day') || '0')} USD. Вывод уйдёт сам, когда предел освободится или вырастет. `
          + 'Быстрее: подними процент в «Настройках», вкладка «Лимиты», или пополни кошелёк казино.' }
      : text('scope') === 'casino'
      ? { title: `Сеть ${name}: суточный лимит отправленных выводов исчерпан.`,
        advice: 'Выводы ждут в очереди и уйдут сами, когда за последние сутки будет отправлено меньше лимита. Если лимит мал, измени casinoDailyUnits в блоке payout.' }
      : { title: `Сеть ${name}: вывод ${payout} ждёт, суточный лимит отправленных выводов игрока исчерпан.`,
        advice: 'Вывод уйдёт сам, когда за последние сутки игроку будет отправлено меньше лимита. Другие выводы идут своим порядком.' };
    case 'payout-cancelled': return { title: `Сеть ${name}: зависший вывод ${payout} на ${amount} отменён.`,
      advice: 'Пустая транзакция кошелька казино заняла номер вывода, перевода в сети нет. Деньги вернулись на баланс игрока.' };
    case 'payout-provider': {
      // A refused address whose money cannot return yet: the provider's role only, never its address, and what went wrong with it.
      const who = text('cause') === 'wrong-chain' || text('cause') === 'behind'
        ? (text('role') === 'primary' ? 'основной провайдер' : text('role') === 'secondary' ? 'второй провайдер' : 'провайдер сети')
        : CHAIN_ROLE_TEXT[text('role') as ChainProviderRole] ?? 'провайдеров сети';
      const fault = text('cause') === 'wrong-chain' ? `${who} отвечает данными другой сети` : text('cause') === 'behind' ? `${who} отстаёт от сети`
        : `нет ответа от ${who}`;
      return { title: `Сеть ${name}: адрес вывода ${payout} ${hitCheckText(text('check'))}, но вернуть деньги игроку пока нельзя: ${fault}.`,
        advice: 'Прежде чем вернуть деньги, сервис ищет в сети перевод этого вывода. Пока поиск не удался, деньги остаются в резерве, вывод не '
          + 'отправляется. Поиск повторяется сам. ' + (text('cause') === 'wrong-chain'
            ? 'Проверь адрес этого провайдера в настройках сети: он должен обслуживать сеть с номером из настроек (chainId).'
            : 'Если так долго, проверь провайдера сети.') };
    }
    case 'payout-hit-wait': {
      const why = text('cause') === 'finality' ? 'сеть давно не делает блоки окончательными'
        : text('cause') === 'budget' ? 'суточный предел запросов к провайдерам сети почти исчерпан' : 'поиск по истории сети не дошёл до конца';
      return { title: `Сеть ${name}: адрес вывода ${payout} ${hitCheckText(text('check'))}, но вернуть деньги игроку пока нельзя: ${why}.`,
        advice: 'Прежде чем вернуть деньги, сервис ищет в сети перевод этого вывода, а поиск отложен больше 30 минут. Деньги остаются в резерве, '
          + 'вывод не отправляется, следующие выводы в очереди идут без него. Поиск повторяется сам. ' + (text('cause') === 'finality'
            ? 'Проверь состояние сети и её провайдеров в обозревателе блоков.'
            : text('cause') === 'budget' ? 'Поиск продолжится после обновления счётчика в 03:00 по Москве; если предел мал, увеличь dailyRequestBudget.'
            : 'Проверь в карточке сети, не остановлена ли она и пройдена ли проверка фабрики, и отвечают ли провайдеры сети.') };
    }
    case 'payout-call': return text('cause') === 'approval'
      ? { title: `Сеть ${name}: вывод ${payout} нельзя подписать без одобрения владельца.`,
        advice: 'В режиме Safe каждый вывод одобряет владелец. Одобри вывод в кабинете или отклони его. Выводы за ним в очереди уходят без него.' }
      : text('cause') === 'device'
      ? { title: `Сеть ${name}: вывод ${payout} одобрен, но не подписан на устройстве владельца Safe.`,
        advice: 'Подпиши вывод на устройстве, он уйдёт на следующем шаге. Выводы за ним в очереди уходят без него.' }
      : { title: `Сеть ${name}: вывод ${payout} нельзя подписать, для него не записан кошелёк Safe.`,
        advice: 'Так бывает после транзакции кошелька казино не через платёжный сервис. Другой кошелёк вместо него не подставляется. Деньги остаются '
          + 'в резерве: отклони вывод или отметь его выплаченным. Выводы за ним в очереди уходят без него.' };
    case 'payout-slow': {
      const others = Number(p.waiting ?? 1) - 1;
      return { title: `Сеть ${name}: одобренный вывод на ${amount} не уходит уже ${text('minutes')} мин.${others > 0 ? ` За ним в очереди ждут ещё: ${others}.` : ''}`,
        advice: `${chainPayoutWaitText(text('reason') as ChainPayoutWait, null) ?? 'Причина в карточке сети: «Настройки», «Сети».'} Деньги игрока в резерве. Не отправляй их `
          + 'вручную: когда причина уйдёт, касса отправит свой перевод, и игрок получит деньги дважды.' };
    }
    case 'payout-step': return { title: `Сеть ${name}: шаг вывода не выполнен.`,
      advice: 'Шаг повторяется сам через минуту. Если сбой длится больше 30 минут, проверь провайдеров сети.' };
    case 'payout-safe-pause': return chainSafePauseText(name, { state: text('state') as ChainPayoutSafePause['state'], cause: text('cause') || null,
      nonce: text('nonce'), module: text('module') });
    case 'payout-safe-owner': return text('delegate')
      ? { title: `Сеть ${name}: к кошельку владельца Safe ${text('owner')} подключён «умный аккаунт» (контракт ${text('delegate')}).`,
        advice: 'Через этот код за владельца может действовать не только телефон. Сама эта находка выводы не останавливает. Отключи «Смарт-счет» в кошельке '
          + 'телефона (MetaMask: имя счёта, ⋮, «Сведения о счете», «Смарт-счет») и проверяй его после каждой отправки с телефона. Проверка повторяется раз в сутки.' }
      : { title: `Сеть ${name}: владелец Safe ${text('owner')} не обычный кошелёк, а контракт.`,
        advice: 'За такого владельца подписывает код контракта, а не телефон. Сама эта находка выводы не останавливает. Проверь владельцев Safe на сайте Safe '
          + '(настройки, владельцы). Проверка повторяется раз в сутки.' };
    case 'payout-safe': {
      const found = CHAIN_PAYOUT_SAFE_TEXT[text('cause') as ChainPayoutSafeCause];
      return { title: `Сеть ${name}: вывод остановлен, ${found?.title ?? 'проверка Safe и модуля вывода не пройдена.'}`,
        advice: `${found?.fix ?? 'Причина в журнале платёжного сервиса.'} Новые выводы не подписываются, заявки ждут в очереди, деньги игроков в резерве. `
          + 'Проверка повторяется раз в 10 минут, после исправления вывод продолжится сам.' };
    }
    default: return null;
  }
}

/**
 * What needs the owner now, from the current state: an item disappears once its cause is gone.
 * Critical items come first.
 */
export function chainAttention(status: ChainGatewayStatus, now: number): { level: 'critical' | 'warning'; network: string; text: string }[] {
  const items: { level: 'critical' | 'warning'; network: string; text: string }[] = [];
  for (const n of status.networks) {
    const add = (level: 'critical' | 'warning', text: string) => items.push({ level, network: n.id, text: inNetworkWords(n.id, text) });
    if (n.halt) add('critical', `Сеть ${n.name} остановлена, пополнения в ней не зачисляются.`);
    if (n.skipped.stuck > 0) add('critical', `Сеть ${n.name}: отложенные блоки не читаются (${n.skipped.stuck}).`);
    if (n.review.recent > 0) add('critical', `Сеть ${n.name}: пополнения на ручном разборе за 7 дней: ${n.review.recent}.`);
    if (status.alerts.some(a => a.network === n.id && a.code === 'address' && now - a.lastAt < DAY_MS)) add('critical', `Сеть ${n.name}: адреса пополнения скрыты от игроков.`);
    if (n.limited) add('warning', `Сеть ${n.name}: поиск переводов замедлен до 03:00 по Москве.`);
    if (n.pending.stuck > 0) add('warning', `Сеть ${n.name}: переводы долго не подтверждаются (${n.pending.stuck}).`);
    if ((n.risk?.review ?? 0) > 0) add('warning', `Сеть ${n.name}: пополнения на проверке ждут твоего решения: ${n.risk!.review}.`);
    if ((n.finality?.rolledBack ?? 0) > 0) {
      add('critical', `Сеть ${n.name}: пополнения пропали из сети после отката блока: ${n.finality!.rolledBack}. Выводы этих игроков ждут `
        + (status.autoWriteOff ? `разбора: что можно, сервис спишет сам через ${AUTO_WRITE_OFF_AFTER_MS / 60_000} минут, остальное ждёт тебя на «Главной».` : 'твоего разбора.'));
    }
    if ((n.finality?.stuck ?? 0) > 0) add('warning', `Сеть ${n.name}: окончательность пополнений долго не подтверждается (${n.finality!.stuck}).`);
    const sweep = n.sweep;
    if (!sweep) continue;
    // Waiting for the amount, the budget or an estimate check, and sweeping switched off, are ordinary: a healthy gateway stays silent.
    const wait = sweep.wait?.reason, since = sweep.wait?.since ?? null, balance = weiValue(sweep.gas.balanceWei), low = weiValue(sweep.gas.lowWei);
    // A foreign transaction took the number of a sweep, or both providers counted more transactions of the gas payer: the key may have leaked.
    // The payment service counts both over 7 days; the report of an older one has only the newest alert rows to look at.
    const keyAlerts = sweep.key ? sweep.key.recent > 0 : status.alerts.some(a => a.network === n.id && a.code === 'sweep-key' && now - a.lastAt < RECENT_MS);
    if ((sweep.foreign?.recent ?? 0) > 0 || keyAlerts) {
      add('critical', `Сеть ${n.name}: ключ оплаты комиссий использован вне платёжного сервиса, проверь, не утёк ли он.`);
    }
    if (wait === 'gas') add('critical', `Сеть ${n.name}: сбор ждёт пополнения адреса оплаты комиссий.`);
    if (wait === 'factory') add('critical', `Сеть ${n.name}: сбор не запускается, фабрика или провайдеры не прошли проверку.`);
    if (wait === 'sweeper') add('critical', `Сеть ${n.name}: сбор остановлен, фабрика не принимает сбор от адреса оплаты комиссий.`);
    if (wait === 'signer') add('critical', `Сеть ${n.name}: подпись сбора остановлена до перезапуска платёжного сервиса.`);
    if (wait === 'rejected') add('critical', `Сеть ${n.name}: провайдеры отвергли транзакцию сбора.`);
    if (sweep.tokenWaits.length) add('critical', `Сеть ${n.name}: монета не переводится в кошелёк казино (${sweep.tokenWaits.map(t => t.token).join(', ')}).`);
    // Older freezes stay in the list of addresses only, or the dot would never go out.
    if (sweep.frozen.recent > 0) add('critical', `Сеть ${n.name}: адреса, замороженные эмитентом за 7 дней: ${sweep.frozen.recent}.`);
    // Counted by the payment service; the report of an older one has only the newest frozen rows to look at.
    const emptied = sweep.frozen.emptied
      ?? (status.frozen ?? []).filter(f => f.network === n.id && f.emptiedAt !== undefined && now - f.emptiedAt < RECENT_MS).length;
    if (emptied > 0) add('critical', `Сеть ${n.name}: замороженных адресов с расхождением за 7 дней: ${emptied}.`);
    // The gas payer matters only while sweeps start or one is open; a reading of another payer is not sent at all.
    if ((sweep.enabled || sweep.open) && balance !== null && low !== null && balance < low) add('warning', `Сеть ${n.name}: на адресе оплаты комиссий меньше порога.`);
    if (wait === 'fee' && since !== null && now - since >= CHAIN_SWEEP_FEE_ALERT_MS) {
      add('warning', `Сеть ${n.name}: сбор отложен из-за высокой комиссии больше 6 часов.`);
    }
    if (wait === 'retry' && since !== null && now - since >= CHAIN_SWEEP_RETRY_ALERT_MS) {
      add('warning', `Сеть ${n.name}: шаг сбора не выполняется больше 30 минут, проверь провайдеров сети.`);
    }
    if (sweep.open && sweep.open.minedBlock === null && now - sweep.open.createdAt >= CHAIN_SWEEP_STUCK_MS) {
      add('warning', `Сеть ${n.name}: транзакция сбора не попадает в блок больше часа.`);
    }
    if (wait === 'reverted') add('warning', `Сеть ${n.name}: транзакция сбора откатилась, повтор через 6 часов.`);
  }
  for (const n of status.payouts?.networks ?? []) {
    const add = (level: 'critical' | 'warning', text: string) => items.push({ level, network: n.id, text: inNetworkWords(n.id, text) });
    if (n.stop?.pause && (n.stop.pause.state === 'failed' || n.stop.pause.state === 'late')) {
      add('critical', `Сеть ${n.name}: ключ выводов использован не через платёжный сервис, поставить модуль на паузу им не вышло. Поставь модуль на паузу `
        + 'из Safe немедленно.');
    } else if (n.stop) add('critical', n.stop.signer ? `Сеть ${n.name}: вывод остановлен, ${n.stop.signerKind === 'server' ? 'запасной сервер подписи' : 'Turnkey'} отказал в подписи.`
      : `Сеть ${n.name}: вывод остановлен, кошелёк казино отправил чужую транзакцию.`);
    else if (n.block === 'safe') {
      const found = CHAIN_PAYOUT_SAFE_TEXT[n.blockDetail as ChainPayoutSafeCause];
      add('critical', `Сеть ${n.name}: вывод остановлен, ${found ? `${found.title} ${found.fix}` : CHAIN_PAYOUT_BLOCK_TEXT.safe}`);
    } else if (n.block && n.block !== 'off' && n.block !== 'mainnet') add('critical', `Сеть ${n.name}: вывод игрокам выключен. ${chainPayoutBlockText(n.block, n.blockDetail)}`);
    if (n.wait?.reason === 'tokens') add('critical', `Сеть ${n.name}: в кошельке казино не хватает монет на вывод.`);
    if (n.wait?.reason === 'gas') add('critical', `Сеть ${n.name}: в кошельке казино не хватает монеты сети на комиссию вывода.`);
    if (n.wait?.reason === 'factory') add('critical', `Сеть ${n.name}: вывод не запускается, фабрика или провайдеры не прошли проверку.`);
    if (n.wait?.reason === 'signer-daily') add('critical', `Сеть ${n.name}: запасной сервер подписи исчерпал свой предел на 24 часа, выводы ждут.`);
    if (n.wait?.reason === 'limit') add('warning', `Сеть ${n.name}: выводы ждут, суточный лимит отправленных выводов исчерпан.`);
    // A used up quota has one line of its own below, with what to do.
    if (n.wait?.reason === 'signer' && now - n.wait.since >= CHAIN_SIGNER_WAIT_ALERT_MS && status.payouts?.signer?.outage?.cause !== 'quota') add('warning', `Сеть ${n.name}: выводы ждут ${n.signer === 'server' ? 'запасной сервер подписи' : 'Turnkey'} дольше 15 минут.`);
    if (n.wait?.reason === 'safe' && now - n.wait.since >= CHAIN_SWEEP_RETRY_ALERT_MS) {
      add('warning', `Сеть ${n.name}: проверка Safe и модуля вывода не проходит больше 30 минут, проверь провайдеров сети.`);
    }
    if (n.wait?.reason === 'gas-cap' || n.wait?.reason === 'estimate') add('warning', `Сеть ${n.name}: перевод вывода не проходит пробный запуск.`);
    if (n.queue.approval > 0) add('warning', `Сеть ${n.name}: выводы ждут твоего решения: ${n.queue.approval}.`);
    const gas = weiValue(n.balances.gasWei), low = weiValue(n.balances.lowGasWei);
    if (n.enabled && gas !== null && low !== null && gas < low) add('warning', `Сеть ${n.name}: в кошельке казино меньше порога монеты сети.`);
    if (n.queue.inflight && n.queue.inflight.seenBlock === null && n.queue.inflight.signedAt !== null && now - n.queue.inflight.signedAt >= CHAIN_SWEEP_STUCK_MS) {
      add('warning', `Сеть ${n.name}: транзакция вывода не попадает в блок больше часа.`);
    }
  }
  if (status.payouts?.signer?.outage?.cause === 'quota') {
    items.push({ level: 'critical', network: '', text: `Закончились подписи Turnkey по тарифу, выводы ждут. ${SIGNER_QUOTA_FIX}` });
  }
  const standby = status.payouts?.signer?.standby;
  if (standby?.probe && !standby.probe.ok) {
    items.push({ level: 'warning', network: '', text: `Запасной сервер подписи не готов: ${standbyFault(standby.probe.cause)}.` });
  }
  for (const d of standby ? status.payouts?.signer?.daily ?? [] : []) {
    if (d.transactions > 0) items.push({ level: 'warning', network: d.network, text: `Сеть ${status.payouts!.networks.find(n => n.id === d.network)?.name ?? d.network}: `
      + 'запасной сервер подписи подписывал переводы, хотя выводы идут через Turnkey.' });
  }
  for (const g of standby?.gas ?? []) {
    if (BigInt(g.wei) < BigInt(g.lowWei)) {
      const name = status.payouts!.networks.find(n => n.id === g.network)?.name ?? g.network;
      items.push({ level: 'warning', network: g.network, text: `Сеть ${name}: на ключе запасного сервера подписи меньше порога монеты сети.` });
    }
  }
  if (status.payouts?.sanctions.error) items.push({ level: 'critical', network: '', text: 'Свой санкционный список не читается, выводы ждут проверки.' });
  for (const l of status.payouts?.sanctions.lists ?? []) {
    if (l.state === 'stale') items.push({ level: 'critical', network: '', text: `Санкционный список ${sanctionsListName(l.list)} устарел, выводы ждут.` });
    else if (l.state === 'none' && l.fault) items.push({ level: 'critical', network: '', text: `Санкционный список ${sanctionsListName(l.list)} не загружен, выводы ждут.` });
    else if (l.state === 'unconfirmed') items.push({ level: 'warning', network: '', text: `Санкционный список ${sanctionsListName(l.list)} давно не обновлялся.` });
    else if (l.state === 'frozen') items.push({ level: 'warning', network: '', text: `Санкционный список ${sanctionsListName(l.list)}: давно нет новых публикаций.` });
  }
  // Held deposits of networks the report does not list (removed from the settings) wait for the owner too.
  const unlisted = (status.depositCheckTotal ?? 0) - status.networks.reduce((sum, n) => sum + (n.risk?.review ?? 0), 0);
  if (unlisted > 0) items.push({ level: 'warning', network: '', text: `Пополнения на проверке в сетях вне настроек шлюза ждут твоего решения: ${unlisted}.` });
  const lost = (status.rollbackTotal ?? 0) - status.networks.reduce((sum, n) => sum + (n.finality?.rolledBack ?? 0), 0);
  if (lost > 0) items.push({ level: 'critical', network: '', text: `Пополнения, пропавшие из сети в сетях вне настроек шлюза, ждут твоего разбора: ${lost}.` });
  if ((status.outsideTotal ?? 0) > 0) {
    items.push({ level: 'warning', network: '', text: `Зачисленные пополнения сетей вне настроек шлюза не станут окончательными сами: ${status.outsideTotal}. `
      + 'Выводы этих игроков ждут твоего разбора.' });
  }
  const usage = status.depositRiskUsage;
  if (usage && usage.budget !== null && usage.requests >= usage.budget) {
    items.push({ level: 'critical', network: '', text: 'Суточный лимит запросов к MistTrack исчерпан: новые пополнения не проверяются до 03:00 по Москве.' });
  }
  if (usage && usage.budget === null) {
    items.push({ level: 'critical', network: '', text: 'Не задан суточный лимит запросов к MistTrack: пополнения не проверяются.' });
  }
  const telegram = status.telegram?.fault;
  if (telegram && now - telegram.since >= CHAIN_TELEGRAM_ALERT_MS) {
    items.push({ level: 'warning', network: '', text: `Уведомления в Telegram не доходят: ${CHAIN_TELEGRAM_FAULT_TEXT[telegram.cause] ?? 'причина в журнале платёжного сервиса'}.` });
  }
  return [...items.filter(i => i.level === 'critical'), ...items.filter(i => i.level === 'warning')];
}

const weiValue = (value: unknown) => typeof value === 'string' && /^[0-9]{1,78}$/.test(value) ? BigInt(value) : null;
