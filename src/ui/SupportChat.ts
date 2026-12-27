import { language, locale, t as translateText, tr } from '../i18n/index';
import { API_CREDENTIALS, apiUrl } from '../network/apiBase';
import { cryptoWallet } from '../wallet/CryptoClient';
import { formatNileUnits } from '../shared/nileWallet';
import { WALLET_ACCOUNT_HEADER } from '../shared/walletAccount';
import { SUPPORT_FILE_BYTES, SUPPORT_FILE_TYPES, SUPPORT_FILES_MAX, SUPPORT_OPERATION_NAMES, SUPPORT_PATH, SUPPORT_STATUS_NAMES, SUPPORT_TEXT_MAX,
  type SupportFile, type SupportMessage, type SupportOperation, type SupportState, type SupportStatus } from '../shared/support';
import '../i18n/supportEn';
import './support-chat.css';

type Draft = { url: string; name: string; id?: string; failed?: string };
const icon = (path: string) => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICONS = {
  headset: icon('<path d="M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v5H5a1 1 0 0 1-1-1zM20 14h-3v5h2a1 1 0 0 0 1-1zM19 19c0 1.5-2 2-5 2"/>'), close: icon('<path d="M5 5l14 14M19 5L5 19"/>'),
  picture: icon('<path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01"/>'), send: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'),
};
const CHIPS = ['Почему не зачислили деньги?', 'Почему деньги не выводятся?', 'Куда делись деньги со счёта?', 'Как работает промокод?'];
const SENT_AGAIN = 'Сообщение не отправилось. Проверь интернет и нажми «Отправить» ещё раз.';
/** How often the page asks for news: while the assistant answers, in an open window, and in the background. */
const THINKING_MS = 1500, OPEN_MS = 8000, QUIET_MS = 60_000;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const element = document.createElement(tag); element.className = className; element.textContent = text; return element;
}
const statusName = (status: SupportStatus) => translateText(status === 'waiting' ? 'Ждёт твоего ответа' : SUPPORT_STATUS_NAMES[status]);
const when = (at: number) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(at);
function sum(units: string) {
  const separator = language === 'en' ? '.' : ',', [whole, fraction = ''] = formatNileUnits(units).split(separator);
  return `$${whole}${separator}${fraction.padEnd(2, '0')}`;
}

/** The support window: questions to the assistant and, after a ticket is made, the talk with a person (docs/support-desk.md). */
export class SupportChat {
  readonly button = node('button', 'support-toggle');
  private panel = node('section', 'support-chat');
  private account: string | null = null;
  private state?: SupportState;
  private drafts: Draft[] = [];
  /** A message without an answer of the server keeps its number, so a second try cannot make a second line. */
  private pending?: { id: string; text: string; files: string[] };
  private busy = false; private error = ''; private drawn = ''; private timer = 0;
  private pictures = new Map<string, string>();
  /** A link of a letter: the window opens as soon as the player is in. */
  private wanted = false;

