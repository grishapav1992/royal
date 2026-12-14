export const PROGRESSION_LOCATION = 'south-park';
export const PROGRESSION_CURRENCY = 'VIRTUAL_USD';
export type ExperienceSource = 'paid-game' | 'pvp';
export type ProgressionReward = { kind: string };
export type SkinGenerationReward = { kind: 'skin_generation'; count: number; theme: string; variantCount: 2 };
export type LevelReward = SkinGenerationReward;
export type SkinGenerationGrant = { id: string; count: number; remaining: number; level: number; theme: string; variantCount: 2; currency: string };
export type ProgressionLevel<R extends ProgressionReward = LevelReward> = { level: number; xp: string; reward?: R };
export type ProgressionSnapshot<R extends ProgressionReward = LevelReward> = { accountId: string; locationId: string; policyVersion: string; currency: string; xp: string; level: number;
  levels: ProgressionLevel<R>[]; grants: never[]; skinGrants?: SkinGenerationGrant[]; pendingRewardLevels?: number[]; enabled: boolean };
export type ProgressionPolicy<S extends string = ExperienceSource, R extends ProgressionReward = LevelReward> = { version: string; levels: ProgressionLevel<R>[];
  coefficients: Record<S, { numerator: number; denominator: number }> };

const integer = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d{0,29})$/.test(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
export const validProgressionAccount = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
const count = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 10000;
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
export function validLevelReward(value: unknown): value is LevelReward {
  return object(value) && value.kind === 'skin_generation' && count(value.count) && value.count > 0 && value.variantCount === 2
    && typeof value.theme === 'string' && /^[a-z0-9-]{1,64}$/.test(value.theme);
}
export function validProgressionSnapshot(value: unknown): value is ProgressionSnapshot {
  if (!object(value) || !validProgressionAccount(value.accountId) || !/^[a-z0-9-]{1,64}$/.test(value.locationId) || typeof value.policyVersion !== 'string'
    || !/^[a-z0-9-]{1,64}$/.test(value.policyVersion) || typeof value.currency !== 'string' || !integer(value.xp) || !Number.isInteger(value.level) || value.level < 1 || value.level > 100
    || typeof value.enabled !== 'boolean' || !Array.isArray(value.levels) || value.levels.length !== 100 || !Array.isArray(value.grants) || value.grants.length > 100) return false;
  let previous = -1n;
  for (const [i, row] of value.levels.entries()) {
    if (!object(row) || row.level !== i + 1 || !integer(row.xp) || BigInt(row.xp) <= previous) return false;
    previous = BigInt(row.xp);
    if (row.reward && !validLevelReward(row.reward)) return false;
  }
  if(value.levels[0].xp!=='0'||value.level!==value.levels.filter((l:any)=>BigInt(l.xp)<=BigInt(value.xp)).at(-1)?.level)return false;
  const pending = value.pendingRewardLevels;
  if (pending !== undefined && (!Array.isArray(pending) || pending.length > 100 ||
    !pending.every((level, i) => Number.isInteger(level) && level >= 1 && level <= value.level
      && !!value.levels[level - 1].reward && (i === 0 || level > pending[i - 1])))) return false;
  if (value.skinGrants !== undefined && (!Array.isArray(value.skinGrants) || value.skinGrants.length > 100
    || !value.skinGrants.every((r: any) => object(r) && uuid(r.id) && validLevelReward({ ...r, kind: 'skin_generation' })
      && count(r.remaining) && r.remaining <= r.count && Number.isInteger(r.level) && r.level >= 1 && r.level <= 100 && r.currency === value.currency))) return false;
  return value.grants.length === 0;
}

/** Thresholds and skin rewards are unchanged. Previously published policies remain immutable. */
export const DEFAULT_PROGRESSION_POLICY: ProgressionPolicy = {
  version: 'location-levels-v4', coefficients: { 'paid-game': { numerator: 1, denominator: 1 }, pvp: { numerator: 1, denominator: 1 } },
  levels: Array.from({ length: 100 }, (_, i): ProgressionLevel => {
    const xp = (100000000n * BigInt(i) ** 3n + 99n ** 3n - 1n) / (99n ** 3n);
    const level = i + 1;
    return { level, xp: String(xp), ...(level % 5 === 0 ? {
      reward: { kind: 'skin_generation' as const, count: 1, theme: PROGRESSION_LOCATION, variantCount: 2 as const }
    } : {}) };
  }),
};
