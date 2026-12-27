import { randomInt } from 'node:crypto';
import { dgVault, type DgDraw } from '../../src/shared/deadOrGoldMath.ts';
import {
  DG_SHOOT, DeadOrGoldMoveError, readDeadOrGold, startDeadOrGoldRound, type DeadOrGoldResult,
} from '../../src/shared/deadOrGoldRound.ts';

// Only ExpansionState.engine persists this tape. Never include it in a view or
// return it as part of the expansion session, including upon UUID recovery.
export function startDeadOrGold(settings: unknown, stakeUnits: unknown, draw: DgDraw = randomInt) {
  const result = readDeadOrGold(startDeadOrGoldRound(settings, stakeUnits, draw));
  const engine: number[] = [];
  if (result.bonus) dgVault(max => {
    const n = draw(max);
    engine.push(n);
    return n;
  });
  return { result, engine };
}

export function verifyDeadOrGoldEngine(result: DeadOrGoldResult, engine: unknown) {
  if (!Array.isArray(engine) || engine.length !== (result.bonus ? 13 : 0)) throw Error('Invalid vault record');
  if (!result.bonus) return null;
  let i = 0;
  const { deck } = dgVault(() => engine[i++]);
  if (i !== engine.length || result.round.shots.some(s => s.prize !== deck[s.index])) throw Error('Invalid vault history');
  return deck;
}

export function moveDeadOrGold(saved: unknown, engine: unknown, revision: unknown, move: unknown, picks: unknown) {
  const result = readDeadOrGold(saved);
  const deck = verifyDeadOrGoldEngine(result, engine);
  if (!deck || result.ended || move !== DG_SHOOT || revision !== result.revision ||
      !Array.isArray(picks) || picks.length !== 1 || !Number.isInteger(picks[0]) ||
      picks[0] < 0 || picks[0] >= deck.length || result.round.shots.some(s => s.index === picks[0])) {
    throw new DeadOrGoldMoveError('Выбери закрытый сейф в текущем раунде.');
  }
  const index = picks[0], shot = { index, prize: deck[index] };
  return readDeadOrGold({ ...result.round, shots: [...result.round.shots, shot] });
}
