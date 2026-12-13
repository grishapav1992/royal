// The owner's view of the own crypto gateway: types of the payment service report and the Russian texts of the cabinet.
// The payment service builds the report (server/chain-gateway/deposits.ts); the texts are chosen by codes here,
// so a saved alert keeps its meaning when the wording changes.

export type ChainUsageKind = 'chain' | 'head' | 'search' | 'safety' | 'retry' | 'receipt';
export type ChainHaltKind = 'chain-id' | 'log-range' | 'receipt-mismatch' | 'unknown';
export type ChainAlertCode = 'halt' | 'resume' | 'address' | 'budget-80' | 'budget-100' | 'poll' | 'search' | 'safety'
  | 'skipped-retry' | 'set-aside' | 'set-aside-stuck' | 'confirm' | 'confirm-slow' | 'review' | 'dropped';
export type ChainAlertLevel = 'critical' | 'warning' | 'info';
export type ChainProviderRole = 'primary' | 'secondary';
export type ChainProviderUsage = { budget: number; requests: number; failed: number; byKind: Record<ChainUsageKind, number> };
export type ChainNetworkStatus = { id: string; name: string;
  halt: { seq: number; kind: ChainHaltKind; reason: string; at: number | null } | null;
  limited: boolean; usage: { primary: ChainProviderUsage; secondary: ChainProviderUsage };
  searches: { active: number; due: number }; pending: { count: number; stuck: number; oldestAt: number | null };
  skipped: { open: number; stuck: number; oldestAt: number | null }; review: { count: number; units: string; recent: number };
  safety: { running: boolean; startedAt: number | null; nextAt: number | null } };
export type ChainReviewRow = { id: string; network: string; playerId: string; token: string; units: string; txHash: string; createdAt: number;
  playerName?: string; playerEmail?: string };
export type ChainAlertRow = { id: number; day: string; network: string; key: string; code: ChainAlertCode;
  params: Record<string, string | number>; firstAt: number; lastAt: number; repeats: number };
export type ChainGatewayStatus = { enabled: boolean; generatedAt: number;
  /** UTC day the request counters belong to. */
  day: string;
  /** Next 00:00 UTC, when the counters start from zero. */
  resetAt: number;
  networks: ChainNetworkStatus[]; reviews: ChainReviewRow[]; reviewTotal: number; alerts: ChainAlertRow[]; unsavedAlerts: number };

const DAY_MS = 24 * 3600_000;
export const chainUtcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const chainResetAt = (ms: number) => (Math.floor(ms / DAY_MS) + 1) * DAY_MS;

/** The report when the payment service has no gateway store. */
export function chainStatusDisabled(now: number): ChainGatewayStatus {
  return { enabled: false, generatedAt: now, day: chainUtcDay(now), resetAt: chainResetAt(now), networks: [], reviews: [], reviewTotal: 0, alerts: [], unsavedAlerts: 0 };
}

export const CHAIN_ALERT_LEVEL: Record<ChainAlertCode, ChainAlertLevel> = {
  halt: 'critical', address: 'critical', 'set-aside-stuck': 'critical', review: 'critical', dropped: 'critical',
  'budget-80': 'warning', 'budget-100': 'warning', poll: 'warning', search: 'warning', safety: 'warning', 'skipped-retry': 'warning',
  'set-aside': 'warning', confirm: 'warning', 'confirm-slow': 'warning',
  resume: 'info',
};

export const CHAIN_USAGE_LABELS: Record<ChainUsageKind, string> = {
  search: 'поиск по нажатию', safety: 'страховка', retry: 'отложенные блоки', receipt: 'подтверждения', head: 'высота блока', chain: 'проверка сети',
};

/** The provider in the genitive case, as the alert texts use it. */
export const CHAIN_ROLE_TEXT: Record<ChainProviderRole, string> = { primary: 'основного провайдера', secondary: 'второго провайдера' };

export const CHAIN_HALT_TEXT: Record<ChainHaltKind, { title: string; advice: string }> = {
  'chain-id': { title: 'Провайдер отвечает данными другой сети.',
    advice: 'Проверь адреса провайдеров в настройках сети. Пока адрес неверный, после возобновления сеть остановится снова.' },
  'log-range': { title: 'Провайдер вернул перевод вне окончательных блоков.',
    advice: 'Замени провайдера или дождись исправления у него, затем возобнови сеть.' },
  'receipt-mismatch': { title: 'Провайдеры по-разному описывают один перевод.',
    advice: 'Сверь перевод в обозревателе блоков. Если ошибается провайдер, замени его. Пока спорный перевод в очереди, после возобновления сеть остановится снова.' },
  unknown: { title: 'Сеть остановлена.', advice: 'Причина в подробностях. Разберись в ней, затем возобнови сеть.' },
};

const REVIEW_CAUSE: Record<string, string> = {
  ledger: 'Журнал отказал в зачислении.', currency: 'Монета не в долларах.', amount: 'Сумма больше предела журнала.',
};

const count = (value: unknown) => String(value ?? 0).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');

/** «0x12ab…cdef, запись 3» from the transfer key network:transaction:log. */
export function shortDeposit(key: unknown) {
  const [, tx = '', log = ''] = String(key ?? '').split(':');
  const hash = tx.length > 12 ? tx.slice(0, 6) + '…' + tx.slice(-4) : tx;
  return log ? `${hash}, запись ${log}` : hash;
}

