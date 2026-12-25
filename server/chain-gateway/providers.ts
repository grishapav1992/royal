import type { ChainGatewayConfig, ChainNetwork } from './config';
import { ChainRpcError, TRANSFER_TOPIC, addressTopic, rpcRequest, type RpcOptions, type RpcSource } from './rpc';
import { isTronChain } from './tron';
import { finalSequence, TRON_SEND, tronRequest } from './tron-rpc';
import type { ChainAlertCode, ChainProviderRole, ChainProviderSpare } from '../../src/shared/chainGatewayAdmin';

// The gateway takes a decision only when two providers of a network answer alike. A provider that refuses a request for a moment is asked
// again, and one that stops answering is replaced by its spare, so neither holds up deposits and payouts until somebody edits the settings.
// Each of the two places has a spare of its own, never shared: a transfer one place found is confirmed by the other, and with a shared spare
// one company could confirm its own answer.
// A provider takes over only on the chain of the settings, with the widest log request of the settings, a fresh newest block and none behind
// what the place has already answered: a provider that lags answers "no transfer" for blocks it does not know, and money would return to a player who was paid.
// A signed transaction is sent once and to the provider in use: the sender repeats it by its own rules (payouts.ts, sweeps.ts).

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
/** Tries of one request at one provider, and the pauses between them; every request of the place keeps the pause. */
export const PROVIDER_TRIES = 3;
const PAUSES_MS = [SECOND, 2 * SECOND];
/** A refusal this slow is a timeout: the same provider is not asked the same again. */
const SLOW_MS = 5 * SECOND;
/** How long the spare works before the main provider is tried again; doubled up to an hour while that one does not hold. */
export const SPARE_HOLD_MS = 10 * MINUTE, SPARE_HOLD_MAX_MS = HOUR;
/** Without any answer this long the owner is told that the place is down; a failed step is repeated every minute. */
export const PROVIDER_DOWN_MS = 5 * MINUTE;
const APART_MS = 3 * MINUTE;
/** A provider taking over may be a moment behind: its heads are read again this many times, a second apart. */
const CATCH_UP_TRIES = 4;
/** The spare is checked before it is needed: once a day, hourly while it does not pass. */
export const SPARE_CHECK_MS = 24 * HOUR, SPARE_RECHECK_MS = HOUR;
/** The newest block of a provider taking over is at most this old, and its final and safe blocks this old (Base: usually 17 to 30 minutes). */
const NEWEST_AGE_MS = 2 * MINUTE, LABEL_AGE_MS = HOUR;
const PROBE_RECIPIENT = '0x000000000000000000000000000000000000dead';
/** A provider that was just left, or did not pass its check, is not tried again for this long: no jumping between two failing ones. */
const REST_MS = MINUTE;
/** So many requests of one method in a row out of time, within HEAVY_MS of each other: the provider answers small ones only. */
const TOO_HEAVY = 3, HEAVY_MS = 15 * MINUTE;
const SENDS: ReadonlySet<string> = new Set(['eth_sendRawTransaction', TRON_SEND]);
const HEADS: ReadonlySet<string> = new Set(['eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber']);
/** Plain reads of the chain. Whatever error a provider has for them, in whatever words, it is trouble of the provider. */
const READS: ReadonlySet<string> = new Set([...HEADS, 'eth_getLogs', 'eth_getTransactionReceipt', 'eth_getTransactionByHash', 'eth_getTransactionCount',
  'eth_getBalance', 'eth_getCode', 'eth_gasPrice', 'eth_feeHistory', 'eth_maxPriorityFeePerGas', 'wallet/getaccountresource', 'wallet/gettransactioninfobyid',
  'wallet/gettransactionfrompending', 'walletsolidity/triggerconstantcontract']);
type Head = 'latest' | 'finalized' | 'safe';

/** The provider refused or did not answer; a size limit, and an error a call or a transaction earned (a revert), are no such case. */
const outage = (method: string, error: unknown): error is ChainRpcError =>
  error instanceof ChainRpcError && error.kind !== 'limit' && (error.reason === undefined || READS.has(method));
/** How many blocks a log search spans; 0 for the other methods. */
const span = (method: string, params: unknown[]) => {
  const range = method === 'eth_getLogs' ? params[0] as { fromBlock?: unknown; toBlock?: unknown } | undefined : undefined;
  return (height(range?.toBlock) ?? 0n) - (height(range?.fromBlock) ?? 0n);
};
const height = (value: unknown) => typeof value === 'string' && /^0x[0-9a-fA-F]{1,16}$/.test(value) ? BigInt(value) : null;

