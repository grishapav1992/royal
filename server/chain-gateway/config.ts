import { readFileSync } from 'node:fs';
import { gameAccountId } from '../../src/shared/nileWallet';
import { CHAIN_SANCTIONS_LISTS, type ChainRemoteSigner, type ChainSanctionsListId } from '../../src/shared/chainGatewayAdmin';
import { checksumAddress, normalizeAddress } from './address';
import { SUN, TRON_CHAIN_ID, TRON_NILE_CHAIN_ID, isTronChain, readTronAddress } from './tron';

// Configuration of the own crypto gateway. Off unless CHAIN_GATEWAY_ENABLED=true.
// Networks and token contracts come from a JSON file (CHAIN_GATEWAY_CONFIG_FILE), never from player input.
// Provider URLs contain API keys and are read only from secrets:
// CHAIN_GATEWAY_RPC_<NETWORK>_PRIMARY[_FILE] and CHAIN_GATEWAY_RPC_<NETWORK>_SECONDARY[_FILE], the spare of each, when there is one,
// from the same names with _SPARE: CHAIN_GATEWAY_RPC_<NETWORK>_PRIMARY_SPARE[_FILE] and CHAIN_GATEWAY_RPC_<NETWORK>_SECONDARY_SPARE[_FILE].

export type ChainTokenSymbol = 'USDC' | 'USDT' | 'EURC';
export type ChainNativeSymbol = 'ETH' | 'POL' | 'BNB' | 'AVAX' | 'TRX';
/**
 * How the issuer's blacklist of a token is read before a payout (check 1): usdt isBlackListed(address) of Tether on Ethereum and TRON,
 * circle isBlacklisted(address) of USDC and EURC, blocked isBlocked(address) of the newer USDT of Tether on the other networks; absent: the
 * contract keeps no list at all (only the USDT of BNB Chain, MAINNET_TOKENS); none only on test chain ids. A token without it is never paid out.
 */
export type ChainBlacklist = 'usdt' | 'circle' | 'blocked' | 'absent' | 'none';
export interface ChainToken { symbol: ChainTokenSymbol; contract: string; decimals: number; currency: 'USD' | 'EUR'; blacklist?: ChainBlacklist }
/**
 * Moving player deposits to the casino wallet (treasury) of one network. Optional; without it nothing is swept there.
 * The file gives decimals as strings (a JSON number loses precision); here they are wei, cents and ledger units.
 */
export interface ChainSweepSettings {
  /** false: no new sweep starts; one already started is carried to the end. */
  enabled: boolean;
  /** Casino wallet expected in the factory code, checked before any sweep. */
  treasury: string;
  /** legacy (EIP-155) for BNB Chain, tron for TRON, eip1559 elsewhere. */
  txType: 'eip1559' | 'legacy' | 'tron';
  /** op-stack adds the L1 data fee of Base and Optimism to the fee share, tron the price of the transaction's bytes. */
  l1Fee: 'none' | 'op-stack' | 'tron';
  /** Ceiling of maxFeePerGas (eip1559) or gasPrice (legacy) for new transactions and replacements; on TRON of the price of energy. */
  maxFeeWei: bigint;
  /** Lowest priority fee (eip1559) or gas price (legacy). */
  minTipWei: bigint;
  /** A deliberately high price of the network coin in US cents, used only for the fee share. */
  nativeUsdCents: bigint;
  /** Largest fee share of the swept amount, 100 = 1%. */
  maxFeeShareBps: number;
  /** Sweep a token once this much (ledger units) waits on player addresses... */
  batchUnits: bigint;
  /** ...or once a transfer has waited this long. */
  maxWaitMs: number;
  /** Player addresses in one transaction. */
  maxAddresses: number;
  /** Warning threshold of the gas payer balance, in wei. */
  lowGasWei: bigint;
  symbol: ChainNativeSymbol;
}
/**
 * Player payouts of one network, sent by the casino wallet (treasury) as one ERC-20 transfer each. Amounts are ledger units
 * (six decimals of USD); a payout pays the same number of coin units, scaled by the token's decimals, with no fee.
 * The limits are test values until the owner approves them; nothing here has a default.
 */
export interface ChainPayoutSettings {
  /** false: no new request is accepted and nothing new is signed; a signed transfer is followed to its end. */
  enabled: boolean;
  /** The casino wallet: the sweep treasury and the factory's immutable treasury. The payout key must be its key. */
  treasury: string;
  minUnits: bigint; maxUnits: bigint;
  /** Rolling 24 hours on this network: per player, and for all players together. */
  playerDailyUnits: bigint; casinoDailyUnits: bigint;
  /** Upper bound only when autoApproveEnabled is true. Zero always requires the owner. */
  autoApproveUnits: bigint;
  /** A risk score (check 3) at or above this sends the payout to the owner; the score never rejects by itself. */
  riskReviewScore: number;
  risk: 'misttrack' | 'testnet-skip';
  txType: 'eip1559' | 'legacy' | 'tron';
  /** Ceiling of maxFeePerGas (eip1559) or gasPrice (legacy) of every payout attempt. */
  maxFeeWei: bigint; minTipWei: bigint;
  /** Warning threshold of the treasury's native coin, in wei (in Safe mode: of the payer, which pays the gas). */
  lowGasWei: bigint;
  symbol: ChainNativeSymbol;
  /**
   * Safe mode (owner decision of 17.12.2026): the treasury is a Safe 1.5.0 holding the players' money, and every payout is a call of the
   * payout module `module` (contracts/crypto-gateway/RoyalSafePayoutModule.sol) within its limits. The payout key is the module's payer:
   * it signs and pays the gas, holds no money and no right in the Safe. One dollar token, eip1559 and no automatic approval: the owner
   * approves each payout in the cabinet.
   * On TRON, where there is no Safe, the casino's own vault (contracts/crypto-gateway/RoyalTronVault.sol) is both: module and treasury are
   * one address, with the same rights of the payout key and of the owner.
   */
  safe?: ChainPayoutSafe;
}
/**
 * module: the address of the payout module v3; delay: the delay of its limit changes and resumes in seconds, as the owner deployed it. The
 * full check on chain (payouts.ts, checkSafe) refuses a module whose delay differs (cause 'delay'): a shorter delay would let a change of
 * the limits or a resume take effect before the owner expects it.
 */
export interface ChainPayoutSafe { module: string; delay: number }
/**
 * The risk check of every incoming deposit before it is credited (owner decision of 16.12): MistTrack scores the sender, and a score at
 * or above holdScore holds the deposit for the owner. Required on every network, no default: misttrack on production chain ids,
 * testnet-skip (no check) only on test chain ids.
 */
export interface ChainDepositRisk { mode: 'misttrack' | 'testnet-skip'; holdScore: number }
/**
 * The block a deposit is credited at (owner decision of 17.12.2026). finalized: the transfer is credited once its block is final at both
 * providers, as before. safe: credited at the network's safe block (the batch is posted to Ethereum, 1 to 5 minutes), marked provisional
 * until its block is final at both providers (chain_deposit_finality); a payout that would need provisional money waits for it.
 * safe is allowed only on networks that post their blocks to Ethereum (Base, Optimism, Arbitrum and their test networks) and on the local
 * chain set up like them: elsewhere the final block comes about as soon, or the safe one promises nothing more.
 */
