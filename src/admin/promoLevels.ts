import { count, h, money, plural } from './format';
import { gradeLevels, gradeOf, LAST_GRADE, span } from './grades';
import { CASH_GIFT_DAY } from '../shared/cashClub';
import { PROMO_MAX_ISSUE_PLAYERS as limit, PROMO_PREVIEW_PAGE_SIZE as pageSize,
  type PromoCampaign, type PromoIssueRequest, type PromoIssueResult, type PromoLevels, type PromoPreview, type PromoRecipient } from '../shared/promoContract';

const statusNames: Record<PromoRecipient['status'], string> = {
  available: 'Доступен', issued: 'Уже выдан', invited: 'Есть приглашение', blocked: 'Операции приостановлены', cash: 'Игра на деньги кассы',
};

function totals(c: PromoCampaign, n: number) {
  if (c.type === 'deposit_bonus') {
    const maximum = BigInt(c.maxBonusCents!) * 10000n * BigInt(n);
    return `<div><dt>Общий предел бонусов</dt><dd>${money(String(maximum))} USDT</dd></div>`;
  }
  const spins = c.freeSpinCount! * n;
  return `<div><dt>Фриспинов на игрока</dt><dd>${c.freeSpinCount}</dd></div>
    <div><dt>Всего фриспинов</dt><dd>${count(spins)}</dd></div>
    <div><dt>Суммарный номинал</dt><dd>${money(String(BigInt(c.freeSpinStakeUnits!) * BigInt(spins)))} USDT</dd></div>`;
}

function recipientRow(row: PromoRecipient) {
  const available = row.status === 'available';
  return `<tr><td><label><input type="checkbox" value="${h(row.id)}" ${available ? '' : 'disabled'}>
    <span>${h(row.name || row.id.slice(0, 8))}<small>${h(row.maskedEmail)}</small></span></label></td>
    <td class="number" data-label="Грейд">${gradeOf(row.level)}</td>
    <td class="number" data-label="Уровень">${h(row.level)}</td>
    <td class="${available ? 'positive' : 'muted'}">${statusNames[row.status]}</td></tr>`;
}

const gradeOptions = Array.from({ length: LAST_GRADE }, (_, i) => {
  const { min, max } = gradeLevels(i + 1);
  return `<option value="${i + 1}">${i + 1} (ур. ${span(min, max)})</option>`;
}).join('');
const gradeFields = `<label>Грейд от<select name="min">${gradeOptions}</select></label><label>Грейд до<select name="max">${gradeOptions}</select></label>`;
const levelFields = `<label>Уровень от<input type="number" name="min" required min="1" max="100" value="1" inputmode="numeric"></label>
  <label>Уровень до<input type="number" name="max" required min="1" max="100" value="100" inputmode="numeric"></label>`;

