// «Деньги казино» of the cabinet: the owner takes the casino's own money out of the Safe. Shared by the payment service, the game server and
// the cabinet. Amounts are ledger units (1e-6 USD): the same number of coins of the network's token.

export type ChainCasinoState = 'signing' | 'sending' | 'mined' | 'done' | 'cancelled';
/** Why no money can be taken in a network now. */
export type ChainCasinoBlock = 'site' | 'key' | 'closed' | 'halted' | 'silent' | 'games';
export type ChainCasinoWithdrawal = {
  id: string; network: string; networkName: string;
  /** The symbol of the coin; absent from an older payment service, which had USDC only. */
  token?: string;
  units: string; address: string; reason: string; actorId: string; actorName?: string; state: ChainCasinoState;
  /** The Safe transaction the phone signs: its number in the Safe and its hash. */
  safeNonce: number; safeHash: string;
  txHash: string | null;
  /**
   * Why a request that was sent waits again. The network refused it (reverted) or its number was taken by another transaction of the key
   * (lost): the money stayed. The Safe already carried out an operation with the number of the request (used): this very transfer or another
   * one, so nobody may say that the money stayed.
   */
  note: 'reverted' | 'lost' | 'used' | null;
  /** Sent long ago and still not in a block. */
  late?: true;
  createdAt: number; sentAt: number | null; endedAt: number | null;
  /** The file of the Transaction Builder on the site of Safe, while the request waits for the signature. */
  file?: unknown;
  /** On TRON instead: what the wallet of the owner signs in the cabinet itself (eth_signTypedData_v4), and how many signatures are there already. */
  typedData?: unknown; signedBy?: number;
  /** Until when a signature can still be sent there; after it the request has no typedData and is only cancelled. */
  signUntil?: number;
};
export type ChainCasinoNetwork = {
  id: string; name: string; test?: boolean;
  /** The casino wallet is the vault of TRON, not a Safe: the owner signs in the cabinet. */
  vault?: boolean; token: string; tokenAddress: string;
  /** The coin that pays the network fee; absent from an older payment service (ETH). */
  native?: string;
  safe: string;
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
  halted: 'Сеть остановлена. Сначала разбери остановку: «Настройки», «Сети».',
  silent: 'Сеть сейчас не отвечает, свободную сумму не посчитать. Обнови через минуту.',
  games: 'Сколько игроки выиграли в играх, сейчас не проверить. Обнови через минуту.',
};
export const CHAIN_CASINO_STATE_TEXT: Record<ChainCasinoState, string> = {
  signing: 'Ждёт подписи', sending: 'Отправляется', mined: 'Отправлен, сеть подтверждает', done: 'Выведено', cancelled: 'Отменён',
};
export const CHAIN_CASINO_NOTE_TEXT: Record<NonNullable<ChainCasinoWithdrawal['note']>, string> = {
  reverted: 'Сеть не приняла прошлую отправку, деньги остались в Safe. Проверь подпись ещё раз. Если повторится, отмени заявку и создай новую.',
  lost: 'Прошлая отправка в блок не попала, деньги остались в Safe. Проверь подпись ещё раз.',
  used: 'Операция с этим номером в Safe уже выполнена, возможно, это и есть твой перевод. Нажми «Проверить подпись и отправить»: кабинет найдёт его, а второй раз не отправит. '
    + 'Не создавай новую заявку, пока не посмотришь историю Safe.',
};
/** The refusal of a signature by another account: only then the wallet is asked to choose one. */
export const CHAIN_CASINO_FOREIGN_SIGNATURE = 'Это подпись не владельца кошелька казино или не этой заявки. Ничего не отправлено. Выбери в кошельке нужный счёт и подпиши ещё раз.';
/** What the owner may take: what the Safe holds above the withdrawals of its network and nobody else owns, less what the payout module always leaves there. */
export const casinoFree = (safe: bigint, own: bigint, reserve: bigint) => {
  const free = (safe < own ? safe : own) - reserve;
  return free > 0n ? free : 0n;
};
