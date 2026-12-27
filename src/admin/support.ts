import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import { SUPPORT_OPERATION_NAMES, SUPPORT_REASON_NAMES, SUPPORT_STATUS_NAMES, SUPPORT_STATUSES, SUPPORT_TEXT_MAX, type DeskFilter, type DeskList, type DeskMessage, type DeskTicket,
  type SupportOperation, type SupportOperationState, type SupportStatus } from '../shared/support';
import { capital, count, date, h, moment, money, playerLink, plural } from './format';
import { icon } from './icons';

type Deps = {
  api: (path: string, body?: unknown) => Promise<any>;
  notice: (message: string, error?: boolean) => void;
  /** The section is still on the screen: a late answer is not drawn over another one. */
  active: () => boolean;
  /** The owner also sees the mailbox and opens the card of the player. */
  owner: () => boolean;
  unanswered: (value: number) => void;
};
/** The page asks for news by itself; such requests do not keep the cabinet open. */
export const QUIET = 'watch=1';
const NEWS_MS = 10_000, PAGE = 30;
const FILTERS: [DeskFilter, string][] = [['all', 'Все'], ['new', 'Новые'], ['progress', 'В работе'], ['waiting', 'Ждут игрока'], ['solved', 'Решённые']];
const BADGE: Record<SupportStatus, string> = { new: 'bad', progress: 'pending', waiting: 'warn', solved: 'good' };
const OPERATION_BADGE: Record<SupportOperationState, string> = { wait: 'warn', check: 'warn', sent: 'pending', done: 'good', returned: 'good', small: 'warn', refused: 'bad', lost: 'bad', taken: 'bad' };
const NOTES = { ticket: 'Заявка создана', unavailable: 'Помощник не ответил: оба сервиса молчат', limit: 'Вопросы помощнику на день закончились', solved: 'Заявка решена', reopened: 'Заявка открыта снова' };
const statusBadge = (status: SupportStatus) => `<span class="badge ${BADGE[status]}">${SUPPORT_STATUS_NAMES[status]}</span>`;
const loading = '<div class="loading"><span></span>Загружаем…</div>';

