import type { PostgresDatabase } from '../database';
import { CHAIN_SANCTIONS_FROZEN_DAYS, chainSanctionsWarnMs, type ChainSanctionsFault, type ChainSanctionsListId, type ChainSanctionsListState,
  type ChainSanctionsListStatus } from '../../src/shared/chainGatewayAdmin';
import type { ChainSanctionsSettings } from './config';
import type { ChainDepositStore } from './deposits';
import type { SanctionsList, SanctionsLookup, SanctionsStatus } from './payout-checks';
import { readTronAddress } from './tron';

// Check 2 of a payout, the official sanctions lists: the service reads them from their publishers itself, without a key or an account.
//   ofac: the SDN list of the US Treasury; uk: the UK Sanctions List of the Foreign Office. Both name wallet addresses. The UN list names
//   none, and the EU asks for a login, so neither is read here.
// Every 0x address anywhere in the document counts, whatever the currency or the field it stands in: one key owns the same address on
// every EVM network, and publishers write addresses into free text too. An address of TRON (T and 33 more) is the same 20 bytes in other
// letters, so it is kept as 0x as well and refused on every network; its last letters check the others, so no other word is taken for one.
// A copy is used only as a whole: a document that is cut, of another kind or older than the copy is refused and the copy stays. The copy
// is kept in the database, so a restart does not wait for a download.
// An address taken off a list is refused for another week and the owner is told: a faulty publication opens no address before someone sees it.
// A copy its publisher has not confirmed for sanctions.maxAgeHours passes no address: payouts wait, they never go unchecked. An address
// on an old copy is still refused.

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** A server that answers "not modified" is asked every hour; one that does not mark its documents sends the whole one, so less often. */
export const SANCTIONS_CHECK_MS = HOUR, SANCTIONS_UNMARKED_CHECK_MS = 6 * HOUR;
/** After a failure the next try waits 1, 2, 4... minutes, up to this. */
export const SANCTIONS_RETRY_MAX_MS = HOUR;
/** The lists are 20 to 30 MB; a download slower than this is dropped. */
export const SANCTIONS_TIMEOUT_MS = 5 * MINUTE, SANCTIONS_MAX_BYTES = 128 * 1024 * 1024;
/** No copy at all for this long after the start is an alert; a first download takes seconds. */
export const SANCTIONS_FIRST_MS = 30 * MINUTE;
/** An address taken off a list is refused for this long after. */
export const SANCTIONS_REMOVED_MS = 7 * DAY;
/** Far above the real lists (127 and 6): a document of nothing but addresses must not fill the memory of the process that signs payouts. */
export const SANCTIONS_MAX_ADDRESSES = 20_000;
/** A confirmation further ahead of the clock than this tells nothing: the clock was set back. */
const SKEW_MS = 5 * MINUTE;
/** A publication date may be ahead of the clock by this much: London time and an inexact clock. */
const AHEAD_MS = 2 * HOUR;
const REDIRECTS = [301, 302, 303, 307, 308], MAX_REDIRECTS = 3;
/** Raised with every change of what a document is read into: copies read by older code are then read again. */
const READER = 2;
/** Characters between two tags at most, and how far into the document its root stands. */
const MAX_TEXT = 1024 * 1024, ROOT_WITHIN = 4096;

interface Source { url: string; root: string; entry: string; minEntries: number; minAddresses: number; published: RegExp; date: (m: string[]) => string; total?: RegExp }
/** minEntries: far below the real number (over 19,000 and 6,000), so a stub or an error page never becomes the list. */
export const SANCTIONS_SOURCES: Record<ChainSanctionsListId, Source> = {
  ofac: { url: 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML', root: 'sdnList', entry: '<sdnEntry>', minEntries: 5000,
    minAddresses: 1, published: /<Publish_Date>\s*(\d\d)\/(\d\d)\/(\d{4})/, date: m => `${m[3]}-${m[1]}-${m[2]}`, total: /<Record_Count>\s*(\d+)/ },
  uk: { url: 'https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.xml', root: 'Designations', entry: '<Designation>', minEntries: 1000,
    minAddresses: 0, published: /<DateGenerated>\s*(\d\d)\/(\d\d)\/(\d{4})/, date: m => `${m[3]}-${m[2]}-${m[1]}` },
};

