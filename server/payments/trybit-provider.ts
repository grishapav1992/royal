import { readFileSync } from 'node:fs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { CryptoError } from '../crypto/config';
import { gameAccountId } from '../../src/shared/nileWallet';

// Only stablecoins: the internal balance is USDT, so the club carries no exchange-rate risk until withdrawal.
export const TRYBIT_CURRENCIES = ['USDT_TRC20', 'USDT_ERC20', 'USDT_BSC', 'USDT_TON', 'USDT_SOL', 'USDT_ARB', 'USDT_OPT',
  'USDC_ERC20', 'USDC_BSC', 'USDC_SOL', 'USDC_BASE', 'USDC_ARB', 'USDC_OPT'] as const;
export const TRYBIT_API = 'https://api.trybit.com/v2/';

export type TrybitConfig = { enabled: boolean; apiKey: string; shopId: string; secretKey: string; apiUrl: string;
  minUnits: bigint; maxUnits: bigint; trialAccountIds?: readonly string[] };
export function trybitConfig(env: NodeJS.ProcessEnv = process.env): TrybitConfig {
  const secret = (name: string) => env[name + '_FILE'] ? readFileSync(env[name + '_FILE']!, 'utf8').trim() : env[name] ?? '';
  const trial = env.TRYBIT_TRIAL === 'true';
  const trialAccountIds = (env.TRYBIT_TRIAL_ACCOUNT_IDS ?? '').split(',').filter(Boolean);
  if (trial && (!trialAccountIds.length || !trialAccountIds.every(gameAccountId))) throw new Error('Configure Trybit trial account IDs');
  if (!trial && trialAccountIds.length) throw new Error('Trybit trial account IDs require trial mode');
  const config: TrybitConfig = { enabled: env.TRYBIT_ENABLED === 'true', apiKey: secret('TRYBIT_API_KEY'), shopId: env.TRYBIT_SHOP_ID ?? '',
    secretKey: secret('TRYBIT_SECRET_KEY'), apiUrl: env.TRYBIT_API_URL ?? TRYBIT_API,
    minUnits: BigInt(env.TRYBIT_MIN_UNITS ?? '1000000'), maxUnits: BigInt(env.TRYBIT_MAX_UNITS ?? '10000000000'),
    ...(trial ? { trialAccountIds } : {}) };
  if (env.TRYBIT_MIN_UNITS && !/^[1-9]\d{0,12}$/.test(env.TRYBIT_MIN_UNITS)) throw new Error('Invalid Trybit minimum');
  if (env.TRYBIT_MAX_UNITS && !/^[1-9]\d{0,12}$/.test(env.TRYBIT_MAX_UNITS)) throw new Error('Invalid Trybit maximum');
  if (config.minUnits < 10000n || config.maxUnits < config.minUnits || config.maxUnits > 1000000000000n) throw new Error('Invalid Trybit limits');
  // Keep credentials when closing new sales: invoices already issued still need their notifications.
  if (config.enabled || config.apiKey || config.secretKey || config.shopId) {
    const url = new URL(config.apiUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/')
      || !/^[!-~]{16,512}$/.test(config.apiKey) || !/^[!-~]{16,512}$/.test(config.secretKey) || !/^[A-Za-z0-9_-]{1,128}$/.test(config.shopId))
      throw new Error('Configure Trybit API key, shop ID and secret key');
  }
  return config;
}

const base64url = (value: string) => /^[A-Za-z0-9_-]*$/.test(value) ? Buffer.from(value, 'base64url') : undefined;
// POSTBACK carries an HS256 JWT signed with the project secret key. It is only a hint: the invoice is re-read through the API.
export function validTrybitToken(token: unknown, secret: string, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 8192 || secret.length < 16) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  try {
    const header = JSON.parse(base64url(parts[0])?.toString('utf8') ?? ''), payload = JSON.parse(base64url(parts[1])?.toString('utf8') ?? '');
    const signature = base64url(parts[2]);
    if (header?.alg !== 'HS256' || !signature || !payload || typeof payload !== 'object') return false;
    const expected = createHmac('sha256', secret).update(parts[0] + '.' + parts[1]).digest();
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return false;
    const seconds = now / 1000;
    if (payload.exp !== undefined && !(Number(payload.exp) > seconds - 30)) return false;
    if (payload.nbf !== undefined && !(Number(payload.nbf) <= seconds + 30)) return false;
    return true;
  } catch { return false; }
}
export const trybitInvoiceId = (value: unknown) => {
  const match = typeof value === 'string' ? /^(?:INV-)?([A-Z0-9]{4,32})$/.exec(value) : null;
  return match ? 'INV-' + match[1] : undefined;
};

export type TrybitInvoice = Record<string, any>;
export interface TrybitProvider {
  createInvoice(orderId: string, amountUsd: number): Promise<TrybitInvoice>;
  invoices(ids: string[]): Promise<TrybitInvoice[]>;
}
export class TrybitApi implements TrybitProvider {
  constructor(private config: TrybitConfig, private fetcher: typeof fetch = fetch) {}
  private async call(path: string, body: Record<string, unknown>) {
    try {
      const response = await this.fetcher(new URL(path, this.config.apiUrl), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Token ' + this.config.apiKey }, body: JSON.stringify(body),
      });
      const text = await response.text();
      if (text.length > 512000) throw new Error();
      const value = JSON.parse(text) as { status?: string; result?: unknown };
      if (!response.ok || value.status !== 'success') throw new Error();
      return value.result;
    } catch { throw new CryptoError(503, 'Trybit не подтвердил операцию. Проверь тот же платёж позже.'); }
  }
  async createInvoice(orderId: string, amountUsd: number) {
    const result = await this.call('invoice/create', { shop_id: this.config.shopId, amount: amountUsd, currency: 'USD', order_id: orderId,
      add_fields: { available_currencies: [...TRYBIT_CURRENCIES], time_to_pay: { hours: 1, minutes: 0 } } });
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new CryptoError(503, 'Trybit не вернул счёт.');
    return result as TrybitInvoice;
  }
  async invoices(ids: string[]) {
    const result = await this.call('invoice/merchant/info', { uuids: ids });
    if (!Array.isArray(result)) throw new CryptoError(503, 'Trybit не вернул состояние счёта.');
    return result as TrybitInvoice[];
  }
}
