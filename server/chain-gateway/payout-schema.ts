// Tables of player payouts (server/chain-gateway/payouts.ts), applied by ChainDepositStore after the sweeper's migration v4.
// No imports, so deposits.ts can apply it without a circular dependency. Earlier migrations are never edited.
// The kind CHECK of chain_usage is replaced once more so payout requests count against the same daily budget as kind 'payout'.
// chain_payouts: one row per payout, its id is the player's browser request id and the id of its crypto_operations row.
//   state: checking (checks 1-3 run), approval (waits for the owner), queued (approved, waits for its turn or for money),
//   sending (signed, nonce taken), sent (in a block, waits for finality), paid (final, the reserve went to the casino),
//   rejected (owner or a check hit), cancelled (by the player before signing, or by the owner's cancel transaction of a stuck payout),
//   failed (the transfer reverted); the last three returned the money. Only paid, rejected, cancelled and failed are final;
//   sending and sent hold one nonce of the casino wallet.
//   created_block: the finalized block when the payout was accepted. The chain is searched from it for a Transfer of the casino wallet to
//   the address for exactly raw_amount before a payout is signed and before money of a signed payout returns: a database restored from
//   a backup may not know a transfer that was made.
//   evidence: JSON of what the chain showed and the database did not explain (a transfer found, a receipt without the transfer), shown
//   to the owner; a payout with evidence is not cancelled by the player and not paid or refunded by itself.
//   checks: JSON of the check results shown to the owner; review: JSON list of why the payout waits for the owner.
//   round counts the signings of a payout at a new nonce: only after a transaction that is not ours took the nonce (proven on both
//   providers) and the owner approved again. A payout with round>0 has signed attempts: the player cannot cancel it.
//   signed_at: when the current round was signed; the daily limits at signing count the amounts of sending, sent and paid payouts by it.
//   cancel_requested_at: the owner asked to cancel the stuck payout; its nonce is then taken by a zero-value transfer to the casino wallet.
//   decision_id: the owner's command that approved or rejected it, so a repeated command is answered as done.
// chain_payout_txs: every signed attempt, saved before it is sent, with the round, nonce, sender, type and gas limit it was signed with;
//   kind transfer (the payout itself) or cancel (the casino wallet to itself). Columns as in chain_sweep_txs.
// chain_payout_networks: the casino wallet's next nonce, fixed when a payout is signed, balances read last, and the owner's stop of
//   payouts on the network (a transaction of the casino wallet that is not ours): stop_seq numbers the stops, so a late resume never
//   lifts a newer one.
// chain_payout_resumes: the owner's resumes, idempotent per command.
// chain_payout_commands: the owner's marks as paid and cancels of stuck payouts, idempotent per command; never changed.
// chain_payout_voids: request ids a player dropped after a lost answer («Не отправлять заявку») while no payout had that id; a later
//   request with such an id is refused, also one still on its way to the service. Never changed.
// Wei amounts and raw token amounts are TEXT: the driver turns a NUMERIC that fits into a JavaScript number (server/database.ts).

export const PAYOUT_STATES = ['checking', 'approval', 'queued', 'sending', 'sent', 'paid', 'rejected', 'cancelled', 'failed'] as const;

