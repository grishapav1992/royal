// Deposits credited at the safe block (owner decision of 17.12.2026), applied by ChainDepositStore after the hold recheck migration v11.
// No imports, so deposits.ts can apply it without a circular dependency. Earlier migrations are never edited.
// On a network with creditAt safe the scanner reads up to the safe block of both providers, so a deposit is credited in 1 to 5 minutes on
// Base instead of 15 to 35. Such a deposit is provisional until its block is final at both providers: a payout that would need its money
// waits (ChainPayouts.sendNext), the sweeper leaves its address and token alone, and the daily pass still reads only final blocks.
// chain_deposit_finality: one row per confirmed transfer of such a network, written in the transaction that records it (chain_deposit_checks
// or chain_deposits, whose id it shares). A deposit without a row is final: every deposit of a finalized network and every older one.
//   block_number, block_hash, log_index: where the transfer is now. A reorganisation may move the transaction to another block, where its log
//     index differs; the finality step records the new place (moves counts it) and copies it to chain_deposits and chain_deposit_checks
//     (never their id or log_json), and the scanner treats the transfer found there as the same deposit, never as a new one.
//   state: provisional (credited or held, its block not final yet), final (both providers show the transfer in a final block), rolled_back
//     (both providers no longer show the transaction, three checks at least a minute apart, after the final block passed its block by ten
//     minutes of blocks: the owner is alerted at once and nothing is debited) and resolved (the owner checked the rollback and closed it, or
//     closed a credited provisional deposit of a network no longer in the settings, whose finality nobody checks any more: rolled_back_at
//     stays NULL then).
//   attempts, error: checks in a row without a clear answer (a provider error, the providers disagree) and the fixed code of the last one;
//     the owner hears of it at 10. misses: checks in a row in which both providers no longer show the transfer.
//   resolve_id, resolved_by, resolved_at, resolve_reason: the owner's command that closed the row, so a repeated command is answered as done.
// chain_networks.final_block: the highest final block both providers gave the scanner (the lower of the two at the time). A network that
//   credits at the final block makes a transfer above it provisional too: one found at the safe block before its settings changed.
// Raw token amounts are TEXT: the driver turns a NUMERIC that fits into a JavaScript number (server/database.ts).

export const FINALITY_STATES = ['provisional', 'final', 'rolled_back', 'resolved'] as const;

/**
 * Ledger units credited to account `account` (an SQL expression) from deposits that are not final yet (provisional) or rolled back and not
 * closed by the owner; pooled transfers count once their pool is credited. A payout is signed only while the player's available balance,
 * the payout's own reserve already taken, is at least this much (ChainPayouts.sendNext).
 */
export const PROVISIONAL_UNITS_SQL = (account: string) => `(SELECT coalesce(sum(d.units),0) FROM chain_deposits d JOIN chain_deposit_finality f ON f.id=d.id
  WHERE d.account_id=${account} AND d.state='credited' AND f.state IN ('provisional','rolled_back'))`;

export const FINALITY_MIGRATION = { id: 'chain-gateway-finality-v12',
  statements: [
    `CREATE TABLE chain_deposit_finality(id TEXT PRIMARY KEY CHECK(id ~ '^[a-z][a-z0-9-]{1,31}:0x[0-9a-f]{64}:[0-9]{1,6}$'),
      network TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts(id),token TEXT NOT NULL,
      contract TEXT NOT NULL CHECK(contract ~ '^0x[0-9a-f]{40}$'),address TEXT NOT NULL CHECK(address ~ '^0x[0-9a-f]{40}$'),
      tx_hash TEXT NOT NULL CHECK(tx_hash ~ '^0x[0-9a-f]{64}$'),raw_amount TEXT NOT NULL CHECK(raw_amount ~ '^[0-9]{1,78}$'),
      units BIGINT NOT NULL CHECK(units>=0),block_number BIGINT NOT NULL CHECK(block_number>=0),
      block_hash TEXT NOT NULL CHECK(block_hash ~ '^0x[0-9a-f]{64}$'),log_index INTEGER NOT NULL CHECK(log_index>=0),
      moves INTEGER NOT NULL DEFAULT 0 CHECK(moves>=0),
      state TEXT NOT NULL CHECK(state IN ('provisional','final','rolled_back','resolved')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),misses INTEGER NOT NULL DEFAULT 0 CHECK(misses>=0),
      error TEXT CHECK(error ~ '^[a-z0-9-]{1,40}$'),next_try_at BIGINT NOT NULL,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL,
      final_at BIGINT,rolled_back_at BIGINT,resolve_id TEXT UNIQUE,resolved_by TEXT,resolved_at BIGINT,resolve_reason TEXT,
      CHECK((state='final')=(final_at IS NOT NULL)),
      CHECK(state<>'rolled_back' OR rolled_back_at IS NOT NULL),CHECK(state IN ('rolled_back','resolved') OR rolled_back_at IS NULL),
      CHECK((state='resolved')=(resolve_id IS NOT NULL) AND (resolve_id IS NULL)=(resolved_by IS NULL)
        AND (resolve_id IS NULL)=(resolved_at IS NULL) AND (resolve_id IS NULL)=(resolve_reason IS NULL)))`,
    `CREATE INDEX chain_deposit_finality_due ON chain_deposit_finality(network,next_try_at) WHERE state='provisional'`,
    `CREATE INDEX chain_deposit_finality_open ON chain_deposit_finality(account_id) WHERE state IN ('provisional','rolled_back')`,
    `CREATE INDEX chain_deposit_finality_tx ON chain_deposit_finality(network,tx_hash)`,
    `CREATE INDEX chain_deposit_finality_address ON chain_deposit_finality(network,contract,address) WHERE state<>'final'`,
    `ALTER TABLE chain_networks ADD COLUMN final_block BIGINT CHECK(final_block>=0)`,
  ] };
