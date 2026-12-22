import type { PostgresDatabase } from '../database';
import { BASE_USDC, isTestNetwork, TEST_CHAIN_IDS, type ChainGatewayConfig } from './config';

export const ENVIRONMENT_MIGRATION = {
  id: 'chain-gateway-environment-v6',
  statements: [
    `CREATE TABLE chain_ledger_environment(singleton BOOLEAN PRIMARY KEY CHECK(singleton),
      environment TEXT NOT NULL CHECK(environment IN ('test','mainnet')))`,
  ],
};

const conflict = () => new Error('Test networks and mainnet require separate payment databases');

/**
 * A service that takes real money another way (NOWPayments, Telegram Stars) never starts on a database that held test coins, also with the
 * gateway switched off: the balances are the same, and a test coin would leave through that way as a real one.
 */
export async function refuseTestLedger(db: PostgresDatabase) {
  const saved = await db.prepare('SELECT environment FROM chain_ledger_environment WHERE singleton').get();
  if (saved?.environment === 'test') throw conflict();
}

// A player's balance and pool of small deposits survive configuration changes. Even an empty
// ledger must have a single environment before two competing services can start taking deposits.
export async function bindLedgerEnvironment(db: PostgresDatabase, config: ChainGatewayConfig) {
  if (!config.enabled) return;
  const environments = new Set(config.networks.map(n =>
    TEST_CHAIN_IDS.has(n.chainId) || (n.id === 'local' && n.chainId === 31337) ? 'test' : 'mainnet'));
  if (environments.size !== 1) throw conflict();
  const [environment] = environments;
  await db.transaction(async () => {
    const saved = await db.prepare('SELECT environment FROM chain_ledger_environment WHERE singleton').get();
    if (saved) {
      if (saved.environment !== environment) throw conflict();
      return;
    }
    // First activation only. Before v6 there was no binding. Older deposits and payouts
    // must not cross the boundary even when their network has been removed from the settings.
    const history = await db.prepare(`
      SELECT network, NULL::bigint AS chain_id, NULL::text AS contract FROM chain_networks
      UNION SELECT network,NULL,NULL FROM chain_addresses
      UNION SELECT network,NULL,NULL FROM chain_pending
      UNION SELECT network,NULL,NULL FROM chain_payout_networks
      UNION SELECT network,NULL,NULL FROM chain_sweep_networks
      UNION SELECT network,NULL,contract FROM chain_deposits
      UNION SELECT network,chain_id,token FROM chain_payouts
      UNION SELECT network,chain_id,token FROM chain_sweeps`).all();
    for (const row of history) {
      const chainId = row.chain_id === null ? undefined : Number(row.chain_id);
      if (environment === 'test') {
        if (!isTestNetwork(String(row.network), chainId)) throw conflict();
      } else if (row.network !== 'base' || (chainId !== undefined && chainId !== 8453)
        || (row.contract !== null && row.contract !== BASE_USDC)) throw conflict();
    }
    await db.prepare('INSERT INTO chain_ledger_environment(singleton,environment) VALUES (true,?)').run(environment);
  }, { lockKey: 'chain-ledger-environment' });
}
