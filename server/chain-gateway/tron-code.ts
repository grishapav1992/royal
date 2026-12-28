import { cloneCreationCode, create2Address, versionSalt } from './address';
import { codeMatches, word } from './transaction';

// The code of the casino's TRON contracts (contracts/crypto-gateway/RoyalTron*.sol) as compiled, for two uses: every address of the TRON
// network follows from the forwarder's creation code, and before any money moves the code on chain is compared with ours. The payment
// bundle accepts only server|src|scripts sources, so the values are repeated here; server-tests/chain-gateway/tron.test.ts compiles the
// contracts again and compares every one of them.

// <compiled>
export const TRON_FACTORY_CODE_HASH = '0xf6934f63c5b6306a11f6297783c1950de44882dd5ffb3a476ce98a1aa6308772';
export const TRON_FACTORY_IMMUTABLES = { implementation: [303, 839, 967, 2142], treasury: [342, 478, 1758, 2259] } as const;
export const TRON_FORWARDER_CODE_HASH = '0x06a29a7d47beae827f67b2ec060c926993a717c32e420e045965b776dbe5a2d6';
export const TRON_FORWARDER_IMMUTABLES = { factory: [238, 284, 643], treasury: [143, 384, 725] } as const;
export const TRON_VAULT_CODE_HASH = '0xf2ad325df4227c1bf9f020e44342d3f0ad17a70fcf344ba6c51cba6c5657a614';
export const TRON_VAULT_IMMUTABLES = { delay: [1095, 4670], token: [1765, 2011, 3335, 5103, 5297, 5479, 6209, 7775, 7911, 8106, 8268, 8597] } as const;
export const TRON_FORWARDER_CREATION = '0x60c060405234801561000f575f5ffd5b506040516105e63803806105e683398101604081905261002e9161006a565b6001600160a01b03811661005557604051639c707f9560e01b815260'
  + '040160405180910390fd5b6001600160a01b03166080523360a052610097565b5f6020828403121561007a575f5ffd5b81516001600160a01b0381168114610090575f5ffd5b9392505050'
  + '565b60805160a0516105146100d25f395f818160ee0152818161011c015261028301525f8181608f0152818161018001526102d501526105145ff3fe608060405260043610610041575f35'
  + '60e01c806301681a621461004c57806361d027b31461007e578063ab803a76146100c9578063c45a0155146100dd575f5ffd5b3661004857005b5f5ffd5b348015610057575f5ffd5b5061'
  + '006b610066366004610484565b610110565b6040519081526020015b60405180910390f35b348015610089575f5ffd5b506100b17f00000000000000000000000000000000000000000000'
  + '0000000000000000000081565b6040516001600160a01b039091168152602001610075565b3480156100d4575f5ffd5b5061006b610277565b3480156100e8575f5ffd5b506100b17f0000'
  + '00000000000000000000000000000000000000000000000000000000000081565b5f336001600160a01b037f00000000000000000000000000000000000000000000000000000000000000'
  + '00161461016157604051635aa8141760e11b81523360048201526024015b60405180910390fd5b61016a82610366565b9050805f0361017a57505f919050565b604080517f000000000000'
  + '00000000000000000000000000000000000000000000000000006001600160a01b039081166024830152604480830185905283518084039091018152606490920183526020820180516001'
  + '600160e01b031663a9059cbb60e01b17905291515f928516916101f2916104b1565b5f604051808303815f865af19150503d805f811461022b576040519150601f19603f3d011682016040'
  + '523d82523d5f602084013e610230565b606091505b50509050801580610248575061024583610366565b15155b1561027157604051633fb2da6d60e21b81526001600160a01b0384166004'
  + '820152602401610158565b50919050565b5f336001600160a01b037f000000000000000000000000000000000000000000000000000000000000000016146102c357604051635aa8141760'
  + 'e11b8152336004820152602401610158565b479050805f036102d257505f90565b5f7f00000000000000000000000000000000000000000000000000000000000000006001600160a01b03'
  + '16826040515f6040518083038185875af1925050503d805f811461033b576040519150601f19603f3d011682016040523d82523d5f602084013e610340565b606091505b50509050806103'
  + '6257604051633d2cec6f60e21b815260040160405180910390fd5b5090565b5f816001600160a01b03163b5f0361039c57604051633fb2da6d60e21b81526001600160a01b038316600482'
  + '0152602401610158565b604080513060248083019190915282518083039091018152604490910182526020810180516001600160e01b03166370a0823160e01b17905290515f9182916001'
  + '600160a01b038616916103ef916104b1565b5f60405180830381855afa9150503d805f8114610427576040519150601f19603f3d011682016040523d82523d5f602084013e61042c565b60'
  + '6091505b509150915081158061043f575060208151105b1561046857604051633fb2da6d60e21b81526001600160a01b0385166004820152602401610158565b8080602001905181019061'
  + '047c91906104c7565b949350505050565b5f60208284031215610494575f5ffd5b81356001600160a01b03811681146104aa575f5ffd5b9392505050565b5f82518060208501845e5f9201'
  + '91825250919050565b5f602082840312156104d7575f5ffd5b505191905056fea26469706673582212201f628d8c6a6bd96cc0541532b7e151df2d03e638eed5ad9fdffc5f2ae5c5920c64'
  + '736f6c63430008270033';
