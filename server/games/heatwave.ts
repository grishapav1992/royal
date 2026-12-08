import { randomInt } from 'node:crypto';
import { moveHeatwave as moveRound, startHeatwave as startRound, type HeatwaveResult } from '../../src/shared/heatwaveRound.ts';
import type { HwRandom } from '../../src/shared/heatwaveMath.ts';

export { HeatwaveMoveError, readHeatwave, validHeatwaveRound } from '../../src/shared/heatwaveRound.ts';

/** Server entry points: the only source of fresh randomness is node:crypto. */
export function startHeatwave(settings: unknown, stakeUnits: unknown, draw: HwRandom = randomInt): HeatwaveResult {
  return startRound(settings, stakeUnits, draw);
}

export function moveHeatwave(saved: unknown, revision: unknown, move: unknown, picks: unknown, draw: HwRandom = randomInt): HeatwaveResult {
  return moveRound(saved, revision, move, picks, draw);
}
