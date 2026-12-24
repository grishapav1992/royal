/** Supplemental rewards only for new events on the original South Park v3 track. */
export const LEVEL_BONUS_VERSION = 'level-bonuses-v1';
export const BONUS_DAY = 86_400_000;
export type SpinPlan = { stakeUnits: string; days: number[] };
export type LevelBonus = { level: number; options: SpinPlan[] };
export type EarnedBonus = { id: string; level: number; choice: number | null; createdAt: number };
export const planCount = (plan: SpinPlan) => plan.days.reduce((total, count) => total + count, 0);

function plans(level: number): SpinPlan[] {
  const pack = (cents: number, ...days: number[]): SpinPlan => ({ stakeUnits: String(cents * 10000), days });
  if (level === 3) return [pack(10, 2)];
  if (level < 6 || level % 5 === 0) return [];
  const cents = level < 11 ? 10 : level < 16 ? 20 : level < 26 ? 50 : level < 41 ? 100
    : level < 61 ? 200 : level < 81 ? 500 : 1000;
  const higher = cents === 20 ? 50 : cents === 200 ? 500 : cents * 2;
  switch (level % 10) {
    case 1: return [pack(cents, 5)];
    case 2:
    case 7: return [pack(cents, 10), pack(higher, 10 * cents / higher)];
    case 3: return [pack(cents, 2, 2, 2, 2, 2, 2)];
    case 4: return [pack(cents, 1, 2, 3, 4)];
    case 6: return [pack(higher, 3)];
    case 8: return [pack(cents, 2, 2, 2)];
    default: return [pack(cents, 1, 2, 3)];
  }
}

export const LEVEL_BONUSES: LevelBonus[] = Array.from({ length: 100 }, (_, i) => ({
  level: i + 1, options: plans(i + 1),
})).filter(row => row.options.length > 0);
export const bonusAt = (level: number) => LEVEL_BONUSES.find(row => row.level === level);

/** Count only the instalments already released. A missed day never forfeits a spin. */
export function unlockedSpins(plan: SpinPlan, start: number, now: number) {
  const days = Math.max(0, Math.floor((now - start) / BONUS_DAY) + 1);
  return plan.days.slice(0, days).reduce((total, count) => total + count, 0);
}

export function nextInstalment(plan: SpinPlan, released: number, start: number) {
  let total = 0;
  for (const [i, count] of plan.days.entries()) {
    if (total === released) return { count, at: start + i * BONUS_DAY };
    total += count;
  }
}
