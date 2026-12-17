// Управление рисками казино: банк, предел выплаты одного раунда и тормоз при дневных потерях.
// Суммы в центах (единицах общего игрового баланса). Математика игр здесь не меняется:
// лимит только не принимает ставку, самый большой возможный выигрыш которой выше предела выплаты.

export const RISK_DEFAULT_BANK_UNITS = 1_000_000; // $10 000
export const RISK_DEFAULT_SHARE_BPS = 2_000; // 20% банка на один раунд
export const RISK_MIN_BANK_UNITS = 10_000; // $100
export const RISK_MAX_BANK_UNITS = 100_000_000_000; // $1 млрд, общий предел баланса
export const RISK_MIN_SHARE_BPS = 100; // 1%
export const RISK_MAX_SHARE_BPS = 5_000; // 50%
/** Ступени тормоза: доля банка, проигранная казино за день по Москве, и множитель предела выплаты. */
export const RISK_BRAKE_STEPS = [{ lossBps: 3_000, factorBps: 5_000 }, { lossBps: 5_000, factorBps: 2_500 }] as const;
export const RISK_MIN_STAKE_UNITS = 10; // $0,10, наименьшая ставка общей системы

export type RiskSettings = { bankUnits: number; shareBps: number; updatedAt: number; updatedBy: string | null; reason: string };
export type RiskState = RiskSettings & {
  /** Чистый результат казино за текущий день по Москве: плюс значит казино в выигрыше. */
  todayNetUnits: number;
  /** Банк с учётом сегодняшнего проигрыша. */
  effectiveBankUnits: number;
  brakeLevel: 0 | 1 | 2;
  /** Самая большая выплата одного раунда, которую сейчас принимает казино. */
  payoutCapUnits: number;
  dayStartedAt: number;
};

const floorDiv = (a: number, b: number) => Math.floor(a / b);

export function brakeLevel(bankUnits: number, todayNetUnits: number): 0 | 1 | 2 {
  const loss = Math.max(0, -todayNetUnits);
  let level: 0 | 1 | 2 = 0;
  RISK_BRAKE_STEPS.forEach((step, i) => { if (loss * 10_000 >= bankUnits * step.lossBps) level = (i + 1) as 1 | 2; });
  return level;
}

export function riskState(settings: RiskSettings, todayNetUnits: number, dayStartedAt: number): RiskState {
  const effectiveBankUnits = Math.max(0, settings.bankUnits - Math.max(0, -todayNetUnits));
  const level = brakeLevel(settings.bankUnits, todayNetUnits);
  const factor = level === 0 ? 10_000 : RISK_BRAKE_STEPS[level - 1].factorBps;
  const payoutCapUnits = floorDiv(floorDiv(effectiveBankUnits * settings.shareBps, 10_000) * factor, 10_000);
  return { ...settings, todayNetUnits, effectiveBankUnits, brakeLevel: level, payoutCapUnits, dayStartedAt };
}

/** Наибольшая ставка, при которой выигрыш с множителем maxFactor не превысит предел. Не ниже минимальной ставки. */
export function maxStakeUnits(payoutCapUnits: number, maxFactor: number): number {
  if (!(maxFactor > 0)) return RISK_MIN_STAKE_UNITS;
  return Math.max(RISK_MIN_STAKE_UNITS, Math.floor(payoutCapUnits / maxFactor));
}

/** Начало текущих суток по Москве (UTC+3 без перехода на летнее время). */
export function moscowDayStart(now: number): number {
  const offset = 3 * 3_600_000;
  return Math.floor((now + offset) / 86_400_000) * 86_400_000 - offset;
}

export const usdText = (units: number) => '$' + (units / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Текст отказа игроку: без слов о деньгах казино, как обычный лимит стола. */
export const riskRefusalText = (maxStake: number) => `Эта ставка сейчас недоступна. Максимальная ставка в этой игре ${usdText(maxStake)}.`;

export function validRiskUpdate(value: unknown): value is { bankUnits: number; shareBps: number; reason: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).sort().join(',') !== 'bankUnits,reason,shareBps') return false;
  return Number.isSafeInteger(v.bankUnits) && (v.bankUnits as number) >= RISK_MIN_BANK_UNITS && (v.bankUnits as number) <= RISK_MAX_BANK_UNITS
    && Number.isSafeInteger(v.shareBps) && (v.shareBps as number) >= RISK_MIN_SHARE_BPS && (v.shareBps as number) <= RISK_MAX_SHARE_BPS
    && typeof v.reason === 'string' && v.reason.trim().length >= 3 && v.reason.length <= 500;
}
