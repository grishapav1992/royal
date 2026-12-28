import { FREE_SPIN_NOMINAL_UNITS } from './progression';

/** Personal promo codes: one instance per player, entered as a short shared word. */
export const PROMO_TYPES = ['freespin_instant', 'freespin_after_dep', 'deposit_bonus'] as const;
export type PromoType = typeof PROMO_TYPES[number];
export const PROMO_STATUSES = ['new', 'sent', 'send_failed', 'activated', 'rewarded', 'expired', 'cancelled'] as const;
export type PromoStatus = typeof PROMO_STATUSES[number];
export const PROMO_EVENTS = ['created', 'sent', 'send_failed', 'activated', 'rewarded', 'expired', 'cancelled'] as const;
export type PromoEvent = typeof PROMO_EVENTS[number];
/** Statuses in which the player can still enter the code or wait for the deposit. */
export const PROMO_LIVE_STATUSES: readonly PromoStatus[] = ['new', 'sent', 'send_failed', 'activated'];
/** Promo free spins use the qualified shared Royal Coins and Royal Fruits pool. */
export const PROMO_SPIN_POOL = 'royal-slots-v1';
export const PROMO_POLICY_VERSION = 'promo-v1';
export const PROMO_MAX_ISSUE_PLAYERS = 500;
/** Recipients of a scheduled mailing in one request; the cabinet splits a longer list. */
export const PROMO_MAILING_ROWS = 500;
export const PROMO_MAILING_MAX_DAILY = 20_000;
export type PromoMailing = { state: 'draft' | 'active' | 'paused'; dailyLimit: number | null; waiting: number; today: number };

export const PROMO_TYPE_NAMES: Record<PromoType, string> = {
  freespin_instant: 'Фриспины без депозита',
  freespin_after_dep: 'Фриспины после депозита',
  deposit_bonus: 'Процент к депозиту',
};
export const PROMO_STATUS_NAMES: Record<PromoStatus, string> = {
  new: 'Новый', sent: 'Отправлен', send_failed: 'Письмо не отправлено', activated: 'Активирован, ждёт депозита',
  rewarded: 'Награда выдана', expired: 'Просрочен', cancelled: 'Отменён',
};

/** Money of the shared virtual wallet is counted in cents; spin nominals use progression micro units. */
export type PromoTerms = {
  type: PromoType;
  title: string;
  description: string;
  freeSpinCount: number | null;
  freeSpinStakeUnits: string | null;
  bonusPercent: number | null;
  maxBonusCents: number | null;
  minDepositCents: number;
  maxDepositCents: number | null;
  depositWindowHours: number | null;
  validUntil: number;
};
export type DailyChest = { dayStartedAt: number } & (
  | { state: 'empty' | 'available'; promo: null }
  | { state: 'opened'; promo: PlayerPromo | null }
);
export type PlayerPromo = PromoTerms & {
  fromChest?: boolean;
  id: string;
  code: string;
  status: PromoStatus;
  activatedAt: number | null;
  depositDeadline: number | null;
  rewardedAt: number | null;
  rewardGrantId: string | null;
  bonusCents: number | null;
  /** A code of a percent that ended because the player's money comes from the cashier now, and when. */
  cashClosedAt?: number;
};
/** grantCodes maps every promo spin package of the player to its word, including packages of promos no longer listed. */
export type PlayerPromoList = { promos: PlayerPromo[]; grantCodes: Record<string, string> };
export type PromoRedeemResult = { promo: PlayerPromo; outcome: 'rewarded' | 'activated' | 'already_activated' };

export type PromoCampaignRequest = Omit<PromoTerms, 'validUntil'> & { id: string; code: string; validUntil: number };
export type PromoCampaign = PromoCampaignRequest & { state: 'active' | 'paused'; createdAt: number; createdBy: string;
  counts: Partial<Record<PromoStatus, number>> };
export const PROMO_PREVIEW_PAGE_SIZE = 25;
export type PromoLevels = { min: number; max: number };
export type PromoRecipient = { id: string; name: string; maskedEmail: string; level: number;
  status: 'available' | 'issued' | 'invited' | 'blocked' | 'cash' };
export type PromoPreview = { rows: PromoRecipient[]; total: number; available: number; issued: number;
  /** Absent when the complete selection would exceed the issue limit. */
  availableIds?: string[] };
export type PromoIssueRequest = { id: string; campaignId: string; players: string[]; levels?: PromoLevels };
export type PromoIssueResult = { id: string; campaignId: string; created: number; replayed: boolean;
  notFound: string[]; skipped: string[] };
export type AdminPromoCode = { id: string; campaignId: string; code: string; type: PromoType; status: PromoStatus;
  accountId: string; playerName: string; playerEmail: string; createdAt: number; updatedAt: number; expiresAt: number;
  activatedAt: number | null; rewardedAt: number | null; bonusCents: number | null; sendAttempts: number; sendError: string | null };
export type AdminPromoEvent = { event: PromoEvent; createdAt: number; details: Record<string, unknown> };

const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
export const promoUuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
const cents = (value: unknown, max = 100_000_000_000): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= max;
const text = (value: unknown, min: number, max: number): value is string => typeof value === 'string'
  && value.trim().length >= min && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);

/** The word a player types: case is ignored, spaces around it are trimmed. */
export function normalizePromoCode(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 64) return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z0-9]{3,20}$/.test(code) ? code : null;
}

