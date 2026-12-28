// Stakes and prizes of the casino games played with the money of the cashier, and looks bought with it, for the owner's report. They live in
// this ledger, not in the payment service, so its report alone shows none of them. Read only.
import type { PostgresDatabase } from '../database';
import type { FinanceFilters, FinanceGroup, FinanceReport } from '../../src/shared/financeAdmin';
import { SKIN_SOURCES } from '../../src/shared/skinStudio';

const UNITS_PER_CENT = 10_000n;
export type CashPlay = { totals: FinanceGroup; games: FinanceGroup[]; players: FinanceGroup[] };

/** What was played and bought by the filters of the report; undefined when they ask for something neither can be. */
export async function cashPlay(db: PostgresDatabase, f: Partial<FinanceFilters>): Promise<CashPlay | undefined> {
  if (!['game', 'purchase'].includes(f.kind ?? 'game') || (f.status ?? 'finished') !== 'finished' || f.minUnits !== undefined || f.maxUnits !== undefined) return;
  const clauses = ["x.entry_type IN ('bet','win','refund','rollback')"], args: unknown[] = [];
  const add = (sql: string, value: unknown) => { clauses.push(sql); args.push(value); };
  if (f.from !== undefined) add('x.created_at>=?', f.from);
  if (f.to !== undefined) add('x.created_at<?', f.to);
  if (f.playerIds) add('x.account_id=ANY(?::text[])', f.playerIds);
  if (f.game) add('x.source=?', f.game);
  // A look is a purchase, not a game: it has no rounds, and the casino keeps all of its price.
  const shop = Object.values(SKIN_SOURCES);
  if (f.kind === 'game' || f.mode) add('NOT x.source=ANY(?::text[])', shop);
  // Against another player the casino keeps only its commission: the stakes of both and the prize of one of them are one game.
  if (f.mode) clauses.push(`x.source ${f.mode === 'pvp' ? '' : 'NOT '}LIKE 'pvp:%'`);
  if (f.kind === 'purchase') add('x.source=ANY(?::text[])', shop);
  // A stake given back is no stake, as in the result of the day (server/risk/store.ts). A paid step inside a round belongs to its round.
  const rows = await db.prepare(`WITH l AS (SELECT x.account_id,CASE WHEN x.source=ANY(?::text[]) THEN '' ELSE x.source END AS source,x.entry_type,x.amount_units,
      coalesce((SELECT q.session_id FROM demo_casino_requests q WHERE q.account_id=x.account_id AND q.id=x.operation_id),x.operation_id) AS round_id,x.source LIKE 'pvp:%' AS shared
      FROM demo_ledger x WHERE ${clauses.join(' AND ')})
    SELECT GROUPING(source) AS no_game,GROUPING(account_id) AS no_player,source,account_id,
      count(DISTINCT CASE WHEN shared THEN '' ELSE account_id||':' END||round_id) FILTER(WHERE entry_type='bet' AND source<>'')::int AS rounds,
      coalesce(-sum(amount_units) FILTER(WHERE entry_type<>'win' AND source<>''),0)::text AS stakes,
      coalesce(sum(amount_units) FILTER(WHERE entry_type='win' AND source<>''),0)::text AS payouts,
      coalesce(-sum(amount_units) FILTER(WHERE source=''),0)::text AS purchases
    FROM l GROUP BY GROUPING SETS((source),(account_id),())`).all(shop, ...args);
  const group = (id: unknown, r: Record<string, any>): FinanceGroup => {
    const stakes = BigInt(r.stakes) * UNITS_PER_CENT, payouts = BigInt(r.payouts) * UNITS_PER_CENT, rounds = Number(r.rounds);
    return { id: String(id), count: rounds, rounds, deposits: '0', withdrawals: '0', stakes: String(stakes), payouts: String(payouts), ggr: String(stakes - payouts),
      adjustments: '0', fees: '0', purchases: String(BigInt(r.purchases) * UNITS_PER_CENT) };
  };
  const all = rows.find(r => Number(r.no_game) && Number(r.no_player));
  return { totals: group('', all ?? { stakes: 0, payouts: 0, rounds: 0, purchases: 0 }),
    games: rows.filter(r => !Number(r.no_game) && r.source !== '').map(r => group(r.source, r)),
    players: rows.filter(r => !Number(r.no_player)).map(r => group(r.account_id, r)) };
}

const PAID_PAGES = 10;
/**
 * Everyone in the payment service's own list. A longer list than one page is read whole only for the page of players (everyone);
 * undefined when it was not read, and then the list keeps its own players only.
 */
export async function paidPlayers(report: FinanceReport, everyone: boolean, read: (page: number) => Promise<FinanceReport>): Promise<Set<string> | undefined> {
  if (report.playerCount <= report.players.length) return new Set(report.players.map(p => p.id));
  const pages = Math.ceil(report.playerCount / 100);
  if (!everyone || pages > PAID_PAGES) return;
  const seen = new Set<string>();
  for (let page = 1; page <= pages; page++) for (const p of (await read(page)).players) seen.add(p.id);
  return seen;
}
/** Players who only played in the period: the payment service knows no operation of theirs, so they follow its own players, page after page. */
export function onlyPlayed(report: FinanceReport, play: CashPlay, paid: Set<string> | undefined): { rows: FinanceGroup[]; count: number } {
  if (!paid) return { rows: [], count: 0 };
  const rest = play.players.filter(p => !paid.has(p.id)).sort((a, b) => b.rounds - a.rounds || (a.id < b.id ? -1 : 1));
  const from = Math.max(0, (report.page - 1) * report.size - report.playerCount);
  return { rows: rest.slice(from, from + Math.max(0, report.size - report.players.length)), count: rest.length };
}

/** The report of the cashier with these games in its totals, games and players. */
export function withCashPlay(report: FinanceReport, play: CashPlay, paid: Set<string> | undefined): FinanceReport {
  const sum = (a: string, b: string) => String(BigInt(a) + BigInt(b));
  const plus = <T extends { rounds: number; stakes: string; payouts: string; ggr: string; purchases: string }>(r: T, p?: FinanceGroup): T => p
    ? { ...r, rounds: r.rounds + p.rounds, stakes: sum(r.stakes, p.stakes), payouts: sum(r.payouts, p.payouts), ggr: sum(r.ggr, p.ggr), purchases: sum(r.purchases, p.purchases) } : r;
  const games = new Map(play.games.map(g => [g.id, g])), players = new Map(play.players.map(p => [p.id, p])), added = onlyPlayed(report, play, paid);
  const own = report.games.map(g => plus(g, games.get(g.id))), more = play.games.filter(g => !report.games.some(r => r.id === g.id));
  return { ...report, cashPlay: true, totals: plus(report.totals, play.totals),
    games: [...own, ...more], gameCount: report.gameCount + more.length,
    players: [...report.players.map(p => plus(p, players.get(p.id))), ...added.rows], playerCount: report.playerCount + added.count };
}
