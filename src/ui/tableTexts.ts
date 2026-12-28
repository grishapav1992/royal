import { isTableGame, tablesOf, type TableGameId } from '../shared/gameTables';
import type { PvpTable } from '../shared/pvp';
import type { TableStatus } from '../game/tableStatus';
import type { TableSign } from '../game/TableSigns';
import { t, tr } from '../i18n/index';
import { clubUnit } from './clubMoney';
import { stakeText } from './pvpIcons';

export const cutName = (name: string, limit = 12) => { const letters = [...name]; return letters.length > limit ? letters.slice(0, limit - 1).join('') + '…' : name; };
const ALL_BUSY: Record<TableGameId, string> = { chess: t('Все 6 шахматных столов заняты.'), pool: t('Все 3 бильярдных стола заняты.'), hockey: t('Оба стола для аэрохоккея заняты.') };
export const allBusy = (game: TableGameId) => ALL_BUSY[game];
export const freeCount = (status: TableStatus, game: TableGameId, partner?: string) => tr`Свободно столов: ${status.free(game, partner).length} из ${tablesOf(game).length}`;
const stake = (row: PvpTable) => stakeText(row.stakeUnits) + ' ' + clubUnit();
/** The sign above each table of the floor. */
export function tableSign(status: TableStatus, id: string, ownMatch?: string): TableSign {
  const row = status.match(id), result = status.result(id);
  if (row) {
    const [a, b] = row.names.map(name => cutName(name)) as [string, string];
    if (row.status === 'open') return { tone: 'waiting', text: row.match === ownMatch ? tr`Ты ждёшь соперника · ${stake(row)}` : tr`${a || b} ждёт соперника · ${stake(row)}` };
    return row.status === 'arriving' ? { tone: 'waiting', text: tr`${a} и ${b} идут сюда` } : { tone: 'playing', text: tr`${a} и ${b} · ${stake(row)}` };
  }
  if (result) return { tone: 'playing', text: result.winner === null ? t('Ничья') : tr`Победа: ${cutName(result.names[result.winner], 18)}` };
  return status.sitting(id) ? { tone: 'playing', text: t('Стол ещё занят') } : { tone: 'free', text: t('Свободно') };
}
/** Why a game that needs a table cannot be offered now. */
export function tablesObstacle(status: TableStatus, game: string, partner: string) {
  return isTableGame(game) && status.known && !status.free(game, partner).length ? tr`${allBusy(game)} Освободится стол, и можно будет позвать.` : '';
}
