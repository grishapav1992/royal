import { createHmac, timingSafeEqual } from 'node:crypto';

// Notifications and numbers of NOWPayments Sandbox, which only fills the test balance (server/payments/sandbox.ts).
function sorted(value: any): any {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  return value;
}
export function validIpn(body: unknown, signature: unknown, secret: string): boolean {
  if (!secret || typeof signature !== 'string' || !/^[a-f0-9]{128}$/i.test(signature)) return false;
  const digest = createHmac('sha512', secret).update(JSON.stringify(sorted(body))).digest();
  return timingSafeEqual(digest, Buffer.from(signature, 'hex'));
}
export const providerId = (value: unknown): string => {
  const id = String(value ?? '');
  if (!/^\d{1,30}$/.test(id)) throw new Error('Invalid provider identifier');
  return id;
};
