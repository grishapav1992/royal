import type { ExpansionAction, ExpansionSession, ExpansionView } from './casinoExpansion';
import { studioSamePayload } from './studioGames';
import { MIRA_BAR_GAME, MB_RULES_VERSION, readMiraBar, validMbRulesVersion, type MiraBarResult, type MiraBarRound } from './miraBarRound';

// The client replays the record with the same rules to show the base spin, the
// shakers and every free spin of the bonus. The record alone defines the payout.
export type MiraBarView = Readonly<{ round: MiraBarRound }>;

export function miraBarExpansionView(result: MiraBarResult): ExpansionView {
  return { player: [], dealer: [], community: [], phase: 1, ended: true, message: '', actions: [], miraBar: { round: result.round } };
}

/**
 * Session without its final precision receipt: debit, state, base credit and view must match the replay.
 * The session rules version is the version of its record: accepted version 1 rounds stay valid.
 */
export function validMiraBarBaseSession(session: ExpansionSession): boolean {
  if (session.gameId !== MIRA_BAR_GAME || !validMbRulesVersion(session.rulesVersion) ||
      typeof session.id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(session.id) ||
      Object.keys(session).sort().join(',') !== 'gameId,id,returnedUnits,rulesVersion,spentUnits,stakeUnits,state,view') return false;
  try {
    const result = readMiraBar(session.view.miraBar?.round);
    return session.rulesVersion === result.round.version && session.stakeUnits === result.round.stakeUnits && session.spentUnits === result.round.stakeUnits &&
      session.state === 'settled' && session.returnedUnits === result.baseCreditUnits &&
      studioSamePayload(session.view, miraBarExpansionView(result));
  } catch {
    return false;
  }
}

/**
 * A reply to a start must carry the newest Mira Bar session for that stake; the game has no moves.
 * A newly accepted start uses the current rules; a replayed operation keeps the rules it was accepted under.
 */
export function validMiraBarReply(session: ExpansionSession, op: ExpansionAction, replayed: boolean, sessions: ExpansionSession[]): boolean {
  if (op.gameId !== MIRA_BAR_GAME) return true;
  const latest = sessions.find(s => s.gameId === MIRA_BAR_GAME);
  if (op.action !== 'start' || !session.view.miraBar || !latest || (latest.id === session.id ? !studioSamePayload(latest, session) : !replayed)) return false;
  return session.id === op.id && session.stakeUnits === op.stakeUnits && (replayed || session.rulesVersion === MB_RULES_VERSION);
}
