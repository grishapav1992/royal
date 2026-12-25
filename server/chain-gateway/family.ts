import { checksumAddress, depositAddressForSalt, forwarderImplementation, normalizeAddress, versionSalt } from './address';
import type { ChainNetwork } from './config';
import { factoryBuild, forwarderMatches } from './transaction';
import { SUN, isTronChain, readTronAddress, tronAddress } from './tron';
import { tronDepositAddressForSalt, tronFactoryMatches, tronForwarderLogic, tronForwarderMatches } from './tron-code';

// The networks of the gateway are of two families: the EVM ones and TRON. Deposits, sweeps, payouts and the owner's withdrawals ask here how an
// address of a network is written and derived and whether its contracts are ours; the rest of what differs is in the transaction (transaction.ts,
// type 41) and in the client (tron-rpc.ts). Inside the gateway and in the database every address is 0x and 40 lower-case hex digits.

type Chain = Pick<ChainNetwork, 'chainId'>;
export const isTron = (network: Chain) => isTronChain(network.chainId);
/** The same by the id of a network, for rows of a network that is no longer in the settings; config.ts ties both ids to their chains. */
export const isTronId = (id: string) => id === 'tron' || id === 'tron-nile';

/** Whose count nonce() reads: the key's own on the EVM networks, on TRON that of the contract the key works for (the factory or the vault). */
export const counterOn = (network: Chain, key: string, contract: string) => isTron(network) ? contract : key;

/** An address as the wallets of its network write it: T... on TRON, the mixed-case form elsewhere. */
export const showAddress = (networkId: string, address: string) => isTronId(networkId) ? tronAddress(address) : checksumAddress(address);

/**
 * A report for the owner with the addresses of its TRON networks written as T...: every address inside an entry that names such a network, by
 * its id or its field network. An address of a hash's length or inside a sentence stays as it is.
 */
export function withShownAddresses<T>(value: T, inside = ''): T {
  if (typeof value === 'string') return (inside && /^0x[0-9a-fA-F]{40}$/.test(value) ? tronAddress(value.toLowerCase()) : value) as T;
  if (Array.isArray(value)) return value.map(item => withShownAddresses(item, inside)) as T;
  if (!value || typeof value !== 'object') return value;
  const entry = value as Record<string, unknown>, named = [entry.network, entry.id].find(id => typeof id === 'string' && isTronId(id)) as string | undefined;
  // An entry of another network inside keeps its own form.
  const at = named ?? (typeof entry.network === 'string' ? '' : inside);
  return Object.fromEntries(Object.entries(entry).map(([key, item]) => [key, withShownAddresses(item, at)])) as T;
}

/** The price of a transaction as the settings write it: whole sun of a unit of energy on TRON, gwei elsewhere. */
export function priceText(network: Chain, wei: bigint): string {
  if (isTron(network)) return String(wei / SUN);
  const fraction = (wei % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return (wei / 1_000_000_000n).toString() + (fraction ? '.' + fraction : '');
}

/** The casino wallet the deposit addresses of a TRON network pay; config.ts requires it there. */
function vaultOf(network: Pick<ChainNetwork, 'id' | 'treasury'>): string {
  if (!network.treasury) throw new Error('Network ' + network.id + ' has no treasury');
  return network.treasury;
}
type Derived = Pick<ChainNetwork, 'id' | 'chainId' | 'factory' | 'treasury'>;
/** The deposit address of a salt on this network, in lower case. */
export const depositAddressOfSalt = (network: Derived, salt: string) => isTron(network)
  ? tronDepositAddressForSalt(network.factory, vaultOf(network), salt) : depositAddressForSalt(network.factory, salt);
/** The deposit address of an account's address version on this network, in lower case. */
export const depositAddressOn = (network: Derived, accountId: string, version: number) => depositAddressOfSalt(network, versionSalt(accountId, version));
/** What the deposit addresses of a network follow from: the same key, the same addresses. */
export const derivationKey = (network: Derived) => network.factory + '|' + (isTron(network) ? vaultOf(network) : '');
/** The forwarder logic every deposit address of the network is a clone of. */
export const forwarderLogicOn = (network: Derived) => isTron(network) ? tronForwarderLogic(network.factory, vaultOf(network)) : forwarderImplementation(network.factory);

/** Which build of ours the code at the network's factory is, paying `treasury`; null for any other code. TRON has had one build. */
export const factoryBuildOn = (network: Derived, code: string, treasury: string): 'current' | 'legacy' | null => isTron(network)
  ? tronFactoryMatches(code, network.factory, treasury) ? 'current' : null : factoryBuild(code, network.factory, treasury);
/** Whether `code` is our forwarder logic of this network's factory, paying `treasury`. */
export const forwarderMatchesOn = (network: Derived, code: string, treasury: string) => isTron(network)
  ? tronForwarderMatches(code, network.factory, treasury) : forwarderMatches(code, network.factory, treasury);

/** Why a text is no address to pay to on a network. */
export type AddressFault = 'format' | 'checksum';
/**
 * An address somebody typed or pasted. On TRON only the T... form, whose last letters check the others: a wallet there shows no other one, and
 * an address of an EVM network typed for TRON is most likely a mistake that nobody could undo. Elsewhere 0x and 40 digits, with a right
 * mixed-case checksum when there is one.
 */
export function typedAddress(network: Chain, value: unknown): { address: string } | { fault: AddressFault } {
  const text = typeof value === 'string' ? value.trim() : '';
  if (isTron(network)) {
    if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(text)) return { fault: 'format' };
    const address = readTronAddress(text);
    return address ? { address } : { fault: 'checksum' };
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(text)) return { fault: 'format' };
  const address = normalizeAddress(text), digits = text.slice(2);
  if (digits !== digits.toLowerCase() && digits !== digits.toUpperCase() && checksumAddress(address) !== text) return { fault: 'checksum' };
  return { address };
}
