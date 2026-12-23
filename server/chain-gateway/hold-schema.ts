// Daily balance reads of addresses a frozen deposit keeps out of sweeps, applied by ChainDepositStore after the address versions migration
// v10. No imports, so deposits.ts can apply it without a circular dependency. Earlier migrations are never edited.
// The factory's sweep accepts its sweeper (the gas payer) and the casino wallet (contracts/crypto-gateway/RoyalDepositFactory.sol), so money
// can still leave an address a frozen deposit holds by a sweep the casino wallet sends itself (or the gas key used outside the service, or
// the token issuer): the sweeper reads the token balance of every address and token a frozen deposit holds back once a day
// (ChainSweeper.recheckHolds) and keeps here what is missing.
// chain_hold_rechecks has one row per network, token and address:
//   swept_block, swept_log: the sweep mark of the address and token the balance was compared against (NULL: never swept); a row whose mark
//     differs from the current one says nothing any more (a sweep of the casino moved the mark).
//   left_units: ledger units that left the address after that mark without a sweep of the casino, 0 when the balance covers the deposits
//     recorded after the mark (within dust). ChainDepositStore.status no longer counts them as credited money the casino covers.
//   reported_units, reported_at: the missing amount last reported to the owner for that mark (alert sweep-hold-moved).

export const HOLD_RECHECK_MIGRATION = { id: 'chain-gateway-holds-v11',
  statements: [
    `CREATE TABLE chain_hold_rechecks(network TEXT NOT NULL,token TEXT NOT NULL CHECK(token ~ '^0x[0-9a-f]{40}$'),
      address TEXT NOT NULL CHECK(address ~ '^0x[0-9a-f]{40}$'),swept_block BIGINT,swept_log INTEGER CHECK(swept_log>=-1),
      checked_at BIGINT NOT NULL,left_units BIGINT NOT NULL CHECK(left_units>=0),reported_units BIGINT NOT NULL CHECK(reported_units>=0),
      reported_at BIGINT,updated_at BIGINT NOT NULL,PRIMARY KEY(network,token,address),CHECK((swept_block IS NULL)=(swept_log IS NULL)),
      CHECK((reported_units=0)=(reported_at IS NULL)))`,
    `CREATE INDEX chain_hold_rechecks_due ON chain_hold_rechecks(network,checked_at)`,
  ] };
