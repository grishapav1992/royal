import type { DatabaseRow, PostgresDatabase } from '../database';
import {
  chainUtcDay, type ChainAlertCode, type ChainFrozenRow, type ChainGatewayStatus, type ChainSweepNetworkStatus, type ChainSweepRow,
  type ChainSweepWaitReason,
} from '../../src/shared/chainGatewayAdmin';
import { versionSalt } from './address';
import type { ChainGatewayConfig, ChainNetwork, ChainToken } from './config';
import { ledgerUnits, type ChainDepositStore } from './deposits';
import { counterOn, depositAddressOfSalt, derivationKey, factoryBuildOn, forwarderLogicOn, forwarderMatchesOn, isTron, isTronId, priceText } from './family';
import { addressTopic, ChainRpcError } from './rpc';
import type { GasSigner } from './signer';
import type { SweepFees, SweepReceipt, SweepRpc } from './sweep-rpc';
import {
  GAS_PRICE_ORACLE, MAX_TX_GAS, SWEEPER_SELECTOR, SWEPT_TOPIC, balanceOfCall, buildSweepTransaction, dearState, gasCeiling, l1FeeCall, signedRaw,
  signingDigest, sweepCalldata, sweeperAnswer, transactionHash, transferCall, tronBandwidthFee, tronForwardCall, unsignedTransaction, word, type TronPart,
} from './transaction';
import { SUN, readTronSigned } from './tron';
import { tronReference } from './tron-rpc';

// Moves money already on player deposit addresses to the casino wallet (treasury) fixed in the factory.
// Crediting is untouched: the sweeper only reads chain_deposits, chain_addresses and chain_networks, never takes the ledger lock
// and never halts a network. While the scanner has halted a network, the sweeper sends no request there.
// On TRON the same work has other means: the factory numbers the sweeps itself, a transaction waits for a block only until its own end and its
// price is never raised (renew), and energy from staked coin is spent before the coin.
// It signs one kind of transaction only: factory.sweep(salts, token) with value 0, paid by the gas payer. The factory accepts a sweep only
// from its sweeper (set to the gas payer) and from the treasury, so the sweeper reads factory.sweeper() at both providers before every new
// sweep.
// Every signed attempt is saved before it is sent, and only saved bytes are sent, so a crash never loses or changes a transaction.
// Every provider request is counted as kind 'sweep' in the scanner's daily budget; console lines name only the network,
// sweep, nonce, attempt and number of addresses, never the key, the gas payer, signatures, transactions, hashes or providers.

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** How often a network without an open sweep looks at the database. */
export const DECIDE_MS = 5 * MINUTE;
/** Retry after a gas price or fee share above the limits. */
export const FEE_WAIT_MS = 15 * MINUTE;
/** Retry after too little gas on the gas payer. */
export const GAS_WAIT_MS = 30 * MINUTE;
/** Refresh of the gas payer balance while idle. */
export const GAS_REFRESH_MS = 6 * HOUR;
/** Retry of the factory check, a paused token, an abnormal gas estimate or a factory whose sweeper is not the gas payer. */
export const CHECK_WAIT_MS = HOUR;
/** Pause of a network after a reverted sweep or one both providers refused. */
export const PAUSE_MS = 6 * HOUR;
/** Pause of a network after a provider failure. */
export const RETRY_MS = MINUTE;
/** From this share of either provider's daily budget no new sweep starts; an open one is always carried on. */
export const BUDGET_STOP_PERCENT = 90;
const BUDGET_WAIT_MS = 15 * MINUTE;
/** Gas per transaction, per address with a new clone and per address with a deployed one, only to choose addresses. */
export const GAS_TX = 30_000n, GAS_NEW = 100_000n, GAS_KNOWN = 50_000n;
/** An estimate above GAS_TX + addresses × this is abnormal: nothing is signed. */
export const GAS_ANOMALY_PER_ADDRESS = 200_000n;
/**
 * The same on TRON, in units of energy. Its USDT takes 64 285 of them for a transfer, 130 285 to a wallet that holds none yet, and a new clone
 * about 58 000 (read from the network on 25.12.2026). own: what the factory itself takes beside the transfers, first: once more for its first count.
 */
const TRON_ENERGY = { tx: 12_000n, known: 95_000n, fresh: 155_000n, anomaly: 350_000n, own: 12_000n, first: 15_000n };
/**
 * The same where new state is dear (dearState): one new address took 433 623 gas and each further one 294 068 (Ethereum Sepolia, 27.12.2026), most of it for
 * the clone; the first sweep of a coin also opens the balance of the casino wallet.
 */
const DEAR_STATE_GAS = { tx: 60_000n, known: 60_000n, fresh: 300_000n, anomaly: 600_000n, own: 0n, first: 0n };
const sweepGas = (id: string) => isTronId(id) ? TRON_ENERGY : dearState({ id }) ? DEAR_STATE_GAS
  : { tx: GAS_TX, known: GAS_KNOWN, fresh: GAS_NEW, anomaly: GAS_ANOMALY_PER_ADDRESS, own: 0n, first: 0n };
/** Arbitrum counts the data a transaction brings to Ethereum in its own gas, and that part follows the prices there: as much more as a payout may take. */
export const abnormalGas = (network: Pick<ChainNetwork, 'id'>, addresses: number) =>
  sweepGas(network.id).tx + gasCeiling(network, isTronId(network.id) ? 100_000n : 0n) + BigInt(addresses) * sweepGas(network.id).anomaly;
/** Gas estimates one decision may spend looking for frozen addresses. */
export const BISECT_LIMIT = 32;
export const RECHECK_MS = DAY, RECHECK_PER_STEP = 5;
/** Failed rechecks of frozen addresses in a row before the owner hears of it; each waits RETRY_MS, doubling up to CHECK_WAIT_MS. */
export const RECHECK_ALERT_FAILS = 3;
/**
 * How long the gas price of a decision that found nothing able to pay its own gas is reused: while only such small amounts wait,
 * the price is asked at most this often. A new deposit that would pay at that price asks at once.
 */
export const PRICE_KEEP_MS = HOUR;
/** Signed attempts per nonce. */
export const MAX_ATTEMPTS = 10;
/**
 * Highest fee of one transaction, gas limit times its highest price: geth and its forks refuse more by default (txfeecap of one coin).
 * No attempt is signed above it; a batch is halved instead.
 */
export const RPC_FEE_CAP_WEI = 10n ** 18n;
/** TRON itself takes no transaction whose energy may cost more than 15 000 TRX (getMaxFeeLimit). */
export const feeCap = (network: ChainNetwork) => isTron(network) ? 15_000n * 10n ** 18n : RPC_FEE_CAP_WEI;
/** Rounds in which every provider refused a never accepted attempt in words this code does not know, before that refusal counts as final. */
export const UNCLASSIFIED_ROUNDS = 3;
/** Checks at least RETRY_MS apart that find no receipt of ours for a final nonce, before the nonce counts as used outside. */
export const FOREIGN_CHECKS = 3;
const REBROADCAST_MS = 10 * MINUTE, REBROADCAST_NEW_MS = 30_000;
export const STUCK_ALERT_MS = HOUR, FEE_ALERT_MS = 6 * HOUR;
/** Reconciliation of swept amounts with recorded deposits, after the safety pass had a day to find late transfers. */
export const RECONCILE_MS = 26 * HOUR;
/** The next try of a reconciliation while the scanner may still find a transfer the sweep moved. */
export const RECONCILE_RETRY_MS = HOUR;
/** A reconciliation still held up this long after it was due is reported once a day, with what holds it up. */
export const RECONCILE_LATE_MS = 7 * DAY;
export const RECEIPT_ALERT_CHECKS = 10;
const BEHIND_ALERT_MS = 30 * MINUTE, UNACCEPTED_CHECK_MS = 15_000, FIRST_PHASE_MS = 10 * MINUTE;
/**
 * A nonce lag or disagreement lasts while every decision sees it again: one seen no later than this after the previous sighting
 * continues it, a later one starts its clock over (decisions in between ended in another wait and never compared the nonces).
 */
const LASTING_GAP_MS = 3 * RETRY_MS;
/**
 * The cabinet keeps a timed wait this long past its end: the step that renews it may still be waiting for a provider
 * (a request times out after 15 seconds, JsonRpcReader) after the worker's next tick (5 seconds, startChainGatewayWorker).
 */
export const WAIT_GRACE_MS = 15_000 + 5_000;
const CANDIDATES = 2000, RECENT_SWEEPS = 20, FROZEN_ROWS = 50, WEEK = 7 * DAY;
/**
 * Small transfers nobody is asked about yet (chain_deposit_checks.waits) do not hold an address back while they are below 5 dollars together:
 * otherwise a cent sent to every address in use would keep the casino from collecting its money. They are still never credited unchecked,
 * and one that turns out bad after the sweep is held like any other the sweep had already moved.
 */
const SMALL_SWEPT_UNITS = 5_000_000, waitsSmall = "(k.state='checking' AND k.waits IS NOT NULL)";
/**
 * A transfer to an address and token that is not settled yet and still lies on the address: found and waiting in the confirmation queue
 * (chain_pending; once confirmed it goes to the risk check), or held by the risk check (checking, waiting for the owner or frozen by the
 * owner). A sweep moves the whole balance, so such an address is not swept for that token. Only transfers above the address's sweep mark
 * (chain_sweep_marks m, joined by the query) count: one a sweep already moved, found or held after it, is in the casino wallet and holds
 * nothing back. The queue keeps each found log as JSON (storedLog in deposits.ts): the token contract, the recipient as topic 2, the block
 * as a decimal string and the log index. network, contract and address are SQL expressions of the query.
 */
const held = (network: string, contract: string, address: string) => `(EXISTS (SELECT 1 FROM chain_deposit_checks k WHERE k.network=${network}
    AND k.contract=${contract} AND k.address=${address} AND k.state<>'released' AND NOT ${waitsSmall}
    AND (m.swept_block IS NULL OR (k.block_number,k.log_index)>(m.swept_block,m.swept_log)))
  OR (SELECT coalesce(sum(k.units),0) FROM chain_deposit_checks k WHERE k.network=${network} AND k.contract=${contract} AND k.address=${address} AND ${waitsSmall}
    AND (m.swept_block IS NULL OR (k.block_number,k.log_index)>(m.swept_block,m.swept_log)))>=${SMALL_SWEPT_UNITS}
  OR EXISTS (SELECT 1 FROM chain_pending p WHERE p.network=${network} AND (p.log_json::jsonb->>'address')=${contract}
    AND (p.log_json::jsonb->'topics'->>2)=('0x'||repeat('0',24)||substr(${address},3))
    AND (m.swept_block IS NULL OR ((p.log_json::jsonb->>'blockNumber')::numeric,(p.log_json::jsonb->>'logIndex')::numeric)
      >(m.swept_block::numeric,m.swept_log::numeric))))`;
/**
 * held(), or a deposit credited at the safe block on the address and token above its sweep mark whose block is not final at both
 * providers yet, or which rolled back and the owner has not closed (chain_deposit_finality): sweeps take only final deposits confirmed by both
 * providers. A deposit a sweep already moved does not hold the address back.
 */
const unsettled = (network: string, contract: string, address: string) => `(${held(network, contract, address)}
  OR EXISTS (SELECT 1 FROM chain_deposit_finality f WHERE f.network=${network} AND f.contract=${contract} AND f.address=${address}
    AND f.state IN ('provisional','rolled_back') AND (m.swept_block IS NULL OR (f.block_number,f.log_index)>(m.swept_block,m.swept_log))))`;
/** unsettled() for the deposits d of a candidate query. */
export const UNSETTLED = unsettled('d.network', 'd.contract', 'd.address');
/** A recorded deposit d whose transaction left the chain (rolled back, closed or not): its money is not on the address. */
export const GONE = "EXISTS (SELECT 1 FROM chain_deposit_finality g WHERE g.id=d.id AND g.state IN ('rolled_back','resolved'))";
const ADDRESS_CACHE = 50_000;
/** Time before an attempt may be replaced with a higher price. */
export const replaceAfter = (network: ChainNetwork) => Math.max(MINUTE, 10 * network.blockSeconds * 1000);

type Role = 'primary' | 'secondary';
/** retry: a step failed or could not finish; it is repeated after RETRY_MS. */
type WaitReason = 'amount' | 'fee' | 'gas' | 'budget' | 'factory' | 'sweeper' | 'estimate' | 'retry';
type SendOutcome = 'accepted' | 'nonce-low' | 'underpriced' | 'funds' | 'rejected' | 'released' | 'failed';
/** Why a due replacement cannot be signed: no key, another gas payer, changed settings, a refused build, or no sweep block at all. */
type Blocked = 'signer' | 'payer' | 'settings' | 'build' | 'removed';
export interface SweepRpcs { primary: SweepRpc; secondary: SweepRpc }
interface NetworkState {
  /** Why no new sweep starts now; since stays while the reason stays. */
  wait: { reason: WaitReason; since: number; until: number } | null;
  /** Token contract -> time before which it is not swept (the issuer may have paused it). */
  tokenWaits: Map<string, number>;
  retryAt: number; nextDecisionAt: number;
  /** halt_seq the factory and providers were checked for; null until the first check of the process. */
  verifiedSeq: number | null;
  /** Since when (and last seen) the primary provider reports a lower nonce than the saved one. */
  behind: Lasting | null;
  /** Since when (and last seen) the two providers report different nonces of the gas payer. */
  disagree: Lasting | null;
  /** Since when (and last seen) the two providers name different sweepers of the factory (one may lag behind a setSweeper). */
  split: Lasting | null;
  /**
   * The factory checked for this halt_seq is of the build before 17.12.2026: no new sweep starts, but a sweep signed for it before is
   * followed to its end; checked again after `until`.
   */
  legacy: { seq: number; until: number } | null;
  /** Number of retry waits set so far: a step clears the retry wait only when it set none itself. */
  retries: number;
  /** The wait a retry replaced: the same reason coming back after the retry keeps its since (the fee alert counts from it). */
  held: { reason: WaitReason; since: number; until: number } | null;
  /** No recheck of frozen addresses before this, after a provider failure; failures in a row so far. */
  recheckAt: number; recheckFails: number;
  /**
   * Frozen addresses (`${token}|${address}`) whose balance a recheck read while their estimate waited for the sweeper, with the time:
   * their check time stays as it was, so they are skipped for RECHECK_MS and the later rows get read too. Cleared once the factory
   * accepts the gas payer again, so they are estimated at once.
   */
  waited: Map<string, number>;
  /** The price (capped at maxFeeWei) of the last decision at which nothing waiting could pay its own gas, kept until `until`. */
  smallAt: { P: bigint; energy: bigint; until: number } | null;
  /** What the last decision required on the gas payer before signing (gas limit at the highest price plus the L1 fee); for the cabinet. */
  reserve: bigint | null;
}
interface Lasting { since: number; last: number }
interface Candidate { address: string; accountId: string; salt: string; units: bigint; oldest: number; sweptBlock: number | null; sweptLog: number | null }
interface Batch { token: ChainToken; items: Candidate[]; units: bigint; reason: 'amount' | 'age' | 'full' }
/** energy: what the gas payer of TRON has from staked coin; that much gas costs nothing. */
interface Price { P: bigint; tip: bigint; maxFee: bigint; energy: bigint }
/**
 * A batch that cannot go for a cause of its own token: an abnormal estimate, too much gas even halved, or a fee share the real
 * estimate and the L1 fee break. Another token's batch may still go; the network waits only when every batch fails.
 */
type Fault = { kind: 'estimate' } | { kind: 'fee' };

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const max = (...values: bigint[]) => values.reduce((a, b) => a > b ? a : b);
const min = (...values: bigint[]) => values.reduce((a, b) => a < b ? a : b);
const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);
/** The gas of `gas` that is paid with coin. */
const burned = (gas: bigint, price: Pick<Price, 'energy'>) => gas > price.energy ? gas - price.energy : 0n;
/** At least 12.5% more, which every client accepts as a replacement (geth asks for 10%). */
const bump = (value: bigint) => ceilDiv(9n * value, 8n) + 1n;
/** What a token that moved the money answers: nothing or true. The USDT of TRON answers false to every transfer, so there only a failed call counts. */
const moves = (network: ChainNetwork, answer: string) => answer === '0x' || answer === '0x' + word(1n) || isTron(network);
const uniqueViolation = (error: unknown) => (error as { code?: unknown })?.code === '23505';
const time = (value: unknown) => value === null || value === undefined ? null : Number(value);
const halves = <T>(group: T[]) => { const half = Math.ceil(group.length / 2); return [group.slice(0, half), group.slice(half)]; };
/**
 * A wait that doubles with every two sends of an attempt no provider has accepted, from `first` up to REBROADCAST_MS:
 * a transaction the providers keep refusing or never answer cannot use up the daily request budget.
 */
