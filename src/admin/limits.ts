import { inNetworkWords } from '../shared/chainTron';
import type { ChainGatewayStatus } from '../shared/chainGatewayAdmin';
import { CHAIN_LIMIT_NAMES, CHAIN_LIMIT_TITLE, chainLimitAmount, type ChainLimitName, type ChainLimitTotal, type ChainLimitValue } from '../shared/chainLimits';
import { date, fold, h, money } from './format';

/** Hours or minutes of a delay in plain words: «24 часа», «90 минут». */
export function delayText(seconds: number) {
  const word = (n: number, one: string, few: string, many: string) =>
    `${n} ${n % 100 > 10 && n % 100 < 20 ? many : n % 10 === 1 ? one : n % 10 > 1 && n % 10 < 5 ? few : many}`;
  return seconds % 3600 === 0 ? word(seconds / 3600, 'час', 'часа', 'часов') : word(Math.ceil(seconds / 60), 'минуту', 'минуты', 'минут');
}
/** What a limit means, in one line; the dialog that changes it says the rest. */
const HINT: Record<ChainLimitName, string> = { 'deposit-min': 'Меньшие суммы копятся', 'payout-min': 'За одну заявку', 'player-day': 'Сколько выводит один игрок',
  'casino-share': 'Часть денег сети на всех вместе, сумма считается сама' };

/**
 * «Лимиты»: networks are the columns, a press on a number changes it through the dialog of main.ts ([data-limit], [data-limit-network]).
 * What all players withdraw together is a share of the money of the network; its ceiling changes only in the Safe, so it is no button.
 */
export function limitsView(status: ChainGatewayStatus): string {
  const limits = status.limits;
  const amount = (name: ChainLimitName, units: string) => name === 'casino-share' ? chainLimitAmount(name, units, u => money(u)) : money(units);
  if (!limits || !limits.values.length) return `<section class="panel"><div class="table-empty">${limits ? 'Собственный шлюз выключен, лимитов пока нет.'
    : 'Платёжный сервис ещё не передаёт лимиты: обнови его.'}</div></section>${limits ? history(limits) : ''}`;

  const names = CHAIN_LIMIT_NAMES.filter(name => limits.values.some(l => l.name === name));
  const day = (id: string) => status.payouts?.networks.find(n => n.id === id)?.limits?.casinoDayUnits;
  const networks = [...new Map([...limits.values.filter(l => l.network).map(l => [l.network, l.networkName] as const), ...limits.totals.map(t => [t.network, t.networkName] as const)])];
  const note = (l: ChainLimitValue) => [
    l.safe !== null ? `Safe пропускает ${l.name === 'payout-min' ? 'от' : 'до'} ${amount(l.name, l.safe)}` : '',
    l.name === 'casino-share' ? day(l.network) ? `Сейчас это ${money(day(l.network)!)} USD` : 'Сумма появится, когда касса прочитает кошелёк' : '',
    l.graceUnits !== null ? `От ${money(l.graceUnits)} до ${date(l.graceUntil)}` : '',
  ].filter(Boolean).map(text => `<small>${h(inNetworkWords(l.network, text))}</small>`).join('');
  const cell = (l: ChainLimitValue, columns = 1) => `<td class="number"${columns > 1 ? ` colspan="${columns}"` : ''} data-label="${h(l.networkName || 'Все сети')}"><button class="limit-value" data-limit="${h(l.name)}" data-limit-network="${h(l.network)}"
    aria-label="Изменить: ${h(CHAIN_LIMIT_TITLE[l.name] ?? l.name)}${l.networkName ? ', ' + h(l.networkName) : ''}">${amount(l.name, l.units)}</button>${note(l)}</td>`;
  const row = (name: ChainLimitName) => {
    const values = limits.values.filter(l => l.name === name), common = values.find(l => !l.network);
    return `<tr><td><strong>${h(CHAIN_LIMIT_TITLE[name] ?? name)}</strong><small>${h(HINT[name] ?? '')}${common ? ', для всех сетей' : ''}</small></td>${common ? cell(common, Math.max(1, networks.length))
      : networks.map(([id]) => { const l = values.find(v => v.network === id); return l ? cell(l) : '<td class="number muted">нет</td>'; }).join('')}</tr>`;
  };
  const total = (t: ChainLimitTotal) => {
    const units = t.safeUnits !== null && BigInt(t.safeUnits) < BigInt(t.units) ? t.safeUnits : t.units;
    const differs = t.safeUnits !== null && t.safeUnits !== t.units;
    return `<td class="number" data-label="${h(t.networkName)}"><span class="limit-fixed">${money(units)}</span>${t.delaySeconds !== null && t.safeUnits === null ? `<small>${inNetworkWords(t.network, 'Лимит Safe ещё не прочитан')}</small>`
      : differs ? `<small>${inNetworkWords(t.network, `В Safe ${money(t.safeUnits)}, в настройках ${money(t.units)}`)}</small>` : ''}</td>`;
  };
  const how = [...new Set(limits.totals.map(t => inNetworkWords(t.network, t.delaySeconds === null ? `${t.networkName}: меняется в файле настроек платёжного сервиса.`
    : `${t.networkName}: подпиши новый лимит в Safe с телефона, он включится через ${delayText(t.delaySeconds)}. Затем впиши его в файл настроек платёжного сервиса.`)))];
  return `<section class="panel limits-now"><div class="table-scroll"><table class="cards"><thead><tr><th>Лимит</th>${networks.map(([, name]) => `<th class="number">${h(name)}</th>`).join('')}</tr></thead><tbody>${names.map(row).join('')}
      ${limits.totals.length ? `<tr class="limits-total"><td><strong>Потолок для всех игроков</strong><small>За 24 часа, меняется только подписью с телефона</small></td>${networks.map(([id]) => { const t = limits.totals.find(t => t.network === id); return t ? total(t) : '<td class="number muted">нет</td>'; }).join('')}</tr>` : ''}
      </tbody></table></div><p class="panel-note">Нажми на число, чтобы изменить. Действует сразу.</p>
      ${how.length ? `<details class="limits-how"><summary>Как поднять потолок</summary><p>Здесь его нет нарочно: если кто-то войдёт в твою почту, за сутки всё равно не уйдёт больше этой суммы.</p>${how.map(t => `<p>${h(t)}</p>`).join('')}</details>` : ''}</section>
    ${history(limits)}`;

  function history(l: NonNullable<ChainGatewayStatus['limits']>) {
    if (!l.changes.length) return '';
    return fold('limits-history', 'История изменений', l.changeTotal, `${l.changeTotal > l.changes.length ? `<p class="panel-copy">Последние ${l.changes.length} из ${l.changeTotal}. Остальные в журнале действий.</p>` : ''}
      <div class="table-scroll"><table class="cards"><thead><tr><th>Лимит</th><th class="number">Было</th><th class="number">Стало</th><th>Кто</th><th>Комментарий</th></tr></thead><tbody>
      ${l.changes.map(c => `<tr><td><strong>${h(CHAIN_LIMIT_TITLE[c.name] ?? c.name)}</strong><small>${h(c.networkName || 'Все сети')}, ${h(date(c.at))}</small></td>
        <td class="number" data-label="Было">${amount(c.name, c.beforeUnits)}</td><td class="number" data-label="Стало"><strong>${amount(c.name, c.units)}</strong></td><td data-label="Кто">${h(c.actorName ?? c.actorId)}</td><td class="reason" data-label="Комментарий">${h(c.reason) || '<span class="muted">нет</span>'}</td></tr>`).join('')}
      </tbody></table></div>`);
  }
}
