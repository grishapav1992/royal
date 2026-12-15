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
