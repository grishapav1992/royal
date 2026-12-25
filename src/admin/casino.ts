import { CHAIN_CASINO_BLOCK_TEXT, CHAIN_CASINO_FOREIGN_SIGNATURE, CHAIN_CASINO_NOTE_TEXT, CHAIN_CASINO_STATE_TEXT, type ChainCasinoNetwork, type ChainCasinoView, type ChainCasinoWithdrawal } from '../shared/chainCasino';
import { chainAddressFault, chainAddressSample, inNetworkWords, isTronNetwork, tronTransactionLink } from '../shared/chainTron';

type Deps = {
  api: (path: string, body?: unknown) => Promise<any>;
  notice: (message: string, error?: boolean) => void;
  modal: (html: string) => HTMLDialogElement;
  h: (value: unknown) => string;
  date: (at: number | null) => string;
  money: (units: string) => string;
  /** Раздел ещё на экране: поздний ответ не рисуется поверх другого раздела. */
  active: () => boolean;
  /** Показывает рядом с заголовком, что деньги тестовые. */
  environment: (test: boolean) => void;
};

const EXPLORERS: Record<string, string> = { base: 'https://basescan.org/tx/', 'base-sepolia': 'https://sepolia.basescan.org/tx/', ethereum: 'https://etherscan.io/tx/',
  'ethereum-sepolia': 'https://sepolia.etherscan.io/tx/', optimism: 'https://optimistic.etherscan.io/tx/', bnb: 'https://bscscan.com/tx/', polygon: 'https://polygonscan.com/tx/',
  arbitrum: 'https://arbiscan.io/tx/', avalanche: 'https://snowtrace.io/tx/', 'optimism-sepolia': 'https://sepolia-optimism.etherscan.io/tx/', 'bnb-testnet': 'https://testnet.bscscan.com/tx/',
  'polygon-amoy': 'https://amoy.polygonscan.com/tx/', 'arbitrum-sepolia': 'https://sepolia.arbiscan.io/tx/', 'avalanche-fuji': 'https://testnet.snowtrace.io/tx/' };
/** Кошелёк, в браузере которого открыт кабинет: им владелец подписывает вывод в TRON. */
type Wallet = { request(call: { method: string; params?: unknown[] }): Promise<unknown> };
const wallet = () => (window as { ethereum?: Wallet }).ethereum;
const NO_SIGNATURE = 'Кошелёк не подписал, ничего не отправлено.';
/** Просит у кошелька подпись вывода; choose: сначала спрашивает, каким счётом, потому что прошлая подпись была не от владельца. */
async function sign(w: ChainCasinoWithdrawal, choose: boolean): Promise<{ account: string; signature: string }> {
  const own = wallet();
  if (!own) throw new Error('В этом браузере нет кошелька. Открой кабинет в браузере MetaMask на телефоне.');
  let signature: unknown, account = '';
  try {
    if (choose) await own.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
    [account = ''] = await own.request({ method: 'eth_requestAccounts' }) as string[];
    signature = await own.request({ method: 'eth_signTypedData_v4', params: [account, JSON.stringify(w.typedData)] });
  } catch (error) {
    // 4001: отказ самого владельца.
    throw new Error((error as { code?: number }).code === 4001 ? NO_SIGNATURE : `${NO_SIGNATURE} Ответ кошелька: ${(error as Error).message ?? 'без объяснения'}`);
  }
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new Error('Кошелёк ответил не подписью. Ничего не отправлено.');
  return { account, signature };
}
const fee = (n: ChainCasinoNetwork, wei: string) => (Number(BigInt(wei) / 10n ** 12n) / 1e6).toLocaleString('ru-RU', { minimumFractionDigits: 6 }) + ' ' + (n.native ?? 'ETH');
/** Сумма так, как её вписывают на сайте Safe: 100 или 12.5. */
const typed = (units: string) => {
  const value = BigInt(units), fraction = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return String(value / 1_000_000n) + (fraction ? '.' + fraction : '');
};
/** Раздел спросил сам, без владельца: такой запрос не держит кабинет открытым. */
export const WATCH = '?watch=1';
/** «1 000,50» в единицы учёта, с точностью до цента. */
export function casinoAmount(text: string): string {
  const plain = text.replace(/[\s ]/g, '').replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(plain) || !Number(plain)) throw new Error('Сумма: укажи число больше нуля, с точностью до цента.');
  const [whole, fraction = ''] = plain.split('.');
  return String(BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0')));
}

