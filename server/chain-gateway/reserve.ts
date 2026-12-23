import type { PostgresDatabase } from '../database';
import type { CasinoReserve, OwnerCredit } from '../crypto/store';
import { isTestNetwork, type ChainGatewayConfig, type ChainNetwork } from './config';
import type { ChainDepositStore } from './deposits';
import { GONE, UNSETTLED } from './sweeps';

// The casino's own money for a credit from the cabinet (docs/crypto-gateway.md, «Начисление из кабинета»). A credit gives a player money
// nobody transferred, so it may take only what the casino has above everything it owes. This file counts what the casino has in the own
// gateway: the coins in its wallets, asked from the chain, and the deposits still lying on the players' addresses, read from the database.
// What it owes is counted by CryptoStore.adminAdjust under the ledger lock.
// In doubt the sum is smaller: a deposit not final yet, frozen, or on an address being swept now does not count, and a withdrawal already
// sent but not final is missing from the wallet and still owed. The one exception is a transfer a sweep took along before the scanner saw it:
// until it is recorded (minutes), its coins look like the casino's.

/** A provider that does not answer in this time counts as silent: the owner waits for the form, and the game server waits 17 seconds. */
const ANSWER_MS = 8_000;
/** The report of the cabinet shows a reading this old at most. */
const SHOWN_MS = 20_000;

/** Money the owner took out stays out of the count this long after it was seen in a block: the wallets may have been read just before it. */
const MINED_MS = 20_000;

/** The wallet that holds the casino's coins in a network, and null for a network that only receives deposits. */
const treasury = (network: ChainNetwork) => network.payout?.treasury ?? network.sweep?.treasury ?? null;

/** Deposit d lies on an address an unfinished sweep empties: its coins may be in the casino wallet already. */
const SWEEPING = (row: string) => `EXISTS (SELECT 1 FROM chain_sweep_items i JOIN chain_sweeps s ON s.id=i.sweep_id
  WHERE s.state='open' AND s.network=${row}.network AND s.token=${row}.contract AND i.address=${row}.address)`;
/** Its coins are in the casino wallet, or may be there already. */
const MOVED = (row: string) => `((${row}.block_number,${row}.log_index)<=(m.swept_block,m.swept_log) OR ${SWEEPING(row)})`;
const MARK = (row: string) => `LEFT JOIN chain_sweep_marks m ON m.network=${row}.network AND m.token=${row}.contract AND m.address=${row}.address`;

export class ChainReserve implements CasinoReserve {
  private networks: ChainNetwork[];
  private reading?: { at: number; units: Promise<bigint | null> };
  /** realProvider: real money lies at NOWPayments in this ledger, so coins of a test network are nothing to pay it with. */
  constructor(private db: PostgresDatabase, config: ChainGatewayConfig, private held: (network: ChainNetwork, treasury: string) => Promise<bigint>,
    realProvider = false, private now = Date.now, private answerMs = ANSWER_MS) {
    this.networks = config.enabled ? config.networks.filter(n => treasury(n) && !(realProvider && isTestNetwork(n.id, n.chainId))) : [];
  }
  get connected() { return this.networks.length > 0; }
  get test() { return this.networks.every(n => isTestNetwork(n.id, n.chainId)); }

  /** The coins in the casino wallets now, in ledger units. Throws when a network does not answer: unknown is never zero. */
  async wallets(): Promise<bigint> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('The casino wallet balance did not arrive in time')), this.answerMs); });
    try { return (await Promise.race([Promise.all(this.networks.map(n => this.held(n, treasury(n)!))), late])).reduce((a, b) => a + b, 0n); }
    finally { clearTimeout(timer); }
  }
  /** The same for the report, which the owner opens often; null while it is not known. */
  async shown(): Promise<{ units: bigint | null; at: number }> {
    if (!this.reading || this.now() - this.reading.at > SHOWN_MS) this.reading = { at: this.now(), units: this.wallets().catch(() => null) };
    const { at, units } = this.reading;
    return { units: await units, at };
  }

  /**
   * What the database adds to the wallets. units: credited deposits still on the players' addresses, by the rules of a sweep, less coins that
   * came into the wallets but belong to no balance (small transfers kept until the minimum, deposits held or frozen by the check) and less the
   * casino's own money the owner is taking out right now (casino.ts), which the wallets still show, or showed when they were read. Read after
   * wallets(): a sweep that ended in between is then in neither, not in both. waiting: credited deposits left out only for now, because the
   * network has not confirmed them or a sweep is moving them; the owner sees why the reserve is smaller for a while.
   */
  async recorded(): Promise<{ units: bigint; waiting: bigint }> {
    // The coins wallets() asks about: nobody counts or sweeps a coin no longer in the settings.
    const coins = this.networks.flatMap(n => n.tokens.map(t => n.id + '|' + t.contract));
    const row = await this.db.prepare(`SELECT (coalesce(sum(units) FILTER (WHERE NOT waiting),0)
        -coalesce((SELECT sum(d.units) FROM chain_deposits d ${MARK('d')} WHERE d.network||'|'||d.contract=ANY(?) AND d.state<>'credited' AND NOT ${GONE} AND ${MOVED('d')}),0)
        -coalesce((SELECT sum(k.units) FROM chain_deposit_checks k ${MARK('k')} WHERE k.network||'|'||k.contract=ANY(?) AND k.state<>'released' AND ${MOVED('k')}),0)
        -coalesce((SELECT sum(c.units) FROM chain_casino_withdrawals c WHERE c.network||'|'||c.token=ANY(?) AND (c.state='sending' OR c.mined_at>?)),0))::text AS units,
      coalesce(sum(units) FILTER (WHERE waiting),0)::text AS waiting
      FROM (SELECT sum(d.units)-coalesce(m.emptied_units,0) AS units,(${UNSETTLED} OR ${SWEEPING('d')}) AS waiting FROM chain_deposits d ${MARK('d')}
        WHERE d.network||'|'||d.contract=ANY(?) AND d.state='credited' AND m.frozen_at IS NULL
          AND (m.swept_block IS NULL OR (d.block_number,d.log_index)>(m.swept_block,m.swept_log)) AND NOT ${GONE}
        GROUP BY d.network,d.contract,d.address,m.emptied_units,m.swept_block,m.swept_log) q WHERE units>0`).get(coins, coins, coins, this.now() - MINED_MS, coins);
    return { units: BigInt(String(row!.units)), waiting: BigInt(String(row!.waiting)) };
  }
}

/**
 * The owner is written to about every credit made in the cabinet: it may be a thief in the cabinet who credits himself. The alert is saved in
 * the transaction of the credit (CryptoStore.credited): a restart right after it cannot lose the message, and a repeated action adds none.
 */
export async function creditNotice(chain: ChainDepositStore, credit: OwnerCredit) {
  if (!chain.config.enabled) return;
  await chain.recordAlert({ network: '', code: 'balance-credit', subject: credit.id, params: { player: credit.playerId, units: credit.units, kind: credit.kind } },
    `Chain gateway: the owner credited ${credit.units} units to ${credit.playerId} (${credit.kind}, command ${credit.id})`);
}
