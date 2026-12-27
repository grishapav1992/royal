import { checksumAddress } from '../../server/chain-gateway/address';
import { addressAnswer } from '../../server/chain-gateway/safe';
import { GAS_PRICE_ORACLE, l1FeeCall, word } from '../../server/chain-gateway/transaction';
import { FALLBACK_HANDLER_SLOT, SAFE_VERSION, SAFE_VIEWS, storageCall, type SafeRelease } from './safe-contracts';
import { pause, READ_RETRY, RpcError, type ProviderPair, type Rpc } from './testnet';

// Reads of both providers of a chain, for the setup of the Safe mode on the test networks (safe-setup.ts) and the launch on Base
// (mainnet-launch.ts): an answer counts only when both give the same.

export type BlockTag = 'latest' | 'finalized';

/** `again`: what the owner does after a failed read, the end of every error text. `tag`: the block every read is made at. `label`: an address as the network writes it. */
export function pairReader(rpc: ProviderPair, again: string, tag: BlockTag = 'latest', label: (address: string) => string = checksumAddress) {
  /** The answer both providers give, read again while they differ or one fails; an error that is no provider's failure passes through. */
  const both = async <T>(read: (provider: Rpc) => Promise<T>, what: string) => {
    let failed = false;
    for (let i = 0; i < READ_RETRY.attempts; i++) {
      if (i) await pause();
      try {
        const [a, b] = await Promise.all([read(rpc.primary), read(rpc.secondary)]);
        if (a === b) return a;
        failed = false;
      } catch (error) {
        if (!(error instanceof RpcError)) throw error;
        failed = true;
      }
    }
    throw new Error((failed ? `Провайдер не ответил: ${what}` : `Провайдеры по-разному отвечают: ${what}`) + '. ' + again);
  };
  // A view that reverts answers '0x', as in the gateway's check; any other refusal stops the setup.
  const call = async (provider: Rpc, to: string, data: string, from?: string) => {
    try { return String(await provider.call<string>('eth_call', [{ ...(from ? { from } : {}), to, data }, tag])).toLowerCase(); }
    catch (error) { if (error instanceof RpcError && error.reverted) return '0x'; throw error; }
  };
  return {
    both, call, label,
    view: (to: string, data: string, what = 'чтение контракта ' + label(to)) => both(p => call(p, to, data), what),
    code: (address: string) => both(async p => String(await p.call<string>('eth_getCode', [address, tag])).toLowerCase(), 'код по адресу ' + label(address)),
    eth: (owner: string) => both(p => p.balance(owner), 'остаток монеты сети ' + label(owner)),
  };
}
export type PairReader = ReturnType<typeof pairReader>;

/**
 * The providers that do not know the state of the network at its finalized block, where the launch and the payment service read: free nodes often keep
 * the latest blocks alone, and on Arbitrum and BNB Chain the finalized one is older than that. Asked before anything is paid for.
 */
export async function withoutFinalState(rpc: ProviderPair, address: string): Promise<('primary' | 'secondary')[]> {
  const knows = async (provider: Rpc) => {
    for (let i = 0; i < READ_RETRY.attempts; i++) {
      if (i) await pause();
      try { await provider.call<string>('eth_getCode', [address, 'finalized']); return true; } catch (error) { if (!(error instanceof RpcError)) throw error; }
    }
    return false;
  };
  const [primary, secondary] = await Promise.all([knows(rpc.primary), knows(rpc.secondary)]);
  return [...(primary ? [] : ['primary' as const]), ...(secondary ? [] : ['secondary' as const])];
}

/**
 * What a transaction just made must show, read (alike at both providers) until `done` accepts it, READ_RETRY.attempts times: a provider
 * still behind the block of the receipt answers the old state. Returns the last answer; the caller tells "not visible yet" from "wrong".
 */
export async function settled<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  let value = await read();
  for (let i = 1; i < READ_RETRY.attempts && !done(value); i++) {
    await pause();
    value = await read();
  }
  return value;
}

/**
 * The L1 data fee an OP Stack chain charges on top of gas for a transaction of `size` unsigned bytes: the larger of both providers'
 * estimates, read again while a provider fails or answers something else than one word; null when none came.
 */
export async function l1DataFee(rpc: ProviderPair, size: number): Promise<bigint | null> {
  for (let i = 0; i < READ_RETRY.attempts; i++) {
    if (i) await pause();
    try {
      const fees = await Promise.all([rpc.primary, rpc.secondary].map(async provider =>
        String(await provider.call<string>('eth_call', [{ to: GAS_PRICE_ORACLE, data: l1FeeCall(size + 8) }, 'latest']))));
      if (fees.every(value => /^0x[0-9a-f]{64}$/i.test(value))) return fees.map(value => BigInt(value)).reduce((a, b) => a > b ? a : b);
    } catch (error) { if (!(error instanceof RpcError)) throw error; }
  }
  return null;
}

/** Whether the proxy at `safe` runs SafeL2 of the pinned release with its CompatibilityFallbackHandler. */
export async function isReleaseSafe(read: Pick<PairReader, 'view'>, release: SafeRelease, safe: string) {
  const singleton = addressAnswer(await read.view(safe, SAFE_VIEWS.masterCopy)), version = await read.view(safe, SAFE_VIEWS.version);
  const handler = addressAnswer(await read.view(safe, storageCall(FALLBACK_HANDLER_SLOT)).then(answer => '0x' + answer.slice(2 + 128)));
  return singleton === release.singleton.address && handler === release.fallbackHandler.address
    && version === '0x' + word(32n) + word(5n) + Buffer.from(SAFE_VERSION).toString('hex').padEnd(64, '0');
}