const backoff = (first: number, sends: number) => Math.min(REBROADCAST_MS, first * 2 ** Math.max(0, Math.floor(sends / 2) - 1));
/** A condition seen now: it goes on from its first sighting when the previous one is recent, otherwise its clock starts now. */
const lasting = (run: Lasting | null, now: number): Lasting => run && now - run.last <= LASTING_GAP_MS ? { since: run.since, last: now } : { since: now, last: now };
/**
 * What a frozen address may hold less than the deposits recorded after its mark (ledger units) without an alert:
 * a cent or 1% of those deposits, whichever is larger.
 */
const shortfallTolerance = (recorded: bigint) => max(10_000n, recorded / 100n);
/** The attempt kept in the pools and resent: the newest one no provider refused for good, or else the newest. */
const resendTarget = (attempts: DatabaseRow[]) => [...attempts].reverse().find(a => a.refusal !== 'rejected') ?? attempts[attempts.length - 1];

export class ChainSweeper {
  private states = new Map<string, NetworkState>();
  private clients = new Map<string, SweepRpcs>();
  /** `${what the addresses of the network follow from}|${account}|${version}` -> deposit address, so a decision does not hash every candidate again. */
  private addresses = new Map<string, string>();
  /** `${network}|${code}` -> UTC day of the last alert of codes given at most once a day. */
  private dailyAlerts = new Map<string, string>();
  private stuckAlerted = new Map<string, { id: number; cause: 'stuck' | 'refused' | 'unknown' }>();
  private signerBroken = false;
  private stopped = false;
  private readonly gasPayer: string;

  constructor(private store: ChainDepositStore, private db: PostgresDatabase, readonly config: ChainGatewayConfig,
    private rpcs: (network: ChainNetwork) => SweepRpcs, private signer: GasSigner | null,
    private now = Date.now, private log: (line: string) => void = line => console.log(line)) {
    if (!config.gasPayer) throw new Error('gasPayer is required when a network has sweep settings');
    if (signer && signer.address !== config.gasPayer) throw new Error('CHAIN_GATEWAY_GAS_KEY_FILE does not match gasPayer');
    this.gasPayer = config.gasPayer;
  }

  /**
   * One step for every network with a sweep block, side by side, and for a configured network whose sweep block was removed while
   * its sweep is open: that sweep is still followed to its end. Errors of one network do not stop the others.
   */
  async step(): Promise<void> {
    await this.store.ready;
    if (this.stopped) return;
    const bare = this.config.networks.filter(n => !n.sweep);
    const orphans = new Set(bare.length ? (await this.db.prepare("SELECT network FROM chain_sweeps WHERE state='open' AND network=ANY(?)")
      .all(bare.map(n => n.id))).map(row => String(row.network)) : []);
    await Promise.all(this.config.networks.filter(n => n.sweep || orphans.has(n.id)).map(network => this.stepNetwork(network).catch(error => {
      // A provider error names the method only; other errors (the database may quote a hash) are not written out.
      const detail = error instanceof ChainRpcError ? error.message : 'internal error';
      this.state(network).retryAt = this.now() + RETRY_MS;
      this.retry(network);
      this.alert(network, 'sweep-step', { detail }, `Chain gateway sweep step failed on ${network.id}: ${detail}`, true);
    })));
  }

  /** No new request starts after this; a running search for frozen addresses ends before its next estimate. */
  stop() { this.stopped = true; }

  private state(network: ChainNetwork): NetworkState {
    let state = this.states.get(network.id);
    if (!state) {
      state = { wait: null, tokenWaits: new Map(), retryAt: 0, nextDecisionAt: 0, verifiedSeq: null, behind: null, disagree: null, split: null,
        legacy: null, retries: 0, held: null, recheckAt: 0, recheckFails: 0, waited: new Map(), smallAt: null, reserve: null };
      this.states.set(network.id, state);
    }
    return state;
  }

  /** A step that failed or could not finish: the cabinet shows it as a retry until a later step gets through. */
  private retry(network: ChainNetwork) {
    const state = this.state(network);
    if (state.wait?.reason !== 'retry') state.held = state.wait;
    this.pause(network, 'retry', RETRY_MS);
    state.retries++;
  }

  /** Clears the retry wait after work that went through without setting a new one (`mark` is the count before that work). */
  private settled(network: ChainNetwork, mark: number) {
    const state = this.state(network);
    if (state.wait?.reason === 'retry' && state.retries === mark) state.wait = null;
  }

  private alert(network: ChainNetwork | string, code: ChainAlertCode, params: Record<string, string | number>, message: string, gated: boolean,
    subject?: string) {
    const id = typeof network === 'string' ? network : network.id;
    this.store.report({ network: id, code, params, ...(subject === undefined ? {} : { subject }) }, message, gated);
  }

  /** Alerts given at most once per UTC day, network and subject (a token, a sweep); repeats of the day merge in the journal anyway. */
  private onceToday(network: ChainNetwork, code: ChainAlertCode, subject?: string) {
    const key = network.id + '|' + code + (subject === undefined ? '' : '|' + subject), day = chainUtcDay(this.now());
    if (this.dailyAlerts.get(key) === day) return false;
    this.dailyAlerts.set(key, day);
    return true;
  }

  private pause(network: ChainNetwork, reason: WaitReason, ms: number) {
    const state = this.state(network), now = this.now();
    const prior = state.wait?.reason === 'retry' && reason !== 'retry' ? state.held : state.wait;
    state.wait = { reason, since: prior?.reason === reason ? prior.since : now, until: now + ms };
    state.nextDecisionAt = now + ms;
  }

  /** Every write of the sweeper is one transaction under the network's own lock; none is open during a provider request. */
  private write<T>(network: ChainNetwork, run: () => Promise<T>) {
    return this.db.transaction(run, { lockKey: 'chain-sweep:' + network.id });
  }

  /** The network's providers; each request is counted against the scanner's daily budget as kind 'sweep'. */
  private rpc(network: ChainNetwork): SweepRpcs {
    let raw = this.clients.get(network.id);
    if (!raw) { raw = this.rpcs(network); this.clients.set(network.id, raw); }
    const wrap = (role: Role): SweepRpc => {
      const rpc = raw![role], m = <T>(run: () => Promise<T>) => this.store.meter(network, role, run);
      return {
        chainId: () => m(() => rpc.chainId()), finalized: () => m(() => rpc.finalized()), code: a => m(() => rpc.code(a)),
        call: (to, data, from) => m(() => rpc.call(to, data, from)), fees: type => m(() => rpc.fees(type)), nonce: (a, tag) => m(() => rpc.nonce(a, tag)),
        balance: a => m(() => rpc.balance(a)), estimateGas: (from, to, data) => m(() => rpc.estimateGas(from, to, data)),
        send: (raw, hash) => m(() => rpc.send(raw, hash)), transaction: hash => m(() => rpc.transaction(hash)),
        receipt: (hash, factory, logs) => m(() => rpc.receipt(hash, factory, logs)),
        ...(rpc.reference ? { reference: () => m(() => rpc.reference!()) } : {}), ...(rpc.energy ? { energy: (owner: string) => m(() => rpc.energy!(owner)) } : {}),
        ...(rpc.failed ? { failed: (hash: string) => m(() => rpc.failed!(hash)) } : {}),
      };
    };
    return { primary: wrap('primary'), secondary: wrap('secondary') };
  }

  private async stepNetwork(network: ChainNetwork) {
    const state = this.state(network), settings = network.sweep, db = this.db;
    if (this.stopped || this.now() < state.retryAt) return;
    // A network the scanner halted gets no request at all, also for a sweep already started.
    const chain = await db.prepare('SELECT halted_reason,halt_seq FROM chain_networks WHERE network=?').get(network.id);
    if (chain && chain.halted_reason !== null) {
      // No step runs, so none fails: the cabinet shows the halt, not a retry of a step from before it.
      if (state.wait?.reason === 'retry') state.wait = null;
      return;
    }
    const seq = chain ? Number(chain.halt_seq) : 0;
    const open = await db.prepare("SELECT * FROM chain_sweeps WHERE network=? AND state='open'").get(network.id);
    if (!settings) {
      // The sweep block was removed while this sweep was open: its saved bytes are still resent and followed to the end, at their price.
      if (!open) return;
      this.alert(network, 'sweep-blocked', { sweep: Number(open.id), cause: 'removed' },
        `Chain gateway sweep ${open.id} on ${network.id}: nonce ${open.nonce}, the network has no sweep settings; the open sweep is followed at its signed price`,
        true, String(open.id));
    }
    // The factory and both providers are checked once per process and again after every resume of the network. A factory of the build
    // before 17.12.2026 (legacy) starts nothing new, but work already signed for it goes on: the open sweep is followed to its end (its
    // price raised like any other, so the gas payer's nonce is never left stuck) and a finished sweep is reconciled.
    let legacy = false;
    if (state.verifiedSeq !== seq && (open || settings?.enabled)) {
      legacy = state.legacy !== null && state.legacy.seq === seq && this.now() < state.legacy.until;
      if (!legacy) {
        if (state.wait?.reason === 'factory' && this.now() < state.wait.until) return;
        const checked = await this.verify(network, seq);
        if (!checked) return;
        legacy = checked === 'legacy';
      }
    }
    if (open) {
      if (Number(open.next_check_at) <= this.now()) {
        const mark = state.retries;
        await this.follow(network, open);
        this.settled(network, mark);
      }
      return;
    }
    await this.reconcile(network);
    if (!settings || legacy) return;
    // Rechecks and the idle balance refresh also wait while the budget is nearly spent: player searches come first.
    const room = this.store.budgetUsedPercent(network) < BUDGET_STOP_PERCENT;
    // With new sweeps switched off, a balance read before is still refreshed now and then, so the card never keeps a stale one.
    if (!settings.enabled) {
      if (room) await this.refreshGas(network, false);
      return;
    }
    if (room) {
      await this.recheckFrozen(network);
      await this.recheckHolds(network);
      await this.refreshGas(network, true);
    }
    if (!this.stopped && this.now() >= state.nextDecisionAt) {
      const mark = state.retries;
      await this.decide(network);
      this.settled(network, mark);
    }
  }

  /**
   * Both providers serve this chain, the factory carries our code with the configured treasury, and its forwarder logic is the one
   * player addresses are derived from, paying that treasury and obeying this factory only. Each immutable must hold exactly its address
   * at every place solc put it, and the rest of the code must be the artifact's: two code checks prove all of it. A factory of the build
   * before 17.12.2026 (its sweep open to anyone, no sweeper()) is refused with a cause of its own, so the owner hears it must be replaced.
   * The old build at both providers is 'legacy': the owner hears it, no new sweep starts, but an open sweep signed for it is still followed
   * (stepNetwork); it is checked again after CHECK_WAIT_MS.
   * Without its sweep block a network only follows its open sweep, and the treasury to check against is unknown: the chain id only.
   * The sweeper of the factory can change at any time, so it is read before every new sweep instead (sweeperReady).
   */
  private async verify(network: ChainNetwork, seq: number): Promise<boolean | 'legacy'> {
    const rpc = this.rpc(network), state = this.state(network);
    state.legacy = null;
    const ids = await Promise.all([rpc.primary.chainId(), rpc.secondary.chainId()]);
    if (ids.some(id => id !== network.chainId)) return this.factoryFailed(network, 'chain-id');
    if (network.sweep) {
      const treasury = network.sweep.treasury, logic = forwarderLogicOn(network);
      const factory = await Promise.all([rpc.primary.code(network.factory), rpc.secondary.code(network.factory)]);
      const builds = factory.map(code => factoryBuildOn(network, code, treasury));
      if (builds.every(build => build === 'legacy')) {
        this.factoryFailed(network, 'legacy');
        state.legacy = { seq, until: this.now() + CHECK_WAIT_MS };
        return 'legacy';
      }
      if (builds.some(build => build !== 'current')) return this.factoryFailed(network, 'factory');
      const forwarder = await Promise.all([rpc.primary.code(logic), rpc.secondary.code(logic)]);
      if (forwarder.some(code => !forwarderMatchesOn(network, code, treasury))) return this.factoryFailed(network, 'forwarder');
    }
    state.verifiedSeq = seq;
    if (state.wait?.reason === 'factory') { state.wait = null; state.nextDecisionAt = 0; }
    return true;
  }

  private factoryFailed(network: ChainNetwork, cause: 'chain-id' | 'factory' | 'legacy' | 'forwarder'): false {
    this.pause(network, 'factory', CHECK_WAIT_MS);
    this.alert(network, 'sweep-factory', { cause }, `Chain gateway sweep on ${network.id} does not start: the ${cause} check failed; it is repeated hourly`,
      true, cause);
    return false;
  }

  /**
   * Whether the factory accepts a sweep from the gas payer: its sweeper() must be the configured gasPayer at both providers. Read before
   * every new sweep and before the estimates of the daily recheck, since the treasury can change it at any time
   * (RoyalDepositFactory.setSweeper). Otherwise every estimate reverts: nothing is estimated or signed (no gas is spent on a sweep that
   * would revert, no address is taken for one the issuer froze).
   * 'refused': both providers name the same other address, or none: the network waits CHECK_WAIT_MS and the owner hears what the factory
   * holds (sweep-sweeper, at most every ten minutes; cause treasury when it is the casino wallet itself, missing for no address).
   * 'unsure': the providers name different sweepers (one may lag behind a setSweeper): nothing is estimated or signed, the step is retried
   * every minute like a nonce disagreement, and the owner hears it once it lasts BEHIND_ALERT_MS (sweep-step). A provider failure throws.
   * Not read before the price replacements of an open sweep: its nonce is already taken, and a sweep the factory now refuses reverts in a
   * block and uses the nonce up all the same (sweep-reverted); waiting instead would leave the gas payer's nonce stuck behind a low price
   * and hold up every later sweep of the network.
   */
  private async sweeperReady(network: ChainNetwork): Promise<'ready' | 'refused' | 'unsure'> {
    const rpc = this.rpc(network);
    const read = async (role: Role) => {
      try { return sweeperAnswer(await rpc[role].call(network.factory, SWEEPER_SELECTOR)); } catch (error) {
        if (!(error instanceof ChainRpcError && error.reason === 'reverted')) throw error;
        return null;
      }
    };
    const [answer, other] = await Promise.all([read('primary'), read('secondary')]);
    const state = this.state(network), now = this.now();
    if (answer !== other) {
      state.split = lasting(state.split, now);
      this.retry(network);
      if (now - state.split.since >= BEHIND_ALERT_MS) {
        this.alert(network, 'sweep-step', { detail: 'sweeper disagreement' }, `Chain gateway sweep step failed on ${network.id}: sweeper disagreement`, true);
      }
      return 'unsure';
    }
    state.split = null;
    if (answer === this.gasPayer) { state.waited.clear(); return 'ready'; }
    this.pause(network, 'sweeper', CHECK_WAIT_MS);
    const cause = answer === null ? 'missing' : answer === network.sweep?.treasury ? 'treasury' : 'other';
    this.alert(network, 'sweep-sweeper', answer === null ? { cause, payer: this.gasPayer } : { cause, sweeper: answer, payer: this.gasPayer },
      `Chain gateway sweep on ${network.id} does not start: the factory accepts sweeps from ${answer === null ? 'no readable sweeper'
        : cause === 'treasury' ? 'the casino wallet only' : 'another address'} than the gas payer; nothing is signed and the check is repeated hourly`,
      true, answer ?? 'missing');
    return 'refused';
  }

  // ---------------------------------------------------------------- decision