  constructor() {
    const { button, panel } = this;
    button.type = 'button'; button.hidden = true; button.setAttribute('aria-controls', 'support-chat'); button.setAttribute('aria-expanded', 'false');
    button.innerHTML = `${ICONS.headset}<span class="support-toggle-name">${translateText('Поддержка')}</span><span class="support-badge" hidden></span>`;
    button.onclick = () => panel.hidden ? this.open() : this.close();
    document.querySelector('.profile-toggle')!.before(button);
    panel.id = 'support-chat'; panel.hidden = true; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-labelledby', 'support-title');
    panel.innerHTML = translateText(`<header class="support-head"><div><h2 id="support-title">Поддержка</h2><p id="support-subtitle"></p></div><button type="button" id="support-close" aria-label="Закрыть поддержку">${ICONS.close}</button></header>
      <div class="support-ticket" id="support-ticket" hidden><strong></strong><span></span></div>
      <div class="support-log" id="support-log" role="log" tabindex="0" aria-label="Переписка"></div>
      <form class="support-form"><div class="support-drafts" id="support-drafts" hidden></div><p class="support-error" id="support-error" role="alert" hidden></p>
        <div class="support-row"><button type="button" id="support-attach" class="support-square" aria-label="Приложить скриншот" title="Приложить скриншот">${ICONS.picture}</button>
          <textarea id="support-text" rows="1" maxlength="${SUPPORT_TEXT_MAX}" aria-label="Сообщение в поддержку"></textarea>
          <button type="submit" class="support-square support-send" aria-label="Отправить">${ICONS.send}</button></div>
        <button type="button" id="support-operator" class="support-link">Позвать оператора</button>
        <input type="file" id="support-file" accept="${SUPPORT_FILE_TYPES.join(',')}" multiple hidden></form>`);
    document.body.append(panel);
    this.$('#support-close').onclick = () => this.close();
    this.$('#support-attach').onclick = () => this.$<HTMLInputElement>('#support-file').click();
    this.$<HTMLInputElement>('#support-file').onchange = event => { const input = event.target as HTMLInputElement; this.attach(Array.from(input.files ?? [])); input.value = ''; };
    this.$('#support-operator').onclick = () => void this.act('/operator');
    this.$<HTMLFormElement>('form').onsubmit = event => { event.preventDefault(); void this.send(this.text.value); };
    this.text.oninput = () => this.grow();
    this.text.onpaste = event => { const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/')); if (files.length) { event.preventDefault(); this.attach(files); } };
    // The club walks by the same keys: nothing typed here may reach it.
    for (const type of ['keydown', 'keyup', 'keypress'] as const) panel.addEventListener(type, event => {
      event.stopPropagation();
      if (type !== 'keydown') return;
      if (event.key === 'Escape') { event.preventDefault(); this.close(); }
      else if (event.key === 'Enter' && event.target === this.text && !event.shiftKey && !event.isComposing && matchMedia('(hover: hover)').matches) { event.preventDefault(); void this.send(this.text.value); }
    });
    const url = new URL(location.href);
    if (url.searchParams.has('support')) { this.wanted = true; url.searchParams.delete('support'); history.replaceState(history.state, '', url); }
    window.addEventListener('royal-account', event => this.enter((event as CustomEvent<string | null>).detail));
    window.addEventListener('royal-open-support', () => this.open());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void this.refresh(); });
    if (cryptoWallet.accountId) this.enter(cryptoWallet.accountId);
  }
  private $<T extends HTMLElement = HTMLElement>(selector: string) { return this.panel.querySelector<T>(selector)!; }
  private get text() { return this.$<HTMLTextAreaElement>('#support-text'); }

  private enter(account: string | null) {
    if (account === this.account) return;
    this.account = account; this.state = undefined; this.pending = undefined; this.busy = false; this.error = ''; this.drawn = ''; this.text.value = '';
    this.drafts.forEach(draft => URL.revokeObjectURL(draft.url)); this.drafts = [];
    this.pictures.forEach(url => URL.revokeObjectURL(url)); this.pictures.clear();
    this.button.hidden = !account; this.badge(0);
    if (!account) this.close(false);
    else if (this.wanted) { this.wanted = false; this.open(); }
    void this.refresh();
  }
  private open() {
    if (!this.account) return;
    this.panel.hidden = false; this.button.setAttribute('aria-expanded', 'true'); this.drawn = '';
    this.render(); void this.refresh();
    // A phone would cover the talk with its keyboard at once.
    if (matchMedia('(hover: hover)').matches) this.text.focus(); else this.$('#support-close').focus();
  }
  private close(focus = true) {
    if (this.panel.hidden) return;
    this.panel.hidden = true; this.button.setAttribute('aria-expanded', 'false');
    if (focus) this.button.focus();
    this.plan();
  }

  private async request<T>(path: string, body?: object | Blob): Promise<T> {
    const account = this.account, file = body instanceof Blob;
    const response = await fetch(apiUrl(SUPPORT_PATH + path), { method: body ? 'POST' : 'GET', credentials: API_CREDENTIALS, signal: AbortSignal.timeout(file ? 60_000 : 20_000),
      headers: { [WALLET_ACCOUNT_HEADER]: account!, ...(body ? { 'Content-Type': file ? body.type : 'application/json' } : {}) }, body: body && (file ? body : JSON.stringify(body)) });
    if (response.ok && response.headers.get('content-type')?.startsWith('image/')) return await response.blob() as T;
    const data = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw Object.assign(new Error(translateText(data.error || SENT_AGAIN)), { answered: response.status < 500 });
    return data as T;
  }
  private plan() {
    clearTimeout(this.timer);
    if (this.account) this.timer = window.setTimeout(() => void this.refresh(), this.panel.hidden ? QUIET_MS : this.state?.thinking ? THINKING_MS : OPEN_MS);
  }
  private refreshing = false;
  /** Grows with every request that changes the talk: an answer asked for before it is already old. */
  private turn = 0;
  private async refresh() {
    const { account, turn } = this;
    if (!account || this.refreshing || document.hidden) { this.plan(); return; }
    this.refreshing = true;
    try {
      if (this.panel.hidden) { const { unread } = await this.request<{ unread: number }>('/unread'); if (account === this.account) this.badge(unread); }
      else { const state = await this.request<SupportState>(''); if (account === this.account && turn === this.turn && !this.busy) this.accept(state); }
    } catch { if (account === this.account && !this.state && !this.panel.hidden) { this.error = translateText('Переписка не загрузилась. Повторяем…'); this.render(); } }
    finally { this.refreshing = false; this.plan(); }
  }
  private accept(state: SupportState) {
    if (!this.state) this.error = '';
    this.state = state; this.render(); this.badge(this.panel.hidden ? state.unread : 0);
    if (state.unread && !this.panel.hidden && !document.hidden) void this.request('/seen', { seq: state.messages.at(-1)!.seq }).catch(() => {});
  }
  private badge(count: number) {
    const badge = this.button.querySelector<HTMLElement>('.support-badge')!;
    badge.hidden = !count; badge.textContent = count > 9 ? '9+' : String(count);
    this.button.setAttribute('aria-label', count ? tr`Поддержка, новых ответов: ${count}` : translateText('Поддержка')); this.button.title = translateText('Поддержка');
  }

  /** One request at a time; the talk is drawn from its answer. */
  private async run(work: () => Promise<SupportState>) {
    if (this.busy || !this.account) return false;
    const account = this.account; this.turn++; this.busy = true; this.error = ''; this.render();
    try { const state = await work(); if (account !== this.account) return false; this.turn++; this.busy = false; this.accept(state); this.plan(); return true; }
    catch (error) {
      if (account !== this.account) return false;
      this.busy = false; this.error = (error as { answered?: boolean }).answered === undefined ? translateText(SENT_AGAIN) : (error as Error).message;
      this.render(); return false;
    }
  }
  private act(path: '/operator' | '/new') { return this.run(() => this.request<SupportState>(path, {})); }
  private async send(value: string) {
    const text = value.trim(), sent = [...this.drafts], files = sent.flatMap(draft => draft.id ?? []);
    if (this.busy || this.drafts.some(draft => !draft.id && !draft.failed) || !text && !files.length) return;
    if (this.pending?.text !== text || this.pending.files.join() !== files.join()) this.pending = { id: crypto.randomUUID(), text, files };
    if (await this.run(() => this.request<SupportState>('/messages', this.pending!))) {
      this.pending = undefined; sent.forEach(draft => URL.revokeObjectURL(draft.url)); this.drafts = this.drafts.filter(draft => !sent.includes(draft));
      if (this.text.value.trim() === text) this.text.value = '';
      this.grow(); this.render(); this.toEnd();
    }
  }
  private attach(files: File[]) {
    this.error = '';
    for (const file of files) {
      if (this.drafts.length >= SUPPORT_FILES_MAX) { this.error = translateText('К сообщению можно приложить до трёх скриншотов.'); break; }
      if (!(SUPPORT_FILE_TYPES as readonly string[]).includes(file.type)) { this.error = translateText('Подойдут картинки PNG, JPEG или WebP.'); continue; }
      if (file.size > SUPPORT_FILE_BYTES) { this.error = translateText('Файл слишком большой: до 5 МБ.'); continue; }
      const draft: Draft = { url: URL.createObjectURL(file), name: file.name }; this.drafts.push(draft);
      void this.request<SupportFile>('/files', file).then(saved => { draft.id = saved.id; }, error => { draft.failed = (error as Error).message; if (this.drafts.includes(draft)) this.error = draft.failed; })
        .finally(() => { if (this.drafts.includes(draft)) this.render(); });
    }
    this.render();
  }
  private grow() { this.text.style.height = 'auto'; this.text.style.height = Math.min(132, this.text.scrollHeight + 2) + 'px'; }
  private toEnd() { const log = this.$('#support-log'); log.scrollTop = log.scrollHeight; }

  private render() {
    if (this.panel.hidden) return;
    const { state, busy } = this, ticket = state?.ticket, off = state?.assistant === false;
    this.$('#support-subtitle').textContent = translateText(ticket ? ticket.status === 'solved' ? 'Заявка решена' : 'Отвечает оператор' : off ? 'Отвечает оператор' : 'Помощник отвечает сразу');
    const strip = this.$('#support-ticket'); strip.hidden = !ticket;
    if (ticket) { strip.children[0].textContent = tr`Заявка № ${ticket.number}`; strip.children[1].textContent = statusName(ticket.status); (strip.children[1] as HTMLElement).dataset.status = ticket.status; }
    this.text.placeholder = translateText(ticket ? off && ticket.status === 'new' ? 'Добавить к заявке' : 'Напиши ответ' : 'Напиши вопрос');
    this.$('#support-operator').hidden = !!ticket || !state?.messages.length;
    this.panel.querySelectorAll<HTMLButtonElement>('.support-send, #support-operator').forEach(button => { button.disabled = busy; });
    this.$<HTMLButtonElement>('.support-send').disabled = busy || this.drafts.some(draft => !draft.id && !draft.failed);
    const error = this.$('#support-error'); error.hidden = !this.error; error.textContent = this.error;
    const drafts = this.$('#support-drafts'); drafts.hidden = !this.drafts.length;
    drafts.replaceChildren(...this.drafts.map(draft => {
      const box = node('span', 'support-draft' + (draft.failed ? ' is-failed' : draft.id ? '' : ' is-loading')), image = node('img'), remove = node('button');
      image.src = draft.url; image.alt = draft.name; remove.type = 'button'; remove.innerHTML = ICONS.close; remove.setAttribute('aria-label', translateText('Убрать скриншот'));
      remove.onclick = () => { URL.revokeObjectURL(draft.url); this.drafts = this.drafts.filter(other => other !== draft); this.error = ''; this.render(); this.text.focus(); };
      box.append(image, remove); return box;
    }));
    // The talk is drawn again only when it changed: a screen reader and the scroll stay where they are.
    const key = JSON.stringify([state?.ticket, state?.messages, state?.thinking, off, busy]);
    if (key === this.drawn) return;
    const log = this.$('#support-log'), atEnd = !this.drawn || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    this.drawn = key;
    log.replaceChildren(...this.lines(state));
    if (atEnd) this.toEnd();
  }
  private lines(state?: SupportState): HTMLElement[] {
    if (!state) return [node('p', 'support-hint', translateText('Загружаем переписку…'))];
    const { ticket, messages } = state, last = messages.at(-1), lines: HTMLElement[] = [];
    // The owner has switched the assistant off: a person greets, and every question goes to a person.
    const off = state.assistant === false;
    if (off && !messages.some(message => message.author === 'assistant')) lines.push(this.bubble('assistant', translateText('Привет! Сейчас на вопросы отвечает оператор. Опиши, что случилось, и приложи скриншот, если он есть.'), [], false));
    else if (!off && !ticket) lines.push(this.bubble('assistant', translateText('Привет! Я автоматический помощник клуба. Помогу, если что-то не так с кассой, выводом, входом или игрой. Можно приложить скриншот. Если не справлюсь, передам оператору.')));
    for (const message of messages) lines.push(...this.line(message, state));
    if (!messages.length && !off) {
      const chips = node('div', 'support-chips');
      chips.append(...CHIPS.map(text => { const chip = node('button', '', translateText(text)); chip.type = 'button'; chip.disabled = this.busy; chip.onclick = () => void this.send(chip.textContent!); return chip; }));
      lines.push(chips);
    }
    if (state.thinking) { const dots = this.bubble('assistant', translateText('Смотрю…')); dots.classList.add('is-thinking'); lines.push(dots); }
    else if (last?.offer && !ticket) lines.push(this.action('Передать оператору', '/operator'));
    else if (ticket && ticket.status !== 'solved' && last?.author === 'player') lines.push(node('p', 'support-hint', tr`Добавлено к заявке № ${ticket.number}. Оператор ответит здесь.`));
    if (ticket?.status === 'solved') lines.push(this.action('Новый вопрос', '/new'));
    return lines;
  }
  private action(text: string, path: '/operator' | '/new') {
    const button = node('button', 'support-action', translateText(text)); button.type = 'button'; button.disabled = this.busy; button.onclick = () => void this.act(path); return button;
  }
  private line(message: SupportMessage, state: SupportState): HTMLElement[] {
    if (message.author === 'note') {
      if (message.note === 'ticket' && state.ticket) {
        const card = node('div', 'support-card');
        card.append(node('strong', '', tr`Заявка № ${state.ticket.number} создана`),
          node('p', '', translateText(state.letters ? 'Дальше ответит оператор. Когда ответ придёт, на кнопке «Поддержка» появится отметка, а на почту придёт письмо.' : 'Дальше ответит оператор. Когда ответ придёт, на кнопке «Поддержка» появится отметка.')),
          node('p', 'support-quiet', translateText('Если вопрос о деньгах, напиши сумму, сеть и время перевода. Коды входа и секретные фразы не отправляй.')));
        return [card];
      }
      if (message.note === 'unavailable') return [this.bubble('assistant', translateText('Сейчас не могу ответить. Передай вопрос оператору или напиши ещё раз позже.'))];
      if (message.note === 'limit') return [this.bubble('assistant', translateText('На сегодня вопросы помощнику закончились. Передай вопрос оператору, он ответит здесь же.'))];
      return [node('p', 'support-hint', translateText(message.note === 'solved' ? 'Оператор отметил заявку решённой. Если вопрос остался, напиши сюда, и она откроется снова.' : 'Заявка открыта снова.'))];
    }
    return [...(message.operation ? [this.operation(message.operation)] : []), this.bubble(message.author, message.text, message.files)];
  }
  private operation(operation: SupportOperation) {
    const card = node('div', 'support-card support-operation'), top = node('div'), status = node('span', '', translateText(SUPPORT_OPERATION_NAMES[operation.state]));
    status.dataset.state = operation.state;
    top.append(node('strong', '', tr`${translateText(operation.kind === 'deposit' ? 'Пополнение' : 'Вывод')} ${sum(operation.units)}`), status);
    card.append(top, node('p', 'support-quiet', `${when(operation.at)} · ${operation.network}`)); return card;
  }
  private bubble(author: 'player' | 'assistant' | 'operator', text: string, files: SupportFile[] = [], named = true) {
    const line = node('div', 'support-line is-' + author);
    if (author !== 'player' && named) line.append(node('span', 'support-who', translateText(author === 'operator' ? 'Оператор' : 'Помощник · автоответ')));
    const body = node('div', 'support-bubble', text); line.append(body);
    if (files.length) { const row = node('div', 'support-pictures'); row.append(...files.map(file => this.picture(file))); body.append(row); }
    return line;
  }
  private picture({ id }: SupportFile) {
    const link = node('a', 'support-picture'), image = node('img'); image.alt = translateText('Скриншот'); link.append(image); link.target = '_blank';
    const show = (url: string) => { image.src = url; link.href = url; }, known = this.pictures.get(id), account = this.account;
    if (known) show(known);
    else void this.request<Blob>('/files/' + id).then(blob => { if (account !== this.account) return; const url = this.pictures.get(id) ?? URL.createObjectURL(blob); this.pictures.set(id, url); show(url); },
      () => link.replaceWith(node('span', 'support-quiet', translateText('Скриншот удалён или не загрузился.'))));
    return link;
  }
}