/** Title and advice of one saved alert, in Russian, from its code and parameters. */
export function chainAlertText(alert: ChainAlertRow, networkName: string, money: (units: string) => string): { title: string; advice: string } {
  const p = alert.params ?? {}, name = networkName || alert.network;
  const text = (key: string) => String(p[key] ?? '');
  const role = CHAIN_ROLE_TEXT[text('role') as ChainProviderRole] ?? 'провайдера';
  switch (alert.code) {
    case 'halt': {
      const halt = CHAIN_HALT_TEXT[text('kind') as ChainHaltKind] ?? CHAIN_HALT_TEXT.unknown;
      return { title: `Сеть ${name} остановлена. ${halt.title}`,
        advice: `${halt.advice} Пополнения в этой сети не ищутся и не зачисляются до возобновления.` };
    }
    case 'resume': return { title: `Сеть ${name} возобновлена владельцем.`, advice: `Что проверено: ${text('reason')}` };
    case 'address': return { title: `Сеть ${name}: адреса пополнения скрыты от игроков.`,
      advice: 'Фабрика адресов в настройках сети больше не выводит записанные адреса. Верни прежнюю фабрику или перенеси адреса.' };
    case 'budget-80': return { title: `Сеть ${name}: израсходовано 80% суточного предела запросов ${role}, ${count(p.used)} из ${count(p.budget)}.`,
      advice: 'Поиск пока идёт как обычно. При 100% он замедлится до 03:00 по Москве.' };
    case 'budget-100': return { title: `Сеть ${name}: суточный предел запросов ${role} исчерпан, ${count(p.used)} из ${count(p.budget)}.`,
      advice: 'До 03:00 по Москве поиск по нажатию идёт раз в 15 минут. Подтверждения, страховка и зачисления идут как обычно. '
        + 'Если так каждый день, подними предел в настройках или тариф провайдера.' };
    case 'poll': return { title: `Сеть ${name}: шаг проверки не выполнен.`,
      advice: 'Шаг повторяется сам, после сбоя провайдера через минуту. Если сообщение повторяется больше часа, проверь провайдеров.' };
    case 'search': return { title: `Сеть ${name}: поиск по нажатию не выполнен.`,
      advice: 'Повтор через минуту. Если повторяется больше часа, проверь основного провайдера и его тариф.' };
    case 'safety': return { title: `Сеть ${name}: страховка не выполнена.`,
      advice: 'Повтор через минуту. Если повторяется больше часа, проверь второго провайдера и его тариф.' };
    case 'skipped-retry': return { title: `Сеть ${name}: отложенные блоки не перечитаны.`,
      advice: 'Повтор на следующих шагах. Если повторяется, проверь провайдеров.' };
    case 'set-aside': return { title: `Сеть ${name}: блок ${text('block')} для адреса ${text('address')} отложен.`,
      advice: 'У провайдера слишком много записей для одного запроса. Блок перечитывается через час, затем с растущей паузой до суток. Вмешательство пока не нужно.' };
    case 'set-aside-stuck': return {
      title: `Сеть ${name}: отложенный блок ${text('block')} для адреса ${text('address')} не читается после ${text('attempts')} попыток.`,
      advice: 'Переводы на этот адрес в этом блоке могут быть не найдены. Нужен другой провайдер или ручная проверка блока.' };
    case 'confirm': return { title: `Сеть ${name}: найденный перевод ${shortDeposit(p.deposit)} не обработан.`,
      advice: 'Повтор с растущей паузой. Если повторяется, нужен разбор журнала платёжного сервиса.' };
    case 'confirm-slow': return {
      title: `Сеть ${name}: перевод ${shortDeposit(p.deposit)} не подтверждён другим провайдером после ${text('attempts')} попыток.`,
      advice: 'Проверки продолжаются. Сверь перевод в обозревателе блоков: если он есть, провайдер отстаёт или теряет данные.' };
    case 'review': return { title: `Сеть ${name}: пополнение ${money(text('units') || '0')} ${text('token')} ждёт ручного разбора.`,
      advice: `${REVIEW_CAUSE[text('cause')] ?? ''} Проверь перевод и при необходимости начисли игроку корректировкой в его карточке.`.trim() };
    case 'dropped': return { title: `Часть уведомлений шлюза не сохранена: ${count(alert.repeats)}.`,
      advice: 'База платёжного сервиса не принимала записи. Подробности в журнале платёжного сервиса.' };
    default: return { title: `Сеть ${name}: событие шлюза.`, advice: 'Подробности в журнале платёжного сервиса.' };
  }
}

/**
 * What needs the owner now, from the current state: an item disappears once its cause is gone.
 * Critical items come first.
 */
export function chainAttention(status: ChainGatewayStatus, now: number): { level: 'critical' | 'warning'; network: string; text: string }[] {
  const items: { level: 'critical' | 'warning'; network: string; text: string }[] = [];
  for (const n of status.networks) {
    const add = (level: 'critical' | 'warning', text: string) => items.push({ level, network: n.id, text });
    if (n.halt) add('critical', `Сеть ${n.name} остановлена, пополнения в ней не зачисляются.`);
    if (n.skipped.stuck > 0) add('critical', `Сеть ${n.name}: отложенные блоки не читаются (${n.skipped.stuck}).`);
    if (n.review.recent > 0) add('critical', `Сеть ${n.name}: пополнения на ручном разборе за 7 дней: ${n.review.recent}.`);
    if (status.alerts.some(a => a.network === n.id && a.code === 'address' && now - a.lastAt < DAY_MS)) add('critical', `Сеть ${n.name}: адреса пополнения скрыты от игроков.`);
    if (n.limited) add('warning', `Сеть ${n.name}: поиск переводов замедлен до 03:00 по Москве.`);
    if (n.pending.stuck > 0) add('warning', `Сеть ${n.name}: переводы долго не подтверждаются (${n.pending.stuck}).`);
  }
  return [...items.filter(i => i.level === 'critical'), ...items.filter(i => i.level === 'warning')];
}
