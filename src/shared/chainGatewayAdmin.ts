// The owner's view of the own crypto gateway: types of the payment service report and the Russian texts of the cabinet.
// The payment service builds the report (server/chain-gateway/deposits.ts); the texts are chosen by codes here,
// so a saved alert keeps its meaning when the wording changes.

export type ChainUsageKind = 'chain' | 'head' | 'search' | 'safety' | 'retry' | 'receipt' | 'sweep';
export type ChainHaltKind = 'chain-id' | 'log-range' | 'receipt-mismatch' | 'unknown';
export type ChainAlertCode = 'halt' | 'resume' | 'address' | 'budget-80' | 'budget-100' | 'poll' | 'search' | 'safety'
  | 'skipped-retry' | 'set-aside' | 'set-aside-stuck' | 'confirm' | 'confirm-slow' | 'review' | 'dropped'
  | 'sweep-factory' | 'sweep-frozen' | 'sweep-unfrozen' | 'sweep-token' | 'sweep-gas-empty' | 'sweep-gas-low' | 'sweep-key' | 'sweep-rejected'
  | 'sweep-signer' | 'sweep-fee' | 'sweep-stuck' | 'sweep-reverted' | 'sweep-receipt' | 'sweep-estimate' | 'sweep-short' | 'sweep-unmatched' | 'sweep-step'
  | 'sweep-refused' | 'sweep-blocked' | 'sweep-emptied' | 'sweep-reconcile';
export type ChainAlertLevel = 'critical' | 'warning' | 'info';
export type ChainProviderRole = 'primary' | 'secondary';
export type ChainProviderUsage = { budget: number; requests: number; failed: number; byKind: Record<ChainUsageKind, number> };
export type ChainNetworkStatus = { id: string; name: string;
  halt: { seq: number; kind: ChainHaltKind; reason: string; at: number | null } | null;
  limited: boolean; usage: { primary: ChainProviderUsage; secondary: ChainProviderUsage };
  searches: { active: number; due: number }; pending: { count: number; stuck: number; oldestAt: number | null };
  skipped: { open: number; stuck: number; oldestAt: number | null }; review: { count: number; units: string; recent: number };
  safety: { running: boolean; startedAt: number | null; nextAt: number | null };
  /** Sweeping to the casino wallet; added by the sweeper (server/chain-gateway/sweeps.ts), absent without a sweep block. */
  sweep?: ChainSweepNetworkStatus };
/**
 * Why no new sweep starts: off and signer from the settings and the process, reverted and rejected from the database, the rest from memory.
 * retry: a step of the sweeper failed or could not finish and is repeated every minute.
 */
export type ChainSweepWaitReason = 'amount' | 'fee' | 'gas' | 'budget' | 'factory' | 'estimate' | 'reverted' | 'rejected' | 'signer' | 'off' | 'retry';
/**
 * Amounts in ledger units and wei are decimal strings.
 * gas.balanceWei is null when the saved reading belongs to another gas payer or there is none yet; gas.reserveWei is what the sweeper
 * requires on the gas payer before it signs one sweep (gas limit at the highest price plus the L1 fee), from its last decision or else
 * from the newest signed attempt; perSweepWei is the average fee of the last 5 final sweeps.
 * foreign.recent: sweeps released in the last 7 days because another transaction of the gas payer took their number (alert sweep-key).
 * key.recent: rows of the sweep-key alert saved in the last 7 days, whatever their place in the report's alert list.
 * frozen.emptied: addresses of configured tokens the issuer took money from in the last 7 days (alert sweep-emptied), also those whose freeze
 * was lifted since, whatever their place in the frozen list.
 * key and frozen.emptied are absent in the report of an older payment service: the cabinet then counts the lists it has.
 */
