import { FREE_SPIN_NOMINAL_UNITS } from '../shared/progression';
import {
  PROMO_LIVE_STATUSES, PROMO_STATUS_NAMES, PROMO_TYPE_NAMES, PROMO_STATUSES, PROMO_TYPES, PROMO_MAX_ISSUE_PLAYERS, normalizePromoCode, promoTermsError,
  type AdminPromoCode, type AdminPromoEvent, type PromoCampaign, type PromoCampaignRequest, type PromoIssueResult, type PromoType,
} from '../shared/promoContract';

type Deps = {
  api: (path: string, body?: unknown) => Promise<any>;
  notice: (message: string, error?: boolean) => void;
  modal: (html: string) => HTMLDialogElement;
  h: (value: unknown) => string;
  date: (at: number | null) => string;
  /** Whether the promo tab is still the one on screen; late answers must not draw over another tab. */
  active: () => boolean;
};
const EVENT_NAMES: Record<string, string> = { created: 'Создан', sent: 'Письмо отправлено', send_failed: 'Письмо не отправлено', activated: 'Активирован',
  rewarded: 'Награда выдана', expired: 'Просрочен', cancelled: 'Отменён' };
const usd = (cents: number | null) => cents === null ? 'нет' : (cents / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nominal = (units: string) => (Number(BigInt(units) / 10000n) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2 });
const toCents = (raw: string, field: string) => {
  const v = raw.trim().replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v)) throw new Error(`${field}: укажи сумму с точностью до цента.`);
  const [a, b = ''] = v.split('.'); return Number(a) * 100 + Number(b.padEnd(2, '0'));
};
export function promoTerms(c: Pick<PromoCampaign, 'type' | 'freeSpinCount' | 'freeSpinStakeUnits' | 'bonusPercent' | 'maxBonusCents' | 'minDepositCents' | 'maxDepositCents' | 'depositWindowHours'>) {
  const parts: string[] = [];
  if (c.freeSpinCount) parts.push(`${c.freeSpinCount} FS по ${nominal(c.freeSpinStakeUnits!)}`);
  if (c.bonusPercent) parts.push(`${c.bonusPercent}% до ${usd(c.maxBonusCents)}`);
  if (c.type !== 'freespin_instant') parts.push(`депозит от ${usd(c.minDepositCents)}${c.maxDepositCents !== null ? ` до ${usd(c.maxDepositCents)}` : ''}, окно ${c.depositWindowHours} ч`);
  return parts.join(' · ');
}

