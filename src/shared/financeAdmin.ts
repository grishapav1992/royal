export type FinanceSource = 'payments' | 'mainnet';
/** nile: the journal the qualification of the games still counts on (server/finance/nile-play-ledger.ts); the cabinet does not offer it. */
export type FinanceJournal = FinanceSource | 'nile';
export type FinanceKind = 'deposit' | 'withdrawal' | 'game' | 'adjustment' | 'capital' | 'purchase';
export type FinanceStatus = 'finished' | 'pending' | 'review' | 'failed';
export type FinanceFilters = {
  from?: number; to?: number; playerIds?: string[]; game?: string; mode?: 'house' | 'pvp'; kind?: FinanceKind;
  status?: FinanceStatus; minUnits?: string; maxUnits?: string; page: number; size: number;
};
export type FinanceOperation = {
  id: string; playerId: string; opponentId: string; kind: FinanceKind; mode: string; game: string; roundId: string;
  status: FinanceStatus; providerStatus: string; amountUnits: string; deltaUnits: string; stakeUnits: string;
  payoutUnits: string; txId: string; currency: string; address: string; createdAt: number | null;
  /** The network of a deposit or a payout of the cashier; absent for everything else and from an older payment service. */
  network?: string;
  actorId: string; reason: string; feeUnits:string; playerName?: string; playerEmail?: string; opponentName?:string; actorName?: string; blocked?: boolean;
};
export type FinanceTotals = { count: number; rounds:number; deposits: string; withdrawals: string; stakes: string; payouts: string;
  ggr: string; adjustments: string; fees:string; purchases:string; pending: number; undated: number };
export type FinanceGroup = { id: string; count: number; rounds:number; deposits: string; withdrawals: string; stakes: string;
  payouts: string; ggr: string; adjustments: string; fees:string; purchases:string; name?: string; email?: string; blocked?: boolean; level?: number };
export type FinanceBalances = { players: string; reserved: string; treasury: string | null; house: string | null;
  checkedAt: number | null; note?: string;
  /** Money of the cashier in the casino games: the part of players that is in the games now, and what the casino won there so far. */
  games?: string; gamesResult?: string;
  /** Credited deposits the network has not confirmed yet: money of the players already, but not yet of the treasury. Absent when there are none. */
  waiting?: string };
export type FinanceReport = {
  source: FinanceJournal; environment: 'real' | 'test'; enabled: boolean; generatedAt: number;
  balances: FinanceBalances; totals: FinanceTotals; rows: FinanceOperation[]; players: FinanceGroup[];
  games: FinanceGroup[]; playerCount: number; gameCount: number; page: number; size: number;
  /** The totals, games and players include the casino games played with the money of the cashier; the list of operations does not. */
  cashPlay?: true;
  /** games: the part of available that is in the casino games now. */
  wallets: Record<string,{available:string;reserved:string;games?:string}>; days: {date:string;deposits:string;withdrawals:string;ggr:string}[];
};
export type FinanceAdjustment = { id: string; actorId: string; playerId: string; deltaUnits: string; reason: string; createdAt: number };
export const FINANCE_SOURCES: Record<FinanceSource, string> = {
  payments: 'Касса · своя платёжная система', mainnet: 'Архив · прямой USDT',
};
export const FINANCE_KINDS: Record<FinanceKind, string> = {
  deposit: 'Пополнение', withdrawal: 'Вывод', game: 'Игра', adjustment: 'Корректировка', capital: 'Резерв казино',purchase:'Покупка',
};
export const FINANCE_STATUSES: Record<FinanceStatus, string> = {
  finished: 'Завершено', pending: 'В обработке', review: 'Требует проверки', failed: 'Отменено / ошибка',
};
