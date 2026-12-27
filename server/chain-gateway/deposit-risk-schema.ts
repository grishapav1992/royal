// Tables of the deposit risk check (owner decision of 16.12), applied by ChainDepositStore after the payout scan migration v7.
// No imports, so deposits.ts can apply it without a circular dependency. Earlier migrations are never edited.
// MistTrack scores the sender of every deposit (topic 1 of its Transfer log) before the deposit is credited, small ones included.
// chain_deposits keeps its meaning: a row appears there only once a deposit goes the normal way (credited, pooled or a ledger review).
// chain_deposit_checks: one row per deposit held by the check, its id is the deposit key network:transaction:log.
//   state: checking (MistTrack is asked, a failure is retried with a growing pause), review (score at or above the network's holdScore,
//   no answer for an hour or settings that do not allow the check: the owner decides), frozen (the owner's final no: never credited and
//   never swept) and released (the deposit went the normal way and has its row in chain_deposits).
//   While a row of an address and token is checking, review or frozen, the sweeper leaves that address and token alone.
//   cause: why the deposit waits for the owner; error: the fixed code of the last failed request, never the provider's text, URL or key.
//   found_at: when a search or the daily pass found the transfer, so a credit after the check ends the same searches as before.
//   decision_id: the owner's command that credited or froze it, so a repeated command is answered as done.
// chain_sender_risk: successful scores of a sender on a network, reused for 24 hours; failed requests are never kept.
// Raw token amounts are TEXT: the driver turns a NUMERIC that fits into a JavaScript number (server/database.ts).

export const DEPOSIT_CHECK_STATES = ['checking', 'review', 'frozen', 'released'] as const;
export const DEPOSIT_CHECK_CAUSES = ['score', 'no-answer', 'settings', 'mint'] as const;

export const DEPOSIT_RISK_MIGRATION = { id: 'chain-gateway-deposit-risk-v8',
  statements: [
    `CREATE TABLE chain_deposit_checks(id TEXT PRIMARY KEY CHECK(id ~ '^[a-z][a-z0-9-]{1,31}:0x[0-9a-f]{64}:[0-9]{1,6}$'),
      network TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES accounts(id),address TEXT NOT NULL CHECK(address ~ '^0x[0-9a-f]{40}$'),
      token TEXT NOT NULL,contract TEXT NOT NULL CHECK(contract ~ '^0x[0-9a-f]{40}$'),sender TEXT NOT NULL CHECK(sender ~ '^0x[0-9a-f]{40}$'),
      tx_hash TEXT NOT NULL,log_index INTEGER NOT NULL CHECK(log_index>=0),block_number BIGINT NOT NULL CHECK(block_number>=0),block_hash TEXT NOT NULL,
      raw_amount TEXT NOT NULL CHECK(raw_amount ~ '^[0-9]{1,78}$'),units BIGINT NOT NULL CHECK(units>=0),log_json TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('checking','review','frozen','released')),
      score INTEGER CHECK(score BETWEEN 0 AND 100),level TEXT NOT NULL DEFAULT '' CHECK(level IN ('','Low','Moderate','High','Severe')),
      scored_at BIGINT,cause TEXT CHECK(cause IN ('score','no-answer','settings')),error TEXT CHECK(error ~ '^[A-Za-z0-9-]{1,40}$'),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),next_try_at BIGINT NOT NULL,found_at BIGINT NOT NULL,created_at BIGINT NOT NULL,
      held_at BIGINT,released_at BIGINT,updated_at BIGINT NOT NULL,
      decision TEXT CHECK(decision IN ('credit','freeze')),decision_id TEXT UNIQUE,decided_by TEXT,decided_at BIGINT,decision_reason TEXT,
      CHECK((decision IS NULL)=(decision_id IS NULL) AND (decision IS NULL)=(decided_by IS NULL) AND (decision IS NULL)=(decided_at IS NULL)
        AND (decision IS NULL)=(decision_reason IS NULL)),
      CHECK(state<>'frozen' OR decision IS NOT DISTINCT FROM 'freeze'),CHECK(decision IS DISTINCT FROM 'freeze' OR state='frozen'),
      CHECK(state NOT IN ('review','frozen') OR (cause IS NOT NULL AND held_at IS NOT NULL)),
      CHECK((state='released')=(released_at IS NOT NULL)))`,
    `CREATE INDEX chain_deposit_checks_due ON chain_deposit_checks(network,next_try_at) WHERE state='checking'`,
    `CREATE INDEX chain_deposit_checks_open ON chain_deposit_checks(state,created_at DESC) WHERE state<>'released'`,
    `CREATE INDEX chain_deposit_checks_address ON chain_deposit_checks(network,contract,address) WHERE state<>'released'`,
    `CREATE INDEX chain_deposit_checks_account ON chain_deposit_checks(account_id,created_at DESC)`,
    `CREATE TABLE chain_sender_risk(network TEXT NOT NULL,address TEXT NOT NULL CHECK(address ~ '^0x[0-9a-f]{40}$'),
      score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 100),level TEXT NOT NULL CHECK(level IN ('','Low','Moderate','High','Severe')),
      checked_at BIGINT NOT NULL,PRIMARY KEY(network,address))`,
    `CREATE INDEX chain_sender_risk_age ON chain_sender_risk(checked_at)`,
  ] };

