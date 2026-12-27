import type { GameHostV1 } from '../../src/modules/GameHostContract';
import type { NewExpansionAction } from '../../src/wallet/ExpansionClient';
import type { ExpansionSession } from '../../src/shared/casinoExpansion';
import { DEFAULT_GAME_STAKE, GAME_STAKE_UNITS, gameStakeMaximum, parseGameStake } from '../../src/shared/gameStakes';
import { DEAD_OR_GOLD_GAME as gameId, DG_SHOOT, deadOrGoldPrice } from '../../src/shared/deadOrGoldRound';
import type { DgMode } from '../../src/shared/deadOrGoldMath';
import { precisionBaseSession } from '../../src/shared/roundPrecision';
import { canRecoverOperation } from '../../src/ui/operationFeedback';
import { presentRound, type Story } from './story';

type Host = Pick<GameHostV1,'manualStakes'|'expansionClient'|'demoWallet'|'riskStakeMaximum'|'walletCoins'>;
export type Status = 'signed-out'|'busy'|'blocked'|'recover'|'sync-required'|'unsupported'|'ready'|'vault';
export type Services = ReturnType<typeof createServices>;

export function createServices(host: Host) {
  const { expansionClient: client, demoWallet: wallet } = host;
  const account = () => client.accountId && client.accountId === wallet.accountId ? client.accountId : null;
  const maximum = () => {
    const limit = host.riskStakeMaximum?.(gameId), upper = gameStakeMaximum(gameId);
    return limit !== undefined && Number.isSafeInteger(limit) && limit >= 10 ? Math.min(upper, limit) : upper;
  };
  const presets = () => GAME_STAKE_UNITS.filter(n => Number(n) <= maximum());
  let cached: { source: string; story: Story } | undefined;

  function project(session: ExpansionSession) {
    const source = JSON.stringify(session);
    if (cached?.source === source) return cached.story;
    // The base replay uses the pre-rounding floor. Only the receipt tells us
    // how many cents were actually credited to the player's wallet.
    const base = precisionBaseSession(session);
    if (!base || (session.state === 'settled') !== !!session.precision) throw Error('Invalid settlement');
    const story = presentRound(base, session.returnedUnits);
    cached = { source, story };
    return story;
  }

  function read() {
    const current = account(), balance = current ? (wallet.wallet ?? client.wallet)?.balance : undefined;
    const session = current ? client.sessions.find(s => s.gameId === gameId) : undefined;
    let story: Story | null = null, status: Status;
    try {
      if (session) story = project(session);
      if (!current) status = 'signed-out';
      else if (client.busy || client.loading) status = 'busy';
      else if (wallet.busy || wallet.pending || wallet.hasExternalBusy('expansion') ||
               (client.pending && client.pending.gameId !== gameId)) status = 'blocked';
      else if (canRecoverOperation(client)) status = 'recover';
      else if (!client.wallet) status = 'sync-required';
      else status = story && !story.ended ? 'vault' : 'ready';
    } catch { status = 'unsupported'; }
    return { status, story, error: current ? client.error : '', balance: balance === undefined ? null : host.walletCoins(balance) };
  }

  async function submit(action: NewExpansionAction | 'retry') {
    const user = account();
    let changed = false;
    const watch = () => { if (account() !== user) changed = true; };
    client.addEventListener('change', watch);
    wallet.addEventListener('change', watch);
    try {
      const job = action === 'retry' ? client.retry() : client.act(action);
      const op = client.pending;
      await job;
      if (changed || user !== account() || !op || op.gameId !== gameId || client.pending) return null;
      const story = read().story;
      if (op.action === 'start') return story?.id === op.id ? story : null;
      return story?.id === op.sessionId && op.revision !== undefined && story.revision > op.revision &&
        story.round.shots[op.revision - 1]?.index === op.picks?.[0] ? story : null;
    } finally {
      client.removeEventListener('change', watch);
      wallet.removeEventListener('change', watch);
    }
  }

  return {
    read, account, maximum, presets, defaultStake: DEFAULT_GAME_STAKE, price: deadOrGoldPrice,
    parse: (draft: string) => parseGameStake(draft, maximum()),
    subscribe(change: () => void) {
      client.addEventListener('change', change);
      wallet.addEventListener('change', change);
      return () => { client.removeEventListener('change', change); wallet.removeEventListener('change', change); };
    },
    async start(mode: DgMode, stakeUnits: string) {
      if (read().status !== 'ready' || !/^\d+$/.test(stakeUnits) || Number(stakeUnits) > maximum()) return null;
      deadOrGoldPrice(mode, stakeUnits);
      return submit({ gameId, action: 'start', stakeUnits, settings: { deadOrGold: { mode } } });
    },
    async shoot(expected: Story, index: number) {
      const { status, story } = read();
      if (status !== 'vault' || !story || story.id !== expected.id || story.revision !== expected.revision ||
          !Number.isInteger(index) || index < 0 || index >= 12 || story.round.shots.some(s => s.index === index)) return null;
      return submit({ gameId, action: 'move', sessionId: story.id, revision: story.revision, move: DG_SHOOT, picks: [index] });
    },
    async retry() { return read().status === 'recover' ? submit('retry') : null; },
    async refresh() { if (account() && !client.busy && !client.pending) await client.refresh(); },
  };
}
