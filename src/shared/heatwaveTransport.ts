import type { ExpansionAction, ExpansionSession, ExpansionView } from './casinoExpansion';
import { studioSamePayload } from './studioGames';
import {
  HEATWAVE_GAME, HW_MOVE_CONTINUE, HW_MOVE_CREW, HW_MOVE_LEAVE, HW_RULES_VERSION, readHeatwave,
  type HeatwaveResult, type HeatwaveRound, type HwPhase,
} from './heatwaveRound';

export type HeatwaveView = Readonly<{ round: HeatwaveRound; revision: number; phase: HwPhase }>;

const LABELS: Record<string, string> = {
  [HW_MOVE_CREW]: 'Собрать банду',
  [HW_MOVE_LEAVE]: 'Уйти с добычей',
  [HW_MOVE_CONTINUE]: 'Ещё заход',
};

export function heatwaveExpansionView(result: HeatwaveResult): ExpansionView {
  return {
    player: [], dealer: [], community: [],
    phase: result.revision, ended: result.ended, message: '',
    heatwave: { round: result.round, revision: result.revision, phase: result.phase },
    actions: result.actions.map(action => action.move === HW_MOVE_CREW
      ? { move: action.move, label: LABELS[action.move], cost: 0, minPicks: 1, maxPicks: 1 }
      : { move: action.move, label: LABELS[action.move], cost: 0 }),
  };
}

/** Session without its final precision receipt: debit, state, base credit and view must match the replay. */
export function validHeatwaveBaseSession(session: ExpansionSession): boolean {
  if (session.gameId !== HEATWAVE_GAME || session.rulesVersion !== HW_RULES_VERSION ||
      typeof session.id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(session.id) ||
      Object.keys(session).sort().join(',') !== 'gameId,id,returnedUnits,rulesVersion,spentUnits,stakeUnits,state,view') return false;
  try {
    const result = readHeatwave(session.view.heatwave?.round);
    return session.stakeUnits === result.round.stakeUnits && session.spentUnits === result.round.priceUnits &&
      session.state === (result.ended ? 'settled' : 'active') && session.returnedUnits === result.baseCreditUnits &&
      studioSamePayload(session.view, heatwaveExpansionView(result));
  } catch {
    return false;
  }
}

export function validHeatwaveReply(session: ExpansionSession, op: ExpansionAction, replayed: boolean, sessions: ExpansionSession[]): boolean {
  if (op.gameId !== HEATWAVE_GAME) return true;
  const view = session.view.heatwave;
  const latest = sessions.find(s => s.gameId === HEATWAVE_GAME);
  if (!view || !latest || (latest.id === session.id ? !studioSamePayload(latest, session) : !replayed)) return false;
  if (op.action === 'start') return session.stakeUnits === op.stakeUnits && 'heatwave' in op.settings
    && view.round.mode === op.settings.heatwave.mode && (replayed || view.revision === 1);
  if (typeof op.revision !== 'number' || view.revision <= op.revision || !replayed && view.revision !== op.revision + 1) return false;
  if (op.move === HW_MOVE_CREW) return view.round.crew === op.picks?.[0];
  const index = op.revision - 2;
  return view.round.decisions[index] === (op.move === HW_MOVE_LEAVE ? 'leave' : op.move === HW_MOVE_CONTINUE ? 'continue' : undefined);
}