// Migration v9, applied after v8 (v8 is never edited once applied, even by a test database).
// chain_deposit_checks.cause gains 'mint': a transfer from the zero address (coins issued on this network, for example by a transfer of
//   USDC from another network) has no sender MistTrack could score, so it waits for the owner without a request.
// chain_risk_usage: MistTrack requests of the deposit check per UTC day, against mistTrackDailyRequests of the gateway file. A request is
//   counted in the same statement that checks the budget, before it is made, so a restart or a second process never goes over it.
export const DEPOSIT_RISK_USAGE_MIGRATION = { id: 'chain-gateway-deposit-risk-v9',
  statements: [
    `ALTER TABLE chain_deposit_checks DROP CONSTRAINT chain_deposit_checks_cause_check,
      ADD CONSTRAINT chain_deposit_checks_cause_check CHECK(cause IN ('score','no-answer','settings','mint'))`,
    `CREATE TABLE chain_risk_usage(day TEXT PRIMARY KEY CHECK(day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),requests BIGINT NOT NULL CHECK(requests>=1),
      updated_at BIGINT NOT NULL)`,
  ] };

// Migration v25, applied after the wallet watch v24. Transfers below the smallest deposit may not spend the paid requests of everybody:
// chain_deposit_checks.waits: 'small', the player's small transfers do not reach the smallest deposit together, so nothing could be credited
//   and nobody is asked; 'share', the requests for small transfers are spent today. NULL: checked as usual. asked_from: the hour without an
//   answer (RISK_ANSWER_MS) counts from here once the wait is over, not from created_at.
// chain_risk_usage.small: how many of the day's requests were for such transfers, against their common share.
// chain_risk_players: MistTrack requests of the deposit check per player and UTC day, against the player's share of mistTrackDailyRequests.
export const SMALL_CHECKS_MIGRATION = { id: 'chain-gateway-small-checks-v25',
  statements: [
    `ALTER TABLE chain_deposit_checks ADD COLUMN waits TEXT CHECK(waits IN ('small','share')),ADD COLUMN asked_from BIGINT`,
    `CREATE INDEX chain_deposit_checks_waiting ON chain_deposit_checks(account_id) WHERE state='checking' AND waits IS NOT NULL`,
    `ALTER TABLE chain_risk_usage ADD COLUMN small BIGINT NOT NULL DEFAULT 0 CHECK(small>=0)`,
    `CREATE TABLE chain_risk_players(day TEXT NOT NULL CHECK(day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),account_id TEXT NOT NULL,
      requests BIGINT NOT NULL CHECK(requests>=1),PRIMARY KEY(day,account_id))`,
  ] };