/** A refused update: a fixed code, never text of the server. */
export class SanctionsFault extends Error { constructor(readonly fault: ChainSanctionsFault) { super('Sanctions list not updated: ' + fault); } }

export interface SanctionsDocument { addresses: string[]; entries: number; published: string }

/** Reads a list as it arrives: the documents are far larger than what is kept of them. Throws SanctionsFault unless it is whole. */
export class SanctionsDocumentReader {
  private tail = '';
  private bytes = 0;
  private entries = 0;
  private rooted = false;
  private published: string | null = null;
  private total: number | null = null;
  private addresses = new Set<string>();
  constructor(private source: Source) {}

  push(chunk: Uint8Array) {
    this.bytes += chunk.byteLength;
    if (this.bytes > SANCTIONS_MAX_BYTES) throw new SanctionsFault('too-large');
    // One byte per character: tags, dates and addresses are ASCII, and no letter of a name can split or forge one.
    const text = this.tail + Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('latin1'), cut = text.lastIndexOf('<');
    // Everything before the last tag is complete: no address, date or tag is cut in two. The first part holds the document's root.
    if (cut > 0 && (this.rooted || text.length >= ROOT_WITHIN)) this.scan(text.slice(0, cut));
    this.tail = cut > 0 && this.rooted ? text.slice(cut) : text;
    if (this.tail.length > MAX_TEXT) throw new SanctionsFault('invalid');
  }

  private scan(text: string) {
    const { root, entry, published, date, total } = this.source;
    if (!this.rooted) {
      if (!new RegExp(`^[^<]*(<\\?xml[^>]*>\\s*)?<${root}[\\s>]`).test(text)) throw new SanctionsFault('invalid');
      this.rooted = true;
    }
    for (let at = text.indexOf(entry); at >= 0; at = text.indexOf(entry, at + entry.length)) this.entries++;
    const day = this.published === null ? published.exec(text) : null, count = total && this.total === null ? total.exec(text) : null;
    if (day) this.published = date(day);
    if (count) this.total = Number(count[1]);
    // The first 40 digits also of a longer run: a digit too many in the list must not let its address through.
    for (const match of text.matchAll(/0x[0-9a-f]{40}/gi)) {
      this.addresses.add(match[0].toLowerCase());
      if (this.addresses.size > SANCTIONS_MAX_ADDRESSES) throw new SanctionsFault('too-large');
    }
    // Wherever 34 such letters stand, also inside a longer run.
    for (const match of text.matchAll(/T(?=([1-9A-HJ-NP-Za-km-z]{33}))/g)) {
      const address = readTronAddress('T' + match[1]);
      if (address) this.addresses.add(address);
      if (this.addresses.size > SANCTIONS_MAX_ADDRESSES) throw new SanctionsFault('too-large');
    }
  }

  end(): SanctionsDocument {
    const { root, minEntries, minAddresses, total } = this.source;
    if (this.tail.trim() !== `</${root}>` || !this.rooted || this.entries < minEntries || (total && this.total !== this.entries)) throw new SanctionsFault('invalid');
    // A day that does not exist, such as 31.02, reads as another one.
    const day = new Date(this.published ?? '');
    if (this.published === null || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== this.published) throw new SanctionsFault('invalid');
    if (this.addresses.size < minAddresses) throw new SanctionsFault('empty');
    return { addresses: [...this.addresses].sort(), entries: this.entries, published: this.published };
  }
}

