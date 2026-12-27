// How far the casino wallet of a network was looked at for transfers the service did not make (ChainPayouts.watch), applied by
// ChainDepositStore after the TRON migration v23. No imports, as in the other schemas. Earlier migrations are never edited.
// block: the last final block read; another casino wallet starts from its own first look.
export const WATCH_MIGRATION = { id: 'chain-gateway-wallet-watch-v24',
  statements: [
    `CREATE TABLE chain_wallet_watch(network TEXT PRIMARY KEY,treasury TEXT NOT NULL CHECK(treasury ~ '^0x[0-9a-f]{40}$'),
      block BIGINT NOT NULL CHECK(block>=0),updated_at BIGINT NOT NULL)`,
  ] };
