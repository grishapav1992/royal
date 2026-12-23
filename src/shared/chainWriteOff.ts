// The write-off of a credited deposit that disappeared from the chain (docs/crypto-gateway.md, «Списание пропавшего пополнения»).
// One action of the owner: the player's withdrawals that need the money are cancelled, the money is debited and the review is closed.
// The payment service knows the deposit, the cashier and the withdrawals (WriteOffView), the game server knows the games (WriteOffGames).
// Both the calculation the owner sees and the one that is carried out come from writeOffPlan. Amounts are ledger units (six decimals).

/**
 * Automatic write-off (owner decision of 20.12.2026): a credited deposit both providers no longer show is written off without the owner,
 * when nothing is to choose, AUTO_WRITE_OFF_AFTER_MS after it was found lost. The game server asks for the due ones every minute
 * (server/cash/autoWriteOff.ts), the payment service checks them again before it debits (server/chain-gateway/writeoff.ts).
 * The author of these write-offs: no account has this id, and the payment service accepts it for the automatic write-off only.
 */
export const CHAIN_AUTO_ACTOR = '00000000-0000-4000-8000-000000000000';
/** Time for the owner to look at a lost deposit first: closed by him meanwhile, it is not written off. */
export const AUTO_WRITE_OFF_AFTER_MS = 30 * 60_000;
/**
 * More lost deposits than this on one network within the day before one and the wait after it: none of them is written off by itself.
 * A real rollback of a final block is rare; many at once tell of the providers or the settings, and the owner looks at each.
 */
export const AUTO_WRITE_OFF_BURST = 3;
/** Refused automatic attempts after which a deposit waits for the owner. */
export const AUTO_WRITE_OFF_TRIES = 3;
/**
 * Not written off this long after it was due (a player always in a round, money on its way, a service without answers, a game server that
 * was down): the deposit waits for the owner, and an attempt still open is refused from then on.
 */
export const AUTO_WRITE_OFF_LATE_MS = 2 * 60 * 60_000;
/** The reason saved with an automatic write-off. */
export const AUTO_WRITE_OFF_REASON = 'Перевода в сети нет, списано автоматически';
/**
 * Why a lost deposit waits for the owner: choice, own money of the player and winnings; failed, AUTO_WRITE_OFF_TRIES refusals; late, not
 * written off within AUTO_WRITE_OFF_LATE_MS after it was due.
 */
export type AutoWriteOffLeft = 'choice' | 'failed' | 'late';
export const AUTO_WRITE_OFF_LEFT: AutoWriteOffLeft[] = ['choice', 'failed', 'late'];
/** A due lost deposit; late: AUTO_WRITE_OFF_LATE_MS have passed since it was due. */
export type AutoWriteOffDue = { depositId: string; playerId: string; late: boolean };

/** all: the deposit and everything won in the games after it. deposit: only the deposit, what was won stays with the player. */
export type WriteOffMode = 'all' | 'deposit';
export const WRITE_OFF_MODES: WriteOffMode[] = ['all', 'deposit'];

/** A withdrawal not signed yet: its money still returns. */
export type WriteOffPayout = { id: string; units: string; createdAt: number };
export type WriteOffView = { depositId: string; playerId: string; network: string; token: string; units: string; open: boolean;
  /** The command that closed the review, and what it debited (null: closed without a debit). */
  resolveId: string | null; takenUnits: string | null;
  /** The event that carried the deposit into the games; null when its money never left the cashier. */
  gamesEvent: string | null;
  availableUnits: string; payouts: WriteOffPayout[];
  /** Withdrawals already signed: this money is gone or about to be. */
  signedUnits: string;
  /** Other deposits of the player that are not final or disappeared too: their money is in the balance but not confirmed. */
  otherUnits: string;
  /** Moves between the cashier and the games the game server has not confirmed: the sums are not whole until it does. */
  moving: boolean };
/** result: what the player won (above zero) or lost (below zero) in the games since the deposit arrived there. */
export type WriteOffGames = { units: bigint; result: bigint };
export const NO_GAMES: WriteOffGames = { units: 0n, result: 0n };

export type WriteOffSum = { goal: bigint; take: bigint; left: bigint; cancel: WriteOffPayout[] };
export type WriteOffPlan = { units: bigint; result: bigint; own: bigint; total: bigint; games: bigint; available: bigint; inPayouts: bigint;
  signed: bigint; other: bigint; all: WriteOffSum; deposit: WriteOffSum;
  /** The player has own money and won: what is won with which money cannot be told, so the owner chooses between all and deposit. */
  choice: boolean };

const most = (a: bigint, b: bigint) => a > b ? a : b, least = (a: bigint, b: bigint) => a < b ? a : b;

/** The withdrawals to cancel for `missing` more units in the cashier: the newest first, as few as possible. */
export function writeOffPayouts(payouts: WriteOffPayout[], missing: bigint): WriteOffPayout[] {
  const cancel: WriteOffPayout[] = [];
  for (const payout of [...payouts].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))) {
    if (missing <= 0n) break;
    cancel.push(payout); missing -= BigInt(payout.units);
  }
  return cancel;
}

/**
 * What the write-off takes. The deposit never existed, so it goes whole; what was won after it goes too (mode all), what was lost does not
 * come back. Never more than the player has now: what is lost stays lost, the casino received no money for it and pays none out.
 */
export function writeOffPlan(view: WriteOffView, games: WriteOffGames): WriteOffPlan {
  const units = BigInt(view.units), available = BigInt(view.availableUnits), other = BigInt(view.otherUnits);
  const inPayouts = view.payouts.reduce((sum, payout) => sum + BigInt(payout.units), 0n), total = games.units + available + inPayouts;
  const sum = (goal: bigint): WriteOffSum => {
    const take = least(goal, total);
    // The games give first, then the cashier; a withdrawal is cancelled only for what both do not have.
    return { goal, take, left: total - take, cancel: writeOffPayouts(view.payouts, take - games.units - available) };
  };
  const all = sum(units + most(games.result, 0n)), deposit = sum(units);
  return { units, result: games.result, own: most(total - units - games.result - other, 0n), total, games: games.units, available, inPayouts,
    signed: BigInt(view.signedUnits), other, all, deposit, choice: all.take > deposit.take && all.left > other };
}

/** The calculation as the cabinet receives it. */
export type WriteOffSumView = { takeUnits: string; leftUnits: string; cancel: WriteOffPayout[] };
export type WriteOffCalculation = { depositId: string; playerId: string; token: string; units: string; resultUnits: string; ownUnits: string;
  totalUnits: string; gamesUnits: string; inPayoutsUnits: string; signedUnits: string; otherUnits: string; all: WriteOffSumView; deposit: WriteOffSumView;
  choice: boolean };
export function writeOffCalculation(view: WriteOffView, games: WriteOffGames): WriteOffCalculation {
  const plan = writeOffPlan(view, games), sum = (s: WriteOffSum): WriteOffSumView => ({ takeUnits: String(s.take), leftUnits: String(s.left), cancel: s.cancel });
  return { depositId: view.depositId, playerId: view.playerId, token: view.token, units: view.units, resultUnits: String(plan.result), ownUnits: String(plan.own),
    totalUnits: String(plan.total), gamesUnits: String(plan.games), inPayoutsUnits: String(plan.inPayouts), signedUnits: view.signedUnits,
    otherUnits: view.otherUnits, all: sum(plan.all), deposit: sum(plan.deposit), choice: plan.choice };
}
