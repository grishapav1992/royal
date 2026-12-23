import { gameNames } from './gameNames';
import { gameStakeMaximum } from '../shared/gameStakes';
import { RISK_BRAKE_STEPS, type RiskState } from '../shared/riskLimits';

type Deps = {
  api: (path: string, body?: unknown) => Promise<any>;
  notice: (message: string, error?: boolean) => void;
  modal: (html: string) => HTMLDialogElement;
  h: (value: unknown) => string;
  date: (at: number | null) => string;
  /** Раздел ещё на экране: поздний ответ не рисуется поверх другого раздела. */
  active: () => boolean;
};
type RiskGame = { gameId: string; factor: number; maxStakeUnits: number; overCap: boolean };
type RiskEvent = { id: number; at: number; actorId: string | null; kind: string; detail: any };
/** cash: тот же банк, но результат дня и тормоз игр на деньги кассы; нет, пока такие игры выключены. */
type RiskView = { state: RiskState; games: RiskGame[]; events: RiskEvent[]; cash?: RiskState };

const usd = (units: number) => (units < 0 ? '−$' : '$') + (Math.abs(units) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = (bps: number) => (bps / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + '%';
const factorText = (factor: number) => '×' + factor.toLocaleString('ru-RU');

/** Раздел «Банк и лимиты»: банк, предел выплаты раунда, тормоз, наибольшая ставка по каждой игре. */
export function createRiskTab(deps: Deps) {
  const { api, notice, modal, h, date, active } = deps;
  let content: HTMLElement, sequence = 0, view: RiskView | undefined;

  async function load(target: HTMLElement) {
    content = target;
    if (!active()) return;
    const run = ++sequence;
    content.innerHTML = '<div class="loading"><span></span>Загружаем банк и лимиты…</div>';
    try {
      const result = await api('risk');
      if (run !== sequence || !active()) return;
      view = result; render();
    } catch (error) {
      if (run !== sequence || !active()) return;
      content.innerHTML = `<div class="empty panel"><span class="empty-icon">◎</span><h2>Банк и лимиты недоступны</h2><p>${h((error as Error).message)}</p><button id="risk-retry" class="primary">Повторить</button></div>`;
      content.querySelector<HTMLButtonElement>('#risk-retry')!.onclick = () => void load(content);
    }
  }

  function eventText(e: RiskEvent) {
    if (e.kind === 'settings') return `Банк ${usd(e.detail.before.bankUnits)} → ${usd(e.detail.after.bankUnits)}, доля ${percent(e.detail.before.shareBps)} → ${percent(e.detail.after.shareBps)}. ${e.detail.reason}`;
    if (e.kind === 'brake') return e.detail.to > e.detail.from
      ? `Тормоз включён, ступень ${e.detail.to}: казино за день ${usd(e.detail.todayNetUnits)}, предел выплаты ${usd(e.detail.payoutCapUnits)}.`
      : `Тормоз ослаблен до ступени ${e.detail.to}: предел выплаты ${usd(e.detail.payoutCapUnits)}.`;
    return e.kind;
  }

  function render() {
    const { state, games, events, cash } = view!;
    const brake = state.brakeLevel === 0 ? '' : `<div class="undated"><b>Тормоз включён, ступень ${state.brakeLevel}.</b> Казино сегодня ${usd(state.todayNetUnits)}.
      Предел выплаты снижен до ${usd(state.payoutCapUnits)}, ставки во всех играх уменьшены. Завтра в 00:00 по Москве тормоз снимется сам.</div>`;
    const over = games.filter(g => g.overCap);
    const overNote = over.length ? `<div class="undated">Даже ставка $0,10 в этих играх может дать выигрыш больше предела: ${over.map(g => h(gameNames[g.gameId] ?? g.gameId)).join(', ')}.
      Игры не закрыты, в них принимается только минимальная ставка. Чтобы снять риск, увеличь банк или прими решение по игре отдельно.</div>` : '';
    const steps = RISK_BRAKE_STEPS.map((s, i) => `от ${percent(s.lossBps)} банка: предел ×${(s.factorBps / 10000).toLocaleString('ru-RU')}`).join(', ');
    content.innerHTML = brake + overNote + `<section class="panel"><div class="section-head"><div><span class="eyebrow">УПРАВЛЕНИЕ РИСКОМ</span><h2>Банк и лимиты</h2></div>
      <div class="section-actions"><button id="risk-edit" class="primary">Изменить банк</button></div></div>
      <div class="table-scroll"><table><tbody>
      <tr><td>Банк казино</td><td class="number"><strong>${usd(state.bankUnits)}</strong></td></tr>
      <tr><td>Доля банка на один выигрыш</td><td class="number">${percent(state.shareBps)}</td></tr>
      <tr><td>Результат казино сегодня (с 00:00 МСК)</td><td class="number">${usd(state.todayNetUnits)}</td></tr>
      <tr><td>Самый большой выигрыш одного раунда сейчас</td><td class="number"><strong>${usd(state.payoutCapUnits)}</strong></td></tr>
      ${cash ? `<tr><td>Игры на деньги кассы: результат казино сегодня</td><td class="number">${usd(cash.todayNetUnits)}</td></tr>
      <tr><td>Игры на деньги кассы: самый большой выигрыш одного раунда сейчас${cash.brakeLevel ? `<small>Тормоз включён, ступень ${cash.brakeLevel}</small>` : ''}</td><td class="number"><strong>${usd(cash.payoutCapUnits)}</strong></td></tr>` : ''}
      <tr><td>Последнее изменение</td><td class="number">${state.updatedAt ? h(date(state.updatedAt)) + ' · ' + h(state.reason) : 'Начальные настройки'}</td></tr>
      <tr><td>Тормоз при дневном проигрыше</td><td class="number">${h(steps)}</td></tr>
      </tbody></table></div></section>
      <section class="panel" style="margin-top:22px"><div class="section-head"><div><span class="eyebrow">СТАВКИ ПО ИГРАМ</span><h2>Наибольшая ставка</h2></div></div>
      <div class="table-scroll"><table><thead><tr><th>Игра</th><th class="number">Наибольший выигрыш</th><th class="number">Наибольшая ставка сейчас</th></tr></thead><tbody>
      ${[...games].sort((a, b) => a.maxStakeUnits - b.maxStakeUnits).map(g => `<tr><td>${h(gameNames[g.gameId] ?? g.gameId)}${g.overCap ? '<small>Только минимальная ставка</small>' : ''}</td>
        <td class="number">${factorText(g.factor)}</td><td class="number"><strong>${usd(Math.min(g.maxStakeUnits, gameStakeMaximum(g.gameId)))}</strong></td></tr>`).join('')}
      </tbody></table></div></section>
      <section class="panel" style="margin-top:22px"><div class="section-head"><div><span class="eyebrow">ЖУРНАЛ</span><h2>Изменения и тормоз</h2></div></div>
      <div class="table-scroll"><table><thead><tr><th>Дата, МСК</th><th>Событие</th></tr></thead><tbody>
      ${events.length ? events.map(e => `<tr><td class="date-cell">${h(date(e.at))}</td><td class="reason">${h(eventText(e))}</td></tr>`).join('') : '<tr><td colspan="2" class="table-empty">Изменений пока не было.</td></tr>'}
      </tbody></table></div></section>`;
    content.querySelector<HTMLButtonElement>('#risk-edit')!.onclick = edit;
  }

  function edit() {
    const { state } = view!;
    const el = modal(`<span class="eyebrow">БАНК КАЗИНО</span><h2>Изменить банк</h2><p>Лимиты ставок во всех играх пересчитаются сразу. Начатые раунды доигрываются по прежним условиям.</p>
      <form id="risk-form"><label>Банк, USD<input name="bank" inputmode="decimal" required value="${(state.bankUnits / 100).toFixed(2)}"></label>
      <label>Доля банка на один выигрыш, %<input name="share" inputmode="decimal" required value="${state.shareBps / 100}"></label>
      <label>Причина<input name="reason" required minlength="3" maxlength="500" placeholder="Пополнили банк"></label>
      <label>Пароль владельца<input name="password" type="password" required autocomplete="current-password"></label>
      <p class="form-error" role="alert"></p><button class="primary">Сохранить</button></form>`);
    const form = el.querySelector<HTMLFormElement>('#risk-form')!;
    form.onsubmit = async event => {
      event.preventDefault(); const button = form.querySelector('button')!, error = form.querySelector('.form-error')!; error.textContent = '';
      try {
        const v = new FormData(form), get = (k: string) => String(v.get(k) ?? '').trim().replace(',', '.');
        if (!/^\d{1,9}(\.\d{1,2})?$/.test(get('bank'))) throw new Error('Банк: укажи сумму с точностью до цента.');
        if (!/^\d{1,2}(\.\d{1,2})?$/.test(get('share'))) throw new Error('Доля: от 1 до 50 процентов.');
        const bankUnits = Math.round(Number(get('bank')) * 100), shareBps = Math.round(Number(get('share')) * 100);
        button.disabled = true;
        view = await api('risk', { bankUnits, shareBps, reason: String(v.get('reason') ?? '').trim(), password: String(v.get('password') ?? '') });
        el.close(); notice(`Банк ${usd(bankUnits)} сохранён. Лимиты ставок пересчитаны.`); if (active()) render();
      } catch (e) { error.textContent = (e as Error).message; button.disabled = false; }
    };
  }

  return { load };
}
