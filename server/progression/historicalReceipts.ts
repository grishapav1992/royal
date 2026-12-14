import { isValidCoinsOutcome, isValidFruitsOutcome, type GameRound } from '../../src/shared/gameCore';
import type { DemoWallet } from '../../src/shared/demoWallet';
import { validNilePlayWallet, type NilePlayWallet } from '../../src/shared/nilePlay';
import type { SkinGenerationReward } from '../../src/shared/progression';

// Only for auditing previously settled receipts and saved milestone definitions.
const REWARD_SLOT_GAMES = ['royal-coins', 'royal-fruits'] as const;
type RewardGame = typeof REWARD_SLOT_GAMES[number];
export const REWARD_SPIN_POOLS = Object.freeze({
  'royal-slots-v1': Object.freeze(REWARD_SLOT_GAMES.map(gameId => Object.freeze({ gameId, rulesVersion: 1 }))),
});
export type RewardSpinPool = keyof typeof REWARD_SPIN_POOLS;
export type SpinDestination = { gameId: RewardGame; poolId?: never } | { poolId: RewardSpinPool; gameId?: never };
export const rewardGames = (value: SpinDestination): readonly RewardGame[] => value.poolId
  ? REWARD_SPIN_POOLS[value.poolId].map(g => g.gameId) : [value.gameId!];
export const FREE_SPIN_NOMINAL_UNITS = ['100000','200000','500000','1000000','2000000','3000000','5000000','10000000','20000000','50000000'] as const;
export type FreeSpinReward = { kind: 'free_spins'; count: number; stakeUnits: string } & SpinDestination;
export type RewardBundle = { kind: 'bundle'; rewards: (FreeSpinReward | SkinGenerationReward)[] };
export type LevelReward = FreeSpinReward | SkinGenerationReward | RewardBundle;
export type RewardSpinRequest = { id: string; grantId: string; gameId?: RewardGame };
export type RewardSpinResult = RewardSpinRequest & { gameRound: GameRound; payoutUnits: string; remaining: number;
  wallet: DemoWallet | NilePlayWallet; replayed: boolean };
const integer = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d{0,29})$/.test(value);
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
const game = (value: unknown): value is RewardGame => value === 'royal-coins' || value === 'royal-fruits';
const destination = (value: Record<string, any>) => (game(value.gameId) && value.poolId === undefined)
  || (value.gameId === undefined && typeof value.poolId === 'string' && Object.hasOwn(REWARD_SPIN_POOLS, value.poolId));
const count = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 10000;
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
export function validLevelReward(value: unknown): value is LevelReward {
  if (!object(value)) return false;
  if (value.kind === 'bundle') return Array.isArray(value.rewards) && value.rewards.length >= 1 && value.rewards.length <= 2
    && value.rewards.every((r: any) => r?.kind !== 'bundle' && validLevelReward(r))
    && new Set(value.rewards.map((r: any) => r.kind)).size === value.rewards.length;
  if (value.kind === 'skin_generation') return count(value.count) && value.count > 0 && value.variantCount === 2
    && typeof value.theme === 'string' && /^[a-z0-9-]{1,64}$/.test(value.theme);
  return value.kind === 'free_spins' && destination(value) && count(value.count) && value.count > 0
    && integer(value.stakeUnits) && BigInt(value.stakeUnits) > 0n;
}
export function validRewardSpinResult(value: unknown): value is RewardSpinResult {
  if (!object(value) || !uuid(value.id) || !uuid(value.grantId) || !count(value.remaining) || typeof value.replayed !== 'boolean'
    || !integer(value.payoutUnits) || !object(value.gameRound) || !object(value.wallet)) return false;
  const round = value.gameRound;
  if (value.gameId !== undefined && value.gameId !== round.gameId) return false;
  if (!game(round.gameId) || round.rulesVersion !== 1 || !integer(round.stakeUnits) || BigInt(round.stakeUnits) <= 0n
    || !integer(round.payoutUnits) || !object(round.outcome) || !Number.isInteger(round.multiplier) || round.multiplier < 0) return false;
  if (!(round.gameId === 'royal-coins' ? isValidCoinsOutcome(round.outcome.symbols, round.multiplier) : isValidFruitsOutcome(round.outcome.symbols, round.multiplier))) return false;
  if (BigInt(round.payoutUnits) !== BigInt(round.stakeUnits) * BigInt(round.multiplier) || BigInt(value.payoutUnits) !== BigInt(round.payoutUnits) * 10000n) return false;
  return validNilePlayWallet(value.wallet) || (value.wallet.asset === undefined && Number.isFinite(value.wallet.balance) && value.wallet.balance >= 0 && Array.isArray(value.wallet.entries));
}
