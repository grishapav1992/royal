// Player payouts of the own crypto gateway: what the wallet shows. The payment service builds it (server/chain-gateway/payouts.ts).
// Amounts are ledger units (six decimals of USD) as decimal strings; one unit pays one coin unit of the chosen token, without a fee.

/** queued shows as processing: approved, waiting for its turn or for money in the casino wallet. */
export type ChainPayoutPlayerState = 'checking' | 'approval' | 'processing' | 'sending' | 'sent' | 'done' | 'rejected' | 'cancelled' | 'failed';
export type ChainPayoutView = { id: string; network: string; networkName: string; token: 'USDC' | 'USDT'; address: string; units: string;
  state: ChainPayoutPlayerState; text: string; cancellable: boolean; txHash: string | null; createdAt: number; endedAt: number | null };
/**
 * A network open for payouts to this player, with the limits of a request and what is left of the player's 24 hours. dailyWithdrawals: how
 * many withdrawals fit in any 24 hours; absent from an older payment service.
 */
export type ChainPayoutNetworkView = { id: string; name: string; tokens: ('USDC' | 'USDT')[]; minUnits: string; maxUnits: string;
  dailyUnits: string; leftUnits: string; dailyWithdrawals?: number; withdrawalsLeft?: number; manualApproval?: boolean;
  /** A test network: its coins are worth nothing, and the cashier says so. */
  test?: boolean;
  /** The one wallet all deposits of the player came from; the form offers it. Absent when there are more of them or it is not known. */
  depositSender?: string;
  /** Not for this player now: the money goes out by the network it came in by, and that one can pay (ChainPayouts.reading). Absent when offered. */
  offered?: false };
/**
 * The most the player can really receive on the network in 24 hours, in whole cents: the daily amount, or fewer withdrawals at their
 * maximum. Null when the number of withdrawals is not known or the network pays nothing now (the maximum fell below the minimum).
 */
export function payoutDayUnits(network: ChainPayoutNetworkView): bigint | null {
  if (!network.dailyWithdrawals || BigInt(network.maxUnits) < BigInt(network.minUnits)) return null;
  const byCount = BigInt(network.maxUnits) * BigInt(network.dailyWithdrawals), daily = BigInt(network.dailyUnits);
  const day = (byCount < daily ? byCount : daily) / 10_000n * 10_000n;
  return day > 0n ? day : null;
}
/** What a withdrawal would leave on the balance, and how to ask instead to get all of it; advise 'wait': no amount of now helps. */
export type PayoutLeftover = { restUnits: bigint } & ({ advise: 'all' | 'split'; units: bigint } | { advise: 'wait' });
/**
 * A withdrawal that leaves less than the smallest one locks the rest until the balance grows. Null when nothing is locked, or when the amount
 * is not a valid request anyway. The advice is everything at once when one withdrawal may take it, else a smaller sum that leaves the
 * smallest withdrawal for the next one. Less than a cent is not worth a word.
 */
export function payoutLeftover(network: ChainPayoutNetworkView, balance: bigint, amount: bigint): PayoutLeftover | null {
  const least = BigInt(network.minUnits), left = BigInt(network.leftUnits), largest = BigInt(network.maxUnits) < left ? BigInt(network.maxUnits) : left;
  const restUnits = balance - amount;
  if (amount < least || amount > largest || restUnits < 10_000n || restUnits >= least) return null;
  if (balance <= largest) return { restUnits, advise: 'all', units: balance };
  const units = (balance - least) / 10_000n * 10_000n;
  return units >= least ? { restUnits, advise: 'split', units } : { restUnits, advise: 'wait' };
}
export type ChainPayoutsSnapshot = { enabled: boolean; networks: ChainPayoutNetworkView[]; payouts: ChainPayoutView[] };
/** The answer to «Не отправлять заявку»: the request id is void and never makes a payout, or the request had already made this payout. */
export type ChainPayoutVoid = { voided: true; payout: null } | { voided: false; payout: ChainPayoutView };

export const CHAIN_PAYOUT_TEXT: Record<ChainPayoutPlayerState, string> = {
  checking: 'Проверяем адрес получателя.',
  approval: 'Вывод ждёт проверки администратором.',
  processing: 'Вывод в очереди на отправку.',
  sending: 'Отправляем перевод.',
  sent: 'Перевод в сети, ждём подтверждения.',
  done: 'Перевод выполнен.',
  rejected: 'Вывод отклонён, деньги вернулись на баланс.',
  cancelled: 'Вывод отменён, деньги вернулись на баланс.',
  failed: 'Перевод не прошёл, деньги вернулись на баланс.',
};
/**
 * A queued payout that would need money of a recent deposit credited before its final confirmation (owner decision of 17.12.2026): it waits
 * with its reserve and goes on by itself once that deposit is final. The English texts are in src/i18n/cashierEn.ts.
 */
export const CHAIN_PAYOUT_DEPOSIT_WAIT_TEXT = 'Вывод ждёт окончательного подтверждения недавнего пополнения: обычно до получаса, иногда дольше. Потом вывод уйдёт сам.';
/**
 * The cashier's rule on when a transfer is credited on a network (creditAt of the player's snapshot; absent: finalized), in Russian, each
 * line translated where it is shown (src/i18n/cashierEn.ts). A network that credits at the safe block adds that a withdrawal of a fresh
 * deposit may wait for its final confirmation.
 */
export function chainCreditRules(creditAt: 'safe' | 'finalized' | undefined): string[] {
  return creditAt === 'safe' ? ['Зачисление обычно занимает несколько минут после того, как сеть подтвердит перевод. Иногда до часа.',
    'Вывод денег только что зачисленного пополнения может подождать его окончательного подтверждения, примерно до получаса.']
    : ['Зачисление идёт после окончательного подтверждения в сети, обычно от нескольких минут до часа.'];
}
/**
 * The same payout while that money waits for the administrator (a deposit that left the chain after a rollback, or one of a network no
 * longer served): no time is promised, the wording is neutral.
 */
export const CHAIN_PAYOUT_DEPOSIT_REVIEW_TEXT = 'Вывод на проверке. Если нужна помощь, обратись в поддержку.';
/** The same while a deposit the chain dropped is under review: the owner either lets the payout go or writes the deposit off. */
export const CHAIN_PAYOUT_DEPOSIT_LOST_TEXT = 'Вывод остановлен: сеть отменила твоё недавнее пополнение. Администратор проверяет его, решение появится здесь.';
/** A payout cancelled by that write-off (end reason deposit): its money returned, and the deposit with what was won on it was debited. */
export const CHAIN_PAYOUT_DEPOSIT_CANCELLED_TEXT = 'Вывод отменён: сеть отменила твоё пополнение, эти деньги остались у тебя в кошельке. '
  + 'То, что осталось на балансе, можно вывести новой заявкой.';
