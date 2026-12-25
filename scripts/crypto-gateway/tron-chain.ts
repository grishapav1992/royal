import { MAINNET_TOKENS } from '../../server/chain-gateway/config';
import { ChainRpcError } from '../../server/chain-gateway/rpc';
import type { GasSigner } from '../../server/chain-gateway/signer';
import { SUN, tronAddress, tronDigest, tronSigned, TRON_CHAIN_ID, TRON_NILE_CHAIN_ID, TRON_TX_MS, type TronReference } from '../../server/chain-gateway/tron';
import { tronRequest } from '../../server/chain-gateway/tron-rpc';
import { providerUrls } from './mainnet-launch';
import { pairReader, type BlockTag } from './pair-reader';
import { AGAIN as REPEAT } from './safe-transaction';
import { formatCoins, READ_RETRY, Rpc, RpcError } from './testnet';
import { signCreation } from './tron-create';

// The nodes of TRON for the owner's own commands: the launch (tron-launch.ts) and the orders after it (tron-operation.ts). Every answer is asked of
// two services, as on the other networks, but only over the HTTP interface every node of TRON has (/wallet for the newest block, /walletsolidity for
// the final one): many of them, on the test network too, have no /jsonrpc. A transaction there has no nonce. It ends ten minutes after it is
// signed, so what was sent and got no answer is waited for until then and never sent a second time before.

/** What the owner does after a failed read. A pause must not wait for a node that stays silent. */
export const AGAIN = REPEAT + ' Если узел молчит долго, задай другой: CHAIN_GATEWAY_RPC_TRON_PRIMARY или CHAIN_GATEWAY_RPC_TRON_SECONDARY, в Nile TRON_NILE вместо TRON.';

export interface TronNetwork { id: 'tron' | 'tron-nile'; title: string; chainId: number; prefix: string; test: boolean; coin: 'TRX';
  token: { symbol: string; contract: string; decimals: number }; providers: readonly [string, string] }
const { symbol, contract, decimals } = MAINNET_TOKENS.tron;
export const TRON: TronNetwork = { id: 'tron', title: 'TRON', chainId: TRON_CHAIN_ID, prefix: 'tron', test: false, coin: 'TRX', token: { symbol, contract, decimals },
  providers: ['https://tron-rpc.publicnode.com', 'https://api.trongrid.io'] };
/** Nile, the test network, with the worthless USDT the network itself keeps there (TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf). */
export const NILE: TronNetwork = { id: 'tron-nile', title: 'TRON Nile (репетиция, тестовые деньги)', chainId: TRON_NILE_CHAIN_ID, prefix: 'tron-rehearsal', test: true, coin: 'TRX',
  token: { symbol: 'USDT', contract: '0xeca9bc828a3005b9a3b909f2cc5c2a54794de05f', decimals: 6 }, providers: ['https://nile.trongrid.io', 'https://api.nileex.io'] };

/** The dearest energy anything is sent at, in sun: about twice the price of 25.12.2026 (100). */
export const MAX_ENERGY_SUN = 210n;
/** The energy a transaction may use above what its simulation took: the state may change before it is in a block. Unused energy costs nothing. */
const SPARE = (energy: bigint) => energy * 13n / 10n;
/** What the signature adds to the raw data of a transaction, with the 64 bytes the network counts for its result. */
const SIGNATURE_BYTES = 135n;
export const trx = (sun: bigint) => formatCoins(sun, 6) + ' TRX';

type Row = Record<string, unknown>;
const bare = (address: string) => '41' + address.replace(/^0x/, '').toLowerCase();
const quantity = (n: bigint) => '0x' + n.toString(16);
const words = (value: unknown) => typeof value === 'string' && /^([0-9a-f]{2})*$/i.test(value) ? Buffer.from(value, 'hex').toString('utf8') : '';
const count = (value: unknown, what: string) => {
  if (value === undefined) return 0n;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new RpcError('Invalid ' + what);
  return BigInt(value);
};
/** How a transaction ended: in which block, whether it did its work, and what it cost in sun. */
export interface TronOutcome { block: bigint; ok: boolean; reason: string; fee: bigint; contract: string | null }
export interface TronRun { ok: boolean; value: string; energy: bigint }

