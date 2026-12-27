import type { FinanceOperation, FinanceReport } from '../shared/financeAdmin';
import { FINANCE_KINDS } from '../shared/financeAdmin';
import type { ChainCasinoView } from '../shared/chainCasino';
import { DAY, count, day, dayStart, gameTitle, h, moment, money, playerLink, plural, signed, tone } from './format';

/** What an operation did to the balance; while it is not finished, what it will do. */
export const operationSum = (r: FinanceOperation) => r.deltaUnits !== '0' || r.status === 'failed' ? r.deltaUnits : r.kind === 'withdrawal' ? '-' + r.amountUnits : r.kind === 'deposit' ? r.amountUnits : '0';
const TOKENS: Record<string, string> = { usdcbase: 'USDC, Base', usdttrc20: 'USDT, TRON' };
const NETWORKS: Record<string, string> = { base: 'Base', ethereum: 'Ethereum', optimism: 'Optimism', bnb: 'BNB Chain', polygon: 'Polygon', arbitrum: 'Arbitrum', avalanche: 'Avalanche', tron: 'TRON',
  'base-sepolia': 'Base Sepolia', 'ethereum-sepolia': 'Ethereum Sepolia', 'optimism-sepolia': 'Optimism Sepolia', 'bnb-testnet': 'BNB Testnet', 'polygon-amoy': 'Polygon Amoy',
  'arbitrum-sepolia': 'Arbitrum Sepolia', 'avalanche-fuji': 'Avalanche Fuji', 'tron-nile': 'TRON Nile' };
/** The coin of an operation and its network: «USDT, Polygon». */
export const operationCoin = (r: FinanceOperation) => (TOKENS[r.currency] ?? r.currency.toUpperCase()) + (r.network ? ', ' + (NETWORKS[r.network] ?? r.network) : '');
/** The game or the coin of an operation, or why the owner changed the balance. */
export const operationNote = (r: FinanceOperation) => r.kind === 'adjustment' ? r.reason : r.game ? gameTitle(r.game) + (r.mode === 'pvp' ? ', против игрока' : '') : operationCoin(r);