/** The promo tab of the owner cabinet: campaigns, issuing to players, instances and their events. */
export function createPromoTab(deps: Deps) {
  const { api, notice, modal, h, date, active } = deps;
  let campaigns: PromoCampaign[] = [], mail = '', selected: string | undefined, status = '', query = '', page = 1;
  let invitingEnabled = false, stats: Record<string, { pending: number; accepted: number; failed: number; claimed: number }> = {};
  let codes: { rows: AdminPromoCode[]; count: number } = { rows: [], count: 0 };
  let content: HTMLElement, sequence = 0;

  async function load(target: HTMLElement) {
    content = target;
    if (!active()) return;
    const run = ++sequence;
    content.innerHTML = '<div class="loading"><span></span>Загружаем промокоды…</div>';
    try {
      const params = new URLSearchParams({ page: String(page), ...(selected ? { campaignId: selected } : {}), ...(status ? { status } : {}), ...(query ? { query } : {}) });
      const [session, list, rows] = await Promise.all([api('promo/session'), api('promo/campaigns'), api('promo/codes?' + params)]);
      if (run !== sequence || !active()) return;
      invitingEnabled = session.invitations === true; stats = list.invitations ?? {};
      mail = session.mail; campaigns = list.campaigns; codes = rows; render();
    } catch (error) {
      if (run !== sequence || !active()) return;
      content.innerHTML = `<div class="empty panel"><span class="empty-icon">✦</span><h2>Промокоды недоступны</h2><p>${h((error as Error).message)}</p><button id="promo-retry" class="primary">Повторить</button></div>`;
      content.querySelector<HTMLButtonElement>('#promo-retry')!.onclick = () => void load(content);
    }
  }
  function render() {
    const mailNote = invitingEnabled && mail === 'disabled'
      ? '<div class="undated">«Пригласить» отправляет письма новым игрокам. «Выдать» создаёт коды для зарегистрированных игроков без отправки писем.</div>'
      : mail === 'disabled'
      ? '<div class="undated">Отправка писем не подключена: выданные промокоды остаются в статусе «Новый». Сообщи игрокам слово другим способом или дождись подключения почты.</div>'
      : `<div class="source-banner"><span class="environment">ПОЧТА</span><b>Письма отправляются: ${h(mail)}. Их получают только игроки старше 18 лет, которые согласились на письма и подтвердили почту. У остальных промокод остаётся «Новым».</b></div>`;
    const invitations = (id: string) => {
      const row = stats[id];
      return row ? `<small>В очереди ${Number(row.pending)} · Принято API ${Number(row.accepted)} · Ошибок ${Number(row.failed)} · Получили спины ${Number(row.claimed)}</small>` : '';
    };
    const counts = (c: PromoCampaign) => PROMO_STATUSES.filter(s => c.counts[s]).map(s => `${h(PROMO_STATUS_NAMES[s])}: ${c.counts[s]}`).join(' · ') || 'Не выдан';
    content.innerHTML = mailNote + `<section class="panel"><div class="section-head"><div><span class="eyebrow">ШАБЛОНЫ</span><h2>Промокоды</h2></div>
      <div class="section-actions"><button id="promo-new" class="primary">Новый промокод</button></div></div>
      <div class="table-scroll"><table><thead><tr><th>Слово</th><th>Тип</th><th>Условия</th><th>Действует до, МСК</th><th>Выдано</th><th></th></tr></thead><tbody>
      ${campaigns.length ? campaigns.map(c => `<tr data-campaign-row="${h(c.id)}"><td><strong>${h(c.code)}</strong><small>${h(c.title)}</small></td>
        <td>${h(PROMO_TYPE_NAMES[c.type])}${c.state === 'paused' ? '<small>Приостановлен</small>' : ''}</td><td>${h(promoTerms(c))}</td>
        <td class="date-cell">${h(date(c.validUntil))}</td><td class="reason">${counts(c)}${invitations(c.id)}</td>
        <td><button class="text-button" data-issue="${h(c.id)}" ${c.state === 'paused' || c.validUntil <= Date.now() ? 'disabled' : ''}>Выдать</button>
        ${invitingEnabled && c.type === 'freespin_instant' ? `<button class="text-button" data-invite="${h(c.id)}" ${c.state === 'paused' || c.validUntil <= Date.now() ? 'disabled' : ''}>Пригласить</button>` : ''}
        <button class="text-button" data-state="${h(c.id)}">${c.state === 'paused' ? 'Включить' : 'Пауза'}</button>
        <button class="text-button" data-select="${h(c.id)}">${selected === c.id ? 'Все экземпляры' : 'Экземпляры'}</button></td></tr>`).join('')
        : '<tr><td colspan="6" class="table-empty">Промокодов пока нет. Создай первый.</td></tr>'}</tbody></table></div></section>
      <section class="panel" style="margin-top:22px"><div class="section-head"><div><span class="eyebrow">ПРОМОКОДЫ ИГРОКОВ</span>
      <h2>${selected ? 'Экземпляры ' + h(campaigns.find(c => c.id === selected)?.code ?? '') : 'Все экземпляры'}</h2></div>
      <form id="promo-filter" class="section-actions"><input name="query" placeholder="Игрок: имя, почта или ID" value="${h(query)}" maxlength="254">
      <select name="status"><option value="">Все статусы</option>${PROMO_STATUSES.map(s => `<option value="${s}" ${s === status ? 'selected' : ''}>${h(PROMO_STATUS_NAMES[s])}</option>`).join('')}</select>
      <button class="secondary">Найти</button></form></div>
      <div class="table-scroll"><table><thead><tr><th>Игрок</th><th>Слово</th><th>Статус</th><th>Создан</th><th>Активирован</th><th>Награда</th><th></th></tr></thead><tbody>
      ${codes.rows.length ? codes.rows.map(r => `<tr><td><strong>${h(r.playerName || r.accountId.slice(0, 8))}</strong><small>${h(r.playerEmail)}</small></td>
        <td><strong>${h(r.code)}</strong><small>${h(PROMO_TYPE_NAMES[r.type])}</small></td>
        <td>${h(PROMO_STATUS_NAMES[r.status])}${r.sendError ? `<small>${h(r.sendError)} · попыток ${r.sendAttempts}</small>` : ''}</td>
        <td class="date-cell">${h(date(r.createdAt))}</td><td class="date-cell">${r.activatedAt ? h(date(r.activatedAt)) : 'нет'}</td>
        <td class="date-cell">${r.rewardedAt ? h(date(r.rewardedAt)) + (r.bonusCents ? `<small>бонус ${usd(r.bonusCents)}</small>` : '') : 'нет'}</td>
        <td><button class="text-button" data-events="${h(r.id)}">История</button>${(PROMO_LIVE_STATUSES as readonly string[]).includes(r.status) ? `<button class="text-button" data-cancel="${h(r.id)}">Отменить</button>` : ''}</td></tr>`).join('')
        : '<tr><td colspan="7" class="table-empty">Экземпляров нет.</td></tr>'}</tbody></table></div>
      <div class="pagination"><span>Всего: ${codes.count.toLocaleString('ru-RU')} · Страница ${page} из ${Math.max(1, Math.ceil(codes.count / 50))}</span><div>
      <button data-promo-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>← Назад</button><button data-promo-page="${page + 1}" ${page * 50 >= codes.count ? 'disabled' : ''}>Далее →</button></div></div></section>`;
    content.querySelector<HTMLButtonElement>('#promo-new')!.onclick = () => campaignModal();
    content.querySelectorAll<HTMLButtonElement>('[data-issue]').forEach(b => b.onclick = () => issueModal(campaigns.find(c => c.id === b.dataset.issue)!));
    content.querySelectorAll<HTMLButtonElement>('[data-invite]').forEach(b => b.onclick = () => issueModal(campaigns.find(c => c.id === b.dataset.invite)!, true));
    content.querySelectorAll<HTMLButtonElement>('[data-state]').forEach(b => b.onclick = async () => {
      const c = campaigns.find(x => x.id === b.dataset.state)!;
      try { await api(`promo/campaigns/${c.id}/state`, { state: c.state === 'paused' ? 'active' : 'paused' }); notice(c.state === 'paused' ? 'Промокод включён.' : 'Промокод приостановлен.'); void load(content); }
      catch (error) { notice((error as Error).message, true); }
    });
    content.querySelectorAll<HTMLButtonElement>('[data-select]').forEach(b => b.onclick = () => { selected = selected === b.dataset.select ? undefined : b.dataset.select; page = 1; void load(content); });
    content.querySelectorAll<HTMLButtonElement>('[data-promo-page]').forEach(b => b.onclick = () => { page = Number(b.dataset.promoPage); void load(content); });
    content.querySelector<HTMLFormElement>('#promo-filter')!.onsubmit = event => {
      event.preventDefault(); const form = new FormData(event.currentTarget as HTMLFormElement);
      query = String(form.get('query') ?? '').trim(); status = String(form.get('status') ?? ''); page = 1; void load(content);
    };
    content.querySelectorAll<HTMLButtonElement>('[data-events]').forEach(b => b.onclick = () => void eventsModal(b.dataset.events!));
    content.querySelectorAll<HTMLButtonElement>('[data-cancel]').forEach(b => b.onclick = async () => {
      if (!confirm('Отменить промокод этого игрока? Ввести его будет нельзя.')) return;
      try { await api(`promo/codes/${b.dataset.cancel}/cancel`, {}); notice('Промокод игрока отменён.'); void load(content); }
      catch (error) { notice((error as Error).message, true); }
    });
  }

  function campaignModal() {
    const week = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now() + 7 * 86400000);
    const el = modal(`<span class="eyebrow">НОВЫЙ ПРОМОКОД</span><h2>Условия</h2><p>Один шаблон, по нему каждый игрок получает свой экземпляр с этим словом.</p>
      <form id="promo-form"><label>Слово для ввода<input name="code" required maxlength="20" placeholder="PROMO" style="text-transform:uppercase"></label>
      <label>Тип<select name="type">${PROMO_TYPES.map(t => `<option value="${t}">${h(PROMO_TYPE_NAMES[t])}</option>`).join('')}</select></label>
      <label>Заголовок для игрока<input name="title" required maxlength="80" placeholder="52 бесплатных спина"></label>
      <label>Описание<textarea name="description" maxlength="500" placeholder="Для чего этот подарок"></textarea></label>
      <label data-for="spins">Число фриспинов<input name="spins" inputmode="numeric" value="50"></label>
      <label data-for="spins">Номинал фриспина, USDT<select name="nominal">${FREE_SPIN_NOMINAL_UNITS.map(u => `<option value="${u}">${nominal(u)}</option>`).join('')}</select></label>
      <label data-for="bonus">Процент к депозиту<input name="percent" inputmode="numeric" value="100"></label>
      <label data-for="bonus">Максимальный бонус, USDT<input name="maxBonus" inputmode="decimal" value="50"></label>
      <label data-for="deposit">Минимальный депозит, USDT<input name="minDeposit" inputmode="decimal" value="20"></label>
      <label data-for="deposit">Максимальный учитываемый депозит, USDT (пусто: без предела)<input name="maxDeposit" inputmode="decimal"></label>
      <label data-for="deposit">Окно для депозита после ввода, часов<input name="window" inputmode="numeric" value="24"></label>
      <label>Ввести код можно до (включительно, МСК)<input name="until" type="date" required value="${week}"></label>
      <p class="form-error" role="alert"></p><button class="primary">Создать промокод</button></form>`);
    const form = el.querySelector<HTMLFormElement>('#promo-form')!, type = form.elements.namedItem('type') as HTMLSelectElement;
    const sync = () => form.querySelectorAll<HTMLElement>('[data-for]').forEach(label => {
      const kind = type.value as PromoType, show = label.dataset.for === 'spins' ? kind !== 'deposit_bonus' : label.dataset.for === 'bonus' ? kind === 'deposit_bonus' : kind !== 'freespin_instant';
      // The cabinet styles every label as flex, which overrides the hidden attribute.
      label.hidden = !show; label.style.display = show ? '' : 'none';
    });
    type.onchange = sync; sync();
    const id = crypto.randomUUID();
    form.onsubmit = async event => {
      event.preventDefault(); const button = form.querySelector('button')!, error = form.querySelector('.form-error')!; error.textContent = '';
      try {
        const v = new FormData(form), kind = v.get('type') as PromoType, get = (k: string) => String(v.get(k) ?? '').trim();
        const integer = (k: string, field: string) => { if (!/^\d{1,6}$/.test(get(k))) throw new Error(`${field}: укажи целое число.`); return Number(get(k)); };
        const code = normalizePromoCode(get('code'));
        if (!code) throw new Error('Слово: от 3 до 20 латинских букв и цифр.');
        const request: PromoCampaignRequest = { id, code, type: kind, title: get('title'), description: get('description'),
          freeSpinCount: kind === 'deposit_bonus' ? null : integer('spins', 'Число фриспинов'), freeSpinStakeUnits: kind === 'deposit_bonus' ? null : get('nominal'),
          bonusPercent: kind === 'deposit_bonus' ? integer('percent', 'Процент') : null, maxBonusCents: kind === 'deposit_bonus' ? toCents(get('maxBonus'), 'Максимальный бонус') : null,
          minDepositCents: kind === 'freespin_instant' ? 0 : toCents(get('minDeposit'), 'Минимальный депозит'),
          maxDepositCents: kind === 'freespin_instant' || !get('maxDeposit') ? null : toCents(get('maxDeposit'), 'Максимальный депозит'),
          depositWindowHours: kind === 'freespin_instant' ? null : integer('window', 'Окно депозита'),
          validUntil: Date.parse(get('until') + 'T00:00:00+03:00') + 86400000 - 1 };
        const problem = promoTermsError(request, Date.now()); if (problem) throw new Error(problem);
        button.disabled = true;
        await api('promo/campaigns', request); el.close(); notice(`Промокод ${code} создан. Теперь выдай его игрокам.`); void load(content);
      } catch (e) { error.textContent = (e as Error).message; button.disabled = false; }
    };
  }

  function issueModal(c: PromoCampaign, inviting = false) {
    const el = modal(`<span class="eyebrow">${inviting ? 'ПРИГЛАШЕНИЕ ПО ПОЧТЕ' : 'ВЫДАЧА'}</span><h2>${h(c.code)} · ${h(c.title)}</h2><p>${h(promoTerms(c))}</p>
      ${inviting ? '<p>Письма получат только новые игроки. По ссылке спины начислятся после подтверждения почты. При обычной регистрации игрок введёт код сам.</p>' : ''}
      <form id="issue-form"><label>${inviting ? 'Адреса приглашённых' : 'Игроки: почта или ID'}, по одному в строке (до ${PROMO_MAX_ISSUE_PLAYERS})<textarea name="players" required rows="8"></textarea></label>
      ${inviting ? '<label><input type="checkbox" name="adultsOnly" style="width:auto" required> Подтверждаю, что всем получателям есть 18 лет.</label>' : ''}
      <label>Пароль владельца для подтверждения<input name="password" type="password" required autocomplete="current-password"></label>
      <p class="form-error" role="alert"></p><button class="primary">${inviting ? 'Отправить приглашения' : 'Выдать промокоды'}</button></form><div id="issue-result"></div>`);
    const form = el.querySelector<HTMLFormElement>('#issue-form')!, id = crypto.randomUUID();
    form.onsubmit = async event => {
      event.preventDefault(); const button = form.querySelector('button')!, error = form.querySelector('.form-error')!; error.textContent = '';
      const v = new FormData(form), players = String(v.get('players') ?? '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
      if (!players.length || players.length > PROMO_MAX_ISSUE_PLAYERS) { error.textContent = `Укажи от 1 до ${PROMO_MAX_ISSUE_PLAYERS} игроков.`; return; }
      button.disabled = true;
      try {
        const command = { id, campaignId: c.id, players, password: String(v.get('password') ?? '') };
        if (inviting) {
          const result = await api('promo/invitations', { ...command, adultsOnly: v.has('adultsOnly') });
          form.remove();
          el.querySelector('#issue-result')!.textContent =
            `В очереди ${result.queued}. Уже зарегистрированы ${result.existing}. Отписались ${result.suppressed}. Повторов ${result.duplicate}. Статус отправки появится в списке промокодов.`;
          void load(content);
          return;
        }
        const result: PromoIssueResult = await api('promo/issue', command);
        form.remove();
        el.querySelector('#issue-result')!.innerHTML = `<dl class="details"><div><dt>Создано</dt><dd>${result.created}${result.replayed ? ' (повтор той же выдачи)' : ''}</dd></div>
          <div><dt>Уже есть живой код</dt><dd>${result.skipped.length ? h(result.skipped.join(', ')) : 'нет'}</dd></div>
          <div><dt>Не найдены</dt><dd>${result.notFound.length ? h(result.notFound.join(', ')) : 'нет'}</dd></div></dl>
          <p class="muted">${mail === 'disabled' ? 'Почта не подключена: письма не уйдут, экземпляры останутся «Новыми».' : 'Письма уйдут в течение минуты тем, кто подписан и подтвердил почту. Остальным сообщи слово другим способом.'}</p>`;
        void load(content);
      } catch (e) { error.textContent = (e as Error).message; button.disabled = false; }
    };
  }

  async function eventsModal(promoId: string) {
    try {
      const { events } = await api(`promo/codes/${promoId}/events`) as { events: AdminPromoEvent[] };
      modal(`<span class="eyebrow">ПРОМОКОД ИГРОКА</span><h2>История событий</h2><p><code>${h(promoId)}</code></p><dl class="details">${events.map(e =>
        `<div><dt>${h(date(e.createdAt))}</dt><dd><strong>${h(EVENT_NAMES[e.event] ?? e.event)}</strong>${Object.keys(e.details).length
          ? `<br><code>${h(JSON.stringify(e.details))}</code>` : ''}</dd></div>`).join('')}</dl>`);
    } catch (error) { notice((error as Error).message, true); }
  }

  return { load };
}