export const PAYOUT_MIGRATION = { id: 'chain-gateway-payouts-v5',
  statements: [
    `ALTER TABLE chain_usage DROP CONSTRAINT chain_usage_kind_check,
      ADD CONSTRAINT chain_usage_kind_check CHECK(kind IN ('chain','head','search','safety','retry','receipt','sweep','payout'))`,
    `CREATE TABLE chain_payouts(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),network TEXT NOT NULL,
      chain_id BIGINT NOT NULL CHECK(chain_id>0),token TEXT NOT NULL CHECK(token ~ '^0x[0-9a-f]{40}$'),symbol TEXT NOT NULL CHECK(symbol IN ('USDC','USDT')),
      decimals INTEGER NOT NULL CHECK(decimals IN (6,18)),address TEXT NOT NULL CHECK(address ~ '^0x[0-9a-f]{40}$'),
      amount_units BIGINT NOT NULL CHECK(amount_units>0 AND amount_units<=1000000000000),raw_amount TEXT NOT NULL CHECK(raw_amount ~ '^[1-9][0-9]{0,77}$'),
      state TEXT NOT NULL CHECK(state IN ('checking','approval','queued','sending','sent','paid','rejected','cancelled','failed')),
      approval TEXT CHECK(approval IN ('auto','owner')),checks TEXT NOT NULL DEFAULT '{}',review TEXT NOT NULL DEFAULT '[]',
      check_fails INTEGER NOT NULL DEFAULT 0 CHECK(check_fails>=0),risk_fails INTEGER NOT NULL DEFAULT 0 CHECK(risk_fails>=0),
      next_check_at BIGINT NOT NULL,
      treasury TEXT CHECK(treasury ~ '^0x[0-9a-f]{40}$'),nonce BIGINT CHECK(nonce>=0),tx_type SMALLINT CHECK(tx_type IN (0,2)),
      gas_limit BIGINT CHECK(gas_limit>21000),round INTEGER NOT NULL DEFAULT 0 CHECK(round>=0),accepted_at BIGINT,
      seen_hash TEXT CHECK(seen_hash ~ '^0x[0-9a-f]{64}$'),seen_block BIGINT,seen_block_hash TEXT,
      receipt_checks INTEGER NOT NULL DEFAULT 0,misses INTEGER NOT NULL DEFAULT 0 CHECK(misses>=0),missed_at BIGINT,
      final_hash TEXT CHECK(final_hash ~ '^0x[0-9a-f]{64}$'),final_block BIGINT,gas_used TEXT CHECK(gas_used ~ '^[0-9]{1,78}$'),
      fee_wei TEXT CHECK(fee_wei ~ '^[0-9]{1,78}$'),end_reason TEXT,decision_id TEXT UNIQUE,decided_by TEXT,decided_at BIGINT,decision_reason TEXT,
      created_block BIGINT NOT NULL CHECK(created_block>=0),evidence TEXT,cancel_requested_at BIGINT,
      created_at BIGINT NOT NULL,signed_at BIGINT,ended_at BIGINT,updated_at BIGINT NOT NULL,
      CHECK((state IN ('paid','rejected','cancelled','failed'))=(ended_at IS NOT NULL)),
      CHECK(state NOT IN ('sending','sent') OR (nonce IS NOT NULL AND treasury IS NOT NULL AND gas_limit IS NOT NULL AND tx_type IS NOT NULL)),
      CHECK(state<>'sent' OR seen_hash IS NOT NULL))`,
    `CREATE UNIQUE INDEX chain_payouts_inflight ON chain_payouts(network) WHERE state IN ('sending','sent')`,
    `CREATE UNIQUE INDEX chain_payouts_nonce ON chain_payouts(network,treasury,nonce) WHERE nonce IS NOT NULL`,
    `CREATE INDEX chain_payouts_account ON chain_payouts(account_id,created_at DESC)`,
    `CREATE INDEX chain_payouts_window ON chain_payouts(network,created_at)`,
    `CREATE INDEX chain_payouts_open ON chain_payouts(network,state,created_at) WHERE state IN ('checking','approval','queued','sending','sent')`,
    `CREATE INDEX chain_payouts_signed ON chain_payouts(network,signed_at) WHERE state IN ('sending','sent','paid')`,
    `CREATE UNIQUE INDEX chain_payouts_final ON chain_payouts(final_hash) WHERE final_hash IS NOT NULL`,
    `CREATE TABLE chain_payout_txs(hash TEXT PRIMARY KEY CHECK(hash ~ '^0x[0-9a-f]{64}$'),payout_id TEXT NOT NULL REFERENCES chain_payouts(id),
      round INTEGER NOT NULL CHECK(round>=1),nonce BIGINT NOT NULL CHECK(nonce>=0),attempt INTEGER NOT NULL CHECK(attempt>=1),raw TEXT NOT NULL CHECK(raw ~ '^0x([0-9a-f]{2})+$'),
      kind TEXT NOT NULL CHECK(kind IN ('transfer','cancel')),sender TEXT NOT NULL CHECK(sender ~ '^0x[0-9a-f]{40}$'),tx_type SMALLINT NOT NULL CHECK(tx_type IN (0,2)),
      gas_limit BIGINT NOT NULL CHECK(gas_limit>=21000),
      max_fee_wei TEXT NOT NULL CHECK(max_fee_wei ~ '^[0-9]{1,78}$'),tip_wei TEXT NOT NULL CHECK(tip_wei ~ '^[0-9]{1,78}$'),
      created_at BIGINT NOT NULL,sends INTEGER NOT NULL DEFAULT 0,last_sent_at BIGINT,accepted_at BIGINT,
      unclassified INTEGER NOT NULL DEFAULT 0 CHECK(unclassified>=0),unanswered INTEGER NOT NULL DEFAULT 0 CHECK(unanswered>=0),
      refusal TEXT CHECK(refusal IN ('nonce-low','underpriced','funds','rejected')),UNIQUE(payout_id,attempt))`,
    `CREATE INDEX chain_payout_txs_payout ON chain_payout_txs(payout_id,round,attempt)`,
    `CREATE TABLE chain_payout_networks(network TEXT PRIMARY KEY,treasury TEXT NOT NULL CHECK(treasury ~ '^0x[0-9a-f]{40}$'),
      next_nonce BIGINT CHECK(next_nonce>=0),gas_wei TEXT CHECK(gas_wei ~ '^[0-9]{1,78}$'),gas_at BIGINT,balances TEXT NOT NULL DEFAULT '{}',
      balances_at BIGINT,stopped_reason TEXT,stopped_at BIGINT,stop_seq BIGINT NOT NULL DEFAULT 0,updated_at BIGINT NOT NULL)`,
    `CREATE TABLE chain_payout_resumes(command_id TEXT PRIMARY KEY,network TEXT NOT NULL,stop_seq BIGINT NOT NULL,stopped_reason TEXT NOT NULL,
      actor_id TEXT NOT NULL,reason TEXT NOT NULL,created_at BIGINT NOT NULL,UNIQUE(network,stop_seq))`,
    `CREATE TABLE chain_payout_commands(command_id TEXT PRIMARY KEY,payout_id TEXT NOT NULL REFERENCES chain_payouts(id),
      action TEXT NOT NULL CHECK(action IN ('mark-paid','cancel-stuck')),tx_hash TEXT CHECK(tx_hash ~ '^0x[0-9a-f]{64}$'),actor_id TEXT NOT NULL,
      reason TEXT NOT NULL,created_at BIGINT NOT NULL,CHECK((action='mark-paid')=(tx_hash IS NOT NULL)))`,
    `CREATE UNIQUE INDEX chain_payout_commands_cancel ON chain_payout_commands(payout_id) WHERE action='cancel-stuck'`,
    `CREATE TABLE chain_payout_voids(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),created_at BIGINT NOT NULL)`,
  ] };