/** Checks the internal consistency of campaign terms. Returns an error text or null. */
export function promoTermsError(value: unknown, now: number): string | null {
  if (!object(value)) return 'Некорректные условия промокода.';
  const keys = ['id', 'code', 'type', 'title', 'description', 'freeSpinCount', 'freeSpinStakeUnits', 'bonusPercent', 'maxBonusCents',
    'minDepositCents', 'maxDepositCents', 'depositWindowHours', 'validUntil'];
  if (Object.keys(value).some(k => !keys.includes(k)) || keys.some(k => !(k in value))) return 'Заполни все поля промокода.';
  if (!promoUuid(value.id)) return 'Некорректный номер промокода.';
  if (normalizePromoCode(value.code) !== value.code) return 'Слово промокода: от 3 до 20 латинских букв и цифр, заглавными.';
  if (!(PROMO_TYPES as readonly unknown[]).includes(value.type)) return 'Выбери тип промокода.';
  if (!text(value.title, 3, 80)) return 'Заголовок: от 3 до 80 символов.';
  if (!text(value.description, 0, 500)) return 'Описание: до 500 символов.';
  if (!Number.isSafeInteger(value.validUntil) || value.validUntil <= now || value.validUntil > now + 366 * 86400000) return 'Срок действия: от текущего момента до года вперёд.';
  if (!cents(value.minDepositCents)) return 'Некорректный минимальный депозит.';
  const spins = value.type !== 'deposit_bonus', deposit = value.type !== 'freespin_instant';
  if (spins) {
    if (!Number.isInteger(value.freeSpinCount) || value.freeSpinCount < 1 || value.freeSpinCount > 500) return 'Число фриспинов: от 1 до 500.';
    if (!(FREE_SPIN_NOMINAL_UNITS as readonly unknown[]).includes(value.freeSpinStakeUnits)) return 'Выбери номинал фриспина из разрешённых.';
  } else if (value.freeSpinCount !== null || value.freeSpinStakeUnits !== null) return 'У процента к депозиту нет фриспинов.';
  if (value.type === 'deposit_bonus') {
    if (!Number.isInteger(value.bonusPercent) || value.bonusPercent < 1 || value.bonusPercent > 500) return 'Процент бонуса: от 1 до 500.';
    if (!cents(value.maxBonusCents) || value.maxBonusCents < 1) return 'Укажи максимальную сумму бонуса.';
  } else if (value.bonusPercent !== null || value.maxBonusCents !== null) return 'Процент и максимум бонуса задаются только для процента к депозиту.';
  if (deposit) {
    if (!Number.isInteger(value.depositWindowHours) || value.depositWindowHours < 1 || value.depositWindowHours > 720) return 'Окно депозита: от 1 до 720 часов.';
    if (value.maxDepositCents !== null && (!cents(value.maxDepositCents) || value.maxDepositCents < value.minDepositCents)) return 'Максимальный депозит меньше минимального.';
  } else if (value.depositWindowHours !== null || value.maxDepositCents !== null || value.minDepositCents !== 0) return 'Для фриспинов без депозита условия депозита не задаются.';
  return null;
}

export function validPlayerPromo(value: unknown): value is PlayerPromo {
  return object(value) && promoUuid(value.id) && normalizePromoCode(value.code) === value.code
    && (PROMO_TYPES as readonly unknown[]).includes(value.type) && (PROMO_STATUSES as readonly unknown[]).includes(value.status)
    && typeof value.title === 'string' && typeof value.description === 'string' && Number.isSafeInteger(value.validUntil)
    && (value.fromChest === undefined || typeof value.fromChest === 'boolean')
    && (value.cashClosedAt === undefined || Number.isSafeInteger(value.cashClosedAt))
    && (value.rewardGrantId === null || promoUuid(value.rewardGrantId));
}
export function validDailyChest(value: unknown): value is DailyChest {
  if (!object(value) || !Number.isSafeInteger(value.dayStartedAt)) return false;
  if (value.state === 'opened') return value.promo === null || validPlayerPromo(value.promo);
  return (value.state === 'empty' || value.state === 'available') && value.promo === null;
}
export function validPlayerPromoList(value: unknown): value is PlayerPromoList {
  return object(value) && Array.isArray(value.promos) && value.promos.length <= 100 && value.promos.every(validPlayerPromo)
    && object(value.grantCodes) && Object.keys(value.grantCodes).length <= 200
    && Object.entries(value.grantCodes).every(([id, code]) => promoUuid(id) && normalizePromoCode(code) === code);
}
export function validPromoRedeemResult(value: unknown): value is PromoRedeemResult {
  return object(value) && validPlayerPromo(value.promo) && ['rewarded', 'activated', 'already_activated'].includes(value.outcome);
}

/** Bonus for a deposit: capped deposit times percent, rounded down to a cent, capped by the campaign maximum. */
export function promoBonusCents(depositCents: number, terms: Pick<PromoTerms, 'bonusPercent' | 'maxBonusCents' | 'maxDepositCents'>) {
  if (!terms.bonusPercent || !terms.maxBonusCents) return 0;
  const base = terms.maxDepositCents === null ? depositCents : Math.min(depositCents, terms.maxDepositCents);
  return Math.min(Math.floor(base * terms.bonusPercent / 100), terms.maxBonusCents);
}
