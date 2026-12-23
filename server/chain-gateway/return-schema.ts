// The owner gave a written-off deposit back to the player (ChainWriteOff.giveBack in server/chain-gateway/writeoff.ts), applied by
// ChainDepositStore after the write-off migration v17. No imports, so deposits.ts can apply it without a circular dependency. Earlier
// migrations are never edited.
// return_id: the owner's command, which is also the id of the credit in finance_adjustments; null while nothing was given back. A deposit is
// given back at most once, and only one that something was debited for.

export const RETURN_MIGRATION = { id: 'chain-gateway-return-v18',
  statements: [
    `ALTER TABLE chain_deposit_finality ADD COLUMN return_id TEXT UNIQUE,ADD COLUMN returned_at BIGINT,
      ADD CONSTRAINT chain_deposit_return CHECK((return_id IS NULL)=(returned_at IS NULL) AND (return_id IS NULL OR coalesce(taken_units,0)>0))`,
  ] };