/** The publisher's current document with its mark, or null when `etag` still is the current one. */
export async function fetchSanctionsList(id: ChainSanctionsListId, etag: string | null, signal?: AbortSignal, fetcher: typeof fetch = fetch,
  timeoutMs = SANCTIONS_TIMEOUT_MS): Promise<{ document: SanctionsDocument; etag: string | null } | null> {
  const source = SANCTIONS_SOURCES[id], timeout = AbortSignal.timeout(timeoutMs), either = signal ? AbortSignal.any([timeout, signal]) : timeout;
  let response: Response | undefined, url = source.url;
  try {
    for (let hops = 0; ; hops++) {
      response = await fetcher(url, { redirect: 'manual', signal: either, headers: { Accept: 'application/xml, text/xml', ...(etag ? { 'If-None-Match': etag } : {}) } });
      if (!REDIRECTS.includes(response.status)) break;
      // OFAC answers with a redirect to its storage, whose address is new each time. Only to a public name over https: never to a service
      // beside this one, whose name has no domain or which is named by its number.
      const next = new URL(response.headers.get('location') ?? '', url);
      if (hops >= MAX_REDIRECTS || next.protocol !== 'https:' || next.port || !/\.[a-z]{2,}$/i.test(next.hostname)) throw new SanctionsFault('refused');
      await response.body?.cancel();
      url = next.href;
    }
    if (response.status === 304 && etag) return null;
    if (response.status !== 200 || !response.body) throw new SanctionsFault('refused');
    const reader = new SanctionsDocumentReader(source);
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) reader.push(chunk);
    const mark = response.headers.get('etag');
    return { document: reader.end(), etag: mark && mark.length <= 200 ? mark : null };
  } catch (error) {
    if (error instanceof SanctionsFault) throw error;
    throw new SanctionsFault(timeout.aborted ? 'timeout' : 'unreachable');
  } finally {
    // An answer left unread keeps its connection.
    if (response?.body && !response.body.locked) await response.body.cancel().catch(() => {});
  }
}

/** removed: when each address taken off lately was. */
interface Copy { addresses: ReadonlySet<string>; removed: ReadonlyMap<string, number>; published: string; etag: string | null; checkedAt: number }
interface ListState { copy: Copy | null; nextAt: number; failures: number; fault: ChainSanctionsFault | null }

export class OfficialSanctions {
  private states: Map<ChainSanctionsListId, ListState>;
  private loaded = false;
  private stopping = new AbortController();
  private startedAt: number;
  constructor(private store: Pick<ChainDepositStore, 'ready' | 'report'>, private db: PostgresDatabase, readonly settings: ChainSanctionsSettings,
    private fetcher: typeof fetch = fetch, private now = Date.now, private log: (line: string) => void = line => console.log(line)) {
    this.states = new Map(settings.lists.map(id => [id, { copy: null, nextAt: 0, failures: 0, fault: null }]));
    this.startedAt = this.now();
  }

  private get maxAgeMs() { return this.settings.maxAgeHours * HOUR; }

  /** One step of the worker: asks the publishers when it is time, side by side, and tells the owner about lists that are not updated. */
  async step(): Promise<void> {
    await this.store.ready;
    if (this.stopping.signal.aborted) return;
    if (!this.loaded) await this.load();
    await Promise.all([...this.states].filter(([, state]) => this.due(state)).map(([id, state]) => this.refresh(id, state)));
    if (this.stopping.signal.aborted) return;
    for (const id of this.states.keys()) this.watch(id);
  }

  /** Also when the next request is further away than any wait set here: the clock went back, and the lists would not be read until it is there again. */
  private due({ nextAt, copy, fault }: ListState) {
    const now = this.now(), longest = fault ? SANCTIONS_RETRY_MAX_MS : copy?.etag ? SANCTIONS_CHECK_MS : SANCTIONS_UNMARKED_CHECK_MS;
    return now >= nextAt || nextAt > now + longest;
  }

