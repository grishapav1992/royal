// Limits of the own gateway the owner changes in the cabinet (tab «Лимиты»): they hold at once, without a restart. The owner names what all
// players withdraw in 24 hours as a share of the money of the network; its ceiling, in dollars and as a share, is kept by the settings file
// and the payout module in the Safe, so a stolen cabinet cannot raise the worst loss of a day. Amounts are ledger units (six decimals of USD)
// as decimal strings, a share is written the same way in percent: 30000000 is 30 %.

/**
 * deposit-min: the smallest deposit credited at once, for every network together (its network is ''); payout-min: the smallest withdrawal of
 * a network; player-day: what one player withdraws from a network in 24 hours, in one withdrawal or several; casino-share: what all players
 * withdraw from a network in 24 hours, in percent of the money of the day (chainShareDay). Only a network whose wallet keeps limits has it.
 */
export type ChainLimitName = 'deposit-min' | 'payout-min' | 'player-day' | 'casino-share';
export const CHAIN_LIMIT_NAMES: readonly ChainLimitName[] = ['deposit-min', 'payout-min', 'player-day', 'casino-share'];
/** The share before the owner's first change (owner decision of 28.12.2026), and the smallest one: less would close the payouts unseen. */
export const CHAIN_SHARE_START_UNITS = 30_000_000n, CHAIN_SHARE_FLOOR_UNITS = 1_000_000n;
/** A share of the module, in hundredths of a percent, as the limits write it. */
export const chainShareUnits = (bps: number) => BigInt(bps) * 10_000n;
/**
 * What all players may withdraw in 24 hours by a share: of the money the wallet holds now together with what it paid in these 24 hours. So the
 * number does not depend on how the payouts are split, and a deposit that reached the wallet raises it at once.
 */
export const chainShareDay = (share: bigint, balance: bigint, paid: bigint) => (balance + paid) * share / 100_000_000n;
/** Below one dollar the checks and the transfer cost more than they bring; over a hundred a smallest deposit is a slip of a zero. */
export const CHAIN_LIMIT_FLOOR_UNITS = 1_000_000n, CHAIN_LIMIT_DEPOSIT_CEILING_UNITS = 100_000_000n;
/** A raised smallest deposit does not touch transfers found within this time: the player sent them by the number the cashier showed. */
export const CHAIN_LIMIT_GRACE_MS = 24 * 3_600_000;

/**
 * What stops a change at its bound: floor and typo are the two constants above, casino the total of all players in 24 hours (settings
 * file), share-floor the smallest share, safe the payout module in the Safe, payout-min and player-day the other limit of the same network, single the largest single
 * withdrawal of the settings file, while it is smaller than what a player takes in 24 hours.
 */
export type ChainLimitBoundReason = 'floor' | 'typo' | 'casino' | 'share-floor' | 'safe' | 'payout-min' | 'player-day' | 'single';
/** units null: not known now (the limits of the Safe module were not read yet), so nothing is changed in that direction. */
export type ChainLimitBound = { units: string | null; reason: ChainLimitBoundReason };
/**
 * units: the number in force. startUnits: the one of the settings file, which held before the first change. lowest bounds a decrease, highest
 * a raise. safe: the number the Safe module lets through instead, when it is stricter than units (null: it is not, or there is no module).
 * graceUnits, graceUntil (deposit-min only): transfers from this amount on are still credited until then, after a raise.
 */
export type ChainLimitValue = { name: ChainLimitName; network: string; networkName: string; units: string; startUnits: string; changedAt: number | null;
  lowest: ChainLimitBound; highest: ChainLimitBound; safe: string | null; graceUnits: string | null; graceUntil: number | null };
export type ChainLimitChange = { id: string; name: ChainLimitName; network: string; networkName: string; beforeUnits: string; units: string;
  actorId: string; actorName?: string; reason: string; at: number };
/**
 * The ceiling of what all players withdraw from a network in 24 hours, never changed in the cabinet. units: the settings file; safeUnits: the payout module
 * in the Safe, null while it was not read; delaySeconds: how long the module holds a change back, null on a network without a Safe.
 */
export type ChainLimitTotal = { network: string; networkName: string; units: string; safeUnits: string | null; delaySeconds: number | null };
export type ChainLimitsStatus = { values: ChainLimitValue[]; totals: ChainLimitTotal[]; changes: ChainLimitChange[]; changeTotal: number };

