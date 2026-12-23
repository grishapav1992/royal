import { gameTable, tableOfSeat, tablesOf, type TableGameId } from '../shared/gameTables';
import type { PvpTable } from '../shared/pvp';

type Sitting = { id: string; seat: string; connected?: boolean };
/** What happens at the tables, as this player sees it. */
export class TableStatus {
  rows: readonly PvpTable[] = [];
  /** False on a server that does not limit the tables. */
  known = false;
  /** Tables where the time of a move runs out. */
  late: readonly string[] = [];
  private players: readonly Sitting[] = []; private self = '';
  setRows(rows: readonly PvpTable[] | undefined) { this.known = !!rows; this.rows = rows ?? []; }
  setPlayers(players: readonly Sitting[], self: string) { this.players = players; this.self = self; }
  /** A held table. A finished match holds nothing, it is only still on the sign. */
  match(id: string) { return this.rows.find(row => row.id === id && row.status !== 'finished'); }
  result(id: string) { return this.match(id) ? undefined : this.rows.find(row => row.id === id); }
  /** Someone else still sits here without a match. The two of a pair do not keep their own table from each other. */
  sitting(id: string, partner?: string) { return this.players.some(p => p.id !== this.self && p.id !== partner && p.connected !== false && tableOfSeat(p.seat)?.table.id === id); }
  isFree(id: string, partner?: string) { return !!gameTable(id) && !this.match(id) && !this.sitting(id, partner); }
  /** Tables for this player, or for the pair with `partner`, as the server counts them. */
  free(game: TableGameId, partner?: string) { return tablesOf(game).filter(table => this.isFree(table.id, partner)); }
}