export type ChainCreditStage = 'safe' | 'finalized';
const SAFE_CREDIT_NETWORKS = ['base', 'base-sepolia', 'optimism', 'optimism-sepolia', 'arbitrum', 'arbitrum-sepolia', 'local'];
export interface ChainNetwork {
  id: string; name: string; chainId: number; factory: string; blockSeconds: number;
  /** Largest block range of one log query accepted by the providers. */
  maxBlockRange: number;
  /** How far before the button press the first search starts. */
  lookbackSeconds: number;
  /**
   * TRON only, and required there: the casino's vault, which the factory names in its code. Every deposit address follows from the factory and
   * the vault together. sweep.treasury and payout.treasury are this address.
   */
  treasury?: string;
  tokens: ChainToken[]; primaryRpc: string; secondaryRpc: string;
  /** The spare of each provider, on a host of its own; never shared by the two (server/chain-gateway/providers.ts). */
  primarySpareRpc?: string; secondarySpareRpc?: string;
  /**
   * HTTP requests to each provider of the network per UTC day; every method and failed attempt counts the same.
   * Over it, player searches slow down to one round per 15 minutes until 00:00 UTC; nothing else slows down.
   * Networks sharing one provider account must fit together in its daily allowance.
   */
  dailyRequestBudget: { primary: number; secondary: number };
  depositRisk: ChainDepositRisk;
  /**
   * The key creditAt of the network in the gateway file. Absent means finalized: a file written before 17.12.2026 keeps crediting at the
   * final block until the owner adds "creditAt": "safe" for Base (the conservative choice: nothing is credited earlier than before).
   */
  creditAt?: ChainCreditStage;
  sweep?: ChainSweepSettings;
  payout?: ChainPayoutSettings;
  /** Why the payout block of this network was refused: payouts are off there (fail closed); the owner's report shows it. */
  payoutError?: string;
}
export interface ChainGatewayConfig {
  /**
   * Payouts of one account in a rolling 24 hours, across every network, token and address (the top-level key of the gateway file).
   * Required once any network has a payout block; nothing else sets it. Payouts stay off without it (ChainPayouts.block).
   */
  playerDailyWithdrawals?: number;
  /**
   * MistTrack requests the deposit risk check may make per UTC day, for all networks together (the top-level key of the gateway file).
   * Required once any network checks deposits with MistTrack; nothing else sets it. Without it, or once it is spent, no deposit is scored:
   * each waits and goes to the owner an hour after its confirmation. Payout checks (check 3) are not counted here.
   */
  mistTrackDailyRequests?: number;
  enabled: boolean; trialAccountIds?: string[];
  /**
   * CHAIN_GATEWAY_GAMES_ENABLED: the available balance of players moves into the casino games (server/cash on the game server, which needs
   * CASH_GAMES_ENABLED). Only with a network that pays out: money that can be won must have a way out. Switched off later, money already in
   * the games still returns with a payout.
   */
  games?: boolean;
  /** A positive per-network threshold alone never allows a payout without the owner. */
  autoApproveEnabled?: boolean;
  /**
   * CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED: payouts of real money are open (payoutsOpen). Off, the default: the Safe and the signer are
   * checked and shown in the cabinet, and nobody is paid. It never matters on a test network.
   */
  mainnetPayouts?: boolean;
  /**
   * CHAIN_GATEWAY_AUTO_WRITE_OFF_ENABLED: a lost deposit with nothing to choose is written off without the owner (src/shared/chainWriteOff.ts).
   * On unless false: the owner decided so on 20.12.2026; false leaves every lost deposit to the owner, as before.
   */
  autoWriteOff?: boolean;
  /** Smallest credited deposit in ledger units (six decimals of USD). Smaller transfers are recorded, not credited. */
  minDepositUnits: bigint;
  networks: ChainNetwork[];
  /**
   * Address that pays the gas of sweeps on every sweeping network; required once any network has a sweep block.
   * Its key comes only from CHAIN_GATEWAY_GAS_KEY_FILE (server/chain-gateway/signer.ts), never from this file.
   * It must be the sweeper() of each network's factory (set at deployment, changed only by the treasury with setSweeper):
   * the factory refuses a sweep from any other address, and the sweeper sends nothing until they match (alert sweep-sweeper).
   */
  gasPayer?: string;
  /**
   * The casino wallet signs payouts through Turnkey (server/chain-gateway/turnkey.ts) instead of a key file: the top-level key turnkey of
   * the gateway file. Only values that are not secret: the API key itself comes from TURNKEY_API_KEY_FILE.
   */
  turnkey?: ChainTurnkeySettings;
  /**
   * The own signing server (server/payout-signer), the reserve for when Turnkey fails: the top-level key signingServer of the gateway file,
   * { "url": "https://...", "address": "0x..." }. Only values that are not secret: the secret it shares with the payment service comes from
   * PAYOUT_SIGNER_SECRET_FILE, and its key never leaves its own host.
   */
  signingServer?: ChainSigningServerSettings;
  /**
   * Which remote signer signs payouts now: the top-level key payoutSigner, "turnkey" or "server". The owner switches it by hand, after naming
   * the other key the payer of the Safe module (setPayer). Required with signingServer; without it the turnkey block alone means turnkey.
   */
  payoutSigner?: ChainRemoteSigner;
  /**
   * The owner's private Telegram chat the gateway writes its alerts to (server/chain-gateway/notices.ts): the top-level key telegram of the
   * gateway file, { "chatId": "..." }. The bot token itself comes from CHAIN_GATEWAY_TELEGRAM_TOKEN_FILE.
   */
  telegram?: ChainTelegramSettings;
  /**
   * The official sanctions lists payouts are checked against (server/chain-gateway/sanctions.ts): the top-level key sanctions of the gateway
   * file, { "lists": ["ofac", "uk"], "maxAgeHours": 72 }. A list its publisher has not confirmed for maxAgeHours holds every payout.
   */
  sanctions?: ChainSanctionsSettings;
}
export interface ChainTelegramSettings { chatId: string }
export interface ChainSanctionsSettings { lists: ChainSanctionsListId[]; maxAgeHours: number }
/**
 * organizationId and userId: the Turnkey organization and the API user the payment service signs as (whoami must answer both);
 * apiPublicKey: that user's API key, the compressed P-256 point in 66 hex digits (it must match TURNKEY_API_KEY_FILE);
 * signWith: the wallet account that signs, the casino wallet (payout treasury) of every payout network.
 */
export interface ChainTurnkeySettings { organizationId: string; userId: string; apiPublicKey: string; signWith: string }
/**
 * url: where the payment service reaches the own signing server, an origin without a path (signingServerSettings); address: the address of
 * the key it holds, the payer of the Safe module once the owner has switched to it.
 */
export interface ChainSigningServerSettings { url: string; address: string }

// Pairs the address screening service (MistTrack) can check. A mainnet pair outside this list is refused.
const SCREENED: Record<string, ChainTokenSymbol[]> = {
  base: ['USDC', 'USDT', 'EURC'], ethereum: ['USDC', 'USDT', 'EURC'],
  arbitrum: ['USDC', 'USDT'], polygon: ['USDC', 'USDT'], bnb: ['USDC', 'USDT'], optimism: ['USDC', 'USDT'], avalanche: ['USDC', 'USDT'],
  tron: ['USDT'],
};
// Coin that pays gas on each network; it is fixed by the network, not configured.
export const NATIVE_SYMBOL: Readonly<Record<string, ChainNativeSymbol>> = {
  base: 'ETH', 'base-sepolia': 'ETH', ethereum: 'ETH', 'ethereum-sepolia': 'ETH', arbitrum: 'ETH', 'arbitrum-sepolia': 'ETH', local: 'ETH',
  optimism: 'ETH', 'optimism-sepolia': 'ETH', polygon: 'POL', 'polygon-amoy': 'POL', bnb: 'BNB', 'bnb-testnet': 'BNB', avalanche: 'AVAX', 'avalanche-fuji': 'AVAX',
  tron: 'TRX', 'tron-nile': 'TRX',
};
const TESTNET_IDS = new Map([
  ['base-sepolia', 84532], ['ethereum-sepolia', 11155111], ['polygon-amoy', 80002], ['arbitrum-sepolia', 421614], ['bnb-testnet', 97],
  ['optimism-sepolia', 11155420], ['avalanche-fuji', 43113], ['tron-nile', TRON_NILE_CHAIN_ID],
]);
/**
 * Chain ids of test networks: Base Sepolia, Ethereum Sepolia, Polygon Amoy, Arbitrum Sepolia, BNB Chain testnet, Optimism Sepolia, Avalanche Fuji,
 * TRON Nile.
 * Only here may the treasury key come from a file, a token go without a blacklist check, and the risk check be skipped.
 */
