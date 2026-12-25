import { checksumAddress } from './address';
import { keccak256 } from './keccak';
import { transferCall, word, type SweepTxFields } from './transaction';
import { SUN, tronAddress, type TronReference } from './tron';

// The casino's own money out of the vault of TRON (contracts/crypto-gateway/RoyalTronVault.sol), and any other order of its owners: what they sign, and
// the call with their signatures, which anybody may send. There is no site of Safe for it, so the wallet of the owner signs in the cabinet itself: typed data that
// names the recipient as TRON writes it and the sum in dollars and cents, so the phone shows what is being signed.
// server-tests/chain-gateway/casino-tron.test.ts and tron-operation.test.ts check the digests against the vault and the typed data a wallet is given.

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const keccakText = (text: string) => hex(keccak256(new TextEncoder().encode(text)));
const keccakHex = (value: string) => hex(keccak256(Uint8Array.from(Buffer.from(value, 'hex'))));
const selector = (signature: string) => '0x' + keccakText(signature).slice(0, 8);

const NAME = 'Royal TRON vault', VERSION = '1';
const DOMAIN = [['name', 'string'], ['version', 'string'], ['verifyingContract', 'address'], ['salt', 'bytes32']];
const WITHDRAWAL = [['recipient', 'string'], ['dollars', 'uint256'], ['cents', 'uint256'], ['number', 'uint256'], ['deadline', 'uint256']];
const ORDER = [['target', 'address'], ['value', 'uint256'], ['data', 'bytes'], ['number', 'uint256'], ['deadline', 'uint256']];
const typeText = (name: string, fields: string[][]) => `${name}(${fields.map(([field, type]) => type + ' ' + field).join(',')})`;

/** The number of the vault's next order of its owners, and how many of them must sign it. */
export const VAULT_ORDERS = selector('orders()'), VAULT_THRESHOLD = selector('threshold()');
/** Withdrawn(number, recipient, amount): the order of this number paid this recipient. */
export const WITHDRAWN_TOPIC = '0x' + keccakText('Withdrawn(uint256,address,uint256)');

/** One withdrawal as its owners sign it. units: of the ledger, whole cents; deadline: in seconds, the vault takes nothing after it. */
export interface VaultWithdrawal { chainId: number; vault: string; recipient: string; units: bigint; number: bigint; deadline: bigint }
const sum = (units: bigint) => {
  if (units <= 0n || units % 10_000n) throw new Error('Invalid vault withdrawal amount');
  return { dollars: units / 1_000_000n, cents: units % 1_000_000n / 10_000n };
};

const fields = (list: string[][]) => list.map(([name, type]) => ({ name, type }));
const domainOf = (w: { chainId: number; vault: string }) => ({ name: NAME, version: VERSION, verifyingContract: checksumAddress(w.vault), salt: '0x' + word(BigInt(w.chainId)) });
const digest = (w: { chainId: number; vault: string }, message: string) => '0x' + keccakHex('1901'
  + keccakHex(keccakText(typeText('EIP712Domain', DOMAIN)) + keccakText(NAME) + keccakText(VERSION) + word(w.vault) + word(BigInt(w.chainId))) + keccakHex(message));

/** What the wallet of an owner is asked to sign (eth_signTypedData_v4). The chain is the salt: a wallet signs it whatever network it shows. */
export function withdrawalTypedData(w: VaultWithdrawal) {
  const { dollars, cents } = sum(w.units);
  return { types: { EIP712Domain: fields(DOMAIN), Withdrawal: fields(WITHDRAWAL) }, primaryType: 'Withdrawal', domain: domainOf(w),
    message: { recipient: tronAddress(w.recipient), dollars: String(dollars), cents: String(cents), number: String(w.number), deadline: String(w.deadline) } };
}
/** The digest of it, as the vault counts it (withdrawalDigest). */
export function withdrawalHash(w: VaultWithdrawal): string {
  const { dollars, cents } = sum(w.units);
  return digest(w, keccakText(typeText('Withdrawal', WITHDRAWAL)) + keccakText(tronAddress(w.recipient)) + word(dollars) + word(cents) + word(w.number) + word(w.deadline));
}
/** withdrawalDigest(recipient, dollars, cents, deadline) of the vault, for its next number. */
export function withdrawalHashCall(w: VaultWithdrawal): string {
  const { dollars, cents } = sum(w.units);
  return selector('withdrawalDigest(address,uint256,uint256,uint256)') + word(w.recipient) + word(dollars) + word(cents) + word(w.deadline);
}

