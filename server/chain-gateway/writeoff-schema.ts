// What the owner debited for a deposit that disappeared from the chain (server/chain-gateway/writeoff.ts), applied by ChainDepositStore after
// the limits migration v16. No imports, so deposits.ts can apply it without a circular dependency. Earlier migrations are never edited.
// taken_units: ledger units debited when the review was closed by a write-off (0: the player had nothing left); null while the review is
// open, for a final deposit and for a review closed without a debit, because the money did arrive.

export const WRITE_OFF_MIGRATION = { id: 'chain-gateway-writeoff-v17',
  statements: [
    `ALTER TABLE chain_deposit_finality ADD COLUMN taken_units BIGINT CHECK(taken_units IS NULL OR (taken_units>=0 AND state='resolved'))`,
  ] };
