// Address versions of player deposit addresses (owner decision of 16.12: a player whose deposit the owner froze gets a new deposit
// address), applied by ChainDepositStore after the deposit risk migration v9. No imports, so deposits.ts can apply it without a circular
// dependency. Earlier migrations are never edited.
// chain_addresses keeps one row per address the gateway ever gave out, now several per account and network:
//   version: 0 is the first address of an account, derived exactly as before versions existed (every stored row becomes version 0);
//     version n > 0 is derived from the account id and n (address.ts versionSalt). Every place that maps an address to its account or needs
//     its salt reads the stored row: the scanner, searches, the daily pass, the sweeper, the risk check and the payout address checks.
//   retired_at: when the address stopped being the one the cashier shows; NULL for the current address. At most one current address per
//     account and network (chain_addresses_current). An old address keeps working: transfers to it are still found, checked and credited.
//   retired_by: the deposit (chain_deposit_checks.id) whose freeze by the owner retired the address, in the same transaction as the decision.
// The next version is written in that transaction too while the network is configured; otherwise the cashier writes it when the player next
// opens it (ChainDepositStore.ensureAddress).

export const ADDRESS_VERSION_MIGRATION = { id: 'chain-gateway-addresses-v10',
  statements: [
    `ALTER TABLE chain_addresses ADD COLUMN version INTEGER NOT NULL DEFAULT 0 CHECK(version BETWEEN 0 AND 1000000),
      ADD COLUMN retired_at BIGINT,ADD COLUMN retired_by TEXT CHECK(retired_by ~ '^[a-z][a-z0-9-]{1,31}:0x[0-9a-f]{64}:[0-9]{1,6}$'),
      ADD CONSTRAINT chain_addresses_retired CHECK((retired_at IS NULL)=(retired_by IS NULL))`,
    `ALTER TABLE chain_addresses DROP CONSTRAINT chain_addresses_pkey,ADD CONSTRAINT chain_addresses_pkey PRIMARY KEY(network,account_id,version)`,
    `CREATE UNIQUE INDEX chain_addresses_current ON chain_addresses(network,account_id) WHERE retired_at IS NULL`,
  ] };
