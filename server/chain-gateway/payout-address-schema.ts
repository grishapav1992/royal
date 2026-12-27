// Wallets a player confirmed for withdrawals, applied by ChainDepositStore after the small checks v25. Earlier migrations are never edited.

// One row per wallet the player confirmed with a code from a letter (ChainPayouts.confirmAddress): money goes there without another code.
// tron: the networks of TRON stand apart from the others, as in sender-schema.ts, because both kinds are saved in the same form.
export const PAYOUT_ADDRESS_MIGRATION = { id: 'chain-gateway-payout-addresses-v26',
  statements: [
    `CREATE TABLE chain_payout_addresses(account_id TEXT NOT NULL REFERENCES accounts(id),tron BOOLEAN NOT NULL,address TEXT NOT NULL CHECK(address ~ '^0x[0-9a-f]{40}$'),
      confirmed_at BIGINT NOT NULL,PRIMARY KEY(account_id,tron,address))`,
  ] };
