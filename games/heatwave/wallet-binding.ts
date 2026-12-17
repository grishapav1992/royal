import type { GameHostV1 } from '../../src/modules/GameHostContract';
import { DEFAULT_GAME_STAKE, GAME_STAKE_UNITS, gameStakeMaximum, parseGameStake } from '../../src/shared/gameStakes';
import type { HwMode } from '../../src/shared/heatwaveMath';
import {
  HEATWAVE_GAME, HW_MOVE_CONTINUE, HW_MOVE_CREW, HW_MOVE_LEAVE, HW_RULES_VERSION, heatwavePrice, readHeatwave,
  type HeatwaveResult,
} from '../../src/shared/heatwaveRound';
import type { HeatwaveView } from '../../src/shared/heatwaveTransport';
import { canRecoverOperation } from '../../src/ui/operationFeedback';
import type { NewExpansionAction } from '../../src/wallet/ExpansionClient';

type Host = Pick<GameHostV1, 'manualStakes' | 'expansionClient' | 'demoWallet' | 'walletCoins' | 'riskStakeMaximum'>;

/** What the player may do now. Only `ready` accepts a new paid round. */
export type HwStatus = 'signed-out' | 'busy' | 'blocked' | 'recover' | 'sync-required' | 'unsupported' | 'ready' | 'crew' | 'decision';

export type HwRound = Readonly<{
  id: string;
  state: 'active' | 'settled';
  stakeUnits: string;
  spentUnits: string;
  returnedUnits: string;
  revision: number;
  result: HeatwaveResult;
}>;

export type HwSnapshot = Readonly<{ status: HwStatus; round: HwRound | null; balanceLabel: string | null; error: string | null }>;

export type HeatwaveServices = ReturnType<typeof createHeatwaveServices>;

/**
 * HEATWAVE uses the shared expansion wallet directly: four paid modes with different complete prices,
 * then free moves (crew, leave, continue). Every outcome is replayed from the confirmed server record.
 */
