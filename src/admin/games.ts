import { gameStakeMaximum } from '../shared/gameStakes';
import { RISK_BRAKE_STEPS, type RiskState } from '../shared/riskLimits';
import type { FinanceGroup, FinanceReport } from '../shared/financeAdmin';
import type { DuelPair } from '../shared/cashClub';
import { duelsView } from './duels';
import { count, date, fold, gameTitle, h, money, signed, tone } from './format';

type Deps = {
  api: (path: string, body?: unknown) => Promise<any>;
  notice: (message: string, error?: boolean) => void;
  modal: (html: string) => HTMLDialogElement;
  /** Раздел ещё на экране: поздний ответ не рисуется поверх другого раздела. */
  active: () => boolean;
  /** Что сыграно за выбранный период. */
  report: () => Promise<FinanceReport>;
};
type RiskGame = { gameId: string; factor: number; maxStakeUnits: number; overCap: boolean };
type RiskEvent = { id: number; at: number; actorId: string | null; kind: string; detail: any; cash?: true };
/** cash: тот же банк, но результат дня и защита игр на деньги кассы; нет, пока такие игры выключены. */
type RiskView = { state: RiskState; games: RiskGame[]; events: RiskEvent[]; cash?: RiskState };

const cents = (units: number) => (Math.abs(units) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd = (units: number) => (units < 0 ? '−$' : '$') + cents(units);
const percent = (bps: number) => (bps / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + '%';
const NONE = { rounds: 0, stakes: '0', payouts: '0', ggr: '0' };

/** Раздел «Игры»: банк и предел выигрыша, результат каждой игры за период и её наибольшая ставка. */
export function createGamesTab(deps: Deps) {
  const { api, notice, modal, active } = deps;
  let content: HTMLElement, sequence = 0, view: RiskView | undefined, report: FinanceReport | undefined, pairs: DuelPair[] | undefined, fault = '';

  async function load(target: HTMLElement) {
    content = target;
    if (!active()) return;
    const run = ++sequence;
    content.innerHTML = '<div class="loading"><span></span>Загружаем игры…</div>';
    // Банк и результаты приходят отдельно: без одного второе всё равно видно.
    const [risk, played, duels] = await Promise.allSettled([api('risk'), deps.report(), api('duels')]);
    if (run !== sequence || !active()) return;
    view = risk.status === 'fulfilled' ? risk.value : undefined; report = played.status === 'fulfilled' ? played.value : undefined;
    // Without the games on the money of the cashier the server has no such list.
    pairs = duels.status === 'fulfilled' ? duels.value.pairs : undefined;
    // A server without stake limits has no such part: nothing failed, so nothing is said.
    const absent = risk.status === 'rejected' && risk.reason?.status === 404;
    fault = risk.status === 'rejected' && !absent ? (risk.reason as Error).message : played.status === 'rejected' ? (played.reason as Error).message : '';
    render();
  }

  function eventText(e: RiskEvent) {
    if (e.kind === 'settings') return `Банк ${usd(e.detail.before.bankUnits)} → ${usd(e.detail.after.bankUnits)}, доля ${percent(e.detail.before.shareBps)} → ${percent(e.detail.after.shareBps)}. ${e.detail.reason}`;
    if (e.kind === 'brake') return (e.cash ? 'Игры на деньги кассы. ' : '') + (e.detail.to > e.detail.from
      ? `Защита сработала, ступень ${e.detail.to}: казино за день ${usd(e.detail.todayNetUnits)}, предел выигрыша ${usd(e.detail.payoutCapUnits)}.`
      : `${e.detail.to ? `Защита ослаблена до ступени ${e.detail.to}` : 'Защита снята'}: предел выигрыша ${usd(e.detail.payoutCapUnits)}.`);
    return e.kind;
  }

  function bank({ state, cash, games }: RiskView) {
    // Настоящие деньги идут через игры кассы, поэтому при них на виду их защита.
    const now = cash ?? state, level = now.brakeLevel;
    const over = games.filter(g => g.overCap);
    const steps = RISK_BRAKE_STEPS.map(s => `от ${percent(s.lossBps)} банка: предел ×${(s.factorBps / 10000).toLocaleString('ru-RU')}`).join(', ');
    const row = (title: string, value: string, hint = '') => `<div><dt>${title}${hint ? `<small>${hint}</small>` : ''}</dt><dd>${value}</dd></div>`;
    return (level ? `<div class="undated"><b>Защита сработала, ступень ${level}.</b> Казино сегодня ${usd(now.todayNetUnits)}, ставки во всех играх уменьшены. В 00:00 по Москве всё вернётся само.</div>` : '')
      + (over.length ? `<div class="undated">Только минимальная ставка: ${over.map(g => h(gameTitle(g.gameId))).join(', ')}. Даже она может дать выигрыш больше предела. Чтобы снять ограничение, увеличь банк.</div>` : '')
      + `<section class="panel bank"><div class="bank-now"><div><span>Банк казино</span><strong>${cents(state.bankUnits)}</strong></div><div><span>Самый большой выигрыш за раунд</span><strong>${cents(now.payoutCapUnits)}</strong></div>
        <div><span>Защита от крупного проигрыша</span><b class="${level ? 'negative' : 'positive'}">${level ? 'Сработала, ступень ' + level : 'Не сработала'}</b></div><button id="risk-edit" class="secondary">Изменить банк</button></div>
      <details class="bank-more"><summary>Подробнее</summary><dl class="sums">
        ${row('Доля банка на один выигрыш', percent(state.shareBps))}
        ${cash ? row('Игры на деньги кассы: казино сегодня', usd(cash.todayNetUnits)) + row('Игры на деньги кассы: самый большой выигрыш', usd(cash.payoutCapUnits), cash.brakeLevel ? `Защита сработала, ступень ${cash.brakeLevel}` : '') : ''}
        ${row(cash ? 'Игры на тестовый баланс: казино сегодня' : 'Казино сегодня, с 00:00 по Москве', usd(state.todayNetUnits))}
        ${cash ? row('Игры на тестовый баланс: самый большой выигрыш', usd(state.payoutCapUnits), state.brakeLevel ? `Защита сработала, ступень ${state.brakeLevel}` : '') : ''}
        ${row('Когда срабатывает защита', h(steps), 'По проигрышу казино за день')}
        ${row('Банк изменён', state.updatedAt ? `${h(date(state.updatedAt))}, ${h(state.reason)}` : 'Начальные настройки')}</dl></details></section>`;
  }
  const journal = (events: RiskEvent[]) => events.length ? fold('risk-events', 'Изменения банка и защита', events.length, `<div class="table-scroll"><table class="cards"><tbody>${events.map(e =>
    `<tr><td class="date-cell">${h(date(e.at))}</td><td class="reason">${h(eventText(e))}</td></tr>`).join('')}</tbody></table></div>`) : '';

  function render() {
    const limits = new Map((view?.games ?? []).map(g => [g.gameId, g])), played = new Map((report?.games ?? []).map(g => [g.id, g]));
    const rows = [...new Set([...played.keys(), ...limits.keys()])].map(id => ({ id, r: (played.get(id) ?? NONE) as Pick<FinanceGroup, 'rounds' | 'stakes' | 'payouts' | 'ggr'>, limit: limits.get(id) }))
      .sort((a, b) => b.r.rounds - a.r.rounds || gameTitle(a.id).localeCompare(gameTitle(b.id), 'ru'));
    content.innerHTML = (fault ? `<div class="undated">${view ? 'Результаты игр' : report ? 'Банк и пределы' : 'Игры'} не загрузились. ${h(fault)} <button id="games-retry" class="text-button">Повторить</button></div>` : '') + (view ? bank(view) : '')
      + (report ? `<section class="panel games-list"><div class="section-head"><h2>Сколько приносит каждая игра</h2><span class="muted">Суммы в USDT</span></div>
      <div class="table-scroll"><table class="cards"><thead><tr><th>Игра</th><th class="number">Партий</th><th class="number">Ставки</th><th class="number">Выплаты</th><th class="number">Казино</th>${view ? '<th class="number">Предел ставки</th>' : ''}</tr></thead><tbody>
      ${rows.length ? rows.map(({ id, r, limit }) => `<tr class="${r.rounds ? '' : 'idle'}"><td>${r.rounds && !report!.cashPlay ? `<button class="player-link" data-game="${h(id)}"><strong>${h(gameTitle(id))}</strong></button>` : `<strong>${h(gameTitle(id))}</strong>`}</td><td class="number" data-label="Партий">${count(r.rounds)}</td><td class="number" data-label="Ставки">${money(r.stakes)}</td>
        <td class="number" data-label="Выплаты">${money(r.payouts)}</td><td class="number main ${tone(r.ggr)}"><strong>${signed(r.ggr)}</strong></td>${view ? `<td class="number" data-label="Предел">${limit ? cents(Math.min(limit.maxStakeUnits, gameStakeMaximum(id))) : '<span class="muted">нет</span>'}</td>` : ''}</tr>`).join('')
        : '<tr><td colspan="${view ? 6 : 5}"><div class="table-empty">За этот период никто не играл.</div></td></tr>'}</tbody></table></div>
      ${view ? '<p class="panel-note">Предел ставки считается сам из банка казино.</p>' : ''}</section>` : '') + (pairs ? duelsView(pairs) : '') + (view ? journal(view.events) : '');
    content.querySelector<HTMLButtonElement>('#risk-edit')?.addEventListener('click', edit);
    content.querySelector<HTMLButtonElement>('#games-retry')?.addEventListener('click', () => void load(content));
  }

  function edit() {
    const { state } = view!;
    const el = modal(`<h2>Изменить банк</h2><p>Лимиты ставок во всех играх пересчитаются сразу. Начатые раунды доигрываются по прежним условиям.</p>
      <form id="risk-form"><label>Банк, USD<input name="bank" inputmode="decimal" required value="${(state.bankUnits / 100).toFixed(2)}"></label>
      <label>Доля банка на один выигрыш, %<input name="share" inputmode="decimal" required value="${state.shareBps / 100}"></label>
      <label>Причина<input name="reason" required minlength="3" maxlength="500" placeholder="Пополнили банк"></label>
      <p class="form-error" role="alert"></p><button class="primary">Сохранить</button></form>`);
    const form = el.querySelector<HTMLFormElement>('#risk-form')!;
    form.onsubmit = async event => {
      event.preventDefault(); const button = form.querySelector('button')!, error = form.querySelector('.form-error')!; error.textContent = '';
      try {
        const v = new FormData(form), get = (k: string) => String(v.get(k) ?? '').replace(/\s/g, '').replace(',', '.');
        if (!/^\d{1,9}(\.\d{1,2})?$/.test(get('bank'))) throw new Error('Банк: укажи сумму с точностью до цента.');
        if (!/^\d{1,2}(\.\d{1,2})?$/.test(get('share'))) throw new Error('Доля: от 1 до 50 процентов.');
        const bankUnits = Math.round(Number(get('bank')) * 100), shareBps = Math.round(Number(get('share')) * 100);
        button.disabled = true;
        view = await api('risk', { bankUnits, shareBps, reason: String(v.get('reason') ?? '').trim() });
        el.close(); notice(`Банк ${usd(bankUnits)} сохранён. Лимиты ставок пересчитаны.`); if (active()) render();
      } catch (e) { error.textContent = (e as Error).message; button.disabled = false; }
    };
  }

  return { load };
}
