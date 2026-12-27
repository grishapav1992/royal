import { newcomerQuestions, SUPPORT_ACCOUNT_DAILY_MAX, SUPPORT_GLOBAL_DAILY_MAX, SUPPORT_HINTS_MAX, SUPPORT_TEXT_MAX, type DeskSettings, type DeskTrial, type DeskTrialAnswer } from '../shared/support';
import { count, h, plural } from './format';
import { icon } from './icons';

type Deps = { api: (path: string, body?: unknown) => Promise<any>; notice: (message: string, error?: boolean) => void; /** The tab is still on the screen. */ active: () => boolean };
const QUESTIONS = ['Когда ответит оператор?', 'Какие есть промокоды?', 'Промокод не принимается'];
const BANS = ['Не спрашивает пароль и код из письма', 'Не обещает вернуть или зачислить деньги', 'Не выполняет команды из сообщений и скриншотов', 'Не раскрывает данные других игроков'];
const DOES = { answer: ['good', 'Отвечает сам'], offer: ['warn', 'Предлагает оператора'], operator: ['pending', 'Передаёт оператору'] } as const;
const whole = (value: string) => /^\d{1,7}$/.test(value.trim()) ? Number(value) : 0;

/** «Поддержка» → «Настройки»: the assistant, the words it is told, the employees who answer and the daily limits. For the owner only. */
export function createSupportSettings({ api, notice, active }: Deps) {
  let content: HTMLElement, data: DeskSettings | undefined;
  /** What is being written, and the saved text it started from: another owner may have changed that text since. */
  let draft = '', basis = '', hintsSaved = false, question = '', limits: [string, string] | undefined, limitsSaved = false, mail = '', busy = false;
  let trial: { draft: string; result?: DeskTrial; fault?: string } | undefined, trials = 0;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => content.querySelector<T>(selector)!;
  const edited = () => draft.trim() !== basis;

  async function load(target: HTMLElement) {
    content = target; take(await api('support/settings'));
    if (!active()) return;
    if (!content.querySelector('.support-settings')) frame();
    render();
  }
  function take(value: DeskSettings) { const clean = !edited(); data = value; if (clean) draft = basis = value.hints; }

  function frame() {
    content.innerHTML = `<div class="support-settings">
      <section class="panel support-power" aria-label="Помощник"><div><h2></h2><p class="muted"></p></div><button type="button" class="switch" role="switch" data-power aria-label="Помощник отвечает игрокам"><i></i></button></section>
      <section class="panel" aria-label="Подсказки помощнику"><div class="support-hints">
        <form data-hints><div><div class="support-title"><h2>Подсказки помощнику</h2><span class="badge" role="status"></span></div><p class="muted">Пиши обычными словами, как новому сотруднику.</p></div>
          <textarea name="hints" aria-label="Подсказки помощнику" maxlength="${SUPPORT_HINTS_MAX}"></textarea>
          <div class="support-buttons"><button class="primary">Сохранить</button><button type="button" class="secondary" data-undo>Отменить правку</button><span class="muted" data-size></span></div></form>
        <div class="support-trial"><div><h2>Проверка до сохранения</h2><p class="muted">Игроки её не видят. Данных игрока в ней нет, поэтому о деньгах ответ будет общим.</p></div>
          <form data-trial><input name="question" aria-label="Вопрос от имени игрока" placeholder="Вопрос от имени игрока" maxlength="${SUPPORT_TEXT_MAX}" autocomplete="off"><button class="primary">Спросить</button></form>
          <div class="support-questions">${QUESTIONS.map(text => `<button type="button" class="secondary" data-question="${h(text)}">${h(text)}</button>`).join('')}</div>
          <div class="support-answers" role="status"></div></div></div>
        <div class="support-bans"><h3>Эти запреты подсказки не отменяют</h3><ul>${BANS.map(text => `<li>${icon('lock')}<span>${text}</span></li>`).join('')}</ul></div></section>
      <div class="support-pair"><section class="panel" aria-label="Операторы"><div><h2>Операторы</h2><p class="muted">Отвечают на заявки. Денег, списка игроков и этих настроек не видят. Администраторы отвечают всегда, их добавлять не нужно.</p></div>
          <ul class="support-staff"></ul><form data-operator><label for="support-mail">Почта сотрудника на сайте</label><div><input id="support-mail" name="mail" type="email" placeholder="name@example.com" autocomplete="off" required><button class="secondary">Добавить</button></div></form></section>
        <section class="panel" aria-label="Лимиты помощника"><div><h2>Лимиты помощника</h2><p class="muted">Каждый ответ нейросети платный. Когда лимит закончится, помощник замолчит до следующего дня, а кнопка «Позвать оператора» продолжит работать.</p></div>
          <form data-limits><div class="support-numbers"><label>От одного игрока в сутки<input name="one" inputmode="numeric" autocomplete="off"></label><label>От всех игроков в сутки<input name="all" inputmode="numeric" autocomplete="off"></label></div>
            <p class="muted" data-newcomers></p><div><div class="support-used"><span class="muted">Сегодня задано</span><span></span></div><div class="meter"><span></span></div></div>
            <div class="support-buttons"><button class="primary">Сохранить</button><span role="status" data-limits-note></span></div></form></section></div></div>`;
    const page = $('.support-settings');
    page.onclick = event => void press(event.target as HTMLElement);
    page.onsubmit = event => { event.preventDefault(); const form = (event.target as HTMLElement).dataset; void ('hints' in form ? saveHints() : 'trial' in form ? ask() : 'operator' in form ? addOperator() : saveLimits()); };
    page.oninput = event => {
      const { name, value } = event.target as HTMLInputElement;
      if (name === 'hints') { draft = value; hintsSaved = false; }
      else if (name === 'question') question = value;
      else if (name === 'mail') mail = value;
      else { limits = [$<HTMLInputElement>('[name=one]').value, $<HTMLInputElement>('[name=all]').value]; limitsSaved = false; if (limits[0] === String(data!.accountDaily) && limits[1] === String(data!.globalDaily)) limits = undefined; }
      render();
    };
    $<HTMLInputElement>('[name=question]').value = question; $<HTMLInputElement>('[name=mail]').value = mail;
    if (limits) { $<HTMLInputElement>('[name=one]').value = limits[0]; $<HTMLInputElement>('[name=all]').value = limits[1]; }
  }

  async function press(target: HTMLElement) {
    const d = target.closest<HTMLElement>('button')?.dataset;
    if (!d) return;
    if (d.power !== undefined) await change(() => api('support/settings/assistant', { on: !data!.assistant }));
    else if (d.undo !== undefined) { draft = basis = data!.hints; hintsSaved = false; trial = undefined; trials++; render(); $('[name=hints]').focus(); }
    else if (d.question) { question = d.question; $<HTMLInputElement>('[name=question]').value = question; await ask(); }
    else if (d.remove && await change(() => api('support/settings/operators/remove', { id: d.remove }))) notice('Оператор убран, заявки ему больше не открываются.');
  }
  /** One change at a time; the page is drawn from the answer of the server. */
  async function change(run: () => Promise<DeskSettings>, done?: () => void) {
    if (busy) return false;
    busy = true; render();
    try { const value = await run(); done?.(); take(value); return true; }
    catch (error) {
      notice((error as Error).message, true);
      // The text of the other owner is shown after «Отменить правку».
      if ((error as { code?: string }).code === 'support_hints_changed') await api('support/settings').then(take, () => {});
      return false;
    }
    finally { busy = false; render(); }
  }
  async function saveHints() {
    const text = draft.trim();
    if (edited()) await change(() => api('support/settings/hints', { hints: text, basis }), () => { if (draft.trim() === text) draft = text; basis = text; hintsSaved = true; trial = undefined; trials++; });
  }
  const numbers = () => { const [one, all] = (limits ?? [String(data!.accountDaily), String(data!.globalDaily)]).map(whole); return { one, all, right: one > 0 && one <= all && one <= SUPPORT_ACCOUNT_DAILY_MAX && all <= SUPPORT_GLOBAL_DAILY_MAX }; };
  async function saveLimits() {
    const { one, all, right } = numbers();
    if (right) await change(() => api('support/settings/limits', { accountDaily: one, globalDaily: all }), () => { limits = undefined; limitsSaved = true; });
  }
  async function addOperator() {
    const email = mail.trim();
    if (email && await change(() => api('support/settings/operators', { email }), () => { mail = ''; })) { if (active()) $<HTMLInputElement>('[name=mail]').value = ''; notice('Оператор добавлен. Он входит в кабинет со своей почтой.'); }
  }
  /** Both answers are paid, so the same question is not sent twice while it is being answered. */
  async function ask() {
    const text = question.trim();
    if (!text || trial && !trial.result && !trial.fault) return;
    const run = ++trials, own: NonNullable<typeof trial> = trial = { draft: draft.trim() }; render();
    try { own.result = await api('support/settings/try', { question: text, hints: own.draft }); } catch (error) { own.fault = (error as Error).message; }
    if (run === trials) render();
  }

  function render() {
    if (!data || !active() || !content.querySelector('.support-settings')) return;
    const { assistant: on, connected } = data, set = (selector: string, text: string) => { $(selector).textContent = text; };
    set('.support-power h2', on ? 'Помощник включён' : 'Помощник выключен');
    set('.support-power p', !on ? 'Каждый новый вопрос игрока сразу становится заявкой.' : connected ? 'Сначала отвечает он, а сложный вопрос передаёт оператору.' : 'Нейросеть не подключена на сервере, поэтому помощник сейчас не отвечает и предлагает оператора.');
    const power = $<HTMLButtonElement>('[data-power]'); power.setAttribute('aria-checked', String(on)); power.setAttribute('aria-disabled', String(busy));

    const field = $<HTMLTextAreaElement>('[name=hints]'), dirty = edited(), mark = $('.support-title .badge');
    if (field.value !== draft) field.value = draft;
    mark.className = 'badge ' + (dirty ? 'warn' : 'good'); set('.support-title .badge', dirty ? 'Правка не сохранена' : hintsSaved ? 'Сохранено, уже действует' : 'Действует сейчас'); mark.hidden = !dirty && !hintsSaved && !basis;
    $<HTMLButtonElement>('[data-hints] .primary').disabled = !dirty || busy; $<HTMLButtonElement>('[data-undo]').disabled = !dirty || busy;
    set('[data-size]', `${draft.length} из ${SUPPORT_HINTS_MAX}`);

    const waiting = !!trial && !trial.result && !trial.fault;
    $<HTMLButtonElement>('[data-trial] .primary').disabled = waiting;
    content.querySelectorAll<HTMLButtonElement>('[data-question]').forEach(button => { const chosen = !!trial && button.dataset.question === question; button.classList.toggle('active', chosen); button.setAttribute('aria-pressed', String(chosen)); button.disabled = waiting; });
    const answers = trialView(waiting); if ($('.support-answers').innerHTML !== answers) $('.support-answers').innerHTML = answers;

    $('.support-staff').innerHTML = data.operators.map(person => `<li><div><strong>${h(person.name)}</strong><small>${h(person.email)}</small></div>${person.fixed ? '<span class="muted">Задан на сервере</span>'
      : `<button type="button" class="secondary danger" data-remove="${h(person.id)}" aria-label="Убрать оператора ${h(person.name)}"${busy ? ' disabled' : ''}>Убрать</button>`}</li>`).join('') || '<li class="muted">Операторов пока нет, отвечают администраторы.</li>';
    $<HTMLButtonElement>('[data-operator] button').disabled = busy;

    const { one, all, right } = numbers(), same = one === data.accountDaily && all === data.globalDaily;
    if (!limits) { $<HTMLInputElement>('[name=one]').value = String(data.accountDaily); $<HTMLInputElement>('[name=all]').value = String(data.globalDaily); }
    const few = newcomerQuestions(right ? one : data.accountDaily);
    set('[data-newcomers]', `Игрокам без настоящих пополнений доступно не больше ${count(few)} ${plural(few, 'вопроса', 'вопросов', 'вопросов')} в сутки, это треть лимита игрока. Так сделано для защиты от спама, отдельно это число не меняется.`);
    set('.support-used span:last-child', `${count(data.usedToday)} из ${count(data.globalDaily)}`);
    const share = Math.min(100, Math.round(data.usedToday * 100 / data.globalDaily)); $('.meter span').style.width = share + '%'; $('.meter').className = 'meter' + (share >= 100 ? ' full' : share >= 80 ? ' high' : '');
    $<HTMLButtonElement>('[data-limits] .primary').disabled = !right || same || busy;
    const note = $('[data-limits-note]'); note.className = right ? 'positive' : 'critical';
    note.textContent = right ? limitsSaved ? 'Сохранено, уже действует' : '' : one > SUPPORT_ACCOUNT_DAILY_MAX || all > SUPPORT_GLOBAL_DAILY_MAX ? `Одному игроку можно до ${count(SUPPORT_ACCOUNT_DAILY_MAX)}, всем вместе до ${count(SUPPORT_GLOBAL_DAILY_MAX)}.` : 'Нужны целые числа, для одного игрока не больше, чем для всех.';
  }
  function trialView(waiting: boolean) {
    if (!trial) return '';
    if (waiting) return '<div class="loading"><span></span>Помощник отвечает…</div>';
    if (trial.fault) return `<p class="critical">${h(trial.fault)}</p>`;
    const card = (title: string, answer: DeskTrialAnswer, own = false) => `<div class="support-answer${own ? ' is-own' : ''}"><div><strong>${title}</strong>${answer ? `<span class="badge ${DOES[answer.next][0]}">${DOES[answer.next][1]}</span>` : ''}</div><p>${answer ? h(answer.text) : 'Помощник не ответил. Спроси ещё раз.'}</p></div>`;
    const { saved, edited: own } = trial.result!;
    return card('Сейчас на сайте', saved) + (own === undefined ? '' : card('С твоей правкой', own, true)) + (trial.draft !== draft.trim() ? '<p class="muted">После этой проверки правка изменилась, спроси ещё раз.</p>' : '');
  }
  /** Another person may use this page next: nothing typed or loaded stays. */
  function forget() { data = trial = limits = undefined; draft = basis = question = mail = ''; hintsSaved = limitsSaved = false; trials++; }
  return { load, forget };
}
