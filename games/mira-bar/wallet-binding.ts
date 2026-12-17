import type { GameHostV1 } from '../../src/modules/GameHostContract';
import { DEFAULT_GAME_STAKE, GAME_STAKE_UNITS, gameStakeMaximum, parseGameStake } from '../../src/shared/gameStakes';
import { MIRA_BAR_GAME, validMbRulesVersion } from '../../src/shared/miraBarRound';
import type { MiraBarView } from '../../src/shared/miraBarTransport';
import { canRecoverOperation } from '../../src/ui/operationFeedback';
import type { NewExpansionAction } from '../../src/wallet/ExpansionClient';
import { miraBarStory, type MbStory } from './story';
import { precisionBaseSession } from '../../src/shared/roundPrecision';

type Host = Pick<GameHostV1, 'manualStakes' | 'expansionClient' | 'demoWallet' | 'walletCoins' | 'riskStakeMaximum'>;

/** What the player may do now. Only `ready` accepts a new paid round. */
export type MbStatus = 'signed-out' | 'busy' | 'blocked' | 'recover' | 'sync-required' | 'unsupported' | 'ready';

export type MbRoundView = Readonly<{ id: string; stakeUnits: string; spentUnits: string; returnedUnits: string; story: MbStory }>;
export type MbSnapshot = Readonly<{ status: MbStatus; round: MbRoundView | null; balanceLabel: string | null; balanceCents: bigint | null; error: string | null }>;
export type MiraBarServices = ReturnType<typeof createMiraBarServices>;

/**
 * «Бар Миры» uses the shared expansion wallet directly. One paid start settles the whole round,
 * base spin and bonus, so there are no moves. Every outcome is replayed from the confirmed record.
 */
export function createMiraBarServices(host: Host) {
  const { expansionClient: client, demoWallet: wallet, walletCoins } = host;
  if (host.manualStakes !== 1) throw Error('Mira Bar requires the shared editable stakes contract');
  const gameMaximum = gameStakeMaximum(MIRA_BAR_GAME);
  // Лимит казино может быть ниже общего предела ставки: тогда большие суммы не предлагаются и не принимаются.
  const maximum = () => { const limit = host.riskStakeMaximum?.(MIRA_BAR_GAME); return limit !== undefined && limit >= 10 ? Math.min(gameMaximum, limit) : gameMaximum; };
  const parse = (draft: string) => parseGameStake(draft, maximum());
  const currentAccount = () => client.accountId !== null && client.accountId === wallet.accountId;
  const walletBlocked = () => wallet.busy || !!wallet.pending || wallet.hasExternalBusy('expansion');
  // Replaying a record is pure but not free: keep the last one per session.
  let cached: { key: string; round: MbRoundView } | undefined;

  function project(): { round: MbRoundView | null; valid: boolean } {
    const session = client.sessions.find(saved => saved.gameId === MIRA_BAR_GAME);
    if (!session) return { round: null, valid: true };
    const view = session.view.miraBar as MiraBarView | undefined;
    // New rounds use the current rules; an accepted version 1 round is still shown under its own rules.
    if (!validMbRulesVersion(session.rulesVersion) || !view || view.round.version !== session.rulesVersion || session.state !== 'settled') return { round: null, valid: false };
    const key = `${session.id}:${session.returnedUnits}`;
    if (cached?.key === key) return { round: cached.round, valid: true };
    try {
      // The server may add the last fractional cent through its precision receipt: compare the replay with the base credit.
      const story = miraBarStory(view.round), base = precisionBaseSession(session);
      if (!base || story.stakeUnits !== session.stakeUnits || story.stakeUnits !== session.spentUnits || story.creditUnits !== base.returnedUnits) return { round: null, valid: false };
      const round: MbRoundView = { id: session.id, stakeUnits: session.stakeUnits, spentUnits: session.spentUnits, returnedUnits: session.returnedUnits, story };
      cached = { key, round };
      return { round, valid: true };
    } catch { return { round: null, valid: false }; }
  }

  function read(): MbSnapshot {
    if (!currentAccount()) return { status: 'signed-out', round: null, balanceLabel: null, balanceCents: null, error: null };
    const { round, valid } = project();
    const balance = (wallet.wallet ?? client.wallet)?.balance;
    let status: MbStatus;
    if (client.busy || client.loading) status = 'busy';
    else if (walletBlocked() || (client.pending && client.pending.gameId !== MIRA_BAR_GAME)) status = 'blocked';
    else if (canRecoverOperation(client)) status = 'recover';
    else if (!client.wallet) status = 'sync-required';
    else if (!valid) status = 'unsupported';
    else status = 'ready';
    return { status, round, balanceLabel: balance === undefined ? null : walletCoins(balance),
      balanceCents: balance === undefined ? null : BigInt(Math.round(balance * 100)), error: client.error || null };
  }

  /** Sends one start and returns the confirmed round only if this exact operation was accepted. */
  async function submit(action: NewExpansionAction): Promise<MbRoundView | null> {
    const account = client.accountId;
    let accountChanged = false;
    const watch = () => { if (client.accountId !== account) accountChanged = true; };
    client.addEventListener('change', watch);
    try {
      const request = client.act(action);
      const operation = client.pending;
      await request;
      if (accountChanged || !currentAccount() || client.accountId !== account || !operation
        || operation.gameId !== MIRA_BAR_GAME || operation.action !== 'start' || client.pending?.id === operation.id) return null;
      const round = read().round;
      return round?.id === operation.id ? round : null;
    } finally { client.removeEventListener('change', watch); }
  }

  return {
    stakes: { defaultCents: DEFAULT_GAME_STAKE, get presetsCents() { const top = maximum(); return GAME_STAKE_UNITS.filter(cents => Number(cents) <= top); }, get maximumCents() { return String(maximum()); }, parse },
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
    /** One paid round. The price is the stake: every way, the shakers and the whole bonus are included. */
    async start(draft: string) {
      const stakeUnits = parse(draft);
      if (stakeUnits === undefined || read().status !== 'ready') throw Error('Mira Bar start is unavailable');
      return submit({ gameId: MIRA_BAR_GAME, action: 'start', stakeUnits, settings: {} });
    },
    async recover() { if (read().status !== 'recover') throw Error('No recoverable Mira Bar operation'); await client.retry(); },
    async refresh() { if (currentAccount()) await client.refresh(); },
  };
}