export function createHeatwaveServices(host: Host) {
  const { expansionClient: client, demoWallet: wallet, walletCoins } = host;
  if (host.manualStakes !== 1) throw Error('HEATWAVE requires the shared editable stakes contract');
  const gameMaximum = gameStakeMaximum(HEATWAVE_GAME);
  // Лимит казино может быть ниже общего предела ставки: тогда большие суммы не предлагаются и не принимаются.
  const maximum = () => { const limit = host.riskStakeMaximum?.(HEATWAVE_GAME); return limit !== undefined && limit >= 10 ? Math.min(gameMaximum, limit) : gameMaximum; };
  const parse = (draft: string) => parseGameStake(draft, maximum());
  const currentAccount = () => client.accountId !== null && client.accountId === wallet.accountId;
  const walletBlocked = () => wallet.busy || !!wallet.pending || wallet.hasExternalBusy('expansion');
  // Replaying a record is pure but not free: keep the last one per session and revision.
  let cached: { key: string; round: HwRound } | undefined;

  function project(): { round: HwRound | null; valid: boolean } {
    const session = client.sessions.find(saved => saved.gameId === HEATWAVE_GAME);
    if (!session) return { round: null, valid: true };
    const view = session.view.heatwave as HeatwaveView | undefined;
    if (session.rulesVersion !== HW_RULES_VERSION || !view) return { round: null, valid: false };
    const key = `${session.id}:${view.revision}:${session.state}:${session.returnedUnits}`;
    if (cached?.key === key) return { round: cached.round, valid: true };
    try {
      const result = readHeatwave(view.round);
      if (result.revision !== view.revision || result.phase !== view.phase) return { round: null, valid: false };
      const round: HwRound = { id: session.id, state: session.state === 'settled' ? 'settled' : 'active', stakeUnits: session.stakeUnits,
        spentUnits: session.spentUnits, returnedUnits: session.returnedUnits, revision: view.revision, result };
      cached = { key, round };
      return { round, valid: true };
    } catch { return { round: null, valid: false }; }
  }

  function read(): HwSnapshot {
    if (!currentAccount()) return { status: 'signed-out', round: null, balanceLabel: null, error: null };
    const { round, valid } = project();
    const balance = (wallet.wallet ?? client.wallet)?.balance;
    let status: HwStatus;
    if (client.busy || client.loading) status = 'busy';
    else if (walletBlocked() || (client.pending && client.pending.gameId !== HEATWAVE_GAME)) status = 'blocked';
    else if (canRecoverOperation(client)) status = 'recover';
    else if (!client.wallet) status = 'sync-required';
    else if (!valid) status = 'unsupported';
    else if (round?.state === 'active') status = round.result.phase === 'crew' ? 'crew' : round.result.phase === 'decision' ? 'decision' : 'unsupported';
    else status = 'ready';
    return { status, round, balanceLabel: balance === undefined ? null : walletCoins(balance), error: client.error || null };
  }

  /** Sends one operation and returns the confirmed round only if this exact operation was accepted. */
  async function submit(action: NewExpansionAction): Promise<HwRound | null> {
    const account = client.accountId;
    let accountChanged = false;
    const watch = () => { if (client.accountId !== account) accountChanged = true; };
    client.addEventListener('change', watch);
    try {
      const request = client.act(action);
      const operation = client.pending;
      await request;
      if (accountChanged || !currentAccount() || client.accountId !== account || !operation
        || operation.gameId !== HEATWAVE_GAME || client.pending?.id === operation.id) return null;
      const round = read().round;
      if (action.action === 'start') return operation.action === 'start' && round?.id === operation.id ? round : null;
      return action.action === 'move' && operation.action === 'move' && operation.sessionId === action.sessionId
        && operation.revision === action.revision && round?.id === action.sessionId && action.revision !== undefined
        && round.revision === action.revision + 1 ? round : null;
    } finally { client.removeEventListener('change', watch); }
  }

  function move(expected: HwRound, phase: 'crew' | 'decision', moveId: string, picks?: number[]) {
    const { status, round } = read();
    if (status !== phase || !round || round.id !== expected.id || round.revision !== expected.revision) throw Error('HEATWAVE move is unavailable');
    return submit({ gameId: HEATWAVE_GAME, action: 'move', sessionId: round.id, revision: round.revision, move: moveId, ...(picks ? { picks } : {}) });
  }

  return {
    stakes: { defaultCents: DEFAULT_GAME_STAKE, get presetsCents() { const top = maximum(); return GAME_STAKE_UNITS.filter(cents => Number(cents) <= top); }, parse },
    /** Complete price of a paid round in cents, shown before acceptance. */
    price(mode: HwMode, stakeCents: string) { return heatwavePrice(mode, stakeCents); },
    read,
    subscribe(change: () => void) {
      const listener = () => change();
      client.addEventListener('change', listener);
      wallet.addEventListener('change', listener);
      return () => { client.removeEventListener('change', listener); wallet.removeEventListener('change', listener); };
    },
    account: () => client.accountId,
    async start(mode: HwMode, draft: string) {
      const stakeUnits = parse(draft);
      if (stakeUnits === undefined || read().status !== 'ready') throw Error('HEATWAVE start is unavailable');
      return submit({ gameId: HEATWAVE_GAME, action: 'start', stakeUnits, settings: { heatwave: { mode } } });
    },
    crew(expected: HwRound, crew: number) { return move(expected, 'crew', HW_MOVE_CREW, [crew]); },
    leave(expected: HwRound) { return move(expected, 'decision', HW_MOVE_LEAVE); },
    continue(expected: HwRound) { return move(expected, 'decision', HW_MOVE_CONTINUE); },
    async recover() { if (read().status !== 'recover') throw Error('No recoverable HEATWAVE operation'); await client.retry(); },
    async refresh() { if (currentAccount()) await client.refresh(); },
  };
}