/** Раздел «Деньги казино»: сколько можно забрать, заявка, которую подписывают телефоном, и что уже выведено. */
export function createCasinoTab(deps: Deps) {
  const { api, notice, modal, h, date, money, active, environment } = deps;
  let content: HTMLElement, sequence = 0, view: ChainCasinoView | undefined, timer = 0;
  /** Кошелёк спрашивает подпись или сервер отвечает: раздел не перерисовывается под рукой. */
  let working = false, choose = false;
  /** Почему не ушёл подписанный перевод: раздел после этого перечитывается, а причина остаётся на экране. */
  const failures = new Map<string, string>();

  async function load(target: HTMLElement, quiet = false) {
    content = target;
    if (!active()) return;
    window.clearTimeout(timer);
    if (quiet && working) { again(); return; }
    const run = ++sequence;
    if (!quiet) content.innerHTML = '<div class="loading"><span></span>Считаем свободные деньги казино…</div>';
    try {
      const result = await api('chain/casino' + (quiet ? WATCH : ''));
      if (run !== sequence || !active()) return;
      if (quiet && working) { again(); return; }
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

  const transaction = (w: ChainCasinoWithdrawal) => {
    if (w.txHash === null) return '';
    const link = tronTransactionLink(w.network, w.txHash) ?? (EXPLORERS[w.network] ? EXPLORERS[w.network] + w.txHash : null), hash = isTronNetwork(w.network) ? w.txHash.slice(2) : w.txHash;
    return link ? `<a class="full-address" href="${h(link)}" target="_blank" rel="noopener noreferrer">${h(hash.slice(0, 10))}…${h(hash.slice(-6))}</a>` : `<code class="full-address">${h(hash)}</code>`;
  };

  function free(n: ChainCasinoNetwork) {
    const row = (title: string, value: string, hint = '') => `<div><dt>${title}${hint ? `<small>${hint}</small>` : ''}</dt><dd>${value}</dd></div>`;
    const known = n.freeUnits !== null && n.safeUnits !== null && n.reserveUnits !== null;
    const players = known ? BigInt(n.safeUnits!) - BigInt(n.reserveUnits!) - BigInt(n.freeUnits!) : 0n;
    const low = n.sender?.wei && n.sender.needWei && BigInt(n.sender.wei) < BigInt(n.sender.needWei);
    const can = n.block === null && !n.open && known && BigInt(n.freeUnits!) > 0n;
    const sender = n.sender && `Адрес, который платит комиссию сети: <code class="full-address">${h(n.sender.address)}</code>`;
    return `<section class="panel casino-free"><div class="section-head"><div><span class="muted">Можно забрать, ${h(n.name)}</span><strong class="big-sum">${known ? money(n.freeUnits!) + ' ' + h(n.token) : 'Пока не посчитать'}</strong></div>
        <button class="primary" data-casino-take="${h(n.id)}"${can ? '' : ' disabled'}>Забрать деньги</button></div>
      ${n.block ? `<div class="undated">${h(CHAIN_CASINO_BLOCK_TEXT[n.block] ?? 'Вывод сейчас недоступен.')}</div>` : ''}
      ${low ? `<div class="undated casino-low">Не хватает монеты на комиссию: есть ${h(fee(n, n.sender!.wei!))}, нужно от ${h(fee(n, n.sender!.needWei!))}. ${sender}</div>` : ''}
      <dl class="sums">${known ? row('Все деньги казино', money(n.safeUnits!)) + (players > 0n ? row('Принадлежит игрокам', '−' + money(String(players)), 'Балансы, выводы в пути и пополнения, которые сеть ещё подтверждает') : '')
        + row('Всегда остаётся для выплат', '−' + money(n.reserveUnits!)) : ''}
      ${n.sender && !low ? row('Монета на комиссию', n.sender.wei === null ? 'не ответила' : h(fee(n, n.sender.wei)), sender || '') : ''}</dl></section>`;
  }

  function request(n: ChainCasinoNetwork, w: ChainCasinoWithdrawal) {
    const head = `<div class="section-head"><div><h2>Вывод ${money(w.units)} ${h(n.token)}</h2></div><span class="badge ${w.state === 'signing' ? 'review' : 'pending'}">${h(CHAIN_CASINO_STATE_TEXT[w.state])}</span></div>`;
    const to = `<code class="full-address">${h(w.address)}</code>`, by = `Заявка от ${h(date(w.createdAt))} МСК, создал ${h(w.actorName ?? w.actorId)}.`;
    if (w.state !== 'signing') return `<section class="panel casino-open">${head}<p class="panel-copy">${w.state === 'sending'
      ? w.late ? `Перевод отправлен, но долго не попадает в блок. Скорее всего, комиссия сети выше предела из настроек, на ключе отправки кончился ${h(n.native ?? 'ETH')} или узлы сети отвечают по-разному. Сервер повторяет отправку сам, второго перевода не будет.`
        : 'Подпись принята, перевод отправлен в сеть. Обычно он попадает в блок за несколько секунд.'
      : 'Деньги уже на твоём адресе. Сеть подтверждает перевод окончательно, это занимает до получаса. Делать ничего не нужно.'}</p>
      <p class="panel-copy">Адрес: ${to}<br>Транзакция: ${transaction(w)}<br>${by}</p></section>`;
    const copy = (value: string, what: string) => `<button type="button" class="secondary casino-copy" data-casino-copy="${h(value)}" aria-label="Скопировать: ${h(what)}">Копировать</button>`;
    const note = w.note && inNetworkWords(w.network, CHAIN_CASINO_NOTE_TEXT[w.note]);
    if (n.vault) return vaultRequest(w, head, by, note ?? '', copy);
    return `<section class="panel casino-open">${head}
      ${note ? `<div class="undated">${note}</div>` : ''}
      <p class="panel-copy">Осталось подписать этот перевод с телефона. Без подписи деньги не уйдут.<br>${by} Если это не ты, ничего не подписывай, отмени заявку и проверь, кто ещё может читать твою почту.</p>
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
      ${w.file ? `<details class="casino-file"><summary>Подпись не находится?</summary><p>Создай операцию из готового файла: в Safe открой «Apps», затем «Transaction Builder», и перетащи файл туда. Подпиши так же, кнопкой «Sign».</p>
        <button type="button" class="secondary" data-casino-file>Скачать файл</button>
        <p>Хеш операции, он же виден в Safe: <code class="full-address">${h(w.safeHash)}</code></p></details>` : ''}
      <div class="section-actions casino-actions"><button class="primary" data-casino-send>Проверить подпись и отправить</button><button class="secondary" data-casino-cancel>Отменить</button></div>
      <p class="form-error" role="alert"></p></section>`;
  }

  /** Вывод в TRON: владелец подписывает его здесь же, кошельком, в браузере которого открыта страница. */
  function vaultRequest(w: ChainCasinoWithdrawal, head: string, by: string, note: string, copy: (value: string, what: string) => string) {
    const units = BigInt(w.units), line = (name: string, value: string, what: string) => `<span class="casino-value">${what}, ${name}: <b class="full-address">${h(value)}</b></span>`;
    // Прежние подсказки («отправь ещё раз») здесь уже не к месту: осталась только отмена.
    if (w.signUntil !== undefined && !w.typedData) return `<section class="panel casino-open">${head}
      ${note ? `<div class="undated">Подпись этой заявки уже уходила в сеть. Прежде чем создавать новую, посмотри в переводах кошелька казино, не прошёл ли этот перевод.</div>` : ''}
      <p class="panel-copy">${view!.generatedAt >= w.signUntil ? 'Срок подписи вышел, она действует сутки. Этот перевод уже не отправить: отмени заявку и создай новую.'
        : 'Монеты этой заявки больше нет в настройках сети, отправить её нельзя. Отмени заявку.'}<br>${by}</p>
      <div class="section-actions casino-actions"><button class="secondary" data-casino-cancel>Отменить</button></div>
      <p class="form-error" role="alert"></p></section>`;
    return `<section class="panel casino-open">${head}
      ${note ? `<div class="undated">${note}</div>` : ''}
      <p class="panel-copy">Осталось подписать этот перевод кошельком. Без подписи деньги не уйдут${w.signUntil === undefined ? ', подписать нужно за сутки' : `, подписать и отправить нужно до ${h(date(w.signUntil))} МСК`}.<br>${by} Если это не ты, ничего не подписывай, отмени заявку и проверь, кто ещё может читать твою почту.</p>
      <ol class="casino-steps">
        ${wallet() ? '' : `<li>Подписывают в браузере кошелька. На телефоне открой MetaMask, в нём «Браузер», и зайди там на эту же страницу. ${copy(location.href, 'адрес страницы')}</li>`}
        <li>${wallet() ? 'Нажми' : 'В браузере кошелька нажми'} «Подписать и отправить». Кошелёк покажет, что ты подписываешь:
          ${line('recipient', w.address, 'Адрес получателя')}
          ${line('dollars', String(units / 1_000_000n), 'Целые доллары')}
          ${line('cents', String(units % 1_000_000n / 10_000n), 'Центы')}
          ${line('number', String(w.safeNonce), 'Номер операции')}</li>
        <li>Сверь адрес с тем, что показывает твой кошелёк TRON в «Получить», а не с этой страницей. Если хоть что-то не сходится, не подписывай.
          <small>Подпись бесплатная, сеть в кошельке менять не нужно: перевод отправит сервер.</small></li>
      </ol>
      ${w.signedBy ? `<p class="panel-copy">Подписей принято: ${w.signedBy}. Если подписи уже есть, а перевод не ушёл, отправь его с прежней подписью.</p>` : ''}
      <div class="section-actions casino-actions">${wallet() ? '<button class="primary" data-casino-sign>Подписать и отправить</button>' : ''}${w.signedBy ? '<button class="secondary" data-casino-send>Отправить с прежней подписью</button>' : ''}<button class="secondary" data-casino-cancel>Отменить</button></div>
      <p class="form-error" role="alert"></p></section>`;
  }

  function render() {
    const { networks, recent, total } = view!;
    environment(networks.some(n => n.test));
    // Причина прошлого нажатия нужна, только пока заявка ждёт подписи: перевод, который с тех пор ушёл, её снимает.
    for (const id of failures.keys()) if (!networks.some(n => n.open?.id === id && n.open.state === 'signing')) failures.delete(id);
    content.innerHTML = (networks.map(n => (n.open ? request(n, n.open) : '') + free(n)).join('')
      || '<section class="panel"><div class="table-empty">Собственный шлюз выключен, забирать пока нечего.</div></section>')
      + `<section class="panel casino-history"><div class="section-head"><h2>Что уже забрано</h2>${total > recent.length ? `<span class="muted">Последние ${recent.length} из ${total}</span>` : ''}</div>
      ${recent.length ? recent.map(w => `<details class="taken"><summary><span><strong>${money(w.units)} ${h(w.token ?? networks.find(n => n.id === w.network)?.token ?? 'USDC')}</strong><small>${h(date(w.createdAt))}, ${h(w.networkName)}</small></span><b>${h(CHAIN_CASINO_STATE_TEXT[w.state] ?? w.state)}</b></summary>
        <dl class="payout-facts"><div><dt>Куда</dt><dd><code class="full-address">${h(w.address)}</code></dd></div><div><dt>Транзакция</dt><dd>${transaction(w) || 'нет'}</dd></div><div><dt>Кто</dt><dd>${h(w.actorName ?? w.actorId)}</dd></div>
        ${w.reason ? `<div><dt>Комментарий</dt><dd>${h(w.reason)}</dd></div>` : ''}${w.state === 'cancelled' && w.note === 'used' ? `<div><dt>Проверь</dt><dd>${isTronNetwork(w.network) ? `Операция владельца с номером ${w.safeNonce} прошла, сверь с переводами кошелька казино` : `Операция ${w.safeNonce} в Safe прошла, сверь с историей Safe`}</dd></div>` : ''}</dl></details>`).join('')
        : '<div class="table-empty">Пока ничего не забирали.</div>'}</section>`;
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
    const signing = panel.querySelector<HTMLButtonElement>('[data-casino-sign]'), vault = isTronNetwork(w.network), cancel = panel.querySelector<HTMLButtonElement>('[data-casino-cancel]');
    if (!cancel || !error) return;
    error.textContent = failures.get(w.id) ?? '';
    for (const button of [signing, send]) if (button) button.onclick = async () => {
      const label = button.textContent!;
      const busy = (on: boolean) => { for (const b of [signing, send]) if (b) b.disabled = on; working = on; };
      busy(true); button.textContent = button === signing ? 'Ждём кошелёк…' : vault ? 'Отправляем…' : 'Ищем подпись…'; error.textContent = ''; failures.delete(w.id);
      let signed: { account: string; signature: string } | undefined;
      try {
        signed = button === signing ? await sign(w, choose) : undefined;
        const sent = await api('chain/casino/send', { id: w.id, ...signed ? { signature: signed.signature } : {} }) as ChainCasinoWithdrawal;
        working = choose = false;
        if (sent.state === 'sending') notice('Подпись проверена, перевод отправлен.');
        else if (sent.state === 'cancelled') notice('Эта заявка отменена, ничего не отправлено.', true);
        else notice('Этот перевод уже прошёл, второй раз ничего не отправлено.');
        settle(w, sent);
      }
      catch (e) {
        // Кошелёк помнит прошлый счёт и сам его не меняет: после чужой подписи он спросит, каким подписывать.
        const text = (e as Error).message;
        choose = !!signed && text === CHAIN_CASINO_FOREIGN_SIGNATURE;
        error.textContent = text + (signed ? ` Подписывал счёт ${signed.account}.` : ''); busy(false); button.textContent = label;
        // Сервер мог принять подпись и не отправить перевод: тогда второй раз подписывать не нужно, и раздел это покажет.
        if (signed && active()) { failures.set(w.id, error.textContent); void load(content, true); }
      }
    };
    const file = panel.querySelector<HTMLButtonElement>('[data-casino-file]');
    if (file) file.onclick = () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(w.file, null, 2)], { type: 'application/json' })), link = document.createElement('a');
      link.href = url; link.download = `safe-${typed(w.units)}-${(w.token ?? 'USDC').toLowerCase()}-${w.safeNonce}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    cancel.onclick = () => {
      const el = modal(`<h2>Отменить вывод?</h2><p>Сервер ничего не отправит.</p>
        <p class="action-explanation">${vault ? w.note ? 'Подпись уже уходила в сеть, поэтому до конца суток после заявки этот перевод ещё может пройти, на тот же адрес. Потом она перестанет действовать сама.'
          : 'Если ты уже подписал, подпись лежит только на сервере, он её не отправит. Через сутки после заявки она перестанет действовать сама.' : `Если ты уже подписал, операция ${w.safeNonce} останется в очереди на сайте Safe, и подпись продолжит действовать. Не нажимай там «Execute», иначе перевод всё равно уйдёт. Подпись сгорит, когда в Safe пройдёт другая операция с номером ${w.safeNonce}, например новая заявка.`}</p>
        <button class="primary" id="casino-cancel">Отменить вывод</button><p class="form-error" role="alert"></p>`);
      const button = el.querySelector<HTMLButtonElement>('#casino-cancel')!;
      button.onclick = async () => {
        button.disabled = true;
        try {
          const ended = await api('chain/casino/cancel', { id: w.id }) as ChainCasinoWithdrawal;
          el.close();
          if (ended.state !== 'cancelled') notice(`Отменять нечего: этот перевод уже прошёл${vault ? '' : ' через сайт Safe'}.`, true);
          else if (ended.note === 'used') notice(vault ? `Заявка отменена. Операция владельца с номером ${w.safeNonce} уже выполнена: посмотри в переводах кошелька казино, не этот ли это перевод, потом создавай новую.`
            : `Заявка отменена. Операция ${w.safeNonce} в Safe уже выполнена: посмотри в истории Safe, не этот ли это перевод, потом создавай новую.`, true);
          else if (vault && ended.note && (w.signUntil === undefined || view!.generatedAt < w.signUntil + 600_000)) notice('Вывод отменён, но его подпись уже уходила в сеть. До конца суток после заявки перевод ещё может пройти, на тот же адрес: проверь его, прежде чем забирать эти деньги снова.', true);
          else notice(`Вывод отменён, деньги остались в ${vault ? 'кошельке казино' : 'Safe'}.`);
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
    const el = modal(`<h2>Забрать деньги</h2><p>Свободно <strong>${money(n.freeUnits!)} ${h(n.token)}</strong>, ${h(n.name)}. Потом ты подпишешь перевод ${n.vault ? 'своим кошельком' : 'с телефона'}.</p>
      <form id="casino-form"><label>Сумма, ${h(n.token)}<input name="units" inputmode="decimal" required autocomplete="off"></label>
      <label>Адрес твоего кошелька в сети ${h(n.name)}<input name="address" required autocomplete="off" spellcheck="false" maxlength="42" placeholder="${chainAddressSample(n.id)}" value="${h(last)}"></label>
      <label>Комментарий, если нужен<input name="reason" maxlength="500" autocomplete="off"></label>
      <p class="form-error" role="alert"></p><button class="primary">Создать заявку</button></form>`);
    const form = el.querySelector<HTMLFormElement>('#casino-form')!;
    // Ответ не пришёл: заявка могла сохраниться, поэтому повторяется она же, без правок.
    let uncertain = false;
    const lock = () => {
      form.querySelectorAll('input').forEach(field => { field.readOnly = uncertain; });
      form.querySelector('button')!.textContent = uncertain ? 'Повторить ту же заявку' : 'Создать заявку';
    };
    form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector('button')!, error = form.querySelector('.form-error')!, values = new FormData(form), get = (k: string) => String(values.get(k) ?? '').trim();
      error.textContent = '';
      try {
        const units = casinoAmount(get('units')), address = get('address');
        if (BigInt(units) > BigInt(n.freeUnits!)) throw new Error(`Сейчас можно забрать до ${money(n.freeUnits!)} ${n.token}.`);
        const fault = chainAddressFault(n.id, address);
        if (fault) throw new Error(fault);
        button.disabled = true;
        await api('chain/casino/request', { id, network: n.id, address, units, reason: get('reason') });
        el.close(); notice(`Заявка создана. Осталось подписать её ${n.vault ? 'кошельком' : 'с телефона'}.`); if (active()) void load(content);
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
