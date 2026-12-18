import { randomInt } from 'node:crypto';
import { startThunder as startRound, type ThunderResult } from '../../src/shared/thunderHallRound.ts';
import type { ThRandom } from '../../src/shared/thunderHallMath.ts';

export { ThunderMoveError, readThunder, validThunderRound } from '../../src/shared/thunderHallRound.ts';

/** Server entry point: the only source of fresh randomness is node:crypto. */
export function startThunder(settings: unknown, stakeUnits: unknown, draw: ThRandom = randomInt): ThunderResult {
  return startRound(settings, stakeUnits, draw);
}
