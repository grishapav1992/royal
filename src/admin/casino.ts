import { CHAIN_CASINO_BLOCK_TEXT, CHAIN_CASINO_NOTE_TEXT, CHAIN_CASINO_STATE_TEXT, type ChainCasinoNetwork, type ChainCasinoView, type ChainCasinoWithdrawal } from '../shared/chainCasino';

type Deps = {
  api: (path: string, body?: unknown) => Promise<any>;
  notice: (message: string, error?: boolean) => void;
  modal: (html: string) => HTMLDialogElement;
  h: (value: unknown) => string;
  date: (at: number | null) => string;
  money: (units: string) => string;
  /** Раздел ещё на экране: поздний ответ не рисуется поверх другого раздела. */
  active: () => boolean;
};

const EXPLORERS: Record<string, string> = { base: 'https://basescan.org/tx/', 'base-sepolia': 'https://sepolia.basescan.org/tx/' };
const eth = (wei: string) => (Number(BigInt(wei) / 10n ** 12n) / 1e6).toLocaleString('ru-RU', { minimumFractionDigits: 6 }) + ' ETH';
/** Сумма так, как её вписывают на сайте Safe: 100 или 12.5. */
const typed = (units: string) => {
  const value = BigInt(units), fraction = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return String(value / 1_000_000n) + (fraction ? '.' + fraction : '');
};
/** «1 000,50» в единицы учёта, с точностью до цента. */
export function casinoAmount(text: string): string {
  const plain = text.replace(/[\s ]/g, '').replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(plain) || !Number(plain)) throw new Error('Сумма: укажи число больше нуля, с точностью до цента.');
  const [whole, fraction = ''] = plain.split('.');
  return String(BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0')));
}

