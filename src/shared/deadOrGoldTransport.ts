import type { ExpansionAction, ExpansionSession, ExpansionView } from './casinoExpansion';
import { studioSamePayload } from './studioGames';
import {
  DEAD_OR_GOLD_GAME, DG_RULES_VERSION, DG_SHOOT, readDeadOrGold, validDeadOrGoldSettings,
  type DeadOrGoldResult, type DeadOrGoldRound,
} from './deadOrGoldRound';

export type DeadOrGoldView = Readonly<{ round: DeadOrGoldRound; revision: number; remaining: number; bank: number }>;

export function deadOrGoldExpansionView(result: DeadOrGoldResult): ExpansionView {
  const { round, revision, remaining, bank, ended } = result;
  return {
    player: [], dealer: [], community: [], phase: revision, ended, message: '',
    deadOrGold: { round, revision, remaining, bank },
    actions: ended ? [] : [{ move: DG_SHOOT, label: 'Открыть сейф', cost: 0, minPicks: 1, maxPicks: 1 }],
  };
}

export function validDeadOrGoldBaseSession(s: ExpansionSession): boolean {
  if (s.gameId !== DEAD_OR_GOLD_GAME || s.rulesVersion !== DG_RULES_VERSION || typeof s.id !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s.id) ||
      Object.keys(s).sort().join(',') !== 'gameId,id,returnedUnits,rulesVersion,spentUnits,stakeUnits,state,view') return false;
  try {
    const result = readDeadOrGold(s.view.deadOrGold?.round);
    return s.stakeUnits === result.round.stakeUnits && s.spentUnits === result.round.priceUnits &&
      s.state === (result.ended ? 'settled' : 'active') && s.returnedUnits === result.baseCreditUnits &&
      studioSamePayload(s.view, deadOrGoldExpansionView(result));
  } catch { return false; }
}

export function validDeadOrGoldReply(session: ExpansionSession, op: ExpansionAction, replayed: boolean, sessions: ExpansionSession[]): boolean {
  if (op.gameId !== DEAD_OR_GOLD_GAME) return true;
  const view = session.view.deadOrGold;
  const latest = sessions.find(s => s.gameId === DEAD_OR_GOLD_GAME);
  if (!view || !latest || session.gameId !== DEAD_OR_GOLD_GAME ||
      (latest.id === session.id ? !studioSamePayload(latest, session) : !replayed)) return false;
  if (op.action === 'start') {
    return op.id === session.id && validDeadOrGoldSettings(op.settings) && op.stakeUnits === session.stakeUnits &&
      op.settings.deadOrGold.mode === view.round.mode && (replayed || view.revision === 1);
  }
  return op.sessionId === session.id && op.move === DG_SHOOT && typeof op.revision === 'number' &&
    view.revision > op.revision && (replayed || view.revision === op.revision + 1) &&
    op.picks?.length === 1 && view.round.shots[op.revision - 1]?.index === op.picks[0];
}
// A refresh can skip several accepted moves, but a known round cannot lose
// or change any earlier reveals, its gallery or the price that was charged.
export function validDeadOrGoldProgress(next: ExpansionSession, known: readonly ExpansionSession[]): boolean {
  const prior = known.find(s => s.gameId === DEAD_OR_GOLD_GAME && s.id === next.id)?.view.deadOrGold?.round;
  if (!prior) return true;
  const round = next.view.deadOrGold?.round;
  return !!round && studioSamePayload(prior, { ...round, shots: round.shots.slice(0, prior.shots.length) });
}
