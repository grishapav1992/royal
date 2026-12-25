import { checksumAddress, normalizeAddress } from '../chain-gateway/address';
import { MAINNET_TOKENS, networkOfChain, ZERO_ADDRESS } from '../chain-gateway/config';
import { rlpDecode, type RlpDecoded } from '../chain-gateway/rlp';
import { MODULE_SELECTORS, SAFE_PAUSE_CALL, SAFE_PAUSE_GAS, SAFE_PAY_WINDOW_SECONDS, SAFE_PROBE_CALL } from '../chain-gateway/safe';
import { CANCEL_GAS, payoutGasCap, unsignedTransaction, type SweepTxFields } from '../chain-gateway/transaction';

// What the own signing server signs. It does not trust the payment service: whoever took that service over, or stole the shared secret, gets
// signatures of these shapes only, and the Safe module holds its own limits, the pause and the payer on chain on top. Signed are, on the
// chain ids and for the modules of its own settings file, EIP-1559 transactions without value and access list within a price ceiling:
//   pay     the module's pay(id, player, recipient, amount, deadline), the deadline at most a day and ten minutes ahead
//   pause   the module's pause(), exactly its four bytes
//   cancel  a transfer of nothing to itself, which takes the nonce of a stuck payout (also the probe of the daily check)
// Anything else is refused with a fixed reason. Amounts are not judged here: the module's limits do that, and they cannot be bypassed. How much
// coin all of it together may burn in a day is ledger.ts.

export type SigningShape = 'pay' | 'pause' | 'cancel' | 'probe';
/** Why a transaction is refused (answer 403); a malformed one is refused as 'malformed' (400). */
export type SigningRefusal = 'chain' | 'recipient' | 'call' | 'arguments' | 'deadline' | 'gas' | 'price';
/** dailyFeeWei, dailyTransactions: what may be signed on the chain id in 24 hours (ledger.ts), as the highest fees and as the number of transactions. */
export interface SigningNetwork { chainId: number; modules: readonly string[]; maxFeeWei: bigint; dailyFeeWei: bigint; dailyTransactions: number }

/** How far the deadline of a pay call may lie ahead of this server's clock beyond the gateway's own window: room for clocks that differ. */
const CLOCK_ROOM_SECONDS = 600n;
const WORD = 64;
/** The gas one payout may use: Arbitrum needs its higher ceiling, every other chain the ordinary one. */
const payoutGas = (chainId: number) => payoutGasCap({ id: networkOfChain(chainId) ?? '' });

/**
 * The settings file of the signing server: { "networks": [{ "chainId": 84532, "modules": ["0x..."], "maxFeeGwei": "1", "dailyFees": "0.005",
 * "dailyTransactions": 100 }] }, nothing else. Test chain ids and the production networks of the gateway (MAINNET_TOKENS), where players are paid from the Safe module only. maxFeeGwei is at
 * least payout.maxFeeGwei of the gateway settings, or dear transfers are refused. dailyFees is in the coin of the network and covers one
 * payout at the highest price at least.
 */
export function signingNetworks(raw: unknown): Map<number, SigningNetwork> {
  const file = raw as { networks?: unknown } | null;
  if (!file || typeof file !== 'object' || Array.isArray(file) || Object.keys(file).join(',') !== 'networks' || !Array.isArray(file.networks)
    || !file.networks.length) throw new Error('Invalid signing settings: expected exactly { "networks": [...] }');
  const networks = new Map<number, SigningNetwork>();
  for (const entry of file.networks as unknown[]) {
    const n = entry as { chainId?: unknown; modules?: unknown; maxFeeGwei?: unknown; dailyFees?: unknown; dailyTransactions?: unknown } | null;
    if (!n || typeof n !== 'object' || Array.isArray(n) || Object.keys(n).sort().join(',') !== 'chainId,dailyFees,dailyTransactions,maxFeeGwei,modules') {
      throw new Error('Invalid signing network: expected exactly chainId, modules, maxFeeGwei, dailyFees and dailyTransactions');
    }
    if (typeof n.chainId !== 'number' || networkOfChain(n.chainId) === undefined) {
      throw new Error('Invalid signing network chainId: ' + Object.entries(MAINNET_TOKENS).map(([id, coin]) => `${id} (${coin.chainId})`).join(', ') + ' and test chain ids only');
    }
    if (networks.has(n.chainId)) throw new Error('Duplicate signing network ' + n.chainId);
    if (!Array.isArray(n.modules) || !n.modules.length) throw new Error('Invalid signing network modules');
    const modules = n.modules.map(value => {
      const lower = typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value) ? normalizeAddress(value) : ZERO_ADDRESS;
      if (lower === ZERO_ADDRESS || (value !== lower && value !== checksumAddress(lower))) throw new Error('Invalid signing network modules');
      return lower;
    });
    if (new Set(modules).size !== modules.length) throw new Error('Invalid signing network modules');
    const amount = (name: 'maxFeeGwei' | 'dailyFees', decimals: number) => {
      const [, whole, fraction = ''] = typeof n[name] === 'string' ? /^(0|[1-9]\d{0,3})(?:\.(\d+))?$/.exec(n[name]) ?? [] : [];
      const wei = whole === undefined || fraction.length > decimals ? 0n : BigInt(whole + fraction.padEnd(decimals, '0'));
      if (wei <= 0n) throw new Error('Invalid signing network ' + name);
      return wei;
    };
    const maxFeeWei = amount('maxFeeGwei', 9), dailyFeeWei = amount('dailyFees', 18), dailyTransactions = n.dailyTransactions;
    if (dailyFeeWei < payoutGas(n.chainId) * maxFeeWei) throw new Error('Invalid signing network dailyFees: less than one payout at maxFeeGwei may cost');
    if (typeof dailyTransactions !== 'number' || !Number.isInteger(dailyTransactions) || dailyTransactions < 1 || dailyTransactions > 10_000) {
      throw new Error('Invalid signing network dailyTransactions');
    }
    networks.set(n.chainId, { chainId: n.chainId, modules, maxFeeWei, dailyFeeWei, dailyTransactions });
  }
  return networks;
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

