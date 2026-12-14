import { createHash } from 'node:crypto';

export type CasinoApiProConfig = { apiKey: string; apiSecret: string; walletSecret: string; currency: string; publicOrigin: string };
export function casinoApiProConfig(env: NodeJS.ProcessEnv = process.env): CasinoApiProConfig | undefined {
  if (env.CASINOAPIPRO_ENABLED !== 'true') return;
  const { CASINOAPIPRO_API_KEY: apiKey = '', CASINOAPIPRO_API_SECRET: apiSecret = '', CASINOAPIPRO_WALLET_SECRET: walletSecret = '', CASINOAPIPRO_CURRENCY: currency = 'USD', PUBLIC_ORIGIN: publicOrigin = '' } = env;
  if (!/^ck_test_[A-Za-z0-9_-]{8,120}$/.test(apiKey) || !/^cs_test_[A-Za-z0-9_-]{8,240}$/.test(apiSecret) || !/^[a-f0-9]{64}$/i.test(walletSecret)) throw new Error('Casino Api Pro requires sandbox credentials and a 32-byte wallet secret');
  if (!['USD','EUR','GBP','GHS','RUB','BRL'].includes(currency)) throw new Error('Casino Api Pro requires a supported two-decimal test currency');
  const url = new URL(publicOrigin);
  if (url.origin !== publicOrigin || (url.protocol !== 'https:' && !['localhost','127.0.0.1'].includes(url.hostname))) throw new Error('Casino Api Pro requires a public HTTPS origin');
  return { apiKey,apiSecret,walletSecret,currency,publicOrigin };
}
export const walletBinding = (config: CasinoApiProConfig) => createHash('sha256').update(`${config.apiKey}:${config.walletSecret}:${config.currency}`).digest('hex');