export const TEST_CHAIN_IDS: ReadonlySet<number> = new Set(TESTNET_IDS.values());
// Circle: https://developers.circle.com/stablecoins/usdc-contract-addresses
export const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
/** The one coin of a production network: its chain id and the token's contract, decimals and blacklist, all fixed here and not by the settings file. */
export interface MainnetToken { chainId: number; symbol: 'USDC' | 'USDT'; contract: string; decimals: 6 | 18; blacklist: 'usdt' | 'circle' | 'blocked' | 'absent' }
/**
 * The production networks of the cashier and the one coin each takes and pays out (owner decisions of 15.12 and 25.12.2026): native USDC on
 * Base, USDT elsewhere. Players are paid there only from a Safe through the payout module within the owner's limits; every other production
 * chain id refuses a payout block. The contracts were read on 25.12.2026 from two providers of each network
 * (server-tests/chain-gateway/usdt-networks.json keeps their code). On Optimism it is the newer USDT (USD₮0), not the bridged one. On BNB
 * Chain Tether has issued none: the coin there is the wrapped USDT of Binance, with 18 decimals and no blacklist.
 */
export const MAINNET_TOKENS: Readonly<Record<string, MainnetToken>> = {
  base: { chainId: 8453, symbol: 'USDC', contract: BASE_USDC, decimals: 6, blacklist: 'circle' },
  ethereum: { chainId: 1, symbol: 'USDT', contract: '0xdac17f958d2ee523a2206206994597c13d831ec7', decimals: 6, blacklist: 'usdt' },
  optimism: { chainId: 10, symbol: 'USDT', contract: '0x01bff41798a0bcf287b996046ca68b395dbc1071', decimals: 6, blacklist: 'blocked' },
  bnb: { chainId: 56, symbol: 'USDT', contract: '0x55d398326f99059ff775485246999027b3197955', decimals: 18, blacklist: 'absent' },
  polygon: { chainId: 137, symbol: 'USDT', contract: '0xc2132d05d31c914a87c6611c10748aeb04b58e8f', decimals: 6, blacklist: 'blocked' },
  arbitrum: { chainId: 42161, symbol: 'USDT', contract: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9', decimals: 6, blacklist: 'blocked' },
  avalanche: { chainId: 43114, symbol: 'USDT', contract: '0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7', decimals: 6, blacklist: 'blocked' },
  // TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t
  tron: { chainId: TRON_CHAIN_ID, symbol: 'USDT', contract: '0xa614f803b6fd780986a42c78ec9c7f77e6ded13c', decimals: 6, blacklist: 'usdt' },
};
/** The production networks where the casino wallet is a Safe: all but TRON, which has a vault of our own. */
export const SAFE_NETWORKS = Object.keys(MAINNET_TOKENS).filter(id => !isTronChain(MAINNET_TOKENS[id].chainId));
/** The entry of MAINNET_TOKENS for a network, or undefined for a test network, an unknown one and a chain id that is not the network's own. */
export const mainnetToken = (id: string, chainId: number): MainnetToken | undefined => {
  const entry = Object.hasOwn(MAINNET_TOKENS, id) ? MAINNET_TOKENS[id] : undefined;
  return entry?.chainId === chainId ? entry : undefined;
};
/** Whether `token` is exactly the coin of a production network. A blacklist left out of the settings is no other coin: nothing is paid out without it. */
export const isMainnetToken = (entry: MainnetToken, token: ChainToken) => token.symbol === entry.symbol && token.contract === entry.contract
  && token.decimals === entry.decimals && (token.blacklist === undefined || token.blacklist === entry.blacklist);
/** Whether players may be paid real money on a network. */
export const isMainnetPayout = (network: { id: string; chainId: number }) => mainnetToken(network.id, network.chainId) !== undefined;
/** The id of the network with this chain id, a production one or a test one; undefined for any other chain. */
export const networkOfChain = (chainId: number): string | undefined =>
  Object.keys(MAINNET_TOKENS).find(id => MAINNET_TOKENS[id].chainId === chainId) ?? [...TESTNET_IDS].find(([, chain]) => chain === chainId)?.[0];
/** Networks that add the L1 data fee of the OP Stack to every transaction. */
export const isOpStack = (id: string) => ['base', 'base-sepolia', 'optimism', 'optimism-sepolia'].includes(id);
/** Whether payouts of a network may run at all: enabled in the file and, on the production network, opened by the separate switch too. */
export const payoutsOpen = (config: Pick<ChainGatewayConfig, 'mainnetPayouts'>, network: ChainNetwork) => !!network.payout?.enabled
  && (TEST_CHAIN_IDS.has(network.chainId) || (isMainnetPayout(network) && config.mainnetPayouts === true));
/** The chain part of MistTrack's coin parameter (USDC-Base, USDT-ERC20...); a test network is scored as its main network. */
export const MISTTRACK_CHAIN: Readonly<Record<string, string>> = {
  base: 'Base', 'base-sepolia': 'Base', ethereum: 'ERC20', 'ethereum-sepolia': 'ERC20', arbitrum: 'Arbitrum', 'arbitrum-sepolia': 'Arbitrum',
  polygon: 'Polygon', 'polygon-amoy': 'Polygon', bnb: 'BEP20', 'bnb-testnet': 'BEP20', optimism: 'Optimism', 'optimism-sepolia': 'Optimism',
  avalanche: 'Avalanche', 'avalanche-fuji': 'Avalanche', tron: 'TRC20', 'tron-nile': 'TRC20',
};
export const ZERO_ADDRESS = '0x' + '0'.repeat(40);
/** The longest delay of a Safe payout module the settings accept, in seconds (30 days): a delay in milliseconds by mistake is refused. */
const SAFE_DELAY_MAX = 30 * 86_400;
const SWEEP_KEYS = ['batchUsd', 'enabled', 'l1Fee', 'lowGasBalance', 'maxAddresses', 'maxFeeGwei', 'maxFeeShareBps', 'maxWaitHours', 'minTipGwei',
  'nativeUsd', 'treasury', 'txType'];
const PAYOUT_KEYS = ['autoApproveUnits', 'casinoDailyUnits', 'enabled', 'lowGasBalance', 'maxFeeGwei', 'maxUnits', 'minTipGwei', 'minUnits', 'playerDailyUnits',
  'risk', 'riskReviewScore', 'treasury', 'txType'];
// Safe mode adds one key, safe: { module, delay }.
const SAFE_PAYOUT_KEYS = [...PAYOUT_KEYS, 'safe'].sort();
// TRON has one price, of energy, and no choice of a transaction type; the casino wallet is the vault of the network itself.
const TRON_SWEEP_KEYS = ['batchUsd', 'enabled', 'lowGasBalance', 'maxAddresses', 'maxEnergySun', 'maxFeeShareBps', 'maxWaitHours', 'nativeUsd'];
const TRON_PAYOUT_KEYS = ['autoApproveUnits', 'casinoDailyUnits', 'enabled', 'lowGasBalance', 'maxEnergySun', 'maxUnits', 'minUnits', 'playerDailyUnits',
  'risk', 'riskReviewScore', 'vaultDelay'];
/** A block of TRON may work 80 ms on one transaction, so a sweep there takes fewer addresses, and a log request there spans at most 5 000 blocks. */
const TRON_SWEEP_ADDRESSES = 20, TRON_BLOCK_RANGE = 5000;
/** The highest price of a unit of energy in the settings, in sun; the network itself decides on the price (getEnergyFee, 100 on 25.12.2026). */
const ENERGY_SUN = /^[1-9][0-9]{0,3}$/;
const DEPOSIT_RISK_KEYS = 'holdScore,mode';
const TURNKEY_KEYS = 'apiPublicKey,organizationId,signWith,userId';
const TURNKEY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GWEI = /^(0|[1-9][0-9]{0,4})([.][0-9]{1,9})?$/, NATIVE = /^(0|[1-9][0-9]{0,3})([.][0-9]{1,18})?$/;

/**
 * Whether deposits of a network may go without the risk check: test chain ids, and the local test chain 31337 that MistTrack cannot
 * score (the same networks bindLedgerEnvironment counts as test ones).
 */
export const depositRiskSkippable = (id: string, chainId: number) => TEST_CHAIN_IDS.has(chainId) || (id === 'local' && chainId === 31337);

// Historical deposits may contain only the network name. New settings must supply a chain id.
export function isTestNetwork(id: string, chainId?: number): boolean {
  if (id === 'local') return chainId === undefined || chainId === 84532 || chainId === 31337;
  return TESTNET_IDS.has(id) && (chainId === undefined || TESTNET_IDS.get(id) === chainId);
}

/** An address of a network from the settings: T... or 0x on TRON, 0x elsewhere. Null for anything that is not one. */
const networkAddress = (chainId: number, value: unknown) => typeof value !== 'string' ? null
  : /^0x[0-9a-fA-F]{40}$/.test(value) ? normalizeAddress(value) : isTronChain(chainId) ? readTronAddress(value) : null;

// The parser below also covers networks and coins used in offline tests. Only this policy of the payment service determines what may share
// the player ledger.
export function paymentGatewayConfig(env: NodeJS.ProcessEnv = process.env, readFile?: (path: string) => string): ChainGatewayConfig {
  const config = chainGatewayConfig(env, readFile);
  const trial = env.CHAIN_GATEWAY_TEST_NETWORK_ENABLED ?? 'false';
  if (!['true', 'false'].includes(trial)) throw new Error('Invalid CHAIN_GATEWAY_TEST_NETWORK_ENABLED');
  if (!config.enabled) return config;
  const { networks } = config;
  const testMode = env.NODE_ENV === 'development' || env.NODE_ENV === 'test';
  if (testMode && networks.every(n => isTestNetwork(n.id, n.chainId))) return config;

  if (trial === 'true') return testNetworkOnServer(config);
  if (!networks.every(n => { const coin = mainnetToken(n.id, n.chainId); return !!coin && n.tokens.length === 1 && isMainnetToken(coin, n.tokens[0]); })) {
    throw new Error('Only the approved coin of a production network is allowed in the payment service: native USDC on Base, and USDT on '
      + 'Ethereum, Optimism, BNB Chain, Polygon, Arbitrum, Avalanche and TRON');
  }
  return config;
}

/** The production network a test network stands in for: MistTrack names both the same. Undefined for local and any other network. */
const testedNetwork = (id: string, chainId: number): MainnetToken | undefined => TESTNET_IDS.get(id) === chainId
  ? MAINNET_TOKENS[Object.keys(MAINNET_TOKENS).find(main => MISTTRACK_CHAIN[main] === MISTTRACK_CHAIN[id])!] : undefined;
/**
 * CHAIN_GATEWAY_TEST_NETWORK_ENABLED: the deployed service on test coins, so the owner tries every operation on the site itself before any
 * real money. Off unless true, and never together with real money: only public test networks, each with one coin of the kind its production
 * network has (USDC on Base Sepolia, USDT elsewhere), only the accounts of the owner's list, and the database keeps that it held test coins
 * and refuses real money for good (ledger-environment.ts).
 */
function testNetworkOnServer(config: ChainGatewayConfig): ChainGatewayConfig {
  for (const { id, chainId, tokens } of config.networks) {
    const coin = testedNetwork(id, chainId);
    if (!coin) throw new Error('CHAIN_GATEWAY_TEST_NETWORK_ENABLED allows only public test networks, not ' + id);
    if (tokens.length !== 1 || tokens[0].symbol !== coin.symbol || tokens[0].decimals !== coin.decimals) {
      throw new Error(`CHAIN_GATEWAY_TEST_NETWORK_ENABLED allows only one ${coin.symbol} with ${coin.decimals} decimals on ${id}`);
    }
  }
  if (config.mainnetPayouts) throw new Error('CHAIN_GATEWAY_TEST_NETWORK_ENABLED never runs together with CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED');
  if (!config.trialAccountIds) throw new Error('CHAIN_GATEWAY_TEST_NETWORK_ENABLED needs CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS');
  return config;
}

export function chainGatewayConfig(env: NodeJS.ProcessEnv = process.env, readFile = (path: string) => readFileSync(path, 'utf8')): ChainGatewayConfig {
  const secret = (name: string) => env[name + '_FILE'] ? readFile(env[name + '_FILE']!).trim() : env[name]?.trim() ?? '';
  const flag = env.CHAIN_GATEWAY_ENABLED ?? 'false';
  if (!['true', 'false'].includes(flag)) throw new Error('Invalid CHAIN_GATEWAY_ENABLED');
  const enabled = flag === 'true';
  const trial = env.CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS?.trim();
  const trialAccountIds = trial ? trial.split(',').map(id => id.trim()) : undefined;
  if (trialAccountIds && !trialAccountIds.every(gameAccountId)) throw new Error('Invalid CHAIN_GATEWAY_TRIAL_ACCOUNT_IDS');
  const min = env.CHAIN_GATEWAY_MIN_DEPOSIT_UNITS ?? '1000000';
  if (!/^[1-9]\d{0,12}$/.test(min)) throw new Error('Invalid CHAIN_GATEWAY_MIN_DEPOSIT_UNITS');
  const games = env.CHAIN_GATEWAY_GAMES_ENABLED ?? 'false';
  if (!['true', 'false'].includes(games)) throw new Error('Invalid CHAIN_GATEWAY_GAMES_ENABLED');
  // The payout block of the production network alone pays nobody: the owner opens it here once everything else is checked (payouts.ts, block).
  const mainnet = env.CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED ?? 'false';
  if (!['true', 'false'].includes(mainnet)) throw new Error('Invalid CHAIN_GATEWAY_MAINNET_PAYOUTS_ENABLED');
  if (!enabled) return { enabled, trialAccountIds, minDepositUnits: BigInt(min), networks: [] };
  const autoApprove = env.CHAIN_GATEWAY_AUTO_APPROVE_ENABLED ?? 'false';
  if (!['true', 'false'].includes(autoApprove)) throw new Error('Invalid CHAIN_GATEWAY_AUTO_APPROVE_ENABLED');
  const autoWriteOff = env.CHAIN_GATEWAY_AUTO_WRITE_OFF_ENABLED ?? 'true';
  if (!['true', 'false'].includes(autoWriteOff)) throw new Error('Invalid CHAIN_GATEWAY_AUTO_WRITE_OFF_ENABLED');
  if (!env.CHAIN_GATEWAY_CONFIG_FILE) throw new Error('CHAIN_GATEWAY_CONFIG_FILE is required when the gateway is enabled');
  const file = JSON.parse(readFile(env.CHAIN_GATEWAY_CONFIG_FILE)) as { networks?: unknown; gasPayer?: unknown; playerDailyWithdrawals?: unknown;
    mistTrackDailyRequests?: unknown; turnkey?: unknown; signingServer?: unknown; payoutSigner?: unknown; telegram?: unknown; sanctions?: unknown };
  if (!Array.isArray(file.networks) || !file.networks.length) throw new Error('Chain gateway config has no networks');
  // The number of payouts per account in 24 hours comes from this file only, like every other limit; no value is built in.
  const withdrawals = file.playerDailyWithdrawals;
  if (withdrawals !== undefined && (typeof withdrawals !== 'number' || !Number.isSafeInteger(withdrawals) || withdrawals < 1)) {
    throw new Error('Invalid playerDailyWithdrawals');
  }
  // The daily number of MistTrack requests of the deposit check comes from this file only, like every other limit.
  const riskRequests = file.mistTrackDailyRequests;
  if (riskRequests !== undefined && (typeof riskRequests !== 'number' || !Number.isSafeInteger(riskRequests) || riskRequests < 1)) {
    throw new Error('Invalid mistTrackDailyRequests');
  }
  let gasPayer: string | undefined;
  if (file.gasPayer !== undefined) {
    if (typeof file.gasPayer !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(file.gasPayer)) throw new Error('Invalid gasPayer');
    gasPayer = normalizeAddress(file.gasPayer);
    if (gasPayer === ZERO_ADDRESS) throw new Error('Invalid gasPayer');
  }
  const turnkey = file.turnkey === undefined ? undefined : turnkeySettings(file.turnkey);
  const signingServer = file.signingServer === undefined ? undefined : signingServerSettings(file.signingServer);
  const payoutSigner = chosenSigner(file.payoutSigner, turnkey, signingServer, gasPayer);
  const telegram = file.telegram === undefined ? undefined : telegramSettings(file.telegram);
  const sanctions = file.sanctions === undefined ? undefined : sanctionsSettings(file.sanctions);
  const networks = file.networks.map(raw => network(raw, secret, gasPayer));
  if (new Set(networks.map(n => n.id)).size !== networks.length) throw new Error('Duplicate chain gateway network');
  const sweeping = networks.filter(n => n.sweep);
  if (sweeping.length && !gasPayer) throw new Error('gasPayer is required when a network has sweep settings');
  // One key pays on every sweeping network while each chain keeps its own nonce, so two networks must never be one chain.
  const chainIds = new Set<number>();
  for (const n of sweeping) {
    if (chainIds.has(n.chainId)) throw new Error('Two sweeping networks share chain id ' + n.chainId);
    chainIds.add(n.chainId);
  }
  // The casino wallet's nonces are counted per chain: two payout networks must never be one chain.
  const payoutChains = new Set<number>();
  for (const n of networks.filter(n => n.payout)) {
    if (payoutChains.has(n.chainId)) throw new Error('Two payout networks share chain id ' + n.chainId);
    payoutChains.add(n.chainId);
  }
  // Checked after the networks, so a payout block on a production chain id is refused for that reason first.
  if (withdrawals === undefined && file.networks.some(n => (n as Record<string, unknown> | null)?.payout !== undefined)) {
    throw new Error('playerDailyWithdrawals is required when a network has payout settings');
  }
  if (riskRequests === undefined && networks.some(n => n.depositRisk.mode === 'misttrack')) {
    throw new Error('mistTrackDailyRequests is required when a network checks deposits with MistTrack (depositRisk.mode misttrack)');
  }
  // Money that went into the games must have a way out. Without any payout block the settings are wrong; while every block is switched off or
  // refused, or the production network is closed by its switch, deposits only stay in the cashier: closing payouts must never keep the service
  // from starting, for it still follows what was sent and credits what arrives.
  if (games === 'true' && !networks.some(n => n.payout || n.payoutError)) throw new Error('CHAIN_GATEWAY_GAMES_ENABLED needs a network with payouts');
  return { enabled, games: games === 'true' && networks.some(n => payoutsOpen({ mainnetPayouts: mainnet === 'true' }, n)), autoApproveEnabled: autoApprove === 'true', autoWriteOff: autoWriteOff === 'true', mainnetPayouts: mainnet === 'true', trialAccountIds, minDepositUnits: BigInt(min), networks, ...(gasPayer ? { gasPayer } : {}),
    ...(withdrawals === undefined ? {} : { playerDailyWithdrawals: withdrawals as number }),
    ...(riskRequests === undefined ? {} : { mistTrackDailyRequests: riskRequests as number }), ...(turnkey ? { turnkey } : {}),
    ...(signingServer ? { signingServer } : {}), ...(payoutSigner ? { payoutSigner } : {}), ...(telegram ? { telegram } : {}), ...(sanctions ? { sanctions } : {}) };
}

/** The sanctions block of the gateway file: exactly lists and maxAgeHours. Less than a day stops payouts over one outage, more than two weeks is no
 * check. ofac is always among the lists: the UK list names a handful of addresses. */
export function sanctionsSettings(raw: unknown): ChainSanctionsSettings {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).sort().join(',') === 'lists,maxAgeHours' ? raw as Record<string, unknown> : {};
  const lists = value.lists, hours = value.maxAgeHours, known: readonly unknown[] = CHAIN_SANCTIONS_LISTS;
  if (!Array.isArray(lists) || !lists.length || new Set(lists).size !== lists.length || !lists.every(id => known.includes(id)) || !lists.includes('ofac')
    || typeof hours !== 'number' || !Number.isSafeInteger(hours) || hours < 24 || hours > 336) {
    throw new Error('Invalid sanctions settings: expected { "lists": ["ofac", "uk"] or ["ofac"], "maxAgeHours": <24 to 336> }');
  }
  return { lists: lists as ChainSanctionsListId[], maxAgeHours: hours };
}