  private async load() {
    for (const row of await this.db.prepare('SELECT * FROM chain_sanctions_lists').all()) {
      const id = String(row.list) as ChainSanctionsListId, state = this.states.get(id);
      const lines = String(row.addresses).split('\n').filter(Boolean), gone = String(row.removed).split('\n').filter(Boolean);
      // A row that is not what this code wrote is read again from the publisher.
      if (!state || lines.length !== Number(row.count) || lines.length < SANCTIONS_SOURCES[id].minAddresses
        || !lines.every(line => /^0x[0-9a-f]{40}$/.test(line)) || !gone.every(line => /^0x[0-9a-f]{40} \d+$/.test(line))) continue;
      const removed = gone.map((line): [string, number] => [line.slice(0, 42), Number(line.slice(43))]);
      const current = Number(row.reader) === READER, etag = row.etag === null || !current ? null : String(row.etag);
      state.copy = { addresses: new Set(lines), removed: new Map(removed), published: String(row.published), checkedAt: Number(row.checked_at), etag };
      state.nextAt = current ? state.copy.checkedAt + (etag ? SANCTIONS_CHECK_MS : SANCTIONS_UNMARKED_CHECK_MS) : 0;
    }
    this.loaded = true;
  }

  private async refresh(id: ChainSanctionsListId, state: ListState) {
    const now = this.now(), old = state.copy;
    try {
      const answer = await fetchSanctionsList(id, old?.etag ?? null, this.stopping.signal, this.fetcher);
      if (this.stopping.signal.aborted) return;
      // A node of the publisher's network with yesterday's document: the copy here is newer.
      if (answer && old && answer.document.published < old.published) throw new SanctionsFault('older');
      // A date of the future would make every later document an older one.
      if (answer && Date.parse(answer.document.published) > now + AHEAD_MS) throw new SanctionsFault('invalid');
      const copy = answer ? this.replaced(old, answer, now) : { ...old!, checkedAt: now };
      if (answer) {
        await this.db.prepare(`INSERT INTO chain_sanctions_lists(list,addresses,count,removed,entries,published,etag,reader,checked_at,changed_at) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT (list) DO UPDATE SET addresses=excluded.addresses,count=excluded.count,removed=excluded.removed,entries=excluded.entries,
            published=excluded.published,etag=excluded.etag,reader=excluded.reader,checked_at=excluded.checked_at,changed_at=excluded.changed_at`)
          .run(id, answer.document.addresses.join('\n'), answer.document.addresses.length, [...copy.removed].map(([address, at]) => address + ' ' + at).join('\n'),
            answer.document.entries, copy.published, copy.etag, READER, now, now);
      } else await this.db.prepare('UPDATE chain_sanctions_lists SET checked_at=? WHERE list=?').run(now, id);
      state.copy = copy; state.fault = null; state.failures = 0;
      state.nextAt = now + (copy.etag ? SANCTIONS_CHECK_MS : SANCTIONS_UNMARKED_CHECK_MS);
      if (answer) this.tell(id, old, copy, now);
    } catch (error) {
      if (this.stopping.signal.aborted) return;
      // Anything else than a refused document is our own database: the copy was not saved, so it is not used either.
      const fault = error instanceof SanctionsFault ? error.fault : 'storage';
      state.fault = fault;
      state.nextAt = this.now() + Math.min(SANCTIONS_RETRY_MAX_MS, MINUTE * 2 ** Math.min(state.failures++, 10));
      const cause = fault === 'storage' ? ': ' + String((error as Error)?.message ?? error).split('\n')[0].slice(0, 200) : '';
      this.log(`Chain gateway sanctions list ${id} not updated (${fault}${cause}); next try at ${new Date(state.nextAt).toISOString()}`);
    }
  }

  /** The new document with the addresses it no longer names, each kept for SANCTIONS_REMOVED_MS from the day it went. */
  private replaced(old: Copy | null, { document, etag }: { document: SanctionsDocument; etag: string | null }, now: number): Copy {
    const addresses = new Set(document.addresses), removed = new Map<string, number>();
    for (const [address, at] of old?.removed ?? []) if (!addresses.has(address) && now - at < SANCTIONS_REMOVED_MS) removed.set(address, at);
    for (const address of old?.addresses ?? []) if (!addresses.has(address)) removed.set(address, now);
    if (addresses.size + removed.size > SANCTIONS_MAX_ADDRESSES) throw new SanctionsFault('too-large');
    return { addresses, removed, published: document.published, etag, checkedAt: now };
  }