  /** The latest reverted sweep or one both providers refused pauses the network for PAUSE_MS, also across restarts. */
  private async databasePause(network: ChainNetwork, now: number) {
    const row = await this.db.prepare(`SELECT state,end_reason,ended_at FROM chain_sweeps
      WHERE network=? AND (state='reverted' OR end_reason='rejected') ORDER BY id DESC LIMIT 1`).get(network.id);
    if (!row || Number(row.ended_at) <= now - PAUSE_MS) return null;
    const since = Number(row.ended_at);
    return { reason: row.state === 'reverted' ? 'reverted' as const : 'rejected' as const, since, until: since + PAUSE_MS };
  }

  /**
   * The deposit address of an account's address version under the factory; cached, since the factory derives it from the salt alone.
   * The version is the stored one of the address (chain_addresses.version), so a new address after a freeze is swept with its own salt.
   */
  private depositAddress(network: ChainNetwork, accountId: string, version: number) {
    const key = derivationKey(network) + '|' + accountId + '|' + version;
    let address = this.addresses.get(key);
    if (address === undefined) {
      address = depositAddressOfSalt(network, versionSalt(accountId, version));
      if (this.addresses.size >= ADDRESS_CACHE) this.addresses.clear();
      this.addresses.set(key, address);
    }
    return address;
  }

  /**
   * Addresses of a token with money not swept yet, from finalized deposits confirmed by both providers; frozen ones are left out. An
   * address and token with a deposit credited at the safe block that is not final yet (or rolled back and not closed by the owner) waits,
   * and a rolled back deposit never counts: its money did not stay on the address.
   * The observed shortfall (emptied_units) is taken off, so an address returns to sweeping with what it really holds.
   * An address and token with a transfer still waiting in the confirmation queue or held by the risk check (checking, waiting for the
   * owner or frozen by the owner) above its sweep mark is left out too: a sweep moves the whole balance, that money with it.
   * The salt comes from the stored address row (its account and version), never from the account alone: an account may have several
   * addresses on a network (address-schema.ts). A deposit without such a row is skipped, as one the factory no longer derives.
   */
  private async candidates(network: ChainNetwork, token: ChainToken): Promise<Candidate[]> {
    const rows = await this.db.prepare(`SELECT d.address,d.account_id,a.version,(sum(d.units)-coalesce(m.emptied_units,0))::text AS units,
        min(d.created_at) AS oldest,m.swept_block,m.swept_log
      FROM chain_deposits d
      LEFT JOIN chain_sweep_marks m ON m.network=d.network AND m.token=d.contract AND m.address=d.address
      LEFT JOIN chain_addresses a ON a.network=d.network AND a.address=d.address AND a.account_id=d.account_id
      WHERE d.network=? AND d.contract=? AND m.frozen_at IS NULL
        AND (m.swept_block IS NULL OR (d.block_number,d.log_index)>(m.swept_block,m.swept_log)) AND NOT ${UNSETTLED} AND NOT ${GONE}
      GROUP BY d.address,d.account_id,a.version,m.swept_block,m.swept_log,m.emptied_units HAVING sum(d.units)>coalesce(m.emptied_units,0)
      ORDER BY sum(d.units)-coalesce(m.emptied_units,0) DESC LIMIT ${CANDIDATES}`).all(network.id, token.contract);
    const list: Candidate[] = [];
    for (const row of rows) {
      const accountId = String(row.account_id), address = String(row.address), version = row.version === null ? null : Number(row.version);
      let salt = '';
      if (version !== null) try { salt = versionSalt(accountId, version); } catch { /* not a valid account or version: skipped below */ }
      // A row the configured factory no longer derives is skipped, as the scanner hides such addresses.
      if (!salt || this.depositAddress(network, accountId, version!) !== address) {
        this.alert(network, 'address', {}, `Chain gateway: the factory of ${network.id} no longer derives stored deposit addresses; addresses on this network are hidden`, true);
        continue;
      }
      list.push({ address, accountId, salt, units: BigInt(String(row.units)), oldest: Number(row.oldest),
        sweptBlock: time(row.swept_block), sweptLog: time(row.swept_log) });
    }
    return list;
  }

  private async decide(network: ChainNetwork) {
    const state = this.state(network), settings = network.sweep!, now = this.now();
    // After a signing fault nothing new is signed until a restart; the report shows it.
    if (!this.signer || this.signerBroken) return;
    if (this.store.budgetUsedPercent(network) >= BUDGET_STOP_PERCENT) { this.pause(network, 'budget', BUDGET_WAIT_MS); return; }
    if (await this.databasePause(network, now)) return;
    const waiting: { token: ChainToken; candidates: Candidate[] }[] = [];
    for (const token of network.tokens) {
      if ((state.tokenWaits.get(token.contract) ?? 0) > now) continue;
      const candidates = await this.candidates(network, token);
      if (!candidates.length) continue;
      const total = sum(candidates.map(c => c.units)), oldest = Math.min(...candidates.map(c => c.oldest));
      if (total >= settings.batchUnits || now - oldest >= settings.maxWaitMs || candidates.length >= settings.maxAddresses) waiting.push({ token, candidates });
    }
    if (!waiting.length) { this.pause(network, 'amount', DECIDE_MS); return; }
    const all = waiting.flatMap(w => w.candidates.map(c => c.address));
    const deployed = new Set((await this.db.prepare(`SELECT DISTINCT address FROM chain_sweep_marks
      WHERE network=? AND swept_block IS NOT NULL AND address=ANY(?)`).all(network.id, all)).map(row => String(row.address)));
    // A token waits only for addresses that pay for their own gas at the price: smaller amounts are safe on their addresses and go
    // once more arrives, so they never hold up a sweep or count as a fee wait. Most units first.
    const ready = (price: Pick<Price, 'P' | 'energy'>) => waiting.map(w => this.select(network, w.token, w.candidates, price, deployed, now)).filter((b): b is Batch => b !== null)
      .sort((a, b) => a.units > b.units ? -1 : a.units < b.units ? 1 : 0);
    // Nothing could pay at the price kept from a recent decision: no new price is asked yet.
    if (state.smallAt && now < state.smallAt.until && !ready(state.smallAt).length) { this.pause(network, 'amount', DECIDE_MS); return; }
    const rpc = this.rpc(network).primary, energy = await rpc.energy?.(this.gasPayer) ?? 0n;
    const price = { ...this.price(network, await rpc.fees(settings.txType)), energy };
    const capped = min(price.P, settings.maxFeeWei), batches = ready({ P: capped, energy });
    if (!batches.length) { state.smallAt = { P: capped, energy, until: now + PRICE_KEEP_MS }; this.pause(network, 'amount', DECIDE_MS); return; }
    state.smallAt = null;
    if (price.over) { this.feePause(network); return; }
    // The factory must accept a sweep from the gas payer at both providers before anything is estimated: a refused estimate would look like
    // frozen addresses, and a lagging provider could let a sweep be signed that reverts.
    if (await this.sweeperReady(network) !== 'ready') return;
    // A batch that fails for a cause of its own token gives the next token its turn; the network waits only when every batch failed.
    let fault: Fault | undefined;
    for (const batch of batches) {
      if (this.stopped) return;
      const result = await this.prepare(network, batch, price);
      if (!result) return;
      fault ??= result;
    }
    if (fault!.kind === 'estimate') this.pause(network, 'estimate', CHECK_WAIT_MS);
    else this.feePause(network);
  }

  /** The market price of gas for a new sweep; over when it is above maxFeeWei, which leaves only the fee pause. */
  private price(network: ChainNetwork, fees: SweepFees): Omit<Price, 'energy'> & { over: boolean } {
    const settings = network.sweep!;
    if (settings.txType === 'eip1559') {
      if (fees.nextBase === null) throw new ChainRpcError('Invalid fee history');
      const B = fees.nextBase, T = min(max(fees.tip ?? 0n, settings.minTipWei), settings.maxFeeWei);
      return { P: B + T, tip: T, maxFee: min(settings.maxFeeWei, 2n * B + T), over: B + T > settings.maxFeeWei };
    }
    if (fees.gasPrice === null) throw new ChainRpcError('Invalid gas price');
    const G = max(fees.gasPrice, settings.minTipWei);
    return { P: G, tip: G, maxFee: G, over: G > settings.maxFeeWei };
  }

  private feePause(network: ChainNetwork) {
    this.pause(network, 'fee', FEE_WAIT_MS);
    const wait = this.state(network).wait!;
    if (this.now() - wait.since >= FEE_ALERT_MS && this.onceToday(network, 'sweep-fee')) {
      this.alert(network, 'sweep-fee', { cap: priceText(network, network.sweep!.maxFeeWei) },
        `Chain gateway sweep on ${network.id} has waited over 6 hours for the network fee to fall below the limit`, false);
    }
  }

  /** Fee in ledger units (six decimals of USD) of an amount of wei, at the deliberately high configured coin price. */
  private feeUnits(network: ChainNetwork, wei: bigint) {
    return ceilDiv(wei * network.sweep!.nativeUsdCents * 10_000n, 10n ** 18n);
  }

  /** Addresses of one token for one transaction: each must pay for its own gas, and the batch for the transaction too. */
  private select(network: ChainNetwork, token: ChainToken, candidates: Candidate[], price: Pick<Price, 'P' | 'energy'>, deployed: Set<string>, now: number): Batch | null {
    const settings = network.sweep!, S = BigInt(settings.maxFeeShareBps), costs = sweepGas(network.id);
    const gas = (c: Candidate) => deployed.has(c.address) ? costs.known : costs.fresh;
    // TRON takes a price for every byte as well: about 420 of them for the transaction and 32 for each address.
    const bytes = (addresses: number) => isTron(network) ? BigInt(420 + 32 * addresses) * 1000n * SUN : 0n;
    const fee = (g: bigint, addresses = 0) => this.feeUnits(network, burned(g, price) * price.P + (addresses ? bytes(addresses) : 0n));
    const old = (c: Candidate) => now - c.oldest >= settings.maxWaitMs;
    const list = candidates.filter(c => fee(gas(c)) * 10_000n <= S * c.units)
      .sort((a, b) => Number(old(b)) - Number(old(a)) || (a.units === b.units ? (a.address < b.address ? -1 : 1) : a.units > b.units ? -1 : 1))
      .slice(0, settings.maxAddresses);
    while (list.length && fee(costs.tx + sum(list.map(gas)), list.length) * 10_000n > S * sum(list.map(c => c.units))) list.pop();
    if (!list.length) return null;
    const units = sum(list.map(c => c.units));
    const reason = units >= settings.batchUnits ? 'amount' : list.some(old) ? 'age' : list.length === settings.maxAddresses ? 'full' : null;
    return reason ? { token, items: list, units, reason } : null;
  }

  /**
   * eth_estimateGas from the gas payer; null when the sweep would revert. The factory of TRON answers a sweep that cannot move an address
   * without failing (a failed transaction would not use its number up), so there the transfers alone are estimated, as the casino wallet
   * may ask for them (forward), and the factory's own work is added.
   */
  private async estimate(network: ChainNetwork, items: { salt: string }[], token: string): Promise<bigint | null> {
    try {
      if (isTron(network)) {
        return await this.rpc(network).primary.estimateGas(network.sweep!.treasury, network.factory, tronForwardCall(items.map(i => i.salt), token)) + TRON_ENERGY.own;
      }
      return await this.rpc(network).primary.estimateGas(this.gasPayer, network.factory, sweepCalldata(items.map(i => i.salt), token));
    } catch (error) {
      if (error instanceof ChainRpcError && error.reason === 'reverted') return null;
      throw error;
    }
  }

  /**
   * An estimate above the expected limit: nothing of this batch is signed, and the owner hears it once a day for each token,
   * in a journal row of its own.
   */
  private anomaly(network: ChainNetwork, token: ChainToken, estimate: bigint, addresses: number): Fault {
    if (this.onceToday(network, 'sweep-estimate', token.contract)) {
      this.alert(network, 'sweep-estimate', { gas: String(estimate), limit: String(abnormalGas(network, addresses)), token: token.symbol },
        `Chain gateway sweep on ${network.id}: the gas estimate for ${addresses} addresses is above the expected limit; nothing is signed`, false, token.symbol);
    }
    return { kind: 'estimate' };
  }

  /**
   * The providers count different nonces of the gas payer: retried every minute, reported once it has lasted BEHIND_ALERT_MS
   * from the start of an unbroken run of such decisions, like a lagging primary.
   */
  private disagree(network: ChainNetwork, now: number) {
    const state = this.state(network);
    state.disagree = lasting(state.disagree, now);
    this.retry(network);
    if (now - state.disagree.since >= BEHIND_ALERT_MS) {
      this.alert(network, 'sweep-step', { detail: 'nonce disagreement' }, `Chain gateway sweep step failed on ${network.id}: nonce disagreement`, true);
    }
  }

  /**
   * The highest price per gas at which `gas` gas and the L1 fee stay within the fee share of `units`, rounded like the share check of
   * a decision. With the current settings, so a changed maxFeeShareBps or nativeUsd also applies to the replacements of an open sweep.
   */
  private shareCap(network: ChainNetwork, units: bigint, gas: bigint, l1: bigint) {
    const settings = network.sweep!;
    const wei = BigInt(settings.maxFeeShareBps) * units / 10_000n * 10n ** 18n / (settings.nativeUsdCents * 10_000n);
    return wei > l1 ? (wei - l1) / gas : 0n;
  }