export interface ProviderEvents {
  /** Requests the caller did not count: repeats, the spare and the checks of a change. */
  again(requests: number, failed: number): void;
  alert(code: ChainAlertCode, params: Record<string, string | number>, message: string): void;
}
export interface ProviderPlaceOptions extends RpcOptions { now?: () => number; sleep?: (ms: number) => Promise<void> }
type Send = (url: string, method: string, params: unknown[]) => Promise<unknown>;

/** One of the two provider places of a network, shared by everything that asks it. */
export class ProviderPlace implements RpcSource {
  private urls: string[];
  /** 0: the main provider, 1: the spare. */
  private at = 0;
  /** The highest block of each kind this place has answered. */
  private heads = new Map<Head, bigint>();
  private pausedUntil = 0;
  private moving: Promise<boolean> | null = null;
  private returning: Promise<void> | null = null;
  private returnAt = 0;
  private holdMs = SPARE_HOLD_MS;
  private mainSince = -Infinity;
  private spareSince: number | null = null;
  private failingSince: number | null = null;
  private failedAt = -Infinity;
  /** Before this time neither the main provider (0) nor the spare (1) takes over from a failing one. */
  private restUntil = [-Infinity, -Infinity];
  /** Requests in a row that ran out of time at a provider that answers small ones, by method; a narrower search that gets through is no proof. */
  private heavy = new Map<string, { times: number; span: bigint; at: number }>();
  private spareFault: string | null = null;
  private spareCheckAt = 0;
  events: ProviderEvents = { again: () => {}, alert: () => {} };
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;

  constructor(private network: ChainNetwork, private role: ChainProviderRole, private options: ProviderPlaceOptions = {}) {
    const main = role === 'primary' ? network.primaryRpc : network.secondaryRpc, spare = role === 'primary' ? network.primarySpareRpc : network.secondarySpareRpc;
    this.urls = spare ? [main, spare] : [main];
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }

  /** One request to one provider; a node of TRON takes some of them in its own way. */
  private exchange(url: string, method: string, params: unknown[]) {
    return isTronChain(this.network.chainId) ? tronRequest(url, method, params, this.options) : rpcRequest(url, method, params, this.options);
  }

  async request(method: string, params: unknown[]): Promise<unknown> {
    let sent = 0, failed = 0, thrown = 0;
    const send: Send = async (url, name, values) => {
      sent++;
      try { return await this.exchange(url, name, values); } catch (error) { failed++; throw error; }
    };
    try {
      if (this.at !== 0 && this.now() >= this.returnAt && !SENDS.has(method)) await this.goBack(send);
      return await this.ask(method, params, send);
    } catch (error) {
      thrown = 1;
      throw error;
    } finally {
      // The caller counts one request, and one failure when it gets an error.
      if (sent > 1) this.events.again(sent - 1, Math.max(0, failed - thrown));
    }
  }

  private async ask(method: string, params: unknown[], send: Send): Promise<unknown> {
    for (let tries = 1, changed = false; ; tries++) {
      const rest = this.pausedUntil - this.now();
      if (rest > 0) await this.sleep(rest);
      const at = this.at, began = this.now();
      try {
        const result = await send(this.urls[at], method, params);
        this.answered(at);
        if (span(method, params) >= (this.heavy.get(method)?.span ?? 0n)) this.heavy.delete(method);
        this.saw(method, params, result);
        return result;
      } catch (error) {
        if (!outage(method, error)) { if (error instanceof ChainRpcError) this.answered(at); throw error; }
        const now = this.now(), slow = now - began >= SLOW_MS;
        // Failures far apart are not one outage: nothing was asked in between.
        if (this.failingSince === null || now - this.failedAt > APART_MS) this.failingSince = now;
        this.failedAt = now;
        if (SENDS.has(method)) throw error;
        // Another request has changed the provider meanwhile: this one starts anew at the one in use, once.
        if (at !== this.at && !changed) { changed = true; tries = 0; continue; }
        // Out of time: a small request is given a second chance, a larger one is not repeated.
        if (tries < (slow ? HEADS.has(method) ? 2 : 1 : PROVIDER_TRIES)) { this.pausedUntil = Math.max(this.pausedUntil, now + PAUSES_MS[tries - 1]); continue; }
        if (!changed && this.urls.length > 1 && !(slow && await this.tooHeavy(at, method, params, send)) && await this.move(at, error, send)) {
          changed = true; tries = 0;
          continue;
        }
        this.down();
        throw error;
      }
    }
  }

  private answered(at: number) {
    if (at === this.at) this.failingSince = null;
  }

  private saw(method: string, params: unknown[], result: unknown) {
    const tag = method === 'eth_blockNumber' ? 'latest' : method === 'eth_getBlockByNumber' ? params[0] : null;
    if (tag !== 'latest' && tag !== 'finalized' && tag !== 'safe') return;
    const block = height(method === 'eth_blockNumber' ? result : (result as { number?: unknown } | null)?.number);
    if (block !== null && block > (this.heads.get(tag) ?? -1n)) this.heads.set(tag, block);
  }