export const CHAIN_LIMIT_TITLE: Record<ChainLimitName, string> = {
  'deposit-min': 'Наименьшее пополнение', 'payout-min': 'Наименьший вывод', 'player-day': 'Игрок за 24 часа',
  'casino-share': 'Все игроки за 24 часа',
};
export const CHAIN_LIMIT_HINT: Record<ChainLimitName, string> = {
  'deposit-min': 'Перевод меньше этой суммы не теряется: он копится и зачисляется, когда вместе с другими переводами игрока наберёт её.',
  'payout-min': 'Меньше этой суммы игрок вывести не может.',
  'player-day': 'Столько один игрок выводит за 24 часа. Остальное он выводит в следующие сутки.',
  'casino-share': 'Такую часть денег сети выводят за 24 часа все игроки вместе. Сумму касса считает сама: пришли деньги в кошелёк казино, и предел вырос.',
};
/** What becomes of transfers and requests made by the old number. */
export const CHAIN_LIMIT_EFFECT: Record<ChainLimitName, string> = {
  'deposit-min': 'Касса покажет новое число сразу. Если поднимаешь его, переводы по прежнему числу зачисляются ещё 24 часа: игрок мог отправить их раньше. Если снижаешь, накопленные переводы, которым теперь хватает, зачислятся сами.',
  'payout-min': 'Касса покажет новое число сразу. Уже принятые заявки не меняются.',
  'player-day': 'Касса покажет новое число сразу. Сумма уже принятых заявок не меняется. Одобренная заявка больше нового лимита уйдёт без нового вопроса к тебе, не больше одной такой у игрока за 24 часа.',
  'casino-share': 'Касса считает по новому проценту сразу. Уже принятые заявки не отменяются: если они не помещаются в новый предел, то ждут, пока он освободится или вырастет.',
};
/** The number of a limit without its unit: a whole share is written without decimals. */
const bare = (name: ChainLimitName, units: string, money: (units: string) => string) => name === 'casino-share' ? money(units).replace(/,00$/, '') : money(units);
/** An amount of a limit with its unit: dollars, and percent for a share. */
export const chainLimitAmount = (name: ChainLimitName, units: string, money: (units: string) => string) => bare(name, units, money) + (name === 'casino-share' ? ' %' : ' USD');
const BOUND_TEXT: Record<ChainLimitBoundReason, (amount: string, lowest: boolean) => string> = {
  floor: amount => `Меньше ${amount} нельзя: проверки и перевод стоят дороже.`,
  typo: amount => `Больше ${amount} нельзя: это защита от лишнего нуля.`,
  'share-floor': amount => `Меньше ${amount} нельзя: игроки почти не смогут выводить.`,
  casino: amount => `Больше ${amount} нельзя: столько за 24 часа выводят все игроки вместе.`,
  safe: (amount, lowest) => lowest ? `Меньше ${amount} не пропустит Safe. Сначала измени лимит в Safe с телефона.`
    : `Больше ${amount} не пропустит Safe. Сначала измени лимит в Safe с телефона.`,
  'payout-min': amount => `Меньше ${amount} нельзя: это наименьший вывод. Сначала уменьши его.`,
  'player-day': amount => `Больше ${amount} нельзя: это предел игрока за 24 часа. Сначала подними его.`,
  single: amount => `Больше ${amount} нельзя: это наибольший один вывод в файле настроек.`,
};
export const CHAIN_LIMIT_UNREAD = 'Лимиты Safe ещё не прочитаны. Повтори через минуту.';

/** Ledger units as the cabinet writes them: at least two decimals, a decimal comma. */
export const chainUsd = (units: string) => {
  const value = BigInt(units), fraction = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
  return (value / 1_000_000n).toLocaleString('ru-RU') + ',' + fraction;
};

/** Why `units` cannot replace the limit in force; null when it can. The service decides by it, the cabinet shows it before sending. */
export function chainLimitFault(limit: Pick<ChainLimitValue, 'name' | 'units' | 'lowest' | 'highest'>, units: bigint, money: (units: string) => string): string | null {
  const current = BigInt(limit.units), amount = (value: string) => chainLimitAmount(limit.name, value, money);
  if (units <= 0n || units % 10_000n !== 0n) {
    return limit.name === 'casino-share' ? 'Укажи процент больше нуля, не больше двух знаков после запятой.' : 'Укажи сумму больше нуля с точностью до цента.';
  }
  if (units === current) return `Сейчас и так ${amount(String(current))}.`;
  const lower = units < current, bound = lower ? limit.lowest : limit.highest;
  if (bound.units === null) return CHAIN_LIMIT_UNREAD;
  return (lower ? units < BigInt(bound.units) : units > BigInt(bound.units)) ? BOUND_TEXT[bound.reason](amount(bound.units), lower) : null;
}
/** The range of a limit in one line, for the cabinet. */
export function chainLimitRange(limit: Pick<ChainLimitValue, 'name' | 'lowest' | 'highest'>, money: (units: string) => string): string {
  const { lowest, highest } = limit;
  return lowest.units === null || highest.units === null ? CHAIN_LIMIT_UNREAD : `Можно от ${bare(limit.name, lowest.units, money)} до ${chainLimitAmount(limit.name, highest.units, money)}.`;
}
/** One change as the journal, the alert and the owner's message tell it. */
export const chainLimitChangeText = (c: Pick<ChainLimitChange, 'name' | 'networkName' | 'beforeUnits' | 'units'>, money: (units: string) => string) =>
  `${CHAIN_LIMIT_TITLE[c.name] ?? 'Лимит'}${c.networkName ? ` (${c.networkName})` : ''}: ${bare(c.name, c.beforeUnits, money)} → ${chainLimitAmount(c.name, c.units, money)}`;