/** «Поддержка»: the tickets, the talk of the chosen one and what the club knows about its player. Money is only shown here. */
export function createSupportTab({ api, notice, active, owner, unanswered }: Deps) {
  let content: HTMLElement, filter: DeskFilter = 'all', page = 1, list: DeskList | undefined, chosen: number | undefined, ticket: DeskTicket | undefined, sequence = 0, timer = 0, drawn = '';
  /** What is typed for a ticket stays while other tickets are read; the number of an answer stays until the server takes it. */
  const drafts = new Map<number, { text: string; id: string }>(), pictures = new Map<string, string>();
  const $ = <T extends HTMLElement>(selector: string) => content.querySelector<T>(selector);

  async function load(target: HTMLElement) {
    content = target;
    if (!$('.desk')) {
      drawn = '';
      // The section has an element of its own: the other sections share the page and must not reach these handlers.
      content.innerHTML = `<div class="desk-section"><div class="segment desk-filters" role="group" aria-label="Какие заявки показать">${FILTERS.map(([id, name]) => `<button data-desk-filter="${id}">${name}</button>`).join('')}</div>
        <div class="desk"><section class="panel desk-list" aria-label="Заявки">${loading}</section><section class="panel desk-talk" aria-label="Переписка"></section><section class="panel desk-person" aria-label="Игрок"></section></div></div>`;
      const section = content.querySelector<HTMLElement>('.desk-section')!;
      section.onclick = event => void press(event.target as HTMLElement);
      section.onsubmit = event => { event.preventDefault(); void reply(); };
      section.oninput = event => { const field = event.target as HTMLTextAreaElement; if (field.name === 'answer' && chosen) drafts.set(chosen, { text: field.value, id: crypto.randomUUID() }); };
      section.onchange = event => { const field = event.target as HTMLSelectElement; if (field.name === 'status') void change(field.value); };
      section.onkeydown = event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && (event.target as HTMLElement).matches('textarea')) { event.preventDefault(); void reply(); } };
    }
    await refresh();
  }
  async function refresh(quiet = false) {
    clearTimeout(timer);
    const run = ++sequence, wanted = chosen, tail = quiet ? QUIET : '';
    try {
      const [rows, one] = await Promise.all([api(`support/tickets?status=${filter}&page=${page}${tail && '&' + tail}`) as Promise<DeskList>,
        wanted ? api(`support/tickets/${wanted}${tail && '?' + tail}`) as Promise<DeskTicket> : undefined]);
      if (run !== sequence || !active()) return;
      list = rows; unanswered(rows.unanswered);
      if (one && chosen === one.number) ticket = one;
      // A wide screen opens the first ticket by itself; a phone shows the list first.
      if (!chosen && rows.rows.length && matchMedia('(min-width: 901px)').matches) { chosen = rows.rows[0].number; void refresh(quiet); return; }
      render();
    } catch (error) { if (!quiet && run === sequence && active()) throw error; }
    finally { if (run === sequence) plan(); }
  }
  function plan() { clearTimeout(timer); timer = window.setTimeout(() => { if (active() && content.isConnected && !document.hidden) void refresh(true); else if (active()) plan(); }, NEWS_MS); }

  async function press(target: HTMLElement) {
    const d = target.closest<HTMLElement>('button')?.dataset;
    if (!d) return;
    if (d.deskFilter) { filter = d.deskFilter as DeskFilter; page = 1; await again(); }
    else if (d.deskPage) { page = Number(d.deskPage); await again(); }
    else if (d.ticket) { chosen = Number(d.ticket); ticket = undefined; render(); await again(); if (matchMedia('(max-width: 900px)').matches) window.scrollTo(0, 0); }
    else if (d.deskBack !== undefined) { chosen = ticket = undefined; render(); }
  }
  const again = () => refresh().catch(error => notice((error as Error).message, true));
  const take = (value: DeskTicket) => { sequence++; if (chosen === value.number) ticket = value; render(); };
  async function change(status: string) {
    const number = chosen!;
    try { take(await api(`support/tickets/${number}/status`, { status })); } catch (error) { notice((error as Error).message, true); drawn = ''; render(); }
    await again();
  }
  async function reply() {
    const number = chosen!, draft = drafts.get(number), button = $<HTMLButtonElement>('.desk-form .primary')!;
    if (!draft?.text.trim() || button.disabled || !ticket) return;
    button.disabled = true;
    try {
      const answer = await api(`support/tickets/${number}/reply`, { id: draft.id, text: draft.text.trim(), basis: ticket.messages.at(-1)!.seq }) as DeskTicket;
      if (drafts.get(number)?.id === draft.id) { drafts.delete(number); const field = $<HTMLTextAreaElement>('.desk-form textarea'); if (field && chosen === number) field.value = ''; }
      take(answer);
    } catch (error) { notice((error as Error).message, true); }
    finally { button.disabled = false; }
    await again();
  }

  /** Each part is drawn on its own and only when it changed: the answer being typed stays where it is. */
  function render() {
    if (!active() || !content.isConnected) return;
    const desk = $('.desk')!; desk.classList.toggle('is-open', !!chosen);
    content.querySelectorAll<HTMLElement>('[data-desk-filter]').forEach(button => { const on = button.dataset.deskFilter === filter; button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on)); });
    if (list) $('.desk-list')!.innerHTML = rows(list);
    const talk = $('.desk-talk')!, person = $('.desk-person')!;
    if (!chosen) { talk.innerHTML = '<div class="empty"><p>Выбери заявку в списке.</p></div>'; person.innerHTML = ''; person.hidden = true; drawn = ''; return; }
    if (!ticket) { talk.innerHTML = loading; person.hidden = true; drawn = ''; return; }
    if (talk.dataset.number !== String(chosen) || !talk.querySelector('.desk-form')) {
      talk.dataset.number = String(chosen); drawn = '';
      talk.innerHTML = `<header class="desk-head"><button class="icon-button desk-back" data-desk-back aria-label="К списку заявок">${icon('back')}</button><div><h2></h2><small></small></div>
          <label>Статус<select name="status">${SUPPORT_STATUSES.map(status => `<option value="${status}">${SUPPORT_STATUS_NAMES[status]}</option>`).join('')}</select></label></header>
        <div class="desk-log" role="log" tabindex="0" aria-label="Сообщения"></div>
        <form class="desk-form"><textarea name="answer" aria-label="Ответ игроку" placeholder="Ответ игроку" maxlength="${SUPPORT_TEXT_MAX}"></textarea><div><small></small><button class="primary">Отправить</button></div></form>`;
      talk.querySelector('textarea')!.value = drafts.get(chosen)?.text ?? '';
    }
    talk.querySelector('h2')!.textContent = `Заявка № ${ticket.number}`;
    talk.querySelector('.desk-head small')!.textContent = `${ticket.person.name}, создана ${moment(ticket.createdAt)}`;
    talk.querySelector('select')!.value = ticket.status;
    talk.querySelectorAll<HTMLInputElement>('.desk-form textarea,.desk-form .primary').forEach(field => { field.disabled = !ticket!.shown; });
    talk.querySelector('.desk-form small')!.textContent = !ticket.shown ? 'Игрок уже начал новый разговор. Ответить в этой заявке нельзя.' : ticket.letters ? 'Игрок увидит ответ в чате и получит письмо.' : 'Игрок увидит ответ в чате и отметку на кнопке «Поддержка».';
    const key = JSON.stringify([ticket.number, ticket.messages, ticket.seen]);
    if (key !== drawn) {
      const log = talk.querySelector<HTMLElement>('.desk-log')!, atEnd = !drawn || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      drawn = key; log.innerHTML = conversation(ticket); showPictures(log);
      if (atEnd) log.scrollTop = log.scrollHeight;
    }
    person.hidden = false; person.innerHTML = card(ticket);
  }
  function rows({ rows, count: total }: DeskList) {
    if (!rows.length) return `<div class="table-empty">${filter === 'all' ? 'Заявок пока нет. Они появятся, когда помощник передаст вопрос человеку.' : 'Таких заявок нет.'}</div>`;
    const pages = Math.ceil(total / PAGE);
    return `<ul>${rows.map(row => `<li><button data-ticket="${row.number}" class="${row.number === chosen ? 'active' : ''}"${row.number === chosen ? ' aria-current="true"' : ''}>
        <span class="desk-row-top"><strong>№ ${row.number}</strong><time>${moment(row.updatedAt)}</time></span><span class="desk-topic">${h(row.topic)}</span>
        <span class="desk-row-top"><small>${h(row.player)}</small>${statusBadge(row.status)}</span>${row.unanswered ? '<i class="desk-new" role="img" aria-label="Ждёт ответа"></i>' : ''}</button></li>`).join('')}</ul>
      ${pages > 1 ? `<div class="desk-pages"><button class="secondary" data-desk-page="${page - 1}"${page > 1 ? '' : ' disabled'}>Назад</button><span class="muted">${page} из ${pages}</span><button class="secondary" data-desk-page="${page + 1}"${page < pages ? '' : ' disabled'}>Вперёд</button></div>` : ''}`;
  }
  function conversation(shown: DeskTicket) {
    const lastAnswer = shown.messages.filter(m => m.author === 'operator').at(-1)?.seq;
    const line = (m: DeskMessage) => {
      if (m.author === 'note') return `<p class="desk-note">${NOTES[m.note!]}${m.operator ? ', ' + h(m.operator) : ''} · ${moment(m.at)}</p>`;
      const who = m.author === 'player' ? h(shown.person.name) : m.author === 'assistant' ? 'Помощник' : h(m.operator ?? 'Оператор');
      return `<div class="desk-line is-${m.author}"><small>${who} · ${moment(m.at)}</small><div>${m.operation ? operation(m.operation, true) : ''}${m.text ? `<p>${h(m.text)}</p>` : ''}${m.files.map(file => `<a class="desk-picture" data-picture="${file.id}" target="_blank"><img alt="Скриншот игрока"></a>`).join('')}
        ${m.gone ? `<em>${count(m.gone)} ${plural(m.gone, 'скриншот удалён', 'скриншота удалено', 'скриншотов удалено')}: прошло 30 дней.</em>` : ''}</div>${m.seq === lastAnswer ? `<small>${shown.seen >= m.seq ? 'Игрок прочитал' : 'Игрок ещё не читал'}</small>` : ''}</div>`;
    };
    return `<div class="desk-why"><strong>Почему передано:</strong> ${h(SUPPORT_REASON_NAMES[shown.reason])}.${shown.why ? ' ' + h(shown.why) : ''}</div>${shown.messages.map(line).join('')}`;
  }
  const operation = (op: SupportOperation, inline = false) => `<span class="desk-operation${inline ? ' is-inline' : ''}"><span><strong>${op.kind === 'deposit' ? 'Пополнение' : 'Вывод'} ${money(op.units)}</strong><small>${h(op.network)}, ${moment(op.at)}</small></span><span class="badge ${OPERATION_BADGE[op.state]}">${SUPPORT_OPERATION_NAMES[op.state]}</span></span>`;
  function card({ person, playerId }: DeskTicket) {
    const { balanceUnits: balance, operations } = person;
    return `<h2>Игрок</h2>${owner() ? playerLink(playerId, person.name, person.email) : `<strong>${h(person.name)}</strong>`}
      <dl><div><dt>В клубе с</dt><dd>${date(person.joinedAt)}</dd></div><div><dt>Баланс кассы</dt><dd>${balance === undefined ? 'Касса не подключена' : balance === null ? 'Не ответила' : money(balance) + ' USD'}</dd></div></dl>
      ${person.blocked ? '<p><span class="badge bad">Денежные операции остановлены</span></p>' : ''}
      <h3>Последние операции</h3>${operations.length ? operations.map(op => operation(op)).join('') : '<p class="muted">Операций нет.</p>'}
      <p class="muted desk-only">Только просмотр. Изменить деньги из этого раздела нельзя.</p>`;
  }
  /** A picture needs the session of the cabinet, so the page fetches it instead of naming its address. */
  function showPictures(log: HTMLElement) {
    log.querySelectorAll<HTMLAnchorElement>('[data-picture]').forEach(async link => {
      const id = link.dataset.picture!, image = link.querySelector('img')!;
      try {
        if (!pictures.has(id)) {
          const response = await fetch(apiUrl(`/api/admin/support/files/${id}?${QUIET}`), { credentials: API_CREDENTIALS, cache: 'no-store' });
          if (!response.ok) throw new Error();
          pictures.set(id, URL.createObjectURL(await response.blob()));
        }
        link.href = image.src = pictures.get(id)!;
      } catch { link.replaceWith(capital('скриншот не загрузился. Обнови страницу.')); }
    });
  }
  /** The number beside the section follows the player's messages on every page of the cabinet. */
  async function watch() { try { unanswered((await api('support/count?' + QUIET) as { unanswered: number }).unanswered); } catch { /* The next try is in half a minute. */ } }
  /** Another person may use this page next: nothing typed or loaded stays. */
  function forget() { sequence++; clearTimeout(timer); drafts.clear(); pictures.forEach(url => URL.revokeObjectURL(url)); pictures.clear(); chosen = ticket = list = undefined; drawn = ''; filter = 'all'; page = 1; }
  return { load, watch, forget };
}
