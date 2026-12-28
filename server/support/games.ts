import type { PostgresDatabase } from '../database';
import { gameNames } from '../../src/admin/gameNames';
import { CASHIER_DEBIT_SOURCE, CASHIER_RETURN_SOURCE, CASHIER_SOURCE } from '../../src/shared/cashBalance';
import { SKIN_SOURCES } from '../../src/shared/skinStudio';

// What changed the balance of the games of one player, for the assistant: most questions about money that is gone or a win that did not
// come are answered by the stakes and the wins on record. Reading only.

const LINES = 150, CHANGES = 15, OTHERS = 8, DAY = 86_400_000;
const OTHER_SOURCES = ['club-fine', ...Object.values(SKIN_SOURCES), CASHIER_SOURCE, CASHIER_RETURN_SOURCE, CASHIER_DEBIT_SOURCE];
/** What one game took and gave in the last day; amounts are in cents. */
export type GameDay = { game: string; rounds: number; bet: number; win: number; best: number; bestAt: number };
export type GameChange = { source: string; game: string | null; at: number; bet: number; win: number; other: number; balance: number };
const cents = (value: number) => (Math.abs(value) / 100).toFixed(2);

export const dayText = ({ game, rounds, bet, win, best }: GameDay, bestAt: string) => `«${game}»: раундов ${rounds}, ставок на ${cents(bet)} USD, выигрышей на ${cents(win)} USD${best ? `, самый большой ${cents(best)} USD в ${bestAt}` : ''}`;
/** One change in plain words; amounts are in cents. */
export function changeText({ source, game, bet, win, other, balance }: GameChange): string {
  const left = `баланс после этого ${cents(balance)} USD`;
  if (source === 'club-fine') return `штраф клуба ${cents(other - bet + win)} USD, ${left}`;
  if (source === SKIN_SOURCES.atelier || source === SKIN_SOURCES.janitor) return `${source === SKIN_SOURCES.janitor ? 'образы Жоры' : 'ателье'}: ${win > bet ? 'возврат' : 'покупка образа'} ${cents(win - bet + other)} USD, ${left}`;
  if (source === CASHIER_DEBIT_SOURCE) return `касса ${other < 0 ? 'списала' : 'вернула'} ${cents(other)} USD, ${left}`;
  if (source === CASHIER_SOURCE || source === CASHIER_RETURN_SOURCE) return `${other < 0 ? 'отложено на вывод' : source === CASHIER_SOURCE ? 'пополнение из кассы' : 'вывод отменён, деньги вернулись'} ${cents(other)} USD, ${left}`;
  if (!bet && !win) return `начисление ${cents(other)} USD, ${left}`;
  return `игра «${game ?? gameNames[source] ?? source}»: ставка ${cents(bet)} USD, выигрыш ${cents(win)} USD, ${left}`;
}

/** The newest changes, a round with all of its steps as one; the day of every game, for a slot plays fifteen rounds in a minute; and the games with a round that is not finished. */
export async function gameChanges(db: PostgresDatabase, accountId: string, now = Date.now()) {
  const rows = await db.prepare(`WITH l AS (SELECT x.*,coalesce((SELECT q.session_id FROM demo_casino_requests q WHERE q.account_id=x.account_id AND q.id=x.operation_id),x.operation_id) AS round_id
      FROM demo_ledger x WHERE x.account_id=? ORDER BY x.id DESC LIMIT ${LINES})
    SELECT source,max(game_name) AS game,max(created_at) AS at,min(id) AS first,(SELECT min(id) FROM l) AS oldest,(SELECT count(*)::int FROM l) AS lines,
      coalesce(-sum(amount_units) FILTER(WHERE entry_type IN ('bet','rollback')),0)::text AS bet,coalesce(sum(amount_units) FILTER(WHERE entry_type IN ('win','refund')),0)::text AS win,
      coalesce(sum(amount_units) FILTER(WHERE entry_type='deposit'),0)::text AS other,(array_agg(balance_units ORDER BY id DESC))[1]::text AS balance
    FROM l GROUP BY round_id,source ORDER BY max(id) DESC LIMIT ${CHANGES}`).all(accountId);
  // The oldest line read may be the middle of a round: such a round would show a wrong stake.
  const whole = rows.filter(row => Number(row.lines) < LINES || Number(row.first) !== Number(row.oldest));
  const change = (row: Record<string, unknown>): GameChange => ({ source: String(row.source), game: row.game === null ? null : String(row.game), at: Number(row.at), bet: Number(row.bet), win: Number(row.win), other: Number(row.other), balance: Number(row.balance) });
  const changes = whole.map(change), since = changes.at(-1)?.at ?? now;
  // Fines, purchases, withdrawals and top-ups are few and explain most, so older ones are read too.
  const others = await db.prepare(`SELECT source,game_name AS game,created_at AS at,CASE WHEN entry_type IN ('bet','rollback') THEN -amount_units ELSE 0 END::text AS bet,CASE WHEN entry_type IN ('win','refund') THEN amount_units ELSE 0 END::text AS win,
      CASE WHEN entry_type='deposit' THEN amount_units ELSE 0 END::text AS other,balance_units::text AS balance
    FROM demo_ledger WHERE account_id=? AND created_at>? AND created_at<? AND (entry_type='deposit' OR source=ANY(?::text[])) ORDER BY id DESC LIMIT ${OTHERS}`).all(accountId, now - 7 * DAY, since, OTHER_SOURCES);
  const days = await db.prepare(`WITH r AS (SELECT source,max(game_name) AS game,max(created_at) AS at,coalesce(-sum(amount_units) FILTER(WHERE entry_type IN ('bet','rollback')),0) AS bet,coalesce(sum(amount_units) FILTER(WHERE entry_type IN ('win','refund')),0) AS win
      FROM (SELECT x.*,coalesce((SELECT q.session_id FROM demo_casino_requests q WHERE q.account_id=x.account_id AND q.id=x.operation_id),x.operation_id) AS round_id
        FROM demo_ledger x WHERE x.account_id=? AND x.created_at>? AND x.entry_type<>'deposit' AND NOT x.source=ANY(?::text[])) l GROUP BY round_id,source)
    SELECT source,max(game) AS game,count(*)::int AS rounds,sum(bet)::text AS bet,sum(win)::text AS win,max(win)::text AS best,(array_agg(at ORDER BY win DESC))[1] AS best_at FROM r GROUP BY source ORDER BY max(at) DESC LIMIT 8`).all(accountId, now - DAY, OTHER_SOURCES);
  const open = await db.prepare(`SELECT game_id FROM demo_casino_sessions WHERE account_id=? AND state='active' UNION SELECT 'royal-mines' FROM demo_mines_sessions WHERE account_id=? AND state='active'
    UNION SELECT 'royal-flight' FROM demo_flight_sessions WHERE account_id=? AND state='active'`).all(accountId, accountId, accountId);
  const wallet = await db.prepare('SELECT (balance*100+fraction_units)::text AS cents FROM demo_wallets WHERE account_id=?').get(accountId);
  return { balance: cents(Number(wallet?.cents ?? 0)), unfinished: open.map(row => gameNames[String(row.game_id)] ?? String(row.game_id)),
    changes: [...changes, ...others.map(change)],
    day: days.map((row): GameDay => ({ game: String(row.game ?? gameNames[String(row.source)] ?? row.source), rounds: Number(row.rounds), bet: Number(row.bet), win: Number(row.win), best: Number(row.best), bestAt: Number(row.best_at) })) };
}
