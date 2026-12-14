import { readFileSync } from 'node:fs';
import { gameAccountId } from '../../src/shared/nileWallet';
import { normalizeAddress } from './address';

// Configuration of the own crypto gateway. Off unless CHAIN_GATEWAY_ENABLED=true.
// Networks and token contracts come from a JSON file (CHAIN_GATEWAY_CONFIG_FILE), never from player input.
// Provider URLs contain API keys and are read only from secrets:
// CHAIN_GATEWAY_RPC_<NETWORK>_PRIMARY[_FILE] and CHAIN_GATEWAY_RPC_<NETWORK>_SECONDARY[_FILE].

export type ChainTokenSymbol = 'USDC' | 'USDT' | 'EURC';
export type ChainNativeSymbol = 'ETH' | 'POL' | 'BNB';
export interface ChainToken { symbol: ChainTokenSymbol; contract: string; decimals: number; currency: 'USD' | 'EUR' }
/**
 * Moving player deposits to the casino wallet (treasury) of one network. Optional; without it nothing is swept there.
 * The file gives decimals as strings (a JSON number loses precision); here they are wei, cents and ledger units.
 */
export interface ChainSweepSettings {
  /** false: no new sweep starts; one already started is carried to the end. */
  enabled: boolean;
  /** Casino wallet expected in the factory code, checked before any sweep. */
  treasury: string;
  /** legacy (EIP-155) for BNB Chain, eip1559 elsewhere. */
  txType: 'eip1559' | 'legacy';
  /** op-stack adds the L1 data fee of Base to the fee share. */
  l1Fee: 'none' | 'op-stack';
  /** Ceiling of maxFeePerGas (eip1559) or gasPrice (legacy) for new transactions and replacements. */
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
export interface ChainNetwork {
  id: string; name: string; chainId: number; factory: string; blockSeconds: number;
  /** Largest block range of one log query accepted by the providers. */
  maxBlockRange: number;
  /** How far before the button press the first search starts. */
  lookbackSeconds: number;
  tokens: ChainToken[]; primaryRpc: string; secondaryRpc: string;
  /**
   * HTTP requests to each provider of the network per UTC day; every method and failed attempt counts the same.
   * Over it, player searches slow down to one round per 15 minutes until 00:00 UTC; nothing else slows down.
   * Networks sharing one provider account must fit together in its daily allowance.
   */
  dailyRequestBudget: { primary: number; secondary: number };
  sweep?: ChainSweepSettings;
}
export interface ChainGatewayConfig {
  enabled: boolean; trialAccountIds?: string[];
  /** Smallest credited deposit in ledger units (six decimals of USD). Smaller transfers are recorded, not credited. */
  minDepositUnits: bigint;
  networks: ChainNetwork[];
  /**
   * Address that pays the gas of sweeps on every sweeping network; required once any network has a sweep block.
   * Its key comes only from CHAIN_GATEWAY_GAS_KEY_FILE (server/chain-gateway/signer.ts), never from this file.
   */
  gasPayer?: string;
}

// Pairs the address screening service (MistTrack) can check. A mainnet pair outside this list is refused.
const SCREENED: Record<string, ChainTokenSymbol[]> = {
  base: ['USDC', 'USDT', 'EURC'], ethereum: ['USDC', 'USDT', 'EURC'],
  arbitrum: ['USDC', 'USDT'], polygon: ['USDC', 'USDT'], bnb: ['USDC', 'USDT'],
};
// Coin that pays gas on each network; it is fixed by the network, not configured.
const NATIVE_SYMBOL: Record<string, ChainNativeSymbol> = {
  base: 'ETH', 'base-sepolia': 'ETH', ethereum: 'ETH', 'ethereum-sepolia': 'ETH', arbitrum: 'ETH', 'arbitrum-sepolia': 'ETH', local: 'ETH',
  polygon: 'POL', 'polygon-amoy': 'POL', bnb: 'BNB', 'bnb-testnet': 'BNB',
};
const TESTNETS = new Set(['base-sepolia', 'ethereum-sepolia', 'arbitrum-sepolia', 'polygon-amoy', 'bnb-testnet', 'local']);
const ZERO_ADDRESS = '0x' + '0'.repeat(40);
const SWEEP_KEYS = ['batchUsd', 'enabled', 'l1Fee', 'lowGasBalance', 'maxAddresses', 'maxFeeGwei', 'maxFeeShareBps', 'maxWaitHours', 'minTipGwei',
  'nativeUsd', 'treasury', 'txType'];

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
  if (!enabled) return { enabled, trialAccountIds, minDepositUnits: BigInt(min), networks: [] };
  if (!env.CHAIN_GATEWAY_CONFIG_FILE) throw new Error('CHAIN_GATEWAY_CONFIG_FILE is required when the gateway is enabled');
  const file = JSON.parse(readFile(env.CHAIN_GATEWAY_CONFIG_FILE)) as { networks?: unknown; gasPayer?: unknown };
  if (!Array.isArray(file.networks) || !file.networks.length) throw new Error('Chain gateway config has no networks');
  let gasPayer: string | undefined;
  if (file.gasPayer !== undefined) {
    if (typeof file.gasPayer !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(file.gasPayer)) throw new Error('Invalid gasPayer');
    gasPayer = normalizeAddress(file.gasPayer);
    if (gasPayer === ZERO_ADDRESS) throw new Error('Invalid gasPayer');
  }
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
  return { enabled, trialAccountIds, minDepositUnits: BigInt(min), networks, ...(gasPayer ? { gasPayer } : {}) };
}

