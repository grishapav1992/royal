import { inspect } from 'node:util';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { checksumAddress } from './address';
import { readTronAddress } from './tron';
import { MISTTRACK_CHAIN, type ChainNetwork } from './config';
import type { ChainSanctionsFileStatus, ChainSanctionsListStatus, ChainSanctionsProblem } from '../../src/shared/chainGatewayAdmin';

// Checks of a payout destination before any approval.
// Format: 0x and 40 hex digits; an address in mixed case must carry a valid EIP-55 checksum (one mistyped letter is then caught).
// Check 2 (sanctions): the official lists (sanctions.ts), required on production chain ids, and the owner's own list file beside them: one
// lowercase 0x address or one T address of TRON per line, # starts a comment.
// Check 3 (risk score): MistTrack, whose API key travels in the request URL: the URL is never logged, stored or put in an error.
// Check 1 (the issuer's blacklist) is an eth_call on both providers and lives in payouts.ts.

/** Why a destination was refused, for the player's message. */
export type DestinationFault = 'format' | 'checksum';

/** The destination in lower case, or why it is refused. */
export function payoutDestination(value: unknown): { address: string } | { fault: DestinationFault } {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) return { fault: 'format' };
  const digits = value.slice(2), lower = '0x' + digits.toLowerCase();
  // All lower or all upper case carries no checksum; mixed case must be exactly the EIP-55 form.
  if (digits !== digits.toLowerCase() && digits !== digits.toUpperCase() && checksumAddress(lower) !== value) return { fault: 'checksum' };
  return { address: lower };
}

/** The file calls of the list and key readers; tests replace them. */
export type CheckFileIo = {
  openSync: (path: string, flags: number) => number; fstatSync: (fd: number) => { mode: number; mtimeMs: number; size: number; isFile(): boolean };
  readFileSync: (fd: number) => Buffer; closeSync: (fd: number) => void;
};
const FILE_IO: CheckFileIo = { openSync, fstatSync, readFileSync, closeSync };
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
const MAX_LIST_BYTES = 64 * 1024 * 1024;

/** One open descriptor: the checked file is the read one. Fixed texts that name the variable, never the path. */
export function readCheckedFile(path: string, variable: string, io: CheckFileIo = FILE_IO, secret: boolean): { bytes: Buffer; mtimeMs: number } {
  let fd: number;
  try { fd = io.openSync(path, OPEN_FLAGS); } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    throw new Error(variable + (code === 'ENOENT' || code === 'ENOTDIR' ? ' not found' : code === 'EACCES' || code === 'EPERM'
      ? ' is not readable by the service user' : ' cannot be read'));
  }
  try {
    let stat: ReturnType<CheckFileIo['fstatSync']>;
    try { stat = io.fstatSync(fd); } catch { throw new Error(variable + ' cannot be read'); }
    if (!stat.isFile()) throw new Error(variable + ' is not a regular file');
    if (secret && (stat.mode & 0o077) !== 0) throw new Error(variable + ' must be readable by the service only');
    if (stat.size > MAX_LIST_BYTES) throw new Error(variable + ' is too large');
    try { return { bytes: io.readFileSync(fd), mtimeMs: stat.mtimeMs }; } catch { throw new Error(variable + ' cannot be read'); }
  } finally {
    try { io.closeSync(fd); } catch { /* the descriptor is gone either way */ }
  }
}

/** The file of the owner (configured: CHAIN_GATEWAY_SANCTIONS_FILE is set) and the official lists, when the settings name any. */
export type SanctionsStatus = ChainSanctionsFileStatus & { lists?: ChainSanctionsListStatus[] };

/** Check 2 as payouts ask it: the owner's file alone (SanctionsList) or with the official lists (SanctionsScreen in sanctions.ts). */
export interface SanctionsLookup {
  status(): SanctionsStatus;
  /** true: listed; false: not listed; 'skipped': nothing to ask (allowed only on test chain ids, the caller decides); 'failed': not usable now. */
  check(address: string): boolean | 'skipped' | 'failed';
  /** Why no address may pass on a production chain id now; null when the check works. */
  fault(): ChainSanctionsProblem | null;
}

