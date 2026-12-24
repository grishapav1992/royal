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

// Deposits of the player that really stayed: credited and not taken back by the network.
const KEPT = `d.state='credited' AND NOT EXISTS(SELECT 1 FROM chain_deposit_finality f WHERE f.id=d.id AND f.state IN ('rolled_back','resolved'))`;

/**
 * The wallet the player mostly pays from; parameters: network, account. The largest sum and not the latest deposit: a deposit address is
 * public, so a stranger could send a dollar to it and have an address of their own offered in the player's withdrawal form.
 */
export const MAIN_SENDER_SQL = `SELECT d.sender FROM chain_deposits d WHERE d.network=? AND d.account_id=? AND d.sender IS NOT NULL AND ${KEPT}
  GROUP BY d.sender ORDER BY sum(d.units) DESC,min(d.created_at),d.sender LIMIT 1`;

/**
 * What the player deposited from the address of the payout `p`, in ledger units: '0' when nothing came from it, null when that is not
 * known because some deposit has no sender.
 */
export const DEPOSITED_FROM_SQL = `(SELECT CASE WHEN sum(d.units) FILTER (WHERE d.sender=p.address)>0 THEN (sum(d.units) FILTER (WHERE d.sender=p.address))::text
  WHEN count(*) FILTER (WHERE d.sender IS NULL)=0 THEN '0' END FROM chain_deposits d WHERE d.network=p.network AND d.account_id=p.account_id AND ${KEPT})`;