/** One node of TRON as the reads of pair-reader.ts want a provider: the few eth_ methods they use, answered from the node's own interface. */
export class TronRpc extends Rpc {
  readonly #node: string;
  constructor(url: string, role: string) { super(url, role); this.#node = url; }
  /** One request; the error names the role of the node, never its address, which may carry a key. */
  async ask(path: string, body: Row = {}): Promise<Row> {
    try { return await tronRequest(this.#node, path, [body], { timeoutMs: 20_000 }) as Row; } catch (error) {
      if (!(error instanceof ChainRpcError)) throw error;
      throw new RpcError(`${path}: ${this.role} provider did not answer`);
    }
  }
  override async call<T>(method: string, params: unknown[] = []): Promise<T> {
    const [first, tag] = params as [Row & string, BlockTag];
    const answer = async (): Promise<string> => {
      switch (method) {
        case 'eth_chainId': {
          // The number of a TRON network is the end of the hash of its first block.
          const { blockID } = await this.ask('wallet/getblockbynum', { num: 0 });
          if (typeof blockID !== 'string' || !/^0{16}[0-9a-f]{48}$/.test(blockID)) throw new RpcError('Invalid first block');
          return quantity(BigInt('0x' + blockID.slice(-8)));
        }
        // Only the newest code: a contract whose creation is final keeps the code it was created with.
        case 'eth_getCode': {
          const { runtimecode } = await this.ask('wallet/getcontractinfo', { value: bare(first) });
          if (runtimecode !== undefined && (typeof runtimecode !== 'string' || !/^([0-9a-f]{2})*$/.test(runtimecode))) throw new RpcError('Invalid code');
          return '0x' + (runtimecode ?? '');
        }
        case 'eth_getBalance': return quantity(count((await this.ask('wallet/getaccount', { address: bare(first) })).balance, 'balance') * SUN);
        case 'eth_call': {
          const run = await this.run(String(first.from ?? '0x' + '1'.repeat(40)), String(first.to), String(first.data), tag === 'finalized');
          if (!run.ok) throw new RpcError('eth_call: the call reverted', 3, true);
          return run.value;
        }
        default: throw new RpcError(method + ' is not read on TRON');
      }
    };
    return await answer() as T;
  }
  /** What a call would do now (null `to`: the creation of a contract), free of charge and without a trace. */
  async run(from: string, to: string | null, data: string, final = false): Promise<TronRun> {
    const answer = await this.ask(`wallet${final ? 'solidity' : ''}/triggerconstantcontract`, { owner_address: bare(from), ...(to ? { contract_address: bare(to) } : {}),
      data: data.replace(/^0x/, ''), call_value: 0 });
    const { result, message, code } = (answer.result ?? {}) as Row, said = words(message), energy = count(answer.energy_used, 'energy');
    if (result === true) {
      const [value] = (answer.constant_result ?? []) as unknown[];
      if (said) return { ok: false, value: '0x', energy };
      if (typeof value !== 'string' || !/^([0-9a-f]{2})*$/.test(value)) throw new RpcError('Invalid result of a call');
      return { ok: true, value: '0x' + value, energy };
    }
    // Nothing stands there: the empty answer of the other networks.
    if (code === 'CONTRACT_VALIDATE_ERROR' && /contract is not exist/i.test(said)) return { ok: true, value: '0x', energy };
    throw new RpcError('triggerconstantcontract: the provider refused the request');
  }
  async block(final: boolean) {
    const { blockID, block_header: header } = await this.ask(`wallet${final ? 'solidity' : ''}/getnowblock`);
    const time = ((header as Row | undefined)?.raw_data as Row | undefined)?.timestamp;
    if (typeof blockID !== 'string' || !/^[0-9a-f]{64}$/.test(blockID) || typeof time !== 'number' || !Number.isSafeInteger(time) || time <= 0) throw new RpcError('Invalid block');
    return { hash: blockID, time: BigInt(time) };
  }
  /** What became of a transaction, in the newest or in the final block; null while it is in none. */
  async outcome(id: string, final: boolean): Promise<TronOutcome | null> {
    const info = await this.ask(`wallet${final ? 'solidity' : ''}/gettransactioninfobyid`, { value: id.replace(/^0x/, '') });
    if (info.id === undefined) return null;
    const receipt = (info.receipt ?? {}) as Row;
    if (info.id !== id.replace(/^0x/, '') || typeof info.blockNumber !== 'number') throw new RpcError('Invalid transaction info');
    return { block: BigInt(info.blockNumber), ok: info.result === undefined && receipt.result === 'SUCCESS', reason: typeof receipt.result === 'string' ? receipt.result.slice(0, 40) : 'FAILED',
      fee: count(info.fee, 'fee'), contract: typeof info.contract_address === 'string' && /^41[0-9a-f]{40}$/.test(info.contract_address) ? '0x' + info.contract_address.slice(2) : null };
  }
  /** The price of energy and of a byte of a transaction, in sun. */
  async prices() {
    const { chainParameter } = await this.ask('wallet/getchainparameters');
    const value = (key: string) => count((Array.isArray(chainParameter) ? chainParameter as Row[] : []).find(p => p?.key === key)?.value, key);
    const energy = value('getEnergyFee'), byte = value('getTransactionFee');
    if (energy <= 0n || byte <= 0n) throw new RpcError('Invalid prices');
    return { energy, byte };
  }
}
export type TronPair = { primary: TronRpc; secondary: TronRpc };
export const tronProviders = (network: TronNetwork, env?: NodeJS.ProcessEnv): TronPair => {
  const [primary, secondary] = providerUrls(network, env);
  return { primary: new TronRpc(primary, 'primary'), secondary: new TronRpc(secondary, 'secondary') };
};
export const tronReader = (rpc: TronPair, tag: BlockTag = 'latest') => pairReader(rpc, AGAIN, tag, tronAddress);
export type TronReader = ReturnType<typeof tronReader>;
const asTron = (rpc: Rpc) => rpc as TronRpc;

/** What both nodes say a call would do; the dearer of their two estimates. */
export async function dryRun(read: TronReader, from: string, to: string, data: string, what: string): Promise<TronRun> {
  let energy = 0n;
  const answer = await read.both(async p => {
    const run = await asTron(p).run(from, to, data);
    if (run.energy > energy) energy = run.energy;
    return JSON.stringify([run.ok, run.value]);
  }, what);
  const [ok, value] = JSON.parse(answer) as [boolean, string];
  return { ok, value, energy };
}
/** Whether both nodes would create the contract, the code each of them would leave there, and the dearer estimate. The code may name its own address, which differs. */
export async function dryCreate(read: TronReader, from: string, code: string, what: string) {
  const codes: string[] = [];
  let energy = 0n;
  const ok = await read.both(async p => {
    const run = await asTron(p).run(from, null, code);
    if (run.energy > energy) energy = run.energy;
    if (run.ok) codes.push(run.value);
    return run.ok && run.value !== '0x';
  }, what);
  return { ok, codes, energy };
}
/** The time of the network in seconds: the earlier of the newest blocks of both nodes. */
export async function tronTime(rpc: TronPair) {
  for (let i = 0; i < READ_RETRY.attempts; i++) {
    if (i) await wait(READ_RETRY.waitMs);
    try {
      const [a, b] = await Promise.all([rpc.primary.block(false), rpc.secondary.block(false)]);
      return (a.time < b.time ? a.time : b.time) / 1000n;
    } catch (error) { if (!(error instanceof RpcError)) throw error; }
  }
  throw new Error('Время сети не читается. ' + AGAIN);
}

export interface TronFee { feeLimit: bigint; most: bigint; energy: bigint }
/** What a transaction of `size` raw bytes costs at most; refused while energy is dearer than `ceiling` sun. An order has none: its cost is told before it is signed, and a pause cannot wait for a price. */
export async function tronFee(read: TronReader, energy: bigint, size: number, ceiling?: bigint): Promise<TronFee> {
  const [price, byte] = (await read.both(async p => Object.values(await asTron(p).prices()).join(), 'цены сети')).split(',').map(BigInt);
  if (ceiling && price > ceiling) throw new Error(`Энергия в TRON подорожала: ${price} sun, предел скрипта ${ceiling}. Ничего не подписано.`);
  const feeLimit = SPARE(energy) * price;
  return { feeLimit, most: feeLimit + (BigInt(size) + SIGNATURE_BYTES) * byte, energy };
}
/** The coin of an address, in sun. */
export const sunOf = async (read: TronReader, address: string) => await read.eth(address) / SUN;

/** A signed transaction: what nodes take, its id, and the time (ms) after which no block takes it. */
export interface TronSent { id: string; signed: string; end: string }
/** The most the final blocks of the two nodes may be apart, in milliseconds. */
const APART_MS = 300_000n;
/** The final block a transaction names, and the time it is signed at. The earlier one of the two nodes: a time ahead of the network's would keep the transaction from ending. */
const reference = async (rpc: TronPair): Promise<TronReference> => {
  let apart = false;
  for (let i = 0; i < READ_RETRY.attempts; i++) {
    if (i) await wait(READ_RETRY.waitMs);
    try {
      const [first, last] = (await Promise.all([rpc.primary.block(true), rpc.secondary.block(true)])).sort((a, b) => a.time < b.time ? -1 : 1), { hash, time } = first;
      apart = last.time - time > APART_MS;
      if (apart) continue;
      // The first eight bytes of a block hash are its number, so the hash holds both parts of a reference.
      return { refBytes: hash.slice(12, 16), refHash: hash.slice(16, 32), timestamp: time, expiration: time + TRON_TX_MS };
    } catch (error) { if (!(error instanceof RpcError)) throw error; }
  }
  throw new Error((apart ? 'Один из узлов отстал: окончательные блоки разошлись больше чем на пять минут' : 'Провайдер не ответил: последний окончательный блок') + '. Ничего не отправлено. ' + AGAIN);
};
export async function signCall(rpc: TronPair, signer: GasSigner, to: string, data: string, feeLimit: bigint): Promise<TronSent> {
  const call = { owner: signer.address, to, data, feeLimit, ...await reference(rpc) }, digest = tronDigest(call);
  return { id: '0x' + Buffer.from(digest).toString('hex'), signed: tronSigned(call, signer.sign(digest)), end: String(call.expiration) };
}
export async function signContract(rpc: TronPair, signer: GasSigner, code: string, name: string, feeLimit: bigint): Promise<TronSent & { address: string }> {
  const creation = { owner: signer.address, code, name, feeLimit, ...await reference(rpc) }, made = signCreation(creation, digest => signer.sign(digest));
  return { id: made.id, signed: made.signed, address: made.address, end: String(creation.expiration) };
}

const REFUSED: Record<string, string> = { BANDWITH_ERROR: 'на ключе не хватает TRX', CONTRACT_VALIDATE_ERROR: 'на ключе не хватает TRX или сеть не приняла условия',
  TRANSACTION_EXPIRATION_ERROR: 'вышел её срок', TAPOS_ERROR: 'узел не знает блок, на который она ссылается', SIGERROR: 'узел не принял подпись' };
const PASSING = ['SERVER_BUSY', 'NO_CONNECTION', 'NOT_ENOUGH_EFFECTIVE_CONNECTION', 'BLOCK_UNSOLIDIFIED', 'OTHER_ERROR'];
/** Hands the transaction to both nodes: one that takes it and keeps it to itself must not cost ten minutes. False: neither took it, and neither refused it. */
export async function broadcast(rpc: TronPair, sent: TronSent): Promise<boolean> {
  let refusal = '', taken = false;
  for (const node of [rpc.primary, rpc.secondary]) {
    try {
      const { result, code, txid } = await node.ask('wallet/broadcasthex', { transaction: sent.signed.slice(2) });
      if (result === true && txid === sent.id.slice(2) || code === 'DUP_TRANSACTION_ERROR') taken = true;
      else if (typeof code === 'string' && !PASSING.includes(code)) refusal ||= /^[A-Z_]{1,40}$/.test(code) ? code : 'UNKNOWN';
    } catch (error) { if (!(error instanceof RpcError)) throw error; }
  }
  if (!taken && refusal) throw new TronRefused(refusal, REFUSED[refusal] ?? 'сеть ответила ' + refusal);
  return taken;
}
export class TronRefused extends Error { constructor(readonly code: string, message: string) { super(message); } }

/** The waits for blocks, in milliseconds (tests shorten them): between two looks, and the longest one, the life of a transaction and a little more. */
export const TRON_WAIT = { lookMs: 3_000, longestMs: Number(TRON_TX_MS) + 180_000 };
export const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/**
 * Waits for a transaction to be in a block (`final`: in a final one, about a minute later), with the same end at both nodes: one of them alone is not
 * believed. 'gone': it is in none, and the final block of both is past its end, so it never will be. 'late': the nodes did not say, or did not agree, in time.
 */
export async function follow(rpc: TronPair, sent: Pick<TronSent, 'id' | 'end'>, final: boolean, once = false): Promise<TronOutcome | 'gone' | 'late' | 'waiting'> {
  const end = BigInt(sent.end), stop = Date.now() + TRON_WAIT.longestMs, nodes = [rpc.primary, rpc.secondary], same = (o: TronOutcome) => [o.block, o.ok, o.contract].join();
  for (;;) {
    try {
      const found = await Promise.all(nodes.map(node => node.outcome(sent.id, final)));
      if (found[0] && found[1] && same(found[0]) === same(found[1])) return found[0];
      if (!found[0] && !found[1]) {
        // The transaction is looked for again after the heads: a block may come in between.
        const heads = await Promise.all(nodes.map(node => node.block(true)));
        if (heads.every(head => head.time >= end + 60_000n) && (await Promise.all(nodes.map(node => node.outcome(sent.id, true)))).every(o => o === null)) return 'gone';
      }
    } catch (error) { if (!(error instanceof RpcError)) throw error; }
    if (once) return 'waiting';
    if (Date.now() > stop) return 'late';
    await wait(TRON_WAIT.lookMs);
  }
}
