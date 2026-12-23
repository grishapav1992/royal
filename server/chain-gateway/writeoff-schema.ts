// What the owner debited for a deposit that disappeared from the chain (server/chain-gateway/writeoff.ts), applied by ChainDepositStore after
// the limits migration v16. Only shared constants are imported, so deposits.ts can apply it without a circular dependency. Earlier migrations
// are never edited.
import { AUTO_WRITE_OFF_AFTER_MS } from '../../src/shared/chainWriteOff';

// taken_units: ledger units debited when the review was closed by a write-off (0: the player had nothing left); null while the review is
// open, for a final deposit and for a review closed without a debit, because the money did arrive.

export const WRITE_OFF_MIGRATION = { id: 'chain-gateway-writeoff-v17',
  statements: [
    `ALTER TABLE chain_deposit_finality ADD COLUMN taken_units BIGINT CHECK(taken_units IS NULL OR (taken_units>=0 AND state='resolved'))`,
  ] };

// The automatic write-off (src/shared/chainWriteOff.ts), after the return migration v18. owner_needed: why a lost deposit is not written
// off by itself and waits for the owner (choice or failed), with the time it was decided. The index counts the lost deposits of a network
// around one of them (AUTO_WRITE_OFF_BURST).
export const AUTO_WRITE_OFF_MIGRATION = { id: 'chain-gateway-auto-writeoff-v19',
  statements: [
    `ALTER TABLE chain_deposit_finality ADD COLUMN owner_needed TEXT CHECK(owner_needed IN ('choice','failed','late')),ADD COLUMN owner_needed_at BIGINT,
      ADD CONSTRAINT chain_deposit_owner_needed CHECK((owner_needed IS NULL)=(owner_needed_at IS NULL))`,
    `CREATE INDEX chain_deposit_finality_lost ON chain_deposit_finality(network,rolled_back_at) WHERE rolled_back_at IS NOT NULL`,
  ] };

/**
 * The lost deposits of the network of the row f around its own loss: within the day before it and the wait of the automatic write-off after
 * it, itself included. More than AUTO_WRITE_OFF_BURST: none of them is written off by itself. Known for good once that wait has passed.
 */
export const LOST_NEARBY_SQL = (f: string) => `(SELECT count(*) FROM chain_deposit_finality n WHERE n.network=${f}.network
  AND n.rolled_back_at BETWEEN ${f}.rolled_back_at-${24 * 3600_000} AND ${f}.rolled_back_at+${AUTO_WRITE_OFF_AFTER_MS})`;