/** The telegram block of the gateway file: exactly chatId, a private chat (groups and channels have negative numbers or names). */
export function telegramSettings(raw: unknown): ChainTelegramSettings {
  const chatId = raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).join(',') === 'chatId' ? (raw as { chatId: unknown }).chatId : undefined;
  if (typeof chatId !== 'string' || !/^[1-9]\d{4,15}$/.test(chatId)) {
    throw new Error('Invalid telegram settings: expected { "chatId": "<the number of the owner\'s private chat>" }');
  }
  return { chatId };
}

/**
 * The turnkey block of the gateway file: exactly apiPublicKey, organizationId, signWith and userId. Identifiers in lower case as Turnkey
 * writes them; signWith in lower case or as its exact EIP-55 form. Also read by scripts/crypto-gateway/turnkey-check.ts.
 */
export function turnkeySettings(raw: unknown): ChainTurnkeySettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).sort().join(',') !== TURNKEY_KEYS) {
    throw new Error('Invalid turnkey settings: expected exactly apiPublicKey, organizationId, signWith and userId');
  }
  const s = raw as Record<string, unknown>;
  if (typeof s.organizationId !== 'string' || !TURNKEY_UUID.test(s.organizationId)) throw new Error('Invalid turnkey.organizationId');
  if (typeof s.userId !== 'string' || !TURNKEY_UUID.test(s.userId)) throw new Error('Invalid turnkey.userId');
  if (typeof s.apiPublicKey !== 'string' || !/^0[23][0-9a-f]{64}$/.test(s.apiPublicKey)) throw new Error('Invalid turnkey.apiPublicKey');
  const signWith = s.signWith;
  if (typeof signWith !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(signWith)) throw new Error('Invalid turnkey.signWith');
  const lower = normalizeAddress(signWith);
  if (lower === ZERO_ADDRESS || (signWith !== lower && checksumAddress(lower) !== signWith)) throw new Error('Invalid turnkey.signWith');
  return { organizationId: s.organizationId, userId: s.userId, apiPublicKey: s.apiPublicKey, signWith: lower };
}