export function setupLevelIssue(manual: HTMLFormElement, campaign: PromoCampaign,
  api: (path: string, body?: unknown) => Promise<any>, issued: (result: PromoIssueResult) => void) {
  manual.insertAdjacentHTML('beforebegin', `<div class="segment promo-methods" role="group" aria-label="Способ выдачи">
    <button class="active" aria-pressed="true">Вручную</button><button aria-pressed="false">По грейду</button><button aria-pressed="false">По уровню</button></div>
    <section class="level-picker" hidden>
      <form class="level-range">
        <div class="level-fields"></div>
        <button class="secondary">Показать получателей</button>
      </form>
      <div class="level-results"></div><p class="form-error" role="alert"></p><div class="level-confirm"></div>
    </section>`);
  const picker = manual.previousElementSibling as HTMLElement, methods = picker.previousElementSibling as HTMLElement;
  const range = picker.querySelector('form')!, results = picker.querySelector<HTMLElement>('.level-results')!;
  const error = picker.querySelector<HTMLElement>('.form-error')!, confirm = picker.querySelector<HTMLElement>('.level-confirm')!;
  const selected = new Set<string>();
  let sequence = 0, byGrade = false;

  function reset() {
    sequence++;
    selected.clear();
    results.replaceChildren();
    error.textContent = '';
  }
  methods.querySelectorAll('button').forEach((button, index) => button.onclick = () => {
    if (button.classList.contains('active') || manual.querySelector('button')!.disabled) return;
    reset();
    manual.hidden = index > 0;
    picker.hidden = !manual.hidden;
    byGrade = index === 1;
    range.querySelector('.level-fields')!.innerHTML = byGrade ? gradeFields : levelFields;
    methods.querySelectorAll('button').forEach(b => {
      b.classList.toggle('active', b === button);
      b.setAttribute('aria-pressed', String(b === button));
    });
  });
  range.oninput = event => {
    reset();
    // One grade is the usual choice, so the end follows the start until the owner widens the range.
    const { min, max } = range.elements as unknown as Record<'min' | 'max', HTMLSelectElement>;
    if (byGrade && event.target === min && Number(max.value) < Number(min.value)) max.value = min.value;
  };
  range.onsubmit = event => {
    event.preventDefault();
    reset();
    const data = new FormData(range), min = Number(data.get('min')), max = Number(data.get('max'));
    if (min > max) { error.textContent = `Начальный ${byGrade ? 'грейд' : 'уровень'} не может быть выше конечного.`; return; }
    void preview(byGrade ? gradeLevels(min, max) : { min, max }, 1);
  };

  async function preview(levels: PromoLevels, page: number) {
    const run = ++sequence;
    results.innerHTML = '<p role="status">Ищем игроков…</p>';
    try {
      const data: PromoPreview = await api('promo/preview', { campaignId: campaign.id, levels, page });
      if (sequence !== run || !picker.isConnected) return;
      if (!data.total) { results.innerHTML = '<p class="muted" role="status">Игроков нет. Попробуй другой диапазон.</p>'; return; }
      render(data, levels, page);
    } catch (e) {
      if (sequence !== run) return;
      reset(); error.textContent = (e as Error).message;
    }
  }

  function render(data: PromoPreview, levels: PromoLevels, page: number) {
    const pages = Math.ceil(data.total / pageSize);
    const available = data.rows.filter(row => row.status === 'available').map(row => row.id);
    const all = data.availableIds ?? available;
    const availableIds = data.availableIds && new Set(data.availableIds);
    const outdated = data.rows.some(row => row.status !== 'available' && selected.has(row.id))
      || (availableIds && [...selected].some(id => !availableIds.has(id)));
    if (outdated) {
      reset(); error.textContent = 'Список получателей изменился. Обнови предпросмотр.'; return;
    }
    results.innerHTML = `<p class="level-summary" role="status">Найдено: ${count(data.total)} · Доступно: ${count(data.available)} · Уже выдано или приглашено: ${count(data.issued)} · Ограничения: ${count(data.total - data.available - data.issued)}</p>
      ${data.available > limit ? `<p class="warning">За раз можно выбрать до ${limit} игроков. Выбирай по страницам или сузь диапазон.</p>` : ''}
      <div class="level-actions"><button class="text-button" data-all>${data.availableIds ? 'Выбрать всех' : 'Выбрать на странице'}</button>
        <button class="text-button" data-clear>Снять выделение</button></div>
      <div class="level-list"><table aria-label="Получатели промокода"><thead><tr><th>Игрок</th><th class="number">Грейд</th><th class="number">Уровень</th><th>Статус</th></tr></thead>
        <tbody>${data.rows.map(recipientRow).join('')}</tbody></table></div>
      ${pages > 1 ? `<div class="pagination"><span>Страница ${page} из ${pages}</span><div>
        <button class="secondary" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>Назад</button>
        <button class="secondary" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>Далее</button></div></div>` : ''}
      <div class="level-actions"><strong aria-live="polite"></strong><button class="primary" data-review></button></div>`;
    const selectAll = results.querySelector<HTMLButtonElement>('[data-all]')!, clear = results.querySelector<HTMLButtonElement>('[data-clear]')!;
    const review = results.querySelector<HTMLButtonElement>('[data-review]')!, boxes = results.querySelectorAll('input');
    function update() {
      const n = selected.size;
      results.querySelector('strong')!.textContent = `Выбрано: ${n}${data.available > limit ? ` из ${limit}` : ''}`;
      review.textContent = n ? `Выдать ${n} ${plural(n, 'игроку', 'игрокам', 'игрокам')}` : 'Выдать промокоды';
      review.disabled = clear.disabled = !n;
      selectAll.disabled = !all.some(id => !selected.has(id)) || new Set([...selected, ...all]).size > limit;
      boxes.forEach(box => {
        box.checked = selected.has(box.value);
        box.disabled = !available.includes(box.value) || (!box.checked && n >= limit);
      });
    }
    boxes.forEach(box => box.onchange = () => {
      if (box.checked && selected.size < limit) selected.add(box.value); else selected.delete(box.value);
      update();
    });
    selectAll.onclick = () => { all.forEach(id => selected.add(id)); update(); };
    clear.onclick = () => { selected.clear(); update(); };
    results.querySelectorAll<HTMLButtonElement>('[data-page]').forEach(b => b.onclick = () => void preview(levels, Number(b.dataset.page)));
    review.onclick = () => reviewIssue(levels);
    update();
  }

  function reviewIssue(levels: PromoLevels) {
    const command: PromoIssueRequest = { id: crypto.randomUUID(), campaignId: campaign.id, levels, players: [...selected] };
    const n = command.players.length;
    methods.hidden = range.hidden = results.hidden = true;
    confirm.innerHTML = `<h3>Подтверди выдачу промокодов</h3>
      <dl class="details">${byGrade ? `<div><dt>Грейд</dt><dd>${span(gradeOf(levels.min), gradeOf(levels.max))}</dd></div>` : ''}
      <div><dt>Уровни</dt><dd>${span(levels.min, levels.max)}</dd></div>
      <div><dt>Получателей</dt><dd>${n}</dd></div>${totals(campaign, n)}</dl>
      <small>${campaign.freeSpinCount
        ? `У игроков с деньгами кассы выигрыш настоящий, его можно вывести: до ${CASH_GIFT_DAY / 100} $ в сутки на всех вместе. У остальных выигрыш идёт на тестовый баланс. Номинал не равен фактической выплате.`
        : 'Процент начисляется только на тестовый баланс. Пополнение через кассу не считается: с ним код закрывается. Бонус зависит от суммы депозита.'}</small>
      <div class="level-actions"><button class="secondary">Назад к списку</button><button class="primary">Подтвердить выдачу</button></div>`;
    const back = confirm.querySelector<HTMLButtonElement>('.secondary')!, submit = confirm.querySelector<HTMLButtonElement>('.primary')!;
    back.focus();
    back.onclick = () => {
      methods.hidden = range.hidden = results.hidden = false;
      confirm.replaceChildren(); error.textContent = '';
      results.querySelector<HTMLButtonElement>('[data-review]')?.focus();
    };
    submit.onclick = async () => {
      submit.disabled = back.disabled = true;
      error.textContent = '';
      try { issued(await api('promo/issue', command)); }
      catch (e) {
        if ((e as { status?: number }).status === 409) {
          back.disabled = false;
          back.click();
          reset(); range.querySelector('button')!.focus();
        } else {
          submit.disabled = back.disabled = false;
        }
        error.textContent = (e as Error).message;
      }
    };
  }
}