export type ChainSweepNetworkStatus = {
  enabled: boolean; payer: string; treasury: string; symbol: string; batchUnits: string; maxWaitHours: number; maxFeeGwei: string;
  wait: { reason: ChainSweepWaitReason; since: number | null; until: number | null } | null;
  tokenWaits: { token: string; until: number }[];
  gas: { balanceWei: string | null; checkedAt: number | null; lowWei: string; perSweepWei: string | null; reserveWei: string | null };
  waiting: { token: string; units: string; addresses: number; oldestAt: number | null }[];
  open: { id: number; token: string; nonce: number; addresses: number; expectedUnits: string; attempts: number; txHash: string;
    createdAt: number; acceptedAt: number | null; minedBlock: number | null } | null;
  frozen: { count: number; recent: number; emptied?: number };
  foreign: { recent: number };
  key?: { recent: number };
  week: { sweeps: number; units: string; feeWei: string } };
export type ChainSweepRow = { id: number; network: string; token: string; addresses: number; expectedUnits: string; sweptUnits: string | null;
  feeWei: string | null; state: 'open' | 'final' | 'reverted' | 'released'; endReason: 'rejected' | 'foreign' | null; txHash: string | null;
  createdAt: number; endedAt: number | null };
/** emptiedAt: when the address was found holding less than the deposits recorded after its last sweep: the issuer took the rest (alert sweep-emptied). */
export type ChainFrozenRow = { network: string; token: string; address: string; playerId: string; units: string; since: number; checkedAt: number; emptiedAt?: number;
  playerName?: string; playerEmail?: string };
export type ChainReviewRow = { id: string; network: string; playerId: string; token: string; units: string; txHash: string; createdAt: number;
  playerName?: string; playerEmail?: string };
export type ChainAlertRow = { id: number; day: string; network: string; key: string; code: ChainAlertCode;
  params: Record<string, string | number>; firstAt: number; lastAt: number; repeats: number };
export type ChainGatewayStatus = { enabled: boolean; generatedAt: number;
  /** UTC day the request counters belong to. */
  day: string;
  /** Next 00:00 UTC, when the counters start from zero. */
  resetAt: number;
  networks: ChainNetworkStatus[]; reviews: ChainReviewRow[]; reviewTotal: number; alerts: ChainAlertRow[]; unsavedAlerts: number;
  /** Latest sweeps and addresses the issuer froze; added by the sweeper. */
  sweeps?: ChainSweepRow[]; frozen?: ChainFrozenRow[] };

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
  'sweep-factory': 'critical', 'sweep-frozen': 'critical', 'sweep-token': 'critical', 'sweep-gas-empty': 'critical', 'sweep-key': 'critical',
  'sweep-rejected': 'critical', 'sweep-signer': 'critical', 'sweep-refused': 'critical', 'sweep-emptied': 'critical',
  'sweep-gas-low': 'warning', 'sweep-blocked': 'warning', 'sweep-fee': 'warning', 'sweep-stuck': 'warning', 'sweep-reverted': 'warning', 'sweep-receipt': 'warning',
  'sweep-estimate': 'warning', 'sweep-short': 'warning', 'sweep-unmatched': 'warning', 'sweep-step': 'warning', 'sweep-reconcile': 'warning',
  'sweep-unfrozen': 'info',
};

export const CHAIN_USAGE_LABELS: Record<ChainUsageKind, string> = {
  search: 'поиск по нажатию', safety: 'страховка', retry: 'отложенные блоки', receipt: 'подтверждения', head: 'высота блока', chain: 'проверка сети',
  sweep: 'сбор',
};

/** The same thresholds as the sweeper's alerts (FEE_ALERT_MS and STUCK_ALERT_MS in server/chain-gateway/sweeps.ts). */
export const CHAIN_SWEEP_FEE_ALERT_MS = 6 * 3600_000, CHAIN_SWEEP_STUCK_MS = 3600_000;
/** A retry wait this long is a failing step, not a passing provider hiccup: the cabinet lists it under attention. */
export const CHAIN_SWEEP_RETRY_ALERT_MS = 30 * 60_000;
/** Freezes, emptied addresses and foreign transactions of the gas payer stay under attention this long; older ones only in the lists. */
const RECENT_MS = 7 * 24 * 3600_000;

