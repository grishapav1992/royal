// The owner's Telegram notices of the gateway journal (server/chain-gateway/notices.ts), applied by ChainDepositStore after the payout sender
// migration v13. No imports, so deposits.ts can apply it without a circular dependency. Earlier migrations are never edited.
// chain_alert_messages has one row per network and alert key of chain_alerts (the UTC day is not part of it) the owner was written to about:
//   covered_at, covered_day, covered_repeats: last_at, day and repeats of the alert the owner knows of: those of the last message, moved on
//     while the same condition goes on. What is raised after them is news.
//   sent_at: when Telegram accepted the last message with it.
// The row with network '' and alert_key 'enabled' is the greeting: alerts up to its covered_at are older than the notices and stay in the
// cabinet only.

export const ALERT_MESSAGE_MIGRATION = { id: 'chain-gateway-alert-messages-v14',
  statements: [
    `CREATE TABLE chain_alert_messages(network TEXT NOT NULL,alert_key TEXT NOT NULL,covered_at BIGINT NOT NULL,
      covered_day TEXT NOT NULL CHECK(covered_day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),covered_repeats INTEGER NOT NULL CHECK(covered_repeats>=0),
      sent_at BIGINT NOT NULL,PRIMARY KEY(network,alert_key))`,
  ] };
