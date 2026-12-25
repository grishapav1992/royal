// TRON transactions in the tables of sweeps and payouts, applied by ChainDepositStore after the v22 migrations. No imports, as in the other schemas.
// tx_type 41: a TRON transaction (transaction.ts). Its nonce is the number the factory or the vault gave the work, not a count of the key's
// transactions, so it is unique for that contract: a new factory or a new vault with the same key starts at zero again.
// chain_casino_withdrawals: safe is the vault there, safe_nonce its orders() and safe_hash the digest its owners sign. deadline (seconds): nothing
// is paid by their signatures after it; signatures: those the cabinet has given, as a JSON list. Both are null for a Safe.
export const TRON_MIGRATION = { id: 'chain-gateway-tron-v23',
  indexes: [],
  statements: [
    `ALTER TABLE chain_sweeps DROP CONSTRAINT chain_sweeps_tx_type_check,ADD CONSTRAINT chain_sweeps_tx_type_check CHECK(tx_type IN (0,2,41))`,
    `ALTER TABLE chain_payouts DROP CONSTRAINT chain_payouts_tx_type_check,ADD CONSTRAINT chain_payouts_tx_type_check CHECK(tx_type IN (0,2,41))`,
    `ALTER TABLE chain_payout_txs DROP CONSTRAINT chain_payout_txs_tx_type_check,ADD CONSTRAINT chain_payout_txs_tx_type_check CHECK(tx_type IN (0,2,41))`,
    `CREATE UNIQUE INDEX chain_sweeps_count ON chain_sweeps(network,(CASE WHEN tx_type=41 THEN factory ELSE payer END),nonce) WHERE state<>'released'`,
    `DROP INDEX chain_sweeps_nonce`,
    `CREATE UNIQUE INDEX chain_payouts_count ON chain_payouts(network,(CASE WHEN tx_type=41 THEN treasury ELSE coalesce(sender,treasury) END),nonce)
      WHERE nonce IS NOT NULL`,
    `DROP INDEX chain_payouts_sender_nonce`,
    `ALTER TABLE chain_casino_withdrawals ADD COLUMN deadline BIGINT,ADD COLUMN signatures TEXT,ADD CHECK(signatures IS NULL OR deadline IS NOT NULL)`,
  ] };