/** Why no new sweep starts, in the cabinet card; the wording follows the advice of the matching alerts. */
export const CHAIN_SWEEP_WAIT_TEXT: Record<ChainSweepWaitReason, string> = {
  amount: 'Сбор начнётся, когда наберётся сумма или перевод пролежит срок из настроек. Адрес, деньги на котором не окупают свою долю комиссии (maxFeeShareBps), '
    + 'ждёт без срока и в сумму не входит: он уйдёт в сбор, когда газ подешевеет или на него придёт больше денег.',
  fee: 'Комиссия сети выше предела из настроек. Сбор начнётся сам, когда она снизится.',
  gas: 'На адресе оплаты комиссий не хватает монеты сети. Пополни адрес, сбор продолжится сам.',
  budget: 'Израсходовано 90% суточного предела запросов. Новый сбор начнётся после 03:00 по Москве, начатый идёт дальше.',
  factory: 'Проверка фабрики и провайдеров не пройдена. Сверь настройки сети. Проверка раз в час.',
  estimate: 'Сбор требует подозрительно много газа. Проверка через час.',
  reverted: 'Последняя транзакция откатилась. Повтор через 6 часов.',
  rejected: 'Провайдеры отвергли транзакцию. Повтор через 6 часов.',
  signer: 'Подпись не прошла самопроверку. Нужен разбор и перезапуск платёжного сервиса.',
  off: 'Новые сборы выключены в настройках сети. Начатый сбор доводится до конца.',
  retry: 'Шаг сбора не выполнен, повтор через минуту. Если так больше 30 минут, проверь провайдеров сети.',
};
/** A wait reason of a newer payment service that this cabinet does not know yet. */
export const CHAIN_SWEEP_WAIT_FALLBACK = 'Новый сбор пока не начинается. Причина в уведомлениях шлюза ниже.';

