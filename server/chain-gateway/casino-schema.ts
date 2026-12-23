// The casino's own money on its way out of the Safe to the owner (server/chain-gateway/casino.ts), applied by ChainDepositStore after the
// automatic write-off migration v19. Earlier migrations are never edited.

// One row is one request of the cabinet. signing: the owner's phone has yet to sign it; sending: signed, saved here and given to the network;
// mined: in a block both providers show, not final yet; done: final; cancelled: dropped by the owner before anything was sent.
// safe_nonce and safe_hash: the Safe transaction the owner signs. tx_hash, tx_raw, tx_nonce: the transaction that carries it, from the key
// without rights; tx_raw is null when somebody else carried it out with the same signature (the button «Execute» on the site of Safe).
// mined_at: when it was seen in a block; the count of the casino's money leaves it out a little longer (ChainReserve.recorded).
// tx_from: the key that sent it, which the service may have changed since. sent_by, cancelled_by: who pressed the button.
// note: why a request that was sent waits again ('reverted': the network refused it, 'lost': its number was taken by another transaction of the
// key, 'used': the Safe is past the number of the request, so somebody carried out this transfer or another one); failed_hash is that
// transaction. No balance of the ledger changes: the casino has what its Safe holds above what it owes, and the Safe holds less afterwards.
export const CASINO_MIGRATION = { id: 'chain-gateway-casino-v20',
  statements: [
    `CREATE TABLE chain_casino_withdrawals(id TEXT PRIMARY KEY,actor_id TEXT NOT NULL,network TEXT NOT NULL,chain_id BIGINT NOT NULL,safe TEXT NOT NULL,
      token TEXT NOT NULL,address TEXT NOT NULL CHECK(address ~ '^0x[0-9a-f]{40}$'),units BIGINT NOT NULL CHECK(units>0),reason TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('signing','sending','mined','done','cancelled')),
      safe_nonce BIGINT NOT NULL,safe_hash TEXT NOT NULL CHECK(safe_hash ~ '^0x[0-9a-f]{64}$'),
      tx_hash TEXT,tx_raw TEXT,tx_nonce BIGINT,tx_from TEXT,note TEXT CHECK(note IN ('reverted','lost','used')),failed_hash TEXT,
      created_at BIGINT NOT NULL,sent_at BIGINT,sent_by TEXT,mined_at BIGINT,ended_at BIGINT,cancelled_by TEXT,
      CHECK((state IN ('sending','mined','done'))=(tx_hash IS NOT NULL)),CHECK((tx_raw IS NULL)=(tx_nonce IS NULL)),CHECK((tx_raw IS NULL)=(tx_from IS NULL)),
      CHECK((state IN ('done','cancelled'))=(ended_at IS NOT NULL)))`,
    `CREATE UNIQUE INDEX chain_casino_withdrawals_open ON chain_casino_withdrawals(network) WHERE state IN ('signing','sending','mined')`,
    `CREATE INDEX chain_casino_withdrawals_recent ON chain_casino_withdrawals(created_at DESC)`,
  ] };
