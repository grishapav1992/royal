import { DUEL_PAIR_DAYS, oneSidedWinner, type DuelPair } from '../shared/cashClub';
import { count, date, h, playerLink, plural } from './format';

const dollars = (cents: number) => (cents / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const games = (n: number) => `${count(n)} ${plural(n, 'игра', 'игры', 'игр')}`;

/** Players who play with each other on the money of the cashier. */
export function duelsView(pairs: DuelPair[]) {
  const side = (title: string, s: DuelPair['a']) => `<td data-label="${title}">${playerLink(s.id, s.name, s.email ?? '')}</td>`;
  const rows = pairs.map(pair => {
    const best = oneSidedWinner(pair), [winner, loser] = pair.a.net >= pair.b.net ? [pair.a, pair.b] : [pair.b, pair.a];
    return `<tr data-pair="${h(pair.a.id + ':' + pair.b.id)}">${side('Больше выиграл', winner)}${side('Соперник', loser)}
      <td class="number" data-label="Игр">${count(pair.games)}<small>сегодня ${count(pair.today)}</small></td><td class="number" data-label="Счёт">${count(winner.won)} : ${count(loser.won)}</td>
      <td class="number" data-label="Ставки">${dollars(pair.stakes)}</td><td class="number main" data-label="Перешло"><span><strong>${dollars(Math.max(0, winner.net))}</strong>${best ? ' <span class="badge warn">В одни руки</span>' : ''}</span></td></tr>`;
  }).join('');
  return `<section class="panel duels"><div class="section-head"><h2>Кто с кем играет на деньги</h2><span class="muted">За ${DUEL_PAIR_DAYS} дней, суммы в USD</span></div>`
    + (rows ? `<div class="table-scroll"><table class="cards"><thead><tr><th>Больше выиграл</th><th>Соперник</th><th class="number">Игр</th><th class="number">Счёт</th><th class="number">Ставки</th><th class="number">Перешло</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="panel-note">«В одни руки»: почти все игры выигрывает один и тот же. Это может быть сильный игрок, а может быть один человек с двумя аккаунтами. Посмотри на них перед выплатой.</p>`
      : '<div class="table-empty">За неделю никто не играл с соперником на деньги кассы.</div>') + '</section>';
}

/** The same for one withdrawal: what the player took from an opponent who hardly ever wins. */
export function duelHint(playerId: string, pair: DuelPair | undefined) {
  const winner = pair && oneSidedWinner(pair); if (!winner || winner.id !== playerId) return '';
  const other = pair.a === winner ? pair.b : pair.a;
  return `Выиграл у игрока ${other.name ?? other.id.slice(0, 8)} ${dollars(winner.net)} USD: ${games(winner.won)} из ${count(pair.games)} за ${DUEL_PAIR_DAYS} дней. Проверь, не один ли это человек. Последняя игра ${date(pair.lastAt)}.`;
}