  /**
   * Estimate, nonce, L1 fee, fee share and gas balance of the chosen batch; then signing, saving and sending.
   * Returns the fault of a batch that cannot go for a cause of its own token; any other end is handled here.
   */
  private async prepare(network: ChainNetwork, batch: Batch, price: Price): Promise<Fault | undefined> {
    const state = this.state(network), settings = network.sweep!, rpc = this.rpc(network), token = batch.token;
    let items = batch.items, estimate = await this.estimate(network, items, token.contract);
    if (estimate === null) {
      const rest = await this.isolate(network, token, items);
      if (!rest) return;
      ({ items, estimate } = rest);
    }
    const abnormal = (value: bigint, count: number) => value > abnormalGas(network, count);
    if (abnormal(estimate, items.length)) return this.anomaly(network, token, estimate, items.length);
    const limited = (value: bigint) => ceilDiv(value * 6n, 5n) + sweepGas(network.id).first;
    let gasLimit = limited(estimate);
    // Half the addresses while the gas limit is above MAX_TX_GAS, or the gas limit at the highest price is above the providers' fee cap.
    const fits = (limit: bigint) => limit <= MAX_TX_GAS && limit * price.maxFee <= feeCap(network);
    while (!fits(gasLimit) && items.length > 1) {
      items = items.slice(0, Math.ceil(items.length / 2));
      const again = await this.estimate(network, items, token.contract);
      if (again === null) return { kind: 'estimate' };
      if (abnormal(again, items.length)) return this.anomaly(network, token, again, items.length);
      estimate = again; gasLimit = limited(again);
    }
    if (gasLimit > MAX_TX_GAS) return { kind: 'estimate' };
    const units = sum(items.map(i => i.units)), now = this.now();

    // Nonce: one request in normal work; the second provider must agree when the saved nonce is missing or older than the chain.
    const saved = await this.db.prepare('SELECT payer,next_nonce FROM chain_sweep_networks WHERE network=?').get(network.id);
    const known = { payer: saved ? String(saved.payer) : null, next: saved && saved.next_nonce !== null ? BigInt(saved.next_nonce) : null };
    const counter = counterOn(network, this.gasPayer, network.factory), latest = await rpc.primary.nonce(counter, 'latest');
    let nonce: bigint;
    if (known.payer !== counter || known.next === null) {
      if (await rpc.secondary.nonce(counter, 'latest') !== latest) { this.disagree(network, now); return; }
      nonce = latest;
    } else if (latest === known.next) {
      nonce = latest;
    } else if (latest < known.next) {
      // The primary provider is behind the chain this service already used.
      state.behind = lasting(state.behind, now);
      this.retry(network);
      if (now - state.behind.since >= BEHIND_ALERT_MS) {
        this.alert(network, 'sweep-step', { detail: 'nonce behind' }, `Chain gateway sweep step failed on ${network.id}: nonce behind`, true);
      }
      return;
    } else {
      if (await rpc.secondary.nonce(counter, 'latest') !== latest) { this.disagree(network, now); return; }
      // Both providers count more transactions of the gas payer than this service made.
      this.alert(network, 'sweep-key', { nonce: String(known.next) },
        `Chain gateway sweep on ${network.id}: nonce ${known.next} of the gas payer was used outside the payment service`, false, String(known.next));
      nonce = latest;
    }
    // The nonce is settled: the providers agree, or the primary has the saved one.
    state.behind = state.disagree = null;

    // L1 data fee of OP Stack networks: the upper bound for the unsigned size plus 8 bytes for a later price change.
    let l1 = 0n;
    const tron: TronPart | undefined = isTron(network) ? { owner: this.gasPayer, ...await tronReference(rpc, this.now()) } : undefined;
    const build = (limit: bigint) => buildSweepTransaction(network, token.contract, items.map(i => i.salt), nonce, price, limit, tron);
    if (tron) l1 = tronBandwidthFee(unsignedTransaction(build(gasLimit)));
    if (settings.l1Fee === 'op-stack') {
      const unsigned = unsignedTransaction(build(gasLimit));
      const answer = await rpc.primary.call(GAS_PRICE_ORACLE, l1FeeCall(unsigned.length + 8));
      if (!/^0x[0-9a-f]{64}$/.test(answer)) throw new ChainRpcError('Invalid L1 fee');
      l1 = BigInt(answer);
    }
    if (this.feeUnits(network, burned(estimate, price) * price.P + l1) * 10_000n > BigInt(settings.maxFeeShareBps) * units) return { kind: 'fee' };
    // Every attempt of the sweep stays within the ceiling, the fee share at the estimate with the L1 fee, and the providers' fee cap.
    // The share passed at P, so only the fee cap can leave less than P for a single address.
    // TRON has one price, which no attempt raises.
    const maxFee = min(price.maxFee, tron ? price.P : this.shareCap(network, units, estimate, l1), feeCap(network) / (gasLimit + BigInt(MAX_ATTEMPTS)));
    if (maxFee < price.P) return { kind: 'fee' };
    price = { ...price, tip: min(price.tip, maxFee), maxFee };

    const balance = await rpc.primary.balance(this.gasPayer);
    await this.saveGas(network, balance);
    const worst = burned(gasLimit, price) * price.maxFee + l1;
    state.reserve = worst;
    if (balance < worst) { this.gasShort(network, worst, balance); return; }
    // The balance itself against the threshold, as the idle refresh, the card and the attention list compare it.
    if (balance < settings.lowGasWei) this.gasLow(network, balance);

    // A sweep both providers refused leaves its nonce unused, and the next one may come out byte for byte the same.
    // Its saved attempt keeps that hash, so one more unit of gas limit makes the new transaction one of its own.
    let fields: ReturnType<typeof buildSweepTransaction> | undefined, raw = '', hash = '';
    for (let extra = 0n; extra < BigInt(MAX_ATTEMPTS) && !fields; extra++) {
      let candidate: ReturnType<typeof buildSweepTransaction>;
      try {
        candidate = build(gasLimit + extra);
      } catch { break; }
      const signature = this.sign(candidate);
      if (!signature) return;
      raw = signedRaw(candidate, signature); hash = transactionHash(raw);
      if (!await this.db.prepare('SELECT 1 AS used FROM chain_sweep_txs WHERE hash=?').get(hash)) fields = candidate;
    }
    if (!fields) { this.retry(network); return; }
    const need = burned(fields.gasLimit, price) * price.maxFee + l1;
    if (fields.gasLimit !== gasLimit && balance < need) { this.gasShort(network, need, balance); return; }
    gasLimit = fields.gasLimit;
    let id: number | null;
    try {
      id = await this.write(network, async () => {
        const db = this.db;
        await db.prepare('INSERT INTO chain_sweep_networks(network,payer,updated_at) VALUES (?,?,?) ON CONFLICT DO NOTHING').run(network.id, counter, now);
        const row = (await db.prepare('SELECT payer,next_nonce FROM chain_sweep_networks WHERE network=? FOR UPDATE').get(network.id))!;
        const next = row.next_nonce === null ? null : BigInt(row.next_nonce);
        // Another process or a finished sweep moved the nonce since it was chosen: these bytes are dropped unsent.
        if (next !== known.next || (known.payer !== null && String(row.payer) !== known.payer)) return null;
        if (await db.prepare("SELECT 1 FROM chain_sweeps WHERE network=? AND state='open'").get(network.id)) return null;
        // A transfer to one of the addresses found or held by the risk check since the decision, or credited there at the safe block and
        // not final yet: these bytes are dropped unsent too. One statement reads the queue, the check and the finality rows together:
        // startCheck moves a transfer from the queue to the check and writes its finality row in one transaction, so a single snapshot
        // sees it.
        if (await this.anyUnsettled(network, token.contract, items.map(i => i.address))) return null;
        const created = await db.prepare(`INSERT INTO chain_sweeps(network,chain_id,factory,payer,nonce,token,symbol,decimals,reason,addresses,expected_units,
          tx_type,gas_limit,gas_estimate,l1_fee_wei,state,next_check_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'open',?,?,?) RETURNING id`)
          .get(network.id, network.chainId, network.factory, this.gasPayer, nonce, token.contract, token.symbol, token.decimals, batch.reason, items.length,
            units, fields.type, gasLimit, estimate, l1, now, now, now);
        const sweepId = Number(created!.id);
        for (const [position, item] of items.entries()) {
          await db.prepare(`INSERT INTO chain_sweep_items(sweep_id,position,address,salt,account_id,expected_units,from_block,from_log)
            VALUES (?,?,?,?,?,?,?,?)`).run(sweepId, position, item.address, item.salt.toLowerCase(), item.accountId, item.units, item.sweptBlock, item.sweptLog);
        }
        await db.prepare('INSERT INTO chain_sweep_txs(hash,sweep_id,attempt,raw,max_fee_wei,tip_wei,created_at) VALUES (?,?,1,?,?,?,?)')
          .run(hash, sweepId, raw, price.maxFee, price.tip, now);
        // next_nonce moves only when the sweep ends; a nonce saved for another gas payer says nothing about this one.
        await db.prepare('UPDATE chain_sweep_networks SET payer=?,next_nonce=CASE WHEN payer=? THEN next_nonce END,updated_at=? WHERE network=?')
          .run(counter, counter, now, network.id);
        return sweepId;
      });
    } catch (error) {
      // A second process won the same nonce: it sends, this one does not.
      if (!uniqueViolation(error)) throw error;
      id = null;
    }
    if (id === null) { this.retry(network); return; }
    this.log(`Chain gateway sweep ${id} on ${network.id}: nonce ${nonce}, ${items.length} addresses, attempt 1 signed`);
    state.wait = null;
    await this.schedule(network, id, await this.send(network, id, hash));
  }

  /** Signs a digest; after any fault the signer is broken until a restart and no network signs again. */
  private sign(fields: Parameters<typeof signingDigest>[0]) {
    if (!this.signer || this.signerBroken) return null;
    try { return this.signer.sign(signingDigest(fields)); } catch {
      this.signerBroken = true;
      this.alert('', 'sweep-signer', {}, 'Chain gateway sweep signing failed its self-check; nothing is signed until the payment service restarts', false);
      return null;
    }
  }

  /** The balance of the configured gas payer, saved with that payer: payer itself belongs to next_nonce and is left alone. */
  private async saveGas(network: ChainNetwork, balance: bigint) {
    const now = this.now();
    await this.write(network, () => this.db.prepare(`INSERT INTO chain_sweep_networks(network,payer,gas_wei,gas_at,gas_payer,updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT (network) DO UPDATE SET gas_wei=excluded.gas_wei,gas_at=excluded.gas_at,gas_payer=excluded.gas_payer,updated_at=excluded.updated_at`)
      .run(network.id, this.gasPayer, balance, now, this.gasPayer, now));
  }

  private gasShort(network: ChainNetwork, needed: bigint, balance: bigint | null) {
    this.pause(network, 'gas', GAS_WAIT_MS);
    this.alert(network, 'sweep-gas-empty', { needed: String(needed), balance: balance === null ? '0' : String(balance), symbol: network.sweep!.symbol },
      `Chain gateway sweep on ${network.id}: the gas payer balance is too low for a sweep; player money stays on the deposit addresses`, true);
  }

  private gasLow(network: ChainNetwork, balance: bigint) {
    if (!this.onceToday(network, 'sweep-gas-low')) return;
    const settings = network.sweep!;
    this.alert(network, 'sweep-gas-low', { balance: String(balance), low: String(settings.lowGasWei), symbol: settings.symbol },
      `Chain gateway sweep on ${network.id}: the gas payer balance is below its warning threshold`, false);
  }

  /**
   * The idle refresh of the gas payer balance, at most every GAS_REFRESH_MS, and at once when the saved balance is another payer's.
   * With new sweeps switched off only a balance read before is refreshed, and a low one is not reported.
   */
  private async refreshGas(network: ChainNetwork, enabled: boolean) {
    const row = await this.db.prepare('SELECT gas_at,gas_payer FROM chain_sweep_networks WHERE network=?').get(network.id);
    const read = !!row && row.gas_at !== null;
    if (!enabled && !read) return;
    if (read && row!.gas_payer === this.gasPayer && this.now() - Number(row!.gas_at) < GAS_REFRESH_MS) return;
    const balance = await this.rpc(network).primary.balance(this.gasPayer);
    await this.saveGas(network, balance);
    if (enabled && balance < network.sweep!.lowGasWei) this.gasLow(network, balance);
  }

  // ---------------------------------------------------------------- frozen addresses

  private tokenPause(network: ChainNetwork, token: ChainToken) {
    this.state(network).tokenWaits.set(token.contract, this.now() + CHECK_WAIT_MS);
    this.alert(network, 'sweep-token', { token: token.symbol },
      `Chain gateway sweep on ${network.id}: a token cannot be moved to the treasury from any address; checked again hourly`, true, token.symbol);
  }

  /**
   * The whole batch would revert. A probe transfer of zero to the treasury tells a paused token (or a frozen treasury) from frozen
   * player addresses; then the batch is halved breadth first, within BISECT_LIMIT estimates. Returns the rest with its estimate.
   */
  private async isolate(network: ChainNetwork, token: ChainToken, items: Candidate[]): Promise<{ items: Candidate[]; estimate: bigint } | null> {
    const state = this.state(network), rpc = this.rpc(network), now = this.now();
    let probe: string | null;
    try { probe = await rpc.primary.call(token.contract, transferCall(network.sweep!.treasury, 0n)); } catch (error) {
      if (!(error instanceof ChainRpcError && error.reason === 'reverted')) throw error;
      probe = null;
    }
    // A token that answers false would otherwise look like every address being frozen.
    if (probe === null || !moves(network, probe)) { this.tokenPause(network, token); return null; }
    const good: Candidate[][] = [], frozen: Candidate[] = [];
    const queue = items.length > 1 ? halves(items) : [];
    if (items.length === 1) frozen.push(items[0]);
    let estimates = 0, unresolved = false;
    while (queue.length) {
      if (estimates >= BISECT_LIMIT) { unresolved = true; break; }
      // A transport error ends the search with nothing excluded; so does a stop.
      if (this.stopped) return null;
      const group = queue.shift()!;
      estimates++;
      if (await this.estimate(network, group, token.contract) !== null) good.push(group);
      else if (group.length === 1) frozen.push(group[0]);
      else queue.push(...halves(group));
    }
    // Every address alone reverts. Either the token refuses every real amount, which the zero probe cannot see, or the issuer froze
    // all of these addresses: only a token shown to be broken is paused.
    if (!unresolved && !good.length && frozen.length >= 2 && await this.tokenBroken(network, token)) { this.tokenPause(network, token); return null; }
    for (const item of frozen) {
      await this.write(network, () => this.db.prepare(`INSERT INTO chain_sweep_marks(network,token,address,account_id,frozen_at,frozen_checked_at,updated_at)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT (network,token,address) DO UPDATE SET frozen_at=excluded.frozen_at,frozen_checked_at=excluded.frozen_checked_at,
        updated_at=excluded.updated_at`).run(network.id, token.contract, item.address, item.accountId, now, now, now));
      this.alert(network, 'sweep-frozen', { token: token.symbol, address: item.address, units: String(item.units) },
        `Chain gateway sweep on ${network.id}: the token issuer froze a deposit address; it is left out and rechecked daily`, false,
        token.symbol + ':' + item.address);
    }
    // Groups not reached within the limit stay candidates for later decisions; only groups that passed go now.
    const passed = new Set(good.flat());
    const rest = items.filter(item => passed.has(item));
    const estimate = rest.length ? await this.estimate(network, rest, token.contract) : null;
    if (estimate === null) { state.nextDecisionAt = now + (frozen.length ? RETRY_MS : DECIDE_MS); return null; }
    return { items: rest, estimate };
  }

  /**
   * Whether the token itself is the cause after the zero probe passed: it has no code, its balanceOf fails, or the treasury holds a
   * unit of it and a call of transfer(treasury, 1) from the treasury reverts or answers false. An empty treasury proves nothing
   * (it pays out, and a new network has swept nothing yet): the addresses are taken as frozen, and the daily recheck returns them
   * to sweeping if the token was the cause after all.
   */
  private async tokenBroken(network: ChainNetwork, token: ChainToken) {
    const rpc = this.rpc(network), treasury = network.sweep!.treasury;
    try {
      if (await rpc.primary.code(token.contract) === '0x') return true;
      const held = await rpc.primary.call(token.contract, balanceOfCall(treasury));
      if (!/^0x[0-9a-f]{64}$/.test(held)) return true;
      if (BigInt(held) < 1n) return false;
      const moved = await rpc.primary.call(token.contract, transferCall(treasury, 1n), treasury);
      return !moves(network, moved);
    } catch (error) {
      if (error instanceof ChainRpcError && error.reason === 'reverted') return true;
      throw error;
    }
  }

