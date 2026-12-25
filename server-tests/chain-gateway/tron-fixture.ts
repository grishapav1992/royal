import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { TronNode } from '../../scripts/crypto-gateway/tron-node';
import { hex, pad, selector, toBytes } from '../../scripts/crypto-gateway/evm-node';
import { createGasSigner } from '../../server/chain-gateway/signer';
import { TRON_NILE_CHAIN_ID } from '../../server/chain-gateway/tron';
import { ARTIFACTS, COMPILED } from './evm-node';

// The casino's contracts of TRON on the local node of that network (scripts/crypto-gateway/tron-node.ts), for the end-to-end tests.
// Not a test file itself: the test glob takes *.test.ts only.

const keccak = (data: string | Uint8Array) => hex(keccak_256(typeof data === 'string' ? new TextEncoder().encode(data) : data));
/** A key made from a word, and its address. */
export function wallet(name: string) {
  const key = toBytes(keccak('royal tron test ' + name)), address = '0x' + keccak(secp256k1.getPublicKey(key, false).slice(1)).slice(24);
  return { key, address, signer: createGasSigner(key, address) };
}
export const GAS = wallet('gas'), PAYER = wallet('payer'), SENDER = wallet('sender');
/** The owners of the vault, in the order the contract wants them. */
export const OWNERS = [wallet('owner one'), wallet('owner two'), wallet('owner three')].sort((a, b) => a.address < b.address ? -1 : 1);
export const USD = 1_000_000n, TRX = 1_000_000n;
export const VAULT_DELAY = 86_400;
export interface VaultLimits { minimum: bigint; maximum: bigint; playerDay: bigint; casinoDay: bigint; reserve: bigint; withdrawals: number; singleBps: number; playerBps: number; casinoBps: number }
export const VAULT_LIMITS: VaultLimits = { minimum: USD, maximum: 500n * USD, playerDay: 1000n * USD, casinoDay: 2000n * USD, reserve: 100n * USD, withdrawals: 3,
  singleBps: 5000, playerBps: 6000, casinoBps: 9000 };
const limitWords = (l: VaultLimits) => Object.values(l).map(v => pad(BigInt(v))).join('');
export const vaultArguments = (token: string, o: { payer: string; limits: VaultLimits; delay: number; owners: string[]; threshold: number }) =>
  pad(token) + pad(o.payer) + pad(BigInt(o.delay)) + limitWords(o.limits) + pad(14n * 32n) + pad(BigInt(o.threshold)) + pad(BigInt(o.owners.length)) + o.owners.map(pad).join('');

/** A node of Nile with the coin, the vault and the factory; `funded` holds sun. Its clock starts at `start` (milliseconds). */
export async function tronChain(o: { start: number; chainId?: number; funded?: [string, bigint][]; limits?: Partial<VaultLimits>; payer?: string; sweeper?: string;
  owners?: string[]; threshold?: number; delay?: number }) {
  const funded = o.funded ?? [[GAS.address, 5_000n * TRX], [PAYER.address, 5_000n * TRX], [SENDER.address, 5_000n * TRX]];
  const node = await TronNode.blank(o.chainId ?? TRON_NILE_CHAIN_ID, { funded });
  node.times.set(node.head, Math.floor(o.start / 1000));
  const usdt = await node.deploy(COMPILED.TestTronToken.bytecode);
  const owners = o.owners ?? OWNERS.map(w => w.address);
  const vault = await node.deploy(ARTIFACTS.contracts.RoyalTronVault.bytecode + vaultArguments(usdt, { payer: o.payer ?? PAYER.address,
    limits: { ...VAULT_LIMITS, ...o.limits }, delay: o.delay ?? VAULT_DELAY, owners, threshold: o.threshold ?? 1 }));
  const factory = await node.deploy(ARTIFACTS.contracts.RoyalTronDepositFactory.bytecode + pad(vault) + pad(o.sweeper ?? GAS.address));
  node.factory = factory; node.usdt = usdt; node.counters = [factory, vault];
  return { node, usdt, vault, factory };
}
export const mintCall = (token: string, to: string, units: bigint) => ({ to: token, data: selector('mint(address,uint256)') + pad(to) + pad(units) });
export const payCall = (number: bigint, id: string, player: string, to: string, units: bigint, deadline: bigint) =>
  selector('pay(uint64,bytes32,bytes32,address,uint128,uint64)') + pad(number) + pad(id) + pad(player) + pad(to) + pad(units) + pad(deadline);
