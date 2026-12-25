import { createCustomCommon, Mainnet } from '@ethereumjs/common';
import { createEVM, type EVM } from '@ethereumjs/evm';
import { Address } from '@ethereumjs/util';
import { create2Address } from '../../server/chain-gateway/address';

export type TronEvm = EVM & { createAt: string | null };
/**
 * The local EVM with what TRON does differently for contracts: CREATE2 addresses hash the prefix 0x41 where Ethereum has 0xff. Its ordinary
 * CREATE differs too (the address depends on the transaction): whoever runs a transaction that creates a contract says where (`createAt`), and no
 * contract of ours uses CREATE itself. Compared with the real machine by a free simulation at a public node (25.12.2026). Development tooling only.
 */
export async function createTronEvm(chainId: number): Promise<TronEvm> {
  const evm = Object.assign(await createEVM({ common: createCustomCommon({ chainId }, Mainnet) }), { createAt: null }) as TronEvm;
  const inner = evm as unknown as { _generateAddress(message: { caller: Address; salt?: Uint8Array; code: Uint8Array }): Promise<Address> };
  const plain = inner._generateAddress.bind(evm);
  inner._generateAddress = async message => {
    if (!message.salt && !evm.createAt) return plain(message);
    const made = !message.salt ? evm.createAt! : create2Address(message.caller.toString(), '0x' + Buffer.from(message.salt).toString('hex'), message.code, 0x41);
    return new Address(Uint8Array.from(Buffer.from(made.slice(2), 'hex')));
  };
  return evm;
}