/**
 * The signingServer block of the gateway file: exactly address and url. The url is an origin only (no path, user, query or fragment):
 * https, or plain http to this computer or to a name without dots (a service of the same Docker network), where nothing leaves the host.
 * Requests carry no secret and answers no key, but over an open network the amounts and the recipients would show.
 */
export function signingServerSettings(raw: unknown): ChainSigningServerSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).sort().join(',') !== 'address,url') {
    throw new Error('Invalid signingServer settings: expected exactly address and url');
  }
  const s = raw as Record<string, unknown>;
  if (typeof s.address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(s.address)) throw new Error('Invalid signingServer.address');
  const address = normalizeAddress(s.address);
  if (address === ZERO_ADDRESS || (s.address !== address && checksumAddress(address) !== s.address)) throw new Error('Invalid signingServer.address');
  let url: URL | undefined;
  try { url = typeof s.url === 'string' ? new URL(s.url) : undefined; } catch { /* refused below */ }
  const near = !!url && (['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || /^[a-z][a-z0-9_-]*$/.test(url.hostname));
  if (!url || (s.url !== url.origin && s.url !== url.origin + '/') || !(url.protocol === 'https:' || (url.protocol === 'http:' && near))) {
    throw new Error('Invalid signingServer.url: give an https origin, or an http one of this computer or of a Docker service');
  }
  return { url: url.origin, address };
}

/**
 * The signer payouts use now. With a reserve server in the file the choice is written out, so nobody has to guess which key signs; the two
 * keys must differ, or taking one away from the module would take both.
 */
function chosenSigner(raw: unknown, turnkey: ChainTurnkeySettings | undefined, server: ChainSigningServerSettings | undefined, gasPayer: string | undefined):
  ChainRemoteSigner | undefined {
  if (raw !== undefined && raw !== 'turnkey' && raw !== 'server') throw new Error('Invalid payoutSigner: give "turnkey" or "server"');
  if (server && raw === undefined) throw new Error('payoutSigner is required with signingServer: give "turnkey" or "server"');
  if (raw === 'server' && !server) throw new Error('payoutSigner "server" needs the signingServer settings');
  if (raw === 'turnkey' && !turnkey) throw new Error('payoutSigner "turnkey" needs the turnkey settings');
  if (server && server.address === turnkey?.signWith) throw new Error('signingServer.address must not be the key of Turnkey (turnkey.signWith)');
  if (server && server.address === gasPayer) throw new Error('signingServer.address must not be gasPayer');
  return raw ?? (turnkey ? 'turnkey' : undefined);
}

function network(raw: unknown, secret: (name: string) => string, gasPayer: string | undefined): ChainNetwork {
  const n = raw as Record<string, unknown>;
  const id = String(n?.id ?? '');
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(id)) throw new Error('Invalid chain gateway network id');
  if (!Object.hasOwn(SCREENED, id) && !TESTNET_IDS.has(id) && id !== 'local') throw new Error('Network ' + id + ' is not supported by address screening');
  const int = (key: string, min: number, max: number) => {
    const value = n[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error('Invalid ' + key + ' for ' + id);
    return value;
  };
  // Seconds per block may be fractional: Arbitrum makes about four blocks a second, BNB Chain more than one.
  // The search and the daily pass count blocks from it, so a rounded-up value would search a shorter time than the cashier says.
  const blockTime = (value: unknown) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.1 || value > 60) throw new Error('Invalid blockSeconds for ' + id);
    return value;
  };
  const chainId = int('chainId', 1, 2 ** 40), tron = isTronChain(chainId);
  // The addresses and transactions of TRON are its own, so there the id and the chain id must be one network.
  if (tron ? networkOfChain(chainId) !== id : id === 'tron' || id === 'tron-nile') throw new Error('Invalid chainId for ' + id);
  const at = (key: string, value: unknown) => networkAddress(chainId, value) ?? (() => { throw new Error(tron ? 'Invalid ' + key + ' for ' + id : 'Invalid EVM address'); })();
  const tokens = (Array.isArray(n.tokens) ? n.tokens : []).map(t => {
    const token = t as Record<string, unknown>;
    const symbol = token.symbol as ChainTokenSymbol;
    if (!['USDC', 'USDT', 'EURC'].includes(symbol)) throw new Error('Unsupported token on ' + id);
    // EURC would need a EUR/USD rate for the USD ledger; it stays off until the owner chooses a rate source.
    if (symbol === 'EURC') throw new Error('EURC is disabled until a EUR/USD rate source is chosen');
    if (SCREENED[id] && !SCREENED[id].includes(symbol)) throw new Error(symbol + ' on ' + id + ' cannot be screened');
    if (token.decimals !== 6 && token.decimals !== 18) throw new Error('Unsupported decimals for ' + symbol + ' on ' + id);
    // The issuer blacklist read before a payout; without it the token is not paid out. Skipping it is for test networks only.
    const blacklist = token.blacklist;
    if (blacklist !== undefined && !['usdt', 'circle', 'blocked', 'absent', 'none'].includes(blacklist as string)) throw new Error('Invalid blacklist for ' + symbol + ' on ' + id);
    if (blacklist === 'none' && !TEST_CHAIN_IDS.has(chainId)) throw new Error('blacklist none for ' + symbol + ' on ' + id + ' is allowed only on test chain ids');
    const read = { symbol, contract: at('contract of ' + symbol, token.contract), decimals: token.decimals, currency: 'USD',
      ...(blacklist === undefined ? {} : { blacklist }) } as ChainToken;
    // Going without the check is no choice of the settings: only a coin known to keep no list may say so.
    const coin = mainnetToken(id, chainId);
    if (blacklist === 'absent' && !(coin?.blacklist === 'absent' && isMainnetToken(coin, read))) {
      throw new Error('blacklist absent for ' + symbol + ' on ' + id + ' is allowed only for the USDT of BNB Chain');
    }
    return read;
  });
  if (!tokens.length || new Set(tokens.map(t => t.contract)).size !== tokens.length || new Set(tokens.map(t => t.symbol)).size !== tokens.length) {
    throw new Error('Invalid token list for ' + id);
  }
  const key = 'CHAIN_GATEWAY_RPC_' + id.toUpperCase().replace(/-/g, '_');
  const primaryRpc = secret(key + '_PRIMARY'), secondaryRpc = secret(key + '_SECONDARY');
  const primarySpareRpc = secret(key + '_PRIMARY_SPARE') || undefined, secondarySpareRpc = secret(key + '_SECONDARY_SPARE') || undefined;
  const spares = [primarySpareRpc, secondarySpareRpc].filter(url => url !== undefined);
  for (const url of [primaryRpc, secondaryRpc, ...spares]) {
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error('Missing or invalid provider URL for ' + id); }
    if (parsed.protocol !== 'https:' && !(id === 'local' && parsed.protocol === 'http:')) throw new Error('Provider URL for ' + id + ' must use https');
    // The name of the request is put behind the address of the node, so nothing may follow it there; a key goes behind a # (tron-rpc.ts).
    if (tron && parsed.search) throw new Error('Provider URL for ' + id + ' must have no query');
  }
  if (new URL(primaryRpc).host === new URL(secondaryRpc).host) throw new Error('Primary and secondary providers for ' + id + ' must differ');
  if (new Set([primaryRpc, secondaryRpc, ...spares].map(url => new URL(url).host)).size !== 2 + spares.length) {
    throw new Error('Every spare provider for ' + id + ' must differ from the other providers of the network');
  }
  const budget = n.dailyRequestBudget as Record<string, unknown> | undefined;
  if (!budget || typeof budget !== 'object' || Array.isArray(budget) || Object.keys(budget).sort().join(',') !== 'primary,secondary'
    || !(['primary', 'secondary'] as const).every(r => Number.isInteger(budget[r]) && (budget[r] as number) >= 1000 && (budget[r] as number) <= 100_000_000)) {
    throw new Error('Invalid dailyRequestBudget for ' + id);
  }
  const factory = at('factory', n.factory);
  // On TRON the deposit addresses depend on the vault too, so the network names it even without sweeps and payouts.
  if (!tron && n.treasury !== undefined) throw new Error('The treasury of ' + id + ' belongs into its sweep and payout settings');
  const treasury = tron ? at('treasury', n.treasury) : undefined;
  if (treasury !== undefined && [ZERO_ADDRESS, factory, gasPayer, ...tokens.map(t => t.contract)].includes(treasury)) throw new Error('Invalid treasury for ' + id);
  const maxBlockRange = int('maxBlockRange', 10, tron ? TRON_BLOCK_RANGE : 100000);
  const sweep = n.sweep === undefined ? undefined : sweepSettings(id, n.sweep, factory, gasPayer, treasury);
  // Payouts run on test chain ids and on the networks of MAINNET_TOKENS. There payoutSettings requires the Safe payout module with the owner's
  // limits (owner decision of 17.12.2026), and payouts.ts a remote signer: a key file signs on test networks only.
  if (n.payout !== undefined && !TEST_CHAIN_IDS.has(chainId) && !isMainnetPayout({ id, chainId })) {
    throw new Error(`Payouts on ${id} (chain id ${chainId}) are not approved: they are allowed from a Safe with the payout module on `
      + Object.entries(MAINNET_TOKENS).map(([name, coin]) => `${name} (${coin.chainId})`).join(', ') + ', and on test chain ids ' + [...TEST_CHAIN_IDS].join(', '));
  }
  const depositRisk = depositRiskSettings(id, chainId, n.depositRisk);
  // Like depositRisk, a fault here stops the start: crediting earlier than the owner chose is never a fallback.
  if (n.creditAt !== undefined && n.creditAt !== 'safe' && n.creditAt !== 'finalized') {
    throw new Error('Invalid creditAt for ' + id + ': give "safe" or "finalized"');
  }
  if (n.creditAt === 'safe' && !SAFE_CREDIT_NETWORKS.includes(id)) {
    throw new Error('creditAt safe for ' + id + ' is allowed only on ' + SAFE_CREDIT_NETWORKS.join(', '));
  }
  const creditAt = n.creditAt as ChainCreditStage | undefined;
  // An invalid payout block turns payouts off on this network and says why, instead of stopping deposits and sweeps.
  let payout: ChainPayoutSettings | undefined, payoutError: string | undefined;
  if (n.payout !== undefined) {
    try { payout = payoutSettings(id, chainId, n.payout, factory, gasPayer, sweep, tokens, treasury); }
    catch (error) { payoutError = (error as Error).message; }
  }
  return {
    id, name: String(n.name ?? '').trim().slice(0, 40) || id, chainId, factory,
    blockSeconds: blockTime(n.blockSeconds), maxBlockRange, lookbackSeconds: int('lookbackSeconds', 60, 86400),
    ...(treasury ? { treasury } : {}), tokens, primaryRpc, secondaryRpc, ...(primarySpareRpc ? { primarySpareRpc } : {}), ...(secondarySpareRpc ? { secondarySpareRpc } : {}),
    dailyRequestBudget: { primary: budget.primary as number, secondary: budget.secondary as number }, depositRisk,
    ...(creditAt ? { creditAt } : {}), ...(sweep ? { sweep } : {}), ...(payout ? { payout } : {}), ...(payoutError ? { payoutError } : {}),
  };
}