  /**
   * Frozen addresses of configured tokens not paused now are rechecked alone once a day, the balance first. An address holding less
   * than the deposits recorded after its mark, by more than dust (shortfallTolerance), has a shortfall of unknown origin. Report that
   * shortfall once per mark and again only if it grows by more than dust. It stays on the mark and is taken off the recorded amount
   * until a sweep moves the mark, so the missing part never counts as waiting, expected or swept. Only an empty address stays out of
   * sweeps whatever the freeze. Otherwise one whose estimate passes is a candidate again, with what it really holds.
   * A provider failure puts the rechecks off, RETRY_MS doubling up to CHECK_WAIT_MS, and the owner hears of RECHECK_ALERT_FAILS
   * failures in a row. Before its first estimate the factory's sweeper is read (sweeperReady): while it is not the gas payer at both
   * providers every estimate would revert, so no address is judged by such an estimate. Only the estimates wait then: every row still has
   * its balance read and its shortfall written and reported, and the rows that needed an estimate keep their freeze and check time, so they
   * are estimated once the sweeper is right. Such a row is skipped for RECHECK_MS after its read (state.waited) while the factory still
   * refuses the gas payer (read first whenever such a row is due), so the rows after it are read as well. No recheck runs during the
   * sweeper wait.
   */
  private async recheckFrozen(network: ChainNetwork) {
    const state = this.state(network), now = this.now();
    if (now < state.recheckAt || (state.wait?.reason === 'sweeper' && now < state.wait.until)) return;
    const tokens = network.tokens.filter(t => (state.tokenWaits.get(t.contract) ?? 0) <= now);
    if (!tokens.length) return;
    const after = 'd.network=m.network AND d.contract=m.token AND d.address=m.address AND (m.swept_block IS NULL OR (d.block_number,d.log_index)>(m.swept_block,m.swept_log))';
    // Money of deposits the risk check holds is on the address too, but not in chain_deposits: it counts with the recorded amount.
    const held = `(SELECT coalesce(sum(d.raw_amount::numeric),0) FROM chain_deposit_checks d WHERE ${after} AND d.state<>'released')`;
    // The salt of the stored address row: an old address after a freeze has a version of its own.
    const rows = await this.db.prepare(`SELECT m.*,(SELECT coalesce(sum(d.units),0)::text FROM chain_deposits d WHERE ${after}) AS units,
        ((SELECT coalesce(sum(d.raw_amount::numeric),0) FROM chain_deposits d WHERE ${after})+${held})::text AS raw,
        (SELECT a.version FROM chain_addresses a WHERE a.network=m.network AND a.address=m.address AND a.account_id=m.account_id) AS version
      FROM chain_sweep_marks m WHERE m.network=? AND m.frozen_at IS NOT NULL AND m.frozen_checked_at<=? AND m.token=ANY(?)
      ORDER BY m.frozen_checked_at LIMIT ${RECHECK_PER_STEP + state.waited.size}`).all(network.id, now - RECHECK_MS, tokens.map(t => t.contract));
    const failed = (error: unknown) => {
      if (!(error instanceof ChainRpcError)) throw error;
      state.recheckFails++;
      state.recheckAt = this.now() + Math.min(CHECK_WAIT_MS, RETRY_MS * 2 ** Math.min(state.recheckFails - 1, 10));
      if (state.recheckFails >= RECHECK_ALERT_FAILS) {
        this.alert(network, 'sweep-step', { detail: error.message }, `Chain gateway sweep step failed on ${network.id}: ${error.message}`, true);
      }
    };
    for (const [key, at] of state.waited) if (at <= now - RECHECK_MS) state.waited.delete(key);
    const key = (row: DatabaseRow) => String(row.token) + '|' + String(row.address);
    let sweeper: 'ready' | 'refused' | 'unsure' | undefined;
    // A row that waited for the sweeper is skipped only while the factory still refuses the gas payer: read it first (it clears them).
    if (rows.some(row => state.waited.has(key(row)))) {
      try { sweeper = await this.sweeperReady(network); } catch (error) { failed(error); return; }
    }
    const due = rows.filter(row => !state.waited.has(key(row))).slice(0, RECHECK_PER_STEP);
    for (const row of due) {
      const token = tokens.find(t => t.contract === row.token)!, address = String(row.address), units = BigInt(String(row.units));
      const raw = BigInt(String(row.raw)), told = row.emptied_units === null ? null : BigInt(String(row.emptied_units));
      if (this.stopped) return;
      let passed = false, short = 0n, waits = false;
      try {
        // The balance tells, whatever the freeze and whatever arrived since: the full recorded amount is compared, so neither dust nor
        // a later deposit hides a discrepancy. An empty address is not estimated: the forwarder moves nothing from it, so its estimate passes.
        let balance: bigint | null = null;
        if (units > 0n) {
          balance = await this.balanceOf(network, token, address);
          if (balance < raw) short = ledgerUnits(raw - balance, token.decimals);
        }
        // Without its address row, or with a factory that no longer derives it, the address cannot be estimated: it stays frozen.
        const salt = row.version === null ? null : versionSalt(String(row.account_id), Number(row.version));
        if (balance !== 0n && salt && depositAddressOfSalt(network, salt) === address) {
          sweeper ??= await this.sweeperReady(network);
          // Not the gas payer at both providers: only the estimate of this row waits; its shortfall is still written below.
          if (sweeper === 'ready') passed = await this.estimate(network, [{ salt }], token.contract) !== null;
          else waits = true;
        }
      } catch (error) {
        failed(error);
        return;
      }
      state.recheckFails = 0;
      const dust = shortfallTolerance(units), report = short > dust && (told === null || short - told > dust), at = this.now();
      // A row whose estimate waits for the sweeper keeps its check time: it is due again, and estimated, once the sweeper is right.
      if (waits) state.waited.set(key(row), at);
      await this.write(network, () => this.db.prepare(`UPDATE chain_sweep_marks SET frozen_at=?,frozen_checked_at=?,emptied_at=?,emptied_units=?,updated_at=?
        WHERE network=? AND token=? AND address=? AND frozen_at IS NOT NULL`)
        .run(passed ? null : row.frozen_at, passed ? null : waits ? row.frozen_checked_at : at, report ? at : row.emptied_at, report ? short : told, at,
          network.id, row.token, address));
      if (report) {
        // The missing part, not the whole recorded amount.
        this.alert(network, 'sweep-emptied', { token: token.symbol, address, units: String(short) },
          `Chain gateway sweep on ${network.id}: a frozen deposit address holds less than the deposits recorded for it`, false, token.symbol + ':' + address);
      }
      if (passed) {
        this.alert(network, 'sweep-unfrozen', { token: token.symbol, address },
          `Chain gateway sweep on ${network.id}: a frozen deposit address can be swept again`, false, token.symbol + ':' + address);
      }
    }
  }

  /**
   * Addresses and tokens a deposit frozen by the owner keeps out of sweeps (above the sweep mark), read once a day. The factory accepts a
   * sweep only from its sweeper (the gas payer, whose service never sweeps such a pair) and from the treasury, so money can still leave
   * such an address by a sweep the casino wallet sends itself (RoyalDepositFactory.sweep), by the gas key used outside this service, or by
   * the token issuer. Each balance is compared with everything the deposits recorded after the mark put there: credited, pooled and held
   * ones. Missing more than dust (shortfallTolerance) means money left without a sweep of this service (such a sweep put it in the casino
   * wallet, or the issuer took it): the owner hears it once per mark (sweep-hold-moved) and again only if it grows by more than dust.
   * The missing part is kept for the mark (chain_hold_rechecks, hold-schema.ts) and no longer counts as credited money the casino covers
   * (ChainDepositStore.status).
   * Addresses the issuer froze are read by recheckFrozen and left out here. The rechecks run while no sweep is open (stepNetwork) and share
   * the backoff of recheckFrozen after a provider failure.
   */
  private async recheckHolds(network: ChainNetwork) {
    const state = this.state(network), now = this.now();
    if (now < state.recheckAt) return;
    const tokens = network.tokens.filter(t => (state.tokenWaits.get(t.contract) ?? 0) <= now);
    if (!tokens.length) return;
    const after = (table: string) => `(SELECT coalesce(sum(x.raw_amount::numeric),0) AS raw,coalesce(sum(x.units),0) AS units FROM ${table} x
      WHERE x.network=f.network AND x.contract=f.contract AND x.address=f.address
        AND (m.swept_block IS NULL OR (x.block_number,x.log_index)>(m.swept_block,m.swept_log))${table === 'chain_deposit_checks' ? " AND x.state<>'released'" : ''})`;
    const rows = await this.db.prepare(`WITH f AS (SELECT DISTINCT k.network,k.contract,k.address FROM chain_deposit_checks k
          LEFT JOIN chain_sweep_marks m ON m.network=k.network AND m.token=k.contract AND m.address=k.address
        WHERE k.network=? AND k.state='frozen' AND k.contract=ANY(?) AND m.frozen_at IS NULL
          AND (m.swept_block IS NULL OR (k.block_number,k.log_index)>(m.swept_block,m.swept_log)))
      SELECT f.contract AS token,f.address,m.swept_block,m.swept_log,h.reported_units,h.reported_at,
        (h.swept_block IS NOT DISTINCT FROM m.swept_block AND h.swept_log IS NOT DISTINCT FROM m.swept_log) AS same,
        (d.raw+c.raw)::text AS raw,(d.units+c.units)::text AS units
      FROM f LEFT JOIN chain_sweep_marks m ON m.network=f.network AND m.token=f.contract AND m.address=f.address
        LEFT JOIN chain_hold_rechecks h ON h.network=f.network AND h.token=f.contract AND h.address=f.address
        CROSS JOIN LATERAL ${after('chain_deposits')} d CROSS JOIN LATERAL ${after('chain_deposit_checks')} c
      WHERE h.checked_at IS NULL OR h.checked_at<=? OR h.swept_block IS DISTINCT FROM m.swept_block OR h.swept_log IS DISTINCT FROM m.swept_log
      ORDER BY h.checked_at NULLS FIRST,f.address LIMIT ${RECHECK_PER_STEP}`).all(network.id, tokens.map(t => t.contract), now - RECHECK_MS);
    for (const row of rows) {
      if (this.stopped) return;
      const token = tokens.find(t => t.contract === row.token)!, address = String(row.address), raw = BigInt(String(row.raw));
      let balance: bigint;
      try { balance = await this.balanceOf(network, token, address); }
      catch (error) {
        if (!(error instanceof ChainRpcError)) throw error;
        state.recheckFails++;
        state.recheckAt = this.now() + Math.min(CHECK_WAIT_MS, RETRY_MS * 2 ** Math.min(state.recheckFails - 1, 10));
        if (state.recheckFails >= RECHECK_ALERT_FAILS) {
          this.alert(network, 'sweep-step', { detail: error.message }, `Chain gateway sweep step failed on ${network.id}: ${error.message}`, true);
        }
        return;
      }
      state.recheckFails = 0;
      const dust = shortfallTolerance(BigInt(String(row.units))), missing = balance < raw ? ledgerUnits(raw - balance, token.decimals) : 0n;
      const left = missing > dust ? missing : 0n, reported = row.same === true && row.reported_units !== null ? BigInt(String(row.reported_units)) : 0n;
      const report = left > 0n && left - reported > dust, at = this.now();
      await this.write(network, () => this.db.prepare(`INSERT INTO chain_hold_rechecks(network,token,address,swept_block,swept_log,checked_at,left_units,
          reported_units,reported_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT (network,token,address) DO UPDATE SET swept_block=excluded.swept_block,swept_log=excluded.swept_log,checked_at=excluded.checked_at,
          left_units=excluded.left_units,reported_units=excluded.reported_units,reported_at=excluded.reported_at,updated_at=excluded.updated_at`)
        .run(network.id, row.token, address, row.swept_block, row.swept_log, at, left, report ? left : reported,
          report ? at : reported > 0n ? row.reported_at : null, at));
      if (report) {
        this.alert(network, 'sweep-hold-moved', { token: token.symbol, address, units: String(left) },
          `Chain gateway sweep on ${network.id}: money left a deposit address a frozen deposit holds, without a sweep of the payment service`, false,
          token.symbol + ':' + address);
      }
    }
  }

  /** Token balance of an address in raw units, one call counted as a sweep request. */
  private async balanceOf(network: ChainNetwork, token: ChainToken, address: string) {
    const answer = await this.rpc(network).primary.call(token.contract, balanceOfCall(address));
    if (!/^0x[0-9a-f]{64}$/.test(answer)) throw new ChainRpcError('Invalid token balance');
    return BigInt(answer);
  }

  // ---------------------------------------------------------------- sending and following

  /**
   * Sends saved bytes only, alternating which provider goes first. Each send is counted on the attempt before it is made.
   * A provider that refuses as invalid or fails is followed by the other one.
   */
  private async send(network: ChainNetwork, sweepId: number, hash: string): Promise<SendOutcome> {
    const db = this.db, rpc = this.rpc(network);
    const tx = await db.prepare('SELECT raw,sends,max_fee_wei FROM chain_sweep_txs WHERE hash=? AND sweep_id=?').get(hash, sweepId);
    if (!tx) return 'failed';
    const raw = String(tx.raw), order: Role[] = Number(tx.sends) % 2 === 0 ? ['primary', 'secondary'] : ['secondary', 'primary'];
    let rejected = 0, unclassified = 0;
    for (const role of order) {
      const now = this.now();
      await this.write(network, () => db.prepare('UPDATE chain_sweep_txs SET sends=sends+1,last_sent_at=? WHERE hash=?').run(now, hash));
      try {
        await rpc[role].send(raw, hash);
      } catch (error) {
        if (!(error instanceof ChainRpcError)) throw error;
        const reason = error.reason;
        if (reason === 'nonce-low' || reason === 'underpriced' || reason === 'funds') {
          await this.write(network, async () => {
            await db.prepare('UPDATE chain_sweep_txs SET refusal=? WHERE hash=?').run(reason, hash);
            if (reason === 'nonce-low') await db.prepare("UPDATE chain_sweeps SET next_check_at=?,updated_at=? WHERE id=? AND state='open'").run(now, now, sweepId);
          });
          // A network followed without its sweep block has no gas settings to report with; the sweep waits for gas all the same.
          // The balance is read again (the saved one if that fails), so this alert and the hourly check of the sweep compare what the
          // gas payer holds now, not a reading from before the money left it.
          if (reason === 'funds' && network.sweep) {
            const sweep = await db.prepare('SELECT gas_limit,l1_fee_wei FROM chain_sweeps WHERE id=?').get(sweepId);
            let balance: bigint | null = null;
            try {
              balance = await rpc.primary.balance(this.gasPayer);
              await this.saveGas(network, balance);
            } catch (failure) {
              if (!(failure instanceof ChainRpcError)) throw failure;
              const gas = await db.prepare('SELECT gas_wei,gas_payer FROM chain_sweep_networks WHERE network=?').get(network.id);
              balance = gas && gas.gas_wei !== null && gas.gas_payer === this.gasPayer ? BigInt(String(gas.gas_wei)) : null;
            }
            this.gasShort(network, BigInt(sweep!.gas_limit) * BigInt(String(tx.max_fee_wei)) + BigInt(String(sweep!.l1_fee_wei)), balance);
          }
          return reason;
        }
        if (reason === 'rejected') rejected++;
        else if (reason === 'unclassified') unclassified++;
        // No answer (a timeout, a dropped connection, a wrong hash): the provider may have taken the bytes; refused() asks before any
        // release. A refusal for the price or for gas from an earlier send no longer describes the attempt once a later send of it
        // gets another answer or none.
        await this.write(network, () => db.prepare(`UPDATE chain_sweep_txs SET unanswered=unanswered+?,
          refusal=CASE WHEN refusal IN ('underpriced','funds') THEN NULL ELSE refusal END WHERE hash=?`).run(reason === undefined ? 1 : 0, hash));
        continue;
      }
      await this.write(network, async () => {
        await db.prepare('UPDATE chain_sweep_txs SET accepted_at=COALESCE(accepted_at,?),refusal=NULL WHERE hash=?').run(now, hash);
        await db.prepare('UPDATE chain_sweeps SET accepted_at=COALESCE(accepted_at,?),updated_at=? WHERE id=?').run(now, now, sweepId);
      });
      return 'accepted';
    }
    if (rejected === order.length) return this.refused(network, sweepId, hash);
    // Every provider answered with a refusal, at least one in words this code does not know. For an attempt no provider ever accepted,
    // UNCLASSIFIED_ROUNDS such rounds count as both refusing it; a round with an unanswered provider counts nothing.
    if (rejected + unclassified === order.length) {
      const rounds = await this.write(network, async () => {
        const row = await db.prepare('UPDATE chain_sweep_txs SET unclassified=unclassified+1 WHERE hash=? AND accepted_at IS NULL RETURNING unclassified').get(hash);
        return row ? Number(row.unclassified) : 0;
      });
      if (rounds >= UNCLASSIFIED_ROUNDS) return this.refused(network, sweepId, hash);
    }
    return 'failed';
  }

  /**
   * Both providers refused an attempt for good. A sweep none of whose attempts any provider holds is given up: the nonce was never
   * used, so the next sweep takes the same one after the pause. Otherwise only this attempt stops being sent; the older ones stay.
   * Answers alone do not prove that nobody holds an attempt: a send whose answer was lost or came in words this code does not know may
   * have put it in a pool. So before a release both providers are asked about every saved attempt. One that either provider knows
   * counts as accepted and the sweep stays open; so does a sweep with any attempt a provider could not be asked about this time: it is
   * asked again at the next double refusal.
   */
  private async refused(network: ChainNetwork, sweepId: number, hash: string): Promise<SendOutcome> {
    const db = this.db, rpc = this.rpc(network);
    const known: string[] = [];
    let unsure = false;
    const open = await db.prepare("SELECT accepted_at FROM chain_sweeps WHERE id=? AND state='open'").get(sweepId);
    if (open && open.accepted_at === null) {
      for (const attempt of await this.attempts(sweepId)) {
        const answers = await Promise.all((['primary', 'secondary'] as const).map(role => rpc[role].transaction(String(attempt.hash)).catch(error => {
          if (!(error instanceof ChainRpcError)) throw error;
          return null;
        })));
        if (answers.includes(true)) known.push(String(attempt.hash));
        else if (answers.includes(null)) unsure = true;
      }
    }
    const now = this.now();
    const released = await this.write(network, async () => {
      if (!known.includes(hash)) await db.prepare("UPDATE chain_sweep_txs SET refusal='rejected' WHERE hash=?").run(hash);
      if (known.length) {
        for (const taken of known) await db.prepare('UPDATE chain_sweep_txs SET accepted_at=COALESCE(accepted_at,?),refusal=NULL WHERE hash=?').run(now, taken);
        await db.prepare("UPDATE chain_sweeps SET accepted_at=COALESCE(accepted_at,?),updated_at=? WHERE id=? AND state='open'").run(now, now, sweepId);
        return false;
      }
      if (unsure) return false;
      return (await db.prepare(`UPDATE chain_sweeps SET state='released',end_reason='rejected',ended_at=?,updated_at=?
        WHERE id=? AND state='open' AND accepted_at IS NULL`).run(now, now, sweepId)).changes > 0;
    });
    if (known.length) this.log(`Chain gateway sweep ${sweepId} on ${network.id}: a provider holds an attempt; the sweep stays open`);
    if (!released) return known.includes(hash) ? 'accepted' : 'rejected';
    const sweep = await db.prepare('SELECT nonce FROM chain_sweeps WHERE id=?').get(sweepId);
    this.alert(network, 'sweep-rejected', { sweep: sweepId },
      `Chain gateway sweep ${sweepId} on ${network.id}: nonce ${sweep?.nonce}, both providers refused the transaction; the network waits 6 hours`, false,
      String(sweepId));
    return 'released';
  }