/** Раздел «Деньги казино»: сколько можно забрать, заявка, которую подписывают телефоном, и что уже выведено. */
export function createCasinoTab(deps: Deps) {
  const { api, notice, modal, h, date, money, active } = deps;
  let content: HTMLElement, sequence = 0, view: ChainCasinoView | undefined, timer = 0;

  async function load(target: HTMLElement, quiet = false) {
    content = target;
    if (!active()) return;
    window.clearTimeout(timer);
    const run = ++sequence;
    if (!quiet) content.innerHTML = '<div class="loading"><span></span>Считаем свободные деньги казино…</div>';
    try {
      const result = await api('chain/casino');
      if (run !== sequence || !active()) return;
      view = result; render();
    } catch (error) {
      if (run !== sequence || !active()) return;
      if (quiet && view) { again(); return; }
      content.innerHTML = `<div class="load-error"><h2>Деньги казино не загрузились</h2><p>${h((error as Error).message)}</p><button id="casino-retry" class="secondary">Повторить</button></div>`;
      content.querySelector<HTMLButtonElement>('#casino-retry')!.onclick = () => void load(content);
    }
  }
  /** Пока перевод в пути, раздел сам смотрит, дошёл ли он. */
  function again() {
    window.clearTimeout(timer);
    const open = view?.networks.map(n => n.open?.state) ?? [];
    if (open.some(state => state === 'sending' || state === 'mined')) timer = window.setTimeout(() => { if (active()) void load(content, true); }, open.includes('sending') ? 5_000 : 30_000);
  }

  const transaction = (w: ChainCasinoWithdrawal) => w.txHash === null ? '' : EXPLORERS[w.network]
    ? `<a class="full-address" href="${EXPLORERS[w.network]}${h(w.txHash)}" target="_blank" rel="noopener noreferrer">${h(w.txHash.slice(0, 10))}…${h(w.txHash.slice(-6))}</a>`
    : `<code class="full-address">${h(w.txHash)}</code>`;

  function free(n: ChainCasinoNetwork) {
    const row = (title: string, value: string, hint = '') => `<tr><td>${title}${hint ? `<small>${hint}</small>` : ''}</td><td class="number"><strong>${value}</strong></td></tr>`;
    const known = n.freeUnits !== null && n.safeUnits !== null && n.reserveUnits !== null;
    const players = known ? BigInt(n.safeUnits!) - BigInt(n.reserveUnits!) - BigInt(n.freeUnits!) : 0n;
    const low = n.sender?.wei && n.sender.needWei && BigInt(n.sender.wei) < BigInt(n.sender.needWei);
    const can = n.block === null && !n.open && known && BigInt(n.freeUnits!) > 0n;
    return `<section class="panel casino-free"><div class="section-head"><div><span class="eyebrow">${h(n.name.toUpperCase())}</span><h2>Можно забрать: ${known ? money(n.freeUnits!) + ' ' + h(n.token) : 'пока не посчитать'}</h2></div>
        <div class="section-actions"><button class="primary" data-casino-take="${h(n.id)}"${can ? '' : ' disabled'}>Забрать деньги</button></div></div>
      ${n.block ? `<div class="undated">${h(CHAIN_CASINO_BLOCK_TEXT[n.block] ?? 'Вывод сейчас недоступен.')}</div>` : ''}
      <div class="table-scroll"><table><tbody>
      ${known ? row('Лежит в Safe казино', money(n.safeUnits!) + ' ' + h(n.token)) : ''}
      ${known && players > 0n ? row('Из них нужно игрокам', money(String(players)) + ' ' + h(n.token), 'Балансы, выводы в пути, выигрыши в играх и пополнения, которые сеть ещё подтверждает') : ''}
      ${known ? row('Всегда остаётся в Safe', money(n.reserveUnits!) + ' ' + h(n.token), 'Лимит Safe: ниже этой суммы игрокам не выплатить') : ''}
      ${n.sender ? row('Ключ отправки, комиссия сети', n.sender.wei === null ? 'не ответил' : eth(n.sender.wei),
        `<code class="full-address">${h(n.sender.address)}</code>${low ? ` <b class="casino-low">Не хватает: нужно от ${eth(n.sender.needWei!)}. Пополни этот адрес.</b>` : ''}`) : ''}
      </tbody></table></div></section>`;
  }

  function request(n: ChainCasinoNetwork, w: ChainCasinoWithdrawal) {
    const head = `<div class="section-head"><div><span class="eyebrow">${h(CHAIN_CASINO_STATE_TEXT[w.state].toUpperCase())}</span><h2>${money(w.units)} ${h(n.token)}</h2></div></div>`;
    const to = `<code class="full-address">${h(w.address)}</code>`, by = `Заявка от ${h(date(w.createdAt))} МСК, создал ${h(w.actorName ?? w.actorId)}.`;
    if (w.state !== 'signing') return `<section class="panel casino-open">${head}<p class="panel-copy">${w.state === 'sending'
      ? w.late ? 'Перевод отправлен, но долго не попадает в блок. Скорее всего, комиссия сети выше предела из настроек, на ключе отправки кончился ETH или узлы сети отвечают по-разному. Сервер повторяет отправку сам, второго перевода не будет.'
        : 'Подпись принята, перевод отправлен в сеть. Обычно он попадает в блок за несколько секунд.'
      : 'Деньги уже на твоём адресе. Сеть подтверждает перевод окончательно, это занимает до получаса. Делать ничего не нужно.'}</p>
      <p class="panel-copy">Адрес: ${to}<br>Транзакция: ${transaction(w)}<br>${by}</p></section>`;
    const copy = (value: string, what: string) => `<button type="button" class="secondary casino-copy" data-casino-copy="${h(value)}" aria-label="Скопировать: ${h(what)}">Копировать</button>`;
    const note = w.note && CHAIN_CASINO_NOTE_TEXT[w.note];
    return `<section class="panel casino-open">${head}
      ${note ? `<div class="undated">${note}</div>` : ''}
      <p class="panel-copy">Осталось подписать этот перевод с телефона. Без подписи деньги не уйдут.<br>${by} Если это не ты, ничего не подписывай, отмени заявку и смени пароль.</p>
      <ol class="casino-steps">
        <li>Открой <a href="https://app.safe.global/home?safe=${h(n.safeLink ?? '')}" target="_blank" rel="noopener noreferrer">свой Safe</a> и подключи кошелёк телефона.</li>
        <li>Нажми «New transaction», затем «Send tokens».
          <span class="casino-value">Получатель: ${to} ${copy(w.address, 'адрес получателя')}</span>
          <span class="casino-value">Сумма: <b>${h(typed(w.units))}</b> ${h(n.token)} ${copy(typed(w.units), 'сумму')}</span></li>
        <li>Проверь номер операции (nonce): <b>${w.safeNonce}</b>. Если стоит другой, поставь ${w.safeNonce}.</li>
        <li>На последнем экране сайта Safe сверь сумму и адрес. Адрес сравни с тем, что показывает твой кошелёк в «Получить», а не с этой страницей.</li>
        <li>Выбери «Sign», а не «Execute». Если сайт спросит «Would you like to execute the transaction immediately?», ответь «No, later». Подтверди в MetaMask.
          <small>MetaMask может показать вместо твоего адреса контракт ${h(n.token)}: <code class="full-address">${h(n.tokenAddress)}</code>. Так и должно быть.</small></li>
        <li>Вернись сюда и нажми «Проверить подпись и отправить». «Execute» в очереди Safe не нажимай и потом: перевод отправит сервер.</li>
      </ol>
      <details class="casino-file"><summary>Подпись не находится?</summary><p>Создай операцию из готового файла: в Safe открой «Apps», затем «Transaction Builder», и перетащи файл туда. Подпиши так же, кнопкой «Sign».</p>
        <button type="button" class="secondary" data-casino-file>Скачать файл</button>
        <p>Хеш операции, он же виден в Safe: <code class="full-address">${h(w.safeHash)}</code></p></details>
      <div class="section-actions casino-actions"><button class="primary" data-casino-send>Проверить подпись и отправить</button><button class="secondary" data-casino-cancel>Отменить</button></div>
      <p class="form-error" role="alert"></p></section>`;
  }

  function render() {
    const { networks, recent, total } = view!;
    if (networks.some(n => n.test)) document.querySelector('#source-state')!.innerHTML = '<div class="source-banner test"><span class="environment">ТЕСТОВАЯ СЕТЬ</span><span>Монеты здесь ничего не стоят. Настоящих денег в этом Safe нет.</span></div>';
    content.innerHTML = (networks.map(n => (n.open ? request(n, n.open) : '') + free(n)).join('')
      || '<section class="panel"><div class="table-empty">Собственный шлюз с Safe выключен, забирать пока нечего.</div></section>')
      + `<section class="panel casino-history"><div class="section-head"><div><span class="eyebrow">ЖУРНАЛ</span><h2>Что выведено</h2></div></div>
      ${total > recent.length ? `<p class="panel-copy">Последние ${recent.length} из ${total}.</p>` : ''}
      <div class="table-scroll"><table><thead><tr><th>Дата, МСК</th><th class="number">Сумма</th><th>Куда</th><th>Статус</th><th>Транзакция</th><th>Кто</th><th>Комментарий</th></tr></thead><tbody>
      ${recent.length ? recent.map(w => `<tr><td class="date-cell">${h(date(w.createdAt))}</td><td class="number"><strong>${money(w.units)}</strong><small>${h(w.networkName)}</small></td>
        <td><code class="full-address">${h(w.address)}</code></td><td>${h(CHAIN_CASINO_STATE_TEXT[w.state] ?? w.state)}${w.state === 'cancelled' && w.note === 'used' ? `<small>Операция ${w.safeNonce} в Safe прошла, сверь с историей Safe</small>` : ''}</td><td>${transaction(w) || '<span class="muted">Нет</span>'}</td>
        <td>${h(w.actorName ?? w.actorId)}</td><td class="reason">${h(w.reason) || '<span class="muted">Без комментария</span>'}</td></tr>`).join('')
        : '<tr><td colspan="7" class="table-empty">Пока ничего не выводили.</td></tr>'}
      </tbody></table></div></section>`;
    content.querySelectorAll<HTMLButtonElement>('[data-casino-take]').forEach(b => b.onclick = () => take(networks.find(n => n.id === b.dataset.casinoTake)!));
    content.querySelectorAll<HTMLButtonElement>('[data-casino-copy]').forEach(b => b.onclick = () => void navigator.clipboard.writeText(b.dataset.casinoCopy!)
      .then(() => { b.textContent = 'Скопировано'; }, () => notice('Скопируй вручную: браузер не дал доступ.', true)));
    content.querySelectorAll<HTMLElement>('.casino-open').forEach((panel, i) => open(panel, networks.filter(n => n.open)[i].open!));
    again();
  }

  /** Ответ сервера виден сразу, даже если раздел не перечитается. */
  function settle(before: ChainCasinoWithdrawal, answer: ChainCasinoWithdrawal) {
    if (!active()) return;
    const now = { ...before, ...answer, actorName: before.actorName }, ended = now.state === 'cancelled' || now.state === 'done';
    for (const n of view!.networks) if (n.open?.id === now.id) n.open = ended ? null : now;
    view!.recent = view!.recent.map(w => w.id === now.id ? now : w);
    render(); void load(content, true);
  }

  function open(panel: HTMLElement, w: ChainCasinoWithdrawal) {
    const send = panel.querySelector<HTMLButtonElement>('[data-casino-send]'), error = panel.querySelector<HTMLElement>('.form-error');
    if (!send || !error) return;
    send.onclick = async () => {
      send.disabled = true; send.textContent = 'Ищем подпись…'; error.textContent = '';
      try {
        const sent = await api('chain/casino/send', { id: w.id }) as ChainCasinoWithdrawal;
        if (sent.state === 'sending') notice('Подпись проверена, перевод отправлен.');
        else if (sent.state === 'cancelled') notice('Эта заявка отменена, ничего не отправлено.', true);
        else notice('Этот перевод уже прошёл, второй раз ничего не отправлено.');
        settle(w, sent);
      }
      catch (e) { error.textContent = (e as Error).message; send.disabled = false; send.textContent = 'Проверить подпись и отправить'; }
    };
    panel.querySelector<HTMLButtonElement>('[data-casino-file]')!.onclick = () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(w.file, null, 2)], { type: 'application/json' })), link = document.createElement('a');
      link.href = url; link.download = `safe-${typed(w.units)}-usdc-${w.safeNonce}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    panel.querySelector<HTMLButtonElement>('[data-casino-cancel]')!.onclick = () => {
      const el = modal(`<span class="eyebrow">ДЕНЬГИ КАЗИНО</span><h2>Отменить вывод?</h2><p>Сервер ничего не отправит.</p>
        <p class="action-explanation">Если ты уже подписал, операция ${w.safeNonce} останется в очереди на сайте Safe, и подпись продолжит действовать. Не нажимай там «Execute», иначе перевод всё равно уйдёт. Подпись сгорит, когда в Safe пройдёт другая операция с номером ${w.safeNonce}, например новая заявка.</p>
        <button class="primary" id="casino-cancel">Отменить вывод</button><p class="form-error" role="alert"></p>`);
      const button = el.querySelector<HTMLButtonElement>('#casino-cancel')!;
      button.onclick = async () => {
        button.disabled = true;
        try {
          const ended = await api('chain/casino/cancel', { id: w.id }) as ChainCasinoWithdrawal;
          el.close();
          if (ended.state !== 'cancelled') notice('Отменять нечего: этот перевод уже прошёл через сайт Safe.', true);
          else if (ended.note === 'used') notice(`Заявка отменена. Операция ${w.safeNonce} в Safe уже выполнена: посмотри в истории Safe, не этот ли это перевод, потом создавай новую.`, true);
          else notice('Вывод отменён, деньги остались в Safe.');
          settle(w, ended);
        }
        catch (e) { el.querySelector('.form-error')!.textContent = (e as Error).message; button.disabled = false; }
      };
    };
  }

  function take(n: ChainCasinoNetwork) {
    // Номер один на всё окно: повтор после потерянного ответа не создаёт вторую заявку.
    let id = crypto.randomUUID();
    const last = view!.recent.find(w => w.network === n.id && w.state === 'done')?.address ?? '';
    const el = modal(`<span class="eyebrow">ДЕНЬГИ КАЗИНО</span><h2>Забрать деньги</h2><p>Свободно <strong>${money(n.freeUnits!)} ${h(n.token)}</strong>, ${h(n.name)}. Потом ты подпишешь перевод с телефона.</p>
      <form id="casino-form"><label>Сумма, ${h(n.token)}<input name="units" inputmode="decimal" required autocomplete="off"></label>
      <label>Адрес твоего кошелька в сети ${h(n.name)}<input name="address" required autocomplete="off" spellcheck="false" maxlength="42" placeholder="0x…" value="${h(last)}"></label>
      <label>Комментарий, если нужен<input name="reason" maxlength="500" autocomplete="off"></label>
      <label>Пароль владельца<input name="password" type="password" required autocomplete="current-password"></label>
      <p class="form-error" role="alert"></p><button class="primary">Создать заявку</button></form>`);
    const form = el.querySelector<HTMLFormElement>('#casino-form')!;
    // Ответ не пришёл: заявка могла сохраниться, поэтому повторяется она же, без правок.
    let uncertain = false;
    const lock = () => {
      form.querySelectorAll('input').forEach(field => { if (field.name !== 'password') field.readOnly = uncertain; });
      form.querySelector('button')!.textContent = uncertain ? 'Повторить ту же заявку' : 'Создать заявку';
    };
    form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector('button')!, error = form.querySelector('.form-error')!, values = new FormData(form), get = (k: string) => String(values.get(k) ?? '').trim();
      error.textContent = '';
      try {
        const units = casinoAmount(get('units')), address = get('address');
        if (BigInt(units) > BigInt(n.freeUnits!)) throw new Error(`Сейчас можно забрать до ${money(n.freeUnits!)} ${n.token}.`);
        if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('Адрес должен начинаться с 0x и содержать 40 символов 0-9 и a-f.');
        button.disabled = true;
        await api('chain/casino/request', { id, network: n.id, address, units, reason: get('reason'), password: String(values.get('password') ?? '') });
        el.close(); notice('Заявка создана. Осталось подписать её с телефона.'); if (active()) void load(content);
      } catch (e) {
        const { status, rejectedCommandId } = e as { status?: number; rejectedCommandId?: string };
        // Отказанный номер больше не сработает, следующая попытка получает новый.
        if (rejectedCommandId === id) { id = crypto.randomUUID(); uncertain = false; }
        else if (button.disabled && !(status! >= 400 && status! < 500)) uncertain = true;
        lock();
        error.textContent = (e as Error).message + (uncertain ? ' Заявка могла сохраниться: повтори её же или закрой окно и обнови раздел.' : ''); button.disabled = false;
      }
    };
  }

  return { load };
}
