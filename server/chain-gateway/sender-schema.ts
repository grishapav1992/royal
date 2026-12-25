// Who sent a deposit, applied by ChainDepositStore after the casino withdrawals migration v20. Earlier migrations are never edited.

// sender: topic 1 of the Transfer log, the wallet or the exchange the coins came from. Null for coins issued on the network (a mint, for
// example USDC from another network) and for deposits credited before this column that the risk check never saw.
export const DEPOSIT_SENDER_MIGRATION = { id: 'chain-gateway-deposit-sender-v21',
  statements: [
    `ALTER TABLE chain_deposits ADD COLUMN sender TEXT CHECK(sender ~ '^0x[0-9a-f]{40}$' AND sender<>'0x0000000000000000000000000000000000000000')`,
    `UPDATE chain_deposits d SET sender=k.sender FROM chain_deposit_checks k WHERE k.id=d.id AND k.sender<>'0x0000000000000000000000000000000000000000'`,
  ] };

const ZERO_TOPIC = '0x' + '0'.repeat(64);
/** The sender of a Transfer log, or null when there is none to name. */
export const transferSender = (topic: string | undefined) =>
  topic !== ZERO_TOPIC && /^0x0{24}[0-9a-f]{40}$/.test(topic ?? '') ? '0x' + topic!.slice(26) : null;

// Deposits of the player that really stayed: credited, not taken back by the network, not written off by the owner.
const KEPT = `d.state='credited' AND NOT EXISTS(SELECT 1 FROM chain_deposit_finality f WHERE f.id=d.id
  AND (f.state='rolled_back' OR (f.state='resolved' AND f.taken_units IS NOT NULL AND f.return_id IS NULL)))`;

// The ids of the two TRON networks (isTronId in family.ts).
const TRON = `('tron','tron-nile')`;
/**
 * The one wallet behind every deposit of the player, on all networks, when it also paid on this network; parameters: account, network, network.
 * The networks of TRON stand apart from the others: a player's wallet there is another one, and each kind has its own answer. No row
 * when a second wallet paid or a deposit has no known sender. A deposit address is public: a stranger could send a little more than the
 * player did to it, and neither the latest nor the largest sender would then be the player's.
 */
export const ONLY_SENDER_SQL = `SELECT min(d.sender) AS sender FROM chain_deposits d WHERE d.account_id=? AND (d.network IN ${TRON})=(?::text IN ${TRON}) AND ${KEPT}
  HAVING count(DISTINCT d.sender)=1 AND count(*)=count(d.sender) AND bool_or(d.network=?)`;

/** The networks the player's deposits came by; parameter: account. */
export const HOME_NETWORKS_SQL = `SELECT DISTINCT d.network FROM chain_deposits d WHERE d.account_id=? AND ${KEPT}`;

/**
 * What the player deposited on all networks: from the address of the payout `p`, in all, and in deposits whose sender is not known.
 * Ledger units.
 */
export const DEPOSITED_SQL = `(SELECT json_build_object('from',coalesce(sum(d.units) FILTER (WHERE d.sender=p.address),0)::text,'total',coalesce(sum(d.units),0)::text,
  'unknown',coalesce(sum(d.units) FILTER (WHERE d.sender IS NULL),0)::text)::text FROM chain_deposits d WHERE d.account_id=p.account_id AND ${KEPT})`;
