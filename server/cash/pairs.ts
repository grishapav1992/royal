// Who plays against whom with the money of the cashier (docs/crypto-gateway.md, «Игры с соперником»). Read only.
import type { PostgresDatabase } from '../database';
import { CASH_DAY, DUEL_PAIR_DAYS, oneSidedWinner, type DuelPair } from '../../src/shared/cashClub';

/** Pairs of the last days: those where one side takes nearly everything first, then those who play the most. */
export async function duelPairs(db: PostgresDatabase, now: number, options: { players?: string[]; limit?: number } = {}): Promise<DuelPair[]> {
  const { players, limit = 25 } = options;
  if (players && !players.length) return [];
  const rows = await db.prepare(`SELECT a.account_id AS a,b.account_id AS b,count(*)::int AS games,count(*) FILTER(WHERE m.updated_at>=?)::int AS today,
      sum(m.stake_units*2)::text AS stakes,max(m.updated_at) AS last_at,
      count(*) FILTER(WHERE m.winner_id=a.account_id)::int AS won_a,count(*) FILTER(WHERE m.winner_id=b.account_id)::int AS won_b,
      sum(CASE WHEN m.winner_id=a.account_id THEN m.stake_units-m.fee_units ELSE -m.stake_units END)::text AS net_a,
      sum(CASE WHEN m.winner_id=b.account_id THEN m.stake_units-m.fee_units ELSE -m.stake_units END)::text AS net_b
    FROM virtual_pvp_banks m JOIN virtual_pvp_holds a ON a.match_id=m.match_id JOIN virtual_pvp_holds b ON b.match_id=m.match_id AND b.account_id>a.account_id
    WHERE m.state='settled' AND m.updated_at>=? ${players ? 'AND (a.account_id=ANY(?::text[]) OR b.account_id=ANY(?::text[]))' : ''} GROUP BY 1,2`)
    .all(now - CASH_DAY, now - DUEL_PAIR_DAYS * CASH_DAY, ...(players ? [players, players] : []));
  return rows.map((r): DuelPair => ({ a: { id: String(r.a), won: Number(r.won_a), net: Number(r.net_a) }, b: { id: String(r.b), won: Number(r.won_b), net: Number(r.net_b) },
    games: Number(r.games), today: Number(r.today), stakes: Number(r.stakes), lastAt: Number(r.last_at) }))
    .sort((x, y) => Number(!!oneSidedWinner(y)) - Number(!!oneSidedWinner(x)) || y.games - x.games || y.lastAt - x.lastAt).slice(0, limit);
}