  /**
   * A request that ran out of time may be too heavy for a provider that answers the others: that is no reason to leave it, and the caller
   * asks for less. Unless such requests never get through any more.
   */
  private async tooHeavy(at: number, method: string, params: unknown[], send: Send) {
    if (HEADS.has(method)) return false;
    try { await this.twice(this.urls[at], 'eth_blockNumber', [], send); } catch (error) { if (outage('eth_blockNumber', error)) return false; }
    const now = this.now(), before = this.heavy.get(method), width = span(method, params), last = before && now - before.at <= HEAVY_MS ? before : null;
    this.heavy.set(method, { times: (last?.times ?? 0) + 1, span: last && last.span < width ? last.span : width, at: now });
    if ((last?.times ?? 0) + 1 >= TOO_HEAVY) return false;
    this.answered(at);
    return true;
  }

  /** Changes the provider `from` for the other one of the place, once for all requests that ask for it at the same time. */
  private move(from: number, reason: ChainRpcError, send: Send): Promise<boolean> {
    return this.moving ??= this.change(from, reason, send).finally(() => { this.moving = null; });
  }

  private async change(from: number, reason: ChainRpcError, send: Send) {
    if (this.at !== from) return true;
    const to = from === 0 ? 1 : 0;
    if (this.now() < this.restUntil[to]) return false;
    const fault = await this.fault(to, send);
    if (to === 1) this.spareFault = fault;
    if (fault) { this.restUntil[to] = this.now() + REST_MS; return false; }
    if (this.at === from) { this.restUntil[from] = this.now() + REST_MS; this.use(to, reason.message); }
    return true;
  }

  private use(to: number, detail: string) {
    const now = this.now(), { network, role } = this;
    this.at = to; this.pausedUntil = 0; this.failingSince = null; this.heavy.clear();
    if (to === 0) {
      this.spareSince = null; this.mainSince = now;
      this.events.alert('provider-back', { role }, `Chain gateway on ${network.id}: the ${role} provider answers again and works instead of its spare`);
      return;
    }
    // A main provider that did not hold for an hour after its return is tried again less often.
    this.holdMs = now - this.mainSince < HOUR ? Math.min(this.holdMs * 2, SPARE_HOLD_MAX_MS) : SPARE_HOLD_MS;
    this.spareSince = now; this.returnAt = now + this.holdMs;
    this.onSpare(detail);
  }

  private onSpare(detail: string) {
    this.events.alert('provider-spare', { role: this.role, detail },
      `Chain gateway on ${this.network.id}: the ${this.role} provider does not answer (${detail}); its spare works instead`);
  }

  /** The main provider again, when it passes. The request that found the time asks for it; the others go on at the spare. */
  private goBack(send: Send): Promise<void> {
    if (this.returning) return Promise.resolve();
    this.returnAt = this.now() + this.holdMs;
    return this.returning = (async () => {
      const fault = await this.fault(0, send);
      if (this.at === 0) return;
      if (!fault) { this.use(0, ''); return; }
      this.holdMs = Math.min(this.holdMs * 2, SPARE_HOLD_MAX_MS);
      this.returnAt = this.now() + this.holdMs;
      this.onSpare(fault);
    })().finally(() => { this.returning = null; });
  }

  /** One request of a check: a single quick refusal does not decide. */
  private async twice(url: string, method: string, params: unknown[], send: Send) {
    const began = this.now();
    try { return await send(url, method, params); } catch (error) {
      if (!outage(method, error) || this.now() - began >= SLOW_MS) throw error;
      await this.sleep(PAUSES_MS[0]);
      return send(url, method, params);
    }
  }