/** Any other order of the owners: the vault calls `target` with `data`, without a value. The scripts of the owner make these, never the server. */
export interface VaultOrder { chainId: number; vault: string; target: string; data: string; number: bigint; deadline: bigint }
export const orderTypedData = (o: VaultOrder) => ({ types: { EIP712Domain: fields(DOMAIN), Order: fields(ORDER) }, primaryType: 'Order', domain: domainOf(o),
  message: { target: checksumAddress(o.target), value: '0', data: o.data, number: String(o.number), deadline: String(o.deadline) } });
export const orderHash = (o: VaultOrder) => digest(o, keccakText(typeText('Order', ORDER)) + word(o.target) + word(0n) + keccakHex(o.data.slice(2)) + word(o.number) + word(o.deadline));
const blob = (data: string) => word(BigInt((data.length - 2) / 2)) + data.slice(2).padEnd(Math.ceil((data.length - 2) / 64) * 64, '0');
/** orderDigest(target, value, data, deadline) of the vault, for its next number. */
export const orderHashCall = (o: VaultOrder) => selector('orderDigest(address,uint256,bytes,uint256)') + word(o.target) + word(0n) + word(128n) + word(o.deadline) + blob(o.data);
/** order(target, value, data, deadline, signatures). */
export function vaultOrderCall(o: VaultOrder, signatures: string): string {
  const data = blob(o.data);
  return selector('order(address,uint256,bytes,uint256,bytes)') + word(o.target) + word(0n) + word(160n) + word(o.deadline) + word(BigInt(160 + data.length / 2)) + data + blob(signatures);
}

/** The signatures of the owners as the vault takes them: `signatures` of ownerSignatures, sorted by owner, exactly as many as it asks for. */
export const vaultSignatures = (signatures: string, threshold: number) => signatures.slice(0, 2 + threshold * 130);
/** withdraw(recipient, dollars, cents, deadline, signatures). */
export function vaultWithdrawCall(w: VaultWithdrawal, signatures: string): string {
  const { dollars, cents } = sum(w.units), data = signatures.replace(/^0x/, '');
  return selector('withdraw(address,uint256,uint256,uint256,bytes)') + word(w.recipient) + word(dollars) + word(cents) + word(w.deadline) + word(160n)
    + word(BigInt(data.length / 2)) + data.padEnd(Math.ceil(data.length / 64) * 64, '0');
}

/** The most energy a withdrawal is expected to take: a transfer to an address that never held the coin, the signatures and the checks around it. */
export const VAULT_WITHDRAW_ENERGY = 180_000n;
const SAMPLE: TronReference = { refBytes: '0000', refHash: '0'.repeat(16), timestamp: 1n, expiration: 2n };
/** A transaction of the size of a withdrawal, never signed: what the fee of the next one is estimated by. */
export const sampleWithdrawal = (chainId: number, vault: string, sender: string, maxFeeWei: bigint): SweepTxFields => ({ type: 41, chainId: BigInt(chainId), nonce: 0n,
  tip: maxFeeWei - maxFeeWei % SUN, maxFee: maxFeeWei - maxFeeWei % SUN, gasLimit: VAULT_WITHDRAW_ENERGY, to: vault, data: transferCall(sender, 1n) + word(0n).repeat(7),
  tron: { owner: sender, ...SAMPLE } });