  /**
   * The next check of a sweep not seen in a block: soon while no provider has accepted it, slower with every unanswered round,
   * then by block time.
   */
  private async schedule(network: ChainNetwork, sweepId: number, outcome?: SendOutcome) {
    if (outcome === 'released' || outcome === 'nonce-low') return;
    const sweep = await this.db.prepare(`SELECT accepted_at,created_at,(SELECT t.sends FROM chain_sweep_txs t WHERE t.sweep_id=s.id ORDER BY t.attempt DESC LIMIT 1)
      AS sends FROM chain_sweeps s WHERE s.id=? AND s.state='open'`).get(sweepId);
    if (!sweep) return;
    const now = this.now(), age = now - Number(sweep.created_at);
    const next = now + (outcome === 'funds' ? GAS_WAIT_MS : sweep.accepted_at === null ? backoff(UNACCEPTED_CHECK_MS, Number(sweep.sends ?? 0))
      : age < FIRST_PHASE_MS ? Math.max(UNACCEPTED_CHECK_MS, 2 * network.blockSeconds * 1000) : MINUTE);
    await this.write(network, () => this.db.prepare("UPDATE chain_sweeps SET next_check_at=?,updated_at=? WHERE id=? AND state='open' AND seen_block IS NULL")
      .run(next, now, sweepId));
  }

  private async attempts(sweepId: number) {
    return this.db.prepare('SELECT * FROM chain_sweep_txs WHERE sweep_id=? ORDER BY attempt').all(sweepId);
  }

  private async follow(network: ChainNetwork, sweep: DatabaseRow) {
    if (sweep.seen_block === null) await this.followUnseen(network, sweep);
    else await this.followSeen(network, sweep);
  }

  /**
   * Counts a check that found no receipt of ours although one is expected (RETRY_MS apart at least, a receipt found resets it);
   * true once FOREIGN_CHECKS such checks are reached. Otherwise the next check is set RETRY_MS after the counted one.
   */
  private async missed(network: ChainNetwork, sweep: DatabaseRow) {
    const now = this.now(), last = time(sweep.missed_at), counted = last === null || now - last >= RETRY_MS;
    const misses = Number(sweep.misses) + (counted ? 1 : 0), at = counted ? now : last!;
    if (misses >= FOREIGN_CHECKS) return true;
    await this.write(network, () => this.db.prepare("UPDATE chain_sweeps SET misses=?,missed_at=?,next_check_at=?,updated_at=? WHERE id=? AND state='open'")
      .run(misses, at, at + RETRY_MS, now, sweep.id));
    return false;
  }

  /** The sweep is not seen in a block: replace or resend while the nonce is unused, find the receipt once it is used. */
  private async followUnseen(network: ChainNetwork, sweep: DatabaseRow) {
    const rpc = this.rpc(network), db = this.db, id = Number(sweep.id), nonce = BigInt(sweep.nonce);
    const counter = counterOn(network, String(sweep.payer), String(sweep.factory)), latest = await rpc.primary.nonce(counter, 'latest');
    if (latest <= nonce) {
      const attempts = await this.attempts(id);
      // A network without its sweep block only resends what is saved.
      const replacement = isTron(network) ? await this.renew(network, sweep, attempts) : network.sweep ? await this.replace(network, sweep, attempts) : null;
      if (replacement === 'released') return;
      let outcome: SendOutcome | undefined;
      if (replacement) outcome = await this.send(network, id, replacement);
      else {
        // The newest attempt no provider refused for good is the one kept in the pools. While no provider has taken it,
        // the newest attempt a provider did take is resent too: it stays valid for the same nonce.
        const newest = [...attempts].reverse(), target = resendTarget(attempts);
        const taken = target.accepted_at === null ? newest.find(a => a !== target && a.accepted_at !== null && a.refusal !== 'rejected') : undefined;
        const due = (attempt: DatabaseRow) => {
          const sent = time(attempt.last_sent_at);
          return sent === null || this.now() - sent >= (attempt.accepted_at === null ? backoff(REBROADCAST_NEW_MS, Number(attempt.sends)) : REBROADCAST_MS);
        };
        if (due(target)) outcome = await this.send(network, id, String(target.hash));
        if (taken && outcome !== 'accepted' && outcome !== 'released' && outcome !== 'nonce-low' && outcome !== 'funds' && due(taken)) {
          const other = await this.send(network, id, String(taken.hash));
          if (other === 'nonce-low' || other === 'funds') outcome = other;
        }
      }
      const prior = this.stuckAlerted.get(network.id);
      if (this.now() - Number(sweep.created_at) >= STUCK_ALERT_MS &&
          (prior?.id !== id || (outcome === 'rejected' && prior.cause !== 'unknown'))) {
        const cause = await this.unseenCause(network, id);
        if (cause && (prior?.id !== id || cause === 'unknown')) this.stuckAlerted.set(network.id, { id, cause });
        if (cause === 'unknown') {
          this.alert(network, 'sweep-unknown', { sweep: id },
            `Chain gateway sweep ${id} on ${network.id}: provider lookup incomplete after refusal, nonce ${nonce} remains reserved`, false, String(id));
        } else if (prior?.id !== id && cause === 'stuck') {
          this.alert(network, 'sweep-stuck', { sweep: id }, `Chain gateway sweep ${id} on ${network.id}: nonce ${nonce}, not in a block for over an hour`,
            false, String(id));
        } else if (prior?.id !== id && cause === 'refused') {
          this.alert(network, 'sweep-refused', { sweep: id },
            `Chain gateway sweep ${id} on ${network.id}: nonce ${nonce}, no provider has accepted the transaction for over an hour`, false, String(id));
        }
        // Refused for gas the gas payer lacks: sweep-gas-empty says it; a later check chooses again once the cause changes.
      }
      await this.schedule(network, id, outcome);
      return;
    }
    // A transaction with our nonce is in a block: find which attempt, newest first, on the primary and then the secondary provider.
    const attempts = (await this.attempts(id)).reverse(), maxLogs = 5 * Number(sweep.addresses) + 10;
    for (const role of ['primary', 'secondary'] as const) {
      for (const attempt of attempts) {
        const receipt = await rpc[role].receipt(String(attempt.hash), String(sweep.factory), maxLogs);
        if (!receipt) continue;
        const now = this.now();
        await this.write(network, () => db.prepare(`UPDATE chain_sweeps SET seen_hash=?,seen_block=?,seen_block_hash=?,checks=0,misses=0,missed_at=NULL,
          next_check_at=?,updated_at=? WHERE id=? AND state='open'`).run(receipt.transactionHash, receipt.blockNumber, receipt.blockHash, now + MINUTE, now, id));
        return;
      }
    }
    // None of our attempts: once both providers count the nonce as final over FOREIGN_CHECKS checks, someone else used it.
    // A short gap in the providers' answers must not release our own mined sweep.
    const final = await Promise.all([rpc.primary.nonce(counter, 'finalized'), rpc.secondary.nonce(counter, 'finalized')]);
    if (final.every(n => n > nonce)) {
      if (await this.missed(network, sweep)) await this.foreign(network, sweep);
      return;
    }
    const now = this.now();
    await this.write(network, () => db.prepare("UPDATE chain_sweeps SET next_check_at=?,updated_at=? WHERE id=? AND state='open'").run(now + RETRY_MS, now, id));
  }

  /**
   * What an hour without a block means, from the last answer about the attempt being resent now, not from older attempts. Taken by
   * a provider, or refused for its price: it waits for the market within the limits ('stuck'). Refused for gas while the saved balance
   * of the gas payer is below what this attempt needs: sweep-gas-empty says it (null; only a network with its sweep block raises that
   * alert). Anything else, a refusal in other words, no answer, or a refusal for gas the saved balance covers, is the providers'
   * ('refused'): raising the price ceiling would not help.
   */
  private async unseenCause(network: ChainNetwork, sweepId: number): Promise<'stuck' | 'refused' | 'unknown' | null> {
    const db = this.db;
    const sweep = await db.prepare("SELECT payer,gas_limit,l1_fee_wei,accepted_at FROM chain_sweeps WHERE id=? AND state='open'").get(sweepId);
    if (!sweep) return null;
    if (sweep.accepted_at !== null) return 'stuck';
    const attempts = await this.attempts(sweepId);
    // refused() keeps a rejected attempt open without acceptance only when a lookup was inconclusive.
    // The marker survives a restart. Another attempt can still be in a provider's pool.
    if (attempts.some(attempt => attempt.refusal === 'rejected')) return 'unknown';
    const target = resendTarget(attempts);
    if (target.refusal === 'underpriced') return 'stuck';
    if (target.refusal === 'funds' && network.sweep) {
      const gas = await db.prepare('SELECT gas_wei,gas_payer FROM chain_sweep_networks WHERE network=?').get(network.id);
      const need = BigInt(sweep.gas_limit) * BigInt(String(target.max_fee_wei)) + BigInt(String(sweep.l1_fee_wei));
      if (gas && gas.gas_wei !== null && gas.gas_payer === sweep.payer && BigInt(String(gas.gas_wei)) < need) return null;
    }
    return 'refused';
  }

  /**
   * A higher price for the same nonce, calldata and gas limit, signed and saved before it is sent. Only when the newest attempt was
   * refused as underpriced, or is older than replaceAfter while the market is above it. The price stays within the configured ceiling,
   * the fee share of the sweep and the providers' fee cap; without room for the rise every client asks for, the saved bytes are only
   * resent until the market comes back. A due replacement that cannot be signed for another reason is reported with its cause.
   */
  private async replace(network: ChainNetwork, sweep: DatabaseRow, attempts: DatabaseRow[]): Promise<string | null> {
    const settings = network.sweep!, state = this.state(network), newest = attempts[attempts.length - 1], now = this.now();
    // A signing fault is reported by sweep-signer, too little gas by sweep-gas-empty.
    if (this.signerBroken || attempts.length >= MAX_ATTEMPTS) return null;
    if (state.wait?.reason === 'gas' && state.wait.until > now) return null;
    const underpriced = newest.refusal === 'underpriced';
    if (!underpriced && now - Number(newest.created_at) < replaceAfter(network)) return null;
    // The market is read for the type of the saved transaction.
    const txType = Number(sweep.tx_type) === 0 ? 'legacy' : 'eip1559';
    const rpc = this.rpc(network), fees = await rpc.primary.fees(txType);
    const oldTip = BigInt(String(newest.tip_wei)), oldMax = BigInt(String(newest.max_fee_wei));
    let B = 0n, T = 0n, G = 0n;
    if (txType === 'eip1559') {
      if (fees.nextBase === null) throw new ChainRpcError('Invalid fee history');
      B = fees.nextBase; T = min(max(fees.tip ?? 0n, settings.minTipWei), settings.maxFeeWei);
      if (!underpriced && !(oldMax < B + T || oldTip < T)) return null;
    } else {
      if (fees.gasPrice === null) throw new ChainRpcError('Invalid gas price');
      G = max(fees.gasPrice, settings.minTipWei);
      if (!underpriced && !(oldMax < G)) return null;
    }
    // A replacement is due. It keeps everything but the price, so the key and the settings must still describe the saved transaction.
    const cause: Blocked | null = !this.signer ? 'signer' : this.signer.address !== sweep.payer ? 'payer'
      : sweep.factory !== network.factory || Number(sweep.chain_id) !== network.chainId || txType !== settings.txType
        || !network.tokens.some(t => t.contract === sweep.token) ? 'settings' : null;
    if (cause) return this.blocked(network, sweep, cause);
    const gasLimit = BigInt(sweep.gas_limit), l1 = BigInt(String(sweep.l1_fee_wei));
    const cap = min(settings.maxFeeWei, this.shareCap(network, BigInt(sweep.expected_units), BigInt(sweep.gas_estimate), l1), RPC_FEE_CAP_WEI / gasLimit);
    let tip: bigint, maxFee: bigint;
    if (txType === 'eip1559') {
      const wanted = max(bump(oldTip), T, settings.minTipWei);
      maxFee = min(cap, max(bump(oldMax), 2n * B + wanted));
      // At least bump(oldTip), since maxFee is at least bump(oldMax).
      tip = min(wanted, maxFee);
    } else {
      tip = maxFee = min(cap, max(bump(oldMax), G));
    }
    if (maxFee < bump(oldMax)) return null;
    const balance = await rpc.primary.balance(String(sweep.payer));
    await this.saveGas(network, balance);
    if (balance < gasLimit * maxFee + l1) { this.gasShort(network, gasLimit * maxFee + l1, balance); return null; }
    const items = await this.db.prepare('SELECT address,salt FROM chain_sweep_items WHERE sweep_id=? ORDER BY position').all(sweep.id);
    if (items.length !== Number(sweep.addresses)) return this.blocked(network, sweep, 'build');
    // A transfer found, held or frozen on one of the addresses since the sweep was signed: the attempts already sent move it to the casino
    // wallet whatever this one does, and the sweeper signs no other kind of transaction to cancel them (it would need a transaction kind
    // of its own, and a sweep already sent may still be mined first). The replacement is still signed, so the nonce is not left stuck
    // behind a low price; the owner hears which address once a day.
    const holding = await this.db.prepare(`SELECT a.address FROM unnest(?::text[]) AS a(address) CROSS JOIN (SELECT ?::text AS network,?::text AS contract) w
        LEFT JOIN chain_sweep_marks m ON m.network=w.network AND m.token=w.contract AND m.address=a.address
      WHERE ${held('w.network', 'w.contract', 'a.address')} ORDER BY a.address LIMIT 1`).get(items.map(i => String(i.address)), network.id, String(sweep.token));
    if (holding && this.onceToday(network, 'sweep-held', String(sweep.id))) {
      const symbol = network.tokens.find(t => t.contract === sweep.token)?.symbol ?? String(sweep.symbol);
      this.alert(network, 'sweep-held', { sweep: Number(sweep.id), token: symbol, address: String(holding.address) },
        `Chain gateway sweep ${sweep.id} on ${network.id}: nonce ${sweep.nonce}, an address of the sent sweep has a transfer the risk check holds`,
        false, String(sweep.id));
    }
    // Built against the saved sweep: a lower maxAddresses applies to new sweeps only.
    const saved = { ...network, sweep: { ...settings, maxAddresses: Number(sweep.addresses) } };
    let fields: ReturnType<typeof buildSweepTransaction>;
    try {
      fields = buildSweepTransaction(saved, String(sweep.token), items.map(i => String(i.salt)), BigInt(sweep.nonce), { tip, maxFee }, gasLimit);
    } catch { return this.blocked(network, sweep, 'build'); }
    const signature = this.sign(fields);
    if (!signature) return null;
    return this.another(network, sweep, Number(newest.attempt) + 1, signedRaw(fields, signature), { tip, maxFee });
  }

  /** Whether a transfer of the token that is not settled yet lies on one of the addresses: see unsettled(). */
  private async anyUnsettled(network: ChainNetwork, contract: string, addresses: string[]) {
    return !!await this.db.prepare(`SELECT 1 FROM unnest(?::text[]) AS a(address) CROSS JOIN (SELECT ?::text AS network,?::text AS contract) w
        LEFT JOIN chain_sweep_marks m ON m.network=w.network AND m.token=w.contract AND m.address=a.address
      WHERE ${unsettled('w.network', 'w.contract', 'a.address')} LIMIT 1`).get(addresses, network.id, contract);
  }

