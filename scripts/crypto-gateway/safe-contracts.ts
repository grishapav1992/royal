import { createRequire } from 'node:module';
import { normalizeAddress } from '../../server/chain-gateway/address';
import { keccak256 } from '../../server/chain-gateway/keccak';
import { word } from '../../server/chain-gateway/transaction';
import { dynamic, safeExecWith, selector } from './safe-abi';

// Safe 1.5.0 of the pinned @safe-global/safe-smart-account (a development dependency: test network tools only) as the Safe mode setup of
// the test networks uses it (scripts/crypto-gateway/safe-setup.ts): the contracts at their canonical deterministic addresses, the Safe
// singleton factory that deploys them, the calls that create and set up the Safe, and the hash of a Safe transaction its owner signs.
// No key and no network access here.

const load = createRequire(import.meta.url);
const PACKAGE = '@safe-global/safe-smart-account';
export const SAFE_VERSION = '1.5.0';
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const bytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const keccakHex = (value: string) => '0x' + hex(keccak256(bytes(value)));
export const keccakText = (text: string) => '0x' + hex(keccak256(new TextEncoder().encode(text)));

/**
 * The Safe singleton factory (github.com/safe-global/safe-singleton-factory), at the same address on every chain that has it; on OP Stack
 * chains such as Base it is a preinstall. A call is the salt (32 bytes) and the init code; it creates the contract with CREATE2 and answers
 * its address. The Safe 1.5.0 contracts were deployed through it with salt zero.
 */
export const SINGLETON_FACTORY = '0x914d7fec6aac8cd542e72bca78b30650d45643d7';
/**
 * Its runtime code, the deterministic deployment proxy: CREATE2 of calldata[32:] with salt calldata[0:32] and the call's value, answering
 * the address or reverting. The local demo chain and the tests preinstall exactly this code at SINGLETON_FACTORY, as an OP Stack chain has it.
 */
export const SINGLETON_FACTORY_CODE = '0x7f' + 'ff'.repeat(31) + 'e0' + '3601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3';
const ZERO_SALT = '0'.repeat(64);

/** The address CREATE2 of `deployer` gives init code `initCode` with `salt` (64 hex digits). */
export const create2Address = (deployer: string, salt: string, initCode: string) =>
  '0x' + hex(keccak256(bytes('ff' + normalizeAddress(deployer).slice(2) + salt.replace(/^0x/, '') + keccakHex(initCode).slice(2)))).slice(24);

/**
 * The canonical addresses of Safe 1.5.0 (github.com/safe-global/safe-deployments, version 1.5.0): the package build deployed through the
 * Safe singleton factory with salt zero must land exactly here, or the package is not that release.
 */
const CANONICAL = {
  SafeL2: '0xedd160febbd92e350d4d398fb636302fccd67c7e',
  Safe: '0xff51a5898e281db6dfc7855790607438df2ca44b',
  SafeProxyFactory: '0x14f2982d601c9458f93bd70b218933a6f8165e7b',
  CompatibilityFallbackHandler: '0x3efcbb83a4a7afcb4f68d501e2c2203a38be77f4',
} as const;
export type SafeContractName = keyof typeof CANONICAL;
const PATHS: Record<SafeContractName | 'SafeProxy', string> = {
  SafeL2: 'SafeL2.sol/SafeL2.json', Safe: 'Safe.sol/Safe.json', SafeProxyFactory: 'proxies/SafeProxyFactory.sol/SafeProxyFactory.json',
  CompatibilityFallbackHandler: 'handler/CompatibilityFallbackHandler.sol/CompatibilityFallbackHandler.json', SafeProxy: 'proxies/SafeProxy.sol/SafeProxy.json',
};
export interface SafeContract { name: SafeContractName; address: string; bytecode: string; code: string }

/**
 * The Safe 1.5.0 build of the package: its version must be 1.5.0 and every contract must compute to its canonical address. The singleton
 * of an L2 such as Base (and the local chain modelled on it) is SafeL2: its events let the Safe services index the Safe there.
 */
export function safeRelease() {
  const version = (load(PACKAGE + '/package.json') as { version?: unknown }).version;
  if (version !== SAFE_VERSION) throw new Error(`Пакет ${PACKAGE} версии ${String(version)}, нужна ${SAFE_VERSION}. Ничего не сделано.`);
  const artifact = (name: SafeContractName | 'SafeProxy') => {
    const a = load(PACKAGE + '/build/artifacts/contracts/' + PATHS[name]) as { bytecode?: unknown; deployedBytecode?: unknown };
    if (typeof a.bytecode !== 'string' || typeof a.deployedBytecode !== 'string' || !/^0x([0-9a-f]{2})+$/i.test(a.bytecode)
      || !/^0x([0-9a-f]{2})+$/i.test(a.deployedBytecode)) throw new Error(`В пакете ${PACKAGE} нет собранного ${name}. Ничего не сделано.`);
    return { bytecode: a.bytecode.toLowerCase(), code: a.deployedBytecode.toLowerCase() };
  };
  const contract = (name: SafeContractName): SafeContract => {
    const { bytecode, code } = artifact(name), address = create2Address(SINGLETON_FACTORY, ZERO_SALT, bytecode);
    if (address !== CANONICAL[name]) throw new Error(`${name} пакета ${PACKAGE} не совпадает с выпуском Safe ${SAFE_VERSION}. Ничего не сделано.`);
    return { name, address, bytecode, code };
  };
  return { version: SAFE_VERSION, singleton: contract('SafeL2'), proxyFactory: contract('SafeProxyFactory'),
    fallbackHandler: contract('CompatibilityFallbackHandler'), l1Singleton: contract('Safe'), proxy: artifact('SafeProxy') };
}
export type SafeRelease = ReturnType<typeof safeRelease>;

