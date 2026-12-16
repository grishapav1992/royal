import { readFileSync } from 'node:fs';
import { compileGatewayContracts } from '../../scripts/crypto-gateway/compile-contracts.mjs';
import { EvmNode as ChainNode, pad } from '../../scripts/crypto-gateway/evm-node';

// The node of the end-to-end tests on a real EVM (sweep-evm.test.ts, payout-evm.test.ts): the shared node of
// scripts/crypto-gateway/evm-node.ts, which the local demo chain also runs, with the contracts as compiled.
// Not a test file itself: the test glob takes *.test.ts only.

export * from '../../scripts/crypto-gateway/evm-node';
export const ARTIFACTS = JSON.parse(readFileSync('contracts/crypto-gateway/artifacts.json', 'utf8')) as { contracts: Record<string, { bytecode: string }> };
export const COMPILED = compileGatewayContracts({ includeTests: true }).contracts as Record<string, { bytecode: string; deployedBytecode: string; abi?: unknown }>;

/** The shared node with the factory (paying out to `treasury`, sweeping for `sweeper`) and the two test tokens deployed. */
export class EvmNode extends ChainNode {
  /**
   * A node whose funded senders are the given keys' addresses (with their coin), and whose factory pays out to `treasury` and accepts
   * sweeps from `sweeper` (the gas payer of the tests) and the treasury.
   */
  static async create(chainId: number, o: { senders: [address: string, wei: bigint][]; treasury: string; sweeper: string; l1Fee?: bigint }) {
    const node = await EvmNode.blank(chainId, { funded: o.senders, ...(o.l1Fee === undefined ? {} : { l1Fee: o.l1Fee }) });
    node.factory = await node.deploy(ARTIFACTS.contracts.RoyalDepositFactory.bytecode + pad(o.treasury) + pad(o.sweeper));
    node.usdc = await node.deploy(COMPILED.TestStableToken.bytecode);
    node.usdt = await node.deploy(COMPILED.TestNoReturnToken.bytecode);
    return node;
  }
}
