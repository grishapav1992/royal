import type { Facing } from './movement';

/** Games of the second floor that need a real table. Each table holds one pair. */
export type TableGameId = 'chess' | 'pool' | 'hockey';
export type GameTable = { id: string; game: TableGameId; /** The middle of the front legs. */ x: number; y: number };
const row = (game: TableGameId, points: readonly (readonly [number, number])[]): GameTable[] => points.map(([x, y], i) => ({ id: `${game}-${i + 1}`, game, x, y }));
export const GAME_TABLES: readonly GameTable[] = [
  ...row('chess', [[1430, 955], [1700, 955], [1970, 955], [1430, 1125], [1700, 1125], [1970, 1125]]),
  ...row('pool', [[562, 484], [215, 484], [1740, 484]]),
  ...row('hockey', [[1125, 485], [1290, 485]]),
];
export const isTableGame = (game: unknown): game is TableGameId => game === 'chess' || game === 'pool' || game === 'hockey';
export const tablesOf = (game: string) => GAME_TABLES.filter(table => table.game === game);
export const gameTable = (id: unknown) => GAME_TABLES.find(table => table.id === id);
export type TableSide = 0 | 1;
export type TableSeat = { id: string; x: number; y: number; entry: { x: number; y: number }; facing: Facing };
export const tableSeatId = (table: string, side: TableSide) => `table:${table}:${side}`;
/** Chess players sit on chairs, the others stand at the edge of their table. */
export function tableSeat(table: GameTable, side: TableSide): TableSeat {
  const id = tableSeatId(table.id, side), left = side === 0, { x, y } = table;
  if (table.game === 'chess') { const at = x + (left ? -90 : 90); return { id, x: at, y: y - 5, entry: { x: at, y: y + 24 }, facing: left ? 'right' : 'left' }; }
  const point = table.game === 'pool' ? left ? { x: x - 70, y: y + 34 } : { x: x + 142, y: y - 6 } : left ? { x, y: y + 34 } : { x, y: y - 124 };
  return { id, ...point, entry: point, facing: table.game === 'pool' && !left ? 'left' : left ? 'up' : 'down' };
}
export function tableOfSeat(seat: string | undefined): { table: GameTable; side: TableSide } | undefined {
  const [kind, id, side] = (seat ?? '').split(':'), table = kind === 'table' ? gameTable(id) : undefined;
  return table && { table, side: side === '1' ? 1 : 0 };
}
export const isStandingSeat = (seat: string | undefined) => { const at = tableOfSeat(seat); return !!at && at.table.game !== 'chess'; };
/** Where a visitor stops in front of a table. */
export const tableEntry = (table: GameTable) => ({ x: table.x, y: table.y + 35 });
/** What nobody can walk through: the table, together with its chairs. */
export function tableSolid({ game, x, y }: GameTable) {
  return game === 'chess' ? { x: x - 117, y: y - 78, w: 234, h: 75 } : game === 'pool' ? { x: x - 110, y: y - 134, w: 220, h: 128 } : { x: x - 50, y: y - 105, w: 100, h: 98 };
}
/** The painted table, for presses and signs. */
export function tableArea({ game, x, y }: GameTable) {
  return game === 'chess' ? { x: x - 118, y: y - 96, w: 236, h: 98 } : game === 'pool' ? { x: x - 116, y: y - 137, w: 232, h: 137 } : { x: x - 52, y: y - 155, w: 104, h: 155 };
}
