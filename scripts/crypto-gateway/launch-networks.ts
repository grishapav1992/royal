import { MAINNET_TOKENS, NATIVE_SYMBOL, isOpStack } from '../../server/chain-gateway/config';
import type { SafeNetwork } from './safe-transaction';
import { CHAINS, TEST_SEND } from './testnet';

// The networks the owner launches the payment gateway on (mainnet-launch.ts) and operates it on (safe-operation.ts): the production networks
// of the payment service (MAINNET_TOKENS), one coin each, and Base Sepolia, where the launch on Base is rehearsed with worthless coins.

export interface LaunchNetwork extends SafeNetwork {
  id: string; test: boolean;
  /** The only coin of the network: every limit of the module is in its units. */
  token: { symbol: string; contract: string; decimals: number };
  /** Two public providers of different services, for a run without the owner's own. */
  providers: readonly [string, string];
}
/** The test USDC of Base Sepolia the rehearsal uses (docs/crypto-gateway-base-sepolia.md). */
export const REHEARSAL_USDC = '0xafce4940d18017ad222a699ce38b363d865bf90b';

const GWEI = 10n ** 9n;
/**
 * maxGwei: the dearest gas a transaction of the launch or of an operation is signed at, about a hundred times the price of 25.12.2026 (on
 * Polygon and Avalanche, whose gas costs a fraction of a cent, about ten times). maxGas: what one transaction may reserve at that price; the module needs
 * about 2.5 million, on Arbitrum with the data of the transaction paid for in gas as well.
 */
const mainnet = (id: string, title: string, safeService: string, maxGwei: bigint, providers: [string, string], maxGas = 4_000_000n): LaunchNetwork => {
  const { chainId, symbol, contract, decimals } = MAINNET_TOKENS[id];
  return { id, title, chainId, prefix: id, safeService, test: false, token: { symbol, contract, decimals }, coin: NATIVE_SYMBOL[id], opStack: isOpStack(id), providers,
    send: { chainId, coin: NATIVE_SYMBOL[id], maxFeePerGas: maxGwei * GWEI, maxTxGasCost: maxGas * maxGwei * GWEI } };
};

const NETWORKS = [
  // The highest price in the 42 days to 18.12.2026 was 0.30 gwei (docs/crypto-gateway-mainnet-limits.md).
  mainnet('base', 'Base', 'base', 1n, ['https://mainnet.base.org', 'https://base-rpc.publicnode.com']),
  mainnet('ethereum', 'Ethereum', 'eth', 5n, ['https://ethereum-rpc.publicnode.com', 'https://mainnet.gateway.tenderly.co']),
  mainnet('optimism', 'Optimism', 'oeth', 1n, ['https://optimism-rpc.publicnode.com', 'https://optimism.gateway.tenderly.co']),
  mainnet('bnb', 'BNB Chain', 'bnb', 5n, ['https://bsc-dataseed.bnbchain.org', 'https://bsc-rpc.publicnode.com']),
  mainnet('polygon', 'Polygon', 'pol', 2_000n, ['https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org']),
  mainnet('arbitrum', 'Arbitrum', 'arb1', 1n, ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com'], 20_000_000n),
  mainnet('avalanche', 'Avalanche', 'avax', 200n, ['https://api.avax.network/ext/bc/C/rpc', 'https://avalanche-c-chain-rpc.publicnode.com']),
];
export const LAUNCH_NETWORKS: Readonly<Record<string, LaunchNetwork>> = Object.fromEntries(NETWORKS.map(n => [n.id, n]));
export const REHEARSAL: LaunchNetwork = { id: 'base-sepolia', title: 'Base Sepolia (репетиция, тестовые деньги)', chainId: 84532, prefix: 'rehearsal', safeService: 'basesep', test: true,
  token: { symbol: 'USDC', contract: REHEARSAL_USDC, decimals: 6 }, coin: 'ETH', opStack: true, providers: [CHAINS['base-sepolia'].primary, CHAINS['base-sepolia'].secondary], send: TEST_SEND };
