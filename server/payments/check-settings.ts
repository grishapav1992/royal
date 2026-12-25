import type { PostgresDatabase } from '../database';
import { ledgerEnvironment } from '../chain-gateway/ledger-environment';
import { showAddress } from '../chain-gateway/family';
import { createChainCasino, createChainPayouts, createChainSweeper, createOfficialSanctions, createOwnerNotices, createPaymentRuntime, createRiskScorer } from './runtime';

// Every question to it waits for ever: the settings are judged without the database, which may still hold the money of the settings before.
const wait = () => new Promise<never>(() => {});
const noDatabase = { ready: wait(), inTransaction: false, exec: wait, transaction: wait, hasTable: wait, columns: wait,
  prepare: () => ({ get: wait, all: wait, run: wait, iterate: wait }) } as unknown as PostgresDatabase;

/**
 * What the payment service would run with these settings: the same rules and the same key files as at a start (server/payments/index.ts), so what
 * would stop the start is thrown here. No database, no provider and no signer is asked. The answer holds no key, no node address and no account.
 */
export function checkSettings(env: NodeJS.ProcessEnv = process.env) {
  const { chain, store } = createPaymentRuntime(env, noDatabase), { config } = chain;
  const risk = createRiskScorer(config, env);
  createChainSweeper(chain, noDatabase, env);
  const payouts = createChainPayouts(chain, store, env, undefined, undefined, risk, undefined, createOfficialSanctions(chain, noDatabase));
  const notices = createOwnerNotices(chain, noDatabase, env);
  createChainCasino(chain, store, payouts, env);
  return {
    environment: ledgerEnvironment(config) ?? null,
    accounts: config.trialAccountIds?.length ?? 'all', minDepositUnits: String(config.minDepositUnits),
    payoutsOpen: !!config.mainnetPayouts, games: !!config.games, autoApprove: !!config.autoApproveEnabled, withdrawalsPerDay: config.playerDailyWithdrawals ?? null,
    signer: config.payoutSigner ?? (config.turnkey ? 'turnkey' : null), reserveSigner: !!config.signingServer, telegram: !!notices, sanctions: !!config.sanctions,
    ownerWithdrawals: !!env.CHAIN_GATEWAY_SAFE_SENDER_KEY_FILE,
    networks: config.networks.map(n => ({ id: n.id, chainId: n.chainId, coins: n.tokens.map(t => t.symbol), factory: showAddress(n.id, n.factory),
      wallet: n.payout ? showAddress(n.id, n.payout.treasury) : null, spareNodes: !!n.primarySpareRpc && !!n.secondarySpareRpc, collects: !!n.sweep?.enabled,
      payout: n.payout ? { enabled: n.payout.enabled, minUnits: String(n.payout.minUnits), maxUnits: String(n.payout.maxUnits),
        playerDailyUnits: String(n.payout.playerDailyUnits), casinoDailyUnits: String(n.payout.casinoDailyUnits) } : null,
      ...(n.payoutError ? { payoutError: n.payoutError } : {}) })),
  };
}