function network(raw: unknown, secret: (name: string) => string, gasPayer: string | undefined): ChainNetwork {
  const n = raw as Record<string, unknown>;
  const id = String(n?.id ?? '');
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(id)) throw new Error('Invalid chain gateway network id');
  if (!SCREENED[id] && !TESTNETS.has(id)) throw new Error('Network ' + id + ' is not supported by address screening');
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
  const tokens = (Array.isArray(n.tokens) ? n.tokens : []).map(t => {
    const token = t as Record<string, unknown>;
    const symbol = token.symbol as ChainTokenSymbol;
    if (!['USDC', 'USDT', 'EURC'].includes(symbol)) throw new Error('Unsupported token on ' + id);
    // EURC would need a EUR/USD rate for the USD ledger; it stays off until the owner chooses a rate source.
    if (symbol === 'EURC') throw new Error('EURC is disabled until a EUR/USD rate source is chosen');
    if (SCREENED[id] && !SCREENED[id].includes(symbol)) throw new Error(symbol + ' on ' + id + ' cannot be screened');
    if (token.decimals !== 6 && token.decimals !== 18) throw new Error('Unsupported decimals for ' + symbol + ' on ' + id);
    return { symbol, contract: normalizeAddress(String(token.contract)), decimals: token.decimals, currency: 'USD' } as ChainToken;
  });
  if (!tokens.length || new Set(tokens.map(t => t.contract)).size !== tokens.length || new Set(tokens.map(t => t.symbol)).size !== tokens.length) {
    throw new Error('Invalid token list for ' + id);
  }
  const key = 'CHAIN_GATEWAY_RPC_' + id.toUpperCase().replace(/-/g, '_');
  const primaryRpc = secret(key + '_PRIMARY'), secondaryRpc = secret(key + '_SECONDARY');
  for (const url of [primaryRpc, secondaryRpc]) {
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error('Missing or invalid provider URL for ' + id); }
    if (parsed.protocol !== 'https:' && !(id === 'local' && parsed.protocol === 'http:')) throw new Error('Provider URL for ' + id + ' must use https');
  }
  if (new URL(primaryRpc).host === new URL(secondaryRpc).host) throw new Error('Primary and secondary providers for ' + id + ' must differ');
  const budget = n.dailyRequestBudget as Record<string, unknown> | undefined;
  if (!budget || typeof budget !== 'object' || Array.isArray(budget) || Object.keys(budget).sort().join(',') !== 'primary,secondary'
    || !(['primary', 'secondary'] as const).every(r => Number.isInteger(budget[r]) && (budget[r] as number) >= 1000 && (budget[r] as number) <= 100_000_000)) {
    throw new Error('Invalid dailyRequestBudget for ' + id);
  }
  const factory = normalizeAddress(String(n.factory));
  const sweep = n.sweep === undefined ? undefined : sweepSettings(id, n.sweep, factory, gasPayer);
  return {
    id, name: String(n.name ?? '').trim().slice(0, 40) || id, chainId: int('chainId', 1, 2 ** 40), factory,
    blockSeconds: blockTime(n.blockSeconds), maxBlockRange: int('maxBlockRange', 10, 100000), lookbackSeconds: int('lookbackSeconds', 60, 86400),
    tokens, primaryRpc, secondaryRpc, dailyRequestBudget: { primary: budget.primary as number, secondary: budget.secondary as number },
    ...(sweep ? { sweep } : {}),
  };
}

