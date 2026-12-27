import { readFileSync } from 'node:fs';
import { MAINNET_TOKENS, NATIVE_SYMBOL, isOpStack, type ChainBlacklist } from '../../server/chain-gateway/config';
import { word } from '../../server/chain-gateway/transaction';
import { create2Address, SINGLETON_FACTORY } from './safe-contracts';
import type { SafeNetwork } from './safe-transaction';
import { CHAINS, TEST_SEND } from './testnet';

// The networks the owner launches the payment gateway on (mainnet-launch.ts) and operates it on (safe-operation.ts): the production networks
// of the payment service (MAINNET_TOKENS), one coin each, and the test network of each, where its launch is rehearsed with worthless coins.

export interface LaunchNetwork extends SafeNetwork {
  id: string; test: boolean;
  /** The only coin of the network: every limit of the module is in its units. */
  token: { symbol: string; contract: string; decimals: number };
  /**
   * Two public providers of different services, for a run without the owner's own. Each must know the state of the network at the finalized block, where the
   * launch reads the contracts: on 27.12.2026 the nodes of publicnode for Arbitrum and of bnbchain.org for BNB Chain answered for the latest blocks alone.
   */
  providers: readonly [string, string];
  /** A rehearsal only: what the settings of the payment service say of the test network instead of the production one. */
  gateway?: TestGateway;
  /** A rehearsal only: the test coin the launch itself deploys through the singleton factory; without it the coin stands there already. */
  coinBuild?: { data: string; code: string };
}
export interface TestGateway {
  name: string; maxBlockRange: number; blacklist: ChainBlacklist; blockSeconds?: number;
  /** The coin of the network the keys must hold: test networks hand out little of it. */
  lowGas?: { sweep: string; payout: string };
}
/** The test USDC of Base Sepolia the rehearsal uses (docs/crypto-gateway-base-sepolia.md). */
export const REHEARSAL_USDC = '0xafce4940d18017ad222a699ce38b363d865bf90b';

const GWEI = 10n ** 9n;
/**
 * maxGwei: the dearest gas a transaction of the launch or of an operation is signed at, about a hundred times the price of 25.12.2026 (on
 * Polygon and Avalanche, whose gas costs a fraction of a cent, about ten times). maxGas: what one transaction may reserve at that price; the module needs
 * about 2.5 million, on Arbitrum with the data of the transaction paid for in gas as well. On Ethereum it takes 16.8 million from 26.01.2027 (dearState)
 * and the same sum stays the most one transaction may cost: above 1.2 gwei the launch waits there for a cheaper hour.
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
  mainnet('bnb', 'BNB Chain', 'bnb', 5n, ['https://bsc-rpc.publicnode.com', 'https://56.rpc.thirdweb.com']),
  mainnet('polygon', 'Polygon', 'pol', 2_000n, ['https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org']),
  mainnet('arbitrum', 'Arbitrum', 'arb1', 1n, ['https://arb1.arbitrum.io/rpc', 'https://42161.rpc.thirdweb.com'], 20_000_000n),
  mainnet('avalanche', 'Avalanche', 'avax', 200n, ['https://api.avax.network/ext/bc/C/rpc', 'https://avalanche-c-chain-rpc.publicnode.com']),
];
export const LAUNCH_NETWORKS: Readonly<Record<string, LaunchNetwork>> = Object.fromEntries(NETWORKS.map(n => [n.id, n]));
export const REHEARSAL: LaunchNetwork = { id: 'base-sepolia', title: 'Base Sepolia (репетиция, тестовые деньги)', chainId: 84532, prefix: 'rehearsal', safeService: 'basesep', test: true,
  token: { symbol: 'USDC', contract: REHEARSAL_USDC, decimals: 6 }, coin: 'ETH', opStack: true, providers: [CHAINS['base-sepolia'].primary, CHAINS['base-sepolia'].secondary], send: TEST_SEND,
  gateway: { name: 'Base Sepolia (репетиция)', maxBlockRange: CHAINS['base-sepolia'].maxBlockRange, blacklist: 'circle' } };

/** The build of contracts/crypto-gateway/test/RehearsalUsdt.sol: a file of its own, for the address of the coin follows from every byte of it. */
export const REHEARSAL_USDT = JSON.parse(readFileSync(new URL('./rehearsal-usdt.json', import.meta.url), 'utf8')) as { compiler: string; bytecode: string; code: string };
const NO_SALT = '0'.repeat(64);
/**
 * The test network a launch with USDT is rehearsed on: the prices, the fee coin and the rules of the launch are those of the production network
 * `of`, the coin is our own worthless one. safeService: null where the site of Safe has no such network; a test key signs there instead of the phone.
 */