/** Why the price of an open sweep cannot be raised (alert sweep-blocked): the cause in the title, then what to do. */
const SWEEP_BLOCKED_CAUSE: Record<string, readonly [string, string]> = {
  signer: ['ключ оплаты комиссий не загружен', 'Чтобы цена повышалась, укажи файл ключа (CHAIN_GATEWAY_GAS_KEY_FILE) и перезапусти платёжный сервис.'],
  payer: ['транзакцию подписал прежний адрес оплаты комиссий', 'Чтобы цена повышалась, верни прежние gasPayer и ключ до конца этого сбора.'],
  settings: ['настройки сети изменились после подписи (фабрика, номер сети, вид транзакции или монета)',
    'Чтобы цена повышалась, верни прежние значения до конца этого сбора.'],
  build: ['замену не удалось собрать', 'Нужен разбор журнала платёжного сервиса.'],
  removed: ['в настройках сети нет блока сбора (sweep)', 'Начатый сбор всё равно доводится до конца. Чтобы цена могла повышаться, верни блок sweep, можно с enabled: false.'],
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

/**
 * A native-coin amount (ETH, POL, BNB) from wei, written like the dollar amounts of the cabinet: a decimal comma and the whole part
 * grouped by non-breaking spaces. From 0.001 at most six decimals, below it three significant digits, so a real fee of a fraction
 * of a gwei never reads as 0; only 0 wei is '0'. Rounded half up; up for an amount the owner must have at least (a need, a threshold),
 * down for a balance said to be below such an amount: the balance then always prints lower than the amount, never equal.
 */
export function chainNativeAmount(wei: unknown, round: 'half' | 'up' | 'down' = 'half'): string {
  const text = String(wei ?? '');
  if (!/^[0-9]{1,78}$/.test(text)) return '0';
  const value = BigInt(text);
  if (value === 0n) return '0';
  const scale = value >= 10n ** 15n ? 12 : Math.max(0, text.replace(/^0+/, '').length - 3), unit = 10n ** BigInt(scale);
  const shown = round === 'up' ? (value + unit - 1n) / unit : round === 'down' ? value / unit : (value + unit / 2n) / unit;
  const decimals = 18 - scale, base = 10n ** BigInt(decimals);
  const fraction = (shown % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return count(shown / base) + (fraction ? ',' + fraction : '');
}

/**
 * When a new sweep starts, for the card of a network with sweeping on and no sweep open (decide and select in
 * server/chain-gateway/sweeps.ts): a token waits for its amount or for the age of its oldest transfer, and only addresses whose amount
 * pays its own share of the fee together with a part of the transaction's own cost go; smaller amounts have no deadline. The date only
 * while it is ahead.
 */
export function chainSweepRule(sweep: ChainSweepNetworkStatus, now: number, money: (units: string) => string, date: (ms: number) => string): string {
  const oldest = Math.min(...sweep.waiting.map(t => t.oldestAt ?? Infinity)), due = oldest + sweep.maxWaitHours * 3600_000;
  return `Сбор начнётся при ${money(sweep.batchUnits)} USD по одной монете или через ${count(sweep.maxWaitHours)} ч после перевода`
    + (Number.isFinite(due) && due > now ? ` (для самого старого перевода это ${date(due)})` : '')
    + '. Сумма и срок считаются только по адресам, которые окупают свою долю комиссии вместе с частью платы за саму транзакцию.';
}

const SWEEP_FACTORY_CAUSE: Record<string, string> = {
  'chain-id': 'провайдер отвечает данными другой сети',
  factory: 'по адресу фабрики нет нашего контракта или в нём другой кошелёк казино',
  forwarder: 'логика адресов игроков у фабрики не совпадает с проверенной',
};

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
    case 'sweep-factory': return {
      title: `Сеть ${name}: сбор в кошелёк казино не запускается, ${SWEEP_FACTORY_CAUSE[text('cause')] ?? 'проверка фабрики не пройдена'}.`,
      advice: 'Сверь адрес фабрики, кошелёк казино (treasury) и адреса провайдеров в настройках сети. Проверка повторяется раз в час. '
        + 'Пополнения ищутся и зачисляются как обычно.' };
    case 'sweep-frozen': return {
      title: `Сеть ${name}: с адреса ${text('address')} нельзя собрать ${money(text('units') || '0')} ${text('token')}, эмитент монеты заморозил адрес.`,
      advice: 'Остальные адреса собираются без него. Адрес проверяется раз в сутки и вернётся в сбор сам, когда заморозку снимут. '
        + 'Зачисления игроку не меняются. Проверь игрока: эмитент замораживает адреса из-за подозрительных денег.' };
    case 'sweep-unfrozen': return { title: `Сеть ${name}: адрес ${text('address')} снова собирается (${text('token')}).`,
      advice: 'Заморозка снята, деньги уйдут со следующим сбором.' };
    case 'sweep-emptied': return {
      title: `Сеть ${name}: эмитент монеты списал ${money(text('units') || '0')} ${text('token')} с замороженного адреса ${text('address')}.`,
      advice: 'На адресе меньше денег, чем записано на нём пополнений. Списанные деньги не придут в кошелёк казино и собранными не считаются. '
        + 'Адрес проверяется раз в сутки и вернётся в сбор, когда заморозку снимут и на нём будут деньги; если списание вырастет, придёт новое уведомление. '
        + 'Зачисления игроку не меняются. Проверь игрока: эмитент изымает деньги, которые считает подозрительными. Сверь адрес в обозревателе блоков.' };
    case 'sweep-token': return { title: `Сеть ${name}: ${text('token')} не переводится в кошелёк казино ни с одного адреса.`,
      advice: 'Возможно, эмитент приостановил монету или заморозил кошелёк казино, или контракт монеты в настройках неверный. '
        + 'Проверка раз в час, адреса игроков не исключаются.' };
    case 'sweep-gas-empty': {
      // The need is rounded up and the balance down, so a balance below the need never prints as the same figure. A provider may refuse
      // for funds although the last reading covered the sweep: that reading is not shown as if it were short.
      const needed = weiValue(p.needed), balance = weiValue(p.balance), symbol = text('symbol');
      const held = needed !== null && balance !== null && balance >= needed
        ? 'провайдер отказал в отправке из-за нехватки денег, хотя при последней проверке их хватало'
        : `на адресе ${chainNativeAmount(p.balance, 'down')} ${symbol}`;
      return { title: `Сеть ${name}: на адресе оплаты комиссий не хватает ${symbol} на сбор.`,
        advice: `Нужно не меньше ${chainNativeAmount(p.needed, 'up')} ${symbol}, ${held}. `
          + 'Пополни адрес оплаты комиссий из карточки сети, сбор продолжится сам. Деньги игроков остаются на их адресах.' };
    }
    // Raised when the balance itself is below the threshold, as the card and the attention list compare it.
    case 'sweep-gas-low': return {
      title: `Сеть ${name}: на адресе оплаты комиссий ${chainNativeAmount(p.balance, 'down')} ${text('symbol')}, это ниже порога ${chainNativeAmount(p.low, 'up')} ${text('symbol')}.`,
      advice: 'Сбор пока идёт. Пополни адрес из карточки сети. Держи там только запас на комиссии: при утечке ключа теряется весь остаток на этом адресе.' };
    case 'sweep-key': return { title: `Сеть ${name}: ключ оплаты комиссий использован вне платёжного сервиса.`,
      advice: 'Если это не второй экземпляр платёжного сервиса и не восстановление базы из копии, ключ мог утечь: создай новый ключ и адрес оплаты '
        + 'и перенеси на него остаток. Деньги игроков этим ключом не перевести, сбор идёт только в кошелёк казино. Сбор продолжается.' };
    case 'sweep-rejected': return { title: `Сеть ${name}: оба провайдера отвергли транзакцию сбора ${text('sweep')}.`,
      advice: 'Деньги остались на адресах игроков. Сбор в сети повторится через 6 часов. Если отказ повторяется, нужен разбор журнала платёжного сервиса.' };
    case 'sweep-signer': return { title: 'Подпись транзакций сбора не прошла самопроверку.',
      advice: 'Сбор во всех сетях остановлен до перезапуска платёжного сервиса. Пополнения ищутся и зачисляются как обычно. Нужен разбор журнала платёжного сервиса.' };
    case 'sweep-fee': return { title: `Сеть ${name}: сбор ждёт больше 6 часов, комиссия сети выше предела.`,
      advice: `Сбор начнётся сам, когда цена газа опустится ниже ${text('cap')} Gwei или денег на адресах станет больше. Деньги остаются на адресах игроков. `
        + 'Если так часто, подними maxFeeGwei или maxFeeShareBps в настройках сети.' };
    // Taken by a provider, or the attempt being sent was last refused for its price: it waits for the market (unseenCause in
    // server/chain-gateway/sweeps.ts).
    case 'sweep-stuck': return { title: `Сеть ${name}: транзакция сбора ${text('sweep')} не попадает в блок больше часа.`,
      advice: 'Транзакция ждёт, когда цена газа в сети опустится до её цены, и отправляется повторно сама; пока её цена ниже рыночной, провайдеры могут и не принимать её. '
        + 'Цена повышается сама, но не выше maxFeeGwei и доли комиссии maxFeeShareBps от суммы сбора; если повышению мешает что-то другое, придёт отдельное уведомление. '
        + 'Деньги в безопасности на адресах игроков. Другие сборы в этой сети ждут эту транзакцию.' };
    // Never taken, and the attempt being sent is refused in other words, not answered, or refused for gas the saved balance covers; an
    // older attempt may have been refused for its price. It is released only after both providers refused it and neither holds an
    // attempt; a provider that does not answer, or cannot be asked about an attempt, keeps it open.
    case 'sweep-refused': return { title: `Сеть ${name}: провайдеры больше часа не принимают транзакцию сбора ${text('sweep')}.`,
      advice: 'Ни один провайдер сети не принял транзакцию: они отказывают или не отвечают. Отправляемую сейчас попытку отвергают не из-за низкой цены газа, повышать maxFeeGwei не нужно. '
        + 'Деньги остаются на адресах игроков, другие сборы в этой сети ждут. Проверь, отвечают ли провайдеры и не ограничивают ли они комиссию одной транзакции; '
        + 'при необходимости замени провайдера. Сбор освободится сам, только если оба провайдера откажут и ни один не держит его попыток; тогда он повторится через 6 часов. '
        + 'Пока провайдер не отвечает, сбор ждёт.' };
    case 'sweep-blocked': {
      const cause = SWEEP_BLOCKED_CAUSE[text('cause')] ?? SWEEP_BLOCKED_CAUSE.build;
      return { title: `Сеть ${name}: цену транзакции сбора ${text('sweep')} нельзя повысить, ${cause[0]}.`,
        advice: 'Транзакция отправляется повторно по прежней цене и уйдёт, когда цена газа опустится до неё. Деньги остаются на адресах игроков. ' + cause[1] };
    }
    case 'sweep-reverted': return { title: `Сеть ${name}: транзакция сбора ${text('sweep')} откатилась.`,
      advice: Number(p.outOfGas) === 1 ? 'Не хватило газа. Комиссия списана, деньги остались на адресах игроков. Сбор повторится через 6 часов.'
        : 'Комиссия списана, деньги остались на адресах игроков. Через 6 часов сбор повторится и исключит замороженные адреса.' };
    case 'sweep-receipt': return { title: `Сеть ${name}: провайдеры по-разному описывают транзакцию сбора ${text('sweep')}.`,
      advice: 'Сбор не считается завершённым, пока провайдеры не совпадут, проверка повторяется. Сверь транзакцию в обозревателе блоков; если ошибается провайдер, замени его.' };
    case 'sweep-estimate': return {
      title: `Сеть ${name}: сбор${p.token ? ' ' + text('token') : ''} требует подозрительно много газа: ${count(p.gas)} при пределе ${count(p.limit)}.`,
      advice: 'Транзакция не подписана, проверка через час. Если повторяется, нужен разбор: возможно, контракт монеты изменился.' };
    case 'sweep-short': return {
      title: `Сеть ${name}: сбор ${text('sweep')} перенёс ${money(text('swept') || '0')} ${text('token')} из ожидаемых ${money(text('expected') || '0')}.`,
      advice: 'Части денег на адресах уже не было. Их могли собрать раньше через открытую функцию сбора, тогда они в кошельке казино, '
        + 'или их списал эмитент монеты. Сверь адреса сбора в обозревателе блоков. Если повторяется, нужен разбор журнала платёжного сервиса.' };
    case 'sweep-unmatched': return {
      title: `Сеть ${name}: с адреса ${text('address')} собрано на ${money(text('units') || '0')} ${text('token')} больше найденных пополнений.`,
      advice: 'Страховка уже прочитала блок сбора, и в очереди подтверждения нет перевода этой монеты на этот адрес за время сбора, поэтому перевод, скорее всего, пропущен. '
        + 'Сверь адрес в обозревателе блоков с пополнениями игрока в его карточке. Начисляй корректировкой только перевод, которого нет ни среди пополнений игрока, '
        + 'ни среди ждущих подтверждения в карточке сети: перевод, найденный позже, шлюз зачислит сам, и игрок получит деньги дважды.' };
    case 'sweep-reconcile': {
      const address = text('address');
      const cause = text('cause') === 'pending' ? `Перевод на адрес ${address} ждёт подтверждения другим провайдером. `
        + 'Сверь его в обозревателе блоков и среди ждущих подтверждения в карточке сети. Адреса без таких препятствий уже сверены.'
        : text('cause') === 'set-aside' ? `Блок с переводами на адрес ${address} отложен и не перечитан. `
          + 'Нужен другой провайдер или ручная проверка блока. Адреса без таких препятствий уже сверены.'
          : 'Страховка ещё не прочитала блок сбора. Проверь второго провайдера и его тариф.';
      return { title: `Сеть ${name}: сверка сбора ${text('sweep')} отложена больше 7 дней.`,
        advice: `${cause} Сбор завершён, деньги в кошельке казино. Сверка повторяется раз в час.` };
    }
    // RETRY_MS for a failed step and a nonce the providers disagree on or the primary lags behind; only the frozen recheck doubles its
    // wait up to CHECK_WAIT_MS. The 30 minutes are those of the retry wait text and the attention item.
    case 'sweep-step': return { title: `Сеть ${name}: шаг сбора не выполнен.`,
      advice: 'Шаг повторяется сам через минуту; только перепроверка замороженных адресов после сбоев повторяется реже, до раза в час. '
        + 'Если сбой длится больше 30 минут, проверь провайдеров сети.' };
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
    const sweep = n.sweep;
    if (!sweep) continue;
    // Waiting for the amount, the budget or an estimate check, and sweeping switched off, are ordinary: a healthy gateway stays silent.
    const wait = sweep.wait?.reason, since = sweep.wait?.since ?? null, balance = weiValue(sweep.gas.balanceWei), low = weiValue(sweep.gas.lowWei);
    // A foreign transaction took the number of a sweep, or both providers counted more transactions of the gas payer: the key may have leaked.
    // The payment service counts both over 7 days; the report of an older one has only the newest alert rows to look at.
    const keyAlerts = sweep.key ? sweep.key.recent > 0 : status.alerts.some(a => a.network === n.id && a.code === 'sweep-key' && now - a.lastAt < RECENT_MS);
    if ((sweep.foreign?.recent ?? 0) > 0 || keyAlerts) {
      add('critical', `Сеть ${n.name}: ключ оплаты комиссий использован вне платёжного сервиса, проверь, не утёк ли он.`);
    }
    if (wait === 'gas') add('critical', `Сеть ${n.name}: сбор ждёт пополнения адреса оплаты комиссий.`);
    if (wait === 'factory') add('critical', `Сеть ${n.name}: сбор не запускается, фабрика или провайдеры не прошли проверку.`);
    if (wait === 'signer') add('critical', `Сеть ${n.name}: подпись сбора остановлена до перезапуска платёжного сервиса.`);
    if (wait === 'rejected') add('critical', `Сеть ${n.name}: провайдеры отвергли транзакцию сбора.`);
    if (sweep.tokenWaits.length) add('critical', `Сеть ${n.name}: монета не переводится в кошелёк казино (${sweep.tokenWaits.map(t => t.token).join(', ')}).`);
    // Older freezes stay in the list of addresses only, or the dot would never go out.
    if (sweep.frozen.recent > 0) add('critical', `Сеть ${n.name}: адреса, замороженные эмитентом за 7 дней: ${sweep.frozen.recent}.`);
    // Counted by the payment service; the report of an older one has only the newest frozen rows to look at.
    const emptied = sweep.frozen.emptied
      ?? (status.frozen ?? []).filter(f => f.network === n.id && f.emptiedAt !== undefined && now - f.emptiedAt < RECENT_MS).length;
    if (emptied > 0) add('critical', `Сеть ${n.name}: эмитент списал деньги с замороженных адресов за 7 дней: ${emptied}.`);
    // The gas payer matters only while sweeps start or one is open; a reading of another payer is not sent at all.
    if ((sweep.enabled || sweep.open) && balance !== null && low !== null && balance < low) add('warning', `Сеть ${n.name}: на адресе оплаты комиссий меньше порога.`);
    if (wait === 'fee' && since !== null && now - since >= CHAIN_SWEEP_FEE_ALERT_MS) {
      add('warning', `Сеть ${n.name}: сбор отложен из-за высокой комиссии больше 6 часов.`);
    }
    if (wait === 'retry' && since !== null && now - since >= CHAIN_SWEEP_RETRY_ALERT_MS) {
      add('warning', `Сеть ${n.name}: шаг сбора не выполняется больше 30 минут, проверь провайдеров сети.`);
    }
    if (sweep.open && sweep.open.minedBlock === null && now - sweep.open.createdAt >= CHAIN_SWEEP_STUCK_MS) {
      add('warning', `Сеть ${n.name}: транзакция сбора не попадает в блок больше часа.`);
    }
    if (wait === 'reverted') add('warning', `Сеть ${n.name}: транзакция сбора откатилась, повтор через 6 часов.`);
  }
  return [...items.filter(i => i.level === 'critical'), ...items.filter(i => i.level === 'warning')];
}

const weiValue = (value: unknown) => typeof value === 'string' && /^[0-9]{1,78}$/.test(value) ? BigInt(value) : null;
