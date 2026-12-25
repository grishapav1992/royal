import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { signingDigest, type SweepTxFields } from '../chain-gateway/transaction';
import type { SigningNetwork, SigningShape } from './policy';

// What the own signing server has signed in the last 24 hours, so whoever took the payment service over, or stole the shared secret, cannot
// burn the coin of the key on calls the module refuses. Counted is the most each nonce can cost (gas limit times price ceiling) and the number
// of nonces: of all transactions signed for one nonce a block takes one, so a raised price adds its difference only. The number bounds the
// L1 data fee, which no field of a transaction shows. A transaction with a zero price can never be mined (the probes) and costs nothing.
// On TRON nothing replaces a signed transaction: every one of them may get into a block and burn its own fee limit, whatever number it names, so
// each counts by its own id. One that ended a day ago (the probes) costs nothing.
// The ledger is a file of its own: it is written before a signature leaves, so a restart or a crash gives no second allowance.

const DAY = 24 * 3_600_000;
/** pause() has an allowance of its own: the brake must still be signed when the others are used up, by a thief above all. */
export const DAILY_PAUSES = 5;
/** Why a transaction is over the allowance of its chain id: fees, the number of transactions, or the number of pauses. */
export type SigningLimit = 'fees' | 'transactions' | 'pauses';
export interface DailyUse { feeWei: bigint; transactions: number }
/** Where the ledger is kept: read gives null when there is none yet, write returns once the text is on the disk. */
export interface LedgerStore { read(): string | null; write(text: string): void }
/** nonce: the one of the transaction, on TRON its id. */
interface Entry { chainId: number; nonce: bigint; pause: boolean; feeWei: bigint; at: number }

const BROKEN = 'Invalid PAYOUT_SIGNER_LEDGER_FILE';
const keyOf = (e: Pick<Entry, 'chainId' | 'nonce' | 'pause'>) => `${e.chainId} ${e.nonce}${e.pause ? ' pause' : ''}`;

function readEntry(value: unknown): Entry {
  const e = value as Record<string, unknown> | null;
  if (!e || typeof e !== 'object' || Object.keys(e).sort().join(',') !== 'at,chainId,feeWei,nonce,pause' || !Number.isSafeInteger(e.chainId) || !Number.isSafeInteger(e.at)
    || typeof e.pause !== 'boolean' || ![e.nonce, e.feeWei].every(v => typeof v === 'string' && /^\d{1,78}$/.test(v))) throw new Error(BROKEN);
  return { chainId: e.chainId as number, nonce: BigInt(e.nonce as string), pause: e.pause, feeWei: BigInt(e.feeWei as string), at: e.at as number };
}

export class SigningLedger {
  private entries = new Map<string, Entry>();

  /** Reads the ledger and writes it back at once: a place that cannot be written shows at the start and not at the first payout. */
  constructor(private address: string, private store: LedgerStore) {
    const text = store.read();
    if (text !== null) {
      let file: { address?: unknown; signed?: unknown } | null;
      try { file = JSON.parse(text); } catch { throw new Error(BROKEN); }
      if (!file || typeof file.address !== 'string' || !Array.isArray(file.signed)) throw new Error(BROKEN);
      const entries = file.signed.map(readEntry);
      // Another key has other coin: what the former one signed does not count against it.
      if (file.address === address) for (const entry of entries) this.entries.set(keyOf(entry), entry);
    }
    this.save(this.entries);
  }

  /**
   * Counts the transaction before it is signed, or says which allowance it is over. Throws when the ledger cannot be written: nothing may be
   * signed then, except a pause. The brake does not wait for a disk: it is counted in memory, and the next write that works saves it.
   */
  take(network: SigningNetwork, f: SweepTxFields, shape: SigningShape, now: number): SigningLimit | null {
    const feeWei = f.gasLimit * f.maxFee;
    if (feeWei === 0n || (f.tron && Number(f.tron.expiration) < now - DAY)) return null;
    const nonce = f.type === 41 ? BigInt('0x' + Buffer.from(signingDigest(f)).toString('hex')) : f.nonce;
    const entry: Entry = { chainId: network.chainId, nonce, pause: shape === 'pause', feeWei, at: now }, key = keyOf(entry);
    const live = new Map([...this.entries].filter(([, e]) => this.counts(e, now))), before = live.get(key);
    // The same transaction again, or a cheaper one of the same nonce: the block takes one of them, and the dearest is counted already.
    if (before && feeWei <= before.feeWei) return null;
    const bucket = [...live.values()].filter(e => e.chainId === network.chainId && e.pause === entry.pause);
    if (entry.pause) {
      if (!before && bucket.length >= DAILY_PAUSES) return 'pauses';
    } else {
      if (!before && bucket.length >= network.dailyTransactions) return 'transactions';
      if (bucket.reduce((sum, e) => sum + e.feeWei, 0n) - (before?.feeWei ?? 0n) + feeWei > network.dailyFeeWei) return 'fees';
    }
    live.set(key, entry);
    try { this.save(live); } catch (error) { if (!entry.pause) throw error; }
    this.entries = live;
    return null;
  }

  /** What counts against the allowance of a chain id now; pauses are not in it. */
  use(chainId: number, now: number): DailyUse {
    const own = [...this.entries.values()].filter(e => e.chainId === chainId && !e.pause && this.counts(e, now));
    return { feeWei: own.reduce((sum, e) => sum + e.feeWei, 0n), transactions: own.length };
  }

  private counts(entry: Entry, now: number) { return entry.at > now - DAY; }

  private save(entries: ReadonlyMap<string, Entry>) {
    this.store.write(JSON.stringify({ address: this.address, signed: [...entries.values()].map(e => ({ ...e, nonce: String(e.nonce), feeWei: String(e.feeWei) })) }) + '\n');
  }
}

/** The ledger in a file: replaced whole, so a run cut off at any point leaves the former or the new one. Texts are fixed and never name the path. */
export function ledgerFile(path: string): LedgerStore {
  return {
    read() {
      try { return readFileSync(path, 'utf8'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw new Error('PAYOUT_SIGNER_LEDGER_FILE cannot be read');
      }
    },
    write(text) {
      const synced = (name: string, flags: string, run?: (fd: number) => void) => {
        const fd = openSync(name, flags, 0o600);
        try { run?.(fd); fsyncSync(fd); } finally { closeSync(fd); }
      };
      try {
        synced(path + '.tmp', 'w', fd => writeFileSync(fd, text));
        renameSync(path + '.tmp', path);
        // The new name itself must outlive a power cut too.
        synced(dirname(path), 'r');
      } catch { throw new Error('PAYOUT_SIGNER_LEDGER_FILE cannot be written'); }
    },
  };
}