/**
 * The fields of an unsigned EIP-1559 transaction given as 0x hex, or null for anything that is not exactly the bytes this gateway writes:
 * type 2, nine items, canonical integers, a 20-byte recipient, value zero, an empty access list, and our own encoding of the fields read
 * equal to the input.
 */
export function readUnsigned(value: unknown): SweepTxFields | null {
  if (typeof value !== 'string' || !/^0x02([0-9a-f]{2})+$/.test(value)) return null;
  const bytes = Uint8Array.from(Buffer.from(value.slice(2), 'hex'));
  let items: RlpDecoded;
  try { items = rlpDecode(bytes.subarray(1)); } catch { return null; }
  if (!Array.isArray(items) || items.length !== 9) return null;
  const list = items.pop()!, parts = items as Uint8Array[];
  if (!Array.isArray(list) || list.length || !parts.every(item => item instanceof Uint8Array)) return null;
  const [chainId, nonce, tip, maxFee, gasLimit, to, amount, data] = parts;
  if ([chainId, nonce, tip, maxFee, gasLimit].some(item => item.length > 32) || to.length !== 20 || amount.length) return null;
  const integer = (item: Uint8Array) => item.length ? BigInt('0x' + hex(item)) : 0n;
  const fields: SweepTxFields = { type: 2, chainId: integer(chainId), nonce: integer(nonce), tip: integer(tip), maxFee: integer(maxFee),
    gasLimit: integer(gasLimit), to: '0x' + hex(to), data: '0x' + hex(data) };
  return hex(unsignedTransaction(fields)) === value.slice(2) ? fields : null;
}

/** The shape of a transaction this server signs for `own` at `now` (ms), or why it is refused. */
export function signingShape(networks: ReadonlyMap<number, SigningNetwork>, own: string, f: SweepTxFields, now: number):
  { shape: SigningShape } | { refusal: SigningRefusal } {
  const network = f.chainId <= BigInt(Number.MAX_SAFE_INTEGER) ? networks.get(Number(f.chainId)) : undefined;
  if (!network) return { refusal: 'chain' };
  if (f.maxFee > network.maxFeeWei || f.tip > f.maxFee) return { refusal: 'price' };
  if (f.to === own) {
    if (f.data !== '0x') return { refusal: 'call' };
    return f.gasLimit > CANCEL_GAS ? { refusal: 'gas' } : { shape: 'cancel' };
  }
  if (!network.modules.includes(f.to)) return { refusal: 'recipient' };
  if (f.data === SAFE_PAUSE_CALL) return f.gasLimit > SAFE_PAUSE_GAS ? { refusal: 'gas' } : { shape: 'pause' };
  if (!f.data.startsWith(MODULE_SELECTORS.pay) || f.data.length !== SAFE_PROBE_CALL.length) return { refusal: 'call' };
  if (f.gasLimit > payoutGas(network.chainId)) return { refusal: 'gas' };
  if (f.data === SAFE_PROBE_CALL) return { shape: 'probe' };
  const word = (index: number) => f.data.slice(10 + index * WORD, 10 + (index + 1) * WORD), zero = '0'.repeat(WORD);
  const [id, player, recipient, amount, deadline] = [0, 1, 2, 3, 4].map(word);
  if (id === zero || player === zero || recipient === zero || !/^0{24}/.test(recipient) || amount === zero || !/^0{32}/.test(amount)
    || !/^0{48}/.test(deadline)) return { refusal: 'arguments' };
  return BigInt('0x' + deadline) > BigInt(Math.floor(now / 1000)) + SAFE_PAY_WINDOW_SECONDS + CLOCK_ROOM_SECONDS ? { refusal: 'deadline' } : { shape: 'pay' };
}
