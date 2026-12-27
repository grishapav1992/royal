import type { ExpansionSession } from '../../src/shared/casinoExpansion';
import { readDeadOrGold, DEAD_OR_GOLD_GAME, DG_RULES_VERSION } from '../../src/shared/deadOrGoldRound';
import { validDeadOrGoldBaseSession } from '../../src/shared/deadOrGoldTransport';
import { DG_BULLET, DG_DYNAMITE, type DgGrid } from '../../src/shared/deadOrGoldMath';

export const cabinetArt = '/assets/dead-or-gold/gallery.webp';
export const idleGrid: DgGrid = [
  [3,5,13,4,8,2], [1,6,5,10,4,3], [0,8,4,14,5,1], [2,7,12,9,11,0],
];

export function presentRound(base: ExpansionSession, credited: string) {
  if (base.gameId !== DEAD_OR_GOLD_GAME || base.rulesVersion !== DG_RULES_VERSION ||
    !validDeadOrGoldBaseSession(base)) throw Error('Invalid gallery session');
  const result = readDeadOrGold(base.view.deadOrGold?.round);
  const { grid, score, round, ended } = result;
  const awarded = grid?.filter((_, i) => (score!.collected & (1 << i)) !== 0) ?? [];
  const bullet = awarded.some(row => row.includes(DG_BULLET));
  const dynamite = grid?.some((row, i) => (score!.matches & (1 << i)) !== 0 && row.includes(DG_DYNAMITE));
  const collected = BigInt(credited), cost = BigInt(round.priceUnits);
  const outcome: 'active' | 'miss' | 'partial' | 'even' | 'big' | 'win' = !ended ? 'active' : !collected ? 'miss' : collected < cost ? 'partial' :
    collected === cost ? 'even' : collected >= cost * 10n ? 'big' : 'win';
  return { ...result, id: base.id, credited, outcome, bullet, dynamite };
}
export type Story = ReturnType<typeof presentRound>;

export function money(units: string | number | bigint) {
  const cents = BigInt(units);
  return '$' + String(cents / 100n) + '.' + String(cents % 100n).padStart(2, '0');
}
export const compact = (units: string | number) => money(units).replace(/\.00$/, '');
export function nextStake(current: string, dir: 1 | -1, presets: readonly string[], maximum: number) {
  const steps = [...new Set([...presets, String(maximum)])];
  return (dir > 0 ? steps : steps.reverse()).find(s => (Number(s) - Number(current)) * dir > 0) ?? current;
}