/**
 * The owner's own list file (check 2), beside the official lists. It is read at start and again when the file changes (looked at once a minute).
 * A file that cannot be read or has a bad line is refused whole: the check then fails and payouts wait, they never pass.
 */
export class SanctionsList implements SanctionsLookup {
  private addresses = new Set<string>();
  private state: ChainSanctionsFileStatus;
  private lookedAt = -Infinity;
  constructor(private path: string | undefined, private now = Date.now, private io: CheckFileIo = FILE_IO) {
    this.state = { configured: !!path, count: null, fileAt: null, loadedAt: null, error: null };
    if (path) this.reload();
  }

  status(): ChainSanctionsFileStatus { this.refresh(); return { ...this.state }; }

  /** The file alone never opens a production chain id: nothing would tell that it is out of date. */
  fault(): ChainSanctionsProblem { return this.status().error !== null ? 'file' : 'lists'; }

  check(address: string): boolean | 'skipped' | 'failed' {
    if (!this.path) return 'skipped';
    this.refresh();
    if (this.state.error !== null || this.state.loadedAt === null) return 'failed';
    return this.addresses.has(address.toLowerCase());
  }

  private refresh() {
    if (!this.path || this.now() - this.lookedAt < 60_000) return;
    let changed = true;
    try {
      const fd = this.io.openSync(this.path, OPEN_FLAGS);
      try { changed = this.io.fstatSync(fd).mtimeMs !== this.state.fileAt; } finally { try { this.io.closeSync(fd); } catch { /* gone */ } }
    } catch { changed = true; }
    if (changed || this.state.error !== null) this.reload();
    else this.lookedAt = this.now();
  }

  private reload() {
    this.lookedAt = this.now();
    try {
      const { bytes, mtimeMs } = readCheckedFile(this.path!, 'CHAIN_GATEWAY_SANCTIONS_FILE', this.io, false);
      const next = new Set<string>();
      const lines = bytes.toString('utf8').split(/\r?\n/);
      for (const [index, line] of lines.entries()) {
        const text = line.replace(/#.*$/, '').trim();
        if (!text) continue;
        const address = /^0x[0-9a-f]{40}$/.test(text) ? text : readTronAddress(text);
        if (!address) throw new Error('CHAIN_GATEWAY_SANCTIONS_FILE line ' + (index + 1) + ' is not a lowercase 0x address or a T address');
        next.add(address);
      }
      this.addresses = next;
      this.state = { configured: true, count: next.size, fileAt: mtimeMs, loadedAt: this.now(), error: null };
    } catch (error) {
      // The last good list is not used once the file is broken: the check fails until it is fixed.
      this.addresses = new Set();
      this.state = { ...this.state, count: null, error: (error as Error).message.slice(0, 200) };
    }
  }
}

/** A risk score of an address: 0..100, and the provider's level (Low, Moderate, High, Severe). */
export interface RiskAnswer { score: number; level: string }
/** A failed risk request: a fixed code, never the URL, the key or the provider's text. */
export class RiskError extends Error { constructor(readonly code: string) { super('Risk score failed: ' + code); } }
export interface RiskScorer { score(network: ChainNetwork, symbol: 'USDC' | 'USDT', address: string): Promise<RiskAnswer> }

const MISTTRACK_URL = 'https://openapi.misttrack.io/v3/risk_score';

/** Reads MISTTRACK_API_KEY_FILE: owner-only permissions, one token of letters, digits, - and _; the buffer is zeroed. */
export function loadMistTrackKey(path: string, io: CheckFileIo = FILE_IO): string {
  const { bytes } = readCheckedFile(path, 'MISTTRACK_API_KEY_FILE', io, true);
  try {
    const text = bytes.toString('utf8').trim();
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(text)) throw new Error('Invalid MISTTRACK_API_KEY_FILE');
    return text;
  } finally { bytes.fill(0); }
}