  /**
   * Saves the next attempt of an open sweep, unless another process or a block was faster; its hash, to be sent. `clean`: addresses that must
   * hold only settled money at that moment, or nothing is saved.
   */
  private async another(network: ChainNetwork, sweep: DatabaseRow, attempt: number, raw: string, fees: { tip: bigint; maxFee: bigint }, clean?: string[]): Promise<string | null> {
    const hash = transactionHash(raw), at = this.now(), { tip, maxFee } = fees;
    let written: boolean;
    try {
      written = await this.write(network, async () => {
        const open = await this.db.prepare("SELECT 1 FROM chain_sweeps WHERE id=? AND state='open' AND seen_block IS NULL").get(sweep.id);
        const last = await this.db.prepare('SELECT max(attempt) AS n FROM chain_sweep_txs WHERE sweep_id=?').get(sweep.id);
        if (!open || Number(last?.n) !== attempt - 1 || (clean && await this.anyUnsettled(network, String(sweep.token), clean))) return false;
        await this.db.prepare('INSERT INTO chain_sweep_txs(hash,sweep_id,attempt,raw,max_fee_wei,tip_wei,created_at) VALUES (?,?,?,?,?,?,?)')
          .run(hash, sweep.id, attempt, raw, maxFee, tip, at);
        return true;
      });
    } catch (error) {
      if (!uniqueViolation(error)) throw error;
      written = false;
    }
    if (!written) return null;
    this.log(`Chain gateway sweep ${sweep.id} on ${network.id}: nonce ${sweep.nonce}, ${sweep.addresses} addresses, attempt ${attempt} signed`);
    return hash;
  }

  /**
   * TRON: an attempt waits for a block until its own end at the price it was signed with. Once the final blocks of both providers are past that
   * end and the factory's final count still stands at the sweep's number, the attempt can never move anything any more. When no block took it, the
   * same sweep is signed anew with a new end. When a block took it and it failed there, or it cannot be signed again (ten attempts, no key,
   * other settings, a dearer price, money on one of its addresses that came since and is not settled or is held), the sweep is given up: its number
   * is unused, and the next decision after the pause takes it. On the other networks an old attempt can still move such money, here none can.
   * Null while the attempt may still run, or while the coin for another is missing.
   */
  private async renew(network: ChainNetwork, sweep: DatabaseRow, attempts: DatabaseRow[]): Promise<string | 'released' | null> {
    const rpc = this.rpc(network), state = this.state(network), newest = attempts[attempts.length - 1], id = Number(sweep.id), nonce = BigInt(sweep.nonce);
    const end = readTronSigned(String(newest.raw))!.call.expiration;
    if (BigInt(this.now()) < end || (state.wait?.reason === 'gas' && state.wait.until > this.now())) return null;
    const roles = [rpc.primary, rpc.secondary], heads = await Promise.all(roles.map(r => r.finalized()));
    if (heads.some(h => h.timestamp === undefined || h.timestamp * 1000n < end)) return null;
    // Read after the heads: this state holds everything up to them.
    if ((await Promise.all(roles.map(r => r.nonce(String(sweep.factory), 'finalized')))).some(n => n > nonce)) return null;
    // A node may still keep the expired transaction in its pool: only a block tells that it failed.
    const failed = (await Promise.all(roles.map(r => r.failed!(String(newest.hash))))).includes(true);
    const items = await this.db.prepare('SELECT salt,address FROM chain_sweep_items WHERE sweep_id=? ORDER BY position').all(id), addresses = items.map(i => String(i.address));
    const unclean = await this.anyUnsettled(network, String(sweep.token), addresses);
    const settings = network.sweep, price = settings && !failed && !unclean ? { ...this.price(network, await rpc.primary.fees('tron')), energy: await rpc.primary.energy!(this.gasPayer) } : null;
    // The fee was weighed against the money at the price of the last attempt; a dearer one is for the next decision.
    if (price && !price.over && price.maxFee <= BigInt(String(newest.max_fee_wei)) && attempts.length < MAX_ATTEMPTS && this.signer?.address === sweep.payer && !this.signerBroken && sweep.factory === network.factory
      && Number(sweep.chain_id) === network.chainId && network.tokens.some(t => t.contract === sweep.token)) {
      const saved = { ...network, sweep: { ...settings!, maxAddresses: Number(sweep.addresses) } }, gasLimit = BigInt(sweep.gas_limit);
      const balance = await rpc.primary.balance(this.gasPayer), need = burned(gasLimit, price) * price.maxFee + BigInt(String(sweep.l1_fee_wei));
      await this.saveGas(network, balance);
      if (balance < need) { this.gasShort(network, need, balance); return null; }
      const fields = buildSweepTransaction(saved, String(sweep.token), items.map(i => String(i.salt)), nonce, price, gasLimit,
        { owner: this.gasPayer, ...await tronReference(rpc, this.now()) });
      const signature = this.sign(fields);
      if (signature) return this.another(network, sweep, Number(newest.attempt) + 1, signedRaw(fields, signature), price, addresses);
    }
    const now = this.now();
    const released = (await this.write(network, () => this.db.prepare(`UPDATE chain_sweeps SET state='released',end_reason='rejected',ended_at=?,updated_at=?
      WHERE id=? AND state='open' AND seen_block IS NULL AND (SELECT max(attempt) FROM chain_sweep_txs WHERE sweep_id=chain_sweeps.id)=?`).run(now, now, id, newest.attempt))).changes > 0;
    if (released) {
      this.alert(network, 'sweep-rejected', { sweep: id }, `Chain gateway sweep ${id} on ${network.id}: number ${nonce}, ${failed ? 'the transaction failed in a block'
        : 'no block took the transaction before its end'}${unclean ? ', and money that is not settled came to its addresses since' : ''}; nothing was moved and the network waits 6 hours`, false, String(id));
    }
    return released ? 'released' : null;
  }

  /** A due replacement cannot be signed: the owner hears the cause at most every ten minutes; the saved bytes are still resent. */
  private blocked(network: ChainNetwork, sweep: DatabaseRow, cause: Blocked): null {
    this.alert(network, 'sweep-blocked', { sweep: Number(sweep.id), cause },
      `Chain gateway sweep ${sweep.id} on ${network.id}: nonce ${sweep.nonce}, the price cannot be raised (${cause})`, true, String(sweep.id));
    return null;
  }

  /** The sweep is in a block: it ends only once both providers have the block final and describe the receipt the same way. */
  private async followSeen(network: ChainNetwork, sweep: DatabaseRow) {
    const rpc = this.rpc(network), db = this.db, id = Number(sweep.id), seen = BigInt(sweep.seen_block);
    const heads = await Promise.all([rpc.primary.finalized(), rpc.secondary.finalized()]);
    const final = min(...heads.map(h => h.number));
    const wait = (block: bigint) => Math.min(Math.max(Number(block - final) * network.blockSeconds * 1000, MINUTE), 10 * MINUTE);
    if (final < seen) {
      const now = this.now();
      await this.write(network, () => db.prepare("UPDATE chain_sweeps SET next_check_at=?,updated_at=? WHERE id=? AND state='open'").run(now + wait(seen), now, id));
      return;
    }
    const maxLogs = 5 * Number(sweep.addresses) + 10, factory = String(sweep.factory), hash = String(sweep.seen_hash);
    const [a, b] = await Promise.all([rpc.primary.receipt(hash, factory, maxLogs), rpc.secondary.receipt(hash, factory, maxLogs)]);
    const now = this.now();
    if (!a && !b) {
      // Neither provider has the receipt in a block both count as final. A final block does not reorganise, so once alone this is a gap
      // of the providers. After FOREIGN_CHECKS such checks the transaction counts as dropped by a reorganisation before finality:
      // following starts over, resending or finding another attempt, with a fresh count.
      if (!await this.missed(network, sweep)) return;
      await this.write(network, () => db.prepare(`UPDATE chain_sweeps SET seen_hash=NULL,seen_block=NULL,seen_block_hash=NULL,misses=0,missed_at=NULL,
        next_check_at=?,updated_at=? WHERE id=? AND state='open'`).run(now, now, id));
      this.log(`Chain gateway sweep ${id} on ${network.id}: nonce ${sweep.nonce}, reorged out`);
      return;
    }
    if (a && b && sameReceipt(a, b)) {
      if (a.blockNumber <= final && a.from === sweep.payer && a.to === factory) { await this.complete(network, sweep, a); return; }
      if (a.blockNumber > final) {
        await this.write(network, () => db.prepare(`UPDATE chain_sweeps SET seen_block=?,seen_block_hash=?,misses=0,missed_at=NULL,next_check_at=?,updated_at=?
          WHERE id=? AND state='open'`).run(a.blockNumber, a.blockHash, now + wait(a.blockNumber), now, id));
        return;
      }
    }
    // One provider has no receipt or they differ: nothing ends until they agree.
    const checks = Number(sweep.checks) + 1;
    await this.write(network, () => db.prepare("UPDATE chain_sweeps SET checks=?,misses=0,missed_at=NULL,next_check_at=?,updated_at=? WHERE id=? AND state='open'")
      .run(checks, now + (checks > RECEIPT_ALERT_CHECKS ? 10 * MINUTE : MINUTE), now, id));
    if (checks === RECEIPT_ALERT_CHECKS) {
      this.alert(network, 'sweep-receipt', { sweep: id }, `Chain gateway sweep ${id} on ${network.id}: providers disagree on the transaction after ${checks} checks`,
        false, String(id));
    }
  }

  /** Our nonce was used by a transaction that is not ours: the sweep is released and the next one reads the nonce from both providers. */
  private async foreign(network: ChainNetwork, sweep: DatabaseRow) {
    const now = this.now(), db = this.db;
    const released = await this.write(network, async () => {
      const changed = (await db.prepare(`UPDATE chain_sweeps SET state='released',end_reason='foreign',ended_at=?,updated_at=? WHERE id=? AND state='open'`)
        .run(now, now, sweep.id)).changes > 0;
      if (changed) await db.prepare('UPDATE chain_sweep_networks SET next_nonce=NULL,updated_at=? WHERE network=?').run(now, network.id);
      return changed;
    });
    if (!released) return;
    this.alert(network, 'sweep-key', { nonce: String(sweep.nonce) },
      `Chain gateway sweep ${sweep.id} on ${network.id}: nonce ${sweep.nonce} of the gas payer was used outside the payment service`, false, String(sweep.nonce));
  }

  /**
   * Ends a sweep from a final receipt, once: the transaction starts with the state change of an open sweep.
   * Status 1 records the swept amounts and moves the marks of every address forward to the transaction's first log;
   * status 0 records the fee only and pauses the network.
   */
  private async complete(network: ChainNetwork, sweep: DatabaseRow, receipt: SweepReceipt) {
    const db = this.db, now = this.now(), id = Number(sweep.id), nonce = BigInt(sweep.nonce);
    const fee = receipt.gasUsed * receipt.effectiveGasPrice + (receipt.l1Fee ?? 0n);
    const items = await db.prepare('SELECT position,address,salt,account_id FROM chain_sweep_items WHERE sweep_id=? ORDER BY position').all(id);
    const bySalt = new Map(items.map(item => [String(item.salt), item]));
    const swept = new Map<number, bigint>();
    const token = addressTopic(String(sweep.token));
    for (const log of receipt.logs) {
      const item = bySalt.get(log.topics[1]);
      if (log.address !== sweep.factory || log.topics.length !== 4 || log.topics[0] !== SWEPT_TOPIC || !item
        || log.topics[2] !== addressTopic(String(item.address)) || log.topics[3] !== token || !/^0x[0-9a-f]{64}$/.test(log.data)) continue;
      swept.set(Number(item.position), (swept.get(Number(item.position)) ?? 0n) + BigInt(log.data));
    }
    const total = sum([...swept.values()]), units = ledgerUnits(total, Number(sweep.decimals));
    const advance = () => db.prepare(`UPDATE chain_sweep_networks SET next_nonce=?,updated_at=? WHERE network=? AND payer=?
      AND (next_nonce IS NULL OR next_nonce<=?)`).run(nonce + 1n, now, network.id, counterOn(network, String(sweep.payer), String(sweep.factory)), nonce);
    const done = await this.write(network, async () => {
      if (receipt.status) {
        const changed = await db.prepare(`UPDATE chain_sweeps SET state='final',final_hash=?,final_block=?,final_block_hash=?,mark_log=?,gas_used=?,fee_wei=?,
          swept_raw=?,swept_units=?,ended_at=?,reconcile_at=?,updated_at=? WHERE id=? AND state='open'`).run(receipt.transactionHash, receipt.blockNumber,
          receipt.blockHash, receipt.firstLogIndex, receipt.gasUsed, fee, total, units, now, now + RECONCILE_MS, now, id);
        if (!changed.changes) return false;
        for (const item of items) {
          await db.prepare('UPDATE chain_sweep_items SET swept_raw=? WHERE sweep_id=? AND position=?').run(swept.get(Number(item.position)) ?? 0n, id, item.position);
        }
        // Deposits up to the transaction's first log in its block were swept; later ones in the same block remain candidates.
        // Marks only move forward, also for addresses that gave nothing. A shortfall concerned deposits now behind the mark.
        await db.prepare(`INSERT INTO chain_sweep_marks(network,token,address,account_id,swept_block,swept_log,sweep_id,updated_at)
          SELECT ?,?,i.address,i.account_id,?::bigint,?::integer,?::bigint,?::bigint FROM chain_sweep_items i WHERE i.sweep_id=?
          ON CONFLICT (network,token,address) DO UPDATE SET swept_block=excluded.swept_block,swept_log=excluded.swept_log,
            sweep_id=excluded.sweep_id,emptied_units=NULL,updated_at=excluded.updated_at
          WHERE chain_sweep_marks.swept_block IS NULL
             OR (chain_sweep_marks.swept_block,chain_sweep_marks.swept_log)<(excluded.swept_block,excluded.swept_log)`)
          .run(network.id, sweep.token, receipt.blockNumber, receipt.firstLogIndex, id, now, id);
      } else {
        const changed = await db.prepare(`UPDATE chain_sweeps SET state='reverted',final_hash=?,final_block=?,final_block_hash=?,gas_used=?,fee_wei=?,
          ended_at=?,updated_at=? WHERE id=? AND state='open'`).run(receipt.transactionHash, receipt.blockNumber, receipt.blockHash, receipt.gasUsed, fee, now, now, id);
        if (!changed.changes) return false;
      }
      await advance();
      return true;
    });
    if (!done) return;
    const addresses = Number(sweep.addresses);
    if (!receipt.status) {
      const outOfGas = receipt.gasUsed * 50n >= BigInt(sweep.gas_limit) * 49n ? 1 : 0;
      this.alert(network, 'sweep-reverted', { sweep: id, outOfGas }, `Chain gateway sweep ${id} on ${network.id}: nonce ${nonce}, ${addresses} addresses, reverted`,
        false, String(id));
      return;
    }
    this.log(`Chain gateway sweep ${id} on ${network.id}: nonce ${nonce}, ${addresses} addresses, final`);
    this.state(network).nextDecisionAt = this.now();
    if (units * 2n < BigInt(sweep.expected_units)) {
      this.alert(network, 'sweep-short', { sweep: id, token: String(sweep.symbol), swept: String(units), expected: String(sweep.expected_units) },
        `Chain gateway sweep ${id} on ${network.id}: moved less than half of the expected amount`, false, String(id));
    }
  }