// Migration v7, applied after chain-gateway-environment-v6; v5 and v6 are never edited.
// chain_payouts.scanned_block: the last block, final on both providers, up to which both providers showed no Transfer of the payout
//   (an own attempt or one no payout of the database explains) from created_block on, for every casino wallet in scanned_senders
//   (sorted, comma separated). A search for the payout starts after it; NULL: from created_block. Final blocks do not change, so it never
//   needs to be searched again by this database. A database restored from a backup carries the older value, and the blocks after it,
//   with any transfer the newer database made, are searched again.
export const PAYOUT_SCAN_MIGRATION = { id: 'chain-gateway-payout-scan-v7',
  statements: [
    `ALTER TABLE chain_payouts ADD COLUMN scanned_block BIGINT CHECK(scanned_block>=0),
      ADD COLUMN scanned_senders TEXT CHECK(scanned_senders ~ '^0x[0-9a-f]{40}(,0x[0-9a-f]{40})*$'),
      ADD CONSTRAINT chain_payouts_scanned CHECK((scanned_block IS NULL)=(scanned_senders IS NULL))`,
  ] };

// Migration v13, applied after chain-gateway-finality-v12; v1 to v12 are never edited.
// Safe mode (owner decision of 17.12.2026): the money leaves the Safe (the treasury), but the transaction is sent by the payout module's
// payer, whose nonces are counted. The owner can replace the payer (setPayer) while the Safe stays, so the nonce belongs to the sender,
// not to the treasury.
// chain_payouts.sender: the account whose nonce the payout holds when that is not the treasury itself (the payer in Safe mode); NULL when
//   the treasury sends its own transfers (direct payouts, every row before this migration).
// chain_payout_networks.sender: likewise, the account next_nonce belongs to; NULL: the treasury.
// chain_payouts_nonce is replaced: one payout per network, sending account and nonce.
// chain_payout_networks.pause_*: the pause of the Safe module the payout key sends once when it is found used outside the service
//   (payouts.ts, safePause). pause_seq: the stop_seq it answers (one pause per stop, claimed before anything is signed); pause_state:
//   signing (claimed), sent, paused (both providers show the module paused), failed (not built, signed or sent: pause_cause says why),
//   late (sent, not on chain after 10 minutes); pause_hash and pause_nonce: the transaction sent; pause_at: the last change.
export const PAYOUT_SENDER_MIGRATION = { id: 'chain-gateway-payout-sender-v13',
  statements: [
    `ALTER TABLE chain_payouts ADD COLUMN sender TEXT CHECK(sender ~ '^0x[0-9a-f]{40}$')`,
    `ALTER TABLE chain_payout_networks ADD COLUMN sender TEXT CHECK(sender ~ '^0x[0-9a-f]{40}$')`,
    `ALTER TABLE chain_payout_networks ADD COLUMN pause_seq BIGINT CHECK(pause_seq>=0),
      ADD COLUMN pause_state TEXT CHECK(pause_state IN ('signing','sent','paused','failed','late')),
      ADD COLUMN pause_cause TEXT CHECK(pause_cause IN ('key','nonce','network','signer','send','restart')),
      ADD COLUMN pause_hash TEXT CHECK(pause_hash ~ '^0x[0-9a-f]{64}$'),
      ADD COLUMN pause_nonce NUMERIC(20,0) CHECK(pause_nonce>=0),
      ADD COLUMN pause_at BIGINT,
      ADD CONSTRAINT chain_payout_networks_pause CHECK((pause_seq IS NULL)=(pause_state IS NULL) AND (pause_state IS NULL)=(pause_at IS NULL)
        AND (pause_cause IS NULL OR pause_state='failed') AND ((pause_hash IS NULL)=(pause_nonce IS NULL)))`,
    `CREATE UNIQUE INDEX chain_payouts_sender_nonce ON chain_payouts(network,(coalesce(sender,treasury)),nonce) WHERE nonce IS NOT NULL`,
    `DROP INDEX chain_payouts_nonce`,
  ] };
