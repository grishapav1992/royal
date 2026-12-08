import type { ExpansionAction, ExpansionSession, ExpansionView } from './casinoExpansion';
import { studioSamePayload } from './studioGames';
import { THUNDER_GAME, TH_RULES_VERSION, readThunder, type ThunderResult, type ThunderRound } from './thunderHallRound';

// The client replays the record with the same rules to show every field, tumble and free spin.
export type ThunderView = Readonly<{ round: ThunderRound; revision: number }>;

export function thunderExpansionView(result: ThunderResult): ExpansionView {
  return {
    player: [], dealer: [], community: [],
    phase: result.revision, ended: result.ended, message: '',
    thunderHall: { round: result.round, revision: result.revision },
    actions: [],
  };
}

/** Session without its final precision receipt: debit, state, base credit and view must match the replay. */
export function validThunderBaseSession(session: ExpansionSession): boolean {
  if (session.gameId !== THUNDER_GAME || session.rulesVersion !== TH_RULES_VERSION ||
      typeof session.id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(session.id) ||
      Object.keys(session).sort().join(',') !== 'gameId,id,returnedUnits,rulesVersion,spentUnits,stakeUnits,state,view') return false;
  try {
    const result = readThunder(session.view.thunderHall?.round);
    return session.stakeUnits === result.round.stakeUnits && session.spentUnits === result.round.priceUnits &&
      session.state === 'settled' && session.returnedUnits === result.baseCreditUnits &&
      studioSamePayload(session.view, thunderExpansionView(result));
  } catch {
    return false;
  }
}

/** Reply to a start: the same stake and mode, a settled round, and the latest session of the game. */
export function validThunderReply(session: ExpansionSession, op: ExpansionAction, replayed: boolean, sessions: ExpansionSession[]): boolean {
  if (op.gameId !== THUNDER_GAME) return true;
  const view = session.view.thunderHall;
  const latest = sessions.find(s => s.gameId === THUNDER_GAME);
  if (op.action !== 'start' || !view || !latest || (latest.id === session.id ? !studioSamePayload(latest, session) : !replayed)) return false;
  return session.stakeUnits === op.stakeUnits && 'thunderHall' in op.settings && view.round.mode === op.settings.thunderHall.mode
    && view.revision === 1 && session.state === 'settled';
}