  private tell(id: ChainSanctionsListId, old: Copy | null, copy: Copy, now: number) {
    const removed = [...copy.removed.values()].filter(at => at === now).length;
    this.log(`Chain gateway sanctions list ${id}: ${copy.addresses.size} addresses, published ${copy.published}`);
    if (removed) {
      this.store.report({ network: '', code: 'sanctions-removed', subject: id, params: { list: id, removed, before: old!.addresses.size, left: copy.addresses.size,
        published: copy.published, until: now + SANCTIONS_REMOVED_MS } }, `Chain gateway sanctions list ${id}: ${removed} of ${old!.addresses.size} addresses are gone`, false);
    }
  }

  private stateOf(state: ListState): ChainSanctionsListState {
    const { copy } = state, now = this.now();
    if (!copy) return 'none';
    if (now - copy.checkedAt >= this.maxAgeMs || copy.checkedAt > now + SKEW_MS) return 'stale';
    if (now - copy.checkedAt >= chainSanctionsWarnMs(this.maxAgeMs)) return 'unconfirmed';
    return now - Date.parse(copy.published) >= CHAIN_SANCTIONS_FROZEN_DAYS * DAY ? 'frozen' : 'fresh';
  }

  private watch(id: ChainSanctionsListId) {
    const list = this.states.get(id)!, state = this.stateOf(list), fault = list.fault ?? '';
    if (state === 'fresh' || (state === 'none' && Math.abs(this.now() - this.startedAt) < SANCTIONS_FIRST_MS)) return;
    const code = state === 'none' || state === 'stale' ? 'sanctions-stale' : 'sanctions-late';
    this.store.report({ network: '', code, subject: id, params: { list: id, state, fault, ...(list.copy ? { checkedAt: list.copy.checkedAt,
      published: list.copy.published, staleAt: list.copy.checkedAt + this.maxAgeMs } : {}) } },
      `Chain gateway sanctions list ${id}: ${state}${fault ? ' (' + fault + ')' : ''}`, true);
  }

  /** Every list has a copy its publisher confirmed in time. */
  usable(): boolean { return [...this.states.values()].every(s => !['none', 'stale'].includes(this.stateOf(s))); }

  check(address: string): boolean | 'failed' {
    const wanted = address.toLowerCase(), since = this.now() - SANCTIONS_REMOVED_MS;
    if ([...this.states.values()].some(s => s.copy?.addresses.has(wanted) || (s.copy?.removed.get(wanted) ?? -Infinity) > since)) return true;
    return this.usable() ? false : 'failed';
  }

  status(): ChainSanctionsListStatus[] {
    return [...this.states].map(([list, state]) => ({ list, state: this.stateOf(state), count: state.copy?.addresses.size ?? null, published: state.copy?.published ?? null,
      checkedAt: state.copy?.checkedAt ?? null, staleAt: state.copy ? state.copy.checkedAt + this.maxAgeMs : null, fault: state.fault }));
  }

  stop() { this.stopping.abort(); }
}

/** Check 2 as payouts ask it: the official lists and the owner's own file beside them. A hit in any of them counts, also when another cannot be used. */
export class SanctionsScreen implements SanctionsLookup {
  constructor(private file: SanctionsList, private official: OfficialSanctions) {}

  status(): SanctionsStatus { return { ...this.file.status(), lists: this.official.status() }; }

  check(address: string): boolean | 'failed' {
    const file = this.file.check(address), official = this.official.check(address);
    return file === true || official === true ? true : file === 'failed' || official === 'failed' ? 'failed' : false;
  }

  fault() { return this.file.status().error !== null ? 'file' as const : this.official.usable() ? null : 'stale' as const; }
}