/**
 * The deposit risk block of one network: exactly mode and holdScore, no defaults. Unlike a payout block, a fault here stops the start:
 * deposits are credited on every network, and none may be credited without the check the owner chose.
 */
function depositRiskSettings(id: string, chainId: number, raw: unknown): ChainDepositRisk {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).sort().join(',') !== DEPOSIT_RISK_KEYS) {
    throw new Error('Invalid depositRisk for ' + id + ': give { "mode": "misttrack", "holdScore": 1..100 }');
  }
  const s = raw as Record<string, unknown>;
  if (s.mode !== 'misttrack' && s.mode !== 'testnet-skip') throw new Error('Invalid depositRisk.mode for ' + id);
  // MistTrack scores only the networks it lists; going without the check is for test networks only.
  if (s.mode === 'misttrack' && !MISTTRACK_CHAIN[id]) throw new Error('Invalid depositRisk.mode for ' + id + ': MistTrack does not score this network');
  if (s.mode === 'testnet-skip' && !depositRiskSkippable(id, chainId)) {
    throw new Error('depositRisk.mode testnet-skip for ' + id + ' is allowed only on test chain ids');
  }
  const score = s.holdScore;
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 1 || score > 100) throw new Error('Invalid depositRisk.holdScore for ' + id);
  return { mode: s.mode, holdScore: score };
}