  /**
   * Why the provider (0 the main one, 1 the spare) may not work in this place now; null when it may. Its chain, its newest block and the
   * widest log request of the settings decide, on TRON its own requests too. The final and safe blocks are labels providers move at different times, up to a quarter of
   * an hour apart, and a lower one only makes the gateway wait: they must be recent, or not below what this place has answered.
   */
  private async fault(which: number, send: Send): Promise<string | null> {
    const url = this.urls[which], ask = (method: string, params: unknown[]) => this.twice(url, method, params, send);
    const block = async (tag: Head) => {
      const found = await ask('eth_getBlockByNumber', [tag, false]) as { number?: unknown; timestamp?: unknown } | null;
      const number = height(found?.number), seconds = height(found?.timestamp);
      return number === null || seconds === null ? null : { number, age: this.now() - Number(seconds) * SECOND, known: this.heads.get(tag) };
    };
    try {
      if (height(await ask('eth_chainId', [])) !== BigInt(this.network.chainId)) return 'another chain';
      for (let tries = 1; ; tries++) {
        const [latest, ...labels] = await Promise.all([block('latest'), block('finalized'), ...(this.network.creditAt === 'safe' ? [block('safe')] : [])]);
        const finalized = labels[0];
        if (!latest || !finalized || labels.includes(null)) return 'no block height';
        if (latest.age <= NEWEST_AGE_MS && latest.number >= (latest.known ?? 0n)
          && labels.every(label => label!.age <= LABEL_AGE_MS || (label!.known !== undefined && label!.number >= label!.known))) {
          const from = finalized.number - BigInt(this.network.maxBlockRange) + 1n;
          const logs = await ask('eth_getLogs', [{ fromBlock: '0x' + (from > 0n ? from : 0n).toString(16), toBlock: '0x' + finalized.number.toString(16),
            address: this.network.tokens.map(t => t.contract), topics: [TRANSFER_TOPIC, null, [addressTopic(PROBE_RECIPIENT)]] }]).catch(error => {
            // The main provider of settings with too wide a range works with a narrower one, as before it failed.
            if (which === 0 && error instanceof ChainRpcError && error.kind === 'limit') return [];
            throw error;
          });
          if (!Array.isArray(logs)) return 'no transfer search';
          // A node of TRON may serve /jsonrpc and not the requests of its own, without which nothing is swept or paid.
          if (isTronChain(this.network.chainId) && (this.network.sweep || this.network.payout)) await finalSequence(ask, this.network.factory);
          return null;
        }
        if (tries >= CATCH_UP_TRIES) return 'behind the network';
        await this.sleep(SECOND);
      }
    } catch (error) {
      if (!(error instanceof ChainRpcError)) throw error;
      return error.message;
    }
  }

  private down() {
    const now = this.now(), since = this.failingSince;
    if (since === null || now - since < PROVIDER_DOWN_MS) return;
    this.events.alert('provider-down', { role: this.role, minutes: Math.floor((now - since) / MINUTE), spare: this.urls.length > 1 ? 1 : 0 },
      `Chain gateway on ${this.network.id}: no answer from the ${this.role} provider${this.urls.length > 1 ? ' and its spare' : ''} for `
      + `${Math.floor((now - since) / MINUTE)} minutes`);
  }

  /** Checks a spare at rest: one that would not do is found before it is needed. */
  async checkSpare(): Promise<void> {
    if (this.urls.length < 2 || this.at !== 0 || this.now() < this.spareCheckAt) return;
    this.spareCheckAt = this.now() + SPARE_RECHECK_MS;
    let sent = 0, failed = 0;
    const send: Send = async (url, method, params) => {
      sent++;
      try { return await this.exchange(url, method, params); } catch (error) { failed++; throw error; }
    };
    try {
      this.spareFault = await this.fault(1, send);
    } finally { this.events.again(sent, failed); }
    if (!this.spareFault) { this.spareCheckAt = this.now() + SPARE_CHECK_MS; return; }
    this.events.alert('provider-spare-bad', { role: this.role, detail: this.spareFault },
      `Chain gateway on ${this.network.id}: the spare of the ${this.role} provider does not pass its check (${this.spareFault})`);
  }

  status(): ChainProviderSpare {
    return { state: this.urls.length < 2 ? 'none' : this.at !== 0 ? 'works' : this.spareFault ? 'bad' : 'ready', since: this.spareSince, failingSince: this.failingSince };
  }
}

/** Both places of every network, one object for the whole payment service: the scanner, the sweeper and payouts share what is known of a provider. */
export class ChainProviders {
  private places = new Map<string, ProviderPlace>();
  private checking: Promise<unknown> | null = null;
  constructor(private config: Pick<ChainGatewayConfig, 'networks'>, options: ProviderPlaceOptions = {}) {
    for (const network of config.networks) for (const role of ['primary', 'secondary'] as const) this.places.set(network.id + '|' + role, new ProviderPlace(network, role, options));
  }

  place(network: Pick<ChainNetwork, 'id'>, role: ChainProviderRole): ProviderPlace {
    const place = this.places.get(network.id + '|' + role);
    if (!place) throw new Error('Unknown chain gateway network');
    return place;
  }

  listen(events: (network: ChainNetwork, role: ChainProviderRole) => ProviderEvents) {
    for (const network of this.config.networks) for (const role of ['primary', 'secondary'] as const) this.place(network, role).events = events(network, role);
  }

  /** One check at a time, beside the work of the networks: a spare that hangs holds up nothing. */
  checkSpares(): Promise<unknown> {
    return this.checking ??= Promise.all([...this.places.values()].map(place => place.checkSpare())).finally(() => { this.checking = null; });
  }
}