/**
 * MistTrack's risk score (GET /v3/risk_score?coin=&address=&api_key=). All assets of one chain give the same answer, so the coin is
 * the paid token on the network's main chain. A test network is scored as its main network.
 */
export class MistTrackScorer implements RiskScorer {
  readonly #key: string;
  constructor(key: string, private fetcher: typeof fetch = fetch, private timeoutMs = 15_000) {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw new Error('Invalid MISTTRACK_API_KEY_FILE');
    this.#key = key;
    // Keep the computed property inside construction so the reconciliation bundle can drop the entire scorer.
    Object.defineProperty(this, inspect.custom, { value: () => '[misttrack]' });
  }

  toJSON() { return '[misttrack]'; }

  async score(network: ChainNetwork, symbol: 'USDC' | 'USDT', address: string): Promise<RiskAnswer> {
    const chain = MISTTRACK_CHAIN[network.id];
    if (!chain) throw new RiskError('unsupported-network');
    const url = MISTTRACK_URL + '?coin=' + encodeURIComponent(symbol + '-' + chain) + '&address=' + encodeURIComponent(address)
      + '&api_key=' + encodeURIComponent(this.#key);
    let response: Response, body: unknown;
    try {
      response = await this.fetcher(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs), headers: { Accept: 'application/json' } });
      const text = await response.text();
      if (text.length > 256 * 1024) throw new RiskError('too-large');
      body = JSON.parse(text);
    } catch (error) {
      // A fetch error may quote the URL with the key: only a fixed code leaves this method.
      throw error instanceof RiskError ? error : new RiskError('unreachable');
    }
    const value = body as { success?: unknown; msg?: unknown; data?: { score?: unknown; risk_level?: unknown } } | null;
    if (!value || typeof value !== 'object') throw new RiskError('invalid');
    if (value.success !== true) {
      // The error code is saved and shown: a provider could echo the key in it, whole or in part, so a code sharing a run of
      // MISTTRACK_ECHO_RUN characters with the key, in any case and also with the key's digits, '-' and '_' left out, is replaced.
      const msg = typeof value.msg === 'string' && /^[A-Za-z]{1,40}$/.test(value.msg) && !sharesRun(value.msg, this.#key) ? value.msg : 'refused';
      throw new RiskError(msg);
    }
    if (!response.ok) throw new RiskError('http-' + response.status);
    const score = value.data?.score, level = value.data?.risk_level;
    if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100) throw new RiskError('invalid');
    // Only one of MistTrack's own levels is kept, in its spelling; anything else, a key echo included, is dropped.
    const known = typeof level === 'string' ? MISTTRACK_LEVELS.find(l => l.toLowerCase() === level.toLowerCase()) : undefined;
    return { score, level: known ?? '' };
  }
}

/** MistTrack's risk levels, as saved with a payout. */
export const MISTTRACK_LEVELS = ['Low', 'Moderate', 'High', 'Severe'] as const;
/** The shortest run of characters shared with the key that makes a provider's error code a possible echo of it. */
export const MISTTRACK_ECHO_RUN = 6;
/**
 * Whether `text` contains any MISTTRACK_ECHO_RUN characters in a row of `key`, case ignored, or of the key with every character that is
 * not a letter removed: an error code holds letters only, so a key with a digit, '-' or '_' at least every few characters would otherwise
 * be echoed letter by letter without any run of it matching.
 */
function sharesRun(text: string, key: string) {
  const a = text.toLowerCase();
  for (const b of [key.toLowerCase(), key.toLowerCase().replace(/[^a-z]/g, '')]) {
    for (let i = 0; i + MISTTRACK_ECHO_RUN <= b.length; i++) if (a.includes(b.slice(i, i + MISTTRACK_ECHO_RUN))) return true;
  }
  return false;
}
