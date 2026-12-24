import type { ChainGatewayStatus } from '../shared/chainGatewayAdmin';
import { CHAIN_LIMIT_HINT, CHAIN_LIMIT_TITLE, type ChainLimitTotal, type ChainLimitValue } from '../shared/chainLimits';

type Deps = { h: (value: unknown) => string; date: (at: number | null) => string; money: (units: string) => string };

/** Hours or minutes of a delay in plain words: «24 часа», «90 минут». */
export function delayText(seconds: number) {
  const word = (n: number, one: string, few: string, many: string) =>
    `${n} ${n % 100 > 10 && n % 100 < 20 ? many : n % 10 === 1 ? one : n % 10 > 1 && n % 10 < 5 ? few : many}`;
  return seconds % 3600 === 0 ? word(seconds / 3600, 'час', 'часа', 'часов') : word(Math.ceil(seconds / 60), 'минуту', 'минуты', 'минут');
}

/**
 * «Лимиты кассы»: what the owner changes here at once, what only the Safe changes, and who changed what. The buttons open the dialog of
 * main.ts ([data-limit], [data-limit-network]).
 */
export function limitsView(status: ChainGatewayStatus, { h, date, money }: Deps): string {
  const limits = status.limits;
  if (!limits || !limits.values.length) return `<section class="panel"><div class="section-head"><div><span class="eyebrow">СОБСТВЕННЫЙ ПРИЁМ КРИПТОВАЛЮТЫ</span><h2>Лимиты кассы</h2></div></div>
    <div class="table-empty">${limits ? 'Собственный шлюз выключен, лимитов пока нет.' : 'Платёжный сервис ещё не передаёт лимиты: обнови его.'}</div></section>${limits ? history(limits) : ''}`;

  const note = (l: ChainLimitValue) => [
    l.units !== l.startUnits ? `Начальное число ${money(l.startUnits)}` : '',
    l.safe !== null ? `Safe пропускает ${l.name === 'payout-min' ? 'от' : 'до'} ${money(l.safe)}, касса показывает это число` : '',
    l.graceUnits !== null ? `Переводы от ${money(l.graceUnits)} зачисляются до ${date(l.graceUntil)}` : '',
  ].filter(Boolean).map(text => `<small>${h(text)}</small>`).join('');
  const row = (l: ChainLimitValue) => `<tr><td><strong>${h(CHAIN_LIMIT_TITLE[l.name] ?? l.name)}</strong><small>${h(l.networkName || 'Все сети')}. ${h(CHAIN_LIMIT_HINT[l.name] ?? '')}</small></td>
    <td class="number"><strong>${money(l.units)} USD</strong>${note(l)}</td>
    <td class="date-cell">${l.changedAt === null ? '<span class="muted">Не менялся</span>' : h(date(l.changedAt))}</td>
    <td><button class="secondary" data-limit="${h(l.name)}" data-limit-network="${h(l.network)}" aria-label="Изменить: ${h(CHAIN_LIMIT_TITLE[l.name] ?? l.name)}${l.networkName ? ', ' + h(l.networkName) : ''}">Изменить</button></td></tr>`;
  const total = (t: ChainLimitTotal) => {
    const units = t.safeUnits !== null && BigInt(t.safeUnits) < BigInt(t.units) ? t.safeUnits : t.units;
    const how = t.delaySeconds === null ? 'Меняется в файле настроек платёжного сервиса.'
      : `Чтобы поднять, подпиши новый лимит в Safe с телефона: он включится через ${delayText(t.delaySeconds)}. Затем впиши его в файл настроек платёжного сервиса.`;
    return `<tr><td><strong>Все игроки вместе за 24 часа</strong><small>${h(t.networkName)}. ${h(how)}</small></td>
      <td class="number"><strong>${money(units)} USD</strong>${t.delaySeconds !== null ? `<small>${t.safeUnits === null ? 'Лимит Safe ещё не прочитан' : `В Safe ${money(t.safeUnits)}, в настройках ${money(t.units)}`}</small>` : ''}</td></tr>`;
  };
  return `<section class="panel limits-now"><div class="section-head"><div><span class="eyebrow">МЕНЯЕШЬ ЗДЕСЬ, ДЕЙСТВУЕТ СРАЗУ</span><h2>Лимиты кассы</h2></div></div>
      <p class="panel-copy">Впиши новое число, подтверди кодом из письма, и касса сразу работает по нему.${status.telegram ? ' О каждом изменении придёт сообщение в Telegram.' : ''}</p>
      <div class="table-scroll"><table><thead><tr><th>Лимит</th><th class="number">Сейчас</th><th>Изменён, МСК</th><th></th></tr></thead><tbody>${limits.values.map(row).join('')}</tbody></table></div></section>
    ${limits.totals.length ? `<section class="panel limits-total"><div class="section-head"><div><span class="eyebrow">МЕНЯЕТСЯ НЕ ЗДЕСЬ</span><h2>Общий предел</h2></div></div>
      <p class="panel-copy">Кнопки здесь нет нарочно. Если кто-то войдёт в твою почту, за сутки всё равно не уйдёт больше этой суммы.</p>
      <div class="table-scroll"><table><thead><tr><th>Предел</th><th class="number">Сейчас</th></tr></thead><tbody>${limits.totals.map(total).join('')}</tbody></table></div></section>` : ''}
    ${history(limits)}`;

  function history(l: NonNullable<ChainGatewayStatus['limits']>) {
    return `<section class="panel limits-history"><div class="section-head"><div><span class="eyebrow">ЖУРНАЛ</span><h2>Кто и что менял</h2></div></div>
      ${l.changeTotal > l.changes.length ? `<p class="panel-copy">Последние ${l.changes.length} из ${l.changeTotal}. Остальные есть во вкладке «Действия».</p>` : ''}
      <div class="table-scroll"><table><thead><tr><th>Дата, МСК</th><th>Лимит</th><th class="number">Было</th><th class="number">Стало</th><th>Кто</th><th>Комментарий</th></tr></thead><tbody>
      ${l.changes.length ? l.changes.map(c => `<tr><td class="date-cell">${h(date(c.at))}</td><td>${h(CHAIN_LIMIT_TITLE[c.name] ?? c.name)}<small>${h(c.networkName || 'Все сети')}</small></td>
        <td class="number">${money(c.beforeUnits)}</td><td class="number"><strong>${money(c.units)}</strong></td><td>${h(c.actorName ?? c.actorId)}</td><td class="reason">${h(c.reason) || '<span class="muted">Без комментария</span>'}</td></tr>`).join('')
        : '<tr><td colspan="6" class="table-empty">Изменений пока не было, действуют начальные числа.</td></tr>'}
      </tbody></table></div></section>`;
  }
}