const rehearsal = (of: string, id: string, title: string, chainId: number, safeService: string | null, providers: [string, string], gateway: Omit<TestGateway, 'name'>): LaunchNetwork => {
  const main = LAUNCH_NETWORKS[of], { decimals } = main.token;
  const build = REHEARSAL_USDT.bytecode + word(BigInt(decimals)) + word(gateway.blacklist === 'usdt' ? 1n : 0n);
  return { ...main, id, title: title + ' (репетиция, тестовые деньги)', chainId, prefix: 'rehearsal-' + of, safeService, test: true, providers, send: { ...main.send, chainId },
    token: { symbol: main.token.symbol, contract: create2Address(SINGLETON_FACTORY, NO_SALT, build), decimals }, coinBuild: { data: '0x' + NO_SALT + build.slice(2), code: REHEARSAL_USDT.code },
    gateway: { name: title + ' (репетиция)', ...gateway } };
};
const ETH_LOW = { sweep: '0.0005', payout: '0.0005' };
/**
 * Read on 27.12.2026: the Safe 1.5.0 contracts stand on all of them, and both public nodes of each search `maxBlockRange` blocks for transfers.
 * Of these networks the site of Safe serves Ethereum Sepolia alone. The node of thirdweb takes 1 000 blocks, that of Tenderly for Sepolia fewer than 5 000.
 */
const TEST_NETWORKS = {
  ethereum: rehearsal('ethereum', 'ethereum-sepolia', 'Ethereum Sepolia', 11155111, 'sep', ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co'],
    { maxBlockRange: 1000, blacklist: 'usdt', lowGas: ETH_LOW }),
  optimism: rehearsal('optimism', 'optimism-sepolia', 'Optimism Sepolia', 11155420, null, ['https://sepolia.optimism.io', 'https://optimism-sepolia-rpc.publicnode.com'],
    { maxBlockRange: 5000, blacklist: 'blocked', lowGas: ETH_LOW }),
  // The service lets only the USDT of BNB Chain itself say that it keeps no blacklist; a test coin goes without the check.
  bnb: rehearsal('bnb', 'bnb-testnet', 'BNB Testnet', 97, null, ['https://bsc-testnet-rpc.publicnode.com', 'https://97.rpc.thirdweb.com'],
    { maxBlockRange: 1000, blacklist: 'none', lowGas: { sweep: '0.002', payout: '0.002' } }),
  polygon: rehearsal('polygon', 'polygon-amoy', 'Polygon Amoy', 80002, null, ['https://polygon-amoy-bor-rpc.publicnode.com', 'https://polygon-amoy.gateway.tenderly.co'],
    { maxBlockRange: 5000, blacklist: 'blocked', blockSeconds: 1, lowGas: { sweep: '0.03', payout: '0.03' } }),
  arbitrum: rehearsal('arbitrum', 'arbitrum-sepolia', 'Arbitrum Sepolia', 421614, null, ['https://sepolia-rollup.arbitrum.io/rpc', 'https://arbitrum-sepolia.gateway.tenderly.co'],
    { maxBlockRange: 5000, blacklist: 'blocked', lowGas: ETH_LOW }),
  avalanche: rehearsal('avalanche', 'avalanche-fuji', 'Avalanche Fuji', 43113, null, ['https://avalanche-fuji-c-chain-rpc.publicnode.com', 'https://avalanche-fuji.gateway.tenderly.co'],
    { maxBlockRange: 5000, blacklist: 'blocked', lowGas: { sweep: '0.02', payout: '0.02' } }),
};
/** The rehearsal of each launch, by the id of its production network. */
export const REHEARSALS: Readonly<Record<string, LaunchNetwork>> = { base: REHEARSAL, ...TEST_NETWORKS };