/** Tokens of a network that can be paid out: in dollars and with a blacklist check set. */
export const payoutTokens = (network: ChainNetwork) => network.tokens.filter(t => t.currency === 'USD' && t.blacklist !== undefined);

/**
 * The payout block of one network: exactly the thirteen keys, and safe as the fourteenth in Safe mode, no defaults. Ledger amounts are
 * strings of whole units (six decimals of USD), so 10 USD is "10000000". Any fault refuses the whole block: payouts are then off on this
 * network. On TRON exactly the eleven keys of TRON_PAYOUT_KEYS: the vault of the network is the treasury and the module, its delay is vaultDelay.
 */
function payoutSettings(id: string, chainId: number, raw: unknown, factory: string, gasPayer: string | undefined, sweep: ChainSweepSettings | undefined,
  tokens: ChainToken[], vault: string | undefined): ChainPayoutSettings {
  const keys = raw && typeof raw === 'object' && !Array.isArray(raw) ? Object.keys(raw).sort().join(',') : null;
  if (vault ? keys !== TRON_PAYOUT_KEYS.join(',') : keys !== PAYOUT_KEYS.join(',') && keys !== SAFE_PAYOUT_KEYS.join(',')) {
    throw new Error('Invalid payout settings for ' + id);
  }
  const given = raw as Record<string, unknown>;
  const s = vault ? { ...given, treasury: vault, txType: 'tron', safe: { module: vault, delay: given.vaultDelay } } as Record<string, unknown> : given;
  const fail = (key: string): never => { throw new Error('Invalid payout.' + key + ' for ' + id); };
  const units = (key: string, min: bigint) => {
    const value = s[key];
    if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,12})$/.test(value)) return fail(key);
    const parsed = BigInt(value);
    return parsed >= min && parsed <= 1_000_000_000_000n ? parsed : fail(key);
  };
  const decimal = (key: string, pattern: RegExp, scale: number, min: bigint, max: bigint) => {
    const value = s[key];
    if (typeof value !== 'string' || !pattern.test(value)) return fail(key);
    const [whole, fraction = ''] = value.split('.');
    const scaled = BigInt(whole) * 10n ** BigInt(scale) + BigInt(fraction.padEnd(scale, '0') || '0');
    return scaled >= min && scaled <= max ? scaled : fail(key);
  };
  if (typeof s.enabled !== 'boolean') fail('enabled');
  let treasury = '';
  if (typeof s.treasury !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(s.treasury)) fail('treasury');
  else treasury = normalizeAddress(s.treasury);
  // One casino wallet per network: the sweep sends money there, the factory fixed it, and payouts leave from it.
  if (treasury === ZERO_ADDRESS || treasury === factory || treasury === gasPayer || (sweep && sweep.treasury !== treasury)) fail('treasury');
  // A cent at least; one payout within the daily limit of a player, which is within that of the casino.
  const minUnits = units('minUnits', 10_000n), maxUnits = units('maxUnits', 10_000n);
  const playerDailyUnits = units('playerDailyUnits', 10_000n), casinoDailyUnits = units('casinoDailyUnits', 10_000n);
  if (maxUnits < minUnits) fail('maxUnits');
  if (playerDailyUnits < maxUnits) fail('playerDailyUnits');
  if (casinoDailyUnits < playerDailyUnits) fail('casinoDailyUnits');
  const autoApproveUnits = units('autoApproveUnits', 0n);
  if (autoApproveUnits > maxUnits) fail('autoApproveUnits');
  const score = s.riskReviewScore;
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 1 || score > 100) fail('riskReviewScore');
  if (s.risk !== 'misttrack' && s.risk !== 'testnet-skip') fail('risk');
  // MistTrack scores only the networks it lists; skipping the risk check is for test networks only.
  if (s.risk === 'misttrack' && !MISTTRACK_CHAIN[id]) fail('risk');
  if (s.risk === 'testnet-skip' && !TEST_CHAIN_IDS.has(chainId)) fail('risk');
  if (!vault && s.txType !== 'eip1559' && s.txType !== 'legacy') fail('txType');
  const maxFeeWei = vault ? decimal('maxEnergySun', ENERGY_SUN, 12, SUN, 10_000n * SUN) : decimal('maxFeeGwei', GWEI, 9, 1n, 10_000n * 10n ** 9n);
  const minTipWei = vault ? 0n : decimal('minTipGwei', GWEI, 9, 0n, maxFeeWei);
  const lowGasWei = decimal('lowGasBalance', NATIVE, 18, 1n, 1000n * 10n ** 18n);
  if (!tokens.some(t => t.currency === 'USD' && t.blacklist !== undefined)) throw new Error('No token of ' + id + ' has a blacklist check for payouts');
  const safe = s.safe === undefined ? undefined : payoutSafe(id, chainId, s, treasury, factory, gasPayer, tokens, autoApproveUnits);
  if (!safe && !TEST_CHAIN_IDS.has(chainId)) throw new Error('Invalid payout.safe for ' + id + ': players are paid only from a Safe with the payout module here');
  return {
    enabled: s.enabled as boolean, treasury, minUnits, maxUnits, playerDailyUnits, casinoDailyUnits, autoApproveUnits, riskReviewScore: score as number,
    risk: s.risk as ChainPayoutSettings['risk'], txType: s.txType as ChainPayoutSettings['txType'], maxFeeWei, minTipWei, lowGasWei, symbol: NATIVE_SYMBOL[id],
    ...(safe ? { safe } : {}),
  };
}

