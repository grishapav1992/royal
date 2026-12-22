// «Деньги казино» of the cabinet: the owner takes the casino's own money out of the Safe. Shared by the payment service, the game server and
// the cabinet. Amounts are ledger units (1e-6 USD), one unit of USDC.

export type ChainCasinoState = 'signing' | 'sending' | 'mined' | 'done' | 'cancelled';
/** Why no money can be taken in a network now. */
export type ChainCasinoBlock = 'site' | 'key' | 'closed' | 'halted' | 'silent' | 'games';
export type ChainCasinoWithdrawal = {
  id: string; network: string; networkName: string; units: string; address: string; reason: string; actorId: string; actorName?: string; state: ChainCasinoState;
  /** The Safe transaction the phone signs: its number in the Safe and its hash. */
  safeNonce: number; safeHash: string;
  txHash: string | null;
  /** The network refused what was sent (reverted), or its number was taken by another transaction (lost): the money stayed, the request waits again. */
  note: 'reverted' | 'lost' | null;
  createdAt: number; sentAt: number | null; endedAt: number | null;
  /** The file of the Transaction Builder on the site of Safe, while the request waits for the signature. */
  file?: unknown;
};
export type ChainCasinoNetwork = {
  id: string; name: string; test?: boolean; token: string; safe: string;
  /** The part of the links of app.safe.global that names this network and Safe. */
  safeLink: string | null;
  block: ChainCasinoBlock | null;
  /** What can be taken now, what the Safe holds, what the payout module always leaves there; null while unknown. */
  freeUnits: string | null; safeUnits: string | null; reserveUnits: string | null;
  /** The key without rights that pays the network fee: its address, its coin and what one sending may take, in wei. */
  sender: { address: string; wei: string | null; needWei: string | null } | null;
  open: ChainCasinoWithdrawal | null;
};
export type ChainCasinoView = { networks: ChainCasinoNetwork[]; recent: ChainCasinoWithdrawal[]; total: number; generatedAt: number };

export const CHAIN_CASINO_BLOCK_TEXT: Record<ChainCasinoBlock, string> = {
  site: 'Сайт Safe не работает с этой сетью, подписать вывод негде.',
  key: 'На сервере нет ключа, который отправляет подписанный перевод.',
  closed: 'Выводы в этой сети закрыты переключателем на сервере.',
  halted: 'Сеть остановлена. Сначала разбери остановку во вкладке «Шлюз».',
  silent: 'Сеть сейчас не отвечает, свободную сумму не посчитать. Обнови через минуту.',
  games: 'Сколько игроки выиграли в играх, сейчас не проверить. Обнови через минуту.',
};
export const CHAIN_CASINO_STATE_TEXT: Record<ChainCasinoState, string> = {
  signing: 'Ждёт подписи', sending: 'Отправляется', mined: 'Отправлен, сеть подтверждает', done: 'Выведено', cancelled: 'Отменён',
};
/** What the owner may take: what the Safe holds and nobody else owns, less what the payout module always leaves there. */
export const casinoFree = (safe: bigint, own: bigint, reserve: bigint) => {
  const free = (safe < own ? safe : own) - reserve;
  return free > 0n ? free : 0n;
};