/** The sweep block of one network: exactly the twelve keys, no defaults. */
function sweepSettings(id: string, raw: unknown, factory: string, gasPayer: string | undefined): ChainSweepSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).sort().join(',') !== SWEEP_KEYS.join(',')) {
    throw new Error('Invalid sweep settings for ' + id);
  }
  const s = raw as Record<string, unknown>;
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
  const gwei = /^(0|[1-9][0-9]{0,4})([.][0-9]{1,9})?$/;
  if (typeof s.enabled !== 'boolean') fail('enabled');
  let treasury = '';
  if (typeof s.treasury !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(s.treasury)) fail('treasury');
  else treasury = normalizeAddress(s.treasury);
  if (treasury === ZERO_ADDRESS || treasury === factory || treasury === gasPayer) fail('treasury');
  if (s.txType !== 'eip1559' && s.txType !== 'legacy') fail('txType');
  // Base pays an L1 data fee on top of gas; the local test chain may model either; other networks have none.
  const l1Fees = id === 'base' || id === 'base-sepolia' ? ['op-stack'] : id === 'local' ? ['op-stack', 'none'] : ['none'];
  if (!l1Fees.includes(s.l1Fee as string)) fail('l1Fee');
  const maxFeeWei = decimal('maxFeeGwei', gwei, 9, 1n, 10_000n * 10n ** 9n);
  const minTipWei = decimal('minTipGwei', gwei, 9, 0n, maxFeeWei);
  const nativeUsdCents = decimal('nativeUsd', /^(0|[1-9][0-9]{0,6})([.][0-9]{1,2})?$/, 2, 1n, 100_000_000n);
  const maxFeeShareBps = int('maxFeeShareBps', 1, 1000);
  const batchUsd = int('batchUsd', 1, 1_000_000);
  const maxWaitHours = int('maxWaitHours', 1, 720);
  const maxAddresses = int('maxAddresses', 1, 100);
  const lowGasWei = decimal('lowGasBalance', /^(0|[1-9][0-9]{0,3})([.][0-9]{1,18})?$/, 18, 1n, 1000n * 10n ** 18n);
  return {
    enabled: s.enabled as boolean, treasury, txType: s.txType as ChainSweepSettings['txType'], l1Fee: s.l1Fee as ChainSweepSettings['l1Fee'],
    maxFeeWei, minTipWei, nativeUsdCents, maxFeeShareBps, batchUnits: BigInt(batchUsd) * 1_000_000n, maxWaitMs: maxWaitHours * 3_600_000,
    maxAddresses, lowGasWei, symbol: NATIVE_SYMBOL[id],
  };
}

export const chainGatewayAvailable = (config: ChainGatewayConfig, accountId: string) =>
  config.enabled && (!config.trialAccountIds || config.trialAccountIds.includes(accountId));
