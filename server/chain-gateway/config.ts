import { readFileSync } from 'node:fs';
import { gameAccountId } from '../../src/shared/nileWallet';
import { normalizeAddress } from './address';

// Configuration of the own crypto gateway. Off unless CHAIN_GATEWAY_ENABLED=true.
// Networks and token contracts come from a JSON file (CHAIN_GATEWAY_CONFIG_FILE), never from player input.
// Provider URLs contain API keys and are read only from secrets:
// CHAIN_GATEWAY_RPC_<NETWORK>_PRIMARY[_FILE] and CHAIN_GATEWAY_RPC_<NETWORK>_SECONDARY[_FILE].

export type ChainTokenSymbol = 'USDC' | 'USDT' | 'EURC';
export interface ChainToken { symbol: ChainTokenSymbol; contract: string; decimals: number; currency: 'USD' | 'EUR' }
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
}
export interface ChainGatewayConfig {
  enabled: boolean; trialAccountIds?: string[];
  /** Smallest credited deposit in ledger units (six decimals of USD). Smaller transfers are recorded, not credited. */
  minDepositUnits: bigint;
  networks: ChainNetwork[];
}

// Pairs the address screening service (MistTrack) can check. A mainnet pair outside this list is refused.
const SCREENED: Record<string, ChainTokenSymbol[]> = {
  base: ['USDC', 'USDT', 'EURC'], ethereum: ['USDC', 'USDT', 'EURC'],
  arbitrum: ['USDC', 'USDT'], polygon: ['USDC', 'USDT'], bnb: ['USDC', 'USDT'],
};
const TESTNETS = new Set(['base-sepolia', 'ethereum-sepolia', 'arbitrum-sepolia', 'polygon-amoy', 'bnb-testnet', 'local']);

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
  const file = JSON.parse(readFile(env.CHAIN_GATEWAY_CONFIG_FILE)) as { networks?: unknown };
  if (!Array.isArray(file.networks) || !file.networks.length) throw new Error('Chain gateway config has no networks');
  const networks = file.networks.map(raw => network(raw, secret));
  if (new Set(networks.map(n => n.id)).size !== networks.length) throw new Error('Duplicate chain gateway network');
  return { enabled, trialAccountIds, minDepositUnits: BigInt(min), networks };
}

function network(raw: unknown, secret: (name: string) => string): ChainNetwork {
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
  return {
    id, name: String(n.name ?? '').trim().slice(0, 40) || id, chainId: int('chainId', 1, 2 ** 40), factory: normalizeAddress(String(n.factory)),
    blockSeconds: blockTime(n.blockSeconds), maxBlockRange: int('maxBlockRange', 10, 100000), lookbackSeconds: int('lookbackSeconds', 60, 86400),
    tokens, primaryRpc, secondaryRpc, dailyRequestBudget: { primary: budget.primary as number, secondary: budget.secondary as number },
  };
}

export const chainGatewayAvailable = (config: ChainGatewayConfig, accountId: string) =>
  config.enabled && (!config.trialAccountIds || config.trialAccountIds.includes(accountId));
