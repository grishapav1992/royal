import { createPaymentRuntime } from '../server/payments/runtime';

// Checks that every balance of the cashier equals the sum of its ledger entries, and delivers what waits for the game server.
const { db, store, outbox, chain } = createPaymentRuntime();
try {
  if (process.argv.length > 3 || process.argv[2] !== undefined && process.argv[2] !== 'audit') throw new Error('Unknown command');
  await Promise.all([store.ready, chain.ready]);
  const report = await store.audit(); console.log(JSON.stringify(report)); if (!report.ok) process.exitCode = 1;
  await outbox.flush();
} catch { console.error('The ledger check failed. The only command is audit.'); process.exitCode = 1; }
finally { await db.close(); }