  /**
   * A day after a sweep ended, each of its addresses is compared with the deposits recorded for it in the sweep's window; a cent more
   * swept than recorded means the safety pass may have missed a player's transfer. An address is compared once the scanner is done with
   * what the sweep could have moved from it: a finished safety pass reached the sweep's block, no found transfer of the sweep's token to
   * that address in the window waits for confirmation, and no block of that address in the window is set aside. Until then the scanner
   * may still find and credit the transfer itself: that address waits RECONCILE_RETRY_MS, the others are compared now, each once.
   * A reconciliation still held up RECONCILE_LATE_MS after it was due is reported once a day with what holds it up. Database only.
   */
  private async reconcile(network: ChainNetwork) {
    const db = this.db, now = this.now();
    const sweep = await db.prepare(`SELECT id,token,symbol,decimals,final_block,mark_log,ended_at FROM chain_sweeps WHERE network=? AND reconcile_at<=?
      ORDER BY reconcile_at,id LIMIT 1`).get(network.id, now);
    if (!sweep) return;
    const chain = await db.prepare('SELECT safety_cursor FROM chain_networks WHERE network=?').get(network.id);
    let held: { cause: 'safety' | 'pending' | 'set-aside'; address?: string } | null = null;
    const done: number[] = [];
    if (!chain || chain.safety_cursor === null || BigInt(String(chain.safety_cursor)) < BigInt(String(sweep.final_block))) held = { cause: 'safety' };
    else {
      // The queue keeps each found log as JSON (storedLog in deposits.ts): the token contract, the recipient as topic 2, the block as a
      // decimal string and the log index. A set-aside block counts from the window's first block on, since the window may start inside it.
      const at = "((p.log_json::jsonb->>'blockNumber')::numeric,(p.log_json::jsonb->>'logIndex')::numeric)";
      const rows = await db.prepare(`SELECT i.position,i.address,i.swept_raw,
          EXISTS (SELECT 1 FROM chain_pending p WHERE p.network=? AND p.account_id=i.account_id AND (p.log_json::jsonb->>'address')=?
            AND (p.log_json::jsonb->'topics'->>2)=('0x'||repeat('0',24)||substr(i.address,3)) AND ${at}<=(?::numeric,?::numeric)
            AND (i.from_block IS NULL OR ${at}>(i.from_block::numeric,i.from_log::numeric))) AS pending,
          EXISTS (SELECT 1 FROM chain_skipped k WHERE k.network=? AND k.state='open' AND k.address=i.address AND k.block_number<=?
            AND (i.from_block IS NULL OR k.block_number>=i.from_block)) AS skipped,
          (SELECT coalesce(sum(d.raw_amount::numeric),0)::text FROM chain_deposits d WHERE d.network=? AND d.contract=? AND d.address=i.address
            AND (i.from_block IS NULL OR (d.block_number,d.log_index)>(i.from_block,i.from_log))
            AND (d.block_number,d.log_index)<=(?::bigint,?::integer)) AS recorded,
          (SELECT coalesce(sum(d.raw_amount::numeric),0)::text FROM chain_deposit_checks d WHERE d.network=? AND d.contract=? AND d.address=i.address
            AND d.state<>'released' AND (i.from_block IS NULL OR (d.block_number,d.log_index)>(i.from_block,i.from_log))
            AND (d.block_number,d.log_index)<=(?::bigint,?::integer)) AS held
        FROM chain_sweep_items i WHERE i.sweep_id=? AND i.reconciled_at IS NULL ORDER BY i.position`)
        .all(network.id, sweep.token, sweep.final_block, sweep.mark_log, network.id, sweep.final_block, network.id, sweep.token, sweep.final_block,
          sweep.mark_log, network.id, sweep.token, sweep.final_block, sweep.mark_log, sweep.id);
      const decimals = Number(sweep.decimals), cent = 10n ** BigInt(decimals - 2);
      for (const row of rows) {
        if (row.pending || row.skipped) { held ??= { cause: row.pending ? 'pending' : 'set-aside', address: String(row.address) }; continue; }
        done.push(Number(row.position));
        // A transfer held by the risk check (found after the sweep moved it) is known as well: it is not unmatched.
        const extra = BigInt(String(row.swept_raw ?? '0')) - BigInt(String(row.recorded)) - BigInt(String(row.held));
        if (extra < cent) continue;
        this.alert(network, 'sweep-unmatched', { sweep: Number(sweep.id), address: String(row.address), token: String(sweep.symbol),
          units: String(ledgerUnits(extra, decimals)) }, `Chain gateway sweep ${sweep.id} on ${network.id}: one address gave more than the deposits found for it`,
        false, `${sweep.id}:${row.address}`);
      }
    }
    await this.write(network, async () => {
      if (done.length) await db.prepare('UPDATE chain_sweep_items SET reconciled_at=? WHERE sweep_id=? AND position=ANY(?)').run(now, sweep.id, done);
      await db.prepare('UPDATE chain_sweeps SET reconcile_at=?,updated_at=? WHERE id=? AND reconcile_at IS NOT NULL')
        .run(held ? now + RECONCILE_RETRY_MS : null, now, sweep.id);
    });
    if (held && now - Number(sweep.ended_at) - RECONCILE_MS >= RECONCILE_LATE_MS && this.onceToday(network, 'sweep-reconcile', String(sweep.id))) {
      this.alert(network, 'sweep-reconcile', { sweep: Number(sweep.id), cause: held.cause, ...(held.address ? { address: held.address } : {}) },
        `Chain gateway sweep ${sweep.id} on ${network.id}: the reconciliation has waited over 7 days for the scanner (${held.cause})`, false, String(sweep.id));
    }
  }

  // ---------------------------------------------------------------- report

  /** The sweep part of the owner's report, from the database and memory in one read-only snapshot; it never asks a provider. */
  async decorate(status: ChainGatewayStatus): Promise<ChainGatewayStatus> {
    await this.store.ready;
    const db = this.db, now = this.now(), ids = this.config.networks.filter(n => n.sweep).map(n => n.id);
    // Frozen marks of a token no longer configured are neither rechecked nor shown.
    const configured = this.config.networks.flatMap(n => n.tokens.map(t => n.id + '|' + t.contract));
    const newest = '(SELECT t.hash FROM chain_sweep_txs t WHERE t.sweep_id=s.id ORDER BY t.attempt DESC LIMIT 1)';
    const data = await db.transaction(async () => ({
      states: await db.prepare('SELECT network,gas_wei,gas_at,gas_payer FROM chain_sweep_networks WHERE network=ANY(?)').all(ids),
      open: await db.prepare(`SELECT s.id,s.network,s.token,s.symbol,s.nonce,s.addresses,s.expected_units,s.created_at,s.accepted_at,s.seen_block,
        (SELECT count(*) FROM chain_sweep_txs t WHERE t.sweep_id=s.id) AS attempts,${newest} AS newest FROM chain_sweeps s WHERE s.state='open'`).all(),
      // As the candidates of a decision: without frozen addresses, addresses with held or provisional deposits, rolled back deposits and
      // recorded shortfalls.
      waiting: await db.prepare(`SELECT network,contract,sum(units)::text AS units,count(*) AS addresses,min(oldest) AS oldest FROM (
          SELECT d.network,d.contract,sum(d.units)-coalesce(m.emptied_units,0) AS units,min(d.created_at) AS oldest
          FROM chain_deposits d LEFT JOIN chain_sweep_marks m ON m.network=d.network AND m.token=d.contract AND m.address=d.address
          WHERE d.network=ANY(?) AND m.frozen_at IS NULL AND (m.swept_block IS NULL OR (d.block_number,d.log_index)>(m.swept_block,m.swept_log))
            AND NOT ${UNSETTLED} AND NOT ${GONE}
          GROUP BY d.network,d.contract,d.address,m.emptied_units) q
        WHERE units>0 GROUP BY network,contract ORDER BY network,contract`).all(ids),
      // Counted over every mark, so the attention list does not depend on which rows fit the frozen list below. A shortfall reported in
      // the last 7 days counts also once the freeze was lifted.
      frozenCounts: await db.prepare(`SELECT network,count(*) FILTER (WHERE frozen_at IS NOT NULL) AS n,count(*) FILTER (WHERE frozen_at>?) AS recent,
          count(*) FILTER (WHERE emptied_at>?) AS emptied
        FROM chain_sweep_marks WHERE (frozen_at IS NOT NULL OR emptied_at IS NOT NULL) AND network||'|'||token=ANY(?) GROUP BY network`)
        .all(now - WEEK, now - WEEK, configured),
      week: await db.prepare(`SELECT network,count(*) AS n,coalesce(sum(swept_units),0)::text AS units,coalesce(sum(fee_wei::numeric),0)::text AS fee
        FROM chain_sweeps WHERE state IN ('final','reverted') AND ended_at>? GROUP BY network`).all(now - WEEK),
      perSweep: await db.prepare(`SELECT network,floor(avg(fee_wei::numeric))::text AS fee FROM (SELECT network,fee_wei,
        row_number() OVER (PARTITION BY network ORDER BY id DESC) AS turn FROM chain_sweeps WHERE state='final') q WHERE turn<=5 GROUP BY network`).all(),
      // The reserve of the newest signed attempt: what the sweeper required on the gas payer for it, when this process has decided nothing yet.
      reserves: await db.prepare(`SELECT s.network,(s.gas_limit::numeric*(SELECT t.max_fee_wei::numeric FROM chain_sweep_txs t WHERE t.sweep_id=s.id
          ORDER BY t.attempt DESC LIMIT 1)+s.l1_fee_wei::numeric)::text AS reserve
        FROM chain_sweeps s WHERE s.id IN (SELECT max(id) FROM chain_sweeps WHERE network=ANY(?) GROUP BY network)`).all(ids),
      foreign: await db.prepare(`SELECT network,count(*) AS n FROM chain_sweeps WHERE end_reason='foreign' AND ended_at>? GROUP BY network`).all(now - WEEK),
      // sweep-key rows of the journal, however many newer alerts push them out of the report's alert list.
      keys: await db.prepare(`SELECT network,count(*) AS n FROM chain_alerts WHERE code='sweep-key' AND last_at>? GROUP BY network`).all(now - WEEK),
      pauses: await db.prepare(`SELECT DISTINCT ON (network) network,state,ended_at FROM chain_sweeps WHERE state='reverted' OR end_reason='rejected'
        ORDER BY network,id DESC`).all(),
      recent: await db.prepare(`SELECT s.id,s.network,s.symbol,s.addresses,s.expected_units,s.swept_units,s.fee_wei,s.state,s.end_reason,s.final_hash,
        s.created_at,s.ended_at,${newest} AS newest FROM chain_sweeps s ORDER BY s.id DESC LIMIT ${RECENT_SWEEPS}`).all(),
      // The shortfall label belongs to the current mark: a discrepancy before the last sweep of the address says nothing about a new freeze.
      frozen: await db.prepare(`SELECT m.network,m.token,m.address,m.account_id,m.frozen_at,m.frozen_checked_at,
        CASE WHEN m.emptied_units IS NULL THEN NULL ELSE m.emptied_at END AS emptied_at,
        (SELECT coalesce(sum(d.units),0)::text FROM chain_deposits d WHERE d.network=m.network AND d.contract=m.token AND d.address=m.address
          AND (m.swept_block IS NULL OR (d.block_number,d.log_index)>(m.swept_block,m.swept_log))) AS units
        FROM chain_sweep_marks m WHERE m.frozen_at IS NOT NULL AND m.network||'|'||m.token=ANY(?)
        ORDER BY m.frozen_at DESC,m.network,m.address LIMIT ${FROZEN_ROWS}`).all(configured),
    }), { readOnly: true });
    const byNetwork = (rows: DatabaseRow[]) => new Map(rows.map(row => [String(row.network), row]));
    const states = byNetwork(data.states), opens = byNetwork(data.open), frozenCounts = byNetwork(data.frozenCounts), week = byNetwork(data.week);
    const perSweep = byNetwork(data.perSweep), pauses = byNetwork(data.pauses), reserves = byNetwork(data.reserves), foreign = byNetwork(data.foreign);
    const keys = byNetwork(data.keys);
    const symbol = (networkId: string, contract: string) =>
      this.config.networks.find(n => n.id === networkId)?.tokens.find(t => t.contract === contract)?.symbol ?? contract;
    const networks = status.networks.map(entry => {
      const network = this.config.networks.find(n => n.id === entry.id);
      if (!network?.sweep) return entry;
      // A balance saved for another gas payer is not this payer's: none is shown until the next read.
      const settings = network.sweep, memory = this.states.get(network.id), open = opens.get(network.id), saved = states.get(network.id);
      const gas = saved && saved.gas_payer === this.gasPayer ? saved : undefined;
      const pause = pauses.get(network.id), frozen = frozenCounts.get(network.id), w = week.get(network.id);
      let wait: ChainSweepNetworkStatus['wait'] = null;
      if (!settings.enabled && !open) wait = { reason: 'off', since: null, until: null };
      else if (settings.enabled && (!this.signer || this.signerBroken)) wait = { reason: 'signer', since: null, until: null };
      else if (pause && Number(pause.ended_at) > now - PAUSE_MS) {
        wait = { reason: (pause.state === 'reverted' ? 'reverted' : 'rejected') as ChainSweepWaitReason, since: Number(pause.ended_at),
          until: Number(pause.ended_at) + PAUSE_MS };
      } else if (memory?.wait && (memory.wait.reason === 'amount' || memory.wait.reason === 'retry' || memory.wait.until + WAIT_GRACE_MS > now)) {
        // A retry stays until a step gets through; another timed wait a little past its end, while the step that renews it may still run.
        wait = { ...memory.wait };
      }
      const sweep: ChainSweepNetworkStatus = {
        enabled: settings.enabled, payer: this.gasPayer, treasury: settings.treasury, symbol: settings.symbol, batchUnits: String(settings.batchUnits),
        maxWaitHours: settings.maxWaitMs / HOUR, maxFeeGwei: priceText(network, settings.maxFeeWei), wait,
        tokenWaits: [...memory?.tokenWaits ?? []].filter(([, until]) => until > now).map(([token, until]) => ({ token: symbol(network.id, token), until })),
        gas: { balanceWei: gas?.gas_wei ?? null, checkedAt: time(gas?.gas_at), lowWei: String(settings.lowGasWei), perSweepWei: perSweep.get(network.id)?.fee ?? null,
          reserveWei: memory?.reserve !== null && memory?.reserve !== undefined ? String(memory.reserve) : reserves.get(network.id)?.reserve ?? null },
        waiting: data.waiting.filter(row => row.network === network.id).map(row => ({ token: symbol(network.id, String(row.contract)), units: String(row.units),
          addresses: Number(row.addresses), oldestAt: time(row.oldest) })),
        open: open ? { id: Number(open.id), token: String(open.symbol), nonce: Number(open.nonce), addresses: Number(open.addresses),
          expectedUnits: String(open.expected_units), attempts: Number(open.attempts), txHash: String(open.newest), createdAt: Number(open.created_at),
          acceptedAt: time(open.accepted_at), minedBlock: time(open.seen_block) } : null,
        frozen: { count: Number(frozen?.n ?? 0), recent: Number(frozen?.recent ?? 0), emptied: Number(frozen?.emptied ?? 0) },
        foreign: { recent: Number(foreign.get(network.id)?.n ?? 0) },
        key: { recent: Number(keys.get(network.id)?.n ?? 0) },
        week: { sweeps: Number(w?.n ?? 0), units: String(w?.units ?? '0'), feeWei: String(w?.fee ?? '0') },
      };
      return { ...entry, sweep };
    });
    const sweeps = data.recent.map((row): ChainSweepRow => ({ id: Number(row.id), network: String(row.network), token: String(row.symbol),
      addresses: Number(row.addresses), expectedUnits: String(row.expected_units), sweptUnits: row.swept_units === null ? null : String(row.swept_units),
      feeWei: row.fee_wei === null ? null : String(row.fee_wei), state: row.state, endReason: row.end_reason ?? null,
      txHash: row.final_hash ?? row.newest ?? null, createdAt: Number(row.created_at), endedAt: time(row.ended_at) }));
    const frozen = data.frozen.map((row): ChainFrozenRow => ({ network: String(row.network), token: symbol(String(row.network), String(row.token)),
      address: String(row.address), playerId: String(row.account_id), units: String(row.units), since: Number(row.frozen_at), checkedAt: Number(row.frozen_checked_at),
      ...(row.emptied_at === null ? {} : { emptiedAt: Number(row.emptied_at) }) }));
    return { ...status, networks, sweeps, frozen };
  }
}

/** Two receipts agree on everything the sweeper uses: status, block, sender, recipient, costs, first log and the factory's events. */
export function sameReceipt(a: SweepReceipt, b: SweepReceipt) {
  return a.status === b.status && a.blockNumber === b.blockNumber && a.blockHash === b.blockHash && a.transactionHash === b.transactionHash
    && a.from === b.from && a.to === b.to && a.gasUsed === b.gasUsed && a.effectiveGasPrice === b.effectiveGasPrice && a.l1Fee === b.l1Fee
    && a.firstLogIndex === b.firstLogIndex && a.logs.length === b.logs.length
    && a.logs.every((log, i) => log.address === b.logs[i].address && log.topics.join() === b.logs[i].topics.join() && log.data === b.logs[i].data
      && log.logIndex === b.logs[i].logIndex);
}
