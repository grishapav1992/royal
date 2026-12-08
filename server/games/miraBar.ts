import { randomInt } from 'node:crypto';
import { startMiraBar as startRound, type MiraBarResult } from '../../src/shared/miraBarRound.ts';
import type { MbRandom } from '../../src/shared/miraBarMath.ts';

export { MiraBarMoveError, readMiraBar, validMiraBarRound } from '../../src/shared/miraBarRound.ts';

/** Server entry point: the only source of fresh randomness is node:crypto. */
export function startMiraBar(settings: unknown, stakeUnits: unknown, draw: MbRandom = randomInt): MiraBarResult {
  return startRound(settings, stakeUnits, draw);
}
