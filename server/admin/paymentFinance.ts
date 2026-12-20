import type { CryptoStore } from '../crypto/store';
import { units } from '../crypto/amounts';
import { CRYPTO_SETTLEMENT } from '../../src/shared/cryptoWallet';
import { queryFinanceReport, paymentReportSql } from './report';

export async function paymentFinanceReport(store: CryptoStore, filters: unknown) {
  await store.ready;
  // The casino's money, at the provider and in its own wallets. One of them without an answer makes the whole sum unknown, never smaller.
  let held: bigint | null = null, checkedAt: number | null = null, silent = 'Платежи отключены. Сохранённая история доступна.';
  if (store.covered) {
    silent = 'Остаток у провайдера сейчас не подтверждён.';
    try {
      const provider = store.config.enabled ? units((await store.provider.balance())[CRYPTO_SETTLEMENT]?.amount ?? '0') : 0n;
      const own = await store.reserve?.shown();
      if (own?.units === null) silent = 'Остаток кошелька казино сейчас не подтверждён: сеть не отвечает.';
      else { held = provider + (own?.units ?? 0n); checkedAt = own?.at ?? Date.now(); }
    } catch { /* An unavailable provider balance is unknown, never zero. */ }
  }
  const test = !store.config.enabled && !!store.reserve?.test;
  const report = await queryFinanceReport(store.db,paymentReportSql,'payments',filters,async () => {
    const row = (await store.db.prepare('SELECT coalesce(sum(balance_units),0)::text AS players,coalesce(sum(reserved_units),0)::text AS reserved FROM crypto_wallets').get())!;
    const { units: recorded, waiting } = await store.recorded(), treasury = held === null ? null : held + recorded;
    return { players:String(row.players),reserved:String(row.reserved),treasury:treasury?.toString()??null,
      house:treasury===null?null:(treasury-BigInt(row.players)-BigInt(row.reserved)).toString(),checkedAt,
      ...(waiting>0n?{waiting:waiting.toString()}:{}),...(treasury===null?{note:silent}:{}) };
  },store.covered,async ids=>Object.fromEntries((await store.db.prepare('SELECT account_id,balance_units,reserved_units FROM crypto_wallets WHERE account_id=ANY(?::text[])').all(ids))
    .map(r=>[r.account_id,{available:String(r.balance_units),reserved:String(r.reserved_units)}])));
  return test ? { ...report, environment: 'test' as const } : report;
}