/**
 * The safe key of a payout block: exactly { module, delay }, the address of the payout module v3 of this network's Safe (the treasury) and
 * the delay in seconds it was deployed with (a positive whole number, at most 30 days). The module pays from the Safe within limits it
 * keeps itself, so it is allowed only where the module may be deployed and the gateway checks it: the networks of MAINNET_TOKENS with exactly
 * their coin, and test chain ids with one coin; eip1559, and the owner approving every payout. Whether the module, its delay, the Safe and
 * the payout key really fit together is read on chain before anything is signed (payouts.ts, checkSafe).
 */
function payoutSafe(id: string, chainId: number, s: Record<string, unknown>, treasury: string, factory: string, gasPayer: string | undefined,
  tokens: ChainToken[], autoApproveUnits: bigint): ChainPayoutSafe {
  const tron = isTronChain(chainId);
  const fail = (reason: string): never => { throw new Error((tron ? 'Invalid payout for ' : 'Invalid payout.safe for ') + id + ': ' + reason); };
  const raw = s.safe;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).sort().join(',') !== 'delay,module') {
    fail('give { "module": "0x...", "delay": <seconds> }');
  }
  const { module, delay } = raw as Record<string, unknown>;
  if (typeof module !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(module)) fail('module is not an address');
  const address = normalizeAddress(module as string);
  if (address !== module && checksumAddress(address) !== module) fail('module is not an address');
  const payable = payoutTokens({ tokens } as ChainNetwork);
  const coin = mainnetToken(id, chainId);
  if (!TEST_CHAIN_IDS.has(chainId) && !coin) fail('allowed only on ' + Object.keys(MAINNET_TOKENS).join(', ') + ' and on test chain ids');
  // The vault of TRON was compared with the others when the network was read.
  if (!tron && new Set([ZERO_ADDRESS, treasury, factory, gasPayer, ...tokens.map(t => t.contract)]).has(address)) fail('module is another address of the network');
  if (!tron && s.txType !== 'eip1559') fail('txType must be eip1559');
  if (payable.length !== 1) fail('the module pays one coin: exactly one token of the network may have a blacklist');
  if (coin && !isMainnetToken(coin, payable[0])) fail(`the coin must be the ${coin.symbol} ${coin.contract} with ${coin.decimals} decimals and blacklist ${coin.blacklist}`);
  if (autoApproveUnits !== 0n) fail('autoApproveUnits must be "0": the owner approves every payout');
  // A JSON number of whole seconds, never a string, a fraction or zero; 30 days at most, far above any delay the owner would wait.
  if (typeof delay !== 'number' || !Number.isSafeInteger(delay) || delay < 1 || delay > SAFE_DELAY_MAX) fail((tron ? 'vaultDelay' : 'delay') + ' must be whole seconds from 1 to 2592000');
  return { module: address, delay: delay as number };
}

/** The sweep block of one network: exactly the twelve keys, no defaults; on TRON (`vault`: its treasury) exactly the eight of TRON_SWEEP_KEYS. */
function sweepSettings(id: string, raw: unknown, factory: string, gasPayer: string | undefined, vault: string | undefined): ChainSweepSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).sort().join(',') !== (vault ? TRON_SWEEP_KEYS : SWEEP_KEYS).join(',')) {
    throw new Error('Invalid sweep settings for ' + id);
  }
  const s = vault ? { ...raw, treasury: vault, txType: 'tron', l1Fee: 'tron' } as Record<string, unknown> : raw as Record<string, unknown>;
  const fail = (key: string): never => { throw new Error('Invalid sweep.' + key + ' for ' + id); };
  const int = (key: string, min: number, max: number) => {
    const value = s[key];
    return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fail(key);
  };
  // A decimal string scaled to an integer number of the smallest unit; the pattern limits the digits.
  const decimal = (key: string, pattern: RegExp, scale: number, min: bigint, max: bigint) => {
    const value = s[key];
    if (typeof value !== 'string' || !pattern.test(value)) return fail(key);
    const [whole, fraction = ''] = value.split('.');
    const scaled = BigInt(whole) * 10n ** BigInt(scale) + BigInt(fraction.padEnd(scale, '0') || '0');
    return scaled >= min && scaled <= max ? scaled : fail(key);
  };
  const gwei = GWEI;
  if (typeof s.enabled !== 'boolean') fail('enabled');
  let treasury = '';
  if (typeof s.treasury !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(s.treasury)) fail('treasury');
  else treasury = normalizeAddress(s.treasury);
  if (treasury === ZERO_ADDRESS || treasury === factory || treasury === gasPayer) fail('treasury');
  if (!vault && s.txType !== 'eip1559' && s.txType !== 'legacy') fail('txType');
  // Base and Optimism charge an L1 data fee on top of gas; the local test chain may model either. Arbitrum counts it in its own gas; others have none.
  const l1Fees = isOpStack(id) ? ['op-stack'] : id === 'local' ? ['op-stack', 'none'] : ['none'];
  if (!vault && !l1Fees.includes(s.l1Fee as string)) fail('l1Fee');
  const maxFeeWei = vault ? decimal('maxEnergySun', ENERGY_SUN, 12, SUN, 10_000n * SUN) : decimal('maxFeeGwei', gwei, 9, 1n, 10_000n * 10n ** 9n);
  const minTipWei = vault ? 0n : decimal('minTipGwei', gwei, 9, 0n, maxFeeWei);
  const nativeUsdCents = decimal('nativeUsd', /^(0|[1-9][0-9]{0,6})([.][0-9]{1,2})?$/, 2, 1n, 100_000_000n);
  const maxFeeShareBps = int('maxFeeShareBps', 1, 1000);
  const batchUsd = int('batchUsd', 1, 1_000_000);
  const maxWaitHours = int('maxWaitHours', 1, 720);
  const maxAddresses = int('maxAddresses', 1, vault ? TRON_SWEEP_ADDRESSES : 100);
  const lowGasWei = decimal('lowGasBalance', NATIVE, 18, 1n, 1000n * 10n ** 18n);
  return {
    enabled: s.enabled as boolean, treasury, txType: s.txType as ChainSweepSettings['txType'], l1Fee: s.l1Fee as ChainSweepSettings['l1Fee'],
    maxFeeWei, minTipWei, nativeUsdCents, maxFeeShareBps, batchUnits: BigInt(batchUsd) * 1_000_000n, maxWaitMs: maxWaitHours * 3_600_000,
    maxAddresses, lowGasWei, symbol: NATIVE_SYMBOL[id],
  };
}

export const chainGatewayAvailable = (config: ChainGatewayConfig, accountId: string) =>
  config.enabled && (!config.trialAccountIds || config.trialAccountIds.includes(accountId));
