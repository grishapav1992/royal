// Player payouts of the own crypto gateway: what the wallet shows. The payment service builds it (server/chain-gateway/payouts.ts).
// Amounts are ledger units (six decimals of USD) as decimal strings; one unit pays one coin unit of the chosen token, without a fee.

/** queued shows as processing: approved, waiting for its turn or for money in the casino wallet. */
export type ChainPayoutPlayerState = 'checking' | 'approval' | 'processing' | 'sending' | 'sent' | 'done' | 'rejected' | 'cancelled' | 'failed';
export type ChainPayoutView = { id: string; network: string; networkName: string; token: 'USDC' | 'USDT'; address: string; units: string;
  state: ChainPayoutPlayerState; text: string; cancellable: boolean; txHash: string | null; createdAt: number; endedAt: number | null };
/** A network open for payouts to this player, with the limits of a request and what is left of the player's 24 hours. */
export type ChainPayoutNetworkView = { id: string; name: string; tokens: ('USDC' | 'USDT')[]; minUnits: string; maxUnits: string;
  dailyUnits: string; leftUnits: string; withdrawalsLeft?: number; manualApproval?: boolean };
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