// </compiled>

const bytes = (value: string) => Uint8Array.from(Buffer.from(value.replace(/^0x/, ''), 'hex'));
const ZERO_SALT = '0x' + '0'.repeat(64);

/** The forwarder logic of a factory: its constructor makes it with CREATE2 and a zero salt, from code that names the treasury. */
export const tronForwarderLogic = (factory: string, treasury: string) => create2Address(factory, ZERO_SALT, bytes(TRON_FORWARDER_CREATION + word(treasury)), 0x41);
/** A deposit address of a salt under a factory whose forwarders pay `treasury`. */
export const tronDepositAddressForSalt = (factory: string, treasury: string, salt: string) =>
  create2Address(factory, salt, cloneCreationCode(tronForwarderLogic(factory, treasury)), 0x41);
export const tronDepositAddress = (factory: string, treasury: string, accountId: string, version: number) =>
  tronDepositAddressForSalt(factory, treasury, versionSalt(accountId, version));

/** Whether `code` is our factory paying `treasury`, with the forwarder logic player addresses are derived from. */
export const tronFactoryMatches = (code: string, factory: string, treasury: string) => codeMatches(code, TRON_FACTORY_CODE_HASH, [
  { word: word(tronForwarderLogic(factory, treasury)), offsets: TRON_FACTORY_IMMUTABLES.implementation }, { word: word(treasury), offsets: TRON_FACTORY_IMMUTABLES.treasury }]);
/** Whether `code` is our forwarder logic, paying `treasury` and obeying `factory` only. */
export const tronForwarderMatches = (code: string, factory: string, treasury: string) => codeMatches(code, TRON_FORWARDER_CODE_HASH, [
  { word: word(treasury), offsets: TRON_FORWARDER_IMMUTABLES.treasury }, { word: word(factory), offsets: TRON_FORWARDER_IMMUTABLES.factory }]);
/**
 * The vault of 25.12 to 28.12.2026: the shares of its limits are taken of the balance left after the payouts of the day (safe.ts, MODULE_V3). The
 * test network Nile runs on it. Accepted on a test chain id only.
 */
export const TRON_VAULT_V1 = { hash: '0x7c82a97471aa26e425c375457374cf50b07049b3fb59ceb6e111828a67d14cda',
  immutables: { delay: [1095, 4670], token: [1765, 2011, 3335, 5103, 5297, 5479, 6209, 7755, 7891, 8086, 8248, 8577] } } as const;
/** Whether `code` is our vault of `token` with this delay (seconds). test: a test chain id, where the earlier build is accepted too. */
export const tronVaultMatches = (code: string, token: string, delay: number, test: boolean) => {
  const matches = (hash: string, at: { token: readonly number[]; delay: readonly number[] }) => codeMatches(code, hash, [
    { word: word(token), offsets: at.token }, { word: word(BigInt(delay)), offsets: at.delay }]);
  return matches(TRON_VAULT_CODE_HASH, TRON_VAULT_IMMUTABLES) || (test && matches(TRON_VAULT_V1.hash, TRON_VAULT_V1.immutables));
};
