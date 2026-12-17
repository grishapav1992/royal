import type { GameHostV1 } from '../../src/modules/GameHostContract';
import { DEFAULT_GAME_STAKE, GAME_STAKE_UNITS, gameStakeMaximum, parseGameStake } from '../../src/shared/gameStakes';
import { precisionBaseSession } from '../../src/shared/roundPrecision';
import { THUNDER_GAME, TH_RULES_VERSION, thunderPrice } from '../../src/shared/thunderHallRound';
import type { ThMode } from '../../src/shared/thunderHallMath';
import type { ThunderView } from '../../src/shared/thunderHallTransport';
import { canRecoverOperation } from '../../src/ui/operationFeedback';
import type { NewExpansionAction } from '../../src/wallet/ExpansionClient';
import { thunderStory, type ThStory } from './story';

type Host = Pick<GameHostV1, 'manualStakes' | 'expansionClient' | 'demoWallet' | 'walletCoins' | 'riskStakeMaximum'>;

/** What the player may do now. Only `ready` accepts a new paid round. */
export type ThStatus = 'signed-out' | 'busy' | 'blocked' | 'recover' | 'sync-required' | 'unsupported' | 'ready';

export type ThRoundView = Readonly<{ id: string; stakeUnits: string; spentUnits: string; returnedUnits: string; story: ThStory }>;
export type ThSnapshot = Readonly<{ status: ThStatus; round: ThRoundView | null; balanceLabel: string | null; balanceCents: bigint | null; error: string | null }>;
export type ThunderServices = ReturnType<typeof createThunderServices>;

/**
 * «Чертог грома» uses the shared expansion wallet directly. One paid start settles the whole round,
 * the paid spin and every free spin, so there are no moves. Everything shown is replayed from the confirmed record.
 */
export function createThunderServices(host: Host) {
  const { expansionClient: client, demoWallet: wallet, walletCoins } = host;
  if (host.manualStakes !== 1) throw Error('Thunder Hall requires the shared editable stakes contract');
  const gameMaximum = gameStakeMaximum(THUNDER_GAME);
  // Лимит казино может быть ниже общего предела ставки: тогда большие суммы не предлагаются и не принимаются.
  const maximum = () => { const limit = host.riskStakeMaximum?.(THUNDER_GAME); return limit !== undefined && limit >= 10 ? Math.min(gameMaximum, limit) : gameMaximum; };
  const parse = (draft: string) => parseGameStake(draft, maximum());
  const currentAccount = () => client.accountId !== null && client.accountId === wallet.accountId;
  const walletBlocked = () => wallet.busy || !!wallet.pending || wallet.hasExternalBusy('expansion');
  // Replaying a record is pure but not free: keep the last one per session.
  let cached: { key: string; round: ThRoundView } | undefined;

  function project(): { round: ThRoundView | null; valid: boolean } {
    const session = client.sessions.find(saved => saved.gameId === THUNDER_GAME);
    if (!session) return { round: null, valid: true };
    const view = session.view.thunderHall as ThunderView | undefined;
    if (session.rulesVersion !== TH_RULES_VERSION || !view || session.state !== 'settled') return { round: null, valid: false };
    const key = `${session.id}:${session.returnedUnits}`;
    if (cached?.key === key) return { round: cached.round, valid: true };
    try {
      const story = thunderStory(view.round), base = precisionBaseSession(session);
      if (!base || story.stakeUnits !== session.stakeUnits || story.priceUnits !== session.spentUnits || story.baseCreditUnits !== base.returnedUnits) return { round: null, valid: false };
      const round: ThRoundView = { id: session.id, stakeUnits: session.stakeUnits, spentUnits: session.spentUnits, returnedUnits: session.returnedUnits, story };
      cached = { key, round };
      return { round, valid: true };
    } catch { return { round: null, valid: false }; }
  }

  function read(): ThSnapshot {
    if (!currentAccount()) return { status: 'signed-out', round: null, balanceLabel: null, balanceCents: null, error: null };
    const { round, valid } = project();
    const balance = (wallet.wallet ?? client.wallet)?.balance;
    let status: ThStatus;
    if (client.busy || client.loading) status = 'busy';
    else if (walletBlocked() || (client.pending && client.pending.gameId !== THUNDER_GAME)) status = 'blocked';
    else if (canRecoverOperation(client)) status = 'recover';
    else if (!client.wallet) status = 'sync-required';
    else if (!valid) status = 'unsupported';
    else status = 'ready';
    return { status, round, balanceLabel: balance === undefined ? null : walletCoins(balance),
      balanceCents: balance === undefined ? null : BigInt(Math.round(balance * 100)), error: client.error || null };
  }

  /** Sends one start and returns the confirmed round only if this exact operation was accepted. */
  async function submit(action: NewExpansionAction): Promise<ThRoundView | null> {
    const account = client.accountId;
    let accountChanged = false;
    const watch = () => { if (client.accountId !== account) accountChanged = true; };
    client.addEventListener('change', watch);
    try {
      const request = client.act(action);
      const operation = client.pending;
      await request;
      if (accountChanged || !currentAccount() || client.accountId !== account || !operation
        || operation.gameId !== THUNDER_GAME || operation.action !== 'start' || client.pending?.id === operation.id) return null;
      const round = read().round;
      return round?.id === operation.id ? round : null;
    } finally { client.removeEventListener('change', watch); }
  }

  return {
    stakes: { defaultCents: DEFAULT_GAME_STAKE, get presetsCents() { const top = maximum(); return GAME_STAKE_UNITS.filter(cents => Number(cents) <= top); }, get maximumCents() { return String(maximum()); }, parse },
    /** The complete price of one round in cents: the stake, the double chance price or the bonus purchase. */
    price: (mode: ThMode, stakeUnits: string) => thunderPrice(mode, stakeUnits),
    read,
    /** Balance text for an amount in cents, in the host's format. */
    balanceText: (cents: bigint) => walletCoins(Number(cents) / 100),
    subscribe(change: () => void) {
      const listener = () => change();
      client.addEventListener('change', listener);
      wallet.addEventListener('change', listener);
      return () => { client.removeEventListener('change', listener); wallet.removeEventListener('change', listener); };
    },
    account: () => client.accountId,
    /** One paid round at its complete price. Every tumble and free spin is included; nothing is charged later. */
    async start(draft: string, mode: ThMode) {
      const stakeUnits = parse(draft);
      if (stakeUnits === undefined || read().status !== 'ready') throw Error('Thunder Hall start is unavailable');
      return submit({ gameId: THUNDER_GAME, action: 'start', stakeUnits, settings: { thunderHall: { mode } } });
    },
    async recover() { if (read().status !== 'recover') throw Error('No recoverable Thunder Hall operation'); await client.retry(); },
    async refresh() { if (currentAccount()) await client.refresh(); },
  };
}