/** The last seven days by the calendar of Moscow, also those without operations. */
function week(report: FinanceReport) {
  const known = new Map(report.days.map(d => [d.date, d])), today = dayStart(day(report.generatedAt));
  return Array.from({ length: 7 }, (_, i) => { const date = day(today - (6 - i) * DAY); return known.get(date) ?? { date, deposits: '0', withdrawals: '0', ggr: '0' }; });
}
function chart(report: FinanceReport) {
  const days = week(report), sum = (key: 'deposits' | 'withdrawals') => String(days.reduce((n, d) => n + BigInt(d[key]), 0n));
  const max = days.reduce((n, d) => [BigInt(d.deposits), BigInt(d.withdrawals), n].reduce((a, b) => a > b ? a : b), 0n), height = (v: string) => max ? Number(BigInt(v) * 1000n / max) / 10 : 0;
  const bar = (v: string, kind: string) => `<i class="${kind}" style="height:${height(v)}%"${v === '0' ? ' hidden' : ''}></i>`;
  return `<section class="panel week"><div class="section-head"><h2>Последние 7 дней</h2><span class="legend"><span class="in">Пополнения ${money(sum('deposits'))}</span><span class="out">Выводы ${money(sum('withdrawals'))}</span></span></div>`
    + (max ? `<div class="chart" role="img" aria-label="Пополнения и выводы за последние 7 дней: ${days.map(d => `${d.date.slice(8)}.${d.date.slice(5, 7)} ${money(d.deposits)} и ${money(d.withdrawals)}`).join(', ')}">${days.map(d =>
      `<div class="chart-day" title="Пополнения ${money(d.deposits)}, выводы ${money(d.withdrawals)}"><div>${bar(d.deposits, 'in')}${bar(d.withdrawals, 'out')}</div><small>${d.date.slice(8)}.${d.date.slice(5, 7)}</small></div>`).join('')}</div>`
      : '<div class="table-empty">За эти дни пополнений и выводов не было.</div>') + '</section>';
}
const figure = (title: string, value: string, note: string, cls = '') => `<article class="metric ${cls}"><span>${title}</span><strong>${value}</strong><small>${note}</small></article>`;
/** «Можно забрать» asks the networks, so it comes after the other figures. undefined: not here yet, null: it did not come. */
export function freeFigure(view: ChainCasinoView | null | undefined) {
  if (view === undefined) return figure('Можно забрать', '…', 'считаем', 'free');
  const known = view?.networks.filter(n => n.freeUnits !== null && n.reserveUnits !== null) ?? [];
  if (!known.length) return figure('Можно забрать', 'Нет данных', view && !view.networks.length ? 'кошелёк казино не подключён' : 'сеть не ответила', 'free text');
  const sum = (key: 'freeUnits' | 'reserveUnits') => String(known.reduce((n, x) => n + BigInt(x[key]!), 0n));
  return `<button class="metric free" data-tab="casino"><span>Можно забрать</span><strong>${money(sum('freeUnits'))}</strong><small>${known.length < view!.networks.length ? 'ответили не все сети' : `${money(sum('reserveUnits'))} всегда остаётся`}</small></button>`;
}
export function homeView(all: FinanceReport, period: FinanceReport, periodText: string, casino: ChainCasinoView | null | undefined) {
  const b = all.balances, players = String(BigInt(b.players) + BigInt(b.reserved));
  // An older game server does not count the games on the cashier's money by period: then the figure is honest only for all time.
  const old = b.gamesResult !== undefined && !period.cashPlay, earned = old ? String(BigInt(all.totals.ggr) + BigInt(b.gamesResult!)) : String(BigInt(period.totals.ggr) + BigInt(period.totals.purchases));
  return `<div class="metrics">${figure('Все деньги казино', b.treasury === null ? 'Нет данных' : money(b.treasury), b.waiting === undefined ? 'на кошельках казино' : `ещё ${money(b.waiting)} подтверждает сеть`, b.treasury === null ? 'text' : '')}
      ${figure('Из них у игроков', money(players), 'их баланс и выводы', 'players')}<div id="free-figure">${freeFigure(casino)}</div>${figure('Казино заработало', signed(earned), 'USDT ' + (old ? 'за всё время' : periodText), 'earned ' + tone(earned))}</div>
    ${b.note || !all.enabled ? `<div class="undated">${h(!all.enabled ? 'Приём платежей отключён. ' : '')}${h(b.note ?? '')}</div>` : ''}
    <div class="overview">${chart(all)}<section class="panel latest"><div class="section-head"><h2>Последние операции</h2><button class="text-button" data-tab="operations">Все операции</button></div>
      ${all.rows.length ? all.rows.slice(0, 4).map(r => { const sum = operationSum(r); return `<div class="latest-row"><span>${playerLink(r.playerId, r.playerName)}<button class="row-button" data-operation="${h(r.id)}" title="${h(moment(r.createdAt))}">${h(FINANCE_KINDS[r.kind])}</button></span><strong class="${tone(sum) === 'positive' ? 'positive' : ''}">${signed(sum)}</strong></div>`; }).join('')
        : '<div class="table-empty">Операций пока не было.</div>'}</section></div>`;
}
/** The table of «Деньги»; compact: the list in the card of a player. */
export const operationRows = (rows: FinanceOperation[]) => rows.map(r => { const sum = operationSum(r), text = operationNote(r);
  return `<tr><td class="date-cell">${h(moment(r.createdAt))}</td><td class="who">${playerLink(r.playerId, r.playerName)}</td><td class="what"><button class="row-button" data-operation="${h(r.id)}"><span>${h(FINANCE_KINDS[r.kind])}</span>${text ? `<small>${h(text)}</small>` : ''}</button></td>
    <td class="number main ${tone(sum) === 'positive' ? 'positive' : ''}"><strong>${signed(sum)}</strong></td><td class="state">${statusBadge(r)}</td></tr>`; }).join('');
const STATUS: Record<FinanceOperation['status'], string> = { finished: 'Завершено', pending: 'В обработке', review: 'Требует проверки', failed: 'Отменено' };
export const statusBadge = (r: FinanceOperation) => `<span class="badge ${r.status}">${STATUS[r.status]}</span>`;
export const operationList = (rows: FinanceOperation[]) => rows.map(r => { const sum = operationSum(r), text = operationNote(r);
  return `<button class="operation-item" data-operation="${h(r.id)}"><span><strong>${h(FINANCE_KINDS[r.kind])}</strong><small>${h(moment(r.createdAt))}${text ? ', ' + h(text) : ''}</small></span><span><strong class="${tone(sum) === 'positive' ? 'positive' : ''}">${signed(sum)}</strong><small>${STATUS[r.status]}</small></span></button>`; }).join('');
export function pager(total: number, page: number, size = 25) {
  const pages = Math.max(1, Math.ceil(total / size));
  return pages < 2 ? '' : `<div class="pagination"><span>${count(total)} ${plural(total, 'запись', 'записи', 'записей')}, страница ${page} из ${pages}</span><div><button class="secondary" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>Назад</button><button class="secondary" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>Далее</button></div></div>`;
}