/** The call of the Safe singleton factory that deploys `contract` at its canonical address. */
export const singletonFactoryCall = (contract: SafeContract) => '0x' + ZERO_SALT + contract.bytecode.slice(2);

/** Safe.setup of a Safe with these owners and threshold, the fallback handler, no delegated setup call and no payment. */
export function safeSetupCall(owners: string[], threshold: number, fallbackHandler: string) {
  const zero = word(0n);
  return selector('setup(address[],uint256,address,bytes,address,address,uint256,address)')
    + word(256n) + word(BigInt(threshold)) + zero + word(256n + 32n * BigInt(owners.length + 1)) + word(fallbackHandler) + zero.repeat(3)
    + word(BigInt(owners.length)) + owners.map(o => word(o)).join('') + zero;
}

/**
 * createProxyWithNonceL2 of the Safe proxy factory: the proxy of `singleton`, set up by `initializer`, at an address fixed by both and
 * `saltNonce`. The L2 variant also emits ProxyCreationL2, which the Safe services read on an L2.
 */
export const createProxyCall = (singleton: string, initializer: string, saltNonce: bigint) =>
  selector('createProxyWithNonceL2(address,bytes,uint256)') + word(singleton) + word(96n) + word(saltNonce) + dynamic(initializer.replace(/^0x/, ''));

/** Where that proxy lands: CREATE2 of the factory with salt keccak256(keccak256(initializer), saltNonce) and the proxy code with the singleton. */
export function safeProxyAddress(release: SafeRelease, initializer: string, saltNonce: bigint) {
  const salt = keccakHex(keccakHex(initializer) + word(saltNonce));
  return create2Address(release.proxyFactory.address, salt, release.proxy.bytecode + word(release.singleton.address));
}

/** The views of the Safe the setup reads. */
export const SAFE_VIEWS = {
  masterCopy: selector('masterCopy()'), threshold: selector('getThreshold()'), owners: selector('getOwners()'), nonce: selector('nonce()'),
  version: selector('VERSION()'), isOwner: selector('isOwner(address)'), isModuleEnabled: selector('isModuleEnabled(address)'),
  getStorageAt: selector('getStorageAt(uint256,uint256)'),
  transactionHash: selector('getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)'),
} as const;
/** The storage slot of the Safe's fallback handler (FallbackManager). */
export const FALLBACK_HANDLER_SLOT = BigInt(keccakText('fallback_manager.handler.address'));
/** The storage slots of the Safe's guards: a contract that may refuse any Safe transaction, or any payout of a module. */
export const GUARD_SLOTS = [BigInt(keccakText('guard_manager.guard.address')), BigInt(keccakText('module_manager.module_guard.address'))] as const;
/** getStorageAt(slot, 1): one word of the Safe's storage. */
export const storageCall = (slot: bigint) => SAFE_VIEWS.getStorageAt + word(slot) + word(1n);
/** getTransactionHash of a plain call from the Safe (value 0, no refund) at `nonce`, to compare with safeTransactionHash. */
export const transactionHashCall = (to: string, data: string, nonce: bigint) =>
  SAFE_VIEWS.transactionHash + word(to) + word(0n) + word(320n) + word(0n).repeat(6) + word(nonce) + dynamic(data.replace(/^0x/, ''));

/**
 * The EIP-712 hash of a Safe 1.5.0 transaction calling `to` with `data` (value 0, a plain call, no refund) at the Safe's `nonce`: what an
 * owner signs. Computed here and compared with the Safe's own getTransactionHash before the owner key signs it.
 */
export function safeTransactionHash(chainId: number, safe: string, to: string, data: string, nonce: bigint) {
  const domain = keccakHex(keccakText('EIP712Domain(uint256 chainId,address verifyingContract)').slice(2) + word(BigInt(chainId)) + word(safe));
  const typeHash = keccakText('SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,'
    + 'address gasToken,address refundReceiver,uint256 nonce)');
  const message = keccakHex(typeHash.slice(2) + word(to) + word(0n) + keccakHex(data).slice(2) + word(0n).repeat(6) + word(nonce));
  return keccakHex('1901' + domain.slice(2) + message.slice(2));
}

/** execTransaction with one owner's ECDSA signature of the Safe transaction hash: r, s, v (27 or 28). Anyone may send it. */
export const signedExecCall = (to: string, data: string, signature: { yParity: 0 | 1; r: bigint; s: bigint }) =>
  safeExecWith(to, data, word(signature.r) + word(signature.s) + (27 + signature.yParity).toString(16));
