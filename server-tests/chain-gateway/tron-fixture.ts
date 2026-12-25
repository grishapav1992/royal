import { keccak_256 } from '@noble/hashes/sha3.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { TronNode } from '../../scripts/crypto-gateway/tron-node';
import { hex, pad, selector, toBytes } from '../../scripts/crypto-gateway/evm-node';
import { createGasSigner } from '../../server/chain-gateway/signer';
import { TRON_NILE_CHAIN_ID, tronAddress } from '../../server/chain-gateway/tron';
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

// EIP-712 of the owners' orders, computed on its own here. The chain id is the salt, so a wallet signs whatever network it shows.
const digestOf = (chainId: number, vault: string, struct: string) => toBytes(keccak(toBytes('1901' + keccak(toBytes(
  keccak('EIP712Domain(string name,string version,address verifyingContract,bytes32 salt)') + keccak('Royal TRON vault') + keccak('1') + pad(vault) + pad(BigInt(chainId)))) + struct)));
export const orderDigest = (chainId: number, vault: string, target: string, data: string, number: bigint, deadline: bigint) => digestOf(chainId, vault, keccak(toBytes(
  keccak('Order(address target,uint256 value,bytes data,uint256 number,uint256 deadline)') + pad(target) + pad(0n) + keccak(toBytes(data)) + pad(number) + pad(deadline))));
export const withdrawalDigest = (chainId: number, vault: string, to: string, dollars: bigint, cents: bigint, number: bigint, deadline: bigint) => digestOf(chainId, vault, keccak(toBytes(
  keccak('Withdrawal(string recipient,uint256 dollars,uint256 cents,uint256 number,uint256 deadline)') + keccak(tronAddress(to)) + pad(dollars) + pad(cents) + pad(number) + pad(deadline))));
export type TypedData = { types: Record<string, { name: string; type: string }[]>; primaryType: string; domain: Record<string, string>; message: Record<string, string> };
/** The digest a wallet signs for eth_signTypedData_v4, from the typed data alone (EIP-712; the types our orders use). */
export function typedHash(data: TypedData): Uint8Array {
  const value = (type: string, v: string) => type === 'string' ? keccak(v) : type === 'bytes' ? keccak(toBytes(v)) : pad(type === 'uint256' ? BigInt(v) : v);
  const struct = (name: string, values: Record<string, string>) => keccak(toBytes(keccak(`${name}(${data.types[name].map(f => f.type + ' ' + f.name).join(',')})`)
    + data.types[name].map(f => value(f.type, values[f.name])).join('')));
  return toBytes(keccak(toBytes('1901' + struct('EIP712Domain', data.domain) + struct(data.primaryType, data.message))));
}
/** The signatures of the first `count` owners over a digest, as the vault takes them and as a wallet gives them (v is 27 or 28). */
export const ownerSign = (digest: Uint8Array, count = 1) => OWNERS.slice(0, count).map(({ key }) => {
  const s = secp256k1.sign(digest, key, { prehash: false, format: 'recovered' });
  return hex(s.slice(1)) + (27 + s[0]).toString(16);
}).join('');
const blob = (data: string) => { const d = data.replace(/^0x/, ''); return pad(BigInt(d.length / 2)) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'); };
/** An order of the owners as a call anybody may send: `data` to `target` from the vault, by its next number. */
export async function ownerOrder(node: TronNode, vault: string, target: string, data: string, deadline: bigint, count = 1) {
  const number = BigInt((await node.simulate(target, vault, selector('orders()'))).value), first = blob(data);
  return { to: vault, data: selector('order(address,uint256,bytes,uint256,bytes)') + pad(target) + pad(0n) + pad(5n * 32n) + pad(deadline) + pad(BigInt(5 * 32 + first.length / 2)) + first
    + blob(ownerSign(orderDigest(node.chainId, vault, target, data, number, deadline), count)) };
}

/** The answers of a node whose final block carries a time `ahead()` seconds from the true one. */
export const wrongTime = (fetcher: typeof fetch, ahead: () => number): typeof fetch => async (url, init) => {
  const answer = await fetcher(url, init), asked = JSON.parse(String(init!.body)) as { method?: string; params?: unknown[] };
  if (!ahead() || asked.method !== 'eth_getBlockByNumber' || asked.params?.[0] !== 'finalized') return answer;
  const body = await answer.json() as { result: { timestamp: string } };
  body.result.timestamp = '0x' + (BigInt(body.result.timestamp) + BigInt(ahead())).toString(16);
  return Response.json(body);
};
